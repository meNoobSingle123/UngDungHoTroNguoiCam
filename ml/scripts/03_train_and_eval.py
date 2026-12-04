"""Train TCN+BiGRU VSL-HCM classifier with strict signer-independent evaluation."""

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

from ml.src.dataset import augment_sequence_262, signer_independent_split
from ml.src.model import (
    build_vsl_temporal_model,
    compute_masked_active_logits,
    export_model_to_tflite,
    fit_temperature_scaling,
    softmax_logits,
)


def _compute_per_class_acc(y_true: np.ndarray, y_pred: np.ndarray, labels: List[str], active_idx: List[int]) -> Dict[str, float]:
    out: Dict[str, float] = {}
    for idx in range(len(labels)):
        if idx not in active_idx:
            out[labels[idx]] = 0.0
            continue
        mask = y_true == idx
        if not np.any(mask):
            out[labels[idx]] = 0.0
        else:
            out[labels[idx]] = float(np.mean(y_pred[mask] == y_true[mask]))
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description="Train and evaluate VSL-HCM model (signer-independent).")
    parser.add_argument("--config", default=str(REPO_ROOT / "ml/config/vsl_hcm_v1.json"))
    parser.add_argument("--dataset", required=True, help="Path to extracted .npz file")
    parser.add_argument("--stage", choices=["stage1", "stage2"], default="stage1")
    parser.add_argument("--out-dir", default=str(REPO_ROOT / "ml/artifacts/hcm_v1"))
    parser.add_argument("--epochs", type=int, default=80)
    parser.add_argument("--batch-size", type=int, default=32)
    parser.add_argument("--augment-factor", type=int, default=4)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    import tensorflow as tf
    from sklearn.metrics import classification_report, confusion_matrix, f1_score

    tf.keras.utils.set_random_seed(args.seed)
    cfg = json.loads(Path(args.config).read_text(encoding="utf-8"))
    labels: List[str] = list(cfg["labels"])
    stage_words: List[str] = list(cfg["stages"][args.stage])
    active_idx = [labels.index(w) for w in stage_words]

    data = np.load(args.dataset, allow_pickle=False)
    X_all = np.asarray(data["X"], dtype=np.float32)
    y_all = np.asarray(data["y"], dtype=np.int64)
    signers_all = np.asarray(data["signer_ids"], dtype=str)

    # Filter only samples belonging to active classes of the selected stage
    keep = np.isin(y_all, active_idx)
    X = X_all[keep]
    y = y_all[keep]
    signers = signers_all[keep]

    splits = cfg["collectionPlan"]["splits"]
    tr_idx, va_idx, te_idx = signer_independent_split(
        signers,
        y,
        train_ratio=float(splits["trainRatio"]),
        val_ratio=float(splits["valRatio"]),
        test_ratio=float(splits["testRatio"]),
        seed=args.seed,
    )

    X_train_base, y_train_base = X[tr_idx], y[tr_idx]
    X_val, y_val = X[va_idx], y[va_idx]
    X_test, y_test = X[te_idx], y[te_idx]

    # Expand training split only (never leak augmented/repeated data into val or test)
    rng = np.random.default_rng(args.seed)
    aug_X = [X_train_base]
    aug_y = [y_train_base]
    for _ in range(max(0, args.augment_factor)):
        batch_aug = np.stack(
            [augment_sequence_262(seq, rng, allow_mirror=True) for seq in X_train_base],
            axis=0,
        )
        aug_X.append(batch_aug)
        aug_y.append(y_train_base)

    X_train = np.concatenate(aug_X, axis=0)
    y_train = np.concatenate(aug_y, axis=0)

    # Class balancing weights for active classes (prevents `none` majority collapse)
    counts = {idx: int(np.sum(y_train == idx)) for idx in active_idx}
    max_cnt = max(counts.values())
    class_weight = {
        idx: (float(max_cnt / max(counts.get(idx, 1), 1)) if idx in active_idx else 0.0)
        for idx in range(len(labels))
    }

    model = build_vsl_temporal_model(
        num_classes=len(labels),
        steps=int(cfg["steps"]),
        features=int(cfg["features"]),
    )
    loss_fn = tf.keras.losses.SparseCategoricalCrossentropy(from_logits=True)
    model.compile(
        optimizer=tf.keras.optimizers.AdamW(learning_rate=1.2e-3, weight_decay=2e-4),
        loss=loss_fn,
        metrics=["accuracy"],
    )

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    best_keras = out_dir / "best_model.keras"

    callbacks = [
        tf.keras.callbacks.ModelCheckpoint(
            filepath=str(best_keras),
            monitor="val_accuracy",
            mode="max",
            save_best_only=True,
        ),
        tf.keras.callbacks.ReduceLROnPlateau(
            monitor="val_loss", factor=0.5, patience=6, min_lr=1e-5
        ),
        tf.keras.callbacks.EarlyStopping(
            monitor="val_accuracy", mode="max", patience=14, restore_best_weights=True
        ),
    ]

    model.fit(
        X_train,
        y_train,
        validation_data=(X_val, y_val),
        epochs=args.epochs,
        batch_size=args.batch_size,
        class_weight=class_weight,
        callbacks=callbacks,
        verbose=2,
    )

    val_raw_logits = compute_masked_active_logits(model.predict(X_val, verbose=0), active_idx)
    active_mask = np.isin(np.arange(len(labels)), active_idx)
    temperature = fit_temperature_scaling(val_raw_logits, y_val, active_mask=active_mask)

    tflite_path = export_model_to_tflite(
        model=model,
        out_tflite_path=out_dir / "model.tflite",
        temperature=temperature,
        active_class_indices=active_idx,
        steps=int(cfg["steps"]),
        features=int(cfg["features"]),
    )

    test_raw_logits = compute_masked_active_logits(model.predict(X_test, verbose=0), active_idx)
    test_probs = softmax_logits(test_raw_logits, temperature=temperature)
    test_pred = np.argmax(test_probs, axis=-1)

    test_acc = float(np.mean(test_pred == y_test))
    test_macro_f1 = float(f1_score(y_test, test_pred, labels=active_idx, average="macro", zero_division=0))
    per_word_acc = _compute_per_class_acc(y_test, test_pred, labels, active_idx)

    # Save >= 20 unseen golden samples for strict Python <-> Android parity verification
    golden_pool = min(max(24, len(X_test)), len(X_test) + len(X_val))
    X_gold_src = np.concatenate([X_test, X_val], axis=0)[:golden_pool]
    gold_logits = compute_masked_active_logits(model.predict(X_gold_src, verbose=0), active_idx) / np.float32(temperature)
    np.savez_compressed(out_dir / "golden_candidates.npz", frames=X_gold_src, logits=gold_logits.astype(np.float32))

    report = {
        "stage": args.stage,
        "dialect": cfg["dialect"],
        "trainSamples": int(len(X_train)),
        "valSamples": int(len(X_val)),
        "testSamples": int(len(X_test)),
        "uniqueSignersTotal": int(len(set(signers.tolist()))),
        "testSigners": sorted(set(signers[te_idx].tolist())),
        "temperature": float(temperature),
        "testAccuracy": round(test_acc, 4),
        "testMacroF1": round(test_macro_f1, 4),
        "perWordValAcc": {k: round(v, 4) for k, v in per_word_acc.items()},
        "activeWords": [w for w in stage_words if w != "none"],
        "confusionMatrixActive": confusion_matrix(y_test, test_pred, labels=active_idx).tolist(),
        "classificationReport": classification_report(
            y_test, test_pred, labels=active_idx, target_names=[labels[i] for i in active_idx], zero_division=0
        ),
        "tfliteBytes": int(tflite_path.stat().st_size),
    }
    (out_dir / "eval_metrics.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

    print(f"=== SIGNER-INDEPENDENT TEST ACCURACY ({args.stage}): {test_acc:.2%} | Macro-F1: {test_macro_f1:.2%} ===")
    print(f"Temperature: {temperature} | TFLite size: {tflite_path.stat().st_size / 1024:.1f} KB")
    print(report["classificationReport"])


if __name__ == "__main__":
    main()
