package com.nguoicam.app.sign

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.view.View
import com.google.mediapipe.tasks.components.containers.NormalizedLandmark
import kotlin.math.max

/**
 * Draws detected MediaPipe 21-point hand skeletons and optional upper-body pose bones over CameraX PreviewView.
 */
class HandOverlayView(context: Context) : View(context) {
    companion object {
        private val HAND_CONNECTIONS = arrayOf(
            0 to 1, 1 to 2, 2 to 3, 3 to 4,
            0 to 5, 5 to 6, 6 to 7, 7 to 8,
            5 to 9, 9 to 10, 10 to 11, 11 to 12,
            9 to 13, 13 to 14, 14 to 15, 15 to 16,
            13 to 17, 17 to 18, 18 to 19, 19 to 20,
            0 to 17
        )

        private val POSE_UPPER_CONNECTIONS = arrayOf(
            11 to 12, 11 to 13, 13 to 15,
            12 to 14, 14 to 16, 11 to 23, 12 to 24
        )
    }

    private var hands: List<List<NormalizedLandmark>> = emptyList()
    private var pose: List<NormalizedLandmark> = emptyList()
    private var imageWidth = 1
    private var imageHeight = 1

    private val handLinePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#38BDF8")
        strokeWidth = 5f
        style = Paint.Style.STROKE
    }

    private val poseLinePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#34D399")
        strokeWidth = 4f
        style = Paint.Style.STROKE
    }

    private val jointPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#F59E0B")
        style = Paint.Style.FILL
    }

    fun updateLandmarks(
        newHands: List<List<NormalizedLandmark>>,
        srcWidth: Int,
        srcHeight: Int,
        newPose: List<NormalizedLandmark> = emptyList()
    ) {
        hands = newHands
        pose = newPose
        imageWidth = max(srcWidth, 1)
        imageHeight = max(srcHeight, 1)
        postInvalidate()
    }

    fun clear() {
        hands = emptyList()
        pose = emptyList()
        postInvalidate()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        if ((hands.isEmpty() && pose.isEmpty()) || width == 0 || height == 0) return

        val scale = max(width.toFloat() / imageWidth, height.toFloat() / imageHeight)
        val scaledW = imageWidth * scale
        val scaledH = imageHeight * scale
        val offsetX = (width - scaledW) / 2f
        val offsetY = (height - scaledH) / 2f

        if (pose.size >= 25) {
            for ((s, e) in POSE_UPPER_CONNECTIONS) {
                val p1 = pose[s]
                val p2 = pose[e]
                if (p1.visibility().orElse(1f) > 0.3f && p2.visibility().orElse(1f) > 0.3f) {
                    canvas.drawLine(
                        p1.x() * scaledW + offsetX,
                        p1.y() * scaledH + offsetY,
                        p2.x() * scaledW + offsetX,
                        p2.y() * scaledH + offsetY,
                        poseLinePaint
                    )
                }
            }
        }

        for (hand in hands) {
            if (hand.size < 21) continue

            for ((startIdx, endIdx) in HAND_CONNECTIONS) {
                val p1 = hand[startIdx]
                val p2 = hand[endIdx]
                canvas.drawLine(
                    p1.x() * scaledW + offsetX,
                    p1.y() * scaledH + offsetY,
                    p2.x() * scaledW + offsetX,
                    p2.y() * scaledH + offsetY,
                    handLinePaint
                )
            }

            for (lm in hand) {
                canvas.drawCircle(
                    lm.x() * scaledW + offsetX,
                    lm.y() * scaledH + offsetY,
                    7f,
                    jointPaint
                )
            }
        }
    }
}
