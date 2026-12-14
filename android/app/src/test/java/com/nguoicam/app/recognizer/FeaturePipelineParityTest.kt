package com.nguoicam.app.recognizer

import kotlin.math.abs

/**
 * Pure Kotlin JVM parity test matching Python `ml/src/primary_signer.py` + `ml/src/features.py`
 * without requiring external JUnit dependencies in `app/build.gradle`.
 */
object FeaturePipelineParityCheck {
  private fun check(condition: Boolean, message: String) {
    if (!condition) throw AssertionError(message)
  }

  private fun checkClose(expected: Float, actual: Float, tol: Float, label: String) {
    if (abs(expected - actual) > tol) {
      throw AssertionError("$label expected $expected but got $actual (tol=$tol)")
    }
  }

  private fun makePose(
    cx: Float = 0.50f,
    cy: Float = 0.45f,
    sw: Float = 0.24f,
    wl: Pair<Float, Float> = 0.62f to 0.55f,
    wr: Pair<Float, Float> = 0.38f to 0.55f,
    hipVis: Float = 0.95f,
  ): FloatArray {
    val p = FloatArray(33 * 4)
    for (i in 0 until 33) {
      p[i * 4 + 3] = 0.95f
    }
    p[23 * 4 + 3] = hipVis
    p[24 * 4 + 3] = hipVis

    fun set(idx: Int, x: Float, y: Float, z: Float) {
      val off = idx * 4
      p[off] = x
      p[off + 1] = y
      p[off + 2] = z
    }

    set(0, cx, cy - sw * 0.58f, 0f)
    set(9, cx + sw * 0.08f, cy - sw * 0.42f, 0f)
    set(10, cx - sw * 0.08f, cy - sw * 0.42f, 0f)
    set(11, cx + sw * 0.5f, cy, 0f)
    set(12, cx - sw * 0.5f, cy, 0f)
    set(13, cx + sw * 0.6f, cy + sw * 0.50f, 0f)
    set(14, cx - sw * 0.6f, cy + sw * 0.50f, 0f)
    set(15, wl.first, wl.second, 0f)
    set(16, wr.first, wr.second, 0f)
    set(23, cx + sw * 0.4f, cy + sw * 1.45f, 0f)
    set(24, cx - sw * 0.4f, cy + sw * 1.45f, 0f)
    return p
  }

  private fun makeHand(wx: Float, wy: Float, spread: Float = 0.05f): FloatArray {
    val pts = FloatArray(21 * 3)
    pts[0] = wx
    pts[1] = wy
    pts[2] = 0f
    for (i in 1 until 21) {
      val off = i * 3
      pts[off] = wx + ((i % 5) - 2) * spread * 0.25f
      pts[off + 1] = wy - (i / 5 + 1) * spread * 0.25f
      pts[off + 2] = -0.01f * (i % 3)
    }
    return pts
  }

  fun runAll() {
    val tracker = PrimarySignerTracker()
    val staticFrames = ArrayList<FloatArray>(10)

    for (k in 0 until 10) {
      val dy = k * 0.01f
      val primary = makePose(
        cx = 0.50f,
        cy = 0.45f,
        sw = 0.26f,
        wl = 0.64f to (0.56f - dy),
        wr = 0.36f to (0.56f + dy),
        hipVis = 0.10f,
      )
      val bystander = makePose(
        cx = 0.14f,
        cy = 0.48f,
        sw = 0.18f,
        wl = 0.18f to 0.55f,
        wr = 0.08f to 0.55f,
        hipVis = 0.95f,
      )
      val hands = listOf(
        DetectedHand(makeHand(0.18f, 0.55f), "left", 0.99f),
        DetectedHand(makeHand(0.08f, 0.55f), "right", 0.98f),
        DetectedHand(makeHand(0.63f, 0.56f - dy), "left", 0.90f),
        DetectedHand(makeHand(0.37f, 0.56f + dy), "right", 0.89f),
      )

      val sel = tracker.processFrame(listOf(bystander, primary), hands)
      check(sel.hasPrimaryPose, "primary pose missing")
      check(sel.hasLeftHand && sel.hasRightHand, "primary hands missing")
      checkClose(0.63f, sel.leftHand!![0], 1e-5f, "bystander hand rejection")

      staticFrames.add(FeatureExtractor262.extractStaticFrame262(sel))
    }

    val seq = FeatureExtractor262.buildResampledSequence(staticFrames, 30)
    check(seq.size == 30 * 262, "seq size != 7860")

    checkClose(1.0f, seq[258], 1e-5f, "has_l")
    checkClose(1.0f, seq[259], 1e-5f, "has_r")
    checkClose(1.0f, seq[260], 1e-5f, "has_p")
    checkClose(0.95f, seq[261], 1e-5f, "pose_score")

    val row5 = 5 * 262
    checkClose(0.0f, seq[row5 + 126], 1e-4f, "nose_x")
    checkClose(-0.58f, seq[row5 + 127], 1e-4f, "nose_y")
    checkClose(0.0f, seq[row5 + 128], 1e-4f, "nose_z")

    for (idx in 153..158) {
      checkClose(0.0f, seq[row5 + idx], 1e-6f, "cut_hip_$idx")
    }

    // Verify linear resampling keeps smooth non-zero velocity across every step t=1..29
    for (t in 1 until 30) {
      val vy = seq[t * 262 + 160]
      checkClose(-0.011936f, vy, 1e-4f, "smooth_vel_l_y_t$t")
    }
    checkClose(0.0f, seq[row5 + 159], 1e-4f, "vel_l_x")
    checkClose(-0.011936f, seq[row5 + 160], 1e-4f, "vel_l_y")

    val row10 = 10 * 262
    val expectedSemantic10 = floatArrayOf(
      1.015357f, 0.585014f, 0.078116f, 1.228769f, 0.737727f, 0.078116f, 1.0281f, 0.172521f, 0.172522f
    )
    for (i in expectedSemantic10.indices) {
      checkClose(expectedSemantic10[i], seq[row10 + 249 + i], 1e-4f, "semantic_$i")
    }

    var sumAbs = 0.0
    for (v in seq) {
      sumAbs += abs(v.toDouble())
    }
    check(abs(sumAbs - 1556.207434) < 0.01, "sum_abs mismatch: $sumAbs")

    val emptySel = tracker.processFrame(
      poses = emptyList(),
      hands = listOf(DetectedHand(makeHand(0.50f, 0.50f), "left", 0.99f)),
    )
    check(!emptySel.hasPrimaryPose && !emptySel.hasLeftHand && !emptySel.hasRightHand, "isolated hand not rejected")

    // Verify IsotropicSquareCoords keeps physical nose_y/shoulderW identical across 3:4 Portrait and 4:3 Landscape
    val portraitW = 480
    val portraitH = 640
    val rawPortraitPose = makePose(cx = 0.50f, cy = 0.45f, sw = 0.24f)
    // In a 3:4 portrait frame, physical -0.58 * shoulderW_px corresponds to normalized dy = -0.58 * 0.24 * (480/640)
    rawPortraitPose[0 * 4 + 1] = 0.45f - 0.24f * 0.58f * (portraitW.toFloat() / portraitH.toFloat())
    val isoPortraitPose = IsotropicSquareCoords.poseToSquare(rawPortraitPose, portraitW, portraitH)
    val isoTracker = PrimarySignerTracker()
    val portraitSel = isoTracker.processFrame(listOf(isoPortraitPose), emptyList())
    check(portraitSel.hasPrimaryPose, "portrait isotropic pose missing")
    val portraitFeat = FeatureExtractor262.extractStaticFrame262(portraitSel)
    checkClose(-0.58f, portraitFeat[127], 1e-4f, "portrait_isotropic_nose_y")
    checkClose(
      rawPortraitPose[11 * 4],
      IsotropicSquareCoords.xFromSquare(isoPortraitPose[11 * 4], portraitW, portraitH),
      1e-5f,
      "portrait_x_roundtrip",
    )
    checkClose(
      rawPortraitPose[0 * 4 + 1],
      IsotropicSquareCoords.yFromSquare(isoPortraitPose[0 * 4 + 1], portraitW, portraitH),
      1e-5f,
      "portrait_y_roundtrip",
    )

    // Verify solo signer tilted 45-deg / raised hand (drift 0.85 * torsoScale) is accepted when no bystander exists
    val soloTracker = PrimarySignerTracker()
    val soloPose = makePose(
      cx = 0.50f,
      cy = 0.55f,
      sw = 0.14f,
      wl = 0.58f to 0.65f,
      wr = 0.42f to 0.62f,
    )
    val raisedUongHand = DetectedHand(
      landmarks = makeHand(0.42f, 0.62f - 0.85f * 0.14f),
      handedness = "right",
      score = 0.85f,
    )
    val soloSel = soloTracker.processFrame(listOf(soloPose), listOf(raisedUongHand))
    check(soloSel.hasPrimaryPose && soloSel.hasRightHand, "solo tilted raised hand should be accepted")

    // Verify 1-handed phone hold (secondary shoulder partially near frame edge vis=0.24) is accepted solo
    val oneHandPose = makePose(cx = 0.46f, cy = 0.48f, sw = 0.24f)
    oneHandPose[11 * 4 + 3] = 0.24f
    val oneHandTracker = PrimarySignerTracker()
    val oneHandSel = oneHandTracker.processFrame(listOf(oneHandPose), emptyList())
    check(oneHandSel.hasPrimaryPose, "solo 1-handed partial secondary shoulder should be accepted")
  }

  @JvmStatic
  fun main(args: Array<String>) {
    runAll()
    println("KOTLIN_PARITY_PASS sumAbs=1556.2074")
  }
}
