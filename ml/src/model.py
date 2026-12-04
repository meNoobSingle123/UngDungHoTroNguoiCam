"""Lightweight TFLite-friendly temporal model & probability calibration for VSL-HCM."""

from __future__ import annotations

import math
from pathlib import Path
from typing import Any, Sequence, Tuple

import numpy as np

from .features import FEATURE_DIM, WINDOW_STEPS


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


def build_vsl_temporal_model(
    num_classes: int = 21,
    steps: int = WINDOW_STEPS,
    features: int = FEATURE_DIM,
    dropout_rate: float = 0.25,
    use_unrolled_bigru: bool = True,
) -> Any:
    """Build a compact TFLite-BUILTIN-compatible Multi-Scale TCN + BiGRU classifier."""
    import tensorflow as tf
    from tensorflow.keras import layers

    inp = layers.Input(shape=(steps, features), name="frames_in")

    # Frame-wise projection & normalization
    x = layers.Dense(128, activation="gelu", name="spatial_proj")(inp)
    x = layers.LayerNormalization(epsilon=1e-5, name="spatial_ln")(x)
    x = layers.Dropout(dropout_rate * 0.6)(x)

    # Multi-scale dilated temporal convolutions (residual TCN blocks)
    for idx, dilation in enumerate((1, 2, 4), start=1):
        res = x
        h = layers.Conv1D(
            128,
            kernel_size=3,
            padding="same",
            dilation_rate=dilation,
            activation="gelu",
            name=f"tcn_conv_{idx}a",
        )(x)
        h = layers.LayerNormalization(epsilon=1e-5, name=f"tcn_ln_{idx}")(h)
        h = layers.Dropout(dropout_rate)(h)
        h = layers.Conv1D(
            128,
            kernel_size=3,
            padding="same",
            dilation_rate=1,
            name=f"tcn_conv_{idx}b",
        )(h)
        x = layers.Add(name=f"tcn_res_{idx}")([res, h])

    if use_unrolled_bigru:
        # Unrolling fixed 30 steps avoids TensorList ops so TFLite uses 100% BUILTINS.
        x = layers.Bidirectional(
            layers.GRU(64, return_sequences=True, unroll=True, dropout=dropout_rate * 0.5),
            name="temporal_bigru",
        )(x)
        x = layers.LayerNormalization(epsilon=1e-5, name="bigru_ln")(x)

    # Combine global average, global max, and center-weighted temporal summary
    avg_pool = layers.GlobalAveragePooling1D(name="gap")(x)
    max_pool = layers.GlobalMaxPooling1D(name="gmp")(x)
    pooled = layers.Concatenate(name="pool_concat")([avg_pool, max_pool])

    head = layers.Dense(96, activation="gelu", name="head_dense")(pooled)
    head = layers.Dropout(dropout_rate)(head)
    logits = layers.Dense(num_classes, name="logits")(head)

    return tf.keras.Model(inputs=inp, outputs=logits, name="handtalk_vsl_hcm_v1")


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
    except Exception:
        # Fallback if a TF build rejects unrolled recurrent graph under pure builtins.
        converter.target_spec.supported_ops = [
            tf.lite.OpsSet.TFLITE_BUILTINS,
            tf.lite.OpsSet.SELECT_TF_OPS,
        ]
        tflite_bytes = converter.convert()

    out_path.write_bytes(tflite_bytes)
    return out_path


def run_tflite_logits(tflite_path: str | Path, sample_30x262: np.ndarray) -> np.ndarray:
    """Run TFLite interpreter on one (30, 262) sample and return 1D logits."""
    import tensorflow as tf

    interpreter = tf.lite.Interpreter(model_path=str(tflite_path))
    interpreter.allocate_tensors()
    in_det = interpreter.get_input_details()[0]
    out_det = interpreter.get_output_details()[0]
    arr = np.asarray(sample_30x262, dtype=np.float32)[None, :, :]
    interpreter.set_tensor(in_det["index"], arr)
    interpreter.invoke()
    return np.asarray(interpreter.get_tensor(out_det["index"])[0], dtype=np.float32)
