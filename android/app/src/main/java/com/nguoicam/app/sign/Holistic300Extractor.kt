package com.nguoicam.app.sign

import com.google.mediapipe.tasks.components.containers.NormalizedLandmark
import com.google.mediapipe.tasks.vision.handlandmarker.HandLandmarkerResult
import com.google.mediapipe.tasks.vision.poselandmarker.PoseLandmarkerResult
import kotlin.math.max
import kotlin.math.min

/**
 * Exact 300-dim feature extractor matching `VSL_Continuous_Sign_Language_Training.ipynb` (`process_sample`):
 * - 33 Pose + 21 Left Hand + 21 Right Hand = 75 points * (x, y, z) = 225 coords
 * - + 75 confidences (33 pose visibility + 21 left hand score + 21 right hand score) = 300 floats
 */
class Holistic300Extractor {
    companion object {
        const val FEATURE_SIZE = 300
        private const val MAX_LIVE_FRAMES = 75 // ~5 seconds at 15 FPS
        private const val MIN_DECODE_FRAMES = 16
        private const val MAX_MISSING_HAND_STREAK = 8
    }

    private val liveFrames = ArrayDeque<FloatArray>(MAX_LIVE_FRAMES)
    private var missingHandStreak = 0
    private var framesSinceLastDecode = 0

    fun extractFrame(
        poseResult: PoseLandmarkerResult?,
        handResult: HandLandmarkerResult?
    ): Pair<FloatArray, Boolean> {
        val out = FloatArray(FEATURE_SIZE)
        val confOffset = 225

        // 1. Pose (33 points)
        val poseLandmarks = poseResult?.landmarks()?.firstOrNull()
        if (poseLandmarks != null && poseLandmarks.size >= 33) {
            for (i in 0 until 33) {
                val lm = poseLandmarks[i]
                val vis = clip01(lm.visibility().orElse(1.0f))
                if (vis > 0f && lm.x().isFinite() && lm.y().isFinite() && lm.z().isFinite()) {
                    val base = i * 3
                    out[base] = lm.x()
                    out[base + 1] = lm.y()
                    out[base + 2] = lm.z()
                    out[confOffset + i] = vis
                }
            }
        }

        // 2. Left & Right Hands (21 points each)
        var hasHand = false
        val hands = handResult?.landmarks().orEmpty()
        val handednesses = handResult?.handednesses().orEmpty()

        var leftHand: List<NormalizedLandmark>? = null
        var leftScore = 0f
        var rightHand: List<NormalizedLandmark>? = null
        var rightScore = 0f

        for (hIdx in hands.indices) {
            val lms = hands[hIdx]
            if (lms.size < 21) continue
            hasHand = true
            val cat = handednesses.getOrNull(hIdx)?.firstOrNull()
            val name = cat?.categoryName()?.lowercase().orEmpty()
            val score = clip01(cat?.score() ?: 0.9f)

            if (name == "left" && leftHand == null) {
                leftHand = lms
                leftScore = score
            } else if (name == "right" && rightHand == null) {
                rightHand = lms
                rightScore = score
            } else if (leftHand == null) {
                leftHand = lms
                leftScore = score
            } else if (rightHand == null) {
                rightHand = lms
                rightScore = score
            }
        }

        if (leftHand != null && leftScore > 0f) {
            writeHand(out, pointStartIdx = 33, landmarks = leftHand, score = leftScore)
        }
        if (rightHand != null && rightScore > 0f) {
            writeHand(out, pointStartIdx = 54, landmarks = rightHand, score = rightScore)
        }

        return out to hasHand
    }

    private fun writeHand(
        out: FloatArray,
        pointStartIdx: Int,
        landmarks: List<NormalizedLandmark>,
        score: Float
    ) {
        val confOffset = 225
        for (i in 0 until 21) {
            val lm = landmarks[i]
            if (lm.x().isFinite() && lm.y().isFinite() && lm.z().isFinite()) {
                val pIdx = pointStartIdx + i
                val base = pIdx * 3
                out[base] = lm.x()
                out[base + 1] = lm.y()
                out[base + 2] = lm.z()
                out[confOffset + pIdx] = score
            }
        }
    }

    @Synchronized
    fun resetLive() {
        liveFrames.clear()
        missingHandStreak = 0
        framesSinceLastDecode = 0
    }

    @Synchronized
    fun pushLiveAndMaybeGetSequence(
        poseResult: PoseLandmarkerResult?,
        handResult: HandLandmarkerResult?
    ): List<FloatArray>? {
        val (feat, hasHand) = extractFrame(poseResult, handResult)
        if (!hasHand) {
            missingHandStreak += 1
            if (missingHandStreak >= MAX_MISSING_HAND_STREAK) {
                liveFrames.clear()
                framesSinceLastDecode = 0
            }
            return null
        }

        missingHandStreak = 0
        if (liveFrames.size >= MAX_LIVE_FRAMES) {
            liveFrames.removeFirst()
        }
        liveFrames.addLast(feat)
        framesSinceLastDecode += 1

        if (liveFrames.size < MIN_DECODE_FRAMES || framesSinceLastDecode < 8) {
            return null
        }

        framesSinceLastDecode = 0
        return liveFrames.toList()
    }

    private fun clip01(v: Float): Float {
        if (!v.isFinite()) return 0f
        return min(max(v, 0f), 1f)
    }
}
