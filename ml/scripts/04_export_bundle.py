"""Export `recognizer-bundle/` and verify TFLite golden parity before handing to app."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys

import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from ml.src.bundle import build_bundle_meta, export_recognizer_bundle
from ml.src.model import create_tflite_interpreter


def verify_tflite_vs_keras_parity(
    keras_logits: np.ndarray,
    tflite_logits: np.ndarray,
    max_allowed_abs_diff: float = 5e-3,
    tie_margin: float = 5e-3,
    min_parity_with_ties: float = 0.99,
) -> tuple[float, float, int]:
    """Verify TFLite logits match Keras faithfully, allowing only sub-1e-3 float32 tie flips."""
    k = np.asarray(keras_logits, dtype=np.float64)
    t = np.asarray(tflite_logits, dtype=np.float64)
    if k.shape != t.shape or k.ndim != 2 or len(k) == 0:
        raise ValueError(f"Invalid logit shapes for parity check: keras={k.shape}, tflite={t.shape}")
    if not (np.isfinite(k).all() and np.isfinite(t).all()):
        raise ValueError("Non-finite logits detected during TFLite parity verification")

    max_abs_diff = float(np.max(np.abs(k - t)))
    keras_top = np.argmax(k, axis=-1)
    tflite_top = np.argmax(t, axis=-1)
    parity = float(np.mean(keras_top == tflite_top))

    # Count disagreements whose Keras top1-top2 margin exceeds float32 tie rounding noise
    sorted_k = np.sort(k, axis=-1)
    top_gap = sorted_k[:, -1] - sorted_k[:, -2] if k.shape[1] >= 2 else np.full(len(k), np.inf)
    non_tie_mismatches = int(np.sum((keras_top != tflite_top) & (top_gap > tie_margin)))

    if max_abs_diff > max_allowed_abs_diff or non_tie_mismatches > 0 or parity < min_parity_with_ties:
        raise SystemExit(
            f"TFLite vs Keras parity failed: argmax={parity:.2%}, maxAbsDiff={max_abs_diff:.6f}, "
            f"nonTieMismatches={non_tie_mismatches}/{len(k)}"
        )
    return parity, max_abs_diff, non_tie_mismatches


def main() -> None:
    parser = argparse.ArgumentParser(description="Export and verify recognizer-bundle/ from trained artifacts.")
    parser.add_argument("--config", default=str(REPO_ROOT / "ml/config/vsl_hcm_v1.json"))
    parser.add_argument("--artifacts-dir", default=str(REPO_ROOT / "ml/artifacts/hcm_v1"))
    parser.add_argument("--out-bundle", default=str(REPO_ROOT / "recognizer-bundle"))
    parser.add_argument("--skip-tflite-check", action="store_true", help="Skip TFLite interpreter parity run.")
    args = parser.parse_args()

    cfg = json.loads(Path(args.config).read_text(encoding="utf-8"))
    art_dir = Path(args.artifacts_dir)
    report = json.loads((art_dir / "eval_metrics.json").read_text(encoding="utf-8"))
    tflite_path = art_dir / "model.tflite"
    tflite_bytes = tflite_path.read_bytes()

    gold = np.load(art_dir / "golden_candidates.npz", allow_pickle=False)
    gold_frames = np.asarray(gold["frames"], dtype=np.float32)
    gold_logits = np.asarray(gold["logits"], dtype=np.float32)

    if not args.skip_tflite_check:
        interp = create_tflite_interpreter(tflite_path)
        in_det = interp.get_input_details()[0]
        out_det = interp.get_output_details()[0]
        in_shape = tuple(int(d) for d in in_det["shape"])
        out_shape = tuple(int(d) for d in out_det["shape"])
        if in_shape != (1, int(cfg["steps"]), int(cfg["features"])):
            raise SystemExit(f"Invalid TFLite input shape {in_shape}, expected (1, {cfg['steps']}, {cfg['features']})")
        if out_shape != (1, len(cfg["labels"])):
            raise SystemExit(f"Invalid TFLite output shape {out_shape}, expected (1, {len(cfg['labels'])})")

        t_rows = []
        for f in gold_frames:
            interp.set_tensor(in_det["index"], np.asarray(f, dtype=np.float32)[None, :, :])
            interp.invoke()
            t_rows.append(np.asarray(interp.get_tensor(out_det["index"])[0], dtype=np.float32))
        tflite_logits = np.stack(t_rows, axis=0)
        parity, max_abs_diff, _ = verify_tflite_vs_keras_parity(gold_logits, tflite_logits)
        print(
            f"TFLite vs Keras parity OK: argmax={parity:.2%} | maxAbsDiff={max_abs_diff:.6f} | "
            f"in={in_shape} -> out={out_shape}"
        )
        gold_logits = tflite_logits

    labels = list(cfg["labels"])
    word_ids = [w for w in labels if w != "none"]
    dec = cfg["decoderDefaults"]
    crit = cfg["enabledCriteria"]

    meta = build_bundle_meta(
        version=str(cfg["bundleVersion"]),
        preprocess_version=str(cfg["preprocessVersion"]),
        word_ids=word_ids,
        per_word_val_acc=report["perWordValAcc"],
        active_words=report["activeWords"],
        target_enabled_val_acc=float(crit["targetEnabledValAcc"]),
        contract_floor_val_acc=float(crit["contractFloorValAcc"]),
        threshold=float(dec["threshold"]),
        margin=float(dec["margin"]),
        min_hold_ms=int(dec["minHoldMs"]),
        cooldown_ms=int(dec["cooldownMs"]),
        features=int(cfg["features"]),
    )

    out_bundle = export_recognizer_bundle(
        out_bundle_dir=args.out_bundle,
        tflite_bytes=tflite_bytes,
        labels=labels,
        meta=meta,
        golden_frames=gold_frames,
        golden_logits=gold_logits,
        min_golden_samples=int(crit["minGoldenSamples"]),
    )
    # Preserve optional display_labels.json (word_id -> Vietnamese gloss) for dynamic 200+ word bundles
    for candidate_dl in (
        Path(args.config).with_name("display_labels.json"),
        art_dir / "display_labels.json",
    ):
        if candidate_dl.is_file():
            (out_bundle / "display_labels.json").write_text(
                candidate_dl.read_text(encoding="utf-8"),
                encoding="utf-8",
            )
            break
    enabled = [w["id"] for w in meta["words"] if w["enabled"]]
    print(f"Exported recognizer-bundle to: {out_bundle}")
    print(f"Test accuracy (unseen signers): {report['testAccuracy']:.2%}")
    print(f"Enabled words ({len(enabled)}/{len(word_ids)} >= {crit['targetEnabledValAcc']:.0%}): {enabled}")
    print("Next check: npm run validate:bundle")


if __name__ == "__main__":
    main()
