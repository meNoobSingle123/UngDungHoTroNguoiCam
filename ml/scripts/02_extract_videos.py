"""Extract (N, 30, 262) dataset + lighting/sharpness quality metrics from raw videos."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys
from typing import Dict, List

import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from ml.src.features import FEATURE_DIM, WINDOW_STEPS, build_sequence_30x262
from ml.src.primary_signer import DetectedHand, PrimarySignerConfig, PrimarySignerTracker


VIDEO_EXTS = {".mp4", ".mov", ".avi", ".mkv"}


def _extract_single_video(
    video_path: Path,
    pose_landmarker: object,
    hand_landmarker: object,
    tracker_cfg: PrimarySignerConfig,
) -> tuple[np.ndarray, float, float, float, float]:
    import cv2
    import mediapipe as mp

    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise RuntimeError(f"Cannot open video: {video_path}")

    tracker = PrimarySignerTracker(tracker_cfg)
    selections = []
    valid_hand_frames = 0
    valid_pose_frames = 0
    luma_values: List[float] = []
    blur_values: List[float] = []

    try:
        while True:
            ok, bgr = cap.read()
            if not ok:
                break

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
                        [[lm.x, lm.y, lm.z, float(getattr(lm, "visibility", 1.0))] for lm in p_lms[:33]],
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
                h_name = str(getattr(cat, "category_name", "")).lower() if cat is not None else ""
                h_score = float(getattr(cat, "score", 0.9)) if cat is not None else 0.9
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
        return np.zeros((WINDOW_STEPS, FEATURE_DIM), dtype=np.float32), 0.0, 0.0, 0.0, 0.0

    seq = build_sequence_30x262(selections, target_steps=WINDOW_STEPS)
    hand_rate = valid_hand_frames / len(selections)
    pose_rate = valid_pose_frames / len(selections)
    mean_luma = float(np.mean(luma_values)) if luma_values else 0.0
    mean_blur = float(np.mean(blur_values)) if blur_values else 0.0
    return seq, float(hand_rate), float(pose_rate), mean_luma, mean_blur


def main() -> None:
    parser = argparse.ArgumentParser(description="Extract MediaPipe 30x262 dataset with primary-signer lock.")
    parser.add_argument("--config", default=str(REPO_ROOT / "ml/config/vsl_hcm_v1.json"))
    parser.add_argument("--raw-dir", required=True, help="Root folder structured as <signer_id>/<word_id>/*.mp4")
    parser.add_argument("--out-npz", required=True, help="Output .npz path")
    parser.add_argument("--hand-model", required=True, help="Path to hand_landmarker.task")
    parser.add_argument("--pose-model", required=True, help="Path to pose_landmarker_lite.task")
    args = parser.parse_args()

    from mediapipe.tasks import python as mp_python
    from mediapipe.tasks.python import vision
    from tqdm import tqdm

    cfg = json.loads(Path(args.config).read_text(encoding="utf-8"))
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

    raw_root = Path(args.raw_dir)
    jobs: List[tuple[str, str, Path]] = []
    for signer_dir in sorted(p for p in raw_root.iterdir() if p.is_dir()):
        signer_id = signer_dir.name
        for word_dir in sorted(p for p in signer_dir.iterdir() if p.is_dir()):
            wid = word_dir.name
            if wid not in label_to_idx:
                continue
            for vpath in sorted(word_dir.iterdir()):
                if vpath.is_file() and vpath.suffix.lower() in VIDEO_EXTS:
                    jobs.append((signer_id, wid, vpath))

    if not jobs:
        raise SystemExit(f"Khong tim thay video hop le trong {raw_root}")

    features_list: List[np.ndarray] = []
    y_list: List[int] = []
    signers_list: List[str] = []
    hand_rates: List[float] = []
    pose_rates: List[float] = []
    brightness_list: List[float] = []
    blur_list: List[float] = []
    skipped: List[dict] = []

    with (
        vision.PoseLandmarker.create_from_options(pose_opts) as pose_lm,
        vision.HandLandmarker.create_from_options(hand_opts) as hand_lm,
    ):
        for signer_id, wid, vpath in tqdm(jobs, desc="Extracting 30x262"):
            seq, h_rate, p_rate, mean_luma, mean_blur = _extract_single_video(
                vpath, pose_lm, hand_lm, tracker_cfg
            )
            valid_hands = int(np.sum((seq[:, 258] > 0.5) | (seq[:, 259] > 0.5)))
            has_pose = int(np.sum(seq[:, 260] > 0.5))

            if has_pose < 8 or (wid != "none" and valid_hands < min_valid_hand_frames):
                skipped.append(
                    {
                        "file": vpath.name,
                        "word": wid,
                        "pose_steps": has_pose,
                        "hand_steps": valid_hands,
                        "brightness": round(mean_luma, 1),
                    }
                )
                continue

            features_list.append(seq)
            y_list.append(label_to_idx[wid])
            signers_list.append(signer_id)
            hand_rates.append(h_rate)
            pose_rates.append(p_rate)
            brightness_list.append(mean_luma)
            blur_list.append(mean_blur)

    out_path = Path(args.out_npz)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    X = np.stack(features_list, axis=0).astype(np.float32)
    y = np.asarray(y_list, dtype=np.int64)
    signers = np.asarray(signers_list)
    brightness_arr = np.asarray(brightness_list, dtype=np.float32)
    blur_arr = np.asarray(blur_list, dtype=np.float32)

    np.savez_compressed(
        out_path,
        X=X,
        y=y,
        signer_ids=signers,
        hand_rates=np.asarray(hand_rates, dtype=np.float32),
        pose_rates=np.asarray(pose_rates, dtype=np.float32),
        brightness=brightness_arr,
        blur_scores=blur_arr,
        labels=np.asarray(labels),
        preprocess_version=np.asarray([cfg["preprocessVersion"]]),
    )

    per_word_counts = {labels[i]: int(np.sum(y == i)) for i in range(len(labels)) if np.any(y == i)}
    manifest = {
        "totalVideosScanned": len(jobs),
        "keptSamples": int(len(X)),
        "skippedCount": len(skipped),
        "uniqueSigners": len(set(signers_list)),
        "meanHandRate": round(float(np.mean(hand_rates)), 4) if hand_rates else 0.0,
        "meanPoseRate": round(float(np.mean(pose_rates)), 4) if pose_rates else 0.0,
        "lightingDistribution": {
            "dark_lt70": int(np.sum(brightness_arr < 70)),
            "normal_70_170": int(np.sum((brightness_arr >= 70) & (brightness_arr <= 170))),
            "bright_gt170": int(np.sum(brightness_arr > 170)),
        },
        "perWordKeptCounts": per_word_counts,
        "skippedSamples": skipped[:50],
    }
    out_path.with_suffix(".manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(
        f"Saved {X.shape} to {out_path} | Signers={manifest['uniqueSigners']} | "
        f"MeanHandRate={manifest['meanHandRate']:.1%} | Skipped={len(skipped)}"
    )


if __name__ == "__main__":
    main()
