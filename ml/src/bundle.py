"""Export and self-verify contract-compliant `recognizer-bundle/` artifacts."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Mapping, Sequence

import numpy as np

from .features import FEATURE_DIM, FEATURE_DIM_310, WINDOW_STEPS


def build_bundle_meta(
    version: str,
    preprocess_version: str,
    word_ids: Sequence[str],
    per_word_val_acc: Mapping[str, float],
    active_words: Sequence[str],
    target_enabled_val_acc: float = 0.90,
    contract_floor_val_acc: float = 0.85,
    threshold: float = 0.80,
    margin: float = 0.20,
    min_hold_ms: int = 500,
    cooldown_ms: int = 700,
    features: int = FEATURE_DIM,
) -> dict:
    """Build `meta.json` matching `packages/recognizer-plugin/src/bundleValidator.ts`."""
    active_set = set(active_words)
    min_acc = max(float(target_enabled_val_acc), float(contract_floor_val_acc))
    words_meta = []
    for wid in word_ids:
        acc = round(float(per_word_val_acc.get(wid, 0.0)), 4)
        acc = max(0.0, min(1.0, acc))
        enabled = bool(wid in active_set and acc >= min_acc)
        words_meta.append({"id": wid, "enabled": enabled, "valAcc": acc})

    return {
        "version": version,
        "preprocessVersion": preprocess_version,
        "windowMs": 1000,
        "steps": WINDOW_STEPS,
        "features": int(features),
        "threshold": float(threshold),
        "margin": float(margin),
        "minHoldMs": int(min_hold_ms),
        "cooldownMs": int(cooldown_ms),
        "words": words_meta,
    }


def write_golden_samples(
    golden_dir: str | Path,
    frames_samples: np.ndarray,
    logits_samples: np.ndarray,
    sample_ids: Sequence[str] | None = None,
    min_golden_samples: int = 20,
) -> int:
    """Write `golden/<sample_id>/{frames_in.npz, logits_expected.npy, logits_expected.json}`."""
    frames = np.asarray(frames_samples, dtype=np.float32)
    logits = np.asarray(logits_samples, dtype=np.float32)
    if frames.ndim != 3 or frames.shape[1] != WINDOW_STEPS or frames.shape[2] not in (FEATURE_DIM, FEATURE_DIM_310):
        raise ValueError(
            f"Expected frames shape (N, {WINDOW_STEPS}, {FEATURE_DIM}|{FEATURE_DIM_310}), got {frames.shape}"
        )
    if logits.ndim != 2 or logits.shape[0] != frames.shape[0]:
        raise ValueError(f"Logits shape mismatch: {logits.shape} vs {frames.shape[0]} samples")
    if frames.shape[0] < min_golden_samples:
        raise ValueError(f"Need at least {min_golden_samples} golden samples, got {frames.shape[0]}")

    root = Path(golden_dir)
    root.mkdir(parents=True, exist_ok=True)
    for idx in range(frames.shape[0]):
        sid = sample_ids[idx] if sample_ids is not None else f"sample_{idx:03d}"
        sdir = root / sid
        sdir.mkdir(parents=True, exist_ok=True)
        np.savez_compressed(sdir / "frames_in.npz", frames=frames[idx])
        np.save(sdir / "logits_expected.npy", logits[idx])
        (sdir / "logits_expected.json").write_text(
            json.dumps([float(v) for v in logits[idx]], indent=2),
            encoding="utf-8",
        )
    return int(frames.shape[0])


def export_recognizer_bundle(
    out_bundle_dir: str | Path,
    tflite_bytes: bytes,
    labels: Sequence[str],
    meta: Mapping[str, object],
    golden_frames: np.ndarray,
    golden_logits: np.ndarray,
    golden_sample_ids: Sequence[str] | None = None,
    min_golden_samples: int = 20,
) -> Path:
    """Write complete `recognizer-bundle/` directory validated by `scripts/validate-recognizer-bundle.mjs`."""
    if not tflite_bytes:
        raise ValueError("tflite_bytes must be non-empty")

    bundle = Path(out_bundle_dir)
    bundle.mkdir(parents=True, exist_ok=True)
    (bundle / "model.tflite").write_bytes(tflite_bytes)
    (bundle / "labels.json").write_text(
        json.dumps(list(labels), ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    (bundle / "meta.json").write_text(
        json.dumps(dict(meta), ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    write_golden_samples(
        bundle / "golden",
        frames_samples=golden_frames,
        logits_samples=golden_logits,
        sample_ids=golden_sample_ids,
        min_golden_samples=min_golden_samples,
    )
    return bundle
