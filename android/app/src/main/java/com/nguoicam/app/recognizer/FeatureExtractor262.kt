package com.nguoicam.app.recognizer

import kotlin.math.abs
import kotlin.math.floor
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
  const val FEATURE_DIM_310 = 310
  const val WINDOW_STEPS = 30
  const val COORD_CLIP = 6.0f

  // 15 joint-flexion triplets matching ml/src/features.py:HAND_ANGLE_TRIPLETS 1:1
  private val HAND_ANGLE_TRIPLETS = intArrayOf(
    0, 1, 2, 1, 2, 3, 2, 3, 4,
    0, 5, 6, 5, 6, 7, 6, 7, 8,
    0, 9, 10, 9, 10, 11, 10, 11, 12,
    0, 13, 14, 13, 14, 15, 14, 15, 16,
    0, 17, 18, 17, 18, 19, 18, 19, 20,
  )

  // 6 fingertip splay pairs from wrist matching ml/src/features.py:HAND_SPLAY_PAIRS 1:1
  private val HAND_SPLAY_PAIRS = intArrayOf(
    4, 8, 8, 12, 12, 16, 16, 20, 4, 12, 4, 20,
  )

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

  private fun interpStaticPair(
    f0: FloatArray,
    f1: FloatArray,
    alpha: Float,
    dst: FloatArray,
    dstOff: Int,
  ) {
    if (alpha <= 1e-6f) {
      System.arraycopy(f0, 0, dst, dstOff, FEATURE_DIM)
      return
    }
    if (alpha >= 1.0f - 1e-6f) {
      System.arraycopy(f1, 0, dst, dstOff, FEATURE_DIM)
      return
    }

    val w0 = 1.0f - alpha
    val w1 = alpha
    val nearest = if (alpha < 0.5f) f0 else f1

    // Zero destination row before populating interpolated segments
    for (k in 0 until FEATURE_DIM) {
      dst[dstOff + k] = 0.0f
    }

    // Left hand [0..62] + has_l [258]
    if (f0[258] > 0.5f && f1[258] > 0.5f) {
      for (k in 0 until 63) {
        dst[dstOff + k] = w0 * f0[k] + w1 * f1[k]
      }
      dst[dstOff + 258] = 1.0f
    } else {
      System.arraycopy(nearest, 0, dst, dstOff, 63)
      dst[dstOff + 258] = nearest[258]
    }

    // Right hand [63..125] + has_r [259]
    if (f0[259] > 0.5f && f1[259] > 0.5f) {
      for (k in 63 until 126) {
        dst[dstOff + k] = w0 * f0[k] + w1 * f1[k]
      }
      dst[dstOff + 259] = 1.0f
    } else {
      System.arraycopy(nearest, 63, dst, dstOff + 63, 63)
      dst[dstOff + 259] = nearest[259]
    }

    // Upper pose [126..158] (11 joints x 3) + has_p [260] + pose_score [261]
    if (f0[260] > 0.5f && f1[260] > 0.5f) {
      for (j in UPPER_POSE_INDICES.indices) {
        val off = 126 + j * 3
        val p0Ok = (abs(f0[off]) + abs(f0[off + 1]) + abs(f0[off + 2])) > 1e-6f
        val p1Ok = (abs(f1[off]) + abs(f1[off + 1]) + abs(f1[off + 2])) > 1e-6f
        if (p0Ok && p1Ok) {
          dst[dstOff + off] = w0 * f0[off] + w1 * f1[off]
          dst[dstOff + off + 1] = w0 * f0[off + 1] + w1 * f1[off + 1]
          dst[dstOff + off + 2] = w0 * f0[off + 2] + w1 * f1[off + 2]
        } else {
          dst[dstOff + off] = nearest[off]
          dst[dstOff + off + 1] = nearest[off + 1]
          dst[dstOff + off + 2] = nearest[off + 2]
        }
      }
      dst[dstOff + 260] = 1.0f
      dst[dstOff + 261] = w0 * f0[261] + w1 * f1[261]
    } else {
      System.arraycopy(nearest, 126, dst, dstOff + 126, 33)
      dst[dstOff + 260] = nearest[260]
      dst[dstOff + 261] = nearest[261]
    }
  }

  /**
   * Resample `staticFrames` smoothly to `steps` (`30`) rows of `262` floats via linear interpolation
   * (1:1 parity with `ml/src/features.py:resample_static_frames_linear`) and compute
   * temporal 2D velocities (`159..248`) and semantic distances (`249..257`).
   */
  fun buildResampledSequence(staticFrames: List<FloatArray>, steps: Int = WINDOW_STEPS): FloatArray {
    val flat = FloatArray(steps * FEATURE_DIM)
    val n = staticFrames.size
    if (n == 0) return flat

    if (n == 1 || steps <= 1) {
      val f0 = staticFrames[0]
      for (t in 0 until steps) {
        System.arraycopy(f0, 0, flat, t * FEATURE_DIM, FEATURE_DIM)
      }
      finalizeTemporal262Flat(flat, steps)
      return flat
    }

    val denom = (steps - 1).toDouble()
    for (t in 0 until steps) {
      val pos = (t.toDouble() * (n - 1).toDouble()) / denom
      val i0 = floor(pos).toInt().coerceIn(0, n - 1)
      val i1 = minOf(i0 + 1, n - 1)
      val alpha = (pos - i0.toDouble()).toFloat()
      interpStaticPair(staticFrames[i0], staticFrames[i1], alpha, flat, t * FEATURE_DIM)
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

  private fun cosBetween3d(
    ux: Float, uy: Float, uz: Float,
    vx: Float, vy: Float, vz: Float,
  ): Float {
    val nu = sqrt(ux * ux + uy * uy + uz * uz)
    val nv = sqrt(vx * vx + vy * vy + vz * vz)
    if (nu < 1e-6f || nv < 1e-6f) return 0.0f
    return ((ux * vx + uy * vy + uz * vz) / (nu * nv)).coerceIn(-1.0f, 1.0f)
  }

  private fun writeHandGeom24(
    src: FloatArray,
    handBase: Int,
    dst: FloatArray,
    dstOffset: Int,
  ) {
    var k = 0
    var tIdx = 0
    while (tIdx < HAND_ANGLE_TRIPLETS.size) {
      val a = handBase + HAND_ANGLE_TRIPLETS[tIdx] * 3
      val b = handBase + HAND_ANGLE_TRIPLETS[tIdx + 1] * 3
      val c = handBase + HAND_ANGLE_TRIPLETS[tIdx + 2] * 3
      dst[dstOffset + k] = cosBetween3d(
        src[b] - src[a], src[b + 1] - src[a + 1], src[b + 2] - src[a + 2],
        src[c] - src[b], src[c + 1] - src[b + 1], src[c + 2] - src[b + 2],
      )
      k += 1
      tIdx += 3
    }
    val w = handBase
    var pIdx = 0
    while (pIdx < HAND_SPLAY_PAIRS.size) {
      val i = handBase + HAND_SPLAY_PAIRS[pIdx] * 3
      val j = handBase + HAND_SPLAY_PAIRS[pIdx + 1] * 3
      dst[dstOffset + k] = cosBetween3d(
        src[i] - src[w], src[i + 1] - src[w + 1], src[i + 2] - src[w + 2],
        src[j] - src[w], src[j + 1] - src[w + 1], src[j + 2] - src[w + 2],
      )
      k += 1
      pIdx += 2
    }
    val iMcp = handBase + 5 * 3
    val pMcp = handBase + 17 * 3
    val ux = src[iMcp] - src[w]
    val uy = src[iMcp + 1] - src[w + 1]
    val uz = src[iMcp + 2] - src[w + 2]
    val vx = src[pMcp] - src[w]
    val vy = src[pMcp + 1] - src[w + 1]
    val vz = src[pMcp + 2] - src[w + 2]
    val nx = uy * vz - uz * vy
    val ny = uz * vx - ux * vz
    val nz = ux * vy - uy * vx
    val norm = sqrt(nx * nx + ny * ny + nz * nz)
    if (norm >= 1e-6f) {
      dst[dstOffset + 21] = nx / norm
      dst[dstOffset + 22] = ny / norm
      dst[dstOffset + 23] = nz / norm
    }
  }

  /**
   * Expand a finalized `(steps * 262)` flat sequence to `(steps * 310)` by appending
   * 48 finger-flexion, finger-splay & palm-normal features (1:1 parity with `ml/src/features.py`).
   */
  fun expandSequence262To310Flat(flat262: FloatArray, steps: Int = WINDOW_STEPS): FloatArray {
    val out = FloatArray(steps * FEATURE_DIM_310)
    for (t in 0 until steps) {
      val sOff = t * FEATURE_DIM
      val dOff = t * FEATURE_DIM_310
      System.arraycopy(flat262, sOff, out, dOff, FEATURE_DIM)
      if (flat262[sOff + 258] > 0.5f) {
        writeHandGeom24(flat262, sOff, out, dOff + 262)
      }
      if (flat262[sOff + 259] > 0.5f) {
        writeHandGeom24(flat262, sOff + 63, out, dOff + 286)
      }
    }
    return out
  }
}
