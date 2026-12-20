"""Extract (N, 30, 262) dataset + lighting, duration & SHA256 dedupe guard from raw videos."""

from __future__ import annotations

import argparse
from concurrent.futures import ProcessPoolExecutor
import hashlib
import json
import multiprocessing
import os
from pathlib import Path
import re
import sys
import tempfile
from typing import Any, Dict, List, Sequence, Tuple
import unicodedata
import zipfile

import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from ml.src.features import (
    FEATURE_DIM,
    FEATURE_DIM_310,
    WINDOW_STEPS,
    build_sequence_30x262,
    expand_sequence_262_to_310,
)
from ml.src.primary_signer import DetectedHand, PrimarySignerConfig, PrimarySignerTracker


VIDEO_EXTS = {".mp4", ".mov", ".avi", ".mkv"}

# Strict 1-to-1 gloss map covering all 20/20 contract words in Kaggle `vsl-vietnamese-sign-language-v2`
# (uses VSL400 South-aligned `Giúp đỡ`, excludes Northern `Giúp`).
VSL_V2_GLOSS_TO_WORD: Dict[str, str] = {
    "Chào": "xin_chao",
    "Cảm ơn": "cam_on",
    "Xin lỗi": "xin_loi",
    "Tôi": "toi",
    "Cho": "cho",
    "Có": "co",
    "Không cần": "khong_can",
    "Muốn": "muon",
    "Ăn": "an",
    "Uống": "uong",
    "Nước": "nuoc",
    "Mua": "mua",
    "Cần": "can",
    "Phở": "pho",
    "Đau": "dau",
    "Bác sĩ": "bac_si",
    "Giúp đỡ": "giup_do",
    "Đi": "di",
    "Nhà": "nha",
    "Bệnh viện": "benh_vien",
}

# Unrelated OOV exclusions so near-overlap phrases do not poison `none`.
_VSL_V2_OOV_EXCLUDE_SUBSTRINGS = (
    "chào",
    "cảm ơn",
    "xin lỗi",
    "tôi",
    "không cho",
    "không cần",
    "cần",
    "muốn",
    "ăn",
    "uống",
    "nước",
    "mua",
    "phở",
    "đau",
    "bác sĩ",
    "bệnh",
    "giúp",
    "nhà",
)


def is_solid_flash_frame(bgr: np.ndarray, min_std: float = 4.0) -> bool:
    """Detect solid white/black/red/cyan padding flash frames common in scraped clips."""
    return float(np.std(bgr)) < min_std


def slugify_vietnamese_word_id(gloss: str) -> str:
    """Convert Vietnamese gloss (e.g. 'Bệnh viện', 'Đau đầu') into stable ASCII snake_case word_id."""
    text = unicodedata.normalize("NFC", str(gloss)).strip().lower()
    text = text.replace("đ", "d")
    decomposed = unicodedata.normalize("NFD", text)
    ascii_only = "".join(ch for ch in decomposed if unicodedata.category(ch) != "Mn")
    slug = re.sub(r"[^a-z0-9]+", "_", ascii_only).strip("_")
    return slug or "tu_ky_hieu"


def build_auto_south_config(
    base_cfg: Dict[str, Any],
    vsl_v2_dir: Path,
    target_words: int = 210,
    feature_dim: int = FEATURE_DIM_310,
) -> Tuple[Dict[str, Any], Dict[str, str]]:
    """Auto-expand a Southern VSL config to `target_words` highest-coverage pure-Southern glosses.

    Preserves all base labels in exact order (keeping core 20 contract words at 1..20 and 45 core
    Southern words at 1..45), strictly excludes Northern glosses (e.g. 'Giúp'), and leaves remaining
    VSL400 glosses as a rich OOV `none` negative pool.
    """
    labels: List[str] = list(base_cfg["labels"])
    gloss_map: Dict[str, str] = dict(base_cfg.get("glossMap", VSL_V2_GLOSS_TO_WORD))
    excluded_northern: List[str] = list(base_cfg.get("excludedNorthernGlosses", ["Giúp"]))
    excluded_norm = {unicodedata.normalize("NFC", g).strip().lower() for g in excluded_northern}
    used_gloss_norm = {unicodedata.normalize("NFC", g).strip().lower() for g in gloss_map.keys()}
    used_ids = set(labels)

    display_labels: Dict[str, str] = {}
    for g, wid in gloss_map.items():
        display_labels.setdefault(wid, unicodedata.normalize("NFC", g).strip())

    # Count train and test videos per gloss folder
    counts: Dict[str, List[int]] = {}
    for split_idx, split_name in enumerate(("train", "test")):
        split_dir = vsl_v2_dir / split_name
        if not split_dir.is_dir():
            continue
        for gdir in sorted(p for p in split_dir.iterdir() if p.is_dir()):
            gloss_nfc = unicodedata.normalize("NFC", gdir.name).strip()
            low = gloss_nfc.lower()
            if not gloss_nfc or low in excluded_norm or low in used_gloss_norm:
                continue
            n_vids = sum(1 for v in gdir.iterdir() if v.is_file() and v.suffix.lower() in VIDEO_EXTS)
            if n_vids <= 0:
                continue
            row = counts.setdefault(gloss_nfc, [0, 0])
            row[split_idx] += n_vids

    # Prefer glosses present in BOTH train and test with strong sample balance
    ranked = sorted(
        counts.items(),
        key=lambda kv: (
            1 if (kv[1][0] > 0 and kv[1][1] > 0) else 0,
            min(kv[1][0], kv[1][1] * 4),
            kv[1][0] + kv[1][1],
            kv[0],
        ),
        reverse=True,
    )

    desired_total_labels = max(len(labels), int(target_words) + 1)  # +1 for `none`
    for gloss_nfc, _ in ranked:
        if len(labels) >= desired_total_labels:
            break
        base_id = slugify_vietnamese_word_id(gloss_nfc)
        wid = base_id
        suffix = 2
        while wid in used_ids:
            wid = f"{base_id}_{suffix}"
            suffix += 1
        used_ids.add(wid)
        labels.append(wid)
        gloss_map[gloss_nfc] = wid
        display_labels[wid] = gloss_nfc

    word_count = len([w for w in labels if w != "none"])
    new_cfg = json.loads(json.dumps(base_cfg))
    new_cfg["dialect"] = "SOUTH_VSL"
    new_cfg["dialectNote"] = (
        f"100% ngôn ngữ ký hiệu Miền Nam ({word_count} từ chọn lọc từ bộ VSL400 Lâm Đồng - TP.HCM, "
        "loại trừ hoàn toàn biến thể Miền Bắc)."
    )
    new_cfg["bundleVersion"] = f"3.0.0-south{word_count}-v1"
    new_cfg["preprocessVersion"] = "vsl-hcm-310-v2" if int(feature_dim) == FEATURE_DIM_310 else "vsl-hcm-262-v1"
    new_cfg["features"] = int(feature_dim)
    new_cfg["labels"] = labels
    new_cfg["glossMap"] = gloss_map
    new_cfg["excludedNorthernGlosses"] = excluded_northern
    stages = dict(new_cfg.get("stages", {}))
    stages["stage_auto"] = list(labels)
    new_cfg["stages"] = stages
    tuning = dict(new_cfg.get("trainingTuning", {}))
    if word_count >= 100:
        tuning["noneClassWeight"] = max(float(tuning.get("noneClassWeight", 1.55)), 1.80)
        tuning["hardNoneCount"] = max(int(tuning.get("hardNoneCount", 420)), 500)
    new_cfg["trainingTuning"] = tuning
    return new_cfg, display_labels


def _build_oov_exclude_substrings(
    gloss_map: Dict[str, str],
    excluded_northern: Sequence[str] = ("Giúp",),
) -> Tuple[str, ...]:
    tokens = set(_VSL_V2_OOV_EXCLUDE_SUBSTRINGS)
    for g in list(gloss_map.keys()) + list(excluded_northern):
        norm = unicodedata.normalize("NFC", g).strip().lower()
        if norm:
            tokens.add(norm)
    return tuple(sorted(tokens))


def collect_vsl_v2_jobs(
    vsl_v2_dir: Path,
    label_to_idx: Dict[str, int],
    oov_none_limit: int = 240,
    gloss_map: Dict[str, str] | None = None,
    excluded_northern: Sequence[str] = ("Giúp",),
    dialect_audit: Dict[str, Any] | None = None,
) -> List[Tuple[str, str, Path, str, str]]:
    """Collect target Southern VSL words + split-safe OOV `none` samples from Kaggle `frame_splited`."""
    jobs: List[Tuple[str, str, Path, str, str]] = []
    if not vsl_v2_dir.exists():
        return jobs

    active_gloss_map = gloss_map if gloss_map else VSL_V2_GLOSS_TO_WORD
    norm_map = {unicodedata.normalize("NFC", k): v for k, v in active_gloss_map.items()}
    excluded_norm = {unicodedata.normalize("NFC", x).strip().lower() for x in excluded_northern}
    oov_exclude = _build_oov_exclude_substrings(active_gloss_map, excluded_northern)
    excluded_found: set[str] = set()

    if oov_none_limit >= 1200:
        test_oov_cap = min(260, max(60, int(round(oov_none_limit * 0.12))))
        train_oov_cap = max(0, oov_none_limit - test_oov_cap)
    elif oov_none_limit >= 500:
        test_oov_cap = min(140, max(40, int(round(oov_none_limit * 0.14))))
        train_oov_cap = max(0, oov_none_limit - test_oov_cap)
    else:
        train_oov_cap = max(0, int(round(oov_none_limit * 0.8)))
        test_oov_cap = max(0, oov_none_limit - train_oov_cap)

    for split_name in ("train", "test"):
        split_dir = vsl_v2_dir / split_name
        if not split_dir.is_dir():
            continue
        split_hint = f"vsl2_{split_name}"
        signer_id = split_hint
        oov_pool: List[Tuple[str, Path, str]] = []

        for gdir in sorted(p for p in split_dir.iterdir() if p.is_dir()):
            gloss_nfc = unicodedata.normalize("NFC", gdir.name).strip()
            low = gloss_nfc.lower()
            if low in excluded_norm:
                excluded_found.add(gloss_nfc)
                continue

            wid = norm_map.get(gloss_nfc)
            vids = sorted(
                v for v in gdir.iterdir() if v.is_file() and v.suffix.lower() in VIDEO_EXTS
            )
            if not vids:
                continue

            if wid is not None and wid in label_to_idx:
                for vp in vids:
                    rel_id = f"{split_hint}/{wid}/{vp.name}"
                    jobs.append((signer_id, wid, vp, rel_id, split_hint))
            else:
                if any(sub in low for sub in oov_exclude):
                    continue
                if oov_none_limit >= 1200:
                    per_oov_gloss_cap = 14 if split_name == "train" else 4
                elif split_name == "train" and oov_none_limit >= 500:
                    per_oov_gloss_cap = 4
                else:
                    per_oov_gloss_cap = 2
                for vp in vids[:per_oov_gloss_cap]:
                    rel_id = f"{split_hint}/none/{gdir.name}__{vp.name}"
                    oov_pool.append((gloss_nfc, vp, rel_id))

        cap = train_oov_cap if split_name == "train" else test_oov_cap
        if cap > 0 and oov_pool:
            if len(oov_pool) <= cap:
                chosen = oov_pool
            else:
                pick_idx = np.linspace(0, len(oov_pool) - 1, cap, dtype=int)
                chosen = [oov_pool[int(i)] for i in pick_idx]
            for _, vp, rel_id in chosen:
                jobs.append((signer_id, "none", vp, rel_id, split_hint))

    if dialect_audit is not None:
        dialect_audit["excludedNorthernGlossesFound"] = sorted(excluded_found)
        dialect_audit["mappedTargetGlossCount"] = len(norm_map)

    return jobs


def collect_vsl400_zip_entries(
    zip_path: Path,
    label_to_idx: Dict[str, int],
    gloss_map: Dict[str, str],
    allowed_views: Sequence[str] = ("front_view", "left_view", "right_view"),
    max_per_word_per_view: int = 24,
) -> List[Tuple[str, str, str, str, str]]:
    """Inspect a VSL400 Drive Part_k.zip without full extraction and pick matching target-word clips.

    Returns tuples of `(signer_id, word_id, member_name, rel_id, split_hint)` where `split_hint`
    is `vsl2_train` so extra angled views strictly augment Training without leaking into Test.
    """
    norm_map = {unicodedata.normalize("NFC", k).strip(): v for k, v in gloss_map.items()}
    allowed_set = {v.lower() for v in allowed_views}
    selected: List[Tuple[str, str, str, str, str]] = []
    per_bucket: Dict[Tuple[str, str], int] = {}

    with zipfile.ZipFile(zip_path, "r") as zf:
        names = zf.namelist()
        # Try JSON metadata manifests first (front_view.json, left_view.json, right_view.json)
        json_entries: Dict[str, Tuple[str, str, str]] = {}
        for name in names:
            if not name.lower().endswith(".json"):
                continue
            stem = Path(name).stem.lower()
            if allowed_set and stem not in allowed_set and "view" in stem:
                continue
            try:
                raw = json.loads(zf.read(name).decode("utf-8"))
            except Exception:
                continue
            rows = raw if isinstance(raw, list) else raw.get("annotations", raw.get("samples", []))
            if not isinstance(rows, list):
                continue
            for item in rows:
                if not isinstance(item, dict):
                    continue
                gloss = unicodedata.normalize(
                    "NFC", str(item.get("gloss", item.get("label", item.get("word", "")))).strip()
                )
                wid = norm_map.get(gloss)
                if not wid or wid not in label_to_idx:
                    continue
                vid_name = str(item.get("video", item.get("filename", item.get("file", "")))).strip()
                if not vid_name:
                    continue
                signer = str(item.get("signer_id", item.get("signer", "vsl400_drive"))).strip() or "vsl400_drive"
                json_entries[Path(vid_name).name] = (wid, stem, signer)

        for member in sorted(names):
            if member.endswith("/"):
                continue
            p = Path(member)
            if p.suffix.lower() not in VIDEO_EXTS:
                continue
            parts_lower = [pt.lower() for pt in p.parts]
            view_tag = next((v for v in ("left_view", "right_view", "front_view") if v in parts_lower), "front_view")
            if allowed_set and view_tag not in allowed_set:
                continue

            wid = None
            signer_id = f"vsl400_{view_tag}"
            if p.name in json_entries:
                wid, view_tag, raw_signer = json_entries[p.name]
                signer_id = f"vsl400_{raw_signer}"
            else:
                # Fallback: check parent folder name against gloss_map
                for parent in reversed(p.parts[:-1]):
                    cand = unicodedata.normalize("NFC", parent).strip()
                    if cand in norm_map and norm_map[cand] in label_to_idx:
                        wid = norm_map[cand]
                        break

            if not wid:
                continue
            bucket = (wid, view_tag)
            if per_bucket.get(bucket, 0) >= max_per_word_per_view:
                continue
            per_bucket[bucket] = per_bucket.get(bucket, 0) + 1
            rel_id = f"vsl400_{zip_path.stem}/{view_tag}/{wid}/{p.name}"
            selected.append((signer_id, wid, member, rel_id, "vsl2_train"))

    return selected


def file_sha256(path: Path) -> str:
    """Compute SHA256 digest of a video file to guard against accidental cross-signer duplicates."""
    h = hashlib.sha256()
    with path.open("rb") as fp:
        for chunk in iter(lambda: fp.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _extract_single_video(
    video_path: Path,
    pose_landmarker: object,
    hand_landmarker: object,
    tracker_cfg: PrimarySignerConfig,
    max_sampled_frames: int = 45,
) -> tuple[np.ndarray, float, float, float, float, float]:
    import cv2
    import mediapipe as mp

    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise RuntimeError(f"Cannot open video: {video_path}")

    fps = float(cap.get(cv2.CAP_PROP_FPS) or 30.0)
    if not np.isfinite(fps) or fps <= 1.0 or fps > 120.0:
        fps = 30.0

    raw_total = float(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0.0)
    target_cap = max(WINDOW_STEPS, int(max_sampled_frames))
    sample_stride = max(1, int(np.ceil(raw_total / float(target_cap)))) if np.isfinite(raw_total) and raw_total > target_cap + 2 else 1

    tracker = PrimarySignerTracker(tracker_cfg)
    selections = []
    valid_hand_frames = 0
    valid_pose_frames = 0
    luma_values: List[float] = []
    blur_values: List[float] = []
    total_non_flash = 0

    try:
        while True:
            ok, bgr = cap.read()
            if not ok:
                break
            if is_solid_flash_frame(bgr):
                continue
            cur_idx = total_non_flash
            total_non_flash += 1
            if cur_idx % sample_stride != 0:
                continue

            h_px, w_px = bgr.shape[:2]
            if max(h_px, w_px) > 480:
                scale = 480.0 / float(max(h_px, w_px))
                bgr = cv2.resize(bgr, (int(round(w_px * scale)), int(round(h_px * scale))), interpolation=cv2.INTER_AREA)

            gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
            luma_values.append(float(np.mean(gray)))
            if len(luma_values) % 5 == 1:
                blur_values.append(float(cv2.Laplacian(gray, cv2.CV_64F).var()))

            rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
            mp_img = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)

            pose_res = pose_landmarker.detect(mp_img)  # type: ignore[attr-defined]
            hand_res = hand_landmarker.detect(mp_img)  # type: ignore[attr-defined]

            poses = []
            for p_lms in getattr(pose_res, "pose_landmarks", []) or []:
                if len(p_lms) >= 33:
                    arr = np.array(
                        [
                            [
                                lm.x,
                                lm.y,
                                lm.z,
                                1.0 if getattr(lm, "visibility", None) is None else float(lm.visibility),
                            ]
                            for lm in p_lms[:33]
                        ],
                        dtype=np.float32,
                    )
                    poses.append(arr)

            hands: List[DetectedHand] = []
            hand_lists = getattr(hand_res, "hand_landmarks", []) or []
            handedness_lists = getattr(hand_res, "handedness", []) or []
            for idx, h_lms in enumerate(hand_lists):
                if len(h_lms) < 21:
                    continue
                pts = np.array([[lm.x, lm.y, lm.z] for lm in h_lms[:21]], dtype=np.float32)
                cat_list = handedness_lists[idx] if idx < len(handedness_lists) else []
                cat = cat_list[0] if cat_list else None
                raw_name = getattr(cat, "category_name", None) if cat is not None else None
                raw_score = getattr(cat, "score", None) if cat is not None else None
                h_name = str(raw_name or "").lower()
                h_score = 0.9 if raw_score is None else float(raw_score)
                hands.append(DetectedHand(landmarks=pts, handedness=h_name, score=h_score))

            sel = tracker.process_frame(poses=poses, hands=hands)
            selections.append(sel)
            if sel.has_primary_pose:
                valid_pose_frames += 1
            if sel.has_left_hand or sel.has_right_hand:
                valid_hand_frames += 1
    finally:
        cap.release()

    if len(selections) == 0:
        return np.zeros((WINDOW_STEPS, FEATURE_DIM), dtype=np.float32), 0.0, 0.0, 0.0, 0.0, 0.0

    seq = build_sequence_30x262(selections, target_steps=WINDOW_STEPS)
    hand_rate = valid_hand_frames / len(selections)
    pose_rate = valid_pose_frames / len(selections)
    mean_luma = float(np.mean(luma_values)) if luma_values else 0.0
    mean_blur = float(np.mean(blur_values)) if blur_values else 0.0
    duration_sec = float(total_non_flash / fps)
    return seq, float(hand_rate), float(pose_rate), mean_luma, mean_blur, duration_sec


_WORKER_POSE: Any = None
_WORKER_HAND: Any = None
_WORKER_TRACKER_CFG: PrimarySignerConfig | None = None
_WORKER_MIN_HAND_FRAMES: int = 8
_WORKER_FEATURE_DIM: int = FEATURE_DIM
_WORKER_MAX_FRAMES: int = 45


def _init_extract_worker(
    pose_model: str,
    hand_model: str,
    tracker_cfg_dict: Dict[str, Any],
    min_valid_hand_frames: int,
    feature_dim: int,
    max_sampled_frames: int,
) -> None:
    global _WORKER_POSE, _WORKER_HAND, _WORKER_TRACKER_CFG, _WORKER_MIN_HAND_FRAMES, _WORKER_FEATURE_DIM, _WORKER_MAX_FRAMES
    os.environ["OMP_NUM_THREADS"] = "1"
    os.environ["OPENBLAS_NUM_THREADS"] = "1"
    import cv2
    from mediapipe.tasks import python as mp_python
    from mediapipe.tasks.python import vision

    cv2.setNumThreads(1)
    _WORKER_TRACKER_CFG = PrimarySignerConfig(**tracker_cfg_dict)
    _WORKER_MIN_HAND_FRAMES = int(min_valid_hand_frames)
    _WORKER_FEATURE_DIM = int(feature_dim)
    _WORKER_MAX_FRAMES = int(max_sampled_frames)

    pose_opts = vision.PoseLandmarkerOptions(
        base_options=mp_python.BaseOptions(model_asset_path=pose_model),
        running_mode=vision.RunningMode.IMAGE,
        num_poses=_WORKER_TRACKER_CFG.num_poses,
        min_pose_detection_confidence=0.4,
    )
    hand_opts = vision.HandLandmarkerOptions(
        base_options=mp_python.BaseOptions(model_asset_path=hand_model),
        running_mode=vision.RunningMode.IMAGE,
        num_hands=_WORKER_TRACKER_CFG.num_hands,
        min_hand_detection_confidence=0.4,
    )
    _WORKER_POSE = vision.PoseLandmarker.create_from_options(pose_opts)
    _WORKER_HAND = vision.HandLandmarker.create_from_options(hand_opts)


def _run_extract_worker_job(
    job: Tuple[str, str, str, str, str],
) -> Tuple[bool, Dict[str, Any]]:
    signer_id, wid, vpath_str, rel_id, split_hint = job
    assert _WORKER_POSE is not None and _WORKER_HAND is not None and _WORKER_TRACKER_CFG is not None
    seq, h_rate, p_rate, mean_luma, mean_blur, dur_sec = _extract_single_video(
        Path(vpath_str),
        _WORKER_POSE,
        _WORKER_HAND,
        _WORKER_TRACKER_CFG,
        max_sampled_frames=_WORKER_MAX_FRAMES,
    )
    valid_hands = int(np.sum((seq[:, 258] > 0.5) | (seq[:, 259] > 0.5)))
    has_pose = int(np.sum(seq[:, 260] > 0.5))
    if has_pose < 8 or dur_sec < 0.35 or (wid != "none" and valid_hands < _WORKER_MIN_HAND_FRAMES):
        return False, {
            "clipId": rel_id,
            "pose_steps": has_pose,
            "hand_steps": valid_hands,
            "durationSec": round(dur_sec, 2),
            "brightness": round(mean_luma, 1),
        }
    if _WORKER_FEATURE_DIM == FEATURE_DIM_310:
        seq = expand_sequence_262_to_310(seq)
    return True, {
        "seq": seq,
        "wid": wid,
        "signer_id": signer_id,
        "rel_id": rel_id,
        "split_hint": split_hint,
        "h_rate": h_rate,
        "p_rate": p_rate,
        "mean_luma": mean_luma,
        "mean_blur": mean_blur,
        "dur_sec": dur_sec,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Extract MediaPipe 30x262 or 30x310 dataset with primary-signer lock.")
    parser.add_argument("--config", default=str(REPO_ROOT / "ml/config/vsl_hcm_v1.json"))
    parser.add_argument("--raw-dir", default="", help="Optional self-recorded root structured as <signer_id>/<word_id>/*.mp4")
    parser.add_argument("--vsl-v2-dir", default="", help="Optional Kaggle vsl-v2 frame_splited folder containing train/ and test/")
    parser.add_argument("--vsl2-oov-none", type=int, default=240, help="Max non-target clips from vsl-v2 sampled into `none`")
    parser.add_argument("--auto-top-words", type=int, default=0, help="If >0, auto-select top N pure-Southern words from vsl-v2 while preserving base config words")
    parser.add_argument("--feature-dim", type=int, choices=[FEATURE_DIM, FEATURE_DIM_310], default=FEATURE_DIM, help="Feature vector width: 262 (classic) or 310 (262 + 48 hand-geometry angles)")
    parser.add_argument("--workers", type=int, default=1, help="Parallel CPU worker processes for MediaPipe extraction (recommended: 4 on Kaggle CPU)")
    parser.add_argument("--max-frames", type=int, default=45, help="Max evenly-sampled frames processed per clip (32 for fast 210-word extraction)")
    parser.add_argument("--vsl400-zip-dir", default="", help="Optional folder containing VSL400 Drive Part_*.zip archives for streaming multi-view extraction")
    parser.add_argument("--vsl400-views", default="left_view,right_view,front_view", help="Comma-separated VSL400 views to include from zip archives")
    parser.add_argument("--vsl400-max-per-word-view", type=int, default=20, help="Max clips per (word, view) streamed from VSL400 zip archives")
    parser.add_argument("--out-npz", required=True, help="Output .npz path")
    parser.add_argument("--hand-model", required=True, help="Path to hand_landmarker.task")
    parser.add_argument("--pose-model", required=True, help="Path to pose_landmarker_lite.task")
    args = parser.parse_args()

    from mediapipe.tasks import python as mp_python
    from mediapipe.tasks.python import vision
    from tqdm import tqdm

    cfg = json.loads(Path(args.config).read_text(encoding="utf-8"))
    out_path = Path(args.out_npz)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    display_labels: Dict[str, str] = {
        wid: unicodedata.normalize("NFC", g).strip()
        for g, wid in cfg.get("glossMap", VSL_V2_GLOSS_TO_WORD).items()
    }
    if int(args.auto_top_words) > 0 and args.vsl_v2_dir and Path(args.vsl_v2_dir).exists():
        cfg, display_labels = build_auto_south_config(
            base_cfg=cfg,
            vsl_v2_dir=Path(args.vsl_v2_dir),
            target_words=int(args.auto_top_words),
            feature_dim=int(args.feature_dim),
        )
        word_cnt = len([w for w in cfg["labels"] if w != "none"])
        auto_cfg_path = out_path.with_name(f"vsl_south_{word_cnt}_auto.json")
        auto_cfg_path.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")
        out_path.with_name("display_labels.json").write_text(
            json.dumps(display_labels, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        print(f"Auto-selected {word_cnt} Southern VSL words -> {auto_cfg_path}")
    elif int(args.feature_dim) == FEATURE_DIM_310:
        cfg["features"] = FEATURE_DIM_310
        cfg["preprocessVersion"] = "vsl-hcm-310-v2"

    labels: List[str] = list(cfg["labels"])
    label_to_idx: Dict[str, int] = {w: i for i, w in enumerate(labels)}
    ps = cfg["primarySigner"]
    tracker_cfg = PrimarySignerConfig(
        num_poses=int(ps["numPoses"]),
        num_hands=int(ps["numHands"]),
        min_pose_visibility=float(ps["minPoseVisibility"]),
        min_shoulder_width=float(ps["minShoulderWidth"]),
        center_target_x=float(ps["centerTargetX"]),
        center_target_y=float(ps["centerTargetY"]),
        tracking_hysteresis_max_jump=float(ps["trackingHysteresisMaxJump"]),
        wrist_match_radius_torso_ratio=float(ps["wristMatchRadiusTorsoRatio"]),
    )
    min_valid_hand_frames = int(ps["minValidHandFrames"])

    pose_opts = vision.PoseLandmarkerOptions(
        base_options=mp_python.BaseOptions(model_asset_path=args.pose_model),
        running_mode=vision.RunningMode.IMAGE,
        num_poses=tracker_cfg.num_poses,
        min_pose_detection_confidence=0.4,
    )
    hand_opts = vision.HandLandmarkerOptions(
        base_options=mp_python.BaseOptions(model_asset_path=args.hand_model),
        running_mode=vision.RunningMode.IMAGE,
        num_hands=tracker_cfg.num_hands,
        min_hand_detection_confidence=0.4,
    )

    jobs: List[Tuple[str, str, Path, str, str]] = []
    seen_hashes: Dict[str, str] = {}
    duplicates: List[dict] = []

    def _enqueue_job(signer_id: str, wid: str, vpath: Path, rel_id: str, split_hint: str) -> None:
        digest = file_sha256(vpath)
        if digest in seen_hashes:
            duplicates.append({"duplicate": rel_id, "original": seen_hashes[digest]})
            return
        seen_hashes[digest] = rel_id
        jobs.append((signer_id, wid, vpath, rel_id, split_hint))

    if args.raw_dir and Path(args.raw_dir).exists():
        raw_root = Path(args.raw_dir)
        for signer_dir in sorted(p for p in raw_root.iterdir() if p.is_dir()):
            signer_id = signer_dir.name
            for word_dir in sorted(p for p in signer_dir.iterdir() if p.is_dir()):
                wid = word_dir.name
                if wid not in label_to_idx:
                    continue
                for vpath in sorted(word_dir.iterdir()):
                    if vpath.is_file() and vpath.suffix.lower() in VIDEO_EXTS:
                        _enqueue_job(signer_id, wid, vpath, f"{signer_id}/{wid}/{vpath.name}", "")

    gloss_map: Dict[str, str] = dict(cfg.get("glossMap", VSL_V2_GLOSS_TO_WORD))
    excluded_northern: List[str] = list(cfg.get("excludedNorthernGlosses", ["Giúp"]))
    dialect_audit: Dict[str, Any] = {
        "dialect": cfg.get("dialect", "HCM"),
        "dialectNote": cfg.get("dialectNote", ""),
        "targetWordsCount": len([w for w in labels if w != "none"]),
        "excludedNorthernGlossesConfigured": excluded_northern,
        "excludedNorthernGlossesFound": [],
        "vsl400ZipClipsStreamed": 0,
    }

    if args.vsl_v2_dir and Path(args.vsl_v2_dir).exists():
        for signer_id, wid, vpath, rel_id, split_hint in collect_vsl_v2_jobs(
            Path(args.vsl_v2_dir),
            label_to_idx=label_to_idx,
            oov_none_limit=args.vsl2_oov_none,
            gloss_map=gloss_map,
            excluded_northern=excluded_northern,
            dialect_audit=dialect_audit,
        ):
            _enqueue_job(signer_id, wid, vpath, rel_id, split_hint)

    zip_stream_jobs: List[Tuple[Path, str, str, str, str, str]] = []
    if args.vsl400_zip_dir and Path(args.vsl400_zip_dir).exists():
        allowed_views = [v.strip() for v in args.vsl400_views.split(",") if v.strip()]
        for zp in sorted(Path(args.vsl400_zip_dir).glob("*.zip")):
            entries = collect_vsl400_zip_entries(
                zp,
                label_to_idx=label_to_idx,
                gloss_map=gloss_map,
                allowed_views=allowed_views,
                max_per_word_per_view=args.vsl400_max_per_word_view,
            )
            for signer_id, wid, member, rel_id, split_hint in entries:
                zip_stream_jobs.append((zp, signer_id, wid, member, rel_id, split_hint))

    if not jobs and not zip_stream_jobs:
        raise SystemExit(f"Khong tim thay video hop le trong raw='{args.raw_dir}' hoac vsl_v2='{args.vsl_v2_dir}'")

    features_list: List[np.ndarray] = []
    y_list: List[int] = []
    signers_list: List[str] = []
    clip_ids_list: List[str] = []
    split_hints_list: List[str] = []
    hand_rates: List[float] = []
    pose_rates: List[float] = []
    brightness_list: List[float] = []
    blur_list: List[float] = []
    durations_list: List[float] = []
    skipped: List[dict] = []

    workers = max(1, int(args.workers))
    max_frames = max(WINDOW_STEPS, int(args.max_frames))

    if jobs and workers > 1:
        tracker_cfg_dict = {
            "num_poses": tracker_cfg.num_poses,
            "num_hands": tracker_cfg.num_hands,
            "min_pose_visibility": tracker_cfg.min_pose_visibility,
            "min_shoulder_width": tracker_cfg.min_shoulder_width,
            "center_target_x": tracker_cfg.center_target_x,
            "center_target_y": tracker_cfg.center_target_y,
            "tracking_hysteresis_max_jump": tracker_cfg.tracking_hysteresis_max_jump,
            "wrist_match_radius_torso_ratio": tracker_cfg.wrist_match_radius_torso_ratio,
        }
        str_jobs = [(s, w, str(vp), rid, sh) for s, w, vp, rid, sh in jobs]
        ctx = multiprocessing.get_context("spawn")
        with ProcessPoolExecutor(
            max_workers=workers,
            mp_context=ctx,
            initializer=_init_extract_worker,
            initargs=(
                args.pose_model,
                args.hand_model,
                tracker_cfg_dict,
                min_valid_hand_frames,
                int(args.feature_dim),
                max_frames,
            ),
        ) as ex:
            for ok, payload in tqdm(
                ex.map(_run_extract_worker_job, str_jobs, chunksize=8),
                total=len(str_jobs),
                desc=f"Extracting 30x{args.feature_dim} ({workers} CPUs)",
            ):
                if not ok:
                    skipped.append(payload)
                    continue
                features_list.append(payload["seq"])
                y_list.append(label_to_idx[payload["wid"]])
                signers_list.append(payload["signer_id"])
                clip_ids_list.append(payload["rel_id"])
                split_hints_list.append(payload["split_hint"])
                hand_rates.append(payload["h_rate"])
                pose_rates.append(payload["p_rate"])
                brightness_list.append(payload["mean_luma"])
                blur_list.append(payload["mean_blur"])
                durations_list.append(payload["dur_sec"])

    if (jobs and workers <= 1) or zip_stream_jobs:
        with (
            vision.PoseLandmarker.create_from_options(pose_opts) as pose_lm,
            vision.HandLandmarker.create_from_options(hand_opts) as hand_lm,
        ):
            if jobs and workers <= 1:
                for signer_id, wid, vpath, rel_id, split_hint in tqdm(jobs, desc=f"Extracting 30x{args.feature_dim}"):
                    seq, h_rate, p_rate, mean_luma, mean_blur, dur_sec = _extract_single_video(
                        vpath, pose_lm, hand_lm, tracker_cfg, max_sampled_frames=max_frames
                    )
                    valid_hands = int(np.sum((seq[:, 258] > 0.5) | (seq[:, 259] > 0.5)))
                    has_pose = int(np.sum(seq[:, 260] > 0.5))

                    if has_pose < 8 or dur_sec < 0.35 or (wid != "none" and valid_hands < min_valid_hand_frames):
                        skipped.append(
                            {
                                "clipId": rel_id,
                                "pose_steps": has_pose,
                                "hand_steps": valid_hands,
                                "durationSec": round(dur_sec, 2),
                                "brightness": round(mean_luma, 1),
                            }
                        )
                        continue

                    if int(args.feature_dim) == FEATURE_DIM_310:
                        seq = expand_sequence_262_to_310(seq)
                    features_list.append(seq)
                    y_list.append(label_to_idx[wid])
                    signers_list.append(signer_id)
                    clip_ids_list.append(rel_id)
                    split_hints_list.append(split_hint)
                    hand_rates.append(h_rate)
                    pose_rates.append(p_rate)
                    brightness_list.append(mean_luma)
                    blur_list.append(mean_blur)
                    durations_list.append(dur_sec)

            if zip_stream_jobs:
                with tempfile.TemporaryDirectory(prefix="vsl400_stream_") as tmp_dir:
                    tmp_root = Path(tmp_dir)
                    by_zip: Dict[Path, List[Tuple[str, str, str, str, str]]] = {}
                    for zp, signer_id, wid, member, rel_id, split_hint in zip_stream_jobs:
                        by_zip.setdefault(zp, []).append((signer_id, wid, member, rel_id, split_hint))

                    for zp, entries in by_zip.items():
                        with zipfile.ZipFile(zp, "r") as zf:
                            for signer_id, wid, member, rel_id, split_hint in tqdm(
                                entries, desc=f"Streaming {zp.name}"
                            ):
                                tmp_vid = tmp_root / Path(member).name
                                try:
                                    raw_bytes = zf.read(member)
                                    digest = hashlib.sha256(raw_bytes).hexdigest()
                                    if digest in seen_hashes:
                                        duplicates.append({"duplicate": rel_id, "original": seen_hashes[digest]})
                                        continue
                                    seen_hashes[digest] = rel_id
                                    tmp_vid.write_bytes(raw_bytes)
                                    seq, h_rate, p_rate, mean_luma, mean_blur, dur_sec = _extract_single_video(
                                        tmp_vid, pose_lm, hand_lm, tracker_cfg, max_sampled_frames=max_frames
                                    )
                                finally:
                                    if tmp_vid.exists():
                                        tmp_vid.unlink(missing_ok=True)

                                valid_hands = int(np.sum((seq[:, 258] > 0.5) | (seq[:, 259] > 0.5)))
                                has_pose = int(np.sum(seq[:, 260] > 0.5))
                                if has_pose < 8 or dur_sec < 0.35 or (wid != "none" and valid_hands < min_valid_hand_frames):
                                    skipped.append({"clipId": rel_id, "pose_steps": has_pose, "hand_steps": valid_hands})
                                    continue
                                if int(args.feature_dim) == FEATURE_DIM_310:
                                    seq = expand_sequence_262_to_310(seq)
                                features_list.append(seq)
                                y_list.append(label_to_idx[wid])
                                signers_list.append(signer_id)
                                clip_ids_list.append(rel_id)
                                split_hints_list.append(split_hint)
                                hand_rates.append(h_rate)
                                pose_rates.append(p_rate)
                                brightness_list.append(mean_luma)
                                blur_list.append(mean_blur)
                                durations_list.append(dur_sec)
                                dialect_audit["vsl400ZipClipsStreamed"] += 1

    out_path = Path(args.out_npz)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    X = np.stack(features_list, axis=0).astype(np.float32)
    y = np.asarray(y_list, dtype=np.int64)
    signers = np.asarray(signers_list)
    brightness_arr = np.asarray(brightness_list, dtype=np.float32)
    blur_arr = np.asarray(blur_list, dtype=np.float32)
    durations_arr = np.asarray(durations_list, dtype=np.float32)

    np.savez_compressed(
        out_path,
        X=X,
        y=y,
        signer_ids=signers,
        clip_ids=np.asarray(clip_ids_list),
        split_hints=np.asarray(split_hints_list),
        hand_rates=np.asarray(hand_rates, dtype=np.float32),
        pose_rates=np.asarray(pose_rates, dtype=np.float32),
        brightness=brightness_arr,
        blur_scores=blur_arr,
        durations_sec=durations_arr,
        labels=np.asarray(labels),
        preprocess_version=np.asarray([cfg["preprocessVersion"]]),
    )

    per_word_counts = {labels[i]: int(np.sum(y == i)) for i in range(len(labels)) if np.any(y == i)}
    manifest = {
        "totalVideosScanned": len(jobs) + len(duplicates),
        "duplicatesRemoved": len(duplicates),
        "keptSamples": int(len(X)),
        "skippedCount": len(skipped),
        "uniqueSigners": len(set(signers_list)),
        "meanHandRate": round(float(np.mean(hand_rates)), 4) if hand_rates else 0.0,
        "meanPoseRate": round(float(np.mean(pose_rates)), 4) if pose_rates else 0.0,
        "durationSummarySec": {
            "min": round(float(np.min(durations_arr)), 2) if len(durations_arr) else 0.0,
            "median": round(float(np.median(durations_arr)), 2) if len(durations_arr) else 0.0,
            "max": round(float(np.max(durations_arr)), 2) if len(durations_arr) else 0.0,
        },
        "lightingDistribution": {
            "dark_lt70": int(np.sum(brightness_arr < 70)),
            "normal_70_170": int(np.sum((brightness_arr >= 70) & (brightness_arr <= 170))),
            "bright_gt170": int(np.sum(brightness_arr > 170)),
        },
        "perWordKeptCounts": per_word_counts,
        "splitHintsSummary": {
            "selfRecorded": int(sum(1 for h in split_hints_list if h == "")),
            "vsl2Train": int(sum(1 for h in split_hints_list if h == "vsl2_train")),
            "vsl2Test": int(sum(1 for h in split_hints_list if h == "vsl2_test")),
        },
        "duplicatePairs": duplicates[:30],
        "skippedSamples": skipped[:50],
    }
    out_path.with_suffix(".manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    dialect_audit["perWordKeptCounts"] = per_word_counts
    dialect_audit["duplicatesRemoved"] = len(duplicates)
    dialect_audit["keptSamples"] = int(len(X))
    out_path.with_name("dialect_audit.json").write_text(
        json.dumps(dialect_audit, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(
        f"Saved {X.shape} to {out_path} | Signers={manifest['uniqueSigners']} | "
        f"DuplicatesSkipped={len(duplicates)} | MeanHandRate={manifest['meanHandRate']:.1%}"
    )


if __name__ == "__main__":
    main()
