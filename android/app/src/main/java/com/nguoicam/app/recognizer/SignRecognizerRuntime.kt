package com.nguoicam.app.recognizer

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.content.res.AssetManager
import android.graphics.Bitmap
import android.graphics.Matrix
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.util.Size
import android.view.OrientationEventListener
import android.view.Surface
import android.view.WindowManager
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleOwner
import com.google.mediapipe.framework.image.BitmapImageBuilder
import com.google.mediapipe.tasks.core.BaseOptions
import com.google.mediapipe.tasks.core.Delegate
import com.google.mediapipe.tasks.vision.core.RunningMode
import com.google.mediapipe.tasks.vision.handlandmarker.HandLandmarker
import com.google.mediapipe.tasks.vision.poselandmarker.PoseLandmarker
import org.json.JSONArray
import org.json.JSONObject
import org.tensorflow.lite.Interpreter
import java.io.FileInputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.MappedByteBuffer
import java.nio.channels.FileChannel
import java.util.ArrayDeque
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

data class SkeletonSnapshot(
  val facing: String,
  val imgWidth: Int,
  val imgHeight: Int,
  val meanLuma: Double,
  val rotationOffsetDeg: Int,
  val leftHand: FloatArray?,
  val rightHand: FloatArray?,
  val posePoints: FloatArray?,
  val faceExpression: FaceExpressionSnapshot? = null,
)

interface RecognizerListener {
  fun onFrameLogits(logits: FloatArray, tMs: Long, fps: Double, handPresent: Boolean)
  fun onSkeletonUpdate(snapshot: SkeletonSnapshot)
  fun onError(message: String)
}

private data class TimedStaticFrame(
  val tMs: Long,
  val features: FloatArray,
)

/**
 * Coordinates CameraX PreviewView + in-memory ImageAnalysis + MediaPipe Landmarkers + LiteRT Interpreter.
 * Supports Portrait and Landscape camera orientations via OrientationEventListener.
 * Frames remain strictly in RAM and are never persisted or transmitted.
 */
object SignRecognizerRuntime {
  private const val TAG = "HandTalkRecognizer"
  private const val MODEL_PATH = "recognizer-bundle/model.tflite"
  private const val LABELS_PATH = "recognizer-bundle/labels.json"
  private const val META_PATH = "recognizer-bundle/meta.json"
  private const val HAND_TASK_PATH = "mediapipe/hand_landmarker.task"
  private const val POSE_TASK_PATH = "mediapipe/pose_landmarker_lite.task"

  private const val STEPS = FeatureExtractor262.WINDOW_STEPS
  private const val FEATURE_DIM = FeatureExtractor262.FEATURE_DIM
  private const val MIN_VALID_WINDOW_FRAMES = 3
  private val WINDOW_SCALES_MS = longArrayOf(950L, 1700L, 2500L, 3300L)
  private const val MAX_WINDOW_MS = 3500L
  private const val STRONG_WINDOW_EARLY_ACCEPT = 0.88
  private const val POST_LOCK_TAIL_DISCARD_MS = 220L
  private const val MIN_WINDOW_WRIST_SPAN = 0.05f
  private const val MIN_WINDOW_SPREAD_SPAN = 0.04f
  private const val IDLE_HAND_MIN_Y = 0.62f
  private const val IDLE_HAND_MAX_PATH = 0.16f
  private const val ACTIVE_HAND_MIN_PATH = 0.24f
  private const val LOGIT_EMA_ALPHA = 0.78f
  private const val SKELETON_EMIT_INTERVAL_MS = 65L
  private const val RN_META_EMIT_INTERVAL_MS = 320L
  private const val FACE_DISPATCH_STRIDE = 8
  private const val HAND_GAP_CLEAR_MS = 650L
  private const val MAX_ANALYSIS_DIM = 256
  private const val DIAG_LOG_INTERVAL_MS = 1000L
  private const val LOW_SUPPORT_TAIL_START_IDX = 406

  // 13 Pose points: 7 face points (nose, eyes L/R, ears L/R, mouth L/R) + 6 upper-body joints (shoulders, elbows, wrists)
  private val OVERLAY_POSE_INDICES = intArrayOf(0, 2, 5, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16)

  private val mainHandler = Handler(Looper.getMainLooper())
  private val inferenceExecutor: ExecutorService = Executors.newSingleThreadExecutor { r ->
    Thread(r, "handtalk-ai-worker").apply { isDaemon = false }
  }
  private val faceExecutor: ExecutorService = Executors.newSingleThreadExecutor { r ->
    Thread(r, "handtalk-face-nmm").apply { isDaemon = true }
  }
  private val faceBusy = AtomicBoolean(false)
  private var faceDispatchCounter: Int = 0

  private val initLock = Any()
  private val bufferLock = Any()

  @Volatile private var appContext: Context? = null
  @Volatile private var listener: RecognizerListener? = null
  @Volatile private var previewView: PreviewView? = null
  @Volatile private var overlayView: SkeletonOverlayView? = null
  @Volatile private var lifecycleOwner: LifecycleOwner? = null
  @Volatile private var previewFacing: String = "front"
  @Volatile private var previewActive: Boolean = false

  @Volatile private var desiredRunning: Boolean = false
  @Volatile private var desiredFacing: String = "front"
  @Volatile private var windowMs: Long = 1000L
  @Volatile private var numClasses: Int = 21
  @Volatile private var modelFeatureDim: Int = FEATURE_DIM
  @Volatile private var modelsLoaded: Boolean = false
  @Volatile private var sensorTargetRotation: Int = Surface.ROTATION_0
  @Volatile private var hostPaused: Boolean = false

  private var boundView: PreviewView? = null
  private var boundFacing: String? = null
  private var analysisUseCase: ImageAnalysis? = null
  private var orientationListener: OrientationEventListener? = null

  private val isClosingOrStopped = AtomicBoolean(true)
  private val sessionToken = AtomicLong(0L)

  private var handLandmarker: HandLandmarker? = null
  private var poseLandmarker: PoseLandmarker? = null
  private var poseUsingGpu: Boolean = false
  private var handUsingGpu: Boolean = false
  private val faceAnalyzer = FaceExpressionAnalyzer()
  private var tflite: Interpreter? = null
  private var inputBuffer: ByteBuffer? = null
  private var outputBuffer: Array<FloatArray>? = null

  private val tracker = PrimarySignerTracker()
  private val frameWindow = ArrayDeque<TimedStaticFrame>()
  private var smoothedLogits: FloatArray? = null
  private var cameraProvider: ProcessCameraProvider? = null
  private var emaFps: Double = 0.0
  private var lastFrameAtMs: Long = 0L
  private var lastSkeletonEmitMs: Long = 0L
  private var lastHandPresentAtMs: Long = 0L
  private var lastMpTimestampMs: Long = 0L
  private var lastDiagLogMs: Long = 0L
  private var ignoreFramesUntilMs: Long = 0L
  private var cachedPoses: List<FloatArray> = emptyList()
  private var cachedPoseImgW: Int = 0
  private var cachedPoseImgH: Int = 0
  private var poseFrameSeq: Int = 0
  private var labelNames: Array<String> = emptyArray()
  private var enabledClassMask: BooleanArray = BooleanArray(0)

  fun setListener(l: RecognizerListener?) {
    listener = l
  }

  private fun surfaceRotationToDeg(rot: Int): Int = when (rot) {
    Surface.ROTATION_90 -> 90
    Surface.ROTATION_180 -> 180
    Surface.ROTATION_270 -> 270
    else -> 0
  }

  private fun ensureOrientationListener(context: Context) {
    if (orientationListener != null) return
    orientationListener = object : OrientationEventListener(context.applicationContext) {
      override fun onOrientationChanged(orientation: Int) {
        if (orientation == ORIENTATION_UNKNOWN) return
        val newRot = when (orientation) {
          in 45 until 135 -> Surface.ROTATION_270
          in 135 until 225 -> Surface.ROTATION_180
          in 225 until 315 -> Surface.ROTATION_90
          else -> Surface.ROTATION_0
        }
        if (sensorTargetRotation != newRot) {
          sensorTargetRotation = newRot
          if (!isClosingOrStopped.get() && previewActive) {
            try {
              analysisUseCase?.targetRotation = newRot
            } catch (_: Throwable) {
            }
          }
        }
      }
    }
  }

  private fun getDisplayRotation(view: PreviewView?, ctx: Context): Int {
    val viewDisplayRot = view?.display?.rotation
    if (viewDisplayRot != null) return viewDisplayRot
    return try {
      @Suppress("DEPRECATION")
      (ctx.getSystemService(Context.WINDOW_SERVICE) as? WindowManager)?.defaultDisplay?.rotation
        ?: Surface.ROTATION_0
    } catch (_: Throwable) {
      Surface.ROTATION_0
    }
  }

  fun attachPreviewView(
    context: Context,
    view: PreviewView?,
    owner: LifecycleOwner?,
    facing: String = "front",
    active: Boolean = false,
    skeletonOverlay: SkeletonOverlayView? = null,
  ) {
    appContext = context.applicationContext
    previewView = view
    overlayView = if (active) skeletonOverlay else null
    lifecycleOwner = owner
    previewFacing = if (facing == "back") "back" else "front"
    previewActive = active && view != null && owner != null
    if (previewActive) {
      bindCameraOnMain()
    } else {
      skeletonOverlay?.updateSnapshot(null)
      unbindCameraOnMain()
    }
  }

  /**
   * Pre-compiles MediaPipe GPU delegates & LiteRT interpreter on background worker as soon as
   * CameraModal opens so tapping "Bắt đầu" starts recognizing almost immediately.
   */
  fun warmUpModels(context: Context) {
    val ctx = context.applicationContext
    appContext = ctx
    if (modelsLoaded) return
    inferenceExecutor.execute {
      try {
        ensureModelsLoadedLocked(ctx)
      } catch (t: Throwable) {
        Log.w(TAG, "Background model warm-up deferred: ${t.message}")
      }
    }
  }

  fun start(
    context: Context,
    facing: String,
    requestedWindowMs: Int,
    onStarted: () -> Unit,
    onFailure: (String) -> Unit,
  ) {
    appContext = context.applicationContext
    desiredFacing = if (facing == "back") "back" else "front"
    previewFacing = desiredFacing
    windowMs = maxOf(requestedWindowMs.toLong(), 400L)

    if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
      onFailure("Chưa có quyền Camera để chạy bộ nhận diện AI.")
      return
    }

    val myToken = sessionToken.incrementAndGet()
    resetWindow()
    hostPaused = false
    isClosingOrStopped.set(false)
    desiredRunning = true

    if (previewActive && previewView != null && lifecycleOwner != null) {
      bindCameraOnMain()
    }

    inferenceExecutor.execute {
      try {
        ensureModelsLoadedLocked(context.applicationContext)
        mainHandler.post {
          if (sessionToken.get() != myToken || !desiredRunning) {
            onStarted()
            return@post
          }
          if (!hostPaused && previewActive && previewView != null && lifecycleOwner != null) {
            bindCameraOnMain()
          }
          onStarted()
        }
      } catch (t: Throwable) {
        Log.e(TAG, "Failed to initialize native recognizer models", t)
        if (sessionToken.get() == myToken) {
          desiredRunning = false
          isClosingOrStopped.set(true)
        }
        mainHandler.post {
          onFailure("Không nạp được mô hình nhận diện offline: ${t.message ?: t.javaClass.simpleName}")
        }
      }
    }
  }

  fun stop(onStopped: (() -> Unit)? = null) {
    val stopToken = sessionToken.incrementAndGet()
    desiredRunning = false
    isClosingOrStopped.set(true)
    overlayView?.updateSnapshot(null)
    resetWindow()
    if (previewActive && previewView != null && lifecycleOwner != null && !hostPaused) {
      onStopped?.invoke()
    } else {
      unbindCameraOnMain(expectedToken = stopToken) {
        onStopped?.invoke()
      }
    }
  }

  fun onHostPause() {
    hostPaused = true
    isClosingOrStopped.set(true)
    resetWindow()
    unbindCameraOnMain()
  }

  fun onHostResume() {
    hostPaused = false
    if (desiredRunning) {
      isClosingOrStopped.set(false)
    }
    if (previewActive && previewView != null && lifecycleOwner != null) {
      bindCameraOnMain()
    }
  }

  fun releaseOnDestroy() {
    sessionToken.incrementAndGet()
    hostPaused = true
    desiredRunning = false
    isClosingOrStopped.set(true)
    previewActive = false
    previewView = null
    lifecycleOwner = null
    resetWindow()
    unbindCameraOnMain()
    inferenceExecutor.execute {
      synchronized(initLock) {
        try { tflite?.close() } catch (_: Throwable) {}
        try { handLandmarker?.close() } catch (_: Throwable) {}
        try { poseLandmarker?.close() } catch (_: Throwable) {}
        try { faceAnalyzer.close() } catch (_: Throwable) {}
        tflite = null
        handLandmarker = null
        poseLandmarker = null
        inputBuffer = null
        outputBuffer = null
        modelsLoaded = false
      }
    }
  }

  fun verifyGoldenSample(context: Context, flatFramesIn: FloatArray): FloatArray {
    synchronized(initLock) {
      ensureModelsLoadedLocked(context.applicationContext)
      val expectedLen = STEPS * modelFeatureDim
      if (flatFramesIn.size != expectedLen) {
        throw IllegalArgumentException("Expected $expectedLen floats, got ${flatFramesIn.size}")
      }
      val interp = requireNotNull(tflite)
      val inBuf = requireNotNull(inputBuffer)
      val outArr = requireNotNull(outputBuffer)
      inBuf.rewind()
      inBuf.asFloatBuffer().put(flatFramesIn)
      interp.run(inBuf, outArr)
      return outArr[0].copyOf()
    }
  }

  /**
   * Clears the rolling feature window & logit EMA right after a word locks so the next chained
   * sign starts from a clean buffer without contamination from the previous word or its release tail.
   */
  fun clearInferenceWindow(discardTailMs: Long = POST_LOCK_TAIL_DISCARD_MS) {
    synchronized(bufferLock) {
      frameWindow.clear()
      smoothedLogits = null
      ignoreFramesUntilMs = SystemClock.uptimeMillis() + maxOf(discardTailMs, 0L)
    }
  }

  private fun resetWindow() {
    synchronized(bufferLock) {
      tracker.reset()
      faceAnalyzer.reset()
      frameWindow.clear()
      smoothedLogits = null
      emaFps = 0.0
      lastFrameAtMs = 0L
      lastSkeletonEmitMs = 0L
      lastHandPresentAtMs = 0L
      ignoreFramesUntilMs = 0L
      cachedPoses = emptyList()
      cachedPoseImgW = 0
      cachedPoseImgH = 0
      poseFrameSeq = 0
      faceDispatchCounter = 0
    }
  }

  private fun loadAssetMappedBuffer(assets: AssetManager, path: String): MappedByteBuffer {
    assets.openFd(path).use { afd ->
      FileInputStream(afd.fileDescriptor).use { fis ->
        return fis.channel.map(FileChannel.MapMode.READ_ONLY, afd.startOffset, afd.declaredLength)
      }
    }
  }

  private fun ensureModelsLoadedLocked(context: Context) {
    synchronized(initLock) {
      if (modelsLoaded && handLandmarker != null && poseLandmarker != null && tflite != null) {
        return
      }
      val assets = context.assets
      val labelsText = assets.open(LABELS_PATH).bufferedReader().use { it.readText() }
      val labelsArr = JSONArray(labelsText)
      numClasses = labelsArr.length()
      labelNames = Array(numClasses) { idx -> labelsArr.optString(idx, "cls_$idx") }

      val enabledIds = HashSet<String>()
      try {
        val metaText = assets.open(META_PATH).bufferedReader().use { it.readText() }
        val metaObj = JSONObject(metaText)
        val wordsArr = metaObj.optJSONArray("words")
        if (wordsArr != null) {
          for (i in 0 until wordsArr.length()) {
            val wObj = wordsArr.optJSONObject(i) ?: continue
            if (wObj.optBoolean("enabled", false)) {
              val id = wObj.optString("id", "")
              if (id.isNotEmpty()) enabledIds.add(id)
            }
          }
        }
      } catch (t: Throwable) {
        Log.w(TAG, "Could not read enabled word mask from meta.json", t)
      }
      enabledClassMask = BooleanArray(numClasses) { idx ->
        idx > 0 && (enabledIds.isEmpty() || enabledIds.contains(labelNames[idx]))
      }

      if (poseLandmarker == null) {
        poseLandmarker = createPoseLandmarker(context, preferGpu = true)
      }

      if (handLandmarker == null) {
        handLandmarker = createHandLandmarker(context, preferGpu = true)
      }

      faceAnalyzer.ensureLoaded(context)

      if (tflite == null) {
        val modelBuffer = loadAssetMappedBuffer(assets, MODEL_PATH)
        val options = Interpreter.Options().apply {
          setNumThreads(4)
        }
        val interp = Interpreter(modelBuffer, options)
        val inShape = interp.getInputTensor(0).shape()
        modelFeatureDim = if (inShape.size >= 3 && inShape[2] == FeatureExtractor262.FEATURE_DIM_310) {
          FeatureExtractor262.FEATURE_DIM_310
        } else {
          FEATURE_DIM
        }
        tflite = interp
        inputBuffer = ByteBuffer.allocateDirect(STEPS * modelFeatureDim * 4).order(ByteOrder.nativeOrder())
        outputBuffer = Array(1) { FloatArray(numClasses) }
        Log.i(
          TAG,
          "Models loaded OK: classes=$numClasses, featureDim=$modelFeatureDim, poseGpu=$poseUsingGpu, handGpu=$handUsingGpu, inputShape=${inShape.contentToString()}, outputShape=${interp.getOutputTensor(0).shape().contentToString()}"
        )
      }
      modelsLoaded = true
    }
  }

  private fun createPoseLandmarker(context: Context, preferGpu: Boolean): PoseLandmarker {
    if (preferGpu) {
      try {
        val gpuOpts = PoseLandmarker.PoseLandmarkerOptions.builder()
          .setBaseOptions(
            BaseOptions.builder()
              .setModelAssetPath(POSE_TASK_PATH)
              .setDelegate(Delegate.GPU)
              .build()
          )
          .setRunningMode(RunningMode.VIDEO)
          .setNumPoses(1)
          .setMinPoseDetectionConfidence(0.35f)
          .setMinPosePresenceConfidence(0.35f)
          .setMinTrackingConfidence(0.35f)
          .build()
        poseUsingGpu = true
        return PoseLandmarker.createFromOptions(context, gpuOpts)
      } catch (t: Throwable) {
        Log.w(TAG, "PoseLandmarker GPU unavailable, falling back to CPU: ${t.message}")
      }
    }
    poseUsingGpu = false
    val cpuOpts = PoseLandmarker.PoseLandmarkerOptions.builder()
      .setBaseOptions(
        BaseOptions.builder()
          .setModelAssetPath(POSE_TASK_PATH)
          .setDelegate(Delegate.CPU)
          .build()
      )
      .setRunningMode(RunningMode.VIDEO)
      .setNumPoses(1)
      .setMinPoseDetectionConfidence(0.35f)
      .setMinPosePresenceConfidence(0.35f)
      .setMinTrackingConfidence(0.35f)
      .build()
    return PoseLandmarker.createFromOptions(context, cpuOpts)
  }

  private fun createHandLandmarker(context: Context, preferGpu: Boolean): HandLandmarker {
    if (preferGpu) {
      try {
        val gpuOpts = HandLandmarker.HandLandmarkerOptions.builder()
          .setBaseOptions(
            BaseOptions.builder()
              .setModelAssetPath(HAND_TASK_PATH)
              .setDelegate(Delegate.GPU)
              .build()
          )
          .setRunningMode(RunningMode.VIDEO)
          .setNumHands(2)
          .setMinHandDetectionConfidence(0.25f)
          .setMinHandPresenceConfidence(0.25f)
          .setMinTrackingConfidence(0.25f)
          .build()
        handUsingGpu = true
        return HandLandmarker.createFromOptions(context, gpuOpts)
      } catch (t: Throwable) {
        Log.w(TAG, "HandLandmarker GPU unavailable, falling back to CPU: ${t.message}")
      }
    }
    handUsingGpu = false
    val cpuOpts = HandLandmarker.HandLandmarkerOptions.builder()
      .setBaseOptions(
        BaseOptions.builder()
          .setModelAssetPath(HAND_TASK_PATH)
          .setDelegate(Delegate.CPU)
          .build()
      )
      .setRunningMode(RunningMode.VIDEO)
      .setNumHands(2)
      .setMinHandDetectionConfidence(0.25f)
      .setMinHandPresenceConfidence(0.25f)
      .setMinTrackingConfidence(0.25f)
      .build()
    return HandLandmarker.createFromOptions(context, cpuOpts)
  }

  private fun bindCameraOnMain(after: (() -> Unit)? = null) {
    mainHandler.post {
      val ctx = appContext
      val view = previewView
      val owner = lifecycleOwner
      if (hostPaused || ctx == null || view == null || owner == null || !previewActive) {
        after?.invoke()
        return@post
      }
      if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
        if (desiredRunning) {
          listener?.onError("Chưa có quyền Camera.")
        }
        after?.invoke()
        return@post
      }

      ensureOrientationListener(ctx)
      orientationListener?.enable()

      val targetFacing = if (desiredRunning) desiredFacing else previewFacing
      if (boundView === view && boundFacing == targetFacing && cameraProvider != null) {
        after?.invoke()
        return@post
      }

      val future = ProcessCameraProvider.getInstance(ctx)
      future.addListener({
        val currentView = previewView
        val currentOwner = lifecycleOwner
        if (hostPaused || currentView == null || currentOwner == null || !previewActive) {
          after?.invoke()
          return@addListener
        }
        val activeFacing = if (desiredRunning) desiredFacing else previewFacing
        try {
          val provider = future.get()
          cameraProvider = provider
          provider.unbindAll()

          val requestedSelector = if (activeFacing == "back") {
            CameraSelector.DEFAULT_BACK_CAMERA
          } else {
            CameraSelector.DEFAULT_FRONT_CAMERA
          }
          val selector = when {
            provider.hasCamera(requestedSelector) -> requestedSelector
            provider.hasCamera(CameraSelector.DEFAULT_BACK_CAMERA) -> CameraSelector.DEFAULT_BACK_CAMERA
            provider.hasCamera(CameraSelector.DEFAULT_FRONT_CAMERA) -> CameraSelector.DEFAULT_FRONT_CAMERA
            else -> throw IllegalStateException("Thiết bị không có camera khả dụng.")
          }

          val initialRot = getDisplayRotation(currentView, ctx)
          sensorTargetRotation = initialRot

          val previewResolutionSelector = ResolutionSelector.Builder()
            .setResolutionStrategy(
              ResolutionStrategy(
                Size(480, 640),
                ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER
              )
            )
            .build()

          val analysisResolutionSelector = ResolutionSelector.Builder()
            .setResolutionStrategy(
              ResolutionStrategy(
                Size(240, 320),
                ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER
              )
            )
            .build()

          val preview = Preview.Builder()
            .setResolutionSelector(previewResolutionSelector)
            .build()
            .apply {
              surfaceProvider = currentView.surfaceProvider
            }

          val analysis = ImageAnalysis.Builder()
            .setTargetRotation(initialRot)
            .setResolutionSelector(analysisResolutionSelector)
            .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_RGBA_8888)
            .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
            .build()

          analysis.setAnalyzer(inferenceExecutor) { imageProxy ->
            processCameraFrame(imageProxy)
          }

          analysisUseCase = analysis
          provider.bindToLifecycle(currentOwner, selector, preview, analysis)
          boundView = currentView
          boundFacing = activeFacing
          Log.i(TAG, "CameraX bound cleanly (facing=$activeFacing, view=${currentView.width}x${currentView.height}, rot=${surfaceRotationToDeg(initialRot)})")
        } catch (t: Throwable) {
          Log.e(TAG, "CameraX bind failed", t)
          if (desiredRunning) {
            listener?.onError("Không khởi động được camera: ${t.message ?: t.javaClass.simpleName}")
          }
        } finally {
          after?.invoke()
        }
      }, ContextCompat.getMainExecutor(ctx))
    }
  }

  private fun unbindCameraOnMain(expectedToken: Long? = null, after: (() -> Unit)? = null) {
    mainHandler.post {
      if (expectedToken != null && sessionToken.get() != expectedToken) {
        after?.invoke()
        return@post
      }
      if (expectedToken == null && previewActive) {
        after?.invoke()
        return@post
      }
      orientationListener?.disable()
      analysisUseCase = null
      try {
        cameraProvider?.unbindAll()
      } catch (t: Throwable) {
        Log.w(TAG, "CameraX unbind error", t)
      }
      boundView = null
      boundFacing = null
      after?.invoke()
    }
  }

  private fun rotateBitmapUprightNoMirror(src: Bitmap, rotationDegrees: Int): Bitmap {
    val maxSide = maxOf(src.width, src.height)
    val scale = if (maxSide > MAX_ANALYSIS_DIM) MAX_ANALYSIS_DIM.toFloat() / maxSide.toFloat() else 1.0f
    if (rotationDegrees == 0 && scale >= 0.999f) return src
    val matrix = Matrix().apply {
      if (scale < 0.999f) {
        postScale(scale, scale)
      }
      if (rotationDegrees != 0) {
        postRotate(rotationDegrees.toFloat())
      }
    }
    // Never flip horizontally on front camera before MediaPipe per docs/spec/preprocess.md 2.1.
    return Bitmap.createBitmap(src, 0, 0, src.width, src.height, matrix, true)
  }

  private fun estimateMeanLuma(bitmap: Bitmap): Double {
    val w = bitmap.width
    val h = bitmap.height
    if (w <= 0 || h <= 0) return 128.0
    val stepX = maxOf(w / 8, 1)
    val stepY = maxOf(h / 8, 1)
    var sum = 0.0
    var count = 0
    var y = stepY / 2
    while (y < h) {
      var x = stepX / 2
      while (x < w) {
        val px = bitmap.getPixel(x, y)
        val r = (px ushr 16) and 0xFF
        val g = (px ushr 8) and 0xFF
        val b = px and 0xFF
        sum += 0.299 * r + 0.587 * g + 0.114 * b
        count += 1
        x += stepX
      }
      y += stepY
    }
    return if (count > 0) sum / count else 128.0
  }

  private fun buildOverlayPoseSlice(pose4: FloatArray?, imgW: Int, imgH: Int): FloatArray? {
    if (pose4 == null || pose4.size != 33 * 4) return null
    val out = FloatArray(OVERLAY_POSE_INDICES.size * 3)
    for (i in OVERLAY_POSE_INDICES.indices) {
      val off = OVERLAY_POSE_INDICES[i] * 4
      val dOff = i * 3
      out[dOff] = IsotropicSquareCoords.xFromSquare(pose4[off], imgW, imgH)
      out[dOff + 1] = IsotropicSquareCoords.yFromSquare(pose4[off + 1], imgW, imgH)
      out[dOff + 2] = pose4[off + 3]
    }
    return out
  }

  private fun buildHand2D(hand3: FloatArray?, imgW: Int, imgH: Int): FloatArray? {
    if (hand3 == null || hand3.size != 21 * 3) return null
    val out = FloatArray(21 * 2)
    for (i in 0 until 21) {
      out[i * 2] = IsotropicSquareCoords.xFromSquare(hand3[i * 3], imgW, imgH)
      out[i * 2 + 1] = IsotropicSquareCoords.yFromSquare(hand3[i * 3 + 1], imgW, imgH)
    }
    return out
  }

  /**
   * Suppresses under-sampled disabled tail heads (>= 406 on the 451-class bundle, <= 5 test clips)
   * from softmax competition while keeping `none` and all well-trained classes (1..405) intact.
   */
  private fun maskLowSupportTailLogits(logits: FloatArray) {
    if (logits.size <= LOW_SUPPORT_TAIL_START_IDX) return
    for (i in LOW_SUPPORT_TAIL_START_IDX until logits.size) {
      val isEnabled = i < enabledClassMask.size && enabledClassMask[i]
      if (!isEnabled) {
        logits[i] = -30.0f
      }
    }
  }

  private fun enabledWordWindowScore(logits: FloatArray): Double {
    if (logits.size <= 1) return 0.0
    var maxL = logits[0].toDouble()
    var argmaxIdx = 0
    for (i in 1 until logits.size) {
      val v = logits[i].toDouble()
      if (v > maxL) {
        maxL = v
        argmaxIdx = i
      }
    }
    var sum = 0.0
    var bestWordExp = 0.0
    for (i in logits.indices) {
      val e = kotlin.math.exp((logits[i].toDouble() - maxL).coerceIn(-60.0, 0.0))
      sum += e
      val isEnabled = i < enabledClassMask.size && enabledClassMask[i]
      if (i > 0 && isEnabled && e > bestWordExp) {
        bestWordExp = e
      }
    }
    if (sum <= 0.0) return 0.0
    val bestEnabledProb = bestWordExp / sum
    val argmaxIsEnabled = argmaxIdx > 0 && argmaxIdx < enabledClassMask.size && enabledClassMask[argmaxIdx]
    // Prefer windows where an enabled sign actually wins argmax over `none` or experimental classes.
    return if (argmaxIsEnabled) bestEnabledProb else bestEnabledProb * 0.05
  }

  /**
   * Passes if EITHER a wrist moves (>= 0.05 torso) OR finger spread changes (>= 0.04 torso, e.g.
   * curling fingers into thumbs-up for `Muốn` or pointing `Tôi` near chest). Only rejects
   * completely frozen resting hands so compact signs never hit multi-second dead zones.
   */
  private fun hasSufficientWristMotion(frames: List<FloatArray>): Boolean {
    if (frames.size < 2) return false
    var lMinX = Float.POSITIVE_INFINITY
    var lMaxX = Float.NEGATIVE_INFINITY
    var lMinY = Float.POSITIVE_INFINITY
    var lMaxY = Float.NEGATIVE_INFINITY
    var rMinX = Float.POSITIVE_INFINITY
    var rMaxX = Float.NEGATIVE_INFINITY
    var rMinY = Float.POSITIVE_INFINITY
    var rMaxY = Float.NEGATIVE_INFINITY
    var lMinSpread = Float.POSITIVE_INFINITY
    var lMaxSpread = Float.NEGATIVE_INFINITY
    var rMinSpread = Float.POSITIVE_INFINITY
    var rMaxSpread = Float.NEGATIVE_INFINITY
    var lCount = 0
    var rCount = 0
    for (f in frames) {
      if (f[258] > 0.5f) {
        val x = f[0]
        val y = f[1]
        val sp = f[256]
        if (x < lMinX) lMinX = x
        if (x > lMaxX) lMaxX = x
        if (y < lMinY) lMinY = y
        if (y > lMaxY) lMaxY = y
        if (sp < lMinSpread) lMinSpread = sp
        if (sp > lMaxSpread) lMaxSpread = sp
        lCount += 1
      }
      if (f[259] > 0.5f) {
        val x = f[63]
        val y = f[64]
        val sp = f[257]
        if (x < rMinX) rMinX = x
        if (x > rMaxX) rMaxX = x
        if (y < rMinY) rMinY = y
        if (y > rMaxY) rMaxY = y
        if (sp < rMinSpread) rMinSpread = sp
        if (sp > rMaxSpread) rMaxSpread = sp
        rCount += 1
      }
    }
    val lSpan = if (lCount >= 2) kotlin.math.hypot((lMaxX - lMinX).toDouble(), (lMaxY - lMinY).toDouble()).toFloat() else 0f
    val rSpan = if (rCount >= 2) kotlin.math.hypot((rMaxX - rMinX).toDouble(), (rMaxY - rMinY).toDouble()).toFloat() else 0f
    val lSpreadSpan = if (lCount >= 2) (lMaxSpread - lMinSpread) else 0f
    val rSpreadSpan = if (rCount >= 2) (rMaxSpread - rMinSpread) else 0f
    return maxOf(lSpan, rSpan) >= MIN_WINDOW_WRIST_SPAN || maxOf(lSpreadSpan, rSpreadSpan) >= MIN_WINDOW_SPREAD_SPAN
  }

  /**
   * 1:1 runtime counterpart of `ml/src/dataset.py:_maybe_drop_resting_hand_inplace`.
   * When both hands are visible and one hand sits nearly motionless at belly/waist level
   * (`medY >= 0.62`, `path <= 0.16`) while the other hand actively signs (`path >= max(0.24, 2.2x)`),
   * returns a copy with the resting hand zeroed so 1-handed signs (e.g. `Xin chào`, `Muốn`, `Tôi`)
   * are not confused by a hand resting on the stomach. Returns null for genuine 2-handed signs.
   */
  private fun maybeDropIdleBellyHand(frames: List<FloatArray>): List<FloatArray>? {
    if (frames.size < 3) return null
    var lPath = 0f
    var rPath = 0f
    var prevLX = Float.NaN
    var prevLY = Float.NaN
    var prevRX = Float.NaN
    var prevRY = Float.NaN
    val lYs = ArrayList<Float>(frames.size)
    val rYs = ArrayList<Float>(frames.size)

    for (f in frames) {
      if (f[258] > 0.5f) {
        val x = f[0]
        val y = f[1]
        lYs.add(y)
        if (!prevLX.isNaN()) {
          lPath += kotlin.math.hypot((x - prevLX).toDouble(), (y - prevLY).toDouble()).toFloat()
        }
        prevLX = x
        prevLY = y
      }
      if (f[259] > 0.5f) {
        val x = f[63]
        val y = f[64]
        rYs.add(y)
        if (!prevRX.isNaN()) {
          rPath += kotlin.math.hypot((x - prevRX).toDouble(), (y - prevRY).toDouble()).toFloat()
        }
        prevRX = x
        prevRY = y
      }
    }

    if (lYs.size < 2 || rYs.size < 2) return null
    lYs.sort()
    rYs.sort()
    val lMedY = lYs[lYs.size / 2]
    val rMedY = rYs[rYs.size / 2]

    val dropLeft =
      lMedY >= IDLE_HAND_MIN_Y &&
        lPath <= IDLE_HAND_MAX_PATH &&
        rPath >= maxOf(ACTIVE_HAND_MIN_PATH, lPath * 2.2f)
    val dropRight =
      !dropLeft &&
        rMedY >= IDLE_HAND_MIN_Y &&
        rPath <= IDLE_HAND_MAX_PATH &&
        lPath >= maxOf(ACTIVE_HAND_MIN_PATH, rPath * 2.2f)

    if (!dropLeft && !dropRight) return null

    val cleaned = ArrayList<FloatArray>(frames.size)
    for (f in frames) {
      val copy = f.copyOf()
      if (dropLeft) {
        for (k in 0 until 63) copy[k] = 0f
        copy[258] = 0f
      } else {
        for (k in 63 until 126) copy[k] = 0f
        copy[259] = 0f
      }
      cleaned.add(copy)
    }
    return cleaned
  }

  private fun extractTrimmedFramesSince(cutoffMs: Long): List<FloatArray> {
    val sliced = ArrayList<FloatArray>(frameWindow.size)
    var seenHand = false
    for (item in frameWindow) {
      if (item.tMs < cutoffMs) continue
      val hasHand = item.features[258] > 0.5f || item.features[259] > 0.5f
      if (!seenHand) {
        if (!hasHand) continue
        seenHand = true
      }
      sliced.add(item.features)
    }
    return sliced
  }

  private fun runInterpreterOnFrames(
    frames: List<FloatArray>,
    interp: Interpreter,
    inBuf: ByteBuffer,
    outArr: Array<FloatArray>,
  ): FloatArray {
    val seq262 = FeatureExtractor262.buildResampledSequence(frames, STEPS)
    val seqFlat = if (modelFeatureDim == FeatureExtractor262.FEATURE_DIM_310) {
      FeatureExtractor262.expandSequence262To310Flat(seq262, STEPS)
    } else {
      seq262
    }
    inBuf.rewind()
    inBuf.asFloatBuffer().put(seqFlat)
    interp.run(inBuf, outArr)
    return outArr[0].copyOf()
  }

  private fun processCameraFrame(imageProxy: ImageProxy) {
    var rawBitmap: Bitmap? = null
    var uprightBitmap: Bitmap? = null
    try {
      if (isClosingOrStopped.get() || !desiredRunning || !modelsLoaded) {
        return
      }
      val tNowMs = SystemClock.uptimeMillis()
      if (lastFrameAtMs > 0L) {
        val dtMs = (tNowMs - lastFrameAtMs).coerceAtLeast(1L)
        val instantFps = 1000.0 / dtMs.toDouble()
        emaFps = if (emaFps <= 0.0) instantFps else emaFps * 0.75 + instantFps * 0.25
      }
      lastFrameAtMs = tNowMs

      val t0 = SystemClock.uptimeMillis()
      val rawW = imageProxy.width
      val rawH = imageProxy.height
      rawBitmap = imageProxy.toBitmap()
      val rot = imageProxy.imageInfo.rotationDegrees
      uprightBitmap = rotateBitmapUprightNoMirror(rawBitmap, rot)
      if (uprightBitmap !== rawBitmap) {
        rawBitmap.recycle()
        rawBitmap = null
      }
      val bmpMs = SystemClock.uptimeMillis() - t0

      var poseDetector = poseLandmarker ?: return
      var handDetector = handLandmarker ?: return
      val interp = tflite ?: return
      val inBuf = inputBuffer ?: return
      val outArr = outputBuffer ?: return

      val meanLuma = estimateMeanLuma(uprightBitmap)
      val imgW = uprightBitmap.width
      val imgH = uprightBitmap.height

      // Run Pose (every 2nd frame once locked), Hand (every frame), and strided Face Expression in VIDEO mode.
      val mpTs = maxOf(tNowMs, lastMpTimestampMs + 1L)
      lastMpTimestampMs = mpTs
      val mpImage = BitmapImageBuilder(uprightBitmap).build()
      val faceSnap: FaceExpressionSnapshot
      var poseMs = 0L
      var handMs = 0L
      var faceMs = 0L
      val runPoseNow =
        cachedPoses.isEmpty() || cachedPoseImgW != imgW || cachedPoseImgH != imgH || (poseFrameSeq % 2 == 0)
      poseFrameSeq += 1
      val (poses, handResult) = try {
        val freshPoses: List<FloatArray> = if (runPoseNow) {
          val tp0 = SystemClock.uptimeMillis()
          val pRes = try {
            poseDetector.detectForVideo(mpImage, mpTs)
          } catch (t: Throwable) {
            val ctx = appContext
            if (poseUsingGpu && ctx != null) {
              Log.w(TAG, "Pose GPU detect failed, switching to CPU: ${t.message}")
              try { poseDetector.close() } catch (_: Throwable) {}
              poseDetector = createPoseLandmarker(ctx, preferGpu = false).also { poseLandmarker = it }
              poseDetector.detectForVideo(mpImage, mpTs)
            } else {
              throw t
            }
          }
          poseMs = SystemClock.uptimeMillis() - tp0
          val list = ArrayList<FloatArray>(pRes.landmarks().size)
          for (poseList in pRes.landmarks()) {
            if (poseList.size < 33) continue
            val arr = FloatArray(33 * 4)
            for (i in 0 until 33) {
              val lm = poseList[i]
              val off = i * 4
              arr[off] = lm.x()
              arr[off + 1] = lm.y()
              arr[off + 2] = lm.z()
              arr[off + 3] = lm.visibility().orElse(1.0f)
            }
            list.add(IsotropicSquareCoords.poseToSquare(arr, imgW, imgH))
          }
          cachedPoses = list
          cachedPoseImgW = imgW
          cachedPoseImgH = imgH
          list
        } else {
          cachedPoses
        }

        val th0 = SystemClock.uptimeMillis()
        val hRes = try {
          handDetector.detectForVideo(mpImage, mpTs)
        } catch (t: Throwable) {
          val ctx = appContext
          if (handUsingGpu && ctx != null) {
            Log.w(TAG, "Hand GPU detect failed, switching to CPU: ${t.message}")
            try { handDetector.close() } catch (_: Throwable) {}
            handDetector = createHandLandmarker(ctx, preferGpu = false).also { handLandmarker = it }
            handDetector.detectForVideo(mpImage, mpTs)
          } else {
            throw t
          }
        }
        handMs = SystemClock.uptimeMillis() - th0

        val tf0 = SystemClock.uptimeMillis()
        if (freshPoses.isNotEmpty() && faceAnalyzer.isLoaded()) {
          faceDispatchCounter += 1
          if ((faceDispatchCounter == 1 || faceDispatchCounter % FACE_DISPATCH_STRIDE == 0) &&
            faceBusy.compareAndSet(false, true)
          ) {
            val faceBmp = uprightBitmap.copy(Bitmap.Config.ARGB_8888, false)
            if (faceBmp != null) {
              faceExecutor.execute {
                var fMp: com.google.mediapipe.framework.image.MPImage? = null
                try {
                  if (!isClosingOrStopped.get() && desiredRunning) {
                    fMp = BitmapImageBuilder(faceBmp).build()
                    faceAnalyzer.analyzeNow(fMp, mpTs)
                  }
                } catch (_: Throwable) {
                } finally {
                  try { fMp?.close() } catch (_: Throwable) {}
                  faceBmp.recycle()
                  faceBusy.set(false)
                }
              }
            } else {
              faceBusy.set(false)
            }
          }
        }
        faceSnap = faceAnalyzer.latestAt(tNowMs)
        faceMs = SystemClock.uptimeMillis() - tf0
        freshPoses to hRes
      } finally {
        mpImage.close()
      }

      val rawHands = handResult.landmarks()
      val rawHandedness = handResult.handedness()
      val hands = ArrayList<DetectedHand>(rawHands.size)
      for (idx in rawHands.indices) {
        val lmList = rawHands[idx]
        if (lmList.size < 21) continue
        val pts = FloatArray(21 * 3)
        for (j in 0 until 21) {
          val lm = lmList[j]
          val off = j * 3
          pts[off] = lm.x()
          pts[off + 1] = lm.y()
          pts[off + 2] = lm.z()
        }
        val catList = if (idx < rawHandedness.size) rawHandedness[idx] else emptyList()
        val cat = catList.firstOrNull()
        val hName = cat?.categoryName()?.lowercase() ?: ""
        val hScore = cat?.score() ?: 0.9f
        hands.add(
          DetectedHand(
            landmarks = IsotropicSquareCoords.handToSquare(pts, imgW, imgH),
            handedness = hName,
            score = hScore,
          )
        )
      }

      val logitsCopy: FloatArray
      val handPresent: Boolean
      val selSnapshot: PrimaryFrameSelection
      synchronized(bufferLock) {
        selSnapshot = tracker.processFrame(poses, hands)
        handPresent = selSnapshot.hasLeftHand || selSnapshot.hasRightHand
        if (handPresent) {
          lastHandPresentAtMs = tNowMs
        } else if (lastHandPresentAtMs > 0L && tNowMs - lastHandPresentAtMs >= HAND_GAP_CLEAR_MS) {
          // Clear previous gesture buffer & EMA after hands leave frame so next sign starts cleanly.
          frameWindow.clear()
          smoothedLogits = null
          lastHandPresentAtMs = 0L
        }

        val inPostLockTail = tNowMs < ignoreFramesUntilMs
        var bestLogits: FloatArray? = null
        var bestScore = -1.0
        var bestWinMs = 0L
        var bestWinFrames = 0
        var tflMs = 0L

        if (!inPostLockTail) {
          val staticVec = FeatureExtractor262.extractStaticFrame262(selSnapshot)
          frameWindow.addLast(TimedStaticFrame(tNowMs, staticVec))

          val maxWinMs = maxOf(windowMs, MAX_WINDOW_MS)
          val maxCutoff = tNowMs - maxWinMs
          while (frameWindow.size > MIN_VALID_WINDOW_FRAMES && frameWindow.first().tMs < maxCutoff) {
            frameWindow.removeFirst()
          }

          if (handPresent) {
            val tt0 = SystemClock.uptimeMillis()
            var lastTestedCount = -1
            for (scaleMs in WINDOW_SCALES_MS) {
              val effWinMs = if (scaleMs == WINDOW_SCALES_MS[0]) maxOf(windowMs, scaleMs) else scaleMs
              val frames = extractTrimmedFramesSince(tNowMs - effWinMs)
              if (frames.size < MIN_VALID_WINDOW_FRAMES) continue
              if (lastTestedCount > 0 && frames.size <= lastTestedCount + 1) continue
              if (!hasSufficientWristMotion(frames)) continue
              lastTestedCount = frames.size

              var candLogits = runInterpreterOnFrames(frames, interp, inBuf, outArr)
              maskLowSupportTailLogits(candLogits)
              var candScore = enabledWordWindowScore(candLogits)

              // If one hand rests motionless on belly/waist during a 1-handed sign, also score active-hand-only.
              val soloFrames = maybeDropIdleBellyHand(frames)
              if (soloFrames != null) {
                val soloLogits = runInterpreterOnFrames(soloFrames, interp, inBuf, outArr)
                maskLowSupportTailLogits(soloLogits)
                val soloScore = enabledWordWindowScore(soloLogits)
                if (soloScore > candScore + 0.04) {
                  candLogits = soloLogits
                  candScore = soloScore
                }
              }

              if (bestLogits == null || candScore > bestScore + 0.02) {
                bestLogits = candLogits
                bestScore = candScore
                bestWinMs = effWinMs
                bestWinFrames = frames.size
              }
              if (bestScore >= STRONG_WINDOW_EARLY_ACCEPT) {
                break
              }
            }
            tflMs = SystemClock.uptimeMillis() - tt0
          }
        }

        val rawLogits = bestLogits ?: FloatArray(numClasses).apply {
          this[0] = 8.0f
          for (c in 1 until numClasses) this[c] = -4.0f
        }

        // Smooth only real model outputs with light EMA; never let synthetic `none` fallback poison the next sign.
        val prevSmooth = smoothedLogits
        logitsCopy = if (bestLogits == null) {
          smoothedLogits = null
          rawLogits
        } else if (prevSmooth != null && prevSmooth.size == rawLogits.size && handPresent) {
          FloatArray(rawLogits.size) { i ->
            val v = LOGIT_EMA_ALPHA * rawLogits[i] + (1.0f - LOGIT_EMA_ALPHA) * prevSmooth[i]
            if (v.isFinite()) v else rawLogits[i]
          }.also { smoothedLogits = it }
        } else {
          rawLogits.copyOf().also { smoothedLogits = it }
        }

        if (tNowMs - lastDiagLogMs >= DIAG_LOG_INTERVAL_MS) {
          lastDiagLogMs = tNowMs
          var maxL = logitsCopy[0].toDouble()
          for (i in 1 until logitsCopy.size) if (logitsCopy[i] > maxL) maxL = logitsCopy[i].toDouble()
          var sumE = 0.0
          var bIdx = 0
          var bProb = 0.0
          var sIdx = 0
          var sProb = 0.0
          val exps = DoubleArray(logitsCopy.size) { i ->
            val e = kotlin.math.exp((logitsCopy[i].toDouble() - maxL).coerceIn(-60.0, 0.0))
            sumE += e
            e
          }
          if (sumE > 0.0) {
            for (i in exps.indices) {
              val p = exps[i] / sumE
              if (p > bProb) { sProb = bProb; sIdx = bIdx; bProb = p; bIdx = i }
              else if (p > sProb) { sProb = p; sIdx = i }
            }
          }
          val topName = if (bIdx in labelNames.indices) labelNames[bIdx] else "cls_$bIdx"
          val secName = if (sIdx in labelNames.indices) labelNames[sIdx] else "cls_$sIdx"
          val delTag = "${if (poseUsingGpu) "G" else "C"}/${if (handUsingGpu) "G" else "C"}"
          Log.i(
            TAG,
            "LIVE fps=${"%.1f".format(emaFps)} (bmp=${bmpMs}ms pose=${poseMs}ms hand=${handMs}ms face=${faceMs}ms tfl=${tflMs}ms del=$delTag) raw=${rawW}x${rawH} img=${imgW}x${imgH} win=${bestWinMs}ms(${bestWinFrames}f) L=${selSnapshot.hasLeftHand} R=${selSnapshot.hasRightHand} top1=$topName(${"%.2f".format(bProb)}) top2=$secName(${"%.2f".format(sProb)})"
          )
        }
      }

      if (!isClosingOrStopped.get() && desiredRunning) {
        listener?.onFrameLogits(logitsCopy, tNowMs, emaFps, handPresent)
        val ctx = appContext
        val displayRot = if (ctx != null) getDisplayRotation(previewView, ctx) else sensorTargetRotation
        val deltaDeg = (surfaceRotationToDeg(sensorTargetRotation) - surfaceRotationToDeg(displayRot) + 360) % 360
        val nativeOverlay = overlayView
        val fullSnap = SkeletonSnapshot(
          facing = desiredFacing,
          imgWidth = imgW,
          imgHeight = imgH,
          meanLuma = meanLuma,
          rotationOffsetDeg = deltaDeg,
          leftHand = buildHand2D(selSnapshot.leftHand, imgW, imgH),
          rightHand = buildHand2D(selSnapshot.rightHand, imgW, imgH),
          posePoints = buildOverlayPoseSlice(selSnapshot.poseLandmarks, imgW, imgH),
          faceExpression = faceSnap,
        )
        // Draw directly onto native Android Canvas (< 1 ms, zero React Native Bridge overhead).
        nativeOverlay?.updateSnapshot(fullSnap)

        val emitInterval = if (nativeOverlay != null) RN_META_EMIT_INTERVAL_MS else SKELETON_EMIT_INTERVAL_MS
        if (tNowMs - lastSkeletonEmitMs >= emitInterval) {
          lastSkeletonEmitMs = tNowMs
          val rnSnap = if (nativeOverlay != null) {
            // Send only lightweight framing & expression metadata to JS when Native Canvas handles drawing.
            fullSnap.copy(
              leftHand = null,
              rightHand = null,
              faceExpression = faceSnap.copy(faceContour = null),
            )
          } else {
            fullSnap
          }
          listener?.onSkeletonUpdate(rnSnap)
        }
      }
    } catch (t: Throwable) {
      Log.e(TAG, "Frame inference failed", t)
      if (!isClosingOrStopped.get() && desiredRunning) {
        listener?.onError("Lỗi suy luận AI trên khung hình: ${t.message ?: t.javaClass.simpleName}")
      }
    } finally {
      if (uprightBitmap != null && uprightBitmap !== rawBitmap) {
        uprightBitmap.recycle()
      }
      rawBitmap?.recycle()
      imageProxy.close()
    }
  }
}
