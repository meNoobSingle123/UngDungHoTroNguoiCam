"""Train, GroupKFold-validate, benchmark TFLite latency & inspect per-clip errors."""

from __future__ import annotations

import argparse
import csv
import gc
import json
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import time
from typing import Any, Dict, List, Sequence, Tuple

import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from ml.src.dataset import (
    augment_sequence_262,
    group_kfold_splits,
    signer_independent_split,
    synthesize_hard_none_samples,
)
from ml.src.model import (
    ALL_BACKBONES,
    BACKBONE_DESCRIPTIONS,
    SUPPORTED_BACKBONES,
    build_stateless_calibrated_inference_model,
    build_vsl_temporal_model,
    compute_masked_active_logits,
    create_tflite_interpreter,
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
    trained_idx: Sequence[int] | None = None,
) -> List[Dict[str, Any]]:
    trained_set = set(active_idx if trained_idx is None else trained_idx)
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

        if idx not in trained_set:
            status = "CHUA_CO_DU_LIEU"
        elif support == 0:
            status = "CHUA_CO_NGUOI_TEST"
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
) -> Dict[str, Dict[str, Any]]:
    if brightness is None or len(brightness) != len(y_true):
        return {}
    buckets = {
        "dark (<70)": brightness < 70,
        "normal (70-170)": (brightness >= 70) & (brightness <= 170),
        "bright (>170)": brightness > 170,
    }
    out: Dict[str, Dict[str, Any]] = {}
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


def _collect_misclassified_clips(
    y_true: np.ndarray,
    y_pred: np.ndarray,
    probs: np.ndarray,
    labels: List[str],
    test_signers: np.ndarray,
    clip_ids: np.ndarray | None,
    brightness: np.ndarray | None,
    hand_rates: np.ndarray | None,
    durations: np.ndarray | None,
) -> List[Dict[str, Any]]:
    rows: List[Dict[str, Any]] = []
    for idx in range(len(y_true)):
        t_i = int(y_true[idx])
        p_i = int(y_pred[idx])
        if t_i == p_i:
            continue
        rows.append(
            {
                "clipId": str(clip_ids[idx]) if clip_ids is not None else f"test_idx_{idx}",
                "signerId": str(test_signers[idx]),
                "trueWord": labels[t_i],
                "predictedWord": labels[p_i],
                "predProb": round(float(probs[idx, p_i]), 4),
                "trueWordProb": round(float(probs[idx, t_i]), 4),
                "handRate": round(float(hand_rates[idx]), 3) if hand_rates is not None else None,
                "brightness": round(float(brightness[idx]), 1) if brightness is not None else None,
                "durationSec": round(float(durations[idx]), 2) if durations is not None else None,
            }
        )
    rows.sort(key=lambda r: -r["predProb"])
    return rows


def _measure_tflite_latency(
    tflite_path: Path,
    sample_30x262: np.ndarray,
    warmup: int = 15,
    runs: int = 80,
) -> Dict[str, float]:
    interpreter = create_tflite_interpreter(tflite_path)
    in_det = interpreter.get_input_details()[0]
    arr = np.asarray(sample_30x262, dtype=np.float32)[None, :, :]
    for _ in range(warmup):
        interpreter.set_tensor(in_det["index"], arr)
        interpreter.invoke()

    timings_ms = []
    for _ in range(runs):
        t0 = time.perf_counter()
        interpreter.set_tensor(in_det["index"], arr)
        interpreter.invoke()
        timings_ms.append((time.perf_counter() - t0) * 1000.0)

    t_arr = np.asarray(timings_ms, dtype=np.float64)
    return {
        "p50Ms": round(float(np.percentile(t_arr, 50)), 3),
        "p95Ms": round(float(np.percentile(t_arr, 95)), 3),
        "meanMs": round(float(np.mean(t_arr)), 3),
    }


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
    y_true: np.ndarray,
    probs: np.ndarray,
    lighting_stats: Dict[str, Dict[str, Any]],
    target_acc: float,
    title: str,
) -> None:
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    fig, axes = plt.subplots(2, 3, figsize=(20, 12))
    fig.suptitle(title, fontsize=15, fontweight="bold")

    epochs = range(1, len(history.get("loss", [])) + 1)
    axes[0, 0].plot(epochs, history.get("loss", []), label="Train Loss", linewidth=2)
    axes[0, 0].plot(epochs, history.get("val_loss", []), label="Val Loss", linewidth=2)
    axes[0, 0].set_title("1. Loss theo Epoch")
    axes[0, 0].set_xlabel("Epoch")
    axes[0, 0].grid(True, alpha=0.3)
    axes[0, 0].legend()

    axes[0, 1].plot(epochs, [v * 100 for v in history.get("accuracy", [])], label="Train Acc (%)", linewidth=2)
    axes[0, 1].plot(epochs, [v * 100 for v in history.get("val_accuracy", [])], label="Val Acc (%)", linewidth=2)
    axes[0, 1].axhline(90, color="orange", linestyle="--", label="Muc tieu 90%")
    axes[0, 1].axhline(95, color="green", linestyle=":", label="Chuan manh 95%")
    axes[0, 1].set_title("2. Accuracy theo Epoch")
    axes[0, 1].set_xlabel("Epoch")
    axes[0, 1].set_ylim(0, 103)
    axes[0, 1].grid(True, alpha=0.3)
    axes[0, 1].legend()

    # Reliability calibration curve
    top1_p = np.max(probs, axis=-1)
    top1_pred = np.argmax(probs, axis=-1)
    correct = (top1_pred == y_true).astype(np.float64)
    bin_confs, bin_accs = [], []
    for b in range(10):
        lo, hi = b * 0.1, (b + 1) * 0.1
        mask = (top1_p >= lo) & (top1_p <= hi if b == 9 else top1_p < hi)
        if np.any(mask):
            bin_confs.append(float(np.mean(top1_p[mask])) * 100)
            bin_accs.append(float(np.mean(correct[mask])) * 100)
    axes[0, 2].plot([0, 100], [0, 100], linestyle="--", color="gray", label="Ly tuong (chuan)")
    if bin_confs:
        axes[0, 2].plot(bin_confs, bin_accs, marker="o", linewidth=2, label="Sau Temperature")
    axes[0, 2].axvline(80, color="red", linestyle=":", label="Nguong khoa App (80%)")
    axes[0, 2].set_title("3. Reliability Diagram (Do tin cay that)")
    axes[0, 2].set_xlabel("Confidence du doan (%)")
    axes[0, 2].set_ylabel("Ty le dung thuc te (%)")
    axes[0, 2].set_xlim(0, 105)
    axes[0, 2].set_ylim(0, 105)
    axes[0, 2].grid(True, alpha=0.3)
    axes[0, 2].legend()

    # Confusion matrix heatmap (cap to top-25 most frequent classes when >40 classes so 450-word runs never stall matplotlib)
    if cm.shape[0] > 40:
        row_totals = cm.sum(axis=1)
        top_idx = np.argsort(-row_totals)[:25]
        cm_plot = cm[np.ix_(top_idx, top_idx)]
        cm_labels = [active_labels[int(k)] for k in top_idx]
        cm_title = f"4. Confusion Matrix (Top 25/{len(active_labels)} lop)"
    else:
        cm_plot = cm
        cm_labels = list(active_labels)
        cm_title = "4. Confusion Matrix (Tap Test Nguoi La)"
    im = axes[1, 0].imshow(cm_plot, cmap="Blues")
    axes[1, 0].set_title(cm_title)
    axes[1, 0].set_xticks(range(len(cm_labels)))
    axes[1, 0].set_xticklabels(cm_labels, rotation=45, ha="right", fontsize=7)
    axes[1, 0].set_yticks(range(len(cm_labels)))
    axes[1, 0].set_yticklabels(cm_labels, fontsize=7)
    thresh = cm_plot.max() * 0.5 if cm_plot.size > 0 else 0
    for i in range(cm_plot.shape[0]):
        for j in range(cm_plot.shape[1]):
            if cm_plot[i, j] > 0:
                axes[1, 0].text(
                    j,
                    i,
                    str(cm_plot[i, j]),
                    ha="center",
                    va="center",
                    color="white" if cm_plot[i, j] > thresh else "black",
                    fontsize=7,
                )
    fig.colorbar(im, ax=axes[1, 0], fraction=0.046, pad=0.04)

    # Per-word bar chart (show top-15 strongest + bottom-15 weakest when >40 words)
    plot_word_rows = (
        list(per_word_rows[:15]) + list(per_word_rows[-15:])
        if len(per_word_rows) > 40
        else list(per_word_rows)
    )
    words_sorted = [r["word"] for r in plot_word_rows]
    accs_sorted = [r["accuracy"] * 100 for r in plot_word_rows]
    colors = [
        "#16A34A" if a >= 95 else ("#2563EB" if a >= target_acc * 100 else ("#F59E0B" if a >= 85 else "#DC2626"))
        for a in accs_sorted
    ]
    axes[1, 1].barh(words_sorted[::-1], accs_sorted[::-1], color=colors[::-1])
    axes[1, 1].axvline(target_acc * 100, color="navy", linestyle="--", label=f"Bat tu ({target_acc:.0%})")
    axes[1, 1].axvline(95, color="green", linestyle=":", label="95%")
    axes[1, 1].set_xlim(0, 105)
    axes[1, 1].set_title(
        f"5. Top 15 Manh & 15 Yeu ({len(per_word_rows)} tu)" if len(per_word_rows) > 40 else "5. Do chinh xac tung tu (Manh -> Yeu)"
    )
    axes[1, 1].set_xlabel("Accuracy (%)")
    axes[1, 1].grid(True, axis="x", alpha=0.3)
    axes[1, 1].legend()

    # Lighting accuracy breakdown
    if lighting_stats:
        l_names = list(lighting_stats.keys())
        l_accs = [lighting_stats[k]["accuracy"] * 100 for k in l_names]
        axes[1, 2].bar(l_names, l_accs, color=["#334155", "#2563EB", "#F59E0B"][: len(l_names)])
        axes[1, 2].axhline(90, color="green", linestyle="--", label="Muc tieu 90%")
        axes[1, 2].set_ylim(0, 105)
        axes[1, 2].set_title("6. Accuracy theo Dieu kien Anh sang")
        axes[1, 2].set_ylabel("Accuracy (%)")
        axes[1, 2].grid(True, axis="y", alpha=0.3)
        axes[1, 2].legend()
    else:
        axes[1, 2].axis("off")

    plt.tight_layout(rect=[0, 0.02, 1, 0.95])
    plt.savefig(out_path, dpi=160)
    plt.close(fig)


DEFAULT_DEPLOYMENT_GATES: Dict[str, float] = {
    "maxLatencyP50Ms": 5.0,
    "maxLatencyP95Ms": 15.0,
    "maxTfliteKB": 5120.0,
    "minAcceptedPrecision": 0.95,
    "maxNoneFalsePositiveRate": 0.10,
    "maxEce": 0.08,
}


def evaluate_model_constraints(
    metrics: Dict[str, Any],
    gates: Dict[str, float] | None = None,
) -> Dict[str, Any]:
    """Check hard deployment gates (speed, size, precision, false positives, calibration)."""
    g = {**DEFAULT_DEPLOYMENT_GATES, **(gates or {})}
    op = metrics.get("operatingPoint", {})
    lat = metrics.get("latencyMs", {})

    p50 = float(lat.get("p50Ms", 999.0))
    p95 = float(lat.get("p95Ms", 999.0))
    kb = float(metrics.get("tfliteKB", 99999.0))
    prec = float(op.get("acceptedWordPrecision", 0.0))
    fpr = float(op.get("noneFalsePositiveRate", 1.0))
    ece = float(op.get("expectedCalibrationError", 1.0))

    checks = {
        "latencyP50": p50 <= float(g["maxLatencyP50Ms"]),
        "latencyP95": p95 <= float(g["maxLatencyP95Ms"]),
        "modelSize": kb <= float(g["maxTfliteKB"]),
        "acceptedPrecision": prec >= float(g["minAcceptedPrecision"]),
        "noneFalsePositive": fpr <= float(g["maxNoneFalsePositiveRate"]),
        "calibrationEce": ece <= float(g["maxEce"]),
    }
    failed = [name for name, ok in checks.items() if not ok]
    return {
        "allPassed": len(failed) == 0,
        "passedCount": sum(1 for ok in checks.values() if ok),
        "totalGates": len(checks),
        "failedGates": failed,
        "gateChecks": checks,
        "thresholds": {k: float(v) for k, v in g.items()},
    }


def compute_multifactor_score(
    metrics: Dict[str, Any],
    gates: Dict[str, float] | None = None,
) -> Dict[str, float]:
    """Compute transparent 5-pillar multi-factor score in [0, 1] for model comparison.

    Weights:
    - 30% Accuracy & Per-word Balance (Test Acc 14%, Macro-F1 10%, Worst-Word Acc 6%)
    - 25% App-Threshold Operating Quality (Prec@0.8 13%, Accept@0.8 12%)
    - 20% Safety & Probability Calibration (1 - None FPR 13%, Calibration ECE 7%)
    - 15% Mobile Speed & Footprint (Latency P95 8%, Latency P50 4%, TFLite Size 3%)
    - 10% Real-World Stress Robustness (Tilt / Low-FPS / 1-Hand Stress Test Acc 10%)
    """
    g = {**DEFAULT_DEPLOYMENT_GATES, **(gates or {})}
    op = metrics.get("operatingPoint", {})
    lat = metrics.get("latencyMs", {})

    test_acc = float(metrics.get("testAcc", 0.0))
    macro_f1 = float(metrics.get("testMacroF1", 0.0))
    worst_word = float(metrics.get("worstWordAcc", test_acc))
    prec = float(op.get("acceptedWordPrecision", 0.0))
    accept = float(op.get("wordAcceptRate", 0.0))
    fpr = float(op.get("noneFalsePositiveRate", 1.0))
    ece = float(op.get("expectedCalibrationError", 1.0))
    stress_acc = float(metrics.get("stressTestAcc", test_acc))

    p50 = float(lat.get("p50Ms", 99.0))
    p95 = float(lat.get("p95Ms", 99.0))
    kb = float(metrics.get("tfliteKB", 10240.0))

    max_p50 = max(float(g["maxLatencyP50Ms"]), 0.5)
    max_p95 = max(float(g["maxLatencyP95Ms"]), 1.0)
    max_kb = max(float(g["maxTfliteKB"]), 512.0)

    speed_p50_norm = float(np.clip(1.0 - (p50 / (max_p50 * 2.0)), 0.0, 1.0))
    speed_p95_norm = float(np.clip(1.0 - (p95 / (max_p95 * 2.0)), 0.0, 1.0))
    size_norm = float(np.clip(1.0 - (kb / (max_kb * 1.5)), 0.0, 1.0))
    ece_norm = float(np.clip(1.0 - (ece / 0.16), 0.0, 1.0))

    accuracy_balance = 0.14 * test_acc + 0.10 * macro_f1 + 0.06 * worst_word
    practical_threshold = 0.13 * prec + 0.12 * accept
    safety_calibration = 0.13 * (1.0 - fpr) + 0.07 * ece_norm
    speed_efficiency = 0.08 * speed_p95_norm + 0.04 * speed_p50_norm + 0.03 * size_norm
    robustness = 0.10 * stress_acc
    total = accuracy_balance + practical_threshold + safety_calibration + speed_efficiency + robustness

    return {
        "accuracyBalance": round(accuracy_balance, 4),
        "practicalThreshold": round(practical_threshold, 4),
        "safetyCalibration": round(safety_calibration, 4),
        "speedEfficiency": round(speed_efficiency, 4),
        "robustness": round(robustness, 4),
        "totalScore": round(total, 4),
    }


def rank_model_candidates(results: Sequence[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Rank models with hard deployment gates taking strict priority over raw score."""
    return sorted(
        results,
        key=lambda r: (
            0 if r.get("constraints", {}).get("allPassed", False) else 1,
            len(r.get("constraints", {}).get("failedGates", [])),
            -float(r.get("compositeScore", 0.0)),
            -float(r.get("testAcc", 0.0)),
            float(r.get("latencyMs", {}).get("p95Ms", 999.0)),
        ),
    )


def _build_stress_test_set(X_test: np.ndarray, seed: int) -> np.ndarray:
    """Deterministic tilted, low-FPS, jittered, resting-hand-dropped stress test copy of X_test."""
    rng = np.random.default_rng(seed + 777)
    return np.stack(
        [
            augment_sequence_262(seq, rng, allow_mirror=False, resting_hand_drop_prob=0.25)
            for seq in X_test
        ],
        axis=0,
    ).astype(np.float32)


def _write_model_comparison_report(
    leaderboard_summary: Sequence[Dict[str, Any]],
    out_dir: Path,
    stage: str,
    split_mode: str,
) -> Path:
    """Persist structured CSV + Markdown comparison report across all benchmarked architectures."""
    out_dir.mkdir(parents=True, exist_ok=True)
    csv_path = out_dir / "model_comparison.csv"
    md_path = out_dir / "model_comparison.md"

    csv_rows: List[Dict[str, Any]] = []
    md_lines = [
        f"# So sánh các kiến trúc mô hình nhận diện VSL Miền Nam ({stage})",
        "",
        f"- Chế độ chia tập: `{split_mode}`",
        f"- Số kiến trúc so sánh: `{len(leaderboard_summary)}`",
        "",
        "| Hạng | Kiến trúc | Gate | Test Acc | Macro-F1 | Từ yếu nhất | Bật (>=90%) | Prec@0.8 | Accept@0.8 | Báo giả `none` | ECE | Stress Acc | P50 / P95 (ms) | FPS | TFLite (KB) | Params | Điểm tổng hợp |",
        "|---:|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for rank, r in enumerate(leaderboard_summary, start=1):
        op = r.get("operatingPoint", {})
        lat = r.get("latencyMs", {})
        cons = r.get("constraints", {})
        bd = r.get("scoreBreakdown", {})
        bb = str(r["backbone"])
        desc = BACKBONE_DESCRIPTIONS.get(bb, bb)
        chosen = " **(CHỌN)**" if rank == 1 else ""
        gate_label = (
            f"PASS ({cons.get('passedCount', 0)}/{cons.get('totalGates', 6)})"
            if cons.get("allPassed", False)
            else f"FAIL ({', '.join(cons.get('failedGates', []))})"
        )
        p50 = float(lat.get("p50Ms", 0.0))
        p95 = float(lat.get("p95Ms", 0.0))
        fps = round(1000.0 / max(p50, 0.05), 1)
        stress_acc = float(r.get("stressTestAcc", r.get("testAcc", 0.0)))
        worst_acc = float(r.get("worstWordAcc", 0.0))
        enabled_cnt = int(r.get("enabledWordsCount", 0))
        total_words = int(r.get("trainedWordsCount", 0))

        csv_rows.append(
            {
                "rank": rank,
                "backbone": bb,
                "description": desc,
                "gateStatus": "PASS" if cons.get("allPassed", False) else "FAIL",
                "failedGates": ";".join(cons.get("failedGates", [])),
                "params": r["params"],
                "epochsTrained": r["epochsTrained"],
                "bestValAcc": r["bestValAcc"],
                "testAcc": r["testAcc"],
                "testMacroF1": r["testMacroF1"],
                "worstWordAcc": worst_acc,
                "enabledWordsCount": enabled_cnt,
                "trainedWordsCount": total_words,
                "stressTestAcc": stress_acc,
                "acceptedWordPrecision": op.get("acceptedWordPrecision", 0.0),
                "wordAcceptRate": op.get("wordAcceptRate", 0.0),
                "noneFalsePositiveRate": op.get("noneFalsePositiveRate", 0.0),
                "expectedCalibrationError": op.get("expectedCalibrationError", 0.0),
                "p50Ms": p50,
                "p95Ms": p95,
                "throughputFps": fps,
                "tfliteKB": r["tfliteKB"],
                "trainSeconds": r["trainSeconds"],
                "scoreAccuracyBalance": bd.get("accuracyBalance", 0.0),
                "scorePracticalThreshold": bd.get("practicalThreshold", 0.0),
                "scoreSafetyCalibration": bd.get("safetyCalibration", 0.0),
                "scoreSpeedEfficiency": bd.get("speedEfficiency", 0.0),
                "scoreRobustness": bd.get("robustness", 0.0),
                "compositeScore": r["compositeScore"],
            }
        )
        md_lines.append(
            f"| {rank} | `{bb}`{chosen} | {gate_label} | "
            f"{float(r['testAcc']):.2%} | {float(r['testMacroF1']):.2%} | "
            f"{worst_acc:.2%} | {enabled_cnt}/{total_words} | "
            f"{float(op.get('acceptedWordPrecision', 0.0)):.2%} | "
            f"{float(op.get('wordAcceptRate', 0.0)):.2%} | "
            f"{float(op.get('noneFalsePositiveRate', 0.0)):.2%} | "
            f"{float(op.get('expectedCalibrationError', 0.0)):.4f} | "
            f"{stress_acc:.2%} | {p50:.2f} / {p95:.2f} | {fps:.0f} | "
            f"{float(r['tfliteKB']):.1f} | {int(r['params']):,} | "
            f"**{float(r['compositeScore']) * 100:.2f}/100** |"
        )

    if csv_rows:
        with csv_path.open("w", newline="", encoding="utf-8") as fp:
            writer = csv.DictWriter(fp, fieldnames=list(csv_rows[0].keys()))
            writer.writeheader()
            writer.writerows(csv_rows)

    md_lines.extend(
        [
            "",
            "## Ràng buộc cứng triển khai trên điện thoại (Hard Deployment Gates)",
            "- Tốc độ CPU TFLite: `P50 <= 5.0 ms`, `P95 <= 15.0 ms` (chạy mượt không giật khung hình).",
            "- Dung lượng TFLite: `<= 5,120 KB` (`5.0 MB`).",
            "- An toàn khóa từ ở ngưỡng App (`0.80`): `Precision >= 95%`, `Báo giả none <= 10%`, `ECE <= 0.08`.",
            "- Mô hình đạt toàn bộ ràng buộc cứng luôn được ưu tiên xếp trên mô hình vi phạm bất kỳ ràng buộc nào.",
            "",
            "## Công thức điểm tổng hợp đa yếu tố (`100 điểm`)",
            "- **30% Chính xác & Đồng đều từng từ:** `14% Test Acc + 10% Macro-F1 + 6% Từ yếu nhất`.",
            "- **25% Mượt thực chiến tại ngưỡng App (`0.80`):** `13% Precision@0.8 + 12% Accept Rate@0.8`.",
            "- **20% Chống báo giả & Hiệu chuẩn xác suất:** `13% (1 - None FPR) + 7% Calibration ECE`.",
            "- **15% Tốc độ & Tài nguyên di động:** `8% P95 Latency + 4% P50 Latency + 3% TFLite Size`.",
            "- **10% Độ bền điều kiện thực tế (Stress-Test):** đánh giá trên bản biến dạng góc `±18°`, rung FPS thấp & ẩn tay nghỉ 1 tay.",
            "",
        ]
    )
    md_path.write_text("\n".join(md_lines), encoding="utf-8")
    return md_path


def _save_model_comparison_png(
    leaderboard_summary: Sequence[Dict[str, Any]],
    out_path: Path,
    title: str,
) -> None:
    if len(leaderboard_summary) < 2:
        return
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    names = [str(r["backbone"]) for r in leaderboard_summary]
    x = np.arange(len(names))
    fig, axes = plt.subplots(2, 2, figsize=(18, 12))
    fig.suptitle(title, fontsize=15, fontweight="bold")

    # 1. Test Accuracy, Macro-F1 & Real-World Stress Accuracy
    accs = [float(r["testAcc"]) * 100.0 for r in leaderboard_summary]
    f1s = [float(r["testMacroF1"]) * 100.0 for r in leaderboard_summary]
    stresses = [float(r.get("stressTestAcc", r["testAcc"])) * 100.0 for r in leaderboard_summary]
    w = 0.26
    axes[0, 0].bar(x - w, accs, w, label="Test Acc (%)", color="#2563EB")
    axes[0, 0].bar(x, f1s, w, label="Macro-F1 (%)", color="#16A34A")
    axes[0, 0].bar(x + w, stresses, w, label="Stress Acc (nghieng/1-tay) (%)", color="#F59E0B")
    axes[0, 0].axhline(90, color="#64748B", linestyle="--", linewidth=1)
    axes[0, 0].set_title("1. Do chinh xac, Macro-F1 & Do ben thuc te")
    axes[0, 0].set_xticks(x)
    axes[0, 0].set_xticklabels(names, rotation=20, ha="right", fontsize=9)
    axes[0, 0].set_ylim(0, 106)
    axes[0, 0].grid(True, axis="y", alpha=0.3)
    axes[0, 0].legend(fontsize=8)

    # 2. Pareto Frontier: Latency P95 (ms) vs Test Accuracy (%) (bubble size = TFLite KB)
    p95s = [float(r["latencyMs"].get("p95Ms", r["latencyMs"].get("p50Ms", 1.0))) for r in leaderboard_summary]
    kbs = [float(r["tfliteKB"]) for r in leaderboard_summary]
    bubble_sizes = [max(90.0, kb * 0.25) for kb in kbs]
    colors_gate = [
        "#16A34A" if r.get("constraints", {}).get("allPassed", False) else "#DC2626"
        for r in leaderboard_summary
    ]
    axes[0, 1].scatter(p95s, accs, s=bubble_sizes, c=colors_gate, alpha=0.78, edgecolors="#0F172A", linewidth=1.2)
    for idx_m, nm in enumerate(names):
        axes[0, 1].annotate(
            f"{nm}\n({p95s[idx_m]:.2f}ms, {kbs[idx_m]:.0f}KB)",
            (p95s[idx_m], accs[idx_m]),
            textcoords="offset points",
            xytext=(6, 4),
            fontsize=8,
        )
    axes[0, 1].axvline(15.0, color="#16A34A", linestyle="--", label="Rang buoc P95 <= 15ms")
    axes[0, 1].set_title("2. Pareto Toc do (P95 ms) vs Do chinh xac (Co bong = KB)")
    axes[0, 1].set_xlabel("Do tre P95 TFLite CPU (ms) - cang thap cang muot")
    axes[0, 1].set_ylabel("Test Accuracy (%)")
    axes[0, 1].grid(True, alpha=0.3)
    axes[0, 1].legend(fontsize=8)

    # 3. Safety & Calibration: Prec@0.8, Accept@0.8, None FPR
    precs = [float(r["operatingPoint"]["acceptedWordPrecision"]) * 100.0 for r in leaderboard_summary]
    accepts = [float(r["operatingPoint"]["wordAcceptRate"]) * 100.0 for r in leaderboard_summary]
    fprs = [float(r["operatingPoint"]["noneFalsePositiveRate"]) * 100.0 for r in leaderboard_summary]
    axes[1, 0].bar(x - w, precs, w, label="Prec@0.8 (%)", color="#0EA5E9")
    axes[1, 0].bar(x, accepts, w, label="Accept@0.8 (%)", color="#6366F1")
    axes[1, 0].bar(x + w, fprs, w, label="Bao gia none (%) (<=10%)", color="#DC2626")
    axes[1, 0].axhline(10.0, color="#DC2626", linestyle=":", linewidth=1.2)
    axes[1, 0].axhline(95.0, color="#0EA5E9", linestyle=":", linewidth=1.2)
    axes[1, 0].set_title("3. An toan khoa tu (@0.80) & Chong bao gia")
    axes[1, 0].set_xticks(x)
    axes[1, 0].set_xticklabels(names, rotation=20, ha="right", fontsize=9)
    axes[1, 0].set_ylim(0, 108)
    axes[1, 0].grid(True, axis="y", alpha=0.3)
    axes[1, 0].legend(fontsize=8)

    # 4. Multi-factor Weighted Score Breakdown (100-point stacked bar + Gate PASS/FAIL)
    s_acc = np.array([float(r.get("scoreBreakdown", {}).get("accuracyBalance", 0.0)) * 100 for r in leaderboard_summary])
    s_prac = np.array([float(r.get("scoreBreakdown", {}).get("practicalThreshold", 0.0)) * 100 for r in leaderboard_summary])
    s_safe = np.array([float(r.get("scoreBreakdown", {}).get("safetyCalibration", 0.0)) * 100 for r in leaderboard_summary])
    s_spd = np.array([float(r.get("scoreBreakdown", {}).get("speedEfficiency", 0.0)) * 100 for r in leaderboard_summary])
    s_rob = np.array([float(r.get("scoreBreakdown", {}).get("robustness", 0.0)) * 100 for r in leaderboard_summary])

    axes[1, 1].barh(names[::-1], s_acc[::-1], label="Chinh xac (30)", color="#2563EB")
    axes[1, 1].barh(names[::-1], s_prac[::-1], left=s_acc[::-1], label="Thuc chien (25)", color="#0EA5E9")
    axes[1, 1].barh(names[::-1], s_safe[::-1], left=(s_acc + s_prac)[::-1], label="An toan (20)", color="#16A34A")
    axes[1, 1].barh(names[::-1], s_spd[::-1], left=(s_acc + s_prac + s_safe)[::-1], label="Toc do/Nhe (15)", color="#7C3AED")
    axes[1, 1].barh(names[::-1], s_rob[::-1], left=(s_acc + s_prac + s_safe + s_spd)[::-1], label="Ben bi (10)", color="#F59E0B")
    totals = (s_acc + s_prac + s_safe + s_spd + s_rob)[::-1]
    rev_rows = list(leaderboard_summary)[::-1]
    for i_bar, tot in enumerate(totals):
        tag = "PASS" if rev_rows[i_bar].get("constraints", {}).get("allPassed", False) else "FAIL"
        axes[1, 1].text(tot + 0.8, i_bar, f"{tot:.1f} [{tag}]", va="center", fontsize=8, fontweight="bold")
    axes[1, 1].set_xlim(0, 112)
    axes[1, 1].set_title("4. Xep hang Diem da yeu to (100 diem) & Gate")
    axes[1, 1].set_xlabel("Tong diem (/100)")
    axes[1, 1].grid(True, axis="x", alpha=0.3)
    axes[1, 1].legend(fontsize=8, loc="lower right")

    plt.tight_layout(rect=[0, 0.02, 1, 0.94])
    plt.savefig(out_path, dpi=160)
    plt.close(fig)


_BACKBONE_DISPLAY_NAMES: Dict[str, str] = {
    "squeezeformer": "Squeezeformer",
    "conformer": "Conformer",
    "mstcn_transformer": "MS-TCN + Transformer",
    "part_fusion_net": "Part-Fusion Net",
    "tcn_bigru": "TCN + BiGRU",
    "bigru_only": "BiGRU (Cơ sở)",
    "tcn_only": "Dilated TCN (Cơ sở)",
}


def _backbone_pretty(name: str) -> str:
    return _BACKBONE_DISPLAY_NAMES.get(name, name)


def export_individual_presentation_charts(
    charts_dir: Path,
    leaderboard_summary: Sequence[Dict[str, Any]],
    selected_backbone: str,
    stage_label: str,
    history: Dict[str, List[float]] | None = None,
    per_word_rows: Sequence[Dict[str, Any]] | None = None,
    y_true: np.ndarray | None = None,
    probs: np.ndarray | None = None,
    lighting_stats: Dict[str, Dict[str, Any]] | None = None,
    target_acc: float = 0.90,
    ece_value: float | None = None,
) -> List[Path]:
    """Export separate 300-DPI Vietnamese-accented presentation PNGs (one chart per file, zero 'AI' wording)."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    plt.rcParams["font.family"] = "DejaVu Sans"
    plt.rcParams["axes.unicode_minus"] = False

    charts_dir.mkdir(parents=True, exist_ok=True)
    saved: List[Path] = []

    def _style_ax(ax: Any, grid_axis: str = "y") -> None:
        ax.spines["top"].set_visible(False)
        ax.spines["right"].set_visible(False)
        ax.spines["left"].set_color("#CBD5E1")
        ax.spines["bottom"].set_color("#CBD5E1")
        ax.grid(True, axis=grid_axis, linestyle="--", alpha=0.32, color="#94A3B8")
        ax.set_axisbelow(True)

    if len(leaderboard_summary) >= 2:
        names_raw = [str(r["backbone"]) for r in leaderboard_summary]
        names = [_backbone_pretty(n) for n in names_raw]
        x = np.arange(len(names))

        # 1. Test Accuracy, Macro-F1 & Real-World Stress Accuracy
        accs = [float(r["testAcc"]) * 100.0 for r in leaderboard_summary]
        f1s = [float(r["testMacroF1"]) * 100.0 for r in leaderboard_summary]
        stresses = [float(r.get("stressTestAcc", r["testAcc"])) * 100.0 for r in leaderboard_summary]

        fig, ax = plt.subplots(figsize=(12.5, 6.8))
        w = 0.25
        b1 = ax.bar(x - w, accs, w, label="Độ chính xác tập kiểm thử (Test Acc)", color="#2563EB", edgecolor="white")
        b2 = ax.bar(x, f1s, w, label="Macro-F1 cân bằng các từ", color="#16A34A", edgecolor="white")
        b3 = ax.bar(x + w, stresses, w, label="Độ bền điều kiện nghiêng / 1 tay (Stress-Test)", color="#F59E0B", edgecolor="white")
        ax.axhline(90.0, color="#475569", linestyle="--", linewidth=1.2, label="Mốc mục tiêu 90%")
        for bars in (b1, b2, b3):
            for bar in bars:
                h = bar.get_height()
                ax.text(
                    bar.get_x() + bar.get_width() / 2.0,
                    h + 0.9,
                    f"{h:.1f}%",
                    ha="center",
                    va="bottom",
                    fontsize=8.2,
                    fontweight="bold",
                    color="#0F172A",
                )
        ax.set_title(
            f"So sánh Độ chính xác, Macro-F1 và Độ bền thực tế ({stage_label})",
            fontsize=13.5,
            fontweight="bold",
            pad=18,
            color="#0F172A",
        )
        ax.set_ylabel("Tỷ lệ (%)", fontsize=11, fontweight="bold")
        ax.set_xticks(x)
        ax.set_xticklabels(names, rotation=16, ha="right", fontsize=10)
        ax.set_ylim(max(0.0, min(accs + f1s + stresses) - 12.0), 106.5)
        _style_ax(ax, "y")
        ax.legend(loc="upper center", bbox_to_anchor=(0.5, -0.17), ncol=2, frameon=False, fontsize=9.5)
        plt.tight_layout()
        p1 = charts_dir / "01_so_sanh_do_chinh_xac.png"
        fig.savefig(p1, dpi=300, bbox_inches="tight", facecolor="white")
        plt.close(fig)
        saved.append(p1)

        # 2. Pareto Frontier: Latency P95 (ms) vs Test Accuracy (%) (bubble size = TFLite KB)
        p95s = [float(r["latencyMs"].get("p95Ms", r["latencyMs"].get("p50Ms", 1.0))) for r in leaderboard_summary]
        kbs = [float(r["tfliteKB"]) for r in leaderboard_summary]
        bubble_sizes = [max(160.0, min(1400.0, kb * 0.28)) for kb in kbs]
        passed_flags = [bool(r.get("constraints", {}).get("allPassed", False)) for r in leaderboard_summary]
        colors_gate = ["#16A34A" if ok else "#DC2626" for ok in passed_flags]

        fig, ax = plt.subplots(figsize=(12.2, 6.8))
        ax.scatter(p95s, accs, s=bubble_sizes, c=colors_gate, alpha=0.82, edgecolors="#0F172A", linewidth=1.4, zorder=3)

        min_x, max_x = min(p95s), max(p95s)
        span_x = max(0.35, max_x - min_x)
        x_lo = max(0.0, min_x - 0.18 * span_x)
        label_col_x = max_x + 0.18 * span_x
        x_hi = max_x + 0.85 * span_x

        min_y, max_y = min(accs), max(accs)
        span_y = max(2.5, max_y - min_y)
        y_lo = max(0.0, min_y - 0.35 * span_y)
        y_hi = min(101.5, max_y + 0.35 * span_y)

        # Place callout cards in a dedicated, evenly-spaced right-side column sorted by Accuracy (guarantees zero overlap)
        order_by_acc = sorted(range(len(names)), key=lambda i: (-accs[i], p95s[i]))
        slot_ys = np.linspace(y_hi - 0.10 * (y_hi - y_lo), y_lo + 0.14 * (y_hi - y_lo), len(names))
        for slot_i, idx_m in enumerate(order_by_acc):
            is_best = names_raw[idx_m] == selected_backbone
            tag = " [CHỌN]" if is_best else ""
            ax.annotate(
                f"{names[idx_m]}{tag}  ({accs[idx_m]:.2f}% | {p95s[idx_m]:.2f} ms | {kbs[idx_m]:.0f} KB)",
                xy=(p95s[idx_m], accs[idx_m]),
                xytext=(label_col_x, float(slot_ys[slot_i])),
                va="center",
                ha="left",
                fontsize=9.0,
                fontweight="bold" if is_best else "normal",
                color="#0F172A",
                bbox=dict(
                    boxstyle="round,pad=0.35",
                    fc="#EFF6FF" if is_best else "white",
                    ec="#2563EB" if is_best else "#CBD5E1",
                    lw=1.3 if is_best else 0.9,
                    alpha=0.96,
                ),
                arrowprops=dict(arrowstyle="-", color="#64748B", lw=1.0, connectionstyle="arc3,rad=0.05"),
                zorder=4,
            )
        ax.scatter([], [], s=180, c="#16A34A", edgecolors="#0F172A", label="Đạt đủ 6/6 ràng buộc di động (cỡ bóng = dung lượng KB)")
        ax.scatter([], [], s=180, c="#DC2626", edgecolors="#0F172A", label="Chưa đạt ràng buộc di động")
        ax.set_title(
            f"Cân bằng Tốc độ xử lý (P95 ms) và Độ chính xác ({stage_label})",
            fontsize=13.5,
            fontweight="bold",
            pad=16,
            color="#0F172A",
        )
        ax.set_xlabel("Độ trễ P95 trên CPU TFLite (ms) — càng thấp càng mượt (ràng buộc ≤ 15 ms)", fontsize=10.8, fontweight="bold")
        ax.set_ylabel("Độ chính xác tập kiểm thử (%)", fontsize=11, fontweight="bold")
        ax.set_xlim(x_lo, x_hi)
        ax.set_ylim(y_lo, y_hi)
        _style_ax(ax, "both")
        ax.legend(loc="upper center", bbox_to_anchor=(0.5, -0.14), ncol=2, frameon=False, fontsize=9.5)
        plt.tight_layout()
        p2 = charts_dir / "02_pareto_toc_do_chinh_xac.png"
        fig.savefig(p2, dpi=300, bbox_inches="tight", facecolor="white")
        plt.close(fig)
        saved.append(p2)

        # 3. Safety & Operating Point at 0.80 Threshold
        precs = [float(r["operatingPoint"]["acceptedWordPrecision"]) * 100.0 for r in leaderboard_summary]
        accepts = [float(r["operatingPoint"]["wordAcceptRate"]) * 100.0 for r in leaderboard_summary]
        fprs = [float(r["operatingPoint"]["noneFalsePositiveRate"]) * 100.0 for r in leaderboard_summary]

        fig, ax = plt.subplots(figsize=(12.5, 6.8))
        w = 0.25
        b1 = ax.bar(x - w, precs, w, label="Độ chính xác khi khóa từ (Prec@0.80 ≥ 95%)", color="#0284C7", edgecolor="white")
        b2 = ax.bar(x, accepts, w, label="Tỷ lệ chấp nhận từ thật (Accept@0.80)", color="#6366F1", edgecolor="white")
        b3 = ax.bar(x + w, fprs, w, label="Tỷ lệ báo giả khi nghỉ/nền (none FPR ≤ 10%)", color="#DC2626", edgecolor="white")
        ax.axhline(95.0, color="#0284C7", linestyle=":", linewidth=1.3)
        ax.axhline(10.0, color="#DC2626", linestyle=":", linewidth=1.3)
        for bars in (b1, b2, b3):
            for bar in bars:
                h = bar.get_height()
                ax.text(
                    bar.get_x() + bar.get_width() / 2.0,
                    h + 0.9,
                    f"{h:.1f}%",
                    ha="center",
                    va="bottom",
                    fontsize=8.2,
                    fontweight="bold",
                    color="#0F172A",
                )
        ax.set_title(
            f"An toàn khóa từ ở ngưỡng ứng dụng (0.80) và Chống báo giả ({stage_label})",
            fontsize=13.5,
            fontweight="bold",
            pad=16,
            color="#0F172A",
        )
        ax.set_ylabel("Tỷ lệ (%)", fontsize=11, fontweight="bold")
        ax.set_xticks(x)
        ax.set_xticklabels(names, rotation=16, ha="right", fontsize=10)
        ax.set_ylim(0.0, 109.0)
        _style_ax(ax, "y")
        ax.legend(loc="upper center", bbox_to_anchor=(0.5, -0.17), ncol=2, frameon=False, fontsize=9.5)
        plt.tight_layout()
        p3 = charts_dir / "03_an_toan_khoa_tu_bao_gia.png"
        fig.savefig(p3, dpi=300, bbox_inches="tight", facecolor="white")
        plt.close(fig)
        saved.append(p3)

        # 4. Multi-factor 100-Point Score Breakdown + Deployment Gate
        s_acc = np.array([float(r.get("scoreBreakdown", {}).get("accuracyBalance", 0.0)) * 100 for r in leaderboard_summary])
        s_prac = np.array([float(r.get("scoreBreakdown", {}).get("practicalThreshold", 0.0)) * 100 for r in leaderboard_summary])
        s_safe = np.array([float(r.get("scoreBreakdown", {}).get("safetyCalibration", 0.0)) * 100 for r in leaderboard_summary])
        s_spd = np.array([float(r.get("scoreBreakdown", {}).get("speedEfficiency", 0.0)) * 100 for r in leaderboard_summary])
        s_rob = np.array([float(r.get("scoreBreakdown", {}).get("robustness", 0.0)) * 100 for r in leaderboard_summary])

        fig, ax = plt.subplots(figsize=(12.5, 6.4))
        rev_names = names[::-1]
        y_pos = np.arange(len(rev_names))
        ax.barh(y_pos, s_acc[::-1], height=0.58, label="Chính xác & Đồng đều (30đ)", color="#2563EB")
        ax.barh(y_pos, s_prac[::-1], left=s_acc[::-1], height=0.58, label="Mượt ở ngưỡng 0.80 (25đ)", color="#0EA5E9")
        ax.barh(y_pos, s_safe[::-1], left=(s_acc + s_prac)[::-1], height=0.58, label="Chống báo giả & ECE (20đ)", color="#16A34A")
        ax.barh(y_pos, s_spd[::-1], left=(s_acc + s_prac + s_safe)[::-1], height=0.58, label="Tốc độ & Dung lượng (15đ)", color="#7C3AED")
        ax.barh(y_pos, s_rob[::-1], left=(s_acc + s_prac + s_safe + s_spd)[::-1], height=0.58, label="Độ bền Stress-Test (10đ)", color="#F59E0B")
        totals = (s_acc + s_prac + s_safe + s_spd + s_rob)[::-1]
        rev_rows = list(leaderboard_summary)[::-1]
        for i_bar, tot in enumerate(totals):
            ok = bool(rev_rows[i_bar].get("constraints", {}).get("allPassed", False))
            tag = "ĐẠT 6/6" if ok else "CHƯA ĐẠT"
            color_tag = "#15803D" if ok else "#B91C1C"
            ax.text(tot + 1.0, i_bar, f"{tot:.2f}/100  [{tag}]", va="center", fontsize=9.5, fontweight="bold", color=color_tag)
        ax.set_yticks(y_pos)
        ax.set_yticklabels(rev_names, fontsize=10.5, fontweight="bold")
        ax.set_xlim(0.0, 118.0)
        ax.set_xlabel("Điểm tổng hợp đa tiêu chí (thang 100 điểm)", fontsize=11, fontweight="bold")
        ax.set_title(
            f"Xếp hạng tổng hợp 5 tiêu chí và Kiểm định triển khai di động ({stage_label})",
            fontsize=13.5,
            fontweight="bold",
            pad=16,
            color="#0F172A",
        )
        _style_ax(ax, "x")
        ax.legend(loc="upper center", bbox_to_anchor=(0.5, -0.15), ncol=3, frameon=False, fontsize=9.2)
        plt.tight_layout()
        p4 = charts_dir / "04_xep_hang_diem_tong_hop.png"
        fig.savefig(p4, dpi=300, bbox_inches="tight", facecolor="white")
        plt.close(fig)
        saved.append(p4)

    # 5. Training Convergence Curve (Loss & Accuracy)
    if history and history.get("loss"):
        ep_len = len(history["loss"])
        ep_axis = np.arange(1, ep_len + 1)
        fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(13.5, 5.4))
        ax1.plot(ep_axis, history.get("loss", []), label="Mất mát huấn luyện (Train Loss)", linewidth=2.2, color="#2563EB")
        if history.get("val_loss"):
            ax1.plot(ep_axis, history["val_loss"], label="Mất mát kiểm định (Val Loss)", linewidth=2.2, color="#DC2626")
        ax1.set_title("Hàm mất mát (Loss) theo Epoch", fontsize=12, fontweight="bold")
        ax1.set_xlabel("Epoch", fontsize=10.5)
        ax1.set_ylabel("Loss", fontsize=10.5)
        _style_ax(ax1, "both")
        ax1.legend(frameon=False, fontsize=9.5)

        ax2.plot(ep_axis, [v * 100.0 for v in history.get("accuracy", [])], label="Train Accuracy (%)", linewidth=2.2, color="#2563EB")
        if history.get("val_accuracy"):
            ax2.plot(ep_axis, [v * 100.0 for v in history["val_accuracy"]], label="Val Accuracy (%)", linewidth=2.2, color="#16A34A")
        ax2.axhline(90.0, color="#F59E0B", linestyle="--", linewidth=1.2, label="Mốc 90%")
        ax2.set_title("Độ chính xác (Accuracy) theo Epoch", fontsize=12, fontweight="bold")
        ax2.set_xlabel("Epoch", fontsize=10.5)
        ax2.set_ylabel("Độ chính xác (%)", fontsize=10.5)
        ax2.set_ylim(0.0, 103.0)
        _style_ax(ax2, "both")
        ax2.legend(frameon=False, fontsize=9.5)

        fig.suptitle(
            f"Quá trình hội tụ huấn luyện mô hình {_backbone_pretty(selected_backbone)} ({stage_label})",
            fontsize=13.5,
            fontweight="bold",
            y=1.02,
            color="#0F172A",
        )
        plt.tight_layout()
        p5 = charts_dir / "05_duong_cong_huan_luyen.png"
        fig.savefig(p5, dpi=300, bbox_inches="tight", facecolor="white")
        plt.close(fig)
        saved.append(p5)

    # 6. Reliability Calibration Diagram
    if y_true is not None and probs is not None and len(y_true) > 0:
        top1_p = np.max(probs, axis=-1)
        top1_pred = np.argmax(probs, axis=-1)
        correct = (top1_pred == y_true).astype(np.float64)
        bin_confs, bin_accs, bin_cnts = [], [], []
        for b in range(10):
            lo, hi = b * 0.1, (b + 1) * 0.1
            mask = (top1_p >= lo) & (top1_p <= hi if b == 9 else top1_p < hi)
            if np.any(mask):
                bin_confs.append(float(np.mean(top1_p[mask])) * 100.0)
                bin_accs.append(float(np.mean(correct[mask])) * 100.0)
                bin_cnts.append(int(np.sum(mask)))

        fig, ax = plt.subplots(figsize=(9.5, 6.4))
        ax.plot([0, 100], [0, 100], linestyle="--", color="#64748B", linewidth=1.6, label="Đường hiệu chuẩn lý tưởng")
        if bin_confs:
            ax.plot(bin_confs, bin_accs, marker="o", markersize=8, linewidth=2.4, color="#2563EB", label="Mô hình sau Temperature Scaling")
            for cx, cy, cn in zip(bin_confs, bin_accs, bin_cnts):
                if cn >= 5:
                    ax.annotate(f"n={cn}", (cx, cy), textcoords="offset points", xytext=(0, 8), ha="center", fontsize=8.5, color="#1E293B")
        ax.axvline(80.0, color="#DC2626", linestyle=":", linewidth=1.6, label="Ngưỡng khóa từ trên điện thoại (80%)")
        ece_txt = f" | ECE = {ece_value:.4f}" if ece_value is not None else ""
        ax.set_title(
            f"Biểu đồ hiệu chuẩn độ tin cậy — {_backbone_pretty(selected_backbone)}{ece_txt}",
            fontsize=13,
            fontweight="bold",
            pad=14,
            color="#0F172A",
        )
        ax.set_xlabel("Độ tin cậy dự đoán trung bình (%)", fontsize=11, fontweight="bold")
        ax.set_ylabel("Tỷ lệ nhận diện đúng thực tế (%)", fontsize=11, fontweight="bold")
        ax.set_xlim(0.0, 104.0)
        ax.set_ylim(0.0, 106.0)
        _style_ax(ax, "both")
        ax.legend(loc="lower right", frameon=True, facecolor="white", edgecolor="#CBD5E1", fontsize=9.5)
        plt.tight_layout()
        p6 = charts_dir / "06_do_tin_cay_hieu_chuan.png"
        fig.savefig(p6, dpi=300, bbox_inches="tight", facecolor="white")
        plt.close(fig)
        saved.append(p6)

    # 7. Lighting Breakdown
    if lighting_stats:
        label_map = {
            "dark (<70)": "Ánh sáng yếu (<70)",
            "normal (70-170)": "Ánh sáng tiêu chuẩn (70–170)",
            "bright (>170)": "Ánh sáng mạnh (>170)",
        }
        l_keys = list(lighting_stats.keys())
        l_names = [label_map.get(k, k) for k in l_keys]
        l_accs = [float(lighting_stats[k]["accuracy"]) * 100.0 for k in l_keys]
        l_cnts = [int(lighting_stats[k]["count"]) for k in l_keys]

        fig, ax = plt.subplots(figsize=(9.8, 5.8))
        bars = ax.bar(l_names, l_accs, width=0.52, color=["#334155", "#2563EB", "#F59E0B"][: len(l_names)], edgecolor="white")
        ax.axhline(90.0, color="#16A34A", linestyle="--", linewidth=1.3, label="Mốc ổn định 90%")
        for bar, acc_v, cnt_v in zip(bars, l_accs, l_cnts):
            ax.text(
                bar.get_x() + bar.get_width() / 2.0,
                acc_v + 1.4,
                f"{acc_v:.1f}%\n(n={cnt_v})",
                ha="center",
                va="bottom",
                fontsize=10,
                fontweight="bold",
                color="#0F172A",
            )
        ax.set_ylim(0.0, 110.0)
        ax.set_ylabel("Độ chính xác (%)", fontsize=11, fontweight="bold")
        ax.set_title(
            f"Độ ổn định nhận diện theo điều kiện ánh sáng ({stage_label})",
            fontsize=13,
            fontweight="bold",
            pad=14,
            color="#0F172A",
        )
        _style_ax(ax, "y")
        ax.legend(loc="lower right", frameon=True, facecolor="white", edgecolor="#CBD5E1", fontsize=9.5)
        plt.tight_layout()
        p7 = charts_dir / "07_do_chinh_xac_anh_sang.png"
        fig.savefig(p7, dpi=300, bbox_inches="tight", facecolor="white")
        plt.close(fig)
        saved.append(p7)

    # 8. Per-word Distribution (adapts cleanly for 45 words OR 210+ words)
    if per_word_rows:
        word_rows = [r for r in per_word_rows if str(r.get("word")) != "none" and int(r.get("support", 0)) > 0]
        if word_rows:
            if len(word_rows) <= 55:
                ordered = sorted(word_rows, key=lambda r: float(r["accuracy"]))
                w_labels = [str(r["word"]) for r in ordered]
                w_accs = [float(r["accuracy"]) * 100.0 for r in ordered]
                w_colors = [
                    "#16A34A" if a >= 95.0 else ("#2563EB" if a >= target_acc * 100.0 else ("#F59E0B" if a >= 85.0 else "#DC2626"))
                    for a in w_accs
                ]
                fig_h = max(7.0, len(w_labels) * 0.28 + 2.0)
                fig, ax = plt.subplots(figsize=(11.5, fig_h))
                ax.barh(w_labels, w_accs, color=w_colors, height=0.72)
                ax.axvline(target_acc * 100.0, color="#1E3A8A", linestyle="--", linewidth=1.3, label=f"Ngưỡng bật từ ({target_acc:.0%})")
                ax.axvline(95.0, color="#16A34A", linestyle=":", linewidth=1.3, label="Mốc xuất sắc (95%)")
                for idx_w, acc_v in enumerate(w_accs):
                    ax.text(min(101.2, acc_v + 0.8), idx_w, f"{acc_v:.1f}%", va="center", fontsize=8.2, color="#0F172A")
                ax.set_xlim(0.0, 108.0)
                ax.set_xlabel("Độ chính xác từng từ (%)", fontsize=11, fontweight="bold")
                ax.set_title(
                    f"Độ chính xác chi tiết {len(w_labels)} từ ký hiệu Miền Nam ({_backbone_pretty(selected_backbone)})",
                    fontsize=13,
                    fontweight="bold",
                    pad=14,
                    color="#0F172A",
                )
                _style_ax(ax, "x")
                ax.legend(loc="lower right", frameon=True, facecolor="white", edgecolor="#CBD5E1", fontsize=9.5)
            else:
                # 200+ words: Clean 2-panel summary (Accuracy Tier Distribution + Bottom 25 words to monitor)
                acc_vals = [float(r["accuracy"]) * 100.0 for r in word_rows]
                tier_names = ["Xuất sắc\n(≥ 95%)", "Đạt chuẩn\n(90% – 95%)", "Khá\n(85% – 90%)", "Cần cải thiện\n(< 85%)"]
                tier_counts = [
                    sum(1 for a in acc_vals if a >= 95.0),
                    sum(1 for a in acc_vals if 90.0 <= a < 95.0),
                    sum(1 for a in acc_vals if 85.0 <= a < 90.0),
                    sum(1 for a in acc_vals if a < 85.0),
                ]
                tier_colors = ["#16A34A", "#2563EB", "#F59E0B", "#DC2626"]
                bottom25 = sorted(word_rows, key=lambda r: float(r["accuracy"]))[:25]

                fig, (ax_l, ax_r) = plt.subplots(1, 2, figsize=(15.5, 7.6), gridspec_kw={"width_ratios": [1.0, 1.35]})
                bars = ax_l.bar(tier_names, tier_counts, color=tier_colors, width=0.58, edgecolor="white")
                for bar, cnt_v in zip(bars, tier_counts):
                    pct = cnt_v / max(len(word_rows), 1) * 100.0
                    ax_l.text(
                        bar.get_x() + bar.get_width() / 2.0,
                        cnt_v + max(1.0, max(tier_counts) * 0.02),
                        f"{cnt_v} từ\n({pct:.1f}%)",
                        ha="center",
                        va="bottom",
                        fontsize=9.5,
                        fontweight="bold",
                    )
                ax_l.set_ylim(0, max(tier_counts) * 1.22 + 2)
                ax_l.set_ylabel("Số lượng từ", fontsize=11, fontweight="bold")
                ax_l.set_title(f"Phân tầng chất lượng {len(word_rows)} từ ký hiệu", fontsize=12, fontweight="bold")
                _style_ax(ax_l, "y")

                b_labels = [str(r["word"]) for r in bottom25]
                b_accs = [float(r["accuracy"]) * 100.0 for r in bottom25]
                b_cols = ["#16A34A" if a >= 95.0 else ("#2563EB" if a >= target_acc * 100.0 else ("#F59E0B" if a >= 85.0 else "#DC2626")) for a in b_accs]
                ax_r.barh(b_labels, b_accs, color=b_cols, height=0.72)
                ax_r.axvline(target_acc * 100.0, color="#1E3A8A", linestyle="--", linewidth=1.2, label=f"Ngưỡng bật ({target_acc:.0%})")
                for idx_b, acc_v in enumerate(b_accs):
                    ax_r.text(min(101.2, acc_v + 0.8), idx_b, f"{acc_v:.1f}%", va="center", fontsize=8.3)
                ax_r.set_xlim(0.0, 109.0)
                ax_r.set_xlabel("Độ chính xác (%)", fontsize=10.5, fontweight="bold")
                ax_r.set_title("25 từ có độ chính xác thấp nhất (ưu tiên theo dõi)", fontsize=12, fontweight="bold")
                _style_ax(ax_r, "x")
                ax_r.legend(loc="lower right", frameon=True, facecolor="white", edgecolor="#CBD5E1", fontsize=9)
                fig.suptitle(
                    f"Phân tích độ chính xác từng từ — {_backbone_pretty(selected_backbone)} ({stage_label})",
                    fontsize=13.5,
                    fontweight="bold",
                    y=1.01,
                    color="#0F172A",
                )

            plt.tight_layout()
            p8 = charts_dir / "08_phan_bo_tung_tu.png"
            fig.savefig(p8, dpi=300, bbox_inches="tight", facecolor="white")
            plt.close(fig)
            saved.append(p8)

    return saved


def _stratified_holdout(
    y: np.ndarray,
    indices: np.ndarray,
    val_ratio: float,
    rng: np.random.Generator,
) -> Tuple[np.ndarray, np.ndarray]:
    """Deterministically split sample indices per class into train and val."""
    tr_list: List[int] = []
    va_list: List[int] = []
    for cls_val in sorted(set(int(y[i]) for i in indices)):
        cls_indices = indices[y[indices] == cls_val].copy()
        rng.shuffle(cls_indices)
        n = len(cls_indices)
        if n <= 1:
            tr_list.extend(int(i) for i in cls_indices)
            continue
        n_val = max(1, min(n - 1, int(round(n * val_ratio))))
        va_list.extend(int(i) for i in cls_indices[:n_val])
        tr_list.extend(int(i) for i in cls_indices[n_val:])
    return np.array(tr_list, dtype=np.int64), np.array(va_list, dtype=np.int64)


def prepare_dataset_splits_and_active_classes(
    signers: np.ndarray,
    y: np.ndarray,
    active_idx: List[int],
    splits_cfg: Dict[str, Any],
    seed: int,
    split_hints: np.ndarray | None = None,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, List[int], Dict[str, Any]]:
    """Build leakage-safe train/val/test splits for raw signers, vsl-v2 manifests, or merged sets."""
    hints = np.asarray(split_hints, dtype=str) if split_hints is not None else np.full(len(y), "", dtype=str)
    if len(hints) != len(y):
        raise ValueError(f"split_hints length ({len(hints)}) != labels length ({len(y)})")

    vsl2_tr_mask = hints == "vsl2_train"
    vsl2_te_mask = hints == "vsl2_test"
    raw_mask = ~(vsl2_tr_mask | vsl2_te_mask)
    has_vsl2 = bool(np.any(vsl2_tr_mask) or np.any(vsl2_te_mask))

    train_ratio = float(splits_cfg["trainRatio"])
    val_ratio = float(splits_cfg["valRatio"])
    test_ratio = float(splits_cfg["testRatio"])

    if not has_vsl2:
        tr_idx, va_idx, te_idx = signer_independent_split(
            signers,
            y,
            train_ratio=train_ratio,
            val_ratio=val_ratio,
            test_ratio=test_ratio,
            seed=seed,
        )
        trained_active_idx = [idx for idx in active_idx if int(np.sum(y[tr_idx] == idx)) > 0]
        if len(trained_active_idx) < 2:
            raise ValueError(f"Need at least 2 trained classes, got {len(trained_active_idx)}")
        unique_signers = len(set(signers.tolist()))
        return (
            tr_idx,
            va_idx,
            te_idx,
            trained_active_idx,
            {
                "splitMode": "signer_independent_split",
                "groupKFoldEligible": unique_signers >= 3,
                "groupKFoldReason": "" if unique_signers >= 3 else "Can >= 3 nguoi ky doc lap.",
                "rawClipsInTrainOnly": 0,
            },
        )

    rng = np.random.default_rng(seed)
    tr_parts: List[np.ndarray] = []
    va_parts: List[np.ndarray] = []
    te_parts: List[np.ndarray] = []

    vsl2_tr_indices = np.flatnonzero(vsl2_tr_mask)
    vsl2_te_indices = np.flatnonzero(vsl2_te_mask)
    if len(vsl2_te_indices) > 0:
        te_parts.append(vsl2_te_indices)
        if len(vsl2_tr_indices) > 0:
            v_tr, v_va = _stratified_holdout(y, vsl2_tr_indices, val_ratio=0.18, rng=rng)
            tr_parts.append(v_tr)
            va_parts.append(v_va)
    elif len(vsl2_tr_indices) > 0:
        v_rem, v_te = _stratified_holdout(y, vsl2_tr_indices, val_ratio=0.15, rng=rng)
        v_tr, v_va = _stratified_holdout(y, v_rem, val_ratio=0.18, rng=rng)
        tr_parts.append(v_tr)
        va_parts.append(v_va)
        te_parts.append(v_te)

    raw_indices = np.flatnonzero(raw_mask)
    raw_train_only = 0
    if len(raw_indices) > 0:
        raw_signers = signers[raw_indices]
        raw_y = y[raw_indices]
        if len(set(raw_signers.tolist())) >= 3:
            r_tr, r_va, r_te = signer_independent_split(
                raw_signers,
                raw_y,
                train_ratio=train_ratio,
                val_ratio=val_ratio,
                test_ratio=test_ratio,
                seed=seed,
            )
            tr_parts.append(raw_indices[r_tr])
            va_parts.append(raw_indices[r_va])
            te_parts.append(raw_indices[r_te])
        else:
            # Giu nguoi quay le (<3 nguoi) trong Train de tranh ro ri cung nguoi sang Val/Test.
            tr_parts.append(raw_indices)
            raw_train_only = int(len(raw_indices))

    tr_idx = np.concatenate(tr_parts) if tr_parts else np.array([], dtype=np.int64)
    va_idx = np.concatenate(va_parts) if va_parts else np.array([], dtype=np.int64)
    te_idx = np.concatenate(te_parts) if te_parts else np.array([], dtype=np.int64)
    if len(tr_idx) == 0 or len(va_idx) == 0 or len(te_idx) == 0:
        raise ValueError(f"Empty split generated: train={len(tr_idx)}, val={len(va_idx)}, test={len(te_idx)}")

    trained_active_idx = [idx for idx in active_idx if int(np.sum(y[tr_idx] == idx)) > 0]
    if len(trained_active_idx) < 2:
        raise ValueError(f"Need at least 2 trained classes, got {len(trained_active_idx)}")

    return (
        tr_idx,
        va_idx,
        te_idx,
        trained_active_idx,
        {
            "splitMode": "vsl2_manifest_merged_raw" if len(raw_indices) > 0 else "vsl2_manifest",
            "groupKFoldEligible": False,
            "groupKFoldReason": "vsl-v2 khong co signer_id that trong train.json/test.json (bo GroupKFold gia).",
            "rawClipsInTrainOnly": raw_train_only,
        },
    )


def _expand_train_with_augment(
    X_train_base: np.ndarray,
    y_train_base: np.ndarray,
    augment_factor: int,
    seed: int,
) -> tuple[np.ndarray, np.ndarray]:
    """Pre-allocate a single contiguous array so 450-word augmentation never doubles peak RAM."""
    rng = np.random.default_rng(seed)
    n_base = int(len(X_train_base))
    k_aug = max(0, int(augment_factor))
    if k_aug == 0 or n_base == 0:
        return np.asarray(X_train_base, dtype=np.float32).copy(), np.asarray(y_train_base, dtype=np.int64).copy()

    out_X = np.empty((n_base * (1 + k_aug), *X_train_base.shape[1:]), dtype=np.float32)
    out_y = np.empty((n_base * (1 + k_aug),), dtype=np.int64)
    out_X[:n_base] = X_train_base
    out_y[:n_base] = y_train_base
    offset = n_base
    for _ in range(k_aug):
        for i in range(n_base):
            out_X[offset + i] = augment_sequence_262(X_train_base[i], rng, allow_mirror=True)
        out_y[offset : offset + n_base] = y_train_base
        offset += n_base
    return out_X, out_y


def _compute_balanced_class_weights(
    y_train: np.ndarray,
    num_classes: int,
    active_idx: Sequence[int],
    none_idx: int = 0,
    none_weight: float = 1.55,
) -> Dict[int, float]:
    """Balance rare signs against median sign count so large `none` pools never starve `none` weight."""
    counts = {idx: int(np.sum(y_train == idx)) for idx in active_idx}
    sign_counts = [c for idx, c in counts.items() if idx != none_idx and c > 0]
    ref_cnt = float(np.median(sign_counts)) if sign_counts else float(max(counts.values(), default=1))
    weights: Dict[int, float] = {}
    for idx in range(num_classes):
        if idx not in counts:
            weights[idx] = 0.0
            continue
        if idx == none_idx:
            weights[idx] = round(max(1.25, float(none_weight)), 4)
            continue
        raw = float(np.sqrt(ref_cnt / float(max(counts[idx], 1))))
        w = min(2.4, max(0.85, raw))
        weights[idx] = round(w, 4)
    return weights


def _apply_temporal_mixup(
    X_train: np.ndarray,
    y_train_oh: np.ndarray,
    sample_weight: np.ndarray,
    y_train_int: np.ndarray,
    none_idx: int,
    mixup_ratio: float,
    seed: int,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Append light temporal Mixup pairs across sign clips to boost generalization on 100+ classes."""
    if mixup_ratio <= 0.0:
        return X_train, y_train_oh, sample_weight
    sign_indices = np.flatnonzero(y_train_int != none_idx)
    if len(sign_indices) < 4:
        return X_train, y_train_oh, sample_weight

    n_mix = max(1, int(round(len(sign_indices) * float(mixup_ratio))))
    rng = np.random.default_rng(seed + 2026)
    idx_a = rng.choice(sign_indices, size=n_mix, replace=True)
    idx_b = rng.choice(sign_indices, size=n_mix, replace=True)
    lam = rng.beta(0.3, 0.3, size=(n_mix, 1)).astype(np.float32)
    lam = np.maximum(lam, 1.0 - lam)  # keep dominant sign >= 0.5 for crisp boundaries

    X_mix = (lam[:, :, None] * X_train[idx_a] + (1.0 - lam[:, :, None]) * X_train[idx_b]).astype(np.float32)
    # Preserve binary validity flags from the dominant clip
    X_mix[:, :, 258:262] = X_train[idx_a, :, 258:262]
    y_mix = (lam * y_train_oh[idx_a] + (1.0 - lam) * y_train_oh[idx_b]).astype(np.float32)
    w_mix = (lam[:, 0] * sample_weight[idx_a] + (1.0 - lam[:, 0]) * sample_weight[idx_b]).astype(np.float32)

    return (
        np.concatenate([X_train, X_mix], axis=0),
        np.concatenate([y_train_oh, y_mix], axis=0),
        np.concatenate([sample_weight, w_mix], axis=0),
    )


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
    cfg: Dict[str, Any],
    run_dir: Path,
    epochs: int,
    batch_size: int,
    seed: int,
    X_gold_src: np.ndarray | None = None,
    X_stress_test: np.ndarray | None = None,
    mixup_ratio: float = 0.0,
    verbose: int = 2,
) -> Dict[str, Any]:
    import tensorflow as tf
    from sklearn.metrics import confusion_matrix, f1_score

    for gpu in tf.config.list_physical_devices("GPU"):
        try:
            tf.config.experimental.set_memory_growth(gpu, True)
        except Exception:
            pass

    tf.keras.utils.set_random_seed(seed)
    t0 = time.perf_counter()

    none_idx = labels.index("none") if "none" in labels else 0
    tuning = cfg.get("trainingTuning", {}) if isinstance(cfg, dict) else {}
    none_weight = float(tuning.get("noneClassWeight", 1.55))
    class_weight = _compute_balanced_class_weights(
        y_train=y_train,
        num_classes=len(labels),
        active_idx=active_idx,
        none_idx=none_idx,
        none_weight=none_weight,
    )

    num_classes = len(labels)
    y_val_oh = tf.keras.utils.to_categorical(y_val, num_classes=num_classes).astype(np.float32)
    sample_weight = np.array([class_weight[int(yi)] for yi in y_train], dtype=np.float32)
    # Large datasets (>800 MB, e.g. 210–450 words): stream batches + on-the-fly batch Mixup (zero multi-GB X_fit copy!)
    use_streaming_seq = int(X_train.nbytes) > 800_000_000
    X_fit: np.ndarray | None = None
    y_fit_oh: np.ndarray | None = None
    w_fit: np.ndarray = sample_weight
    if not use_streaming_seq:
        y_train_oh = tf.keras.utils.to_categorical(y_train, num_classes=num_classes).astype(np.float32)
        X_fit, y_fit_oh, w_fit = _apply_temporal_mixup(
            X_train=X_train,
            y_train_oh=y_train_oh,
            sample_weight=sample_weight,
            y_train_int=y_train,
            none_idx=none_idx,
            mixup_ratio=mixup_ratio,
            seed=seed,
        )
        del y_train_oh

    model = build_vsl_temporal_model(
        num_classes=num_classes,
        steps=int(cfg["steps"]),
        features=int(cfg["features"]),
        backbone=backbone,
    )
    param_count = int(model.count_params())

    model.compile(
        optimizer=tf.keras.optimizers.AdamW(learning_rate=1.2e-3, weight_decay=2e-4),
        loss=tf.keras.losses.CategoricalCrossentropy(from_logits=True, label_smoothing=0.05),
        metrics=["accuracy"],
    )

    run_dir.mkdir(parents=True, exist_ok=True)
    best_keras = run_dir / "best_model.keras"

    def _cosine_lr(epoch: int) -> float:
        base_lr = 1.2e-3
        min_lr = 1e-5
        warmup_epochs = min(5, max(1, epochs // 12))
        if epoch < warmup_epochs:
            return base_lr * float(epoch + 1) / float(warmup_epochs)
        progress = float(epoch - warmup_epochs) / float(max(1, epochs - warmup_epochs))
        cosine = 0.5 * (1.0 + float(np.cos(np.pi * min(1.0, max(0.0, progress)))))
        return min_lr + (base_lr - min_lr) * cosine

    class _AlwaysRestoreBestWeights(tf.keras.callbacks.Callback):
        """Track both raw best checkpoint and EMA weights, restoring whichever lowers validation loss."""

        def __init__(self, ema_decay: float = 0.99, warmup_epochs: int = 8) -> None:
            super().__init__()
            self.ema_decay = float(ema_decay)
            self.warmup_epochs = int(warmup_epochs)
            self.best_loss = float("inf")
            self.best_weights: list[np.ndarray] | None = None
            self.ema_weights: list[np.ndarray] | None = None

        def on_epoch_end(self, epoch: int, logs: Dict[str, Any] | None = None) -> None:
            cur_weights = [w.copy() for w in self.model.get_weights()]
            if epoch >= self.warmup_epochs:
                if self.ema_weights is None:
                    self.ema_weights = [w.copy() for w in cur_weights]
                else:
                    d = self.ema_decay
                    self.ema_weights = [
                        (d * ew + (1.0 - d) * cw).astype(cw.dtype) if np.issubdtype(cw.dtype, np.floating) else cw
                        for ew, cw in zip(self.ema_weights, cur_weights)
                    ]
            val_loss = float((logs or {}).get("val_loss", float("inf")))
            if np.isfinite(val_loss) and val_loss < self.best_loss:
                self.best_loss = val_loss
                self.best_weights = cur_weights

        def on_train_end(self, logs: Dict[str, Any] | None = None) -> None:
            if self.best_weights is not None:
                self.model.set_weights(self.best_weights)

    best_cb = _AlwaysRestoreBestWeights(ema_decay=0.985, warmup_epochs=min(8, max(2, epochs // 8)))
    callbacks = [
        tf.keras.callbacks.ModelCheckpoint(
            filepath=str(best_keras), monitor="val_loss", mode="min", save_best_only=True
        ),
        tf.keras.callbacks.LearningRateScheduler(_cosine_lr, verbose=0),
        best_cb,
        tf.keras.callbacks.EarlyStopping(
            monitor="val_loss", mode="min", patience=18, restore_best_weights=True
        ),
    ]

    # Zero-copy streaming Sequence with fresh per-batch one-hot & on-the-fly temporal Mixup
    # Prevents multi-GB RAM spikes & TensorFlow's 2 GiB protobuf limit on 210–450 word vocabularies.
    class _WeightedBatchSequence(tf.keras.utils.Sequence):
        def __init__(
            self,
            x_arr: np.ndarray,
            y_int_arr: np.ndarray,
            w_arr: np.ndarray,
            n_classes: int,
            bs: int,
            rng_seed: int,
            mixup_prob: float = 0.0,
            none_class_idx: int = 0,
        ) -> None:
            super().__init__()
            self.x = x_arr
            self.y_int = y_int_arr
            self.w = w_arr
            self.n_classes = int(n_classes)
            self.bs = int(bs)
            self.mixup_prob = float(max(0.0, min(0.5, mixup_prob)))
            self.none_class_idx = int(none_class_idx)
            self.rng = np.random.default_rng(rng_seed)
            self.indices = np.arange(len(x_arr), dtype=np.int64)
            self.rng.shuffle(self.indices)

        def __len__(self) -> int:
            return int(np.ceil(len(self.x) / float(self.bs)))

        def __getitem__(self, idx: int) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
            batch_idx = self.indices[idx * self.bs : (idx + 1) * self.bs]
            xb = np.array(self.x[batch_idx], dtype=np.float32, copy=True)
            yi = self.y_int[batch_idx]
            wb = np.array(self.w[batch_idx], dtype=np.float32, copy=True)
            yb = np.zeros((len(batch_idx), self.n_classes), dtype=np.float32)
            yb[np.arange(len(batch_idx)), yi] = 1.0

            if self.mixup_prob > 0.0:
                sign_pos = np.flatnonzero(yi != self.none_class_idx)
                n_mix = int(round(len(sign_pos) * self.mixup_prob))
                if len(sign_pos) >= 2 and n_mix >= 1:
                    pick_a = self.rng.choice(sign_pos, size=n_mix, replace=False)
                    pick_b = self.rng.choice(sign_pos, size=n_mix, replace=True)
                    lam = self.rng.beta(0.3, 0.3, size=(n_mix, 1)).astype(np.float32)
                    lam = np.maximum(lam, 1.0 - lam)
                    flags_a = xb[pick_a, :, 258:262].copy()
                    xb[pick_a] = lam[:, :, None] * xb[pick_a] + (1.0 - lam[:, :, None]) * xb[pick_b]
                    xb[pick_a, :, 258:262] = flags_a
                    yb[pick_a] = lam * yb[pick_a] + (1.0 - lam) * yb[pick_b]
                    wb[pick_a] = lam[:, 0] * wb[pick_a] + (1.0 - lam[:, 0]) * wb[pick_b]
            return xb, yb, wb

        def on_epoch_end(self) -> None:
            self.rng.shuffle(self.indices)

    if use_streaming_seq:
        train_seq = _WeightedBatchSequence(
            X_train,
            y_train,
            sample_weight,
            n_classes=num_classes,
            bs=batch_size,
            rng_seed=seed,
            mixup_prob=mixup_ratio,
            none_class_idx=none_idx,
        )
        hist = model.fit(
            train_seq,
            validation_data=(X_val, y_val_oh),
            epochs=epochs,
            callbacks=callbacks,
            verbose=verbose,
        )
    else:
        hist = model.fit(
            X_fit,
            y_fit_oh,
            sample_weight=w_fit,
            validation_data=(X_val, y_val_oh),
            epochs=epochs,
            batch_size=batch_size,
            callbacks=callbacks,
            verbose=verbose,
        )

    # Compare best raw checkpoint vs EMA weights on Validation NLL and keep strictly better weights
    if best_cb.ema_weights is not None and best_cb.best_weights is not None:
        raw_eval = model.evaluate(X_val, y_val_oh, batch_size=128, verbose=0)
        raw_val_loss = float(raw_eval[0]) if isinstance(raw_eval, (list, tuple)) else float(raw_eval)
        model.set_weights(best_cb.ema_weights)
        ema_eval = model.evaluate(X_val, y_val_oh, batch_size=128, verbose=0)
        ema_val_loss = float(ema_eval[0]) if isinstance(ema_eval, (list, tuple)) else float(ema_eval)
        if not (np.isfinite(ema_val_loss) and ema_val_loss < raw_val_loss):
            model.set_weights(best_cb.best_weights)
        else:
            model.save(str(best_keras))

    val_raw_logits = compute_masked_active_logits(model.predict(X_val, batch_size=128, verbose=0), active_idx)
    active_mask = np.isin(np.arange(len(labels)), active_idx)
    temperature = fit_temperature_scaling(val_raw_logits, y_val, active_mask=active_mask)

    tflite_path = export_model_to_tflite(
        model=model,
        out_tflite_path=run_dir / "model.tflite",
        temperature=temperature,
        active_class_indices=active_idx,
        steps=int(cfg["steps"]),
        features=int(cfg["features"]),
        backbone=backbone,
    )
    latency = _measure_tflite_latency(tflite_path, X_test[0])

    test_raw_logits = compute_masked_active_logits(model.predict(X_test, batch_size=128, verbose=0), active_idx)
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

    # Per-word balance (worst-word accuracy & enabled count >= target)
    target_acc = float(cfg["enabledCriteria"]["targetEnabledValAcc"])
    word_recalls: List[float] = []
    enabled_cnt = 0
    trained_words_cnt = 0
    for idx in active_idx:
        if idx == none_idx:
            continue
        mask = y_test == idx
        if not np.any(mask):
            continue
        trained_words_cnt += 1
        rec = float(np.mean(test_pred[mask] == idx))
        word_recalls.append(rec)
        if rec >= target_acc:
            enabled_cnt += 1
    worst_word_acc = float(min(word_recalls)) if word_recalls else test_acc

    # Real-world stress test (tilt, low FPS, jitter, 1-hand resting-hand dropout)
    if X_stress_test is not None and len(X_stress_test) == len(y_test):
        stress_raw = compute_masked_active_logits(model.predict(X_stress_test, batch_size=128, verbose=0), active_idx)
        stress_probs = softmax_logits(stress_raw, temperature=temperature)
        stress_pred = np.argmax(stress_probs, axis=-1)
        stress_acc = float(np.mean(stress_pred == y_test))
    else:
        stress_acc = test_acc

    tflite_kb = round(tflite_path.stat().st_size / 1024.0, 1)
    gates_cfg = cfg.get("deploymentGates", DEFAULT_DEPLOYMENT_GATES)
    eval_bundle = {
        "testAcc": round(test_acc, 4),
        "testMacroF1": round(test_macro_f1, 4),
        "worstWordAcc": round(worst_word_acc, 4),
        "stressTestAcc": round(stress_acc, 4),
        "tfliteKB": tflite_kb,
        "latencyMs": latency,
        "operatingPoint": op_metrics,
    }
    constraints = evaluate_model_constraints(eval_bundle, gates=gates_cfg)
    score_breakdown = compute_multifactor_score(eval_bundle, gates=gates_cfg)
    composite = score_breakdown["totalScore"]

    gold_logits: np.ndarray | None = None
    if X_gold_src is not None and len(X_gold_src) > 0:
        # Run stateless calibrated inference on CPU batch_size=1 to match Android/TFLite numerics.
        with tf.device("/CPU:0"):
            inf_cpu = build_stateless_calibrated_inference_model(
                model=model,
                temperature=temperature,
                active_class_indices=active_idx,
                steps=int(cfg["steps"]),
                features=int(cfg["features"]),
                backbone=backbone,
                batch_size=1,
            )
            gold_logits = np.asarray(inf_cpu.predict(X_gold_src, batch_size=1, verbose=0), dtype=np.float32)

    result = {
        "backbone": backbone,
        "params": param_count,
        "epochsTrained": len(hist.history.get("loss", [])),
        "bestValAcc": round(float(max(hist.history.get("val_accuracy", [0.0]))), 4),
        "testAcc": round(test_acc, 4),
        "testMacroF1": round(test_macro_f1, 4),
        "worstWordAcc": round(worst_word_acc, 4),
        "enabledWordsCount": enabled_cnt,
        "trainedWordsCount": trained_words_cnt,
        "stressTestAcc": round(stress_acc, 4),
        "temperature": temperature,
        "tfliteKB": tflite_kb,
        "latencyMs": latency,
        "trainSeconds": elapsed_s,
        "constraints": constraints,
        "scoreBreakdown": score_breakdown,
        "compositeScore": composite,
        "operatingPoint": op_metrics,
        "history": {k: [float(v) for v in vals] for k, vals in hist.history.items()},
        "testProbs": test_probs,
        "testPred": test_pred,
        "confusionMatrix": cm,
        "goldLogits": gold_logits,
        "tflitePath": tflite_path,
        "kerasPath": best_keras,
    }
    del X_fit, y_fit_oh, y_val_oh, sample_weight, model
    tf.keras.backend.clear_session()
    gc.collect()
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description="Train, K-Fold CV & benchmark VSL-HCM models.")
    parser.add_argument("--config", default=str(REPO_ROOT / "ml/config/vsl_hcm_v1.json"))
    parser.add_argument("--dataset", required=True, help="Path to extracted .npz file")
    parser.add_argument("--stage", default="stage2", help="Stage key inside config['stages'] (e.g. stage1, stage2, stage3_55)")
    parser.add_argument("--out-dir", default=str(REPO_ROOT / "ml/artifacts/hcm_v1"))
    parser.add_argument("--backbone", choices=list(ALL_BACKBONES), default="conformer")
    parser.add_argument("--backbones", default="", help="Optional comma-separated subset of backbones to compare (e.g. squeezeformer,conformer,mstcn_transformer,part_fusion_net,tcn_bigru,tcn_only)")
    parser.add_argument("--compare-backbones", action="store_true")
    parser.add_argument("--k-folds", type=int, default=0, help="If >=3, run signer GroupKFold CV for Mean+/-Std.")
    parser.add_argument("--epochs", type=int, default=80)
    parser.add_argument("--batch-size", type=int, default=32)
    parser.add_argument("--augment-factor", type=int, default=4)
    parser.add_argument("--mixup-ratio", type=float, default=0.0, help="Optional temporal Mixup ratio (e.g. 0.25 for 100+ words)")
    parser.add_argument("--hard-none-count", type=int, default=160, help="Synthesized idle/transition `none` clips added to Train only.")
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    cfg = json.loads(Path(args.config).read_text(encoding="utf-8"))
    labels: List[str] = list(cfg["labels"])
    stage_words: List[str] = list(cfg["stages"][args.stage])
    active_idx = [labels.index(w) for w in stage_words]

    data = np.load(args.dataset, allow_pickle=False)
    X_all = np.asarray(data["X"], dtype=np.float32)
    cfg["features"] = int(X_all.shape[2])
    cfg["steps"] = int(X_all.shape[1])
    y_all = np.asarray(data["y"], dtype=np.int64)
    signers_all = np.asarray(data["signer_ids"], dtype=str)
    clip_ids_all = np.asarray(data["clip_ids"], dtype=str) if "clip_ids" in data else None
    split_hints_all = np.asarray(data["split_hints"], dtype=str) if "split_hints" in data else None
    brightness_all = np.asarray(data["brightness"], dtype=np.float32) if "brightness" in data else None
    hand_rates_all = np.asarray(data["hand_rates"], dtype=np.float32) if "hand_rates" in data else None
    durations_all = np.asarray(data["durations_sec"], dtype=np.float32) if "durations_sec" in data else None

    keep = np.isin(y_all, active_idx)
    X, y, signers = X_all[keep], y_all[keep], signers_all[keep]
    clip_ids_keep = clip_ids_all[keep] if clip_ids_all is not None else None
    split_hints_keep = split_hints_all[keep] if split_hints_all is not None else None
    brightness_keep = brightness_all[keep] if brightness_all is not None else None
    hand_rates_keep = hand_rates_all[keep] if hand_rates_all is not None else None
    durations_keep = durations_all[keep] if durations_all is not None else None

    splits_cfg = cfg.get("collectionPlan", {}).get(
        "splits", {"trainRatio": 0.7, "valRatio": 0.15, "testRatio": 0.15}
    )
    tr_idx, va_idx, te_idx, trained_active_idx, split_meta = prepare_dataset_splits_and_active_classes(
        signers=signers,
        y=y,
        active_idx=active_idx,
        splits_cfg=splits_cfg,
        seed=args.seed,
        split_hints=split_hints_keep,
    )
    trained_labels = [labels[i] for i in trained_active_idx]
    trained_set = set(trained_active_idx)
    untrained_words = [labels[i] for i in active_idx if i not in trained_set]

    X_train_base, y_train_base = X[tr_idx], y[tr_idx]
    X_val, y_val = X[va_idx], y[va_idx]
    X_test, y_test = X[te_idx], y[te_idx]
    test_signers = signers[te_idx]
    total_kept_n = int(len(X))
    train_signer_cnt = len(set(signers[tr_idx].tolist()))
    val_signer_cnt = len(set(signers[va_idx].tolist()))

    # Release full-dataset raw buffers early when GroupKFold CV is disabled (saves 2-3 GB RAM on 450 words)
    data.close()
    del data, X_all, y_all, signers_all, clip_ids_all, split_hints_all, brightness_all, hand_rates_all, durations_all
    if args.k_folds < 3 or not split_meta["groupKFoldEligible"]:
        del X, y
    gc.collect()

    print("==================== 1. BANG KIEM TRA DU LIEU ====================")
    print(f"Che do chia tap: {split_meta['splitMode']} | Tu da train: {len(trained_active_idx)}/{len(active_idx)}")
    if untrained_words:
        print(f"Cac tu chua co du lieu (tam khoa masked): {untrained_words}")
    if split_meta["rawClipsInTrainOnly"] > 0:
        print(
            f"Luu y: {split_meta['rawClipsInTrainOnly']} clip tu quay (<3 nguoi) chi dua vao Train de tranh ro ri Val/Test."
        )
    _print_table(
        ["Tap du lieu", "So mau goc", "So nhom/nguoi ky", "Ty le mau"],
        [
            ["Train (goc)", str(len(X_train_base)), str(train_signer_cnt), f"{len(X_train_base)/total_kept_n:.1%}"],
            ["Validation", str(len(X_val)), str(val_signer_cnt), f"{len(X_val)/total_kept_n:.1%}"],
            ["Test (co dinh)", str(len(X_test)), str(len(set(test_signers.tolist()))), f"{len(X_test)/total_kept_n:.1%}"],
        ],
    )

    X_train, y_train = _expand_train_with_augment(X_train_base, y_train_base, args.augment_factor, args.seed)
    none_idx = labels.index("none")
    test_clip_ids = clip_ids_keep[te_idx] if clip_ids_keep is not None else None
    test_brightness = brightness_keep[te_idx] if brightness_keep is not None else None
    test_hand_rates = hand_rates_keep[te_idx] if hand_rates_keep is not None else None
    test_durations = durations_keep[te_idx] if durations_keep is not None else None

    if args.hard_none_count > 0:
        X_hard_none, y_hard_none = synthesize_hard_none_samples(
            X_train_base,
            y_train_base,
            none_index=none_idx,
            target_count=args.hard_none_count,
            seed=args.seed + 99,
        )
        del X_train_base, y_train_base
        gc.collect()
        if len(X_hard_none) > 0:
            X_train = np.concatenate([X_train, X_hard_none], axis=0)
            y_train = np.concatenate([y_train, y_hard_none], axis=0)
            del X_hard_none, y_hard_none
            gc.collect()
            if none_idx not in trained_set:
                trained_active_idx = sorted([none_idx, *trained_active_idx])
                trained_set = set(trained_active_idx)
                trained_labels = [labels[i] for i in trained_active_idx]
                untrained_words = [labels[i] for i in active_idx if i not in trained_set]
    else:
        del X_train_base, y_train_base
        gc.collect()

    if args.hard_none_count > 0:

        # When training 100% of VSL400 (all ~399 Southern glosses -> 0 OOV glosses left),
        # synthesize split-isolated Val/Test `none` samples strictly from Val/Test poses (zero leakage).
        if int(np.sum(y_val == none_idx)) < 20 and len(X_val) > 0:
            val_none_n = max(120, min(400, args.hard_none_count // 8))
            Xv_none, yv_none = synthesize_hard_none_samples(
                X_val, y_val, none_index=none_idx, target_count=val_none_n, seed=args.seed + 199
            )
            if len(Xv_none) > 0:
                X_val = np.concatenate([X_val, Xv_none], axis=0)
                y_val = np.concatenate([y_val, yv_none], axis=0)

        if int(np.sum(y_test == none_idx)) < 20 and len(X_test) > 0:
            test_none_n = max(160, min(500, args.hard_none_count // 6))
            Xt_none, yt_none = synthesize_hard_none_samples(
                X_test, y_test, none_index=none_idx, target_count=test_none_n, seed=args.seed + 299
            )
            if len(Xt_none) > 0:
                n_add = len(Xt_none)
                X_test = np.concatenate([X_test, Xt_none], axis=0)
                y_test = np.concatenate([y_test, yt_none], axis=0)
                test_signers = np.concatenate([test_signers, np.full(n_add, "synth_none_test", dtype=str)])
                if test_clip_ids is not None:
                    test_clip_ids = np.concatenate(
                        [test_clip_ids, np.array([f"synth_none_test/{i:04d}" for i in range(n_add)], dtype=str)]
                    )
                if test_brightness is not None:
                    med_luma = float(np.median(test_brightness)) if len(test_brightness) else 120.0
                    test_brightness = np.concatenate([test_brightness, np.full(n_add, med_luma, dtype=np.float32)])
                if test_hand_rates is not None:
                    test_hand_rates = np.concatenate([test_hand_rates, np.zeros(n_add, dtype=np.float32)])
                if test_durations is not None:
                    test_durations = np.concatenate([test_durations, np.ones(n_add, dtype=np.float32)])
    print(
        f"Sau augment x{args.augment_factor} + hard-none ({args.hard_none_count}): Train={len(X_train)} mau | "
        f"Val={len(X_val)} (none={int(np.sum(y_val == none_idx))}) | Test={len(X_test)} (none={int(np.sum(y_test == none_idx))}) | "
        f"Trained={len(trained_active_idx)}/{len(active_idx)} ({args.stage})"
    )

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    if args.backbones.strip():
        backbones_to_run = [b.strip() for b in args.backbones.split(",") if b.strip()]
        for b in backbones_to_run:
            if b not in ALL_BACKBONES:
                raise SystemExit(f"Unsupported backbone in --backbones: '{b}', choose from {ALL_BACKBONES}")
    elif args.compare_backbones:
        backbones_to_run = list(SUPPORTED_BACKBONES)
    else:
        backbones_to_run = [args.backbone]

    gold_candidates = np.concatenate([X_test, X_val], axis=0)
    if len(gold_candidates) <= 64:
        X_gold_src = gold_candidates
    else:
        pick_g = np.linspace(0, len(gold_candidates) - 1, 64, dtype=int)
        X_gold_src = gold_candidates[pick_g]
    X_stress_test = _build_stress_test_set(X_test, seed=args.seed)

    results = []
    for b in backbones_to_run:
        print(f"\n>>> Training backbone: {b} <<<")
        results.append(
            _train_single_backbone(
                backbone=b,
                X_train=X_train,
                y_train=y_train,
                X_val=X_val,
                y_val=y_val,
                X_test=X_test,
                y_test=y_test,
                labels=labels,
                active_idx=trained_active_idx,
                cfg=cfg,
                run_dir=out_dir / "runs" / b,
                epochs=args.epochs,
                batch_size=args.batch_size,
                seed=args.seed,
                X_gold_src=X_gold_src,
                X_stress_test=X_stress_test,
                mixup_ratio=float(args.mixup_ratio),
            )
        )

    results = rank_model_candidates(results)
    best = results[0]

    print("\n==================== 2. SO SANH CAC MO HINH (RANG BUOC & DA YEU TO) ====================")
    _print_table(
        ["Backbone", "Gate", "Test Acc", "Macro-F1", "Stress", "Prec@0.8", "Bao gia", "P50/P95ms", "TFLite", "Diem/100"],
        [
            [
                r["backbone"] + (" *CHON*" if r["backbone"] == best["backbone"] else ""),
                "PASS" if r["constraints"]["allPassed"] else f"FAIL({len(r['constraints']['failedGates'])})",
                f"{r['testAcc']:.2%}",
                f"{r['testMacroF1']:.2%}",
                f"{r['stressTestAcc']:.2%}",
                f"{r['operatingPoint']['acceptedWordPrecision']:.2%}",
                f"{r['operatingPoint']['noneFalsePositiveRate']:.2%}",
                f"{r['latencyMs']['p50Ms']}/{r['latencyMs']['p95Ms']}",
                f"{r['tfliteKB']:.0f}KB",
                f"{r['compositeScore'] * 100:.2f}",
            ]
            for r in results
        ],
    )

    # Optional Signer-Independent GroupKFold CV on winning backbone
    kfold_summary: Dict[str, Any] = {}
    if args.k_folds >= 3 and not split_meta["groupKFoldEligible"]:
        print(f"\n>>> Bo qua GroupKFold CV: {split_meta['groupKFoldReason']} <<<")
        kfold_summary = {"skipped": True, "reason": split_meta["groupKFoldReason"]}
    elif args.k_folds >= 3:
        print(f"\n>>> Running {args.k_folds}-Fold Signer-Independent CV for {best['backbone']} <<<")
        folds = group_kfold_splits(signers, y, n_folds=args.k_folds, seed=args.seed)
        fold_rows = []
        for f_i, (ftr, fva, fte) in enumerate(folds, start=1):
            X_f_tr, y_f_tr = _expand_train_with_augment(X[ftr], y[ftr], args.augment_factor, args.seed + f_i)
            res_f = _train_single_backbone(
                backbone=best["backbone"],
                X_train=X_f_tr,
                y_train=y_f_tr,
                X_val=X[fva],
                y_val=y[fva],
                X_test=X[fte],
                y_test=y[fte],
                labels=labels,
                active_idx=trained_active_idx,
                cfg=cfg,
                run_dir=out_dir / "cv_folds" / f"fold_{f_i}",
                epochs=args.epochs,
                batch_size=args.batch_size,
                seed=args.seed + f_i,
                verbose=0,
            )
            fold_rows.append(
                {
                    "fold": f_i,
                    "testSigners": sorted(set(signers[fte].tolist())),
                    "testAcc": res_f["testAcc"],
                    "testMacroF1": res_f["testMacroF1"],
                    "noneFPR": res_f["operatingPoint"]["noneFalsePositiveRate"],
                }
            )
            print(
                f"  Fold {f_i}/{len(folds)} | Signers={fold_rows[-1]['testSigners']} | "
                f"Acc={res_f['testAcc']:.2%} | F1={res_f['testMacroF1']:.2%}"
            )
        accs = [r["testAcc"] for r in fold_rows]
        f1s = [r["testMacroF1"] for r in fold_rows]
        kfold_summary = {
            "kFolds": len(folds),
            "meanTestAcc": round(float(np.mean(accs)), 4),
            "stdTestAcc": round(float(np.std(accs)), 4),
            "meanMacroF1": round(float(np.mean(f1s)), 4),
            "stdMacroF1": round(float(np.std(f1s)), 4),
            "folds": fold_rows,
        }
        print(
            f"=== GroupKFold ({len(folds)} folds): Test Acc = {kfold_summary['meanTestAcc']:.2%} +/- {kfold_summary['stdTestAcc']:.2%} | "
            f"Macro-F1 = {kfold_summary['meanMacroF1']:.2%} +/- {kfold_summary['stdMacroF1']:.2%} ==="
        )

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
        trained_idx=trained_active_idx,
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

    confusions = _top_confusions(best["confusionMatrix"], trained_labels)
    if confusions:
        print("\n==================== 6. TOP CAP TU NHAM LAN NHAT ====================")
        _print_table(
            ["Tu dung", "Bi doan nham thanh", "So lan"],
            [[c["true"], c["predicted"], str(c["count"])] for c in confusions],
        )

    misclassified = _collect_misclassified_clips(
        y_true=y_test,
        y_pred=best["testPred"],
        probs=best["testProbs"],
        labels=labels,
        test_signers=test_signers,
        clip_ids=test_clip_ids,
        brightness=test_brightness,
        hand_rates=test_hand_rates,
        durations=test_durations,
    )
    if misclassified:
        print(f"\n==================== 7. CAC CLIP BI DOAN SAI ({len(misclassified)}) ====================")
        _print_table(
            ["Clip ID", "Dung", "Doan nham", "Prob", "Hand%", "Sang"],
            [
                [
                    m["clipId"],
                    m["trueWord"],
                    m["predictedWord"],
                    f"{m['predProb']:.1%}",
                    f"{m['handRate']:.0%}" if m["handRate"] is not None else "-",
                    str(m["brightness"]) if m["brightness"] is not None else "-",
                ]
                for m in misclassified[:20]
            ],
        )
        with (out_dir / "misclassified_clips.csv").open("w", newline="", encoding="utf-8") as fp:
            writer = csv.DictWriter(fp, fieldnames=list(misclassified[0].keys()))
            writer.writeheader()
            writer.writerows(misclassified)

    with (out_dir / "per_word_metrics.csv").open("w", newline="", encoding="utf-8") as fp:
        writer = csv.DictWriter(fp, fieldnames=list(per_word_rows[0].keys()))
        writer.writeheader()
        writer.writerows(per_word_rows)

    _save_dashboard_png(
        out_path=out_dir / "training_dashboard.png",
        history=best["history"],
        cm=best["confusionMatrix"],
        active_labels=trained_labels,
        per_word_rows=per_word_rows,
        y_true=y_test,
        probs=best["testProbs"],
        lighting_stats=lighting_stats,
        target_acc=target_acc,
        title=f"HandTalk VSL-HCM ({args.stage}) - Best: {best['backbone']} | Test Acc: {best['testAcc']:.2%}",
    )

    leaderboard_summary = [
        {k: v for k, v in r.items() if k not in ("history", "testProbs", "testPred", "confusionMatrix", "goldLogits", "tflitePath", "kerasPath")}
        for r in results
    ]
    comp_md = _write_model_comparison_report(
        leaderboard_summary=leaderboard_summary,
        out_dir=out_dir,
        stage=args.stage,
        split_mode=split_meta["splitMode"],
    )
    _save_model_comparison_png(
        leaderboard_summary=leaderboard_summary,
        out_path=out_dir / "model_comparison.png",
        title=f"So sanh {len(leaderboard_summary)} kien truc HandTalk VSL-HCM ({args.stage}) - Chon: {best['backbone']}",
    )
    word_count_lbl = len([w for w in trained_labels if w != "none"])
    stage_pretty = f"{word_count_lbl} từ ký hiệu Miền Nam — {cfg['features']} đặc trưng"
    individual_charts = export_individual_presentation_charts(
        charts_dir=out_dir / "charts",
        leaderboard_summary=leaderboard_summary,
        selected_backbone=str(best["backbone"]),
        stage_label=stage_pretty,
        history=best["history"],
        per_word_rows=per_word_rows,
        y_true=y_test,
        probs=best["testProbs"],
        lighting_stats=lighting_stats,
        target_acc=target_acc,
        ece_value=float(best["operatingPoint"].get("expectedCalibrationError", 0.0)),
    )
    print(f"Da xuat {len(individual_charts)} bieu do rieng (300 DPI) tai: {out_dir / 'charts'}")

    gold_logits = np.asarray(best["goldLogits"], dtype=np.float32)
    np.savez_compressed(out_dir / "golden_candidates.npz", frames=X_gold_src, logits=gold_logits)

    per_word_acc_map = {r["word"]: r["accuracy"] for r in per_word_rows}
    for wid in labels:
        per_word_acc_map.setdefault(wid, 0.0)

    try:
        git_rev = subprocess.check_output(["git", "rev-parse", "--short", "HEAD"], cwd=str(REPO_ROOT), text=True).strip()
    except Exception:
        git_rev = "unknown"

    import tensorflow as tf

    snapshot = {
        "gitCommit": git_rev,
        "python": platform.python_version(),
        "tensorflow": tf.__version__,
        "numpy": np.__version__,
        "args": vars(args),
        "labelSmoothing": 0.05,
        "selectedBackbone": best["backbone"],
    }
    (out_dir / "run_config_snapshot.json").write_text(json.dumps(snapshot, indent=2), encoding="utf-8")

    report = {
        "stage": args.stage,
        "splitMode": split_meta["splitMode"],
        "dialect": cfg["dialect"],
        "selectedBackbone": best["backbone"],
        "leaderboard": leaderboard_summary,
        "groupKFoldCV": kfold_summary,
        "trainSamples": int(len(X_train)),
        "valSamples": int(len(X_val)),
        "testSamples": int(len(X_test)),
        "uniqueSignersTotal": int(len(set(signers.tolist()))),
        "testSigners": sorted(set(test_signers.tolist())),
        "temperature": float(best["temperature"]),
        "testAccuracy": best["testAcc"],
        "testMacroF1": best["testMacroF1"],
        "tfliteLatencyMs": best["latencyMs"],
        "decoderOperatingPoint": best["operatingPoint"],
        "perWordTable": per_word_rows,
        "perWordValAcc": per_word_acc_map,
        "lightingBreakdown": lighting_stats,
        "perSignerBreakdown": signer_stats,
        "topConfusions": confusions,
        "misclassifiedCount": len(misclassified),
        "activeWords": [w for w in stage_words if w != "none"],
        "trainedWords": [w for w in trained_labels if w != "none"],
        "untrainedWords": [w for w in untrained_words if w != "none"],
        "tfliteBytes": int(best_tflite_out.stat().st_size),
    }
    (out_dir / "eval_metrics.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\nDa luu bieu do 6 o tai: {out_dir / 'training_dashboard.png'}")
    print(f"Da luu bang so sanh kien truc tai: {comp_md}")


if __name__ == "__main__":
    main()
