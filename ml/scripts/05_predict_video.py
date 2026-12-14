"""Test any .mp4 gesture video (single word or multi-sign sequence) via sliding-window TFLite."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys
from typing import Any, Dict, List, Sequence

import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from ml.src.features import WINDOW_STEPS, build_sequence_30x262, extract_static_frame_262, finalize_temporal_262
from ml.src.model import create_tflite_interpreter, softmax_logits
from ml.src.primary_signer import DetectedHand, PrimarySignerConfig, PrimarySignerTracker


def decode_sliding_window_probs(
    window_probs: Sequence[np.ndarray],
    window_times_ms: Sequence[int],
    labels: Sequence[str],
    threshold: float = 0.80,
    margin: float = 0.20,
    min_hold_ms: int = 500,
    cooldown_ms: int = 700,
) -> Dict[str, Any]:
    """Decode continuous stream of sliding-window softmax probs into ordered locked words.

    Mirrors `WordLockDecoder` (`threshold`, `margin`, `minHoldMs`, `cooldownMs`) so video
    evaluation matches live Android camera behavior.
    """
    none_idx = labels.index("none") if "none" in labels else 0
    locked_events: List[Dict[str, Any]] = []
    timeline: List[Dict[str, Any]] = []

    hold_word: str | None = None
    hold_start_ms = 0
    cooldown_until_ms = -10**9

    for probs_raw, t_ms in zip(window_probs, window_times_ms):
        probs = np.asarray(probs_raw, dtype=np.float64)
        order = np.argsort(-probs)
        top1_idx = int(order[0])
        top1_p = float(probs[top1_idx])
        top2_p = float(probs[int(order[1])]) if len(order) > 1 else 0.0
        top_word = str(labels[top1_idx])

        timeline.append(
            {
                "tMs": int(t_ms),
                "top1": top_word,
                "p1": round(top1_p, 4),
                "top2": str(labels[int(order[1])]) if len(order) > 1 else "none",
                "p2": round(top2_p, 4),
            }
        )

        if t_ms < cooldown_until_ms:
            hold_word = None
            continue

        passes = top1_idx != none_idx and top1_p >= threshold and (top1_p - top2_p) >= margin
        if not passes:
            hold_word = None
            continue

        if hold_word != top_word:
            hold_word = top_word
            hold_start_ms = int(t_ms)
            continue

        if int(t_ms) - hold_start_ms >= min_hold_ms:
            locked_events.append(
                {
                    "word": top_word,
                    "tStartMs": hold_start_ms,
                    "tLockMs": int(t_ms),
                    "confidence": round(top1_p, 4),
                }
            )
            hold_word = None
            cooldown_until_ms = int(t_ms) + cooldown_ms

    return {
        "lockedWords": [e["word"] for e in locked_events],
        "lockedEvents": locked_events,
        "timeline": timeline,
    }


def _build_sliding_windows(
    selections: list,
    timestamps_ms: list[int],
    window_steps: int = WINDOW_STEPS,
    stride_steps: int = 5,
) -> tuple[list[np.ndarray], list[int]]:
    """Convert raw video selections into 30-fps sliding windows (supports short & long videos)."""
    if not selections:
        return [], []

    # Normalize variable video FPS onto uniform ~30 FPS timeline (~33.3ms/step)
    duration_ms = max(timestamps_ms[-1] - timestamps_ms[0], 1000)
    target_total_steps = max(window_steps, int(round(duration_ms / 33.333)))
    uniform_idx = np.round(np.linspace(0, len(selections) - 1, target_total_steps)).astype(int)
    uniform_sel = [selections[int(i)] for i in uniform_idx]
    uniform_ts = [int(round(t)) for t in np.linspace(0, duration_ms, target_total_steps)]

    windows: list[np.ndarray] = []
    win_times: list[int] = []
    static_frames = [extract_static_frame_262(sel) for sel in uniform_sel]

    if len(static_frames) <= window_steps:
        seq = build_sequence_30x262(uniform_sel, target_steps=window_steps)
        windows.append(seq)
        win_times.append(uniform_ts[-1])
        return windows, win_times

    for end_idx in range(window_steps, len(static_frames) + 1, stride_steps):
        chunk = np.stack(static_frames[end_idx - window_steps : end_idx], axis=0)
        windows.append(finalize_temporal_262(chunk))
        win_times.append(uniform_ts[end_idx - 1])

    # Always include tail window so a sign right at the end of the video is never missed
    if (len(static_frames) - window_steps) % stride_steps != 0:
        chunk = np.stack(static_frames[-window_steps:], axis=0)
        windows.append(finalize_temporal_262(chunk))
        win_times.append(uniform_ts[-1])

    return windows, win_times


def main() -> None:
    parser = argparse.ArgumentParser(description="Run sliding-window VSL inference on an .mp4 video.")
    parser.add_argument("--video", required=True, help="Path to input .mp4 video")
    parser.add_argument("--bundle-dir", default=str(REPO_ROOT / "recognizer-bundle"))
    parser.add_argument("--config", default=str(REPO_ROOT / "ml/config/vsl_hcm_v1.json"))
    parser.add_argument("--hand-model", required=True, help="Path to hand_landmarker.task")
    parser.add_argument("--pose-model", required=True, help="Path to pose_landmarker_lite.task")
    parser.add_argument("--stride", type=int, default=5, help="Sliding window stride at 30 FPS (default 5 ~= 167ms)")
    parser.add_argument("--out-json", default="", help="Optional JSON output report path")
    args = parser.parse_args()

    import cv2
    import mediapipe as mp
    from mediapipe.tasks import python as mp_python
    from mediapipe.tasks.python import vision

    bundle_dir = Path(args.bundle_dir)
    labels: List[str] = json.loads((bundle_dir / "labels.json").read_text(encoding="utf-8"))
    meta: Dict[str, Any] = json.loads((bundle_dir / "meta.json").read_text(encoding="utf-8"))
    tflite_path = bundle_dir / "model.tflite"

    cfg = json.loads(Path(args.config).read_text(encoding="utf-8"))
    ps = cfg["primarySigner"]
    tracker = PrimarySignerTracker(
        PrimarySignerConfig(
            num_poses=int(ps["numPoses"]),
            num_hands=int(ps["numHands"]),
            min_pose_visibility=float(ps["minPoseVisibility"]),
            min_shoulder_width=float(ps["minShoulderWidth"]),
            center_target_x=float(ps["centerTargetX"]),
            center_target_y=float(ps["centerTargetY"]),
            tracking_hysteresis_max_jump=float(ps["trackingHysteresisMaxJump"]),
            wrist_match_radius_torso_ratio=float(ps["wristMatchRadiusTorsoRatio"]),
        )
    )

    cap = cv2.VideoCapture(args.video)
    if not cap.isOpened():
        raise SystemExit(f"Khong mo duoc video: {args.video}")
    fps = float(cap.get(cv2.CAP_PROP_FPS) or 30.0)
    if not np.isfinite(fps) or fps <= 1.0 or fps > 120.0:
        fps = 30.0

    pose_opts = vision.PoseLandmarkerOptions(
        base_options=mp_python.BaseOptions(model_asset_path=args.pose_model),
        running_mode=vision.RunningMode.IMAGE,
        num_poses=tracker.cfg.num_poses,
        min_pose_detection_confidence=0.4,
    )
    hand_opts = vision.HandLandmarkerOptions(
        base_options=mp_python.BaseOptions(model_asset_path=args.hand_model),
        running_mode=vision.RunningMode.IMAGE,
        num_hands=tracker.cfg.num_hands,
        min_hand_detection_confidence=0.4,
    )

    selections = []
    timestamps_ms: List[int] = []
    luma_values: List[float] = []
    hand_frames = 0
    pose_frames = 0

    with (
        vision.PoseLandmarker.create_from_options(pose_opts) as pose_lm,
        vision.HandLandmarker.create_from_options(hand_opts) as hand_lm,
    ):
        frame_idx = 0
        while True:
            ok, bgr = cap.read()
            if not ok:
                break
            gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
            luma_values.append(float(np.mean(gray)))

            rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
            mp_img = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
            pose_res = pose_lm.detect(mp_img)
            hand_res = hand_lm.detect(mp_img)

            poses = [
                np.array(
                    [
                        [
                            lm.x,
                            lm.y,
                            lm.z,
                            1.0 if getattr(lm, "visibility", None) is None else float(lm.visibility),
                        ]
                        for lm in p[:33]
                    ],
                    dtype=np.float32,
                )
                for p in (getattr(pose_res, "pose_landmarks", []) or [])
                if len(p) >= 33
            ]
            hands: List[DetectedHand] = []
            hand_lists = getattr(hand_res, "hand_landmarks", []) or []
            handed_lists = getattr(hand_res, "handedness", []) or []
            for idx, hl in enumerate(hand_lists):
                if len(hl) < 21:
                    continue
                pts = np.array([[lm.x, lm.y, lm.z] for lm in hl[:21]], dtype=np.float32)
                cat = handed_lists[idx][0] if idx < len(handed_lists) and handed_lists[idx] else None
                raw_name = getattr(cat, "category_name", None) if cat is not None else None
                raw_score = getattr(cat, "score", None) if cat is not None else None
                hands.append(
                    DetectedHand(
                        landmarks=pts,
                        handedness=str(raw_name or "").lower(),
                        score=0.9 if raw_score is None else float(raw_score),
                    )
                )

            sel = tracker.process_frame(poses=poses, hands=hands)
            selections.append(sel)
            timestamps_ms.append(int(round(frame_idx * 1000.0 / fps)))
            if sel.has_primary_pose:
                pose_frames += 1
            if sel.has_left_hand or sel.has_right_hand:
                hand_frames += 1
            frame_idx += 1
    cap.release()

    windows, win_times = _build_sliding_windows(selections, timestamps_ms, stride_steps=args.stride)
    interp = create_tflite_interpreter(tflite_path)
    in_det = interp.get_input_details()[0]
    out_det = interp.get_output_details()[0]
    win_probs = []
    for w in windows:
        interp.set_tensor(in_det["index"], np.asarray(w, dtype=np.float32)[None, :, :])
        interp.invoke()
        logits = np.asarray(interp.get_tensor(out_det["index"])[0], dtype=np.float32)
        win_probs.append(softmax_logits(logits))

    # Single short isolated clip fallback check when video has only 1 window
    if len(win_probs) == 1:
        p = win_probs[0]
        order = np.argsort(-p)
        top1_idx = int(order[0])
        top1_p = float(p[top1_idx])
        top2_p = float(p[int(order[1])])
        top_w = labels[top1_idx]
        decoded = {
            "lockedWords": [top_w]
            if (top_w != "none" and top1_p >= float(meta["threshold"]) and (top1_p - top2_p) >= float(meta["margin"]))
            else [],
            "lockedEvents": [
                {"word": top_w, "tStartMs": 0, "tLockMs": win_times[0], "confidence": round(top1_p, 4)}
            ]
            if top_w != "none"
            else [],
            "timeline": [{"tMs": win_times[0], "top1": top_w, "p1": round(top1_p, 4), "top2": labels[int(order[1])], "p2": round(top2_p, 4)}],
        }
    else:
        decoded = decode_sliding_window_probs(
            window_probs=win_probs,
            window_times_ms=win_times,
            labels=labels,
            threshold=float(meta["threshold"]),
            margin=float(meta["margin"]),
            min_hold_ms=int(meta["minHoldMs"]),
            cooldown_ms=int(meta["cooldownMs"]),
        )

    mean_luma = float(np.mean(luma_values)) if luma_values else 0.0
    summary = {
        "video": args.video,
        "frames": len(selections),
        "fps": round(fps, 2),
        "meanBrightness": round(mean_luma, 1),
        "poseDetectionRate": round(pose_frames / max(len(selections), 1), 4),
        "handDetectionRate": round(hand_frames / max(len(selections), 1), 4),
        "windowsEvaluated": len(windows),
        **decoded,
    }

    print(f"Video: {args.video} | Frames={summary['frames']} | Brightness={summary['meanBrightness']}")
    print(f"Primary Pose={summary['poseDetectionRate']:.1%} | Hands={summary['handDetectionRate']:.1%} | Windows={len(windows)}")
    print(f"Chuoi tu khoa duoc: {summary['lockedWords']}")
    for ev in summary["lockedEvents"]:
        print(f"  - [{ev['tStartMs']}ms -> {ev['tLockMs']}ms] {ev['word']} ({ev['confidence']:.1%})")

    if args.out_json:
        Path(args.out_json).write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
