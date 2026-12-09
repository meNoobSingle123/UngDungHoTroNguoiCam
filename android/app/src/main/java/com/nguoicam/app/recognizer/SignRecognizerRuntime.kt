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
import org.tensorflow.lite.Interpreter
import java.io.FileInputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.MappedByteBuffer
import java.nio.channels.FileChannel
import java.util.ArrayDeque
import java.util.concurrent.Callable
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.atomic.AtomicBoolean

data class SkeletonSnapshot(
  val facing: String,
  val imgWidth: Int,
  val imgHeight: Int,
  val meanLuma: Double,
  val rotationOffsetDeg: Int,
  val leftHand: FloatArray?,
  val rightHand: FloatArray?,
  val posePoints: FloatArray?,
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
  private const val HAND_TASK_PATH = "mediapipe/hand_landmarker.task"
  private const val POSE_TASK_PATH = "mediapipe/pose_landmarker_lite.task"

  private const val STEPS = FeatureExtractor262.WINDOW_STEPS
  private const val FEATURE_DIM = FeatureExtractor262.FEATURE_DIM
  private const val MIN_VALID_WINDOW_FRAMES = 4
  private const val SKELETON_EMIT_INTERVAL_MS = 45L
  private const val HAND_GAP_CLEAR_MS = 280L

  private val OVERLAY_POSE_INDICES = intArrayOf(0, 11, 12, 13, 14, 15, 16)

  private val mainHandler = Handler(Looper.getMainLooper())
  private val inferenceExecutor: ExecutorService = Executors.newSingleThreadExecutor { r ->
    Thread(r, "handtalk-ai-worker").apply { isDaemon = false }
  }
  private val poseExecutor: ExecutorService = Executors.newSingleThreadExecutor { r ->
    Thread(r, "handtalk-pose-worker").apply { isDaemon = false }
  }
  private val handExecutor: ExecutorService = Executors.newSingleThreadExecutor { r ->
    Thread(r, "handtalk-hand-worker").apply { isDaemon = false }
  }

  private val initLock = Any()
  private val bufferLock = Any()

  @Volatile private var appContext: Context? = null
  @Volatile private var listener: RecognizerListener? = null
  @Volatile private var previewView: PreviewView? = null
  @Volatile private var lifecycleOwner: LifecycleOwner? = null
  @Volatile private var previewFacing: String = "front"
  @Volatile private var previewActive: Boolean = false

  @Volatile private var desiredRunning: Boolean = false
  @Volatile private var desiredFacing: String = "front"
  @Volatile private var windowMs: Long = 1000L
  @Volatile private var numClasses: Int = 21
  @Volatile private var modelsLoaded: Boolean = false
  @Volatile private var sensorTargetRotation: Int = Surface.ROTATION_0

  private var boundView: PreviewView? = null
  private var boundFacing: String? = null
  private var analysisUseCase: ImageAnalysis? = null
  private var orientationListener: OrientationEventListener? = null

  private val isClosingOrStopped = AtomicBoolean(true)

  private var handLandmarker: HandLandmarker? = null
  private var poseLandmarker: PoseLandmarker? = null
  private var tflite: Interpreter? = null
  private var inputBuffer: ByteBuffer? = null
  private var outputBuffer: Array<FloatArray>? = null

  private val tracker = PrimarySignerTracker()
  private val frameWindow = ArrayDeque<TimedStaticFrame>()
  private var cameraProvider: ProcessCameraProvider? = null
  private var emaFps: Double = 0.0
  private var lastFrameAtMs: Long = 0L
  private var lastSkeletonEmitMs: Long = 0L
  private var lastHandPresentAtMs: Long = 0L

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
          analysisUseCase?.targetRotation = newRot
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
  ) {
    appContext = context.applicationContext
    previewView = view
    lifecycleOwner = owner
    previewFacing = if (facing == "back") "back" else "front"
    previewActive = active && view != null && owner != null
    if (previewActive) {
      bindCameraOnMain()
    } else {
      unbindCameraOnMain()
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

    resetWindow()
    isClosingOrStopped.set(false)
    desiredRunning = true

    if (previewActive && previewView != null && lifecycleOwner != null) {
      bindCameraOnMain()
    }

    inferenceExecutor.execute {
      try {
        ensureModelsLoadedLocked(context.applicationContext)
        mainHandler.post {
          if (desiredRunning && previewActive && previewView != null && lifecycleOwner != null) {
            bindCameraOnMain()
          }
          onStarted()
        }
      } catch (t: Throwable) {
        Log.e(TAG, "Failed to initialize native recognizer models", t)
        desiredRunning = false
        isClosingOrStopped.set(true)
        mainHandler.post {
          onFailure("Không nạp được mô hình nhận diện offline: ${t.message ?: t.javaClass.simpleName}")
        }
      }
    }
  }

  fun stop(onStopped: (() -> Unit)? = null) {
    desiredRunning = false
    isClosingOrStopped.set(true)
    resetWindow()
    if (previewActive && previewView != null && lifecycleOwner != null) {
      onStopped?.invoke()
    } else {
      unbindCameraOnMain {
        onStopped?.invoke()
      }
    }
  }

  fun verifyGoldenSample(context: Context, flatFramesIn: FloatArray): FloatArray {
    if (flatFramesIn.size != STEPS * FEATURE_DIM) {
      throw IllegalArgumentException("Expected ${STEPS * FEATURE_DIM} floats, got ${flatFramesIn.size}")
    }
    synchronized(initLock) {
      ensureModelsLoadedLocked(context.applicationContext)
      val interp = requireNotNull(tflite)
      val inBuf = requireNotNull(inputBuffer)
      val outArr = requireNotNull(outputBuffer)
      inBuf.rewind()
      inBuf.asFloatBuffer().put(flatFramesIn)
      interp.run(inBuf, outArr)
      return outArr[0].copyOf()
    }
  }

  private fun resetWindow() {
    synchronized(bufferLock) {
      tracker.reset()
      frameWindow.clear()
      emaFps = 0.0
      lastFrameAtMs = 0L
      lastSkeletonEmitMs = 0L
      lastHandPresentAtMs = 0L
    }
  }

  private fun loadAssetMappedBuffer(assets: AssetManager, path: String): MappedByteBuffer {
    val afd = assets.openFd(path)
    FileInputStream(afd.fileDescriptor).use { fis ->
      return fis.channel.map(FileChannel.MapMode.READ_ONLY, afd.startOffset, afd.declaredLength)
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

      if (poseLandmarker == null) {
        val poseOpts = PoseLandmarker.PoseLandmarkerOptions.builder()
          .setBaseOptions(
            BaseOptions.builder()
              .setModelAssetPath(POSE_TASK_PATH)
              .setDelegate(Delegate.CPU)
              .build()
          )
          .setRunningMode(RunningMode.IMAGE)
          .setNumPoses(2)
          .setMinPoseDetectionConfidence(0.4f)
          .build()
        poseLandmarker = PoseLandmarker.createFromOptions(context, poseOpts)
      }

      if (handLandmarker == null) {
        val handOpts = HandLandmarker.HandLandmarkerOptions.builder()
          .setBaseOptions(
            BaseOptions.builder()
              .setModelAssetPath(HAND_TASK_PATH)
              .setDelegate(Delegate.CPU)
              .build()
          )
          .setRunningMode(RunningMode.IMAGE)
          .setNumHands(2)
          .setMinHandDetectionConfidence(0.4f)
          .build()
        handLandmarker = HandLandmarker.createFromOptions(context, handOpts)
      }

      if (tflite == null) {
        val modelBuffer = loadAssetMappedBuffer(assets, MODEL_PATH)
        val options = Interpreter.Options().apply {
          setNumThreads(2)
        }
        val interp = Interpreter(modelBuffer, options)
        tflite = interp
        inputBuffer = ByteBuffer.allocateDirect(STEPS * FEATURE_DIM * 4).order(ByteOrder.nativeOrder())
        outputBuffer = Array(1) { FloatArray(numClasses) }
        Log.i(
          TAG,
          "Models loaded OK: classes=$numClasses, inputShape=${interp.getInputTensor(0).shape().contentToString()}, outputShape=${interp.getOutputTensor(0).shape().contentToString()}"
        )
      }
      modelsLoaded = true
    }
  }

  private fun bindCameraOnMain(after: (() -> Unit)? = null) {
    mainHandler.post {
      val ctx = appContext
      val view = previewView
      val owner = lifecycleOwner
      if (ctx == null || view == null || owner == null || !previewActive) {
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
        if (currentView == null || currentOwner == null || !previewActive) {
          after?.invoke()
          return@addListener
        }
        val activeFacing = if (desiredRunning) desiredFacing else previewFacing
        try {
          val provider = future.get()
          cameraProvider = provider
          provider.unbindAll()

          val selector = if (activeFacing == "back") {
            CameraSelector.DEFAULT_BACK_CAMERA
          } else {
            CameraSelector.DEFAULT_FRONT_CAMERA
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
                Size(384, 512),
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

  private fun unbindCameraOnMain(after: (() -> Unit)? = null) {
    mainHandler.post {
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
    if (rotationDegrees == 0) return src
    val matrix = Matrix().apply {
      postRotate(rotationDegrees.toFloat())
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

  private fun buildOverlayPoseSlice(pose4: FloatArray?): FloatArray? {
    if (pose4 == null || pose4.size != 33 * 4) return null
    val out = FloatArray(OVERLAY_POSE_INDICES.size * 3)
    for (i in OVERLAY_POSE_INDICES.indices) {
      val off = OVERLAY_POSE_INDICES[i] * 4
      val dOff = i * 3
      out[dOff] = pose4[off]
      out[dOff + 1] = pose4[off + 1]
      out[dOff + 2] = pose4[off + 3]
    }
    return out
  }

  private fun buildHand2D(hand3: FloatArray?): FloatArray? {
    if (hand3 == null || hand3.size != 21 * 3) return null
    val out = FloatArray(21 * 2)
    for (i in 0 until 21) {
      out[i * 2] = hand3[i * 3]
      out[i * 2 + 1] = hand3[i * 3 + 1]
    }
    return out
  }

  private fun processCameraFrame(imageProxy: ImageProxy) {
    var rawBitmap: Bitmap? = null
    var uprightBitmap: Bitmap? = null
    var poseFuture: Future<*>? = null
    var handFuture: Future<*>? = null
    try {
      if (isClosingOrStopped.get() || !desiredRunning || !modelsLoaded) {
        return
      }
      val tNowMs = SystemClock.uptimeMillis()
      val dtMs = if (lastFrameAtMs > 0L) (tNowMs - lastFrameAtMs).coerceAtLeast(1L) else 33L
      lastFrameAtMs = tNowMs
      val instantFps = 1000.0 / dtMs.toDouble()
      emaFps = if (emaFps <= 0.0) instantFps else emaFps * 0.8 + instantFps * 0.2

      rawBitmap = imageProxy.toBitmap()
      val rot = imageProxy.imageInfo.rotationDegrees
      uprightBitmap = rotateBitmapUprightNoMirror(rawBitmap, rot)

      val poseDetector = poseLandmarker ?: return
      val handDetector = handLandmarker ?: return
      val interp = tflite ?: return
      val inBuf = inputBuffer ?: return
      val outArr = outputBuffer ?: return

      val meanLuma = estimateMeanLuma(uprightBitmap)
      val imgW = uprightBitmap.width
      val imgH = uprightBitmap.height
      val frameBmp = uprightBitmap

      val typedPoseFuture = poseExecutor.submit(Callable {
        val mpPoseImg = BitmapImageBuilder(frameBmp).build()
        try {
          poseDetector.detect(mpPoseImg)
        } finally {
          mpPoseImg.close()
        }
      })
      poseFuture = typedPoseFuture

      val typedHandFuture = handExecutor.submit(Callable {
        val mpHandImg = BitmapImageBuilder(frameBmp).build()
        try {
          handDetector.detect(mpHandImg)
        } finally {
          mpHandImg.close()
        }
      })
      handFuture = typedHandFuture

      val poseResult = typedPoseFuture.get()
      val handResult = typedHandFuture.get()

      val poses = ArrayList<FloatArray>(poseResult.landmarks().size)
      for (poseList in poseResult.landmarks()) {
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
        poses.add(arr)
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
        hands.add(DetectedHand(landmarks = pts, handedness = hName, score = hScore))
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
          // Clear previous gesture buffer after hands leave frame so re-raising hand starts cleanly.
          frameWindow.clear()
          lastHandPresentAtMs = 0L
        }

        val staticVec = FeatureExtractor262.extractStaticFrame262(selSnapshot)
        frameWindow.addLast(TimedStaticFrame(tNowMs, staticVec))

        val cutoff = tNowMs - windowMs
        while (frameWindow.size > MIN_VALID_WINDOW_FRAMES && frameWindow.first().tMs < cutoff) {
          frameWindow.removeFirst()
        }

        if (frameWindow.size < MIN_VALID_WINDOW_FRAMES) {
          logitsCopy = FloatArray(numClasses).apply {
            this[0] = 8.0f
            for (c in 1 until numClasses) this[c] = -4.0f
          }
        } else {
          val staticFrames = frameWindow.map { it.features }
          val seqFlat = FeatureExtractor262.buildResampledSequence(staticFrames, STEPS)
          inBuf.rewind()
          inBuf.asFloatBuffer().put(seqFlat)
          interp.run(inBuf, outArr)
          logitsCopy = outArr[0].copyOf()
        }
      }

      if (!isClosingOrStopped.get() && desiredRunning) {
        listener?.onFrameLogits(logitsCopy, tNowMs, emaFps, handPresent)
        if (tNowMs - lastSkeletonEmitMs >= SKELETON_EMIT_INTERVAL_MS) {
          lastSkeletonEmitMs = tNowMs
          val ctx = appContext
          val displayRot = if (ctx != null) getDisplayRotation(previewView, ctx) else sensorTargetRotation
          val deltaDeg = (surfaceRotationToDeg(sensorTargetRotation) - surfaceRotationToDeg(displayRot) + 360) % 360
          listener?.onSkeletonUpdate(
            SkeletonSnapshot(
              facing = desiredFacing,
              imgWidth = imgW,
              imgHeight = imgH,
              meanLuma = meanLuma,
              rotationOffsetDeg = deltaDeg,
              leftHand = buildHand2D(selSnapshot.leftHand),
              rightHand = buildHand2D(selSnapshot.rightHand),
              posePoints = buildOverlayPoseSlice(selSnapshot.poseLandmarks),
            )
          )
        }
      }
    } catch (t: Throwable) {
      Log.e(TAG, "Frame inference failed", t)
      if (!isClosingOrStopped.get() && desiredRunning) {
        listener?.onError("Lỗi suy luận AI trên khung hình: ${t.message ?: t.javaClass.simpleName}")
      }
    } finally {
      try {
        poseFuture?.get()
      } catch (_: Throwable) {
      }
      try {
        handFuture?.get()
      } catch (_: Throwable) {
      }
      if (uprightBitmap != null && uprightBitmap !== rawBitmap) {
        uprightBitmap.recycle()
      }
      rawBitmap?.recycle()
      imageProxy.close()
    }
  }
}
