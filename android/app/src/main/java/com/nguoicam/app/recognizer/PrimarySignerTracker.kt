package com.nguoicam.app.recognizer

import kotlin.math.abs
import kotlin.math.hypot

data class PrimarySignerConfig(
  val numPoses: Int = 3,
  val numHands: Int = 4,
  val minPoseVisibility: Float = 0.35f,
  val minShoulderWidth: Float = 0.08f,
  val centerTargetX: Float = 0.50f,
  val centerTargetY: Float = 0.45f,
  val trackingHysteresisMaxJump: Float = 0.18f,
  val wristMatchRadiusTorsoRatio: Float = 0.55f,
  val minWristVisibility: Float = 0.25f,
  val maxLostFramesBeforeUnlock: Int = 8,
)

data class DetectedHand(
  /** 21 * 3 flattened normalized image coordinates [x, y, z]. */
  val landmarks: FloatArray,
  val handedness: String = "",
  val score: Float = 1.0f,
)

data class PrimaryFrameSelection(
  /** 33 * 4 flattened pose landmarks [x, y, z, visibility], or null when no primary pose found. */
  val poseLandmarks: FloatArray?,
  val poseScore: Float,
  /** 21 * 3 flattened left hand landmarks, or null. */
  val leftHand: FloatArray?,
  /** 21 * 3 flattened right hand landmarks, or null. */
  val rightHand: FloatArray?,
  val shoulderMidX: Float,
  val shoulderMidY: Float,
  val shoulderMidZ: Float,
  val torsoScale: Float,
) {
  val hasPrimaryPose: Boolean get() = poseLandmarks != null
  val hasLeftHand: Boolean get() = leftHand != null
  val hasRightHand: Boolean get() = rightHand != null
}

/**
 * 1:1 Kotlin port of `ml/src/primary_signer.py` (`PrimarySignerTracker`).
 * Prevents bystanders or edge silhouettes from hijacking central signer hands.
 */
class PrimarySignerTracker(
  private val cfg: PrimarySignerConfig = PrimarySignerConfig(),
) {
  companion object {
    const val POSE_LEFT_SHOULDER = 11
    const val POSE_RIGHT_SHOULDER = 12
    const val POSE_LEFT_WRIST = 15
    const val POSE_RIGHT_WRIST = 16
  }

  private var prevAnchorX: Float? = null
  private var prevAnchorY: Float? = null
  private var lostFrames: Int = 0

  fun reset() {
    prevAnchorX = null
    prevAnchorY = null
    lostFrames = 0
  }

  private data class ScoredPose(
    val score: Double,
    val midX: Float,
    val midY: Float,
    val midZ: Float,
    val torsoScale: Float,
  )

  private fun computePoseReference(pose4: FloatArray): ScoredPose? {
    val lOff = POSE_LEFT_SHOULDER * 4
    val rOff = POSE_RIGHT_SHOULDER * 4
    val lVis = pose4[lOff + 3]
    val rVis = pose4[rOff + 3]
    if (lVis < cfg.minPoseVisibility || rVis < cfg.minPoseVisibility) {
      return null
    }

    val midX = (pose4[lOff] + pose4[rOff]) * 0.5f
    val midY = (pose4[lOff + 1] + pose4[rOff + 1]) * 0.5f
    val midZ = (pose4[lOff + 2] + pose4[rOff + 2]) * 0.5f
    val shoulderW = hypot((pose4[lOff] - pose4[rOff]).toDouble(), (pose4[lOff + 1] - pose4[rOff + 1]).toDouble())
    if (shoulderW < cfg.minShoulderWidth) {
      return null
    }

    val torsoScale = maxOf(shoulderW.toFloat(), 0.08f)
    val centerDist = hypot((midX - cfg.centerTargetX).toDouble(), (midY - cfg.centerTargetY).toDouble())
    var score = minOf(shoulderW, 0.45) * 1.5 - centerDist * 2.2 + 0.25 * minOf(lVis, rVis).toDouble()

    val px = prevAnchorX
    val py = prevAnchorY
    if (px != null && py != null) {
      val jump = hypot((midX - px).toDouble(), (midY - py).toDouble())
      if (jump <= cfg.trackingHysteresisMaxJump) {
        score += 0.75 * (1.0 - jump / cfg.trackingHysteresisMaxJump)
      } else if (jump > 0.35) {
        score -= 0.40
      }
    }

    return ScoredPose(score = score, midX = midX, midY = midY, midZ = midZ, torsoScale = torsoScale)
  }

  private fun minOtherPoseWristDistance(wx: Float, wy: Float, otherPoses: List<FloatArray>): Double {
    var best = 1e9
    for (op in otherPoses) {
      for (idx in intArrayOf(POSE_LEFT_WRIST, POSE_RIGHT_WRIST)) {
        val off = idx * 4
        if (op[off + 3] >= cfg.minWristVisibility) {
          val d = hypot((wx - op[off]).toDouble(), (wy - op[off + 1]).toDouble())
          if (d < best) {
            best = d
          }
        }
      }
    }
    return best
  }

  fun processFrame(
    poses: List<FloatArray>,
    hands: List<DetectedHand>,
  ): PrimaryFrameSelection {
    var bestScore = -1e9
    var bestPose: FloatArray? = null
    var bestScored: ScoredPose? = null
    val validPoses = ArrayList<FloatArray>(poses.size)

    for (pose in poses) {
      if (pose.size != 33 * 4) continue
      val scored = computePoseReference(pose) ?: continue
      validPoses.add(pose)
      if (scored.score > bestScore) {
        bestScore = scored.score
        bestPose = pose
        bestScored = scored
      }
    }

    if (bestPose == null || bestScored == null) {
      lostFrames += 1
      if (lostFrames >= cfg.maxLostFramesBeforeUnlock) {
        prevAnchorX = null
        prevAnchorY = null
      }
      return PrimaryFrameSelection(
        poseLandmarks = null,
        poseScore = 0.0f,
        leftHand = null,
        rightHand = null,
        shoulderMidX = 0f,
        shoulderMidY = 0f,
        shoulderMidZ = 0f,
        torsoScale = 0.2f,
      )
    }

    lostFrames = 0
    prevAnchorX = bestScored.midX
    prevAnchorY = bestScored.midY

    val lShVis = bestPose[POSE_LEFT_SHOULDER * 4 + 3]
    val rShVis = bestPose[POSE_RIGHT_SHOULDER * 4 + 3]
    val poseConf = ((lShVis + rShVis) * 0.5f).coerceIn(0.0f, 1.0f)

    val otherPoses = validPoses.filter { it !== bestPose }
    val lWristOff = POSE_LEFT_WRIST * 4
    val rWristOff = POSE_RIGHT_WRIST * 4
    val lOk = bestPose[lWristOff + 3] >= cfg.minWristVisibility
    val rOk = bestPose[rWristOff + 3] >= cfg.minWristVisibility
    val torsoScale = bestScored.torsoScale
    val maxWristDist = cfg.wristMatchRadiusTorsoRatio.toDouble() * torsoScale

    val cy = bestScored.midY + 0.15f * torsoScale
    val halfBox = 1.45f * torsoScale
    val roiXMin = maxOf(0.0f, bestScored.midX - halfBox)
    val roiYMin = maxOf(0.0f, cy - halfBox * 0.9f)
    val roiXMax = minOf(1.0f, bestScored.midX + halfBox)
    val roiYMax = minOf(1.0f, cy + halfBox * 1.1f)

    var bestLeftDist = Double.POSITIVE_INFINITY
    var bestLeftHand: FloatArray? = null
    var bestRightDist = Double.POSITIVE_INFINITY
    var bestRightHand: FloatArray? = null

    for (hand in hands) {
      val lms = hand.landmarks
      if (lms.size != 21 * 3) continue
      val wx = lms[0]
      val wy = lms[1]

      if (wx < roiXMin || wx > roiXMax || wy < roiYMin || wy > roiYMax) {
        continue
      }

      val dLeft = if (lOk) {
        hypot((wx - bestPose[lWristOff]).toDouble(), (wy - bestPose[lWristOff + 1]).toDouble())
      } else {
        1e9
      }
      val dRight = if (rOk) {
        hypot((wx - bestPose[rWristOff]).toDouble(), (wy - bestPose[rWristOff + 1]).toDouble())
      } else {
        1e9
      }
      val minPrimaryD = minOf(dLeft, dRight)

      if (otherPoses.isNotEmpty()) {
        val dOther = minOtherPoseWristDistance(wx, wy, otherPoses)
        if (dOther < minPrimaryD * 0.90) {
          continue
        }
      }

      val hl = hand.handedness.trim().lowercase()
      val targetSide: String
      val distScore: Double
      if (lOk || rOk) {
        if (minPrimaryD > maxWristDist) {
          continue
        }
        var chosen = if (dLeft <= dRight) "left" else "right"
        if (abs(dLeft - dRight) < 0.15 * torsoScale && (hl == "left" || hl == "right")) {
          chosen = hl
        }
        targetSide = chosen
        distScore = if (targetSide == "left") dLeft else dRight
      } else {
        val dMid = hypot((wx - bestScored.midX).toDouble(), (wy - bestScored.midY).toDouble())
        if (dMid > 1.25 * torsoScale) {
          continue
        }
        targetSide = if (hl == "left" || hl == "right") {
          hl
        } else {
          if (wx >= bestScored.midX) "left" else "right"
        }
        distScore = dMid
      }

      if (targetSide == "left") {
        if (distScore < bestLeftDist) {
          bestLeftDist = distScore
          bestLeftHand = lms
        }
      } else {
        if (distScore < bestRightDist) {
          bestRightDist = distScore
          bestRightHand = lms
        }
      }
    }

    return PrimaryFrameSelection(
      poseLandmarks = bestPose,
      poseScore = poseConf,
      leftHand = bestLeftHand,
      rightHand = bestRightHand,
      shoulderMidX = bestScored.midX,
      shoulderMidY = bestScored.midY,
      shoulderMidZ = bestScored.midZ,
      torsoScale = torsoScale,
    )
  }
}
