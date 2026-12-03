package com.nguoicam.app.sign

import android.content.Context
import android.content.res.AssetFileDescriptor
import com.google.mediapipe.tasks.components.containers.NormalizedLandmark
import org.json.JSONArray
import org.tensorflow.lite.Interpreter
import java.io.FileInputStream
import java.nio.MappedByteBuffer
import java.nio.channels.FileChannel
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Exact Android port of `hands_xy_screen_v1` (30 x 128) and TFLite runner for `sign_model.tflite`.
 */
class SignFeatureExtractor(context: Context) {
    companion object {
        const val NUM_FRAMES = 30
        const val FEATURE_SIZE = 128
        private const val MIN_WINDOW_FRAMES = 12
        private const val MAX_MISSING_STREAK = 6
        private const val ASSET_DIR = "vsl_model"
    }

    val labels: List<String>
    val preprocessingJson: String
    private val interpreter: Interpreter
    private val frameBuffer = ArrayDeque<FloatArray>(NUM_FRAMES)
    private var missingStreak = 0

    init {
        val assetManager = context.assets
        val labelsText = assetManager.open("$ASSET_DIR/labels.json").bufferedReader().use { it.readText() }
        val labelsArray = JSONArray(labelsText)
        val parsedLabels = ArrayList<String>(labelsArray.length())
        for (i in 0 until labelsArray.length()) {
            parsedLabels.add(labelsArray.getString(i))
        }
        labels = parsedLabels

        preprocessingJson = assetManager.open("$ASSET_DIR/preprocessing.json").bufferedReader().use { it.readText() }

        val modelBuffer = loadAssetByteBuffer(context, "$ASSET_DIR/sign_model.tflite")
        val options = Interpreter.Options().apply {
            setNumThreads(2)
        }
        interpreter = Interpreter(modelBuffer, options)
    }

    private fun loadAssetByteBuffer(context: Context, assetPath: String): MappedByteBuffer {
        val fd: AssetFileDescriptor = context.assets.openFd(assetPath)
        FileInputStream(fd.fileDescriptor).use { input ->
            val channel = input.channel
            return channel.map(FileChannel.MapMode.READ_ONLY, fd.startOffset, fd.declaredLength)
        }
    }

    /**
     * Converts up to 2 MediaPipe hand landmark sets into the 128-dim `hands_xy_screen_v1` vector.
     */
    fun extractFrameFeature(handsLandmarks: List<List<NormalizedLandmark>>): FloatArray {
        val out = FloatArray(FEATURE_SIZE)
        if (handsLandmarks.isEmpty()) {
            return out
        }

        val sortedHands = handsLandmarks
            .filter { it.size >= 21 }
            .sortedBy { it[0].x() }
            .take(2)

        if (sortedHands.isEmpty()) {
            return out
        }

        var sumX = 0f
        var sumY = 0f
        var count = 0
        var minX = Float.POSITIVE_INFINITY
        var maxX = Float.NEGATIVE_INFINITY
        var minY = Float.POSITIVE_INFINITY
        var maxY = Float.NEGATIVE_INFINITY

        for (hand in sortedHands) {
            for (i in 0 until 21) {
                val lm = hand[i]
                val x = lm.x()
                val y = lm.y()
                sumX += x
                sumY += y
                count += 1
                if (x < minX) minX = x
                if (x > maxX) maxX = x
                if (y < minY) minY = y
                if (y > maxY) maxY = y
            }
        }

        val centerX = sumX / count
        val centerY = sumY / count
        val spanX = maxX - minX
        val spanY = maxY - minY
        val scale = max(max(spanX, spanY), 0.12f)

        for (handIdx in sortedHands.indices) {
            val hand = sortedHands[handIdx]
            val baseOffset = handIdx * 63
            for (lmIdx in 0 until 21) {
                val lm = hand[lmIdx]
                val idx = baseOffset + lmIdx * 3
                out[idx] = (lm.x() - centerX) / scale
                out[idx + 1] = (lm.y() - centerY) / scale
                out[idx + 2] = lm.z() / scale
            }
            out[126 + handIdx] = 1.0f
        }

        return out
    }

    @Synchronized
    fun resetBuffer() {
        frameBuffer.clear()
        missingStreak = 0
    }

    /**
     * Pushes a frame feature vector and returns [NUM_FRAMES x FEATURE_SIZE] when enough frames exist.
     */
    @Synchronized
    fun pushAndMaybeBuildWindow(handsLandmarks: List<List<NormalizedLandmark>>): Array<FloatArray>? {
        if (handsLandmarks.isEmpty()) {
            missingStreak += 1
            if (missingStreak >= MAX_MISSING_STREAK) {
                frameBuffer.clear()
            }
            return null
        }

        missingStreak = 0
        val feat = extractFrameFeature(handsLandmarks)
        if (frameBuffer.size >= NUM_FRAMES) {
            frameBuffer.removeFirst()
        }
        frameBuffer.addLast(feat)

        if (frameBuffer.size < MIN_WINDOW_FRAMES) {
            return null
        }

        val snapshot = frameBuffer.toList()
        if (snapshot.size == NUM_FRAMES) {
            return snapshot.toTypedArray()
        }

        // Uniformly resample recent frames across 30 steps to match Colab's `np.linspace`.
        val lastIdx = (snapshot.size - 1).toFloat()
        return Array(NUM_FRAMES) { i ->
            val pos = ((i.toFloat() / (NUM_FRAMES - 1)) * lastIdx).roundToInt().coerceIn(0, snapshot.size - 1)
            snapshot[pos]
        }
    }

    @Synchronized
    fun runInference(window: Array<FloatArray>): FloatArray {
        val input = arrayOf(window)
        val output = Array(1) { FloatArray(labels.size) }
        interpreter.run(input, output)
        return output[0]
    }

    @Synchronized
    fun runZeroSmokeTest(): Pair<IntArray, IntArray> {
        val inputShape = interpreter.getInputTensor(0).shape()
        val outputShape = interpreter.getOutputTensor(0).shape()
        val dummyWindow = Array(NUM_FRAMES) { FloatArray(FEATURE_SIZE) }
        runInference(dummyWindow)
        return inputShape to outputShape
    }

    @Synchronized
    fun close() {
        interpreter.close()
    }
}
