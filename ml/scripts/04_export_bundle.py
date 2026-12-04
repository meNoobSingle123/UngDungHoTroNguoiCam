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
from ml.src.model import run_tflite_logits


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
        tflite_logits = np.stack([run_tflite_logits(tflite_path, f) for f in gold_frames], axis=0)
        keras_top = np.argmax(gold_logits, axis=-1)
        tflite_top = np.argmax(tflite_logits, axis=-1)
        parity = float(np.mean(keras_top == tflite_top))
        if parity < 1.0:
            raise SystemExit(
                f"TFLite vs Keras argmax parity must be 100% on golden samples, got {parity:.2%}"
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
    enabled = [w["id"] for w in meta["words"] if w["enabled"]]
    print(f"Exported recognizer-bundle to: {out_bundle}")
    print(f"Test accuracy (unseen signers): {report['testAccuracy']:.2%}")
    print(f"Enabled words ({len(enabled)}/{len(word_ids)} >= {crit['targetEnabledValAcc']:.0%}): {enabled}")
    print("Next check: npm run validate:bundle")


if __name__ == "__main__":
    main()
