"""Torso-normalized 262-dimensional feature extraction for VSL-HCM (30 x 262)."""

from __future__ import annotations

import math
from typing import Sequence

import numpy as np

from .primary_signer import PrimaryFrameSelection


FEATURE_DIM = 262
FEATURE_DIM_310 = 310
WINDOW_STEPS = 30

# 15 consecutive joint-angle triplets (a, b, c) per hand -> cos(angle(b-a, c-b))
HAND_ANGLE_TRIPLETS: tuple[tuple[int, int, int], ...] = (
    (0, 1, 2), (1, 2, 3), (2, 3, 4),        # Thumb
    (0, 5, 6), (5, 6, 7), (6, 7, 8),        # Index
    (0, 9, 10), (9, 10, 11), (10, 11, 12),  # Middle
    (0, 13, 14), (13, 14, 15), (14, 15, 16),# Ring
    (0, 17, 18), (17, 18, 19), (18, 19, 20),# Pinky
)

# 6 fingertip splay pairs from wrist (0) -> cos(angle(p[i]-p[0], p[j]-p[0]))
HAND_SPLAY_PAIRS: tuple[tuple[int, int], ...] = (
    (4, 8), (8, 12), (12, 16), (16, 20), (4, 12), (4, 20),
)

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


def _cos_between_3d(u: np.ndarray, v: np.ndarray) -> float:
    nu = float(math.sqrt(float(np.dot(u, u))))
    nv = float(math.sqrt(float(np.dot(v, v))))
    if nu < 1e-6 or nv < 1e-6:
        return 0.0
    val = float(np.dot(u, v)) / (nu * nv)
    return max(-1.0, min(1.0, val))


def _compute_hand_geom_24(hand_pts: np.ndarray | None) -> np.ndarray:
    """Compute 24 geometric hand features: 15 finger joint cosines + 6 splay cosines + 3 palm normal."""
    out = np.zeros(24, dtype=np.float32)
    if hand_pts is None:
        return out
    k = 0
    for a, b, c in HAND_ANGLE_TRIPLETS:
        out[k] = _cos_between_3d(hand_pts[b] - hand_pts[a], hand_pts[c] - hand_pts[b])
        k += 1
    w = hand_pts[0]
    for i, j in HAND_SPLAY_PAIRS:
        out[k] = _cos_between_3d(hand_pts[i] - w, hand_pts[j] - w)
        k += 1
    u = hand_pts[5] - w
    v = hand_pts[17] - w
    nx = float(u[1] * v[2] - u[2] * v[1])
    ny = float(u[2] * v[0] - u[0] * v[2])
    nz = float(u[0] * v[1] - u[1] * v[0])
    norm = math.sqrt(nx * nx + ny * ny + nz * nz)
    if norm >= 1e-6:
        out[21] = nx / norm
        out[22] = ny / norm
        out[23] = nz / norm
    return out


def expand_sequence_262_to_310(seq262: np.ndarray) -> np.ndarray:
    """Append 48 hand-geometry features (262..309) to a finalized (T, 262) sequence.

    Matches Kotlin `FeatureExtractor262.expandSequence262To310Flat` 1:1.
    """
    arr = np.asarray(seq262, dtype=np.float32)
    if arr.ndim != 2 or arr.shape[1] not in (FEATURE_DIM, FEATURE_DIM_310):
        raise ValueError(f"Expected shape (T, {FEATURE_DIM}) or (T, {FEATURE_DIM_310}), got {arr.shape}")
    base = arr[:, :FEATURE_DIM]
    steps = base.shape[0]
    out = np.zeros((steps, FEATURE_DIM_310), dtype=np.float32)
    out[:, :FEATURE_DIM] = base
    for t in range(steps):
        if base[t, 258] > 0.5:
            out[t, 262:286] = _compute_hand_geom_24(base[t, 0:63].reshape(21, 3))
        if base[t, 259] > 0.5:
            out[t, 286:310] = _compute_hand_geom_24(base[t, 63:126].reshape(21, 3))
    return np.nan_to_num(out, nan=0.0, posinf=COORD_CLIP, neginf=-COORD_CLIP).astype(np.float32)


def finalize_temporal_262(seq: np.ndarray) -> np.ndarray:
    """Recompute velocities (159..248), semantic distances (249..257), and optional 310-dim hand geometry."""
    raw = np.asarray(seq, dtype=np.float32)
    if raw.ndim != 2 or raw.shape[1] not in (FEATURE_DIM, FEATURE_DIM_310):
        raise ValueError(f"Expected shape (T, {FEATURE_DIM}) or (T, {FEATURE_DIM_310}), got {raw.shape}")
    want_310 = raw.shape[1] == FEATURE_DIM_310
    arr = raw[:, :FEATURE_DIM].copy()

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

    cleaned = np.nan_to_num(arr, nan=0.0, posinf=COORD_CLIP, neginf=-COORD_CLIP).astype(np.float32)
    return expand_sequence_262_to_310(cleaned) if want_310 else cleaned


def _interp_static_pair(f0: np.ndarray, f1: np.ndarray, alpha: float) -> np.ndarray:
    """Linearly interpolate continuous landmarks between two static 262-dim frames.

    Never interpolates a present landmark with zeros (missing hand or cut-off hip).
    Matches Kotlin `FeatureExtractor262.interpStaticPair` 1:1.
    """
    if alpha <= 1e-6:
        return f0.copy()
    if alpha >= 1.0 - 1e-6:
        return f1.copy()

    w0 = np.float32(1.0 - alpha)
    w1 = np.float32(alpha)
    nearest = f0 if alpha < 0.5 else f1
    out = np.zeros(FEATURE_DIM, dtype=np.float32)

    # Left hand [0..62] + has_l [258]
    if f0[258] > 0.5 and f1[258] > 0.5:
        out[0:63] = w0 * f0[0:63] + w1 * f1[0:63]
        out[258] = 1.0
    else:
        out[0:63] = nearest[0:63]
        out[258] = nearest[258]

    # Right hand [63..125] + has_r [259]
    if f0[259] > 0.5 and f1[259] > 0.5:
        out[63:126] = w0 * f0[63:126] + w1 * f1[63:126]
        out[259] = 1.0
    else:
        out[63:126] = nearest[63:126]
        out[259] = nearest[259]

    # Upper pose [126..158] (11 joints x 3) + has_p [260] + pose_score [261]
    if f0[260] > 0.5 and f1[260] > 0.5:
        for j in range(len(UPPER_POSE_INDICES)):
            off = 126 + j * 3
            p0_ok = (abs(float(f0[off])) + abs(float(f0[off + 1])) + abs(float(f0[off + 2]))) > 1e-6
            p1_ok = (abs(float(f1[off])) + abs(float(f1[off + 1])) + abs(float(f1[off + 2]))) > 1e-6
            if p0_ok and p1_ok:
                out[off : off + 3] = w0 * f0[off : off + 3] + w1 * f1[off : off + 3]
            else:
                out[off : off + 3] = nearest[off : off + 3]
        out[260] = 1.0
        out[261] = float(w0 * f0[261] + w1 * f1[261])
    else:
        out[126:159] = nearest[126:159]
        out[260] = nearest[260]
        out[261] = nearest[261]

    return out


def resample_static_frames_linear(
    static_frames: Sequence[np.ndarray],
    target_steps: int = WINDOW_STEPS,
) -> np.ndarray:
    """Resample variable-length static 262-dim frames to (target_steps, 262) via linear interpolation.

    Prevents zero-velocity quantization artifacts when live mobile cameras run at 8-15 FPS.
    """
    n = len(static_frames)
    if n == 0:
        return np.zeros((target_steps, FEATURE_DIM), dtype=np.float32)

    if n == 1 or target_steps <= 1:
        f0 = np.asarray(static_frames[0], dtype=np.float32)
        sampled = np.repeat(f0[None, :], target_steps, axis=0)
        return finalize_temporal_262(sampled)

    sampled = np.zeros((target_steps, FEATURE_DIM), dtype=np.float32)
    denom = float(target_steps - 1)
    for t in range(target_steps):
        pos = (float(t) * float(n - 1)) / denom
        i0 = min(max(int(math.floor(pos)), 0), n - 1)
        i1 = min(i0 + 1, n - 1)
        alpha = pos - float(i0)
        sampled[t] = _interp_static_pair(
            np.asarray(static_frames[i0], dtype=np.float32),
            np.asarray(static_frames[i1], dtype=np.float32),
            alpha,
        )
    return finalize_temporal_262(sampled)


def build_sequence_30x262(
    selections: Sequence[PrimaryFrameSelection],
    target_steps: int = WINDOW_STEPS,
) -> np.ndarray:
    """Resample variable-length frame selections smoothly to (30, 262) using linear interpolation."""
    if len(selections) == 0:
        return np.zeros((target_steps, FEATURE_DIM), dtype=np.float32)

    static_frames = [extract_static_frame_262(sel) for sel in selections]
    return resample_static_frames_linear(static_frames, target_steps=target_steps)
