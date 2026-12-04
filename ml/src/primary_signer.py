"""Primary-signer isolation and pose-anchored hand matching.

Prevents bystanders or people walking past behind/at the frame edges from
hijacking hand tracking while keeping lock on the central signer.
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Optional, Sequence

import numpy as np


POSE_NOSE = 0
POSE_LEFT_SHOULDER = 11
POSE_RIGHT_SHOULDER = 12
POSE_LEFT_WRIST = 15
POSE_RIGHT_WRIST = 16
POSE_LEFT_HIP = 23
POSE_RIGHT_HIP = 24


@dataclass(frozen=True)
class PrimarySignerConfig:
    """Thresholds controlling primary-signer selection and wrist matching."""

    num_poses: int = 3
    num_hands: int = 4
    min_pose_visibility: float = 0.35
    min_shoulder_width: float = 0.08
    center_target_x: float = 0.50
    center_target_y: float = 0.45
    tracking_hysteresis_max_jump: float = 0.18
    wrist_match_radius_torso_ratio: float = 0.55
    min_wrist_visibility: float = 0.25
    max_lost_frames_before_unlock: int = 8


@dataclass(frozen=True)
class DetectedHand:
    """Single MediaPipe hand detection."""

    landmarks: np.ndarray  # shape (21, 3), normalized image coordinates
    handedness: str = ""   # "left" | "right" | ""
    score: float = 1.0


@dataclass(frozen=True)
class PrimaryFrameSelection:
    """Filtered landmarks belonging strictly to the central primary signer."""

    pose_landmarks: Optional[np.ndarray]  # shape (33, 4) -> x, y, z, visibility
    pose_score: float
    left_hand: Optional[np.ndarray]       # shape (21, 3)
    right_hand: Optional[np.ndarray]      # shape (21, 3)
    shoulder_mid: np.ndarray              # shape (3,)
    torso_scale: float

    @property
    def has_primary_pose(self) -> bool:
        return self.pose_landmarks is not None

    @property
    def has_left_hand(self) -> bool:
        return self.left_hand is not None

    @property
    def has_right_hand(self) -> bool:
        return self.right_hand is not None


def _ensure_pose_array(pose: np.ndarray) -> np.ndarray:
    arr = np.asarray(pose, dtype=np.float32)
    if arr.shape == (33, 3):
        vis = np.ones((33, 1), dtype=np.float32)
        return np.concatenate([arr, vis], axis=1)
    if arr.shape != (33, 4):
        raise ValueError(f"Expected pose shape (33, 4) or (33, 3), got {arr.shape}")
    return arr


def compute_pose_reference(pose4: np.ndarray) -> tuple[np.ndarray, float, float]:
    """Compute shoulder midpoint, shoulder width, and torso scale."""
    l_sh = pose4[POSE_LEFT_SHOULDER]
    r_sh = pose4[POSE_RIGHT_SHOULDER]
    shoulder_mid = (l_sh[:3] + r_sh[:3]) * 0.5
    shoulder_w = float(math.hypot(float(l_sh[0] - r_sh[0]), float(l_sh[1] - r_sh[1])))

    torso_h = 0.0
    l_hip = pose4[POSE_LEFT_HIP]
    r_hip = pose4[POSE_RIGHT_HIP]
    if float(l_hip[3]) >= 0.35 and float(r_hip[3]) >= 0.35:
        hip_mid = (l_hip[:3] + r_hip[:3]) * 0.5
        torso_h = float(
            math.hypot(float(shoulder_mid[0] - hip_mid[0]), float(shoulder_mid[1] - hip_mid[1]))
        )

    torso_scale = max(shoulder_w, torso_h * 0.65, 0.08)
    return shoulder_mid.astype(np.float32), shoulder_w, torso_scale


def compute_upper_body_roi(
    pose4: np.ndarray,
    torso_scale: float,
    margin: float = 1.45,
) -> tuple[float, float, float, float]:
    """Compute clamped normalized [xmin, ymin, xmax, ymax] ROI around primary signer."""
    shoulder_mid, _, _ = compute_pose_reference(pose4)
    cx = float(shoulder_mid[0])
    cy = float(shoulder_mid[1]) + 0.15 * torso_scale
    half_w = margin * torso_scale
    half_h = margin * torso_scale
    xmin = max(0.0, cx - half_w)
    ymin = max(0.0, cy - half_h * 0.9)
    xmax = min(1.0, cx + half_w)
    ymax = min(1.0, cy + half_h * 1.1)
    return (xmin, ymin, xmax, ymax)


class PrimarySignerTracker:
    """Stateful tracker selecting one central signer and filtering out bystander hands."""

    def __init__(self, config: Optional[PrimarySignerConfig] = None) -> None:
        self.cfg = config or PrimarySignerConfig()
        self._prev_anchor_xy: Optional[tuple[float, float]] = None
        self._lost_frames: int = 0

    def reset(self) -> None:
        self._prev_anchor_xy = None
        self._lost_frames = 0

    def _score_pose(self, pose4: np.ndarray) -> Optional[tuple[float, np.ndarray, float]]:
        l_sh = pose4[POSE_LEFT_SHOULDER]
        r_sh = pose4[POSE_RIGHT_SHOULDER]
        l_vis = float(l_sh[3])
        r_vis = float(r_sh[3])
        if l_vis < self.cfg.min_pose_visibility or r_vis < self.cfg.min_pose_visibility:
            return None

        shoulder_mid, shoulder_w, torso_scale = compute_pose_reference(pose4)
        if shoulder_w < self.cfg.min_shoulder_width:
            return None

        ax = float(shoulder_mid[0])
        ay = float(shoulder_mid[1])
        center_dist = math.hypot(ax - self.cfg.center_target_x, ay - self.cfg.center_target_y)
        score = min(shoulder_w, 0.45) * 1.5 - center_dist * 2.2 + 0.25 * min(l_vis, r_vis)

        if self._prev_anchor_xy is not None:
            jump = math.hypot(ax - self._prev_anchor_xy[0], ay - self._prev_anchor_xy[1])
            if jump <= self.cfg.tracking_hysteresis_max_jump:
                score += 0.75 * (1.0 - jump / self.cfg.tracking_hysteresis_max_jump)
            elif jump > 0.35:
                score -= 0.40

        return score, shoulder_mid, torso_scale

    def select_primary_pose(
        self, poses: Sequence[np.ndarray]
    ) -> tuple[Optional[np.ndarray], float, np.ndarray, float, list[np.ndarray]]:
        best_score = -1e9
        best_pose: Optional[np.ndarray] = None
        best_mid = np.zeros(3, dtype=np.float32)
        best_scale = 0.2
        valid_poses: list[np.ndarray] = []

        for raw_pose in poses:
            pose4 = _ensure_pose_array(raw_pose)
            scored = self._score_pose(pose4)
            if scored is None:
                continue
            valid_poses.append(pose4)
            sc, mid, scale = scored
            if sc > best_score:
                best_score = sc
                best_pose = pose4
                best_mid = mid
                best_scale = scale

        if best_pose is None:
            self._lost_frames += 1
            if self._lost_frames >= self.cfg.max_lost_frames_before_unlock:
                self._prev_anchor_xy = None
            return None, 0.0, best_mid, best_scale, []

        self._lost_frames = 0
        self._prev_anchor_xy = (float(best_mid[0]), float(best_mid[1]))
        conf = float(
            max(0.0, min(1.0, (float(best_pose[POSE_LEFT_SHOULDER, 3]) + float(best_pose[POSE_RIGHT_SHOULDER, 3])) * 0.5))
        )
        other_poses = [p for p in valid_poses if p is not best_pose]
        return best_pose, conf, best_mid, best_scale, other_poses

    def _min_other_pose_wrist_distance(
        self, wx: float, wy: float, other_poses: Sequence[np.ndarray]
    ) -> float:
        best = 1e9
        for op in other_poses:
            for idx in (POSE_LEFT_WRIST, POSE_RIGHT_WRIST):
                w = op[idx]
                if float(w[3]) >= self.cfg.min_wrist_visibility:
                    d = math.hypot(wx - float(w[0]), wy - float(w[1]))
                    if d < best:
                        best = d
        return best

    def filter_hands_for_primary(
        self,
        pose4: np.ndarray,
        shoulder_mid: np.ndarray,
        torso_scale: float,
        hands: Sequence[DetectedHand],
        other_poses: Sequence[np.ndarray] = (),
    ) -> tuple[Optional[np.ndarray], Optional[np.ndarray]]:
        """Keep at most one left and one right hand belonging to `pose4`."""
        l_wrist = pose4[POSE_LEFT_WRIST]
        r_wrist = pose4[POSE_RIGHT_WRIST]
        l_ok = float(l_wrist[3]) >= self.cfg.min_wrist_visibility
        r_ok = float(r_wrist[3]) >= self.cfg.min_wrist_visibility
        max_wrist_dist = self.cfg.wrist_match_radius_torso_ratio * torso_scale
        roi_xmin, roi_ymin, roi_xmax, roi_ymax = compute_upper_body_roi(pose4, torso_scale)

        best_left: Optional[tuple[float, np.ndarray]] = None
        best_right: Optional[tuple[float, np.ndarray]] = None

        for hand in hands:
            lms = np.asarray(hand.landmarks, dtype=np.float32)
            if lms.shape != (21, 3):
                continue
            wx, wy = float(lms[0, 0]), float(lms[0, 1])

            # Reject anything completely outside the primary signer's upper-body box.
            if not (roi_xmin <= wx <= roi_xmax and roi_ymin <= wy <= roi_ymax):
                continue

            d_left = (
                math.hypot(wx - float(l_wrist[0]), wy - float(l_wrist[1]))
                if l_ok
                else 1e9
            )
            d_right = (
                math.hypot(wx - float(r_wrist[0]), wy - float(r_wrist[1]))
                if r_ok
                else 1e9
            )
            min_primary_d = min(d_left, d_right)

            # Reject hands clearly owned by a bystander pose present in the frame.
            if other_poses:
                d_other = self._min_other_pose_wrist_distance(wx, wy, other_poses)
                if d_other < min_primary_d * 0.90:
                    continue

            # Strictly drop hands far from both primary wrists (bystander hands).
            if l_ok or r_ok:
                if min_primary_d > max_wrist_dist:
                    continue
                target_side = "left" if d_left <= d_right else "right"
                # If nearly equidistant (crossed hands), tie-break with MediaPipe handedness.
                if abs(d_left - d_right) < 0.15 * torso_scale:
                    hl = hand.handedness.strip().lower()
                    if hl in ("left", "right"):
                        target_side = hl
                dist_score = d_left if target_side == "left" else d_right
            else:
                # Fallback when pose wrists are occluded: restrict tightly around torso midpoint.
                d_mid = math.hypot(wx - float(shoulder_mid[0]), wy - float(shoulder_mid[1]))
                if d_mid > 1.25 * torso_scale:
                    continue
                hl = hand.handedness.strip().lower()
                if hl in ("left", "right"):
                    target_side = hl
                else:
                    target_side = "left" if wx >= float(shoulder_mid[0]) else "right"
                dist_score = d_mid

            if target_side == "left":
                if best_left is None or dist_score < best_left[0]:
                    best_left = (dist_score, lms)
            else:
                if best_right is None or dist_score < best_right[0]:
                    best_right = (dist_score, lms)

        return (
            best_left[1] if best_left is not None else None,
            best_right[1] if best_right is not None else None,
        )

    def process_frame(
        self,
        poses: Sequence[np.ndarray],
        hands: Sequence[DetectedHand],
    ) -> PrimaryFrameSelection:
        """Select primary signer pose and keep only hands attached to their wrists."""
        pose4, pose_score, shoulder_mid, torso_scale, other_poses = self.select_primary_pose(poses)
        if pose4 is None:
            return PrimaryFrameSelection(
                pose_landmarks=None,
                pose_score=0.0,
                left_hand=None,
                right_hand=None,
                shoulder_mid=np.zeros(3, dtype=np.float32),
                torso_scale=0.2,
            )

        left_hand, right_hand = self.filter_hands_for_primary(
            pose4=pose4,
            shoulder_mid=shoulder_mid,
            torso_scale=torso_scale,
            hands=hands,
            other_poses=other_poses,
        )
        return PrimaryFrameSelection(
            pose_landmarks=pose4,
            pose_score=pose_score,
            left_hand=left_hand,
            right_hand=right_hand,
            shoulder_mid=shoulder_mid,
            torso_scale=torso_scale,
        )
