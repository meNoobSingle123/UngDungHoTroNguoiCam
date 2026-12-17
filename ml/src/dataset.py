"""Signer-independent splitting (holdout + GroupKFold) & sliding-window-ready augmentation."""

from __future__ import annotations

from collections import defaultdict
import math
from typing import Dict, List, Sequence, Tuple

import numpy as np

from .features import (
    COORD_CLIP,
    FEATURE_DIM,
    FEATURE_DIM_310,
    UPPER_POSE_INDICES,
    WINDOW_STEPS,
    expand_sequence_262_to_310,
    finalize_temporal_262,
    resample_static_frames_linear,
)


# Symmetric index swaps inside UPPER_POSE_INDICES = (0, 9, 10, 11, 12, 13, 14, 15, 16, 23, 24)
# Pairs: (mouth 1<->2), (shoulder 3<->4), (elbow 5<->6), (wrist 7<->8), (hip 9<->10)
_POSE_MIRROR_PERM = [0, 2, 1, 4, 3, 6, 5, 8, 7, 10, 9]


def signer_independent_split(
    signer_ids: Sequence[str],
    labels: Sequence[int],
    train_ratio: float = 0.70,
    val_ratio: float = 0.15,
    test_ratio: float = 0.15,
    seed: int = 42,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Split sample indices strictly by `signer_id` so no signer crosses splits."""
    if len(signer_ids) != len(labels):
        raise ValueError("signer_ids and labels must have equal length")

    ratio_sum = train_ratio + val_ratio + test_ratio
    if abs(ratio_sum - 1.0) > 1e-4:
        raise ValueError(f"Split ratios must sum to 1.0, got {ratio_sum}")

    signer_to_indices: Dict[str, List[int]] = defaultdict(list)
    for idx, sid in enumerate(signer_ids):
        signer_to_indices[str(sid)].append(idx)

    unique_signers = list(signer_to_indices.keys())
    if len(unique_signers) < 3:
        raise ValueError(
            f"Signer-independent split requires >= 3 unique signers, got {len(unique_signers)}"
        )

    rng = np.random.default_rng(seed)
    rng.shuffle(unique_signers)
    unique_signers.sort(key=lambda s: len({int(labels[i]) for i in signer_to_indices[s]}), reverse=True)

    total = len(unique_signers)
    n_test = max(1, int(round(total * test_ratio)))
    n_val = max(1, int(round(total * val_ratio)))
    if n_test + n_val >= total:
        n_test = 1
        n_val = 1
    n_train = total - n_val - n_test

    train_signers: List[str] = []
    val_signers: List[str] = []
    test_signers: List[str] = []

    for pos, sid in enumerate(unique_signers):
        rem_train = n_train - len(train_signers)
        rem_val = n_val - len(val_signers)
        rem_test = n_test - len(test_signers)

        bucket = pos % 7
        if bucket == 6 and rem_test > 0:
            test_signers.append(sid)
        elif bucket == 5 and rem_val > 0:
            val_signers.append(sid)
        elif rem_train > 0:
            train_signers.append(sid)
        elif rem_val > 0:
            val_signers.append(sid)
        else:
            test_signers.append(sid)

    assert set(train_signers).isdisjoint(val_signers)
    assert set(train_signers).isdisjoint(test_signers)
    assert set(val_signers).isdisjoint(test_signers)

    train_idx = np.array([i for s in train_signers for i in signer_to_indices[s]], dtype=np.int64)
    val_idx = np.array([i for s in val_signers for i in signer_to_indices[s]], dtype=np.int64)
    test_idx = np.array([i for s in test_signers for i in signer_to_indices[s]], dtype=np.int64)
    return train_idx, val_idx, test_idx


def group_kfold_splits(
    signer_ids: Sequence[str],
    labels: Sequence[int],
    n_folds: int = 5,
    seed: int = 42,
) -> List[Tuple[np.ndarray, np.ndarray, np.ndarray]]:
    """Generate K signer-independent (train, val, test) folds across distinct signer groups."""
    if len(signer_ids) != len(labels):
        raise ValueError("signer_ids and labels must have equal length")

    signer_to_indices: Dict[str, List[int]] = defaultdict(list)
    for idx, sid in enumerate(signer_ids):
        signer_to_indices[str(sid)].append(idx)

    unique_signers = list(signer_to_indices.keys())
    if len(unique_signers) < 3:
        raise ValueError(f"GroupKFold requires >= 3 unique signers, got {len(unique_signers)}")

    k = min(max(3, int(n_folds)), len(unique_signers))
    rng = np.random.default_rng(seed)
    rng.shuffle(unique_signers)
    unique_signers.sort(key=lambda s: len({int(labels[i]) for i in signer_to_indices[s]}), reverse=True)

    buckets: List[List[str]] = [[] for _ in range(k)]
    for pos, sid in enumerate(unique_signers):
        buckets[pos % k].append(sid)

    folds: List[Tuple[np.ndarray, np.ndarray, np.ndarray]] = []
    for f_idx in range(k):
        test_signers = buckets[f_idx]
        val_signers = buckets[(f_idx + 1) % k]
        train_signers = [
            s for b_idx, b in enumerate(buckets) if b_idx not in (f_idx, (f_idx + 1) % k) for s in b
        ]
        assert set(train_signers).isdisjoint(val_signers)
        assert set(train_signers).isdisjoint(test_signers)
        assert set(val_signers).isdisjoint(test_signers)

        folds.append(
            (
                np.array([i for s in train_signers for i in signer_to_indices[s]], dtype=np.int64),
                np.array([i for s in val_signers for i in signer_to_indices[s]], dtype=np.int64),
                np.array([i for s in test_signers for i in signer_to_indices[s]], dtype=np.int64),
            )
        )
    return folds


def augment_sequence_262(
    seq: np.ndarray,
    rng: np.random.Generator,
    allow_mirror: bool = True,
    hand_drop_prob: float = 0.25,
    resting_hand_drop_prob: float = 0.25,
) -> np.ndarray:
    """Apply realistic live-camera & skeleton augmentations and recompute temporal features.

    Simulates:
    - varying signing speed, sliding-window sub-crops (partial/live camera windows), & phase shifts,
    - mobile low-FPS capture (8-18 FPS) resampled linearly to 30 steps,
    - front-camera close-up framing (hips cut off below frame),
    - brief dim-light / motion-blur hand detection drops (1-2 frames),
    - one-handed phone holding (full resting-hand dropout for 1-handed signs),
    - scale/distance, camera tilt (+/-18 deg), mild vertical perspective foreshortening, jitter, and mirroring.
    """
    arr = np.asarray(seq, dtype=np.float32)
    if arr.ndim != 2 or arr.shape[0] != WINDOW_STEPS or arr.shape[1] not in (FEATURE_DIM, FEATURE_DIM_310):
        raise ValueError(
            f"Expected ({WINDOW_STEPS}, {FEATURE_DIM}) or ({WINDOW_STEPS}, {FEATURE_DIM_310}), got {arr.shape}"
        )
    want_310 = arr.shape[1] == FEATURE_DIM_310
    base_arr = arr[:, :FEATURE_DIM]

    # 1. Temporal augmentation: mix of sliding sub-window crop, low-FPS subsampling, and speed warp
    mode_p = float(rng.random())
    if mode_p < 0.30:
        # Sub-window crop (60%-92% of clip) to match live rolling-window framing on Android
        crop_len = int(rng.integers(int(WINDOW_STEPS * 0.60), max(int(WINDOW_STEPS * 0.92), 19)))
        start = int(rng.integers(0, WINDOW_STEPS - crop_len + 1))
        warped = resample_static_frames_linear(base_arr[start : start + crop_len], target_steps=WINDOW_STEPS)
    elif mode_p < 0.55:
        # Simulate Android CPU camera at 8-18 FPS followed by linear resampling
        sim_frames = int(rng.integers(8, 19))
        sub_idx = np.round(np.linspace(0, WINDOW_STEPS - 1, sim_frames)).astype(int)
        warped = resample_static_frames_linear(base_arr[sub_idx], target_steps=WINDOW_STEPS)
    else:
        speed = float(rng.uniform(0.75, 1.30))
        shift_frames = float(rng.uniform(-4.0, 4.0))
        center = (WINDOW_STEPS - 1) * 0.5
        grid = center + (np.arange(WINDOW_STEPS, dtype=np.float32) - center) / speed + shift_frames
        idx = np.clip(np.round(grid), 0, WINDOW_STEPS - 1).astype(int)
        warped = base_arr[idx].copy()

    # 2. Spatial scale, 2D in-plane tilt (+/-18 deg), mild vertical perspective warp, and jitter
    scale = float(rng.uniform(0.85, 1.16))
    y_aspect_warp = float(rng.uniform(0.88, 1.12))
    angle = math.radians(float(rng.uniform(-18.0, 18.0)))
    cos_a, sin_a = math.cos(angle), math.sin(angle)
    jitter_std = 0.009
    drop_hips = float(rng.random()) < 0.40

    for t in range(WINDOW_STEPS):
        has_p = warped[t, 260] > 0.5
        if not has_p:
            continue

        if warped[t, 258] > 0.5:
            lh = warped[t, 0:63].reshape(21, 3)
            _transform_pts_inplace(lh, scale, y_aspect_warp, cos_a, sin_a, jitter_std, rng)
            warped[t, 0:63] = lh.reshape(-1)

        if warped[t, 259] > 0.5:
            rh = warped[t, 63:126].reshape(21, 3)
            _transform_pts_inplace(rh, scale, y_aspect_warp, cos_a, sin_a, jitter_std, rng)
            warped[t, 63:126] = rh.reshape(-1)

        pose = warped[t, 126:159].reshape(len(UPPER_POSE_INDICES), 3)
        # Preserve zeroed invisible joints instead of injecting noise on missing hips
        pose_present = np.any(pose != 0.0, axis=1)
        _transform_pts_inplace(pose, scale, y_aspect_warp, cos_a, sin_a, jitter_std * 0.6, rng)
        pose[~pose_present] = 0.0
        if drop_hips:
            # Indices 9, 10 in UPPER_POSE_INDICES correspond to hips (23, 24)
            pose[9:11] = 0.0
        warped[t, 126:159] = pose.reshape(-1)

    # 3. Simulate one-handed phone holding by dropping the low, idle resting hand on 1-handed signs
    if resting_hand_drop_prob > 0.0 and float(rng.random()) < resting_hand_drop_prob:
        _maybe_drop_resting_hand_inplace(warped)

    # 4. Simulate brief 1-2 frame MediaPipe hand misses in low light / motion blur
    if hand_drop_prob > 0.0 and float(rng.random()) < hand_drop_prob:
        hand_steps = np.where((warped[:, 258] > 0.5) | (warped[:, 259] > 0.5))[0]
        if len(hand_steps) >= 6:
            drop_count = int(rng.integers(1, 3))
            drop_idx = rng.choice(hand_steps, size=min(drop_count, len(hand_steps) - 4), replace=False)
            for dt in drop_idx:
                warped[int(dt), 0:126] = 0.0
                warped[int(dt), 258:260] = 0.0

    # 5. Optional left/right handedness mirror
    if allow_mirror and float(rng.random()) < 0.35:
        warped = mirror_sequence_262(warped)

    final262 = finalize_temporal_262(warped)
    return expand_sequence_262_to_310(final262) if want_310 else final262


def _hand_activity_and_height(seq: np.ndarray, start_col: int, flag_col: int) -> tuple[float, float]:
    """Return (total wrist 2D path length, median wrist y) for one hand across a sequence."""
    valid = seq[:, flag_col] > 0.5
    if int(np.sum(valid)) < 3:
        return 0.0, 2.0
    wrists = seq[valid, start_col : start_col + 2]
    diffs = np.diff(wrists, axis=0)
    path_len = float(np.sum(np.linalg.norm(diffs, axis=1)))
    med_y = float(np.median(wrists[:, 1]))
    return path_len, med_y


def _maybe_drop_resting_hand_inplace(seq: np.ndarray) -> None:
    """Drop the clearly idle, low resting hand on 1-handed signs while preserving 2-handed signs."""
    l_act, l_y = _hand_activity_and_height(seq, 0, 258)
    r_act, r_y = _hand_activity_and_height(seq, 63, 259)
    if l_act <= 0.0 or r_act <= 0.0:
        return

    # Drop left hand only if right hand is clearly dominant AND left hand stays low/resting
    if r_act >= max(0.35, l_act * 2.2) and l_y >= 0.65:
        seq[:, 0:63] = 0.0
        seq[:, 258] = 0.0
    elif l_act >= max(0.35, r_act * 2.2) and r_y >= 0.65:
        seq[:, 63:126] = 0.0
        seq[:, 259] = 0.0


def _transform_pts_inplace(
    pts: np.ndarray,
    scale: float,
    y_aspect_warp: float,
    cos_a: float,
    sin_a: float,
    jitter_std: float,
    rng: np.random.Generator,
) -> None:
    x = pts[:, 0] * scale
    y = pts[:, 1] * scale * y_aspect_warp
    rx = x * cos_a - y * sin_a
    ry = x * sin_a + y * cos_a
    pts[:, 0] = rx
    pts[:, 1] = ry
    pts[:, 2] = pts[:, 2] * scale
    if jitter_std > 0.0:
        pts += rng.normal(0.0, jitter_std, size=pts.shape).astype(np.float32)
    np.clip(pts, -COORD_CLIP, COORD_CLIP, out=pts)


def mirror_sequence_262(seq: np.ndarray) -> np.ndarray:
    """Horizontally mirror normalized sequence and swap left<->right channels."""
    out = np.asarray(seq, dtype=np.float32).copy()
    for t in range(out.shape[0]):
        if out[t, 260] <= 0.5:
            continue

        lh = out[t, 0:63].reshape(21, 3).copy()
        rh = out[t, 63:126].reshape(21, 3).copy()
        has_l = float(out[t, 258])
        has_r = float(out[t, 259])

        if has_l > 0.5:
            lh[:, 0] = -lh[:, 0]
        if has_r > 0.5:
            rh[:, 0] = -rh[:, 0]

        out[t, 0:63] = rh.reshape(-1)
        out[t, 63:126] = lh.reshape(-1)
        out[t, 258] = has_r
        out[t, 259] = has_l

        pose = out[t, 126:159].reshape(len(UPPER_POSE_INDICES), 3).copy()
        pose[:, 0] = -pose[:, 0]
        pose = pose[_POSE_MIRROR_PERM]
        out[t, 126:159] = pose.reshape(-1)

    return finalize_temporal_262(out)


def synthesize_hard_none_samples(
    X_train_base: np.ndarray,
    y_train_base: np.ndarray,
    none_index: int = 0,
    target_count: int = 160,
    seed: int = 42,
) -> Tuple[np.ndarray, np.ndarray]:
    """Synthesize realistic idle, transition, and incomplete-sign `none` negatives from training clips.

    Helps suppress false-positive word locks when the user pauses, rests hands, or starts raising a hand.
    """
    out_dim = int(X_train_base.shape[2]) if X_train_base.ndim == 3 and len(X_train_base) > 0 else FEATURE_DIM
    if len(X_train_base) == 0 or target_count <= 0:
        return (
            np.zeros((0, WINDOW_STEPS, out_dim), dtype=np.float32),
            np.zeros((0,), dtype=np.int64),
        )
    want_310 = out_dim == FEATURE_DIM_310

    rng = np.random.default_rng(seed)
    word_indices = np.flatnonzero(y_train_base != none_index)
    pool = word_indices if len(word_indices) > 0 else np.arange(len(X_train_base))

    samples: List[np.ndarray] = []
    for k in range(int(target_count)):
        src = np.asarray(X_train_base[int(pool[int(rng.integers(0, len(pool)))])], dtype=np.float32)[:, :FEATURE_DIM]
        mode = k % 4
        if mode == 0:
            # Neutral resting/start pose held still with slight breathing jitter (first 1-3 frames)
            edge_idx = int(rng.integers(0, 3))
            base_frame = src[edge_idx].copy()
            seq = np.repeat(base_frame[None, :], WINDOW_STEPS, axis=0)
            noise = rng.normal(0.0, 0.004, size=(WINDOW_STEPS, 159)).astype(np.float32)
            mask_nonzero = seq[:, :159] != 0.0
            seq[:, :159] = np.clip(seq[:, :159] + noise * mask_nonzero, -COORD_CLIP, COORD_CLIP)
            seq = finalize_temporal_262(seq)
        elif mode == 1:
            # Transition / incomplete raising edge (first 20% or last 20% of clip only)
            seg_len = int(rng.integers(4, 8))
            seg = src[:seg_len] if float(rng.random()) < 0.5 else src[WINDOW_STEPS - seg_len :]
            seq = resample_static_frames_linear(seg, target_steps=WINDOW_STEPS)
        elif mode == 2:
            # Pose-only idle (hands lowered out of frame, common between two signs)
            seq = src.copy()
            seq[:, 0:126] = 0.0
            seq[:, 258:260] = 0.0
            seq = finalize_temporal_262(seq)
        else:
            # Cross-clip random splice (first 6 frames of clip A + last 6 of clip B = transition)
            src_b = np.asarray(X_train_base[int(pool[int(rng.integers(0, len(pool)))])], dtype=np.float32)[:, :FEATURE_DIM]
            spliced = np.concatenate([src[:6], src_b[-6:]], axis=0)
            seq = resample_static_frames_linear(spliced, target_steps=WINDOW_STEPS)
        samples.append(expand_sequence_262_to_310(seq) if want_310 else seq)

    X_neg = np.stack(samples, axis=0).astype(np.float32)
    y_neg = np.full(len(samples), int(none_index), dtype=np.int64)
    return X_neg, y_neg
