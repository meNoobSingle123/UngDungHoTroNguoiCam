package com.nguoicam.app.sign

import android.content.Context
import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.util.Base64
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.WritableMap
import com.google.mediapipe.framework.image.BitmapImageBuilder
import com.google.mediapipe.tasks.core.BaseOptions
import com.google.mediapipe.tasks.vision.core.RunningMode
import com.google.mediapipe.tasks.vision.handlandmarker.HandLandmarker
import com.google.mediapipe.tasks.vision.poselandmarker.PoseLandmarker
import java.io.ByteArrayOutputStream
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Decodes `.mp4` videos via Android `MediaMetadataRetriever` and runs either:
 * - `ctc_v3` (`VSL_Continuous_Sign_Language_Training.ipynb` 300-dim Pose+Hands CTC model), or
 * - `isolated_20` (`sign_model.tflite` 30x128 20-word TFLite model).
 */
object SignVideoAnalyzer {

    fun analyzeFromUri(
        context: Context,
        uri: Uri,
        videoLabel: String,
        modelMode: String,
        onProgress: (Int) -> Unit
    ): WritableMap {
        val retriever = MediaMetadataRetriever()
        try {
            retriever.setDataSource(context, uri)
            return runAnalysis(context, retriever, videoLabel, modelMode, onProgress)
        } finally {
            try {
                retriever.release()
            } catch (_: Throwable) {
            }
        }
    }

    fun analyzeFromAsset(
        context: Context,
        assetFileName: String,
        modelMode: String,
        onProgress: (Int) -> Unit
    ): WritableMap {
        val retriever = MediaMetadataRetriever()
        try {
            val fd = context.assets.openFd("vsl_model/$assetFileName")
            fd.use {
                retriever.setDataSource(it.fileDescriptor, it.startOffset, it.declaredLength)
            }
            return runAnalysis(context, retriever, assetFileName, modelMode, onProgress)
        } finally {
            try {
                retriever.release()
            } catch (_: Throwable) {
            }
        }
    }

    private fun runAnalysis(
        context: Context,
        retriever: MediaMetadataRetriever,
        videoName: String,
        modelMode: String,
        onProgress: (Int) -> Unit
    ): WritableMap {
        val durationMs = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)
            ?.toLongOrNull()
            ?.coerceAtLeast(200L) ?: 2000L

        val handOptions = HandLandmarker.HandLandmarkerOptions.builder()
            .setBaseOptions(
                BaseOptions.builder()
                    .setModelAssetPath("vsl_model/hand_landmarker.task")
                    .build()
            )
            .setRunningMode(RunningMode.IMAGE)
            .setNumHands(2)
            .setMinHandDetectionConfidence(0.35f)
            .build()

        val handLandmarker = HandLandmarker.createFromOptions(context, handOptions)
        var poseLandmarker: PoseLandmarker? = null

        try {
            var thumbnailDataUri: String? = null

            if (modelMode == "ctc_v3") {
                val poseOptions = PoseLandmarker.PoseLandmarkerOptions.builder()
                    .setBaseOptions(
                        BaseOptions.builder()
                            .setModelAssetPath("vsl_model/pose_landmarker_lite.task")
                            .build()
                    )
                    .setRunningMode(RunningMode.IMAGE)
                    .setMinPoseDetectionConfidence(0.35f)
                    .build()
                poseLandmarker = PoseLandmarker.createFromOptions(context, poseOptions)

                val ctcEngine = CtcV3InferenceEngine(context)
                val holistic = Holistic300Extractor()

                // Sample at 15 FPS (66.67ms step), capped at 120 frames (~8s) for responsiveness
                val targetFrames = min(max((durationMs * 15L / 1000L).toInt(), 15), 120)
                val frames300 = ArrayList<FloatArray>(targetFrames)
                var handsDetectedCount = 0

                for (i in 0 until targetFrames) {
                    val ratio = if (targetFrames > 1) i.toDouble() / (targetFrames - 1) else 0.0
                    val timeUs = (ratio * (durationMs - 30L).coerceAtLeast(0L) * 1000.0).toLong()
                    val bmp = extractArgbBitmap(retriever, timeUs)
                    if (bmp != null) {
                        if (thumbnailDataUri == null && i >= targetFrames / 3) {
                            thumbnailDataUri = encodeThumbnail(bmp)
                        }
                        val mpImg = BitmapImageBuilder(bmp).build()
                        val poseRes = poseLandmarker.detect(mpImg)
                        val handRes = handLandmarker.detect(mpImg)
                        val (vec, hasHand) = holistic.extractFrame(poseRes, handRes)
                        if (hasHand) handsDetectedCount += 1
                        frames300.add(vec)
                        bmp.recycle()
                    } else {
                        frames300.add(FloatArray(Holistic300Extractor.FEATURE_SIZE))
                    }
                    onProgress(((i + 1) * 90) / targetFrames)
                }

                val decoded = ctcEngine.decodeSequence(frames300)
                onProgress(100)

                val glossArr = Arguments.createArray().apply {
                    decoded.glosses.forEach { pushString(it) }
                }
                val handRate = if (targetFrames > 0) handsDetectedCount.toDouble() / targetFrames else 0.0

                return Arguments.createMap().apply {
                    putString("modelMode", "ctc_v3")
                    putString("videoName", videoName)
                    putDouble("durationMs", durationMs.toDouble())
                    putInt("framesAnalyzed", targetFrames)
                    putDouble("handDetectionRate", handRate)
                    putArray("words", glossArr)
                    putDouble("confidence", decoded.meanConfidence.toDouble())
                    if (thumbnailDataUri != null) {
                        putString("thumbnailDataUri", thumbnailDataUri)
                    }
                }
            } else {
                // `isolated_20`: sample 30 frames uniformly across the clip (`np.linspace(0, total-1, 30)`)
                val extractor = SignFeatureExtractor(context)
                try {
                    val totalSteps = SignFeatureExtractor.NUM_FRAMES
                    val window = Array(totalSteps) { FloatArray(SignFeatureExtractor.FEATURE_SIZE) }
                    var handsDetectedCount = 0

                    for (i in 0 until totalSteps) {
                        val ratio = i.toDouble() / (totalSteps - 1)
                        val timeUs = (ratio * (durationMs - 30L).coerceAtLeast(0L) * 1000.0).toLong()
                        val bmp = extractArgbBitmap(retriever, timeUs)
                        if (bmp != null) {
                            if (thumbnailDataUri == null && i == totalSteps / 2) {
                                thumbnailDataUri = encodeThumbnail(bmp)
                            }
                            val mpImg = BitmapImageBuilder(bmp).build()
                            val handRes = handLandmarker.detect(mpImg)
                            val hands = handRes.landmarks()
                            if (hands.isNotEmpty()) {
                                handsDetectedCount += 1
                            }
                            window[i] = extractor.extractFrameFeature(hands)
                            bmp.recycle()
                        }
                        onProgress(((i + 1) * 90) / totalSteps)
                    }

                    val probs = extractor.runInference(window)
                    onProgress(100)

                    val ranked = probs.indices
                        .map { idx -> idx to probs[idx] }
                        .sortedByDescending { it.second }

                    val best = ranked.firstOrNull() ?: (0 to 0f)
                    val bestLabel = extractor.labels.getOrElse(best.first) { "unknown" }

                    val wordsArr = Arguments.createArray().apply {
                        if (handsDetectedCount > 0) {
                            pushString(bestLabel)
                        }
                    }
                    val topCandidatesArr = Arguments.createArray().apply {
                        ranked.take(3).forEach { (idx, p) ->
                            val item = Arguments.createMap().apply {
                                putString("label", extractor.labels.getOrElse(idx) { "unknown" })
                                putDouble("confidence", p.toDouble())
                            }
                            pushMap(item)
                        }
                    }

                    return Arguments.createMap().apply {
                        putString("modelMode", "isolated_20")
                        putString("videoName", videoName)
                        putDouble("durationMs", durationMs.toDouble())
                        putInt("framesAnalyzed", totalSteps)
                        putDouble("handDetectionRate", handsDetectedCount.toDouble() / totalSteps)
                        putArray("words", wordsArr)
                        putArray("topCandidates", topCandidatesArr)
                        putDouble("confidence", best.second.toDouble())
                        if (thumbnailDataUri != null) {
                            putString("thumbnailDataUri", thumbnailDataUri)
                        }
                    }
                } finally {
                    extractor.close()
                }
            }
        } finally {
            try {
                handLandmarker.close()
            } catch (_: Throwable) {
            }
            try {
                poseLandmarker?.close()
            } catch (_: Throwable) {
            }
        }
    }

    private fun extractArgbBitmap(retriever: MediaMetadataRetriever, timeUs: Long): Bitmap? {
        val raw = retriever.getFrameAtTime(timeUs, MediaMetadataRetriever.OPTION_CLOSEST)
            ?: retriever.getFrameAtTime(timeUs, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
            ?: return null

        val scaled = if (max(raw.width, raw.height) > 480) {
            val ratio = 480f / max(raw.width, raw.height)
            val w = (raw.width * ratio).roundToInt().coerceAtLeast(1)
            val h = (raw.height * ratio).roundToInt().coerceAtLeast(1)
            val s = Bitmap.createScaledBitmap(raw, w, h, true)
            if (s !== raw) raw.recycle()
            s
        } else {
            raw
        }

        return if (scaled.config != Bitmap.Config.ARGB_8888) {
            val argb = scaled.copy(Bitmap.Config.ARGB_8888, false)
            scaled.recycle()
            argb
        } else {
            scaled
        }
    }

    private fun encodeThumbnail(bitmap: Bitmap): String {
        val out = ByteArrayOutputStream()
        bitmap.compress(Bitmap.CompressFormat.JPEG, 78, out)
        val b64 = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
        return "data:image/jpeg;base64,$b64"
    }
}
