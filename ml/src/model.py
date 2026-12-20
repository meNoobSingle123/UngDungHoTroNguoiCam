"""Lightweight TFLite-friendly temporal models, calibration & operating-point metrics."""

from __future__ import annotations

from pathlib import Path
import tempfile
from typing import Any, Dict, Sequence

import numpy as np

from .features import FEATURE_DIM, FEATURE_DIM_310, WINDOW_STEPS


SUPPORTED_BACKBONES = (
    "conformer",
    "mstcn_transformer",
    "part_fusion_net",
    "tcn_bigru",
    "bigru_only",
    "tcn_only",
)

ALL_BACKBONES = ("squeezeformer",) + SUPPORTED_BACKBONES

BACKBONE_DESCRIPTIONS: Dict[str, str] = {
    "squeezeformer": "Squeezeformer-VSL (5-Stream + DepthwiseConv + MHSA + Swish FFN + SE + Attention Pool)",
    "conformer": "Mobile Conformer (Multi-Stream + MHSA + DepthwiseConv1D + Attention Pool)",
    "mstcn_transformer": "Multi-Scale TCN (k=3,5,7) + Transformer Encoder + Attention Pool",
    "part_fusion_net": "Part-Aware Multi-Stream (LH/RH/Pose/Motion/Geom) + SE + MS-TCN + Attention Pool",
    "tcn_bigru": "Multi-Stream Dilated TCN + BiGRU + Attention Pool",
    "bigru_only": "Baseline Bidirectional GRU (classic reference)",
    "tcn_only": "Baseline Dilated TCN (classic reference)",
}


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


_FEATURE_SLICE_CLS: Any = None
_SCALED_DOT_ATTN_CLS: Any = None


def _get_feature_slice_layer_cls() -> Any:
    """Return a cached Keras-serializable feature-axis slice layer (maps to TFLite STRIDED_SLICE)."""
    global _FEATURE_SLICE_CLS
    if _FEATURE_SLICE_CLS is not None:
        return _FEATURE_SLICE_CLS

    import tensorflow as tf
    from tensorflow.keras import layers

    register = getattr(getattr(tf.keras, "saving", None), "register_keras_serializable", None)
    if register is None:
        register = tf.keras.utils.register_keras_serializable

    @register(package="HandTalk", name="FeatureSlice")
    class FeatureSlice(layers.Layer):
        def __init__(self, start: int, end: int, **kwargs: Any) -> None:
            super().__init__(**kwargs)
            self.start = int(start)
            self.end = int(end)

        def call(self, inputs: Any) -> Any:
            return inputs[:, :, self.start : self.end]

        def compute_output_shape(self, input_shape: Any) -> Any:
            return (input_shape[0], input_shape[1], self.end - self.start)

        def get_config(self) -> Dict[str, Any]:
            cfg = super().get_config()
            cfg.update({"start": self.start, "end": self.end})
            return cfg

    _FEATURE_SLICE_CLS = FeatureSlice
    return _FEATURE_SLICE_CLS


def _get_scaled_dot_attn_layer_cls() -> Any:
    """Return a cached Keras-serializable scaled dot-product attention op using pure TFLite BUILTINS."""
    global _SCALED_DOT_ATTN_CLS
    if _SCALED_DOT_ATTN_CLS is not None:
        return _SCALED_DOT_ATTN_CLS

    import tensorflow as tf
    from tensorflow.keras import layers

    register = getattr(getattr(tf.keras, "saving", None), "register_keras_serializable", None)
    if register is None:
        register = tf.keras.utils.register_keras_serializable

    @register(package="HandTalk", name="ScaledDotProductAttn")
    class ScaledDotProductAttn(layers.Layer):
        def __init__(self, head_dim: int, **kwargs: Any) -> None:
            super().__init__(**kwargs)
            self.head_dim = int(head_dim)
            self.scale = float(head_dim) ** -0.5

        def call(self, inputs: Any) -> Any:
            q, k, v = inputs
            scores = tf.matmul(q, k, transpose_b=True) * tf.cast(self.scale, q.dtype)
            weights = tf.nn.softmax(scores, axis=-1)
            return tf.matmul(weights, v)

        def compute_output_shape(self, input_shape: Any) -> Any:
            return input_shape[2]

        def get_config(self) -> Dict[str, Any]:
            cfg = super().get_config()
            cfg.update({"head_dim": self.head_dim})
            return cfg

    _SCALED_DOT_ATTN_CLS = ScaledDotProductAttn
    return _SCALED_DOT_ATTN_CLS


def _mobile_mhsa_1d(
    x: Any,
    steps: int,
    d_model: int,
    num_heads: int,
    reg: Any,
    prefix: str,
) -> Any:
    """Pure TFLite-BUILTIN multi-head self-attention (avoids Keras 3 EinsumDense / SELECT_TF_OPS)."""
    from tensorflow.keras import layers

    head_dim = d_model // num_heads
    ScaledDotProductAttn = _get_scaled_dot_attn_layer_cls()

    q = layers.Dense(d_model, kernel_regularizer=reg, name=f"{prefix}_q")(x)
    k = layers.Dense(d_model, kernel_regularizer=reg, name=f"{prefix}_k")(x)
    v = layers.Dense(d_model, kernel_regularizer=reg, name=f"{prefix}_v")(x)

    q = layers.Permute((2, 1, 3), name=f"{prefix}_q_perm")(
        layers.Reshape((steps, num_heads, head_dim), name=f"{prefix}_q_rs")(q)
    )
    k = layers.Permute((2, 1, 3), name=f"{prefix}_k_perm")(
        layers.Reshape((steps, num_heads, head_dim), name=f"{prefix}_k_rs")(k)
    )
    v = layers.Permute((2, 1, 3), name=f"{prefix}_v_perm")(
        layers.Reshape((steps, num_heads, head_dim), name=f"{prefix}_v_rs")(v)
    )

    ctx = ScaledDotProductAttn(head_dim=head_dim, name=f"{prefix}_mhsa")([q, k, v])
    ctx = layers.Permute((2, 1, 3), name=f"{prefix}_ctx_perm")(ctx)
    ctx = layers.Reshape((steps, d_model), name=f"{prefix}_ctx_rs")(ctx)
    return layers.Dense(d_model, kernel_regularizer=reg, name=f"{prefix}_out")(ctx)


def _build_multi_stream_stem(
    inp: Any,
    d_model: int,
    dropout_rate: float,
    reg: Any,
    use_se: bool = False,
    features: int = FEATURE_DIM,
) -> Any:
    """Project Left Hand, Right Hand, Pose/Face, Motion/Distances, and optional 48-dim Hand Geometry.

    Applying LayerNorm directly to the motion/distance slice ([159:258]) prevents tiny 0.03-0.08
    velocities from being drowned out by 20x larger static coordinates. When `features >= 310`,
    a dedicated 5th stream encodes invariant 3D finger-flexion angles, splay angles, and palm normals.
    """
    from tensorflow.keras import layers

    FeatureSlice = _get_feature_slice_layer_cls()

    lh_pts = FeatureSlice(0, 63, name="slice_lh_pts")(inp)
    lh_flg = FeatureSlice(258, 259, name="slice_lh_flag")(inp)
    lh_in = layers.Concatenate(name="concat_lh")([lh_pts, lh_flg])
    lh_emb = layers.Dense(48, activation="gelu", kernel_regularizer=reg, name="lh_proj")(lh_in)
    lh_emb = layers.LayerNormalization(epsilon=1e-5, name="lh_ln")(lh_emb)

    rh_pts = FeatureSlice(63, 126, name="slice_rh_pts")(inp)
    rh_flg = FeatureSlice(259, 260, name="slice_rh_flag")(inp)
    rh_in = layers.Concatenate(name="concat_rh")([rh_pts, rh_flg])
    rh_emb = layers.Dense(48, activation="gelu", kernel_regularizer=reg, name="rh_proj")(rh_in)
    rh_emb = layers.LayerNormalization(epsilon=1e-5, name="rh_ln")(rh_emb)

    pose_pts = FeatureSlice(126, 159, name="slice_pose_pts")(inp)
    pose_flg = FeatureSlice(260, 262, name="slice_pose_flag")(inp)
    pose_in = layers.Concatenate(name="concat_pose")([pose_pts, pose_flg])
    pose_emb = layers.Dense(32, activation="gelu", kernel_regularizer=reg, name="pose_proj")(pose_in)
    pose_emb = layers.LayerNormalization(epsilon=1e-5, name="pose_ln")(pose_emb)

    motion_in = FeatureSlice(159, 258, name="slice_motion_dist")(inp)
    motion_norm = layers.LayerNormalization(epsilon=1e-5, name="motion_pre_ln")(motion_in)
    motion_emb = layers.Dense(64, activation="gelu", kernel_regularizer=reg, name="motion_proj")(motion_norm)
    motion_emb = layers.LayerNormalization(epsilon=1e-5, name="motion_ln")(motion_emb)

    streams = [lh_emb, rh_emb, pose_emb, motion_emb]
    total_channels = 192
    if int(features) >= FEATURE_DIM_310:
        geom_in = FeatureSlice(262, FEATURE_DIM_310, name="slice_hand_geom")(inp)
        geom_norm = layers.LayerNormalization(epsilon=1e-5, name="geom_pre_ln")(geom_in)
        geom_emb = layers.Dense(48, activation="gelu", kernel_regularizer=reg, name="geom_proj")(geom_norm)
        geom_emb = layers.LayerNormalization(epsilon=1e-5, name="geom_ln")(geom_emb)
        streams.append(geom_emb)
        total_channels += 48

    fused = layers.Concatenate(name="stream_concat")(streams)
    if use_se:
        fused = _squeeze_excite_1d(fused, channels=total_channels, prefix="stem_se", reg=reg)
    x = layers.Dense(d_model, activation="gelu", kernel_regularizer=reg, name="spatial_proj")(fused)
    x = layers.LayerNormalization(epsilon=1e-5, name="spatial_ln")(x)
    if dropout_rate > 0.0:
        x = layers.SpatialDropout1D(min(0.40, dropout_rate * 0.7), name="spatial_drop")(x)
    return x


def _squeeze_excite_1d(x: Any, channels: int, prefix: str, reg: Any) -> Any:
    """Channel-wise Squeeze-and-Excitation using 100% TFLite-BUILTIN Keras layers."""
    from tensorflow.keras import layers

    se = layers.GlobalAveragePooling1D(name=f"{prefix}_gap")(x)
    se = layers.Dense(max(16, channels // 4), activation="gelu", kernel_regularizer=reg, name=f"{prefix}_fc1")(se)
    se = layers.Dense(channels, activation="sigmoid", kernel_regularizer=reg, name=f"{prefix}_fc2")(se)
    se = layers.Reshape((1, channels), name=f"{prefix}_reshape")(se)
    return layers.Multiply(name=f"{prefix}_scale")([x, se])


def _attention_pool_1d(x: Any, hidden_units: int, prefix: str, reg: Any) -> Any:
    """Learnable temporal attention pooling using 100% built-in Keras layers (TFLite BUILTINS)."""
    from tensorflow.keras import layers

    h = layers.Dense(hidden_units, activation="tanh", kernel_regularizer=reg, name=f"{prefix}_h")(x)
    scores = layers.Dense(1, name=f"{prefix}_score")(h)
    weights = layers.Softmax(axis=1, name=f"{prefix}_softmax")(scores)
    weighted = layers.Multiply(name=f"{prefix}_mul")([x, weights])
    pooled = layers.GlobalAveragePooling1D(name=f"{prefix}_avg")(weighted)
    return layers.LayerNormalization(epsilon=1e-5, name=f"{prefix}_ln")(pooled)


def _conformer_block(
    x: Any,
    steps: int,
    d_model: int,
    num_heads: int,
    conv_kernel: int,
    dropout_rate: float,
    reg: Any,
    prefix: str,
) -> Any:
    """Mobile Conformer block: Macaron FFN -> Builtin MHSA -> DepthwiseConv1D -> FFN."""
    from tensorflow.keras import layers

    # 1. Half-step FFN
    ff1 = layers.LayerNormalization(epsilon=1e-5, name=f"{prefix}_ff1_ln")(x)
    ff1 = layers.Dense(d_model * 2, activation="swish", kernel_regularizer=reg, name=f"{prefix}_ff1_up")(ff1)
    if dropout_rate > 0.0:
        ff1 = layers.Dropout(dropout_rate, name=f"{prefix}_ff1_drop")(ff1)
    ff1 = layers.Dense(d_model, kernel_regularizer=reg, name=f"{prefix}_ff1_down")(ff1)
    x = layers.Add(name=f"{prefix}_ff1_res")([x, ff1])

    # 2. Pure TFLite-BUILTIN Multi-Head Self-Attention
    att_in = layers.LayerNormalization(epsilon=1e-5, name=f"{prefix}_mhsa_ln")(x)
    att = _mobile_mhsa_1d(att_in, steps=steps, d_model=d_model, num_heads=num_heads, reg=reg, prefix=prefix)
    if dropout_rate > 0.0:
        att = layers.SpatialDropout1D(min(0.35, dropout_rate * 0.7), name=f"{prefix}_mhsa_drop")(att)
    x = layers.Add(name=f"{prefix}_mhsa_res")([x, att])

    # 3. Conformer Depthwise-Separable Convolution Module (captures crisp hand trajectories)
    c = layers.LayerNormalization(epsilon=1e-5, name=f"{prefix}_conv_ln1")(x)
    c = layers.Dense(d_model, activation="swish", kernel_regularizer=reg, name=f"{prefix}_conv_pw1")(c)
    c = layers.DepthwiseConv1D(
        kernel_size=conv_kernel,
        padding="same",
        depth_multiplier=1,
        depthwise_regularizer=reg,
        name=f"{prefix}_conv_dw",
    )(c)
    c = layers.LayerNormalization(epsilon=1e-5, name=f"{prefix}_conv_ln2")(c)
    c = layers.Activation("swish", name=f"{prefix}_conv_act")(c)
    c = _squeeze_excite_1d(c, channels=d_model, prefix=f"{prefix}_conv_se", reg=reg)
    if dropout_rate > 0.0:
        c = layers.SpatialDropout1D(min(0.35, dropout_rate * 0.7), name=f"{prefix}_conv_drop")(c)
    c = layers.Dense(d_model, kernel_regularizer=reg, name=f"{prefix}_conv_pw2")(c)
    x = layers.Add(name=f"{prefix}_conv_res")([x, c])

    # 4. Second FFN + Final LayerNorm
    ff2 = layers.LayerNormalization(epsilon=1e-5, name=f"{prefix}_ff2_ln")(x)
    ff2 = layers.Dense(d_model * 2, activation="swish", kernel_regularizer=reg, name=f"{prefix}_ff2_up")(ff2)
    if dropout_rate > 0.0:
        ff2 = layers.Dropout(dropout_rate, name=f"{prefix}_ff2_drop")(ff2)
    ff2 = layers.Dense(d_model, kernel_regularizer=reg, name=f"{prefix}_ff2_down")(ff2)
    x = layers.Add(name=f"{prefix}_ff2_res")([x, ff2])
    return layers.LayerNormalization(epsilon=1e-5, name=f"{prefix}_out_ln")(x)


def _multiscale_tcn_block(
    x: Any,
    d_model: int,
    dilation: int,
    dropout_rate: float,
    reg: Any,
    prefix: str,
) -> Any:
    """Parallel multi-scale temporal convolution (k=3, 5, 7) with SE gating for fast & slow signs."""
    from tensorflow.keras import layers

    branch_c = d_model // 3
    rem_c = d_model - branch_c * 2
    b3 = layers.Conv1D(
        branch_c, kernel_size=3, padding="same", dilation_rate=dilation, activation="gelu",
        kernel_regularizer=reg, name=f"{prefix}_k3"
    )(x)
    b5 = layers.Conv1D(
        branch_c, kernel_size=5, padding="same", dilation_rate=dilation, activation="gelu",
        kernel_regularizer=reg, name=f"{prefix}_k5"
    )(x)
    b7 = layers.Conv1D(
        rem_c, kernel_size=7, padding="same", dilation_rate=1, activation="gelu",
        kernel_regularizer=reg, name=f"{prefix}_k7"
    )(x)
    h = layers.Concatenate(name=f"{prefix}_cat")([b3, b5, b7])
    h = layers.LayerNormalization(epsilon=1e-5, name=f"{prefix}_ln")(h)
    h = _squeeze_excite_1d(h, channels=d_model, prefix=f"{prefix}_se", reg=reg)
    if dropout_rate > 0.0:
        h = layers.SpatialDropout1D(min(0.40, dropout_rate * 0.75), name=f"{prefix}_drop")(h)
    h = layers.Conv1D(d_model, kernel_size=1, padding="same", kernel_regularizer=reg, name=f"{prefix}_pw")(h)
    return layers.Add(name=f"{prefix}_res")([x, h])


def _squeezeformer_block(
    x: Any,
    steps: int,
    d_model: int,
    num_heads: int,
    conv_kernel: int,
    dropout_rate: float,
    reg: Any,
    prefix: str,
) -> Any:
    """Squeezeformer-inspired mobile block (100% TFLite BUILTINS): MHSA -> FFN -> DWConv+SE -> FFN."""
    from tensorflow.keras import layers

    # 1. Pre-Norm Multi-Head Self-Attention
    att_in = layers.LayerNormalization(epsilon=1e-5, name=f"{prefix}_mhsa_ln")(x)
    att = _mobile_mhsa_1d(att_in, steps=steps, d_model=d_model, num_heads=num_heads, reg=reg, prefix=prefix)
    if dropout_rate > 0.0:
        att = layers.SpatialDropout1D(min(0.35, dropout_rate * 0.65), name=f"{prefix}_mhsa_drop")(att)
    x = layers.Add(name=f"{prefix}_mhsa_res")([x, att])

    # 2. Compact Swish Feed-Forward
    ff1 = layers.LayerNormalization(epsilon=1e-5, name=f"{prefix}_ff1_ln")(x)
    ff1 = layers.Dense(int(d_model * 2), activation="swish", kernel_regularizer=reg, name=f"{prefix}_ff1_up")(ff1)
    if dropout_rate > 0.0:
        ff1 = layers.Dropout(dropout_rate, name=f"{prefix}_ff1_drop")(ff1)
    ff1 = layers.Dense(d_model, kernel_regularizer=reg, name=f"{prefix}_ff1_down")(ff1)
    x = layers.Add(name=f"{prefix}_ff1_res")([x, ff1])

    # 3. Depthwise-Separable Temporal Conv with Channel SE (models fast finger + wrist arcs)
    c = layers.LayerNormalization(epsilon=1e-5, name=f"{prefix}_conv_ln1")(x)
    c = layers.Dense(d_model, activation="swish", kernel_regularizer=reg, name=f"{prefix}_conv_pw1")(c)
    c = layers.DepthwiseConv1D(
        kernel_size=conv_kernel,
        padding="same",
        depth_multiplier=1,
        depthwise_regularizer=reg,
        name=f"{prefix}_conv_dw",
    )(c)
    c = layers.LayerNormalization(epsilon=1e-5, name=f"{prefix}_conv_ln2")(c)
    c = layers.Activation("swish", name=f"{prefix}_conv_act")(c)
    c = _squeeze_excite_1d(c, channels=d_model, prefix=f"{prefix}_conv_se", reg=reg)
    if dropout_rate > 0.0:
        c = layers.SpatialDropout1D(min(0.35, dropout_rate * 0.65), name=f"{prefix}_conv_drop")(c)
    c = layers.Dense(d_model, kernel_regularizer=reg, name=f"{prefix}_conv_pw2")(c)
    x = layers.Add(name=f"{prefix}_conv_res")([x, c])

    # 4. Second Swish Feed-Forward + Output LayerNorm
    ff2 = layers.LayerNormalization(epsilon=1e-5, name=f"{prefix}_ff2_ln")(x)
    ff2 = layers.Dense(int(d_model * 2), activation="swish", kernel_regularizer=reg, name=f"{prefix}_ff2_up")(ff2)
    if dropout_rate > 0.0:
        ff2 = layers.Dropout(dropout_rate, name=f"{prefix}_ff2_drop")(ff2)
    ff2 = layers.Dense(d_model, kernel_regularizer=reg, name=f"{prefix}_ff2_down")(ff2)
    x = layers.Add(name=f"{prefix}_ff2_res")([x, ff2])
    return layers.LayerNormalization(epsilon=1e-5, name=f"{prefix}_out_ln")(x)


def build_vsl_temporal_model(
    num_classes: int = 21,
    steps: int = WINDOW_STEPS,
    features: int = FEATURE_DIM,
    dropout_rate: float = 0.28,
    l2_weight: float = 1e-4,
    backbone: str = "conformer",
    batch_size: int | None = None,
) -> Any:
    """Build compact TFLite-BUILTIN temporal classifier across modern & baseline architectures."""
    if backbone not in ALL_BACKBONES:
        raise ValueError(f"Unsupported backbone '{backbone}', choose from {ALL_BACKBONES}")

    import tensorflow as tf
    from tensorflow.keras import layers, regularizers

    reg = regularizers.l2(l2_weight) if l2_weight > 0.0 else None
    inp = layers.Input(shape=(steps, features), batch_size=batch_size, name="frames_in")
    is_large_vocab = int(num_classes) >= 100
    if is_large_vocab and backbone in ("conformer", "part_fusion_net"):
        d_model = 144
    else:
        d_model = 128

    if backbone in ("squeezeformer", "conformer", "mstcn_transformer", "part_fusion_net", "tcn_bigru"):
        x = _build_multi_stream_stem(
            inp,
            d_model=d_model,
            dropout_rate=dropout_rate,
            reg=reg,
            use_se=(backbone in ("squeezeformer", "part_fusion_net")),
            features=features,
        )
    else:
        # Classic flat stem preserved for baseline comparison (`bigru_only`, `tcn_only`)
        x = layers.Dense(d_model, activation="gelu", kernel_regularizer=reg, name="spatial_proj")(inp)
        x = layers.LayerNormalization(epsilon=1e-5, name="spatial_ln")(x)
        if dropout_rate > 0.0:
            x = layers.SpatialDropout1D(min(0.45, dropout_rate * 0.7), name="spatial_drop")(x)

    if backbone == "squeezeformer":
        c_stem = layers.DepthwiseConv1D(
            kernel_size=5, padding="same", depthwise_regularizer=reg, name="sqf_pos_dw"
        )(x)
        x = layers.Add(name="sqf_pos_res")([x, c_stem])
        x = _squeezeformer_block(x, steps=steps, d_model=d_model, num_heads=4, conv_kernel=9, dropout_rate=dropout_rate, reg=reg, prefix="sqf1")
        x = _squeezeformer_block(x, steps=steps, d_model=d_model, num_heads=4, conv_kernel=7, dropout_rate=dropout_rate, reg=reg, prefix="sqf2")
        x = _squeezeformer_block(x, steps=steps, d_model=d_model, num_heads=4, conv_kernel=5, dropout_rate=dropout_rate, reg=reg, prefix="sqf3")

    elif backbone == "conformer":
        # Lightweight temporal conv stem provides conditional positional cues for self-attention
        c_stem = layers.DepthwiseConv1D(
            kernel_size=5, padding="same", depthwise_regularizer=reg, name="conf_pos_dw"
        )(x)
        x = layers.Add(name="conf_pos_res")([x, c_stem])
        x = _conformer_block(x, steps=steps, d_model=d_model, num_heads=4, conv_kernel=7, dropout_rate=dropout_rate, reg=reg, prefix="conf1")
        x = _conformer_block(x, steps=steps, d_model=d_model, num_heads=4, conv_kernel=5, dropout_rate=dropout_rate, reg=reg, prefix="conf2")

    elif backbone == "mstcn_transformer":
        x = _multiscale_tcn_block(x, d_model=d_model, dilation=1, dropout_rate=dropout_rate, reg=reg, prefix="mstcn1")
        x = _multiscale_tcn_block(x, d_model=d_model, dilation=2, dropout_rate=dropout_rate, reg=reg, prefix="mstcn2")
        for b_idx in (1, 2):
            att_in = layers.LayerNormalization(epsilon=1e-5, name=f"tx{b_idx}_ln1")(x)
            att = _mobile_mhsa_1d(
                att_in,
                steps=steps,
                d_model=d_model,
                num_heads=4,
                reg=reg,
                prefix=f"tx{b_idx}",
            )
            if dropout_rate > 0.0:
                att = layers.SpatialDropout1D(min(0.35, dropout_rate * 0.7), name=f"tx{b_idx}_adrop")(att)
            x = layers.Add(name=f"tx{b_idx}_res1")([x, att])
            ff = layers.LayerNormalization(epsilon=1e-5, name=f"tx{b_idx}_ln2")(x)
            ff = layers.Dense(d_model * 2, activation="gelu", kernel_regularizer=reg, name=f"tx{b_idx}_ff1")(ff)
            if dropout_rate > 0.0:
                ff = layers.Dropout(dropout_rate, name=f"tx{b_idx}_fdrop")(ff)
            ff = layers.Dense(d_model, kernel_regularizer=reg, name=f"tx{b_idx}_ff2")(ff)
            x = layers.Add(name=f"tx{b_idx}_res2")([x, ff])
        x = layers.LayerNormalization(epsilon=1e-5, name="tx_out_ln")(x)

    elif backbone == "part_fusion_net":
        x = _multiscale_tcn_block(x, d_model=d_model, dilation=1, dropout_rate=dropout_rate, reg=reg, prefix="pf_ms1")
        x = _multiscale_tcn_block(x, d_model=d_model, dilation=2, dropout_rate=dropout_rate, reg=reg, prefix="pf_ms2")
        x = _multiscale_tcn_block(x, d_model=d_model, dilation=4, dropout_rate=dropout_rate, reg=reg, prefix="pf_ms3")
        x = layers.LayerNormalization(epsilon=1e-5, name="pf_out_ln")(x)

    elif backbone in ("tcn_bigru", "tcn_only"):
        for idx, dilation in enumerate((1, 2, 4), start=1):
            res = x
            h = layers.Conv1D(
                d_model,
                kernel_size=3,
                padding="same",
                dilation_rate=dilation,
                activation="gelu",
                kernel_regularizer=reg,
                name=f"tcn_conv_{idx}a",
            )(x)
            h = layers.LayerNormalization(epsilon=1e-5, name=f"tcn_ln_{idx}")(h)
            if dropout_rate > 0.0:
                h = layers.SpatialDropout1D(min(0.45, dropout_rate * 0.8), name=f"tcn_sdrop_{idx}")(h)
            h = layers.Conv1D(
                d_model,
                kernel_size=3,
                padding="same",
                dilation_rate=1,
                kernel_regularizer=reg,
                name=f"tcn_conv_{idx}b",
            )(h)
            x = layers.Add(name=f"tcn_res_{idx}")([res, h])

    if backbone in ("tcn_bigru", "bigru_only"):
        # Keep dropout outside GRU so Keras 3 does not create SeedGenerator/AssignVariableOp inside GRUCell.
        if dropout_rate > 0.0:
            x = layers.SpatialDropout1D(min(0.35, dropout_rate * 0.5), name="pre_bigru_drop")(x)
        # Unrolling fixed 30 steps avoids TensorList ops so TFLite uses 100% BUILTINS.
        units = 96 if backbone == "bigru_only" else 64
        x = layers.Bidirectional(
            layers.GRU(units, return_sequences=True, unroll=True, dropout=0.0, recurrent_dropout=0.0),
            name="temporal_bigru",
        )(x)
        x = layers.LayerNormalization(epsilon=1e-5, name="bigru_ln")(x)

    if backbone in ("squeezeformer", "conformer", "mstcn_transformer", "part_fusion_net", "tcn_bigru"):
        attn_pool = _attention_pool_1d(x, hidden_units=96 if is_large_vocab else 64, prefix="attn_pool", reg=reg)
        max_pool = layers.GlobalMaxPooling1D(name="gmp")(x)
        pooled = layers.Concatenate(name="pool_concat")([attn_pool, max_pool])
    else:
        avg_pool = layers.GlobalAveragePooling1D(name="gap")(x)
        max_pool = layers.GlobalMaxPooling1D(name="gmp")(x)
        pooled = layers.Concatenate(name="pool_concat")([avg_pool, max_pool])

    head_units = 160 if is_large_vocab else 128
    head = layers.Dense(head_units, activation="gelu", kernel_regularizer=reg, name="head_dense")(pooled)
    if is_large_vocab:
        head = layers.LayerNormalization(epsilon=1e-5, name="head_ln")(head)
    if dropout_rate > 0.0:
        head = layers.Dropout(dropout_rate, name="head_drop")(head)
    logits = layers.Dense(num_classes, name="logits")(head)

    return tf.keras.Model(inputs=inp, outputs=logits, name=f"handtalk_vsl_hcm_{backbone}")


def _infer_backbone_from_model(model: Any) -> str:
    name = str(getattr(model, "name", ""))
    for bb in ALL_BACKBONES:
        if name.endswith(bb):
            return bb
    layer_names = {l.name for l in getattr(model, "layers", [])}
    if "sqf1_mhsa" in layer_names:
        return "squeezeformer"
    if "conf1_mhsa" in layer_names:
        return "conformer"
    if "tx1_mhsa" in layer_names:
        return "mstcn_transformer"
    if "pf_ms1_k3" in layer_names:
        return "part_fusion_net"
    has_tcn = "tcn_conv_1a" in layer_names
    has_bigru = "temporal_bigru" in layer_names
    if has_tcn and has_bigru:
        return "tcn_bigru"
    if has_tcn:
        return "tcn_only"
    if has_bigru:
        return "bigru_only"
    raise ValueError(f"Cannot infer backbone from model layers: {sorted(layer_names)}")


def build_stateless_calibrated_inference_model(
    model: Any,
    temperature: float = 1.0,
    active_class_indices: Sequence[int] | None = None,
    steps: int = WINDOW_STEPS,
    features: int = FEATURE_DIM,
    backbone: str | None = None,
    batch_size: int | None = 1,
) -> Any:
    """Clone weights into a zero-dropout stateless model with temperature & mask folded into logits."""
    num_classes = int(model.output_shape[-1])
    bb = backbone or _infer_backbone_from_model(model)
    inf_model = build_vsl_temporal_model(
        num_classes=num_classes,
        steps=steps,
        features=features,
        dropout_rate=0.0,
        l2_weight=0.0,
        backbone=bb,
        batch_size=batch_size,
    )

    src_layers = {layer.name: layer for layer in model.layers}
    for dst_layer in inf_model.layers:
        src_layer = src_layers.get(dst_layer.name)
        if src_layer is not None and dst_layer.weights:
            dst_layer.set_weights(src_layer.get_weights())

    if active_class_indices is not None:
        mask = np.zeros(num_classes, dtype=np.float32)
        mask[list(active_class_indices)] = 1.0
        bias_floor = ((1.0 - mask) * -1e4).astype(np.float32)
    else:
        bias_floor = np.zeros(num_classes, dtype=np.float32)

    inv_t = np.float32(1.0 / max(float(temperature), 1e-4))
    logits_layer = inf_model.get_layer("logits")
    w, b = logits_layer.get_weights()
    w_cal = (np.asarray(w, dtype=np.float32) * inv_t).astype(np.float32)
    b_cal = (np.asarray(b, dtype=np.float32) * inv_t + bias_floor).astype(np.float32)
    logits_layer.set_weights([w_cal, b_cal])
    return inf_model


def export_model_to_tflite(
    model: Any,
    out_tflite_path: str | Path,
    temperature: float = 1.0,
    active_class_indices: Sequence[int] | None = None,
    steps: int = WINDOW_STEPS,
    features: int = FEATURE_DIM,
    backbone: str | None = None,
    quantize: bool = False,
    strict_builtins: bool = True,
) -> Path:
    """Export calibrated stateless model to `model.tflite` using Android-safe TFLite BUILTINS."""
    import tensorflow as tf

    out_path = Path(out_tflite_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    inf_model = build_stateless_calibrated_inference_model(
        model=model,
        temperature=temperature,
        active_class_indices=active_class_indices,
        steps=steps,
        features=features,
        backbone=backbone,
        batch_size=1,
    )

    def _convert_with_ops(ops_set: Sequence[Any]) -> bytes:
        last_err: Exception | None = None
        try:
            conv = tf.lite.TFLiteConverter.from_keras_model(inf_model)
            if quantize:
                conv.optimizations = [tf.lite.Optimize.DEFAULT]
            conv.target_spec.supported_ops = list(ops_set)
            return conv.convert()
        except Exception as err:
            last_err = err

        if hasattr(inf_model, "export"):
            with tempfile.TemporaryDirectory() as tmp_dir:
                saved_dir = Path(tmp_dir) / "saved_inf"
                inf_model.export(str(saved_dir))
                conv = tf.lite.TFLiteConverter.from_saved_model(str(saved_dir))
                if quantize:
                    conv.optimizations = [tf.lite.Optimize.DEFAULT]
                conv.target_spec.supported_ops = list(ops_set)
                return conv.convert()
        assert last_err is not None
        raise last_err

    try:
        tflite_bytes = _convert_with_ops([tf.lite.OpsSet.TFLITE_BUILTINS])
    except Exception as exc:
        if strict_builtins:
            raise RuntimeError(
                f"TFLITE_BUILTINS export failed for backbone='{backbone}' (SELECT_TF_OPS is blocked to protect Android LiteRT): {exc}"
            ) from exc
        print(
            f"[WARN] TFLITE_BUILTINS convert failed ({exc}); falling back to SELECT_TF_OPS (may require Flex delegate on Android)."
        )
        tflite_bytes = _convert_with_ops(
            [tf.lite.OpsSet.TFLITE_BUILTINS, tf.lite.OpsSet.SELECT_TF_OPS]
        )

    out_path.write_bytes(tflite_bytes)
    probe = np.zeros((steps, features), dtype=np.float32)
    run_tflite_logits(out_path, probe)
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
