package com.nguoicam.app.recognizer

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.view.MotionEvent
import android.view.View
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.annotations.ReactProp

/**
 * Hardware-accelerated native Android freehand drawing canvas for deaf/mute users.
 * Zero JS-bridge overhead while dragging: smooth quadratic Bezier strokes at 60 FPS,
 * supporting ink colors, stroke width, undo, and clear cleanly offline.
 */
class SketchpadView(context: Context) : View(context) {
  private data class Stroke(
    val path: Path,
    val color: Int,
    val widthPx: Float,
    val isDot: Boolean,
    val dotX: Float = 0f,
    val dotY: Float = 0f,
  )

  private val strokes = ArrayList<Stroke>(32)
  private var activePath: Path? = null
  private var lastX = 0f
  private var lastY = 0f
  private var moved = false

  private var currentColor: Int = Color.parseColor("#0F172A")
  private var currentWidthPx: Float = 9f
  private var bgColor: Int = Color.WHITE
  private var lastUndoToken = 0
  private var lastClearToken = 0

  private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.DITHER_FLAG).apply {
    style = Paint.Style.STROKE
    strokeJoin = Paint.Join.ROUND
    strokeCap = Paint.Cap.ROUND
  }

  private val dotPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.FILL
  }

  init {
    isClickable = true
    isFocusable = true
  }

  fun setStrokeColorHex(hex: String?) {
    if (hex.isNullOrBlank()) return
    try {
      currentColor = Color.parseColor(hex)
    } catch (_: Throwable) {
      // Ignore malformed color strings safely
    }
  }

  fun setCanvasBgHex(hex: String?) {
    if (hex.isNullOrBlank()) return
    try {
      bgColor = Color.parseColor(hex)
      invalidate()
    } catch (_: Throwable) {
      // Ignore malformed color strings safely
    }
  }

  fun setStrokeWidthDp(widthDp: Float) {
    val density = resources.displayMetrics.density.coerceAtLeast(1f)
    currentWidthPx = (widthDp.coerceIn(2f, 24f)) * density
  }

  fun applyUndoToken(token: Int) {
    if (token != lastUndoToken) {
      lastUndoToken = token
      if (strokes.isNotEmpty()) {
        strokes.removeAt(strokes.size - 1)
        invalidate()
      }
    }
  }

  fun applyClearToken(token: Int) {
    if (token != lastClearToken) {
      lastClearToken = token
      strokes.clear()
      activePath = null
      invalidate()
    }
  }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    val x = event.x
    val y = event.y
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        parent?.requestDisallowInterceptTouchEvent(true)
        val p = Path()
        p.moveTo(x, y)
        activePath = p
        lastX = x
        lastY = y
        moved = false
        invalidate()
        return true
      }
      MotionEvent.ACTION_MOVE -> {
        val p = activePath ?: return true
        val dx = kotlin.math.abs(x - lastX)
        val dy = kotlin.math.abs(y - lastY)
        if (dx >= 1.5f || dy >= 1.5f) {
          moved = true
          val midX = (lastX + x) * 0.5f
          val midY = (lastY + y) * 0.5f
          p.quadTo(lastX, lastY, midX, midY)
          lastX = x
          lastY = y
          invalidate()
        }
        return true
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
        parent?.requestDisallowInterceptTouchEvent(false)
        val p = activePath
        if (p != null) {
          if (moved) {
            p.lineTo(x, y)
            strokes.add(Stroke(p, currentColor, currentWidthPx, isDot = false))
          } else {
            strokes.add(Stroke(p, currentColor, currentWidthPx, isDot = true, dotX = x, dotY = y))
          }
          activePath = null
          invalidate()
        }
        return true
      }
    }
    return super.onTouchEvent(event)
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    canvas.drawColor(bgColor)

    for (i in 0 until strokes.size) {
      val s = strokes[i]
      if (s.isDot) {
        dotPaint.color = s.color
        canvas.drawCircle(s.dotX, s.dotY, s.widthPx * 0.55f, dotPaint)
      } else {
        paint.color = s.color
        paint.strokeWidth = s.widthPx
        canvas.drawPath(s.path, paint)
      }
    }

    val active = activePath
    if (active != null) {
      paint.color = currentColor
      paint.strokeWidth = currentWidthPx
      canvas.drawPath(active, paint)
    }
  }
}

class SketchpadViewManager : SimpleViewManager<SketchpadView>() {
  override fun getName(): String = "HandTalkSketchpadView"

  override fun createViewInstance(reactContext: ThemedReactContext): SketchpadView {
    return SketchpadView(reactContext)
  }

  @ReactProp(name = "strokeColor")
  fun setStrokeColor(view: SketchpadView, color: String?) {
    view.setStrokeColorHex(color)
  }

  @ReactProp(name = "canvasBgColor")
  fun setCanvasBgColor(view: SketchpadView, color: String?) {
    view.setCanvasBgHex(color)
  }

  @ReactProp(name = "strokeWidth", defaultFloat = 4.5f)
  fun setStrokeWidth(view: SketchpadView, width: Float) {
    view.setStrokeWidthDp(width)
  }

  @ReactProp(name = "undoToken", defaultInt = 0)
  fun setUndoToken(view: SketchpadView, token: Int) {
    view.applyUndoToken(token)
  }

  @ReactProp(name = "clearToken", defaultInt = 0)
  fun setClearToken(view: SketchpadView, token: Int) {
    view.applyClearToken(token)
  }
}
