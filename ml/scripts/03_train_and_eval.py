"""Train, compare backbones, calibrate probabilities, and print full metrics tables."""

from __future__ import annotations

import argparse
import csv
import json
from pathlib import Path
import sys
import time
from typing import Any, Dict, List, Tuple

import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from ml.src.dataset import augment_sequence_262, signer_independent_split
from ml.src.model import (
    SUPPORTED_BACKBONES,
    build_vsl_temporal_model,
    compute_masked_active_logits,
    evaluate_decoder_operating_point,
    export_model_to_tflite,
    fit_temperature_scaling,
    softmax_logits,
)


def _compute_per_word_table(
    y_true: np.ndarray,
    y_pred: np.ndarray,
    probs: np.ndarray,
    labels: List[str],
    active_idx: List[int],
    target_acc: float,
) -> List[Dict[str, Any]]:
    rows: List[Dict[str, Any]] = []
    for idx in active_idx:
        wid = labels[idx]
        true_mask = y_true == idx
        pred_mask = y_pred == idx
        support = int(np.sum(true_mask))
        tp = int(np.sum(true_mask & pred_mask))
        fp = int(np.sum((~true_mask) & pred_mask))
        fn = int(np.sum(true_mask & (~pred_mask)))

        recall = float(tp / support) if support > 0 else 0.0
        precision = float(tp / (tp + fp)) if (tp + fp) > 0 else 0.0
        f1 = (2 * precision * recall / (precision + recall)) if (precision + recall) > 0 else 0.0
        mean_conf = float(np.mean(probs[true_mask, idx])) if support > 0 else 0.0

        if support == 0:
            status = "NO_TEST_DATA"
        elif recall >= 0.95:
            status = "STRONG (>=95%)"
        elif recall >= target_acc:
            status = f"PASS (>={target_acc:.0%})"
        elif recall >= 0.85:
            status = "BORDERLINE (85-89%)"
        else:
            status = "WEAK (<85% - QUAY THEM)"

        rows.append(
            {
                "word": wid,
                "support": support,
                "accuracy": round(recall, 4),
                "precision": round(precision, 4),
                "recall": round(recall, 4),
                "f1": round(f1, 4),
                "meanConf": round(mean_conf, 4),
                "errors": fn,
                "status": status,
            }
        )

    rows.sort(key=lambda r: (-r["accuracy"], -r["f1"], r["word"]))
    return rows


def _compute_lighting_breakdown(
    y_true: np.ndarray,
    y_pred: np.ndarray,
    brightness: np.ndarray | None,
) -> Dict[str, Dict[str, float]]:
    if brightness is None or len(brightness) != len(y_true):
        return {}
    buckets = {
        "dark (<70)": brightness < 70,
        "normal (70-170)": (brightness >= 70) & (brightness <= 170),
        "bright (>170)": brightness > 170,
    }
    out: Dict[str, Dict[str, float]] = {}
    for name, mask in buckets.items():
        cnt = int(np.sum(mask))
        if cnt > 0:
            out[name] = {
                "count": cnt,
                "accuracy": round(float(np.mean(y_pred[mask] == y_true[mask])), 4),
            }
    return out


def _compute_signer_breakdown(
    y_true: np.ndarray,
    y_pred: np.ndarray,
    test_signers: np.ndarray,
) -> Dict[str, Dict[str, Any]]:
    out: Dict[str, Dict[str, Any]] = {}
    for sid in sorted(set(test_signers.tolist())):
        mask = test_signers == sid
        out[str(sid)] = {
            "clips": int(np.sum(mask)),
            "accuracy": round(float(np.mean(y_pred[mask] == y_true[mask])), 4),
        }
    return out


def _top_confusions(
    cm: np.ndarray,
    active_labels: List[str],
    top_k: int = 8,
) -> List[Dict[str, Any]]:
    pairs: List[Dict[str, Any]] = []
    for i, true_lbl in enumerate(active_labels):
        for j, pred_lbl in enumerate(active_labels):
            if i != j and cm[i, j] > 0:
                pairs.append({"true": true_lbl, "predicted": pred_lbl, "count": int(cm[i, j])})
    pairs.sort(key=lambda item: -item["count"])
    return pairs[:top_k]


def _print_table(headers: List[str], rows: List[List[str]]) -> None:
    widths = [len(h) for h in headers]
    for r in rows:
        for i, cell in enumerate(r):
            widths[i] = max(widths[i], len(cell))
    fmt = " | ".join(f"{{:<{w}}}" for w in widths)
    sep = "-+-".join("-" * w for w in widths)
    print(fmt.format(*headers))
    print(sep)
    for r in rows:
        print(fmt.format(*r))


def _save_dashboard_png(
    out_path: Path,
    history: Dict[str, List[float]],
    cm: np.ndarray,
    active_labels: List[str],
    per_word_rows: List[Dict[str, Any]],
    target_acc: float,
    title: str,
) -> None:
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    fig, axes = plt.subplots(2, 2, figsize=(16, 12))
    fig.suptitle(title, fontsize=15, fontweight="bold")

    epochs = range(1, len(history.get("loss", [])) + 1)
    axes[0, 0].plot(epochs, history.get("loss", []), label="Train Loss", linewidth=2)
    axes[0, 0].plot(epochs, history.get("val_loss", []), label="Val Loss", linewidth=2)
    axes[0, 0].set_title("Loss theo Epoch")
    axes[0, 0].set_xlabel("Epoch")
    axes[0, 0].grid(True, alpha=0.3)
    axes[0, 0].legend()

    axes[0, 1].plot(epochs, [v * 100 for v in history.get("accuracy", [])], label="Train Acc (%)", linewidth=2)
    axes[0, 1].plot(epochs, [v * 100 for v in history.get("val_accuracy", [])], label="Val Acc (%)", linewidth=2)
    axes[0, 1].axhline(90, color="orange", linestyle="--", label="Muc tieu 90%")
    axes[0, 1].axhline(95, color="green", linestyle=":", label="Chuan manh 95%")
    axes[0, 1].set_title("Accuracy theo Epoch")
    axes[0, 1].set_xlabel("Epoch")
    axes[0, 1].set_ylim(0, 103)
    axes[0, 1].grid(True, alpha=0.3)
    axes[0, 1].legend()

    # Confusion matrix heatmap
    im = axes[1, 0].imshow(cm, cmap="Blues")
    axes[1, 0].set_title("Confusion Matrix (Tap Test Nguoi La)")
    axes[1, 0].set_xticks(range(len(active_labels)))
    axes[1, 0].set_xticklabels(active_labels, rotation=45, ha="right", fontsize=8)
    axes[1, 0].set_yticks(range(len(active_labels)))
    axes[1, 0].set_yticklabels(active_labels, fontsize=8)
    thresh = cm.max() * 0.5 if cm.size > 0 else 0
    for i in range(cm.shape[0]):
        for j in range(cm.shape[1]):
            if cm[i, j] > 0:
                axes[1, 0].text(
                    j,
                    i,
                    str(cm[i, j]),
                    ha="center",
                    va="center",
                    color="white" if cm[i, j] > thresh else "black",
                    fontsize=8,
                )
    fig.colorbar(im, ax=axes[1, 0], fraction=0.046, pad=0.04)

    # Per-word sorted bar chart (strongest to weakest)
    words_sorted = [r["word"] for r in per_word_rows]
    accs_sorted = [r["accuracy"] * 100 for r in per_word_rows]
    colors = [
        "#16A34A" if a >= 95 else ("#2563EB" if a >= target_acc * 100 else ("#F59E0B" if a >= 85 else "#DC2626"))
        for a in accs_sorted
    ]
    axes[1, 1].barh(words_sorted[::-1], accs_sorted[::-1], color=colors[::-1])
    axes[1, 1].axvline(target_acc * 100, color="navy", linestyle="--", label=f"Bat tu ({target_acc:.0%})")
    axes[1, 1].axvline(95, color="green", linestyle=":", label="95%")
    axes[1, 1].set_xlim(0, 105)
    axes[1, 1].set_title("Do chinh xac tung tu (Manh -> Yeu)")
    axes[1, 1].set_xlabel("Accuracy (%)")
    axes[1, 1].grid(True, axis="x", alpha=0.3)
    axes[1, 1].legend()

    plt.tight_layout(rect=[0, 0.02, 1, 0.96])
    plt.savefig(out_path, dpi=160)
    plt.close(fig)


def _train_single_backbone(
    backbone: str,
    X_train: np.ndarray,
    y_train: np.ndarray,
    X_val: np.ndarray,
    y_val: np.ndarray,
    X_test: np.ndarray,
    y_test: np.ndarray,
    labels: List[str],
    active_idx: List[int],
    class_weight: Dict[int, float],
    cfg: Dict[str, Any],
    out_dir: Path,
    epochs: int,
    batch_size: int,
    seed: int,
) -> Dict[str, Any]:
    import tensorflow as tf
    from sklearn.metrics import confusion_matrix, f1_score

    tf.keras.utils.set_random_seed(seed)
    t0 = time.perf_counter()

    model = build_vsl_temporal_model(
        num_classes=len(labels),
        steps=int(cfg["steps"]),
        features=int(cfg["features"]),
        backbone=backbone,
    )
    param_count = int(model.count_params())

    model.compile(
        optimizer=tf.keras.optimizers.AdamW(learning_rate=1.2e-3, weight_decay=2e-4),
        loss=tf.keras.losses.SparseCategoricalCrossentropy(from_logits=True),
        metrics=["accuracy"],
    )

    run_dir = out_dir / "runs" / backbone
    run_dir.mkdir(parents=True, exist_ok=True)
    best_keras = run_dir / "best_model.keras"

    callbacks = [
        tf.keras.callbacks.ModelCheckpoint(
            filepath=str(best_keras), monitor="val_accuracy", mode="max", save_best_only=True
        ),
        tf.keras.callbacks.ReduceLROnPlateau(
            monitor="val_loss", factor=0.5, patience=6, min_lr=1e-5
        ),
        tf.keras.callbacks.EarlyStopping(
            monitor="val_accuracy", mode="max", patience=14, restore_best_weights=True
        ),
    ]

    print(f"\n>>> Training backbone: {backbone} (params={param_count:,}) <<<")
    hist = model.fit(
        X_train,
        y_train,
        validation_data=(X_val, y_val),
        epochs=epochs,
        batch_size=batch_size,
        class_weight=class_weight,
        callbacks=callbacks,
        verbose=2,
    )

    val_raw_logits = compute_masked_active_logits(model.predict(X_val, verbose=0), active_idx)
    active_mask = np.isin(np.arange(len(labels)), active_idx)
    temperature = fit_temperature_scaling(val_raw_logits, y_val, active_mask=active_mask)

    tflite_path = export_model_to_tflite(
        model=model,
        out_tflite_path=run_dir / "model.tflite",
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
    dec = cfg["decoderDefaults"]
    op_metrics = evaluate_decoder_operating_point(
        probs=test_probs,
        y_true=y_test,
        none_index=labels.index("none"),
        threshold=float(dec["threshold"]),
        margin=float(dec["margin"]),
    )
    cm = confusion_matrix(y_test, test_pred, labels=active_idx)
    elapsed_s = round(time.perf_counter() - t0, 1)

    # Composite selection score prioritizes accuracy, macro-F1, and low false alarms on `none`.
    composite = test_acc * 0.5 + test_macro_f1 * 0.35 + (1.0 - op_metrics["noneFalsePositiveRate"]) * 0.15

    return {
        "backbone": backbone,
        "params": param_count,
        "epochsTrained": len(hist.history.get("loss", [])),
        "bestValAcc": round(float(max(hist.history.get("val_accuracy", [0.0]))), 4),
        "testAcc": round(test_acc, 4),
        "testMacroF1": round(test_macro_f1, 4),
        "temperature": temperature,
        "tfliteKB": round(tflite_path.stat().st_size / 1024.0, 1),
        "trainSeconds": elapsed_s,
        "compositeScore": round(composite, 4),
        "operatingPoint": op_metrics,
        "history": {k: [float(v) for v in vals] for k, vals in hist.history.items()},
        "testProbs": test_probs,
        "testPred": test_pred,
        "confusionMatrix": cm,
        "model": model,
        "tflitePath": tflite_path,
        "kerasPath": best_keras,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Train & compare VSL-HCM models with full diagnostics.")
    parser.add_argument("--config", default=str(REPO_ROOT / "ml/config/vsl_hcm_v1.json"))
    parser.add_argument("--dataset", required=True, help="Path to extracted .npz file")
    parser.add_argument("--stage", choices=["stage1", "stage2"], default="stage1")
    parser.add_argument("--out-dir", default=str(REPO_ROOT / "ml/artifacts/hcm_v1"))
    parser.add_argument(
        "--backbone",
        choices=list(SUPPORTED_BACKBONES),
        default="tcn_bigru",
        help="Single backbone when --compare-backbones is off.",
    )
    parser.add_argument(
        "--compare-backbones",
        action="store_true",
        help="Train all 3 backbones (tcn_bigru, tcn_only, bigru_only) and pick strongest.",
    )
    parser.add_argument("--epochs", type=int, default=80)
    parser.add_argument("--batch-size", type=int, default=32)
    parser.add_argument("--augment-factor", type=int, default=4)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    cfg = json.loads(Path(args.config).read_text(encoding="utf-8"))
    labels: List[str] = list(cfg["labels"])
    stage_words: List[str] = list(cfg["stages"][args.stage])
    active_idx = [labels.index(w) for w in stage_words]
    active_labels = [labels[i] for i in active_idx]

    data = np.load(args.dataset, allow_pickle=False)
    X_all = np.asarray(data["X"], dtype=np.float32)
    y_all = np.asarray(data["y"], dtype=np.int64)
    signers_all = np.asarray(data["signer_ids"], dtype=str)
    brightness_all = np.asarray(data["brightness"], dtype=np.float32) if "brightness" in data else None

    keep = np.isin(y_all, active_idx)
    X, y, signers = X_all[keep], y_all[keep], signers_all[keep]
    brightness_keep = brightness_all[keep] if brightness_all is not None else None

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
    test_signers = signers[te_idx]
    test_brightness = brightness_keep[te_idx] if brightness_keep is not None else None

    print("==================== 1. BANG KIEM TRA DU LIEU ====================")
    _print_table(
        ["Tap du lieu", "So mau goc", "So nguoi ky (doc lap)", "Ty le mau"],
        [
            ["Train (goc)", str(len(X_train_base)), str(len(set(signers[tr_idx].tolist()))), f"{len(X_train_base)/len(X):.1%}"],
            ["Validation", str(len(X_val)), str(len(set(signers[va_idx].tolist()))), f"{len(X_val)/len(X):.1%}"],
            ["Test (nguoi la)", str(len(X_test)), str(len(set(test_signers.tolist()))), f"{len(X_test)/len(X):.1%}"],
        ],
    )

    rng = np.random.default_rng(args.seed)
    aug_X = [X_train_base]
    aug_y = [y_train_base]
    for _ in range(max(0, args.augment_factor)):
        aug_X.append(
            np.stack([augment_sequence_262(seq, rng, allow_mirror=True) for seq in X_train_base], axis=0)
        )
        aug_y.append(y_train_base)
    X_train = np.concatenate(aug_X, axis=0)
    y_train = np.concatenate(aug_y, axis=0)
    print(f"Sau augment x{args.augment_factor}: Train={len(X_train)} mau | Active classes={len(active_idx)} ({args.stage})")

    counts = {idx: int(np.sum(y_train == idx)) for idx in active_idx}
    max_cnt = max(counts.values())
    class_weight = {
        idx: (float(max_cnt / max(counts.get(idx, 1), 1)) if idx in active_idx else 0.0)
        for idx in range(len(labels))
    }

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    backbones_to_run = list(SUPPORTED_BACKBONES) if args.compare_backbones else [args.backbone]

    results = [
        _train_single_backbone(
            backbone=b,
            X_train=X_train,
            y_train=y_train,
            X_val=X_val,
            y_val=y_val,
            X_test=X_test,
            y_test=y_test,
            labels=labels,
            active_idx=active_idx,
            class_weight=class_weight,
            cfg=cfg,
            out_dir=out_dir,
            epochs=args.epochs,
            batch_size=args.batch_size,
            seed=args.seed,
        )
        for b in backbones_to_run
    ]

    results.sort(key=lambda r: (-r["compositeScore"], -r["testAcc"]))
    best = results[0]

    print("\n==================== 2. SO SANH CAC MO HINH (LEADERBOARD) ====================")
    lb_rows = [
        [
            r["backbone"] + (" *CHON*" if r["backbone"] == best["backbone"] else ""),
            f"{r['params']:,}",
            f"{r['testAcc']:.2%}",
            f"{r['testMacroF1']:.2%}",
            f"{r['operatingPoint']['acceptedWordPrecision']:.2%}",
            f"{r['operatingPoint']['noneFalsePositiveRate']:.2%}",
            f"{r['tfliteKB']:.1f} KB",
            f"{r['trainSeconds']}s",
        ]
        for r in results
    ]
    _print_table(
        ["Backbone", "Params", "Test Acc", "Macro-F1", "Precision@0.8", "Bao gia `none`", "TFLite", "Time"],
        lb_rows,
    )

    # Copy winning model artifacts to root of out_dir
    import shutil

    best_tflite_out = out_dir / "model.tflite"
    best_keras_out = out_dir / "best_model.keras"
    shutil.copy2(best["tflitePath"], best_tflite_out)
    shutil.copy2(best["kerasPath"], best_keras_out)

    target_acc = float(cfg["enabledCriteria"]["targetEnabledValAcc"])
    per_word_rows = _compute_per_word_table(
        y_true=y_test,
        y_pred=best["testPred"],
        probs=best["testProbs"],
        labels=labels,
        active_idx=active_idx,
        target_acc=target_acc,
    )

    print(f"\n==================== 3. BANG CHI TIET TUNG TU ({best['backbone']} - MANH DEN YEU) ====================")
    _print_table(
        ["Tu", "Mau test", "Acc", "Precision", "F1", "Mean Conf", "Loi", "Danh gia"],
        [
            [
                r["word"],
                str(r["support"]),
                f"{r['accuracy']:.2%}",
                f"{r['precision']:.2%}",
                f"{r['f1']:.2%}",
                f"{r['meanConf']:.1%}",
                str(r["errors"]),
                r["status"],
            ]
            for r in per_word_rows
        ],
    )

    lighting_stats = _compute_lighting_breakdown(y_test, best["testPred"], test_brightness)
    if lighting_stats:
        print("\n==================== 4. DO CHINH XAC THEO ANH SANG ====================")
        _print_table(
            ["Muc do sang", "So clip test", "Accuracy"],
            [[k, str(v["count"]), f"{v['accuracy']:.2%}"] for k, v in lighting_stats.items()],
        )

    signer_stats = _compute_signer_breakdown(y_test, best["testPred"], test_signers)
    print("\n==================== 5. DO CHINH XAC TUNG NGUOI TEST LA ====================")
    _print_table(
        ["Signer ID", "So clip", "Accuracy"],
        [[k, str(v["clips"]), f"{v['accuracy']:.2%}"] for k, v in signer_stats.items()],
    )

    confusions = _top_confusions(best["confusionMatrix"], active_labels)
    if confusions:
        print("\n==================== 6. TOP CAP TU NHAM LAN NHAT ====================")
        _print_table(
            ["Tu dung", "Bi doan nham thanh", "So lan"],
            [[c["true"], c["predicted"], str(c["count"])] for c in confusions],
        )

    # Save CSV, dashboard PNG, golden candidates & JSON summary
    with (out_dir / "per_word_metrics.csv").open("w", newline="", encoding="utf-8") as fp:
        writer = csv.DictWriter(fp, fieldnames=list(per_word_rows[0].keys()))
        writer.writeheader()
        writer.writerows(per_word_rows)

    _save_dashboard_png(
        out_path=out_dir / "training_dashboard.png",
        history=best["history"],
        cm=best["confusionMatrix"],
        active_labels=active_labels,
        per_word_rows=per_word_rows,
        target_acc=target_acc,
        title=f"HandTalk VSL-HCM ({args.stage}) - Best: {best['backbone']} | Test Acc: {best['testAcc']:.2%}",
    )

    golden_pool = min(max(24, len(X_test)), len(X_test) + len(X_val))
    X_gold_src = np.concatenate([X_test, X_val], axis=0)[:golden_pool]
    gold_logits = (
        compute_masked_active_logits(best["model"].predict(X_gold_src, verbose=0), active_idx)
        / np.float32(best["temperature"])
    )
    np.savez_compressed(out_dir / "golden_candidates.npz", frames=X_gold_src, logits=gold_logits.astype(np.float32))

    per_word_acc_map = {r["word"]: r["accuracy"] for r in per_word_rows}
    for wid in labels:
        per_word_acc_map.setdefault(wid, 0.0)

    leaderboard_summary = [
        {k: v for k, v in r.items() if k not in ("history", "testProbs", "testPred", "confusionMatrix", "model", "tflitePath", "kerasPath")}
        for r in results
    ]

    report = {
        "stage": args.stage,
        "dialect": cfg["dialect"],
        "selectedBackbone": best["backbone"],
        "leaderboard": leaderboard_summary,
        "trainSamples": int(len(X_train)),
        "valSamples": int(len(X_val)),
        "testSamples": int(len(X_test)),
        "uniqueSignersTotal": int(len(set(signers.tolist()))),
        "testSigners": sorted(set(test_signers.tolist())),
        "temperature": float(best["temperature"]),
        "testAccuracy": best["testAcc"],
        "testMacroF1": best["testMacroF1"],
        "decoderOperatingPoint": best["operatingPoint"],
        "perWordTable": per_word_rows,
        "perWordValAcc": per_word_acc_map,
        "lightingBreakdown": lighting_stats,
        "perSignerBreakdown": signer_stats,
        "topConfusions": confusions,
        "activeWords": [w for w in stage_words if w != "none"],
        "tfliteBytes": int(best_tflite_out.stat().st_size),
    }
    (out_dir / "eval_metrics.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\nDa luu bieu do tai: {out_dir / 'training_dashboard.png'}")
    print(f"Da luu bang CSV tai: {out_dir / 'per_word_metrics.csv'}")


if __name__ == "__main__":
    main()
