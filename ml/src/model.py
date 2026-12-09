"""Lightweight TFLite-friendly temporal models, calibration & operating-point metrics."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, Sequence

import numpy as np

from .features import FEATURE_DIM, WINDOW_STEPS


SUPPORTED_BACKBONES = ("tcn_bigru", "tcn_only", "bigru_only")


def softmax_logits(logits: np.ndarray, temperature: float = 1.0) -> np.ndarray:
    """Compute numerically stable softmax over the last axis."""
    scaled = np.asarray(logits, dtype=np.float64) / max(float(temperature), 1e-4)
    shifted = scaled - np.max(scaled, axis=-1, keepdims=True)
    exps = np.exp(shifted)
    return (exps / np.sum(exps, axis=-1, keepdims=True)).astype(np.float32)


def fit_temperature_scaling(
    val_logits: np.ndarray,
    val_labels: np.ndarray,
    active_mask: np.ndarray | None = None,
) -> float:
    """Find optimal scalar temperature T > 0 minimizing validation NLL (prevents overconfidence)."""
    logits = np.asarray(val_logits, dtype=np.float64)
    labels = np.asarray(val_labels, dtype=np.int64)
    if logits.ndim != 2 or len(logits) == 0:
        return 1.0

    if active_mask is not None:
        mask = np.asarray(active_mask, dtype=bool)
        if mask.shape == (logits.shape[1],):
            logits = np.where(mask[None, :], logits, -1e4)

    best_t = 1.0
    best_nll = float("inf")
    candidates = np.concatenate(
        [np.linspace(0.6, 2.5, 77), np.linspace(2.6, 5.0, 25)]
    )
    row_idx = np.arange(len(labels))
    for t in candidates:
        probs = softmax_logits(logits, temperature=float(t))
        p_true = np.clip(probs[row_idx, labels], 1e-7, 1.0)
        nll = float(-np.mean(np.log(p_true)))
        if nll < best_nll:
            best_nll = nll
            best_t = float(t)
    return round(best_t, 4)


def compute_masked_active_logits(
    logits: np.ndarray,
    active_class_indices: Sequence[int],
    inactive_fill: float = -1e4,
) -> np.ndarray:
    """Force inactive stage-2 classes to a low floor so softmax mass stays on active classes."""
    arr = np.asarray(logits, dtype=np.float32).copy()
    mask = np.zeros(arr.shape[-1], dtype=bool)
    mask[list(active_class_indices)] = True
    arr[..., ~mask] = inactive_fill
    return arr


def evaluate_decoder_operating_point(
    probs: np.ndarray,
    y_true: np.ndarray,
    none_index: int = 0,
    threshold: float = 0.80,
    margin: float = 0.20,
) -> Dict[str, float]:
    """Simulate WordLockDecoder confidence/margin gates on calibrated probabilities.

    Measures:
    - acceptedWordPrecision: accuracy among word predictions that clear threshold & margin
    - wordAcceptRate: fraction of real word clips accepted instead of sent to unclear
    - noneFalsePositiveRate: fraction of `none` (background/idle) clips wrongly locked as a word
    - expectedCalibrationError: 10-bin ECE on top-1 probability
    """
    p = np.asarray(probs, dtype=np.float64)
    y = np.asarray(y_true, dtype=np.int64)
    if p.ndim != 2 or len(p) == 0:
        return {
            "acceptedWordPrecision": 0.0,
            "wordAcceptRate": 0.0,
            "noneFalsePositiveRate": 0.0,
            "expectedCalibrationError": 0.0,
        }

    top1_idx = np.argmax(p, axis=-1)
    sorted_p = np.sort(p, axis=-1)
    top1_p = sorted_p[:, -1]
    top2_p = sorted_p[:, -2] if p.shape[1] >= 2 else np.zeros_like(top1_p)

    # Matches WordLockDecoder: non-none prediction must pass threshold and margin
    passes_gate = (top1_idx != none_index) & (top1_p >= threshold) & ((top1_p - top2_p) >= margin)

    word_mask = y != none_index
    none_mask = y == none_index

    accepted_word_samples = int(np.sum(passes_gate & word_mask))
    total_word_samples = int(np.sum(word_mask))
    accepted_correct_words = int(np.sum(passes_gate & word_mask & (top1_idx == y)))

    accepted_word_precision = (
        float(accepted_correct_words / accepted_word_samples)
        if accepted_word_samples > 0
        else 0.0
    )
    word_accept_rate = (
        float(accepted_word_samples / total_word_samples)
        if total_word_samples > 0
        else 0.0
    )
    none_fp = int(np.sum(passes_gate & none_mask))
    none_total = int(np.sum(none_mask))
    none_false_positive_rate = float(none_fp / none_total) if none_total > 0 else 0.0

    # 10-bin Expected Calibration Error
    ece = 0.0
    correct = (top1_idx == y).astype(np.float64)
    for b in range(10):
        lo, hi = b * 0.1, (b + 1) * 0.1
        in_bin = (top1_p >= lo) & (top1_p <= hi if b == 9 else top1_p < hi)
        cnt = int(np.sum(in_bin))
        if cnt > 0:
            ece += (cnt / len(y)) * abs(float(np.mean(correct[in_bin])) - float(np.mean(top1_p[in_bin])))

    return {
        "acceptedWordPrecision": round(accepted_word_precision, 4),
        "wordAcceptRate": round(word_accept_rate, 4),
        "noneFalsePositiveRate": round(none_false_positive_rate, 4),
        "expectedCalibrationError": round(ece, 4),
    }


def build_vsl_temporal_model(
    num_classes: int = 21,
    steps: int = WINDOW_STEPS,
    features: int = FEATURE_DIM,
    dropout_rate: float = 0.28,
    l2_weight: float = 1e-4,
    backbone: str = "tcn_bigru",
) -> Any:
    """Build compact TFLite-BUILTIN temporal classifier (`tcn_bigru`, `tcn_only`, `bigru_only`)."""
    if backbone not in SUPPORTED_BACKBONES:
        raise ValueError(f"Unsupported backbone '{backbone}', choose from {SUPPORTED_BACKBONES}")

    import tensorflow as tf
    from tensorflow.keras import layers, regularizers

    reg = regularizers.l2(l2_weight) if l2_weight > 0.0 else None
    inp = layers.Input(shape=(steps, features), name="frames_in")

    # Frame-wise projection & channel-wise SpatialDropout1D to resist noisy dim-light joints
    x = layers.Dense(128, activation="gelu", kernel_regularizer=reg, name="spatial_proj")(inp)
    x = layers.LayerNormalization(epsilon=1e-5, name="spatial_ln")(x)
    x = layers.SpatialDropout1D(min(0.45, dropout_rate * 0.7), name="spatial_drop")(x)

    if backbone in ("tcn_bigru", "tcn_only"):
        for idx, dilation in enumerate((1, 2, 4), start=1):
            res = x
            h = layers.Conv1D(
                128,
                kernel_size=3,
                padding="same",
                dilation_rate=dilation,
                activation="gelu",
                kernel_regularizer=reg,
                name=f"tcn_conv_{idx}a",
            )(x)
            h = layers.LayerNormalization(epsilon=1e-5, name=f"tcn_ln_{idx}")(h)
            h = layers.SpatialDropout1D(min(0.45, dropout_rate * 0.8), name=f"tcn_sdrop_{idx}")(h)
            h = layers.Conv1D(
                128,
                kernel_size=3,
                padding="same",
                dilation_rate=1,
                kernel_regularizer=reg,
                name=f"tcn_conv_{idx}b",
            )(h)
            x = layers.Add(name=f"tcn_res_{idx}")([res, h])

    if backbone in ("tcn_bigru", "bigru_only"):
        # Unrolling fixed 30 steps avoids TensorList ops so TFLite uses 100% BUILTINS.
        units = 96 if backbone == "bigru_only" else 64
        x = layers.Bidirectional(
            layers.GRU(units, return_sequences=True, unroll=True, dropout=dropout_rate * 0.5),
            name="temporal_bigru",
        )(x)
        x = layers.LayerNormalization(epsilon=1e-5, name="bigru_ln")(x)

    avg_pool = layers.GlobalAveragePooling1D(name="gap")(x)
    max_pool = layers.GlobalMaxPooling1D(name="gmp")(x)
    pooled = layers.Concatenate(name="pool_concat")([avg_pool, max_pool])

    head = layers.Dense(96, activation="gelu", kernel_regularizer=reg, name="head_dense")(pooled)
    head = layers.Dropout(dropout_rate)(head)
    logits = layers.Dense(num_classes, name="logits")(head)

    return tf.keras.Model(inputs=inp, outputs=logits, name=f"handtalk_vsl_hcm_{backbone}")


def export_model_to_tflite(
    model: Any,
    out_tflite_path: str | Path,
    temperature: float = 1.0,
    active_class_indices: Sequence[int] | None = None,
    steps: int = WINDOW_STEPS,
    features: int = FEATURE_DIM,
) -> Path:
    """Export calibrated logits model to `model.tflite` using TFLite BUILTINS when possible."""
    import tensorflow as tf

    out_path = Path(out_tflite_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    num_classes = int(model.output_shape[-1])
    if active_class_indices is not None:
        mask = np.zeros(num_classes, dtype=np.float32)
        mask[list(active_class_indices)] = 1.0
        bias_floor = ((1.0 - mask) * -1e4).astype(np.float32)
    else:
        bias_floor = np.zeros(num_classes, dtype=np.float32)

    inv_t = np.float32(1.0 / max(float(temperature), 1e-4))

    @tf.function(
        input_signature=[
            tf.TensorSpec(shape=[1, steps, features], dtype=tf.float32, name="frames_in")
        ]
    )
    def serving_fn(frames_in: tf.Tensor) -> tf.Tensor:
        raw_logits = model(frames_in, training=False)
        calibrated = raw_logits * inv_t + tf.constant(bias_floor[None, :], dtype=tf.float32)
        return calibrated

    concrete = serving_fn.get_concrete_function()
    converter = tf.lite.TFLiteConverter.from_concrete_functions([concrete], serving_fn)
    converter.optimizations = [tf.lite.Optimize.DEFAULT]
    converter.target_spec.supported_ops = [tf.lite.OpsSet.TFLITE_BUILTINS]

    try:
        tflite_bytes = converter.convert()
    except Exception as exc:
        print(
            f"[WARN] TFLITE_BUILTINS convert failed ({exc}); falling back to SELECT_TF_OPS (may require Flex delegate on Android)."
        )
        converter.target_spec.supported_ops = [
            tf.lite.OpsSet.TFLITE_BUILTINS,
            tf.lite.OpsSet.SELECT_TF_OPS,
        ]
        tflite_bytes = converter.convert()

    out_path.write_bytes(tflite_bytes)
    return out_path


def create_tflite_interpreter(tflite_path: str | Path) -> Any:
    """Create and allocate a TFLite/LiteRT Interpreter across TF<=2.19 and TF>=2.20."""
    model_path = str(tflite_path)
    try:
        from ai_edge_litert import interpreter as litert_interpreter  # type: ignore[import-not-found]

        interp_cls = litert_interpreter.Interpreter
    except ImportError:
        import tensorflow as tf

        interp_cls = getattr(getattr(tf, "lite", None), "Interpreter", None)
        if interp_cls is None:
            raise RuntimeError(
                "Neither ai_edge_litert nor tf.lite.Interpreter is available; install ai-edge-litert."
            )

    interpreter = interp_cls(model_path=model_path)
    interpreter.allocate_tensors()
    return interpreter


def run_tflite_logits(tflite_path: str | Path, sample_30x262: np.ndarray) -> np.ndarray:
    """Run TFLite interpreter on one (30, 262) sample and return 1D logits."""
    interpreter = create_tflite_interpreter(tflite_path)
    in_det = interpreter.get_input_details()[0]
    out_det = interpreter.get_output_details()[0]
    arr = np.asarray(sample_30x262, dtype=np.float32)[None, :, :]
    interpreter.set_tensor(in_det["index"], arr)
    interpreter.invoke()
    return np.asarray(interpreter.get_tensor(out_det["index"])[0], dtype=np.float32)
