"""Torso-normalized 262-dimensional feature extraction for VSL-HCM (30 x 262)."""

from __future__ import annotations

import math
from typing import Sequence

import numpy as np

from .primary_signer import PrimaryFrameSelection


FEATURE_DIM = 262
WINDOW_STEPS = 30

# 11 upper-body pose landmarks (nose, mouth L/R, shoulders, elbows, wrists, hips)
UPPER_POSE_INDICES: tuple[int, ...] = (0, 9, 10, 11, 12, 13, 14, 15, 16, 23, 24)
# Symmetric upper-body pose joints used for 6-dim motion (nose, left elbow, right elbow)
POSE_MOTION_SUBINDICES: tuple[int, ...] = (0, 5, 6)  # offsets within UPPER_POSE_INDICES
FINGERTIP_INDICES: tuple[int, ...] = (4, 8, 12, 16, 20)

COORD_CLIP = 6.0


def normalize_points(
    points_xyz: np.ndarray,
    shoulder_mid: np.ndarray,
    torso_scale: float,
) -> np.ndarray:
    """Normalize (N, 3) landmarks relative to shoulder midpoint and torso scale."""
    scale = max(float(torso_scale), 1e-4)
    normed = (np.asarray(points_xyz, dtype=np.float32) - shoulder_mid[None, :3]) / scale
    return np.clip(normed, -COORD_CLIP, COORD_CLIP).astype(np.float32)


def extract_static_frame_262(selection: PrimaryFrameSelection) -> np.ndarray:
    """Extract normalized positions, semantic distances, and presence flags for 1 frame.

    Temporal velocities (indices 159..248) are filled after sequence resampling
    by `finalize_temporal_262()` so Python and Android sliding windows share identical Δt.
    """
    out = np.zeros(FEATURE_DIM, dtype=np.float32)
    if not selection.has_primary_pose or selection.pose_landmarks is None:
        return out

    mid = selection.shoulder_mid
    scale = selection.torso_scale

    if selection.left_hand is not None:
        lh = normalize_points(selection.left_hand, mid, scale)
        out[0:63] = lh.reshape(-1)
        out[258] = 1.0
    else:
        lh = None

    if selection.right_hand is not None:
        rh = normalize_points(selection.right_hand, mid, scale)
        out[63:126] = rh.reshape(-1)
        out[259] = 1.0
    else:
        rh = None

    pose_subset_full = selection.pose_landmarks[list(UPPER_POSE_INDICES), :]
    pose_norm = normalize_points(pose_subset_full[:, :3], mid, scale)
    # Zero out invisible joints (e.g., hips cut off on close-up front camera) for cross-camera parity.
    invisible_mask = pose_subset_full[:, 3] < 0.35
    pose_norm[invisible_mask] = 0.0
    out[126:159] = pose_norm.reshape(-1)

    out[260] = 1.0
    out[261] = float(max(0.0, min(1.0, selection.pose_score)))

    _write_semantic_distances(out, lh=lh, rh=rh, nose=pose_norm[0])
    return out


def _dist3d(a: np.ndarray, b: np.ndarray) -> float:
    diff = a - b
    return float(math.sqrt(float(np.dot(diff, diff))))


def _write_semantic_distances(
    vec: np.ndarray,
    lh: np.ndarray | None,
    rh: np.ndarray | None,
    nose: np.ndarray,
) -> None:
    """Write 9 semantic distances at indices 249..257."""
    origin = np.zeros(3, dtype=np.float32)
    vec[249:258] = 0.0

    if lh is not None:
        w_l = lh[0]
        vec[249] = min(_dist3d(w_l, nose), COORD_CLIP)
        vec[250] = min(_dist3d(w_l, origin), COORD_CLIP)
        vec[251] = min(_dist3d(lh[4], lh[8]), COORD_CLIP)
        spread_l = sum(_dist3d(lh[idx], w_l) for idx in FINGERTIP_INDICES) / len(FINGERTIP_INDICES)
        vec[256] = min(spread_l, COORD_CLIP)

    if rh is not None:
        w_r = rh[0]
        vec[252] = min(_dist3d(w_r, nose), COORD_CLIP)
        vec[253] = min(_dist3d(w_r, origin), COORD_CLIP)
        vec[254] = min(_dist3d(rh[4], rh[8]), COORD_CLIP)
        spread_r = sum(_dist3d(rh[idx], w_r) for idx in FINGERTIP_INDICES) / len(FINGERTIP_INDICES)
        vec[257] = min(spread_r, COORD_CLIP)

    if lh is not None and rh is not None:
        vec[255] = min(_dist3d(lh[0], rh[0]), COORD_CLIP)


def finalize_temporal_262(seq: np.ndarray) -> np.ndarray:
    """Recompute velocities (159..248) and semantic distances (249..257) across T steps."""
    arr = np.asarray(seq, dtype=np.float32).copy()
    if arr.ndim != 2 or arr.shape[1] != FEATURE_DIM:
        raise ValueError(f"Expected shape (T, {FEATURE_DIM}), got {arr.shape}")

    steps = arr.shape[0]
    arr[:, 159:249] = 0.0

    for t in range(steps):
        has_l = arr[t, 258] > 0.5
        has_r = arr[t, 259] > 0.5
        has_p = arr[t, 260] > 0.5

        lh = arr[t, 0:63].reshape(21, 3) if has_l else None
        rh = arr[t, 63:126].reshape(21, 3) if has_r else None
        pose_norm = arr[t, 126:159].reshape(len(UPPER_POSE_INDICES), 3) if has_p else np.zeros((11, 3), dtype=np.float32)

        if has_p:
            _write_semantic_distances(arr[t], lh=lh, rh=rh, nose=pose_norm[0])
        else:
            arr[t, 249:258] = 0.0

        if t == 0:
            continue

        if has_l and arr[t - 1, 258] > 0.5:
            prev_lh = arr[t - 1, 0:63].reshape(21, 3)
            vel_l = np.clip(lh[:, :2] - prev_lh[:, :2], -COORD_CLIP, COORD_CLIP)
            arr[t, 159:201] = vel_l.reshape(-1)

        if has_r and arr[t - 1, 259] > 0.5:
            prev_rh = arr[t - 1, 63:126].reshape(21, 3)
            vel_r = np.clip(rh[:, :2] - prev_rh[:, :2], -COORD_CLIP, COORD_CLIP)
            arr[t, 201:243] = vel_r.reshape(-1)

        if has_p and arr[t - 1, 260] > 0.5:
            prev_pose = arr[t - 1, 126:159].reshape(len(UPPER_POSE_INDICES), 3)
            sub = list(POSE_MOTION_SUBINDICES)
            vel_p = np.clip(pose_norm[sub, :2] - prev_pose[sub, :2], -COORD_CLIP, COORD_CLIP)
            arr[t, 243:249] = vel_p.reshape(-1)

    return np.nan_to_num(arr, nan=0.0, posinf=COORD_CLIP, neginf=-COORD_CLIP).astype(np.float32)


def build_sequence_30x262(
    selections: Sequence[PrimaryFrameSelection],
    target_steps: int = WINDOW_STEPS,
) -> np.ndarray:
    """Resample variable-length frame selections uniformly to (30, 262)."""
    if len(selections) == 0:
        return np.zeros((target_steps, FEATURE_DIM), dtype=np.float32)

    indices = np.round(np.linspace(0, len(selections) - 1, target_steps)).astype(int)
    sampled = np.stack([extract_static_frame_262(selections[int(i)]) for i in indices], axis=0)
    return finalize_temporal_262(sampled)
