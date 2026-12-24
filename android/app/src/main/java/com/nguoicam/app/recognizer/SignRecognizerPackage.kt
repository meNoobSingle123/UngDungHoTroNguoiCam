package com.nguoicam.app.recognizer

import android.content.pm.ActivityInfo
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.camera.view.PreviewView
import androidx.lifecycle.LifecycleOwner
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.annotations.ReactProp

class SignRecognizerModule(
  private val reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext), RecognizerListener, LifecycleEventListener {

  override fun getName(): String = "HandTalkRecognizer"

  private var activeListenerCount = 0

  init {
    reactContext.addLifecycleEventListener(this)
  }

  override fun onFrameLogits(logits: FloatArray, tMs: Long, fps: Double, handPresent: Boolean) {
    if (!reactContext.hasActiveReactInstance()) return
    val map = Arguments.createMap()
    val arr = Arguments.createArray()
    for (v in logits) {
      arr.pushDouble(if (v.isFinite()) v.toDouble() else 0.0)
    }
    map.putArray("logits", arr)
    map.putDouble("tMs", tMs.toDouble())
    map.putDouble("fps", if (fps.isFinite()) fps else 0.0)
    map.putBoolean("handPresent", handPresent)
    reactContext
      .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit("HandTalkRecognizerLogits", map)
  }

  override fun onSkeletonUpdate(snapshot: SkeletonSnapshot) {
    if (!reactContext.hasActiveReactInstance()) return
    val map = Arguments.createMap()
    map.putString("facing", snapshot.facing)
    map.putInt("imgWidth", snapshot.imgWidth)
    map.putInt("imgHeight", snapshot.imgHeight)
    map.putDouble("meanLuma", if (snapshot.meanLuma.isFinite()) snapshot.meanLuma else 128.0)
    map.putInt("rotationOffsetDeg", snapshot.rotationOffsetDeg)

    fun toDoubleArray(src: FloatArray?) = Arguments.createArray().also { out ->
      if (src != null) {
        for (v in src) out.pushDouble(if (v.isFinite()) v.toDouble() else 0.0)
      }
    }

    if (snapshot.leftHand != null) {
      map.putArray("leftHand", toDoubleArray(snapshot.leftHand))
    }
    if (snapshot.rightHand != null) {
      map.putArray("rightHand", toDoubleArray(snapshot.rightHand))
    }
    if (snapshot.posePoints != null) {
      map.putArray("posePoints", toDoubleArray(snapshot.posePoints))
    }
    val face = snapshot.faceExpression
    if (face != null) {
      map.putString("faceExpression", face.expression)
      map.putDouble("faceConfidence", if (face.confidence.isFinite()) face.confidence.toDouble() else 0.0)
      map.putBoolean("faceIsQuestion", face.isQuestion)
      map.putBoolean("faceIsNegation", face.isNegation)
      if (face.faceContour != null) {
        map.putArray("faceContour", toDoubleArray(face.faceContour))
      }
    }

    reactContext
      .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit("HandTalkRecognizerSkeleton", map)
  }

  override fun onError(message: String) {
    if (!reactContext.hasActiveReactInstance()) return
    val map = Arguments.createMap()
    map.putString("message", message)
    reactContext
      .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit("HandTalkRecognizerError", map)
  }

  @ReactMethod
  fun addListener(eventName: String) {
    activeListenerCount += 1
  }

  @ReactMethod
  fun removeListeners(count: Int) {
    activeListenerCount = maxOf(0, activeListenerCount - count)
  }

  @ReactMethod
  fun startCameraAndModel(facing: String, windowMs: Int, promise: Promise) {
    SignRecognizerRuntime.setListener(this)
    SignRecognizerRuntime.start(
      context = reactContext,
      facing = facing,
      requestedWindowMs = windowMs,
      onStarted = { promise.resolve(null) },
      onFailure = { msg -> promise.reject("E_START_RECOGNIZER", msg) },
    )
  }

  @ReactMethod
  fun stopCameraAndModel(promise: Promise) {
    SignRecognizerRuntime.stop {
      promise.resolve(null)
    }
  }

  @ReactMethod
  fun resetInferenceWindow() {
    SignRecognizerRuntime.clearInferenceWindow()
  }

  @ReactMethod
  fun warmUpModels() {
    SignRecognizerRuntime.warmUpModels(reactContext)
  }

  @ReactMethod
  fun setCameraOrientationUnlocked(unlocked: Boolean) {
    val activity = reactContext.currentActivity ?: return
    activity.runOnUiThread {
      try {
        activity.requestedOrientation = if (unlocked) {
          ActivityInfo.SCREEN_ORIENTATION_SENSOR
        } else {
          ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        }
      } catch (_: Throwable) {
      }
    }
  }

  /** Verifies LiteRT inference matches an expected 30x262 golden input & logits array. */
  @ReactMethod
  fun verifyGoldenSample(framesIn: ReadableArray, promise: Promise) {
    try {
      val steps = framesIn.size()
      if (steps != FeatureExtractor262.WINDOW_STEPS) {
        promise.reject("E_GOLDEN_SHAPE", "Expected 30 steps, got $steps")
        return
      }
      val flat = FloatArray(FeatureExtractor262.WINDOW_STEPS * FeatureExtractor262.FEATURE_DIM)
      for (t in 0 until steps) {
        val row = framesIn.getArray(t)
        if (row == null || row.size() != FeatureExtractor262.FEATURE_DIM) {
          promise.reject("E_GOLDEN_SHAPE", "Step $t feature dim != ${FeatureExtractor262.FEATURE_DIM}")
          return
        }
        val base = t * FeatureExtractor262.FEATURE_DIM
        for (f in 0 until FeatureExtractor262.FEATURE_DIM) {
          flat[base + f] = row.getDouble(f).toFloat()
        }
      }
      val logits = SignRecognizerRuntime.verifyGoldenSample(reactContext, flat)
      val out = Arguments.createArray()
      for (v in logits) {
        out.pushDouble(v.toDouble())
      }
      promise.resolve(out)
    } catch (t: Throwable) {
      promise.reject("E_GOLDEN_RUN", t.message ?: t.javaClass.simpleName, t)
    }
  }

  override fun onHostResume() {
    SignRecognizerRuntime.onHostResume()
  }

  override fun onHostPause() {
    SignRecognizerRuntime.onHostPause()
  }

  override fun onHostDestroy() {
    SignRecognizerRuntime.releaseOnDestroy()
    SignRecognizerRuntime.setListener(null)
  }
}

/**
 * Container FrameLayout matching ExpoCameraView's RN Fabric layout handling so TextureView-backed
 * CameraX PreviewView measures and renders reliably inside React Native Views and Modals.
 */
class SignCameraPreviewHost(
  private val themedContext: ThemedReactContext,
) : FrameLayout(themedContext) {
  val previewView: PreviewView = PreviewView(themedContext).apply {
    elevation = 0f
    implementationMode = PreviewView.ImplementationMode.COMPATIBLE
    scaleType = PreviewView.ScaleType.FILL_CENTER
  }

  val skeletonView: SkeletonOverlayView = SkeletonOverlayView(themedContext).apply {
    elevation = 2f
  }

  private var facing: String = "front"
  private var isActive: Boolean = false
  private var lastWidth: Int = 0
  private var lastHeight: Int = 0

  private val measureAndLayoutRunnable = Runnable {
    if (width > 0 && height > 0) {
      measure(
        MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY),
        MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY),
      )
      layout(left, top, right, bottom)
    }
  }

  init {
    previewView.setOnHierarchyChangeListener(object : OnHierarchyChangeListener {
      override fun onChildViewRemoved(parent: View?, child: View?) = Unit
      override fun onChildViewAdded(parent: View?, child: View?) {
        parent?.measure(
          MeasureSpec.makeMeasureSpec(measuredWidth, MeasureSpec.EXACTLY),
          MeasureSpec.makeMeasureSpec(measuredHeight, MeasureSpec.EXACTLY),
        )
        parent?.layout(0, 0, parent.measuredWidth, parent.measuredHeight)
      }
    })
    addView(
      previewView,
      ViewGroup.LayoutParams(
        LayoutParams.MATCH_PARENT,
        LayoutParams.MATCH_PARENT,
      ),
    )
    addView(
      skeletonView,
      ViewGroup.LayoutParams(
        LayoutParams.MATCH_PARENT,
        LayoutParams.MATCH_PARENT,
      ),
    )
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    measureChild(previewView, widthMeasureSpec, heightMeasureSpec)
    measureChild(skeletonView, widthMeasureSpec, heightMeasureSpec)
    setMeasuredDimension(
      ViewGroup.resolveSize(previewView.measuredWidth, widthMeasureSpec),
      ViewGroup.resolveSize(previewView.measuredHeight, heightMeasureSpec),
    )
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    val w = right - left
    val h = bottom - top
    if (w != lastWidth || h != lastHeight || changed) {
      val wSpec = MeasureSpec.makeMeasureSpec(w, MeasureSpec.EXACTLY)
      val hSpec = MeasureSpec.makeMeasureSpec(h, MeasureSpec.EXACTLY)
      previewView.measure(wSpec, hSpec)
      previewView.layout(0, 0, w, h)
      skeletonView.measure(wSpec, hSpec)
      skeletonView.layout(0, 0, w, h)
      lastWidth = w
      lastHeight = h
    }
  }

  override fun requestLayout() {
    super.requestLayout()
    post(measureAndLayoutRunnable)
  }

  fun setFacing(value: String) {
    val normalized = if (value == "back") "back" else "front"
    if (facing != normalized) {
      facing = normalized
      syncRuntimeAttachment()
    }
  }

  fun setActive(active: Boolean) {
    if (isActive != active) {
      isActive = active
      syncRuntimeAttachment()
    }
  }

  private fun syncRuntimeAttachment() {
    if (!isAttachedToWindow || !isActive) {
      skeletonView.updateSnapshot(null)
      SignRecognizerRuntime.attachPreviewView(themedContext, null, null, facing, false, null)
      return
    }
    val owner = themedContext.currentActivity as? LifecycleOwner
    SignRecognizerRuntime.attachPreviewView(themedContext, previewView, owner, facing, true, skeletonView)
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    syncRuntimeAttachment()
    post(measureAndLayoutRunnable)
  }

  override fun onDetachedFromWindow() {
    removeCallbacks(measureAndLayoutRunnable)
    skeletonView.updateSnapshot(null)
    SignRecognizerRuntime.attachPreviewView(themedContext, null, null, facing, false, null)
    super.onDetachedFromWindow()
  }
}

class SignCameraPreviewManager : SimpleViewManager<SignCameraPreviewHost>() {
  override fun getName(): String = "HandTalkCameraPreview"

  override fun createViewInstance(reactContext: ThemedReactContext): SignCameraPreviewHost {
    return SignCameraPreviewHost(reactContext)
  }

  @ReactProp(name = "facing")
  fun setFacing(view: SignCameraPreviewHost, facing: String?) {
    view.setFacing(facing ?: "front")
  }

  @ReactProp(name = "active", defaultBoolean = false)
  fun setActive(view: SignCameraPreviewHost, active: Boolean) {
    view.setActive(active)
  }
}

class SignRecognizerPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> {
    return listOf(SignRecognizerModule(reactContext))
  }

  override fun createViewManagers(
    reactContext: ReactApplicationContext,
  ): List<com.facebook.react.uimanager.ViewManager<*, *>> {
    return listOf(SignCameraPreviewManager(), SketchpadViewManager())
  }
}
