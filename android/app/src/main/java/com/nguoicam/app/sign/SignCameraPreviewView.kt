package com.nguoicam.app.sign

import android.Manifest
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Matrix
import android.os.SystemClock
import android.widget.FrameLayout
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleOwner
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.google.mediapipe.framework.image.BitmapImageBuilder
import com.google.mediapipe.tasks.core.BaseOptions
import com.google.mediapipe.tasks.vision.core.RunningMode
import com.google.mediapipe.tasks.vision.handlandmarker.HandLandmarker
import com.google.mediapipe.tasks.vision.poselandmarker.PoseLandmarker
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import kotlin.math.roundToInt

/**
 * Live CameraX + MediaPipe (Pose + Hands) + Colab Sign Recognizer (`ctc_v3` & `isolated_20`).
 */
class SignCameraPreviewView(private val reactContext: ReactContext) : FrameLayout(reactContext) {
    companion object {
        const val EVENT_NAME = "SignRecognizerEvent"
        private const val MIN_ANALYSIS_INTERVAL_MS = 65L
    }

    private val previewView = PreviewView(reactContext).apply {
        layoutParams = LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT)
        scaleType = PreviewView.ScaleType.FILL_CENTER
        implementationMode = PreviewView.ImplementationMode.COMPATIBLE
    }
    private val overlayView = HandOverlayView(reactContext).apply {
        layoutParams = LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT)
    }

    private val cameraExecutor: ExecutorService = Executors.newSingleThreadExecutor()
    private var cameraProvider: ProcessCameraProvider? = null
    private var handLandmarker: HandLandmarker? = null
    private var poseLandmarker: PoseLandmarker? = null
    private var extractor20: SignFeatureExtractor? = null
    private var ctcEngine: CtcV3InferenceEngine? = null
    private val holistic300 = Holistic300Extractor()

    private var isActive = false
    private var facing = "front"
    @Volatile
    private var modelMode = "ctc_v3"
    private var boundConfigKey: String? = null
    private var lastFrameAnalyzedMs = 0L
    private var fpsWindowStartMs = 0L
    private var fpsFrameCount = 0
    private var currentFps = 0
    @Volatile
    private var destroyed = false

    private val measureAndLayout = Runnable {
        if (width > 0 && height > 0) {
            measure(
                MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY),
                MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY)
            )
            layout(left, top, right, bottom)
        }
    }

    init {
        addView(previewView)
        addView(overlayView)
    }

    override fun requestLayout() {
        super.requestLayout()
        post(measureAndLayout)
    }

    fun setCameraActive(active: Boolean) {
        isActive = active
    }

    fun setCameraFacing(facingValue: String?) {
        facing = if (facingValue == "back") "back" else "front"
    }

    fun setModelMode(modeValue: String?) {
        val next = if (modeValue == "isolated_20") "isolated_20" else "ctc_v3"
        if (next != modelMode) {
            modelMode = next
            extractor20?.resetBuffer()
            holistic300.resetLive()
        }
    }

    fun applyConfig() {
        if (destroyed) return
        if (!isActive) {
            stopCamera()
            return
        }

        val cameraKey = "active=$isActive|facing=$facing"
        if (cameraKey == boundConfigKey && cameraProvider != null) {
            return
        }

        if (ContextCompat.checkSelfPermission(reactContext, Manifest.permission.CAMERA)
            != PackageManager.PERMISSION_GRANTED
        ) {
            emitState("error", "Chưa cấp quyền Camera để nhận diện ký hiệu")
            return
        }

        startCamera(cameraKey)
    }

    private fun ensureDetectorsOnWorker(): Boolean {
        return try {
            if (handLandmarker == null) {
                val options = HandLandmarker.HandLandmarkerOptions.builder()
                    .setBaseOptions(
                        BaseOptions.builder()
                            .setModelAssetPath("vsl_model/hand_landmarker.task")
                            .build()
                    )
                    .setRunningMode(RunningMode.IMAGE)
                    .setNumHands(2)
                    .setMinHandDetectionConfidence(0.4f)
                    .build()
                handLandmarker = HandLandmarker.createFromOptions(reactContext, options)
            }
            if (modelMode == "ctc_v3") {
                if (poseLandmarker == null) {
                    val poseOptions = PoseLandmarker.PoseLandmarkerOptions.builder()
                        .setBaseOptions(
                            BaseOptions.builder()
                                .setModelAssetPath("vsl_model/pose_landmarker_lite.task")
                                .build()
                        )
                        .setRunningMode(RunningMode.IMAGE)
                        .setMinPoseDetectionConfidence(0.4f)
                        .build()
                    poseLandmarker = PoseLandmarker.createFromOptions(reactContext, poseOptions)
                }
                if (ctcEngine == null) {
                    ctcEngine = CtcV3InferenceEngine(reactContext)
                }
            } else {
                if (extractor20 == null) {
                    extractor20 = SignFeatureExtractor(reactContext)
                }
            }
            true
        } catch (t: Throwable) {
            emitState("error", "Không thể tải model AI: ${t.message ?: t.javaClass.simpleName}")
            false
        }
    }

    private fun startCamera(cameraKey: String) {
        emitState("starting", null)
        val mainExecutor = ContextCompat.getMainExecutor(reactContext)
        val providerFuture = ProcessCameraProvider.getInstance(reactContext)
        providerFuture.addListener({
            if (destroyed || !isActive) return@addListener
            try {
                val provider = providerFuture.get()
                cameraProvider = provider
                val lifecycleOwner = reactContext.currentActivity as? LifecycleOwner
                if (lifecycleOwner == null) {
                    emitState("error", "Không tìm thấy Activity LifecycleOwner")
                    return@addListener
                }

                val lensFacing = if (facing == "back") {
                    CameraSelector.LENS_FACING_BACK
                } else {
                    CameraSelector.LENS_FACING_FRONT
                }
                val selector = CameraSelector.Builder()
                    .requireLensFacing(lensFacing)
                    .build()

                val preview = Preview.Builder().build().also {
                    it.surfaceProvider = previewView.surfaceProvider
                }

                val analysis = ImageAnalysis.Builder()
                    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                    .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_RGBA_8888)
                    .build()
                    .also { imageAnalysis ->
                        imageAnalysis.setAnalyzer(cameraExecutor) { imageProxy ->
                            analyzeImage(imageProxy)
                        }
                    }

                provider.unbindAll()
                provider.bindToLifecycle(lifecycleOwner, selector, preview, analysis)
                boundConfigKey = cameraKey
                extractor20?.resetBuffer()
                holistic300.resetLive()
                emitState("running", null)
            } catch (t: Throwable) {
                emitState("error", "Lỗi khởi động CameraX: ${t.message ?: t.javaClass.simpleName}")
            }
        }, mainExecutor)
    }

    private fun analyzeImage(imageProxy: ImageProxy) {
        try {
            if (destroyed || !isActive) return
            val now = SystemClock.uptimeMillis()
            if (now - lastFrameAnalyzedMs < MIN_ANALYSIS_INTERVAL_MS) {
                return
            }
            lastFrameAnalyzedMs = now

            if (!ensureDetectorsOnWorker()) {
                return
            }

            val rawBitmap = imageProxy.toBitmap()
            val rotation = imageProxy.imageInfo.rotationDegrees
            val isFront = facing == "front"

            val processedBitmap: Bitmap = if (rotation != 0 || isFront) {
                val matrix = Matrix().apply {
                    if (rotation != 0) {
                        postRotate(rotation.toFloat())
                    }
                    if (isFront) {
                        postScale(-1f, 1f)
                    }
                }
                val transformed = Bitmap.createBitmap(
                    rawBitmap,
                    0,
                    0,
                    rawBitmap.width,
                    rawBitmap.height,
                    matrix,
                    true
                )
                if (transformed !== rawBitmap) {
                    rawBitmap.recycle()
                }
                transformed
            } else {
                rawBitmap
            }

            val srcW = processedBitmap.width
            val srcH = processedBitmap.height
            val mpImage = BitmapImageBuilder(processedBitmap).build()

            val activeMode = modelMode
            val handRes = handLandmarker?.detect(mpImage)
            val poseRes = if (activeMode == "ctc_v3") poseLandmarker?.detect(mpImage) else null
            processedBitmap.recycle()

            if (fpsWindowStartMs == 0L) {
                fpsWindowStartMs = now
            }
            fpsFrameCount += 1
            val elapsed = now - fpsWindowStartMs
            if (elapsed >= 1000L) {
                currentFps = ((fpsFrameCount * 1000f) / elapsed).roundToInt()
                fpsFrameCount = 0
                fpsWindowStartMs = now
            }

            val hands = handRes?.landmarks().orEmpty()
            val posePts = poseRes?.landmarks()?.firstOrNull().orEmpty()
            val handPresent = hands.isNotEmpty()
            overlayView.updateLandmarks(hands, srcW, srcH, posePts)
            emitHand(handPresent, if (currentFps > 0) currentFps else 15)

            if (activeMode == "ctc_v3") {
                val seq = holistic300.pushLiveAndMaybeGetSequence(poseRes, handRes) ?: return
                val ctc = ctcEngine ?: return
                val decoded = ctc.decodeSequence(seq)
                if (decoded.glosses.isNotEmpty()) {
                    val glossArr = Arguments.createArray().apply {
                        decoded.glosses.forEach { pushString(it) }
                    }
                    val params = Arguments.createMap().apply {
                        putString("type", "ctcPrediction")
                        putArray("glosses", glossArr)
                        putDouble("confidence", decoded.meanConfidence.toDouble())
                        putDouble("tMs", System.currentTimeMillis().toDouble())
                    }
                    sendEvent(params)
                }
            } else {
                val ext = extractor20 ?: return
                val window = ext.pushAndMaybeBuildWindow(hands) ?: return
                val probs = ext.runInference(window)
                if (probs.isEmpty()) return

                var bestIdx = 0
                var bestProb = -1f
                var secondProb = -1f
                for (i in probs.indices) {
                    val p = probs[i]
                    if (p > bestProb) {
                        secondProb = bestProb
                        bestProb = p
                        bestIdx = i
                    } else if (p > secondProb) {
                        secondProb = p
                    }
                }

                val label = ext.labels.getOrElse(bestIdx) { "unknown_$bestIdx" }
                val params = Arguments.createMap().apply {
                    putString("type", "prediction")
                    putString("label", label)
                    putInt("labelIndex", bestIdx)
                    putDouble("confidence", bestProb.toDouble())
                    putDouble("secondConfidence", if (secondProb >= 0f) secondProb.toDouble() else 0.0)
                    putDouble("tMs", System.currentTimeMillis().toDouble())
                }
                sendEvent(params)
            }
        } catch (_: Throwable) {
            // Skip malformed frame safely
        } finally {
            imageProxy.close()
        }
    }

    private fun stopCamera() {
        boundConfigKey = null
        extractor20?.resetBuffer()
        holistic300.resetLive()
        overlayView.clear()
        val mainExecutor = ContextCompat.getMainExecutor(reactContext)
        mainExecutor.execute {
            cameraProvider?.unbindAll()
        }
        emitHand(false, 0)
        emitState("idle", null)
    }

    fun release() {
        destroyed = true
        boundConfigKey = null
        val mainExecutor = ContextCompat.getMainExecutor(reactContext)
        mainExecutor.execute {
            cameraProvider?.unbindAll()
        }
        cameraExecutor.execute {
            try {
                handLandmarker?.close()
            } catch (_: Throwable) {
            }
            handLandmarker = null
            try {
                poseLandmarker?.close()
            } catch (_: Throwable) {
            }
            poseLandmarker = null
            try {
                extractor20?.close()
            } catch (_: Throwable) {
            }
            extractor20 = null
            ctcEngine = null
        }
        cameraExecutor.shutdown()
    }

    private fun emitState(state: String, message: String?) {
        val params = Arguments.createMap().apply {
            putString("type", "state")
            putString("state", state)
            if (message != null) {
                putString("message", message)
            }
        }
        sendEvent(params)
    }

    private fun emitHand(present: Boolean, fps: Int) {
        val params = Arguments.createMap().apply {
            putString("type", "hand")
            putBoolean("present", present)
            putInt("fps", fps)
        }
        sendEvent(params)
    }

    private fun sendEvent(params: com.facebook.react.bridge.WritableMap) {
        if (!reactContext.hasActiveReactInstance()) return
        reactContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit(EVENT_NAME, params)
    }
}
