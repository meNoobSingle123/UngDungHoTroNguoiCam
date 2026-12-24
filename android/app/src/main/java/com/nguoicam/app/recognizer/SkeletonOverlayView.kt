package com.nguoicam.app.recognizer

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.view.View

/**
 * Hardware-accelerated native Android Canvas overlay rendering real-time hand skeletons,
 * upper-body pose joints, and 24-point FaceLandmarker expressive contour directly on top
 * of CameraX PreviewView (< 1 ms per frame, zero React Native Bridge / View churn).
 */
class SkeletonOverlayView(context: Context) : View(context) {

  companion object {
    private val HAND_BONE_PAIRS = arrayOf(
      intArrayOf(0, 1), intArrayOf(1, 2), intArrayOf(2, 3), intArrayOf(3, 4),
      intArrayOf(0, 5), intArrayOf(5, 6), intArrayOf(6, 7), intArrayOf(7, 8),
      intArrayOf(0, 9), intArrayOf(9, 10), intArrayOf(10, 11), intArrayOf(11, 12),
      intArrayOf(0, 13), intArrayOf(13, 14), intArrayOf(14, 15), intArrayOf(15, 16),
      intArrayOf(0, 17), intArrayOf(17, 18), intArrayOf(18, 19), intArrayOf(19, 20),
      intArrayOf(5, 9), intArrayOf(9, 13), intArrayOf(13, 17),
    )

    private val FULL_BODY_BONE_PAIRS = arrayOf(
      intArrayOf(7, 8),
      intArrayOf(7, 9), intArrayOf(9, 11),
      intArrayOf(8, 10), intArrayOf(10, 12),
    )

    private val LEGACY_POSE_BONE_PAIRS = arrayOf(
      intArrayOf(1, 2),
      intArrayOf(1, 3), intArrayOf(3, 5),
      intArrayOf(2, 4), intArrayOf(4, 6),
    )

    private val FACE_CONTOUR_PAIRS = arrayOf(
      intArrayOf(0, 1), intArrayOf(1, 2), intArrayOf(2, 3),
      intArrayOf(4, 5), intArrayOf(5, 6), intArrayOf(6, 7),
      intArrayOf(8, 9), intArrayOf(9, 10), intArrayOf(10, 11), intArrayOf(11, 8),
      intArrayOf(12, 13), intArrayOf(13, 14), intArrayOf(14, 15), intArrayOf(15, 12),
      intArrayOf(16, 17), intArrayOf(17, 18), intArrayOf(18, 19), intArrayOf(19, 20),
      intArrayOf(20, 21), intArrayOf(21, 22), intArrayOf(22, 23), intArrayOf(23, 16),
    )
  }

  @Volatile
  private var snapshot: SkeletonSnapshot? = null

  private val density = resources.displayMetrics.density

  private val poseBonePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.argb(98, 255, 255, 255)
    strokeWidth = 2.0f * density
    strokeCap = Paint.Cap.ROUND
    style = Paint.Style.STROKE
  }

  private val poseJointPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.argb(170, 255, 255, 255)
    style = Paint.Style.FILL
  }

  private val leftBonePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.argb(220, 56, 189, 248) // #38BDF8
    strokeWidth = 2.6f * density
    strokeCap = Paint.Cap.ROUND
    style = Paint.Style.STROKE
  }

  private val leftJointPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.rgb(56, 189, 248)
    style = Paint.Style.FILL
  }

  private val rightBonePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.argb(220, 74, 222, 128) // #4ADE80
    strokeWidth = 2.6f * density
    strokeCap = Paint.Cap.ROUND
    style = Paint.Style.STROKE
  }

  private val rightJointPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.rgb(74, 222, 128)
    style = Paint.Style.FILL
  }

  private val wristFillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.WHITE
    style = Paint.Style.FILL
  }

  private val facePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    strokeCap = Paint.Cap.ROUND
    style = Paint.Style.STROKE
  }

  private val mappedX = FloatArray(24)
  private val mappedY = FloatArray(24)
  private val mappedValid = BooleanArray(24)

  init {
    isClickable = false
    isFocusable = false
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    setWillNotDraw(false)
  }

  fun updateSnapshot(next: SkeletonSnapshot?) {
    snapshot = next
    postInvalidateOnAnimation()
  }

  private fun mapPoint(
    normX: Float,
    normY: Float,
    viewW: Float,
    viewH: Float,
    imgW: Int,
    imgH: Int,
    mirrorX: Boolean,
    rotDeg: Int,
    outIdx: Int,
  ): Boolean {
    if (!normX.isFinite() || !normY.isFinite() || viewW <= 0f || viewH <= 0f || imgW <= 0 || imgH <= 0) {
      mappedValid[outIdx] = false
      return false
    }
    var rx = normX
    var ry = normY
    var effW = imgW.toFloat()
    var effH = imgH.toFloat()
    when (rotDeg) {
      90 -> {
        rx = 1f - normY
        ry = normX
        effW = imgH.toFloat()
        effH = imgW.toFloat()
      }
      180 -> {
        rx = 1f - normX
        ry = 1f - normY
      }
      270 -> {
        rx = normY
        ry = 1f - normX
        effW = imgH.toFloat()
        effH = imgW.toFloat()
      }
    }
    val scale = maxOf(viewW / effW, viewH / effH)
    val scaledW = effW * scale
    val scaledH = effH * scale
    val offsetX = (scaledW - viewW) * 0.5f
    val offsetY = (scaledH - viewH) * 0.5f
    val ex = if (mirrorX) 1f - rx else rx
    val px = ex * scaledW - offsetX
    val py = ry * scaledH - offsetY
    if (!px.isFinite() || !py.isFinite()) {
      mappedValid[outIdx] = false
      return false
    }
    mappedX[outIdx] = px
    mappedY[outIdx] = py
    mappedValid[outIdx] = true
    return true
  }

  private fun faceContourColor(expr: String?, isNegation: Boolean): Int = when {
    isNegation -> Color.argb(225, 248, 113, 113)
    expr == "happy" -> Color.argb(225, 74, 222, 128)
    expr == "tense" -> Color.argb(230, 251, 113, 133)
    expr == "question" -> Color.argb(235, 250, 204, 21)
    expr == "surprised" -> Color.argb(230, 56, 189, 248)
    else -> Color.argb(180, 253, 224, 71)
  }

  private fun drawHand(
    canvas: Canvas,
    ptsFlat: FloatArray?,
    viewW: Float,
    viewH: Float,
    imgW: Int,
    imgH: Int,
    mirrorX: Boolean,
    rotDeg: Int,
    bonePaint: Paint,
    jointPaint: Paint,
  ) {
    if (ptsFlat == null || ptsFlat.size < 42) return
    for (i in 0 until 21) {
      mapPoint(ptsFlat[i * 2], ptsFlat[i * 2 + 1], viewW, viewH, imgW, imgH, mirrorX, rotDeg, i)
    }
    for (pair in HAND_BONE_PAIRS) {
      val a = pair[0]
      val b = pair[1]
      if (mappedValid[a] && mappedValid[b]) {
        canvas.drawLine(mappedX[a], mappedY[a], mappedX[b], mappedY[b], bonePaint)
      }
    }
    val wristR = 5.0f * density
    val tipR = 4.0f * density
    val midR = 2.6f * density
    val prevStroke = bonePaint.strokeWidth
    bonePaint.strokeWidth = 1.6f * density
    for (i in 0 until 21) {
      if (!mappedValid[i]) continue
      val cx = mappedX[i]
      val cy = mappedY[i]
      val isTip = i == 4 || i == 8 || i == 12 || i == 16 || i == 20
      when {
        i == 0 -> {
          canvas.drawCircle(cx, cy, wristR, wristFillPaint)
          canvas.drawCircle(cx, cy, wristR, bonePaint)
        }
        isTip -> {
          canvas.drawCircle(cx, cy, tipR, jointPaint)
          canvas.drawCircle(cx, cy, tipR, bonePaint)
        }
        else -> {
          canvas.drawCircle(cx, cy, midR, jointPaint)
        }
      }
    }
    bonePaint.strokeWidth = prevStroke
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val snap = snapshot ?: return
    val vw = width.toFloat()
    val vh = height.toFloat()
    if (vw <= 0f || vh <= 0f) return

    val mirrorX = snap.facing != "back"
    val rotDeg = snap.rotationOffsetDeg
    val imgW = snap.imgWidth
    val imgH = snap.imgHeight

    // 1. Upper-body pose lines & shoulder/elbow/wrist joints (skip face dots to keep face clean)
    val pose = snap.posePoints
    if (pose != null && pose.size >= 21) {
      val isFull = pose.size >= 39
      val count = if (isFull) 13 else 7
      for (i in 0 until count) {
        val vis = pose[i * 3 + 2]
        if (!vis.isFinite() || vis < 0.35f) {
          mappedValid[i] = false
        } else {
          mapPoint(pose[i * 3], pose[i * 3 + 1], vw, vh, imgW, imgH, mirrorX, rotDeg, i)
        }
      }
      val pairs = if (isFull) FULL_BODY_BONE_PAIRS else LEGACY_POSE_BONE_PAIRS
      for (pair in pairs) {
        val a = pair[0]
        val b = pair[1]
        if (mappedValid[a] && mappedValid[b]) {
          canvas.drawLine(mappedX[a], mappedY[a], mappedX[b], mappedY[b], poseBonePaint)
        }
      }
      val jointR = 4.0f * density
      val bodyStart = if (isFull) 7 else 1
      for (i in bodyStart until count) {
        if (mappedValid[i]) {
          canvas.drawCircle(mappedX[i], mappedY[i], jointR, poseJointPaint)
        }
      }
    }

    // 2. Smooth 24-point FaceLandmarker expressive contour
    val face = snap.faceExpression
    val contour = face?.faceContour
    if (contour != null && contour.size >= 48) {
      for (i in 0 until 24) {
        mapPoint(contour[i * 2], contour[i * 2 + 1], vw, vh, imgW, imgH, mirrorX, rotDeg, i)
      }
      facePaint.color = faceContourColor(face.expression, face.isNegation)
      for (pair in FACE_CONTOUR_PAIRS) {
        val a = pair[0]
        val b = pair[1]
        if (mappedValid[a] && mappedValid[b]) {
          val isBrowOrLip = a <= 7 || a >= 16
          facePaint.strokeWidth = (if (isBrowOrLip) 2.0f else 1.4f) * density
          canvas.drawLine(mappedX[a], mappedY[a], mappedX[b], mappedY[b], facePaint)
        }
      }
    }

    // 3. Left & right hand skeletons
    drawHand(canvas, snap.leftHand, vw, vh, imgW, imgH, mirrorX, rotDeg, leftBonePaint, leftJointPaint)
    drawHand(canvas, snap.rightHand, vw, vh, imgW, imgH, mirrorX, rotDeg, rightBonePaint, rightJointPaint)
  }
}
