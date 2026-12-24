package com.nguoicam.app.recognizer

import android.content.Context
import android.util.Log
import com.google.mediapipe.framework.image.MPImage
import com.google.mediapipe.tasks.core.BaseOptions
import com.google.mediapipe.tasks.core.Delegate
import com.google.mediapipe.tasks.vision.core.RunningMode
import com.google.mediapipe.tasks.vision.facelandmarker.FaceLandmarker
import java.util.ArrayDeque
import kotlin.math.abs
import kotlin.math.atan2

data class FaceExpressionSnapshot(
  val expression: String, // "neutral" | "happy" | "tense" | "question" | "surprised"
  val confidence: Float,
  val isQuestion: Boolean,
  val isNegation: Boolean,
  val headYawDeg: Float,
  val faceContour: FloatArray?, // 24 compact 2D points (48 floats): brows + eyes + lips
)

/**
 * Decoupled Non-Manual Marker (NMM) channel using Google MediaPipe FaceLandmarker
 * (52 ARKit-compatible blendshapes + 3D head pose transformation matrix).
 *
 * Runs at adaptive frame stride (every 4th camera frame, ~6-8 Hz) so hand/pose inference
 * stays full-speed and facial expressions NEVER interfere with manual sign classification.
 */
class FaceExpressionAnalyzer {
  companion object {
    private const val TAG = "HandTalkFaceNMM"
    private const val FACE_TASK_PATH = "mediapipe/face_landmarker.task"
    private const val FRAME_STRIDE = 8
    private const val EMA_ALPHA = 0.45f
    private const val HEAD_SHAKE_WINDOW_MS = 950L
    private const val HEAD_SHAKE_HOLD_MS = 1600L
    private const val HEAD_SHAKE_MIN_YAW_DEG = 10.5f

    // 24 compact expressive landmark indices from 478-point FaceMesh:
    // [0..3] left brow, [4..7] right brow, [8..11] left eye, [12..15] right eye, [16..23] outer lips
    private val CONTOUR_INDICES = intArrayOf(
      70, 63, 105, 107,        // left eyebrow
      336, 296, 334, 300,      // right eyebrow
      33, 159, 133, 145,       // left eye (outer, top, inner, bottom)
      362, 386, 263, 374,      // right eye (inner, top, outer, bottom)
      61, 39, 0, 269, 291, 405, 17, 181, // outer mouth ring
    )
  }

  private val lock = Any()
  private var faceLandmarker: FaceLandmarker? = null
  private var initAttempted = false
  private var frameCounter = 0
  private var lastFaceTimestampMs = 0L

  // Smoothed blendshape channels
  private var emaSmile = 0f
  private var emaTense = 0f
  private var emaBrowRaise = 0f
  private var emaSurprise = 0f

  // Head-shake negation tracker (oscillating yaw reversals within 950ms)
  private data class TimedYaw(val tMs: Long, val yawDeg: Float)
  private val yawHistory = ArrayDeque<TimedYaw>()
  @Volatile private var negationUntilMs = 0L

  // Cached latest snapshot reused between async face cycles
  @Volatile
  private var lastSnapshot = FaceExpressionSnapshot(
    expression = "neutral",
    confidence = 0f,
    isQuestion = false,
    isNegation = false,
    headYawDeg = 0f,
    faceContour = null,
  )

  fun ensureLoaded(context: Context) {
    if (faceLandmarker != null || initAttempted) return
    initAttempted = true
    try {
      val opts = FaceLandmarker.FaceLandmarkerOptions.builder()
        .setBaseOptions(
          BaseOptions.builder()
            .setModelAssetPath(FACE_TASK_PATH)
            .setDelegate(Delegate.CPU)
            .build()
        )
        .setRunningMode(RunningMode.VIDEO)
        .setNumFaces(1)
        .setMinFaceDetectionConfidence(0.45f)
        .setMinFacePresenceConfidence(0.45f)
        .setMinTrackingConfidence(0.45f)
        .setOutputFaceBlendshapes(true)
        .setOutputFacialTransformationMatrixes(true)
        .build()
      faceLandmarker = FaceLandmarker.createFromOptions(context, opts)
      Log.i(TAG, "FaceLandmarker (52 blendshapes + 3D head pose) loaded cleanly.")
    } catch (t: Throwable) {
      // Fail-open: never break manual hand sign recognition if FaceLandmarker fails on an exotic device.
      Log.w(TAG, "FaceLandmarker unavailable; continuing with hand/pose channel only", t)
      faceLandmarker = null
    }
  }

  fun reset() {
    synchronized(lock) {
      frameCounter = 0
      emaSmile = 0f
      emaTense = 0f
      emaBrowRaise = 0f
      emaSurprise = 0f
      yawHistory.clear()
      negationUntilMs = 0L
      lastSnapshot = FaceExpressionSnapshot("neutral", 0f, false, false, 0f, null)
    }
  }

  fun close() {
    synchronized(lock) {
      try {
        faceLandmarker?.close()
      } catch (_: Throwable) {
      }
      faceLandmarker = null
      initAttempted = false
      frameCounter = 0
      emaSmile = 0f
      emaTense = 0f
      emaBrowRaise = 0f
      emaSurprise = 0f
      yawHistory.clear()
      negationUntilMs = 0L
      lastSnapshot = FaceExpressionSnapshot("neutral", 0f, false, false, 0f, null)
    }
  }

  fun latest(): FaceExpressionSnapshot = lastSnapshot

  fun latestAt(tNowMs: Long): FaceExpressionSnapshot {
    val snap = lastSnapshot
    val activeNeg = tNowMs <= negationUntilMs
    return if (activeNeg != snap.isNegation) snap.copy(isNegation = activeNeg) else snap
  }

  fun isLoaded(): Boolean = faceLandmarker != null

  fun analyzeNow(mpImage: MPImage, tNowMs: Long): FaceExpressionSnapshot = synchronized(lock) {
    val detector = faceLandmarker ?: return lastSnapshot
    val ts = maxOf(tNowMs, lastFaceTimestampMs + 1L)
    lastFaceTimestampMs = ts
    runDetectionLocked(detector, mpImage, ts)
  }

  fun analyzeIfDue(mpImage: MPImage, tNowMs: Long): FaceExpressionSnapshot = synchronized(lock) {
    val detector = faceLandmarker ?: return lastSnapshot
    frameCounter += 1
    if (frameCounter % FRAME_STRIDE != 1 && frameCounter > 1) {
      return latestAt(tNowMs)
    }
    val ts = maxOf(tNowMs, lastFaceTimestampMs + 1L)
    lastFaceTimestampMs = ts
    runDetectionLocked(detector, mpImage, ts)
  }

  private fun runDetectionLocked(
    detector: FaceLandmarker,
    mpImage: MPImage,
    tNowMs: Long,
  ): FaceExpressionSnapshot {
    val result = try {
      detector.detectForVideo(mpImage, tNowMs)
    } catch (_: Throwable) {
      return lastSnapshot
    }

    val faces = result.faceLandmarks()
    if (faces.isNullOrEmpty()) {
      emaSmile *= 0.6f
      emaTense *= 0.6f
      emaBrowRaise *= 0.6f
      emaSurprise *= 0.6f
      lastSnapshot = FaceExpressionSnapshot(
        expression = "neutral",
        confidence = 0f,
        isQuestion = false,
        isNegation = tNowMs <= negationUntilMs,
        headYawDeg = 0f,
        faceContour = null,
      )
      return lastSnapshot
    }

    // 1. Extract compact 24-point expressive contour (brows, eyes, mouth)
    val lms = faces[0]
    val contour = if (lms.size >= 406) {
      FloatArray(CONTOUR_INDICES.size * 2).also { out ->
        for (i in CONTOUR_INDICES.indices) {
          val pt = lms[CONTOUR_INDICES[i]]
          out[i * 2] = pt.x()
          out[i * 2 + 1] = pt.y()
        }
      }
    } else {
      null
    }

    // 2. Parse 52 ARKit blendshapes into clean semantic channels
    val blendOpt = result.faceBlendshapes()
    var smileRaw = 0f
    var tenseRaw = 0f
    var browRaiseRaw = 0f
    var surpriseRaw = 0f

    if (blendOpt.isPresent && blendOpt.get().isNotEmpty()) {
      var smileL = 0f
      var smileR = 0f
      var cheekL = 0f
      var cheekR = 0f
      var browDownL = 0f
      var browDownR = 0f
      var noseSneerL = 0f
      var noseSneerR = 0f
      var frownL = 0f
      var frownR = 0f
      var browInnerUp = 0f
      var browOuterUpL = 0f
      var browOuterUpR = 0f
      var eyeWideL = 0f
      var eyeWideR = 0f
      var jawOpen = 0f

      for (cat in blendOpt.get()[0]) {
        val score = cat.score().coerceIn(0f, 1f)
        when (cat.categoryName()) {
          "mouthSmileLeft" -> smileL = score
          "mouthSmileRight" -> smileR = score
          "cheekSquintLeft" -> cheekL = score
          "cheekSquintRight" -> cheekR = score
          "browDownLeft" -> browDownL = score
          "browDownRight" -> browDownR = score
          "noseSneerLeft" -> noseSneerL = score
          "noseSneerRight" -> noseSneerR = score
          "mouthFrownLeft" -> frownL = score
          "mouthFrownRight" -> frownR = score
          "browInnerUp" -> browInnerUp = score
          "browOuterUpLeft" -> browOuterUpL = score
          "browOuterUpRight" -> browOuterUpR = score
          "eyeWideLeft" -> eyeWideL = score
          "eyeWideRight" -> eyeWideR = score
          "jawOpen" -> jawOpen = score
        }
      }

      val smileAvg = 0.5f * (smileL + smileR)
      val cheekAvg = 0.5f * (cheekL + cheekR)
      smileRaw = (0.78f * smileAvg + 0.22f * cheekAvg).coerceIn(0f, 1f)

      val browDownAvg = 0.5f * (browDownL + browDownR)
      val sneerAvg = 0.5f * (noseSneerL + noseSneerR)
      val frownAvg = 0.5f * (frownL + frownR)
      tenseRaw = (0.52f * browDownAvg + 0.28f * sneerAvg + 0.20f * frownAvg).coerceIn(0f, 1f)

      val browOuterAvg = 0.5f * (browOuterUpL + browOuterUpR)
      browRaiseRaw = (0.55f * browInnerUp + 0.45f * browOuterAvg).coerceIn(0f, 1f)

      val eyeWideAvg = 0.5f * (eyeWideL + eyeWideR)
      surpriseRaw = (0.55f * eyeWideAvg + 0.45f * jawOpen).coerceIn(0f, 1f)
    }

    emaSmile = EMA_ALPHA * smileRaw + (1f - EMA_ALPHA) * emaSmile
    emaTense = EMA_ALPHA * tenseRaw + (1f - EMA_ALPHA) * emaTense
    emaBrowRaise = EMA_ALPHA * browRaiseRaw + (1f - EMA_ALPHA) * emaBrowRaise
    emaSurprise = EMA_ALPHA * surpriseRaw + (1f - EMA_ALPHA) * emaSurprise

    // 3. Extract 3D Head Yaw from 4x4 transformation matrix for head-shake negation
    var yawDeg = 0f
    val matOpt = result.facialTransformationMatrixes()
    if (matOpt.isPresent && matOpt.get().isNotEmpty()) {
      val m = matOpt.get()[0]
      if (m.size >= 11) {
        // Column-major 4x4 rotation matrix: yaw around Y axis = atan2(-m[2], m[0]) or atan2(m[8], m[10])
        val rad = atan2(m[8].toDouble(), m[10].toDouble())
        if (rad.isFinite()) {
          yawDeg = Math.toDegrees(rad).toFloat().coerceIn(-60f, 60f)
        }
      }
    }

    yawHistory.addLast(TimedYaw(tNowMs, yawDeg))
    val yawCutoff = tNowMs - HEAD_SHAKE_WINDOW_MS
    while (yawHistory.isNotEmpty() && yawHistory.first().tMs < yawCutoff) {
      yawHistory.removeFirst()
    }
    if (detectHeadShake()) {
      negationUntilMs = tNowMs + HEAD_SHAKE_HOLD_MS
    }
    val isNegation = tNowMs <= negationUntilMs

    // 4. Decide dominant stable expression with conservative hysteresis thresholds
    val isQuestion = emaBrowRaise >= 0.40f && emaTense < 0.35f && emaSurprise < 0.50f
    val (expr, conf) = when {
      emaTense >= 0.36f && emaSmile < 0.35f -> "tense" to emaTense
      emaSurprise >= 0.46f -> "surprised" to emaSurprise
      emaSmile >= 0.42f -> "happy" to emaSmile
      isQuestion -> "question" to emaBrowRaise
      else -> "neutral" to 0f
    }

    lastSnapshot = FaceExpressionSnapshot(
      expression = expr,
      confidence = conf,
      isQuestion = isQuestion,
      isNegation = isNegation,
      headYawDeg = yawDeg,
      faceContour = contour,
    )
    return lastSnapshot
  }

  private fun detectHeadShake(): Boolean {
    if (yawHistory.size < 4) return false
    var minYaw = Float.POSITIVE_INFINITY
    var maxYaw = Float.NEGATIVE_INFINITY
    var signChanges = 0
    var lastExtremeSign = 0
    for (entry in yawHistory) {
      val y = entry.yawDeg
      if (y < minYaw) minYaw = y
      if (y > maxYaw) maxYaw = y
      val curSign = when {
        y >= HEAD_SHAKE_MIN_YAW_DEG -> 1
        y <= -HEAD_SHAKE_MIN_YAW_DEG -> -1
        else -> 0
      }
      if (curSign != 0) {
        if (lastExtremeSign != 0 && curSign != lastExtremeSign) {
          signChanges += 1
        }
        lastExtremeSign = curSign
      }
    }
    return signChanges >= 2 && (maxYaw - minYaw) >= HEAD_SHAKE_MIN_YAW_DEG * 2.0f
  }
}
