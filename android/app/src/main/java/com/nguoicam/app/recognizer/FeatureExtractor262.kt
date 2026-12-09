package com.nguoicam.app.recognizer

import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * 1:1 Kotlin port of `ml/src/features.py` (`vsl-hcm-262-v1`).
 * Layout of each 262-float frame vector:
 * - [0..62]   left hand (21 x 3)
 * - [63..125] right hand (21 x 3)
 * - [126..158] 11 upper pose landmarks (11 x 3)
 * - [159..200] left hand 2D velocity (21 x 2)
 * - [201..242] right hand 2D velocity (21 x 2)
 * - [243..248] 3 pose motion joints 2D velocity (3 x 2)
 * - [249..257] 9 semantic distances
 * - [258..261] has_left, has_right, has_pose, pose_score
 */
object FeatureExtractor262 {
  const val FEATURE_DIM = 262
  const val WINDOW_STEPS = 30
  const val COORD_CLIP = 6.0f

  val UPPER_POSE_INDICES = intArrayOf(0, 9, 10, 11, 12, 13, 14, 15, 16, 23, 24)
  val POSE_MOTION_SUBINDICES = intArrayOf(0, 5, 6)
  val FINGERTIP_INDICES = intArrayOf(4, 8, 12, 16, 20)

  private fun normalizeAndWrite(
    src: FloatArray,
    srcCount: Int,
    midX: Float,
    midY: Float,
    midZ: Float,
    scale: Float,
    out: FloatArray,
    outOffset: Int,
  ) {
    val safeScale = maxOf(scale, 1e-4f)
    for (i in 0 until srcCount) {
      val sOff = i * 3
      val dOff = outOffset + i * 3
      out[dOff] = ((src[sOff] - midX) / safeScale).coerceIn(-COORD_CLIP, COORD_CLIP)
      out[dOff + 1] = ((src[sOff + 1] - midY) / safeScale).coerceIn(-COORD_CLIP, COORD_CLIP)
      out[dOff + 2] = ((src[sOff + 2] - midZ) / safeScale).coerceIn(-COORD_CLIP, COORD_CLIP)
    }
  }

  private fun dist3d(arr: FloatArray, aBase: Int, bBase: Int): Float {
    val dx = arr[aBase] - arr[bBase]
    val dy = arr[aBase + 1] - arr[bBase + 1]
    val dz = arr[aBase + 2] - arr[bBase + 2]
    return sqrt(dx * dx + dy * dy + dz * dz)
  }

  private fun distOrigin(arr: FloatArray, aBase: Int): Float {
    val x = arr[aBase]
    val y = arr[aBase + 1]
    val z = arr[aBase + 2]
    return sqrt(x * x + y * y + z * z)
  }

  private fun writeSemanticDistances(vec: FloatArray, hasL: Boolean, hasR: Boolean, hasP: Boolean) {
    for (i in 249..257) {
      vec[i] = 0.0f
    }
    if (!hasP) return

    // nose normalized point is stored at vec[126..128]
    val noseBase = 126

    if (hasL) {
      val wLBase = 0
      vec[249] = minOf(dist3d(vec, wLBase, noseBase), COORD_CLIP)
      vec[250] = minOf(distOrigin(vec, wLBase), COORD_CLIP)
      vec[251] = minOf(dist3d(vec, 4 * 3, 8 * 3), COORD_CLIP)
      var spreadSum = 0.0f
      for (idx in FINGERTIP_INDICES) {
        spreadSum += dist3d(vec, idx * 3, wLBase)
      }
      vec[256] = minOf(spreadSum / FINGERTIP_INDICES.size.toFloat(), COORD_CLIP)
    }

    if (hasR) {
      val wRBase = 63
      vec[252] = minOf(dist3d(vec, wRBase, noseBase), COORD_CLIP)
      vec[253] = minOf(distOrigin(vec, wRBase), COORD_CLIP)
      vec[254] = minOf(dist3d(vec, 63 + 4 * 3, 63 + 8 * 3), COORD_CLIP)
      var spreadSum = 0.0f
      for (idx in FINGERTIP_INDICES) {
        spreadSum += dist3d(vec, 63 + idx * 3, wRBase)
      }
      vec[257] = minOf(spreadSum / FINGERTIP_INDICES.size.toFloat(), COORD_CLIP)
    }

    if (hasL && hasR) {
      vec[255] = minOf(dist3d(vec, 0, 63), COORD_CLIP)
    }
  }

  fun extractStaticFrame262(sel: PrimaryFrameSelection): FloatArray {
    val out = FloatArray(FEATURE_DIM)
    val pose = sel.poseLandmarks ?: return out

    val midX = sel.shoulderMidX
    val midY = sel.shoulderMidY
    val midZ = sel.shoulderMidZ
    val scale = maxOf(sel.torsoScale, 1e-4f)

    val lh = sel.leftHand
    if (lh != null && lh.size == 21 * 3) {
      normalizeAndWrite(lh, 21, midX, midY, midZ, scale, out, 0)
      out[258] = 1.0f
    }

    val rh = sel.rightHand
    if (rh != null && rh.size == 21 * 3) {
      normalizeAndWrite(rh, 21, midX, midY, midZ, scale, out, 63)
      out[259] = 1.0f
    }

    for (i in UPPER_POSE_INDICES.indices) {
      val pIdx = UPPER_POSE_INDICES[i]
      val pOff = pIdx * 4
      val dOff = 126 + i * 3
      val vis = pose[pOff + 3]
      if (vis < 0.35f) {
        out[dOff] = 0.0f
        out[dOff + 1] = 0.0f
        out[dOff + 2] = 0.0f
      } else {
        out[dOff] = ((pose[pOff] - midX) / scale).coerceIn(-COORD_CLIP, COORD_CLIP)
        out[dOff + 1] = ((pose[pOff + 1] - midY) / scale).coerceIn(-COORD_CLIP, COORD_CLIP)
        out[dOff + 2] = ((pose[pOff + 2] - midZ) / scale).coerceIn(-COORD_CLIP, COORD_CLIP)
      }
    }

    out[260] = 1.0f
    out[261] = sel.poseScore.coerceIn(0.0f, 1.0f)

    writeSemanticDistances(
      out,
      hasL = out[258] > 0.5f,
      hasR = out[259] > 0.5f,
      hasP = true,
    )
    return out
  }

  /**
   * Resample `staticFrames` uniformly to `steps` (`30`) rows of `262` floats and compute
   * temporal 2D velocities (`159..248`) and semantic distances (`249..257`).
   */
  fun buildResampledSequence(staticFrames: List<FloatArray>, steps: Int = WINDOW_STEPS): FloatArray {
    val flat = FloatArray(steps * FEATURE_DIM)
    val n = staticFrames.size
    if (n == 0) return flat

    for (t in 0 until steps) {
      val srcIdx = if (n == 1 || steps <= 1) {
        0
      } else {
        ((t.toDouble() * (n - 1).toDouble()) / (steps - 1).toDouble()).roundToInt().coerceIn(0, n - 1)
      }
      val src = staticFrames[srcIdx]
      val dstOff = t * FEATURE_DIM
      System.arraycopy(src, 0, flat, dstOff, FEATURE_DIM)
    }

    finalizeTemporal262Flat(flat, steps)
    return flat
  }

  fun finalizeTemporal262Flat(flat: FloatArray, steps: Int = WINDOW_STEPS) {
    for (t in 0 until steps) {
      val cur = t * FEATURE_DIM
      for (k in 159..248) {
        flat[cur + k] = 0.0f
      }
      val hasL = flat[cur + 258] > 0.5f
      val hasR = flat[cur + 259] > 0.5f
      val hasP = flat[cur + 260] > 0.5f

      // Recompute semantic distances strictly on normalized row slice
      val slice = FloatArray(FEATURE_DIM)
      System.arraycopy(flat, cur, slice, 0, FEATURE_DIM)
      writeSemanticDistances(slice, hasL = hasL, hasR = hasR, hasP = hasP)
      System.arraycopy(slice, 249, flat, cur + 249, 9)

      if (t == 0) continue
      val prev = (t - 1) * FEATURE_DIM

      if (hasL && flat[prev + 258] > 0.5f) {
        for (j in 0 until 21) {
          val xOff = j * 3
          val vOff = 159 + j * 2
          flat[cur + vOff] = (flat[cur + xOff] - flat[prev + xOff]).coerceIn(-COORD_CLIP, COORD_CLIP)
          flat[cur + vOff + 1] = (flat[cur + xOff + 1] - flat[prev + xOff + 1]).coerceIn(-COORD_CLIP, COORD_CLIP)
        }
      }

      if (hasR && flat[prev + 259] > 0.5f) {
        for (j in 0 until 21) {
          val xOff = 63 + j * 3
          val vOff = 201 + j * 2
          flat[cur + vOff] = (flat[cur + xOff] - flat[prev + xOff]).coerceIn(-COORD_CLIP, COORD_CLIP)
          flat[cur + vOff + 1] = (flat[cur + xOff + 1] - flat[prev + xOff + 1]).coerceIn(-COORD_CLIP, COORD_CLIP)
        }
      }

      if (hasP && flat[prev + 260] > 0.5f) {
        for (idxPos in POSE_MOTION_SUBINDICES.indices) {
          val pSub = POSE_MOTION_SUBINDICES[idxPos]
          val xOff = 126 + pSub * 3
          val vOff = 243 + idxPos * 2
          flat[cur + vOff] = (flat[cur + xOff] - flat[prev + xOff]).coerceIn(-COORD_CLIP, COORD_CLIP)
          flat[cur + vOff + 1] = (flat[cur + xOff + 1] - flat[prev + xOff + 1]).coerceIn(-COORD_CLIP, COORD_CLIP)
        }
      }
    }

    for (i in flat.indices) {
      val v = flat[i]
      if (v.isNaN()) {
        flat[i] = 0.0f
      } else if (v.isInfinite()) {
        flat[i] = if (v > 0f) COORD_CLIP else -COORD_CLIP
      }
    }
  }
}
