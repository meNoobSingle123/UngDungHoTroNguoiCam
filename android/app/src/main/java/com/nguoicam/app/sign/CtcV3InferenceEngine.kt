package com.nguoicam.app.sign

import android.content.Context
import org.json.JSONArray
import java.io.FileInputStream
import java.nio.ByteOrder
import java.nio.channels.FileChannel
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt
import kotlin.math.tanh

data class CtcDecodeResult(
    val glosses: List<String>,
    val confidences: List<Float>,
    val meanConfidence: Float,
    val numFrames: Int
)

/**
 * Bit-exact on-device inference engine for `best_ctc_v3.keras`
 * (`VSL_Continuous_Sign_Language_Training.ipynb`: Conv1D -> LayerNorm -> Conv1D -> BiGRU -> Dense -> Dense).
 */
class CtcV3InferenceEngine(context: Context) {
    companion object {
        const val FEATURE_DIM = 300
        private const val HIDDEN = 128
        private const val GATES = 384 // 3 * 128 (z, r, h)
        private const val ASSET_DIR = "vsl_model"
    }

    val vocab: List<String>
    val numClasses: Int

    private val conv1K: FloatArray
    private val conv1B: FloatArray
    private val lnGamma: FloatArray
    private val lnBeta: FloatArray
    private val conv2K: FloatArray
    private val conv2B: FloatArray
    private val fwdK: FloatArray
    private val fwdRk: FloatArray
    private val fwdB0: FloatArray
    private val fwdB1: FloatArray
    private val bwdK: FloatArray
    private val bwdRk: FloatArray
    private val bwdB0: FloatArray
    private val bwdB1: FloatArray
    private val dense1K: FloatArray
    private val dense1B: FloatArray
    private val logitsK: FloatArray
    private val logitsB: FloatArray

    init {
        val vocabText = context.assets.open("$ASSET_DIR/ctc_v3_vocab.json")
            .bufferedReader()
            .use { it.readText() }
        val vocabJson = JSONArray(vocabText)
        val parsedVocab = ArrayList<String>(vocabJson.length())
        for (i in 0 until vocabJson.length()) {
            parsedVocab.add(vocabJson.getString(i))
        }
        vocab = parsedVocab

        val fd = context.assets.openFd("$ASSET_DIR/ctc_v3_weights.bin")
        val mapped = FileInputStream(fd.fileDescriptor).use { fis ->
            fis.channel.map(FileChannel.MapMode.READ_ONLY, fd.startOffset, fd.declaredLength)
        }
        mapped.order(ByteOrder.LITTLE_ENDIAN)

        val header = ByteArray(8)
        mapped.get(header)
        val magic = String(header, 0, 5, Charsets.US_ASCII)
        require(magic == "CTCV3") { "Invalid ctc_v3_weights.bin magic: $magic" }

        numClasses = mapped.int
        val hiddenCheck = mapped.int
        require(hiddenCheck == HIDDEN && numClasses == vocab.size) {
            "CTC V3 shape mismatch: classes=$numClasses vocab=${vocab.size} hidden=$hiddenCheck"
        }

        val fb = mapped.asFloatBuffer()
        fun readFloats(count: Int): FloatArray {
            val arr = FloatArray(count)
            fb.get(arr)
            return arr
        }

        conv1K = readFloats(5 * FEATURE_DIM * HIDDEN)
        conv1B = readFloats(HIDDEN)
        lnGamma = readFloats(HIDDEN)
        lnBeta = readFloats(HIDDEN)
        conv2K = readFloats(3 * HIDDEN * HIDDEN)
        conv2B = readFloats(HIDDEN)

        fwdK = readFloats(HIDDEN * GATES)
        fwdRk = readFloats(HIDDEN * GATES)
        fwdB0 = readFloats(GATES)
        fwdB1 = readFloats(GATES)

        bwdK = readFloats(HIDDEN * GATES)
        bwdRk = readFloats(HIDDEN * GATES)
        bwdB0 = readFloats(GATES)
        bwdB1 = readFloats(GATES)

        dense1K = readFloats(2 * HIDDEN * HIDDEN)
        dense1B = readFloats(HIDDEN)
        logitsK = readFloats(HIDDEN * numClasses)
        logitsB = readFloats(numClasses)
    }

    @Synchronized
    fun decodeSequence(frames: List<FloatArray>): CtcDecodeResult {
        val length = frames.size
        if (length == 0) {
            return CtcDecodeResult(emptyList(), emptyList(), 0f, 0)
        }

        val h1 = conv1dSameRelu(frames, length, 5, FEATURE_DIM, HIDDEN, conv1K, conv1B)
        layerNormInPlace(h1, length, HIDDEN, lnGamma, lnBeta, 0.001f)
        val h2 = conv1dSameReluList(h1, length, 3, HIDDEN, HIDDEN, conv2K, conv2B)

        val hFwd = gruSequence(h2, length, fwdK, fwdRk, fwdB0, fwdB1, reverse = false)
        val hBwd = gruSequence(h2, length, bwdK, bwdRk, bwdB0, bwdB1, reverse = true)

        val glosses = ArrayList<String>()
        val confidences = ArrayList<Float>()
        var prevToken = -1
        var currentSpanSumProb = 0f
        var currentSpanCount = 0

        val concat = FloatArray(2 * HIDDEN)
        val d1 = FloatArray(HIDDEN)
        val logits = FloatArray(numClasses)

        for (t in 0 until length) {
            System.arraycopy(hFwd[t], 0, concat, 0, HIDDEN)
            System.arraycopy(hBwd[t], 0, concat, HIDDEN, HIDDEN)

            // Dense 1 (256 -> 128, ReLU)
            System.arraycopy(dense1B, 0, d1, 0, HIDDEN)
            for (i in 0 until 2 * HIDDEN) {
                val v = concat[i]
                if (v == 0f) continue
                val base = i * HIDDEN
                for (o in 0 until HIDDEN) {
                    d1[o] += v * dense1K[base + o]
                }
            }
            for (o in 0 until HIDDEN) {
                if (d1[o] < 0f) d1[o] = 0f
            }

            // Logits Dense (128 -> 3457, linear)
            System.arraycopy(logitsB, 0, logits, 0, numClasses)
            for (i in 0 until HIDDEN) {
                val v = d1[i]
                if (v == 0f) continue
                val base = i * numClasses
                for (c in 0 until numClasses) {
                    logits[c] += v * logitsK[base + c]
                }
            }

            var bestIdx = 0
            var maxLogit = logits[0]
            for (c in 1 until numClasses) {
                val lv = logits[c]
                if (lv > maxLogit) {
                    maxLogit = lv
                    bestIdx = c
                }
            }

            var expSum = 0.0
            for (c in 0 until numClasses) {
                val diff = logits[c] - maxLogit
                if (diff > -30f) {
                    expSum += exp(diff.toDouble())
                }
            }
            val bestProb = if (expSum > 0.0) (1.0 / expSum).toFloat() else 0f

            if (bestIdx != prevToken) {
                if (prevToken > 0 && currentSpanCount > 0) {
                    confidences.add(currentSpanSumProb / currentSpanCount)
                }
                if (bestIdx > 0) {
                    val gloss = vocab.getOrElse(bestIdx) { "" }
                    if (gloss.isNotEmpty()) {
                        glosses.add(gloss)
                        currentSpanSumProb = bestProb
                        currentSpanCount = 1
                    } else {
                        currentSpanSumProb = 0f
                        currentSpanCount = 0
                    }
                } else {
                    currentSpanSumProb = 0f
                    currentSpanCount = 0
                }
                prevToken = bestIdx
            } else if (bestIdx > 0 && currentSpanCount > 0) {
                currentSpanSumProb += bestProb
                currentSpanCount += 1
            }
        }

        if (prevToken > 0 && currentSpanCount > 0 && confidences.size < glosses.size) {
            confidences.add(currentSpanSumProb / currentSpanCount)
        }

        val meanConf = if (confidences.isNotEmpty()) {
            confidences.sum() / confidences.size
        } else {
            0f
        }

        return CtcDecodeResult(
            glosses = glosses,
            confidences = confidences,
            meanConfidence = meanConf,
            numFrames = length
        )
    }

    private fun conv1dSameRelu(
        x: List<FloatArray>,
        length: Int,
        kw: Int,
        cin: Int,
        cout: Int,
        kernel: FloatArray,
        bias: FloatArray
    ): Array<FloatArray> {
        val pad = kw / 2
        return Array(length) { t ->
            val out = bias.copyOf()
            for (k in 0 until kw) {
                val srcT = t + k - pad
                if (srcT < 0 || srcT >= length) continue
                val row = x[srcT]
                val kBase = k * cin * cout
                for (i in 0 until cin) {
                    val v = row[i]
                    if (v == 0f) continue
                    val wBase = kBase + i * cout
                    for (o in 0 until cout) {
                        out[o] += v * kernel[wBase + o]
                    }
                }
            }
            for (o in 0 until cout) {
                if (out[o] < 0f) out[o] = 0f
            }
            out
        }
    }

    private fun conv1dSameReluList(
        x: Array<FloatArray>,
        length: Int,
        kw: Int,
        cin: Int,
        cout: Int,
        kernel: FloatArray,
        bias: FloatArray
    ): Array<FloatArray> {
        val pad = kw / 2
        return Array(length) { t ->
            val out = bias.copyOf()
            for (k in 0 until kw) {
                val srcT = t + k - pad
                if (srcT < 0 || srcT >= length) continue
                val row = x[srcT]
                val kBase = k * cin * cout
                for (i in 0 until cin) {
                    val v = row[i]
                    if (v == 0f) continue
                    val wBase = kBase + i * cout
                    for (o in 0 until cout) {
                        out[o] += v * kernel[wBase + o]
                    }
                }
            }
            for (o in 0 until cout) {
                if (out[o] < 0f) out[o] = 0f
            }
            out
        }
    }

    private fun layerNormInPlace(
        x: Array<FloatArray>,
        length: Int,
        dim: Int,
        gamma: FloatArray,
        beta: FloatArray,
        eps: Float
    ) {
        for (t in 0 until length) {
            val row = x[t]
            var sum = 0f
            for (i in 0 until dim) sum += row[i]
            val mean = sum / dim
            var varSum = 0f
            for (i in 0 until dim) {
                val d = row[i] - mean
                varSum += d * d
            }
            val invStd = 1.0f / sqrt(varSum / dim + eps)
            for (i in 0 until dim) {
                row[i] = (row[i] - mean) * invStd * gamma[i] + beta[i]
            }
        }
    }

    private fun gruSequence(
        x: Array<FloatArray>,
        length: Int,
        kernel: FloatArray,
        recKernel: FloatArray,
        b0: FloatArray,
        b1: FloatArray,
        reverse: Boolean
    ): Array<FloatArray> {
        val out = Array(length) { FloatArray(HIDDEN) }
        val h = FloatArray(HIDDEN)
        val xProj = FloatArray(GATES)
        val hProj = FloatArray(GATES)

        val indices = if (reverse) (length - 1 downTo 0) else (0 until length)
        for (t in indices) {
            val row = x[t]
            System.arraycopy(b0, 0, xProj, 0, GATES)
            for (i in 0 until HIDDEN) {
                val v = row[i]
                if (v == 0f) continue
                val base = i * GATES
                for (g in 0 until GATES) {
                    xProj[g] += v * kernel[base + g]
                }
            }

            System.arraycopy(b1, 0, hProj, 0, GATES)
            for (i in 0 until HIDDEN) {
                val hv = h[i]
                if (hv == 0f) continue
                val base = i * GATES
                for (g in 0 until GATES) {
                    hProj[g] += hv * recKernel[base + g]
                }
            }

            for (u in 0 until HIDDEN) {
                val z = sigmoid(xProj[u] + hProj[u])
                val r = sigmoid(xProj[HIDDEN + u] + hProj[HIDDEN + u])
                val hh = tanh(xProj[2 * HIDDEN + u] + r * hProj[2 * HIDDEN + u])
                h[u] = z * h[u] + (1.0f - z) * hh
            }
            System.arraycopy(h, 0, out[t], 0, HIDDEN)
        }
        return out
    }

    private fun sigmoid(x: Float): Float {
        val clipped = min(max(x, -40f), 40f)
        return (1.0f / (1.0f + exp(-clipped)))
    }
}
