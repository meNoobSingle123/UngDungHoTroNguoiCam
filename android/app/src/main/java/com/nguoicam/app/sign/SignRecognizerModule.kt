package com.nguoicam.app.sign

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import org.json.JSONObject
import java.util.concurrent.Executors

class SignRecognizerModule(
    private val reactAppContext: ReactApplicationContext
) : ReactContextBaseJavaModule(reactAppContext) {

    companion object {
        private const val PICK_VIDEO_REQUEST_CODE = 49201
    }

    private val videoExecutor = Executors.newSingleThreadExecutor()
    private var pendingPickPromise: Promise? = null
    private var pendingModelMode: String = "ctc_v3"

    private val activityListener = object : BaseActivityEventListener() {
        override fun onActivityResult(
            activity: Activity,
            requestCode: Int,
            resultCode: Int,
            data: Intent?
        ) {
            if (requestCode != PICK_VIDEO_REQUEST_CODE) return
            val promise = pendingPickPromise ?: return
            pendingPickPromise = null
            val mode = pendingModelMode

            if (resultCode != Activity.RESULT_OK || data?.data == null) {
                val cancelled = Arguments.createMap().apply {
                    putBoolean("cancelled", true)
                }
                promise.resolve(cancelled)
                return
            }

            val uri = data.data!!
            val label = resolveUriDisplayName(uri)
            videoExecutor.execute {
                try {
                    emitVideoProgress(5, label)
                    val res = SignVideoAnalyzer.analyzeFromUri(
                        reactAppContext,
                        uri,
                        label,
                        mode
                    ) { pct ->
                        emitVideoProgress(pct, label)
                    }
                    promise.resolve(res)
                } catch (t: Throwable) {
                    promise.reject("VIDEO_ANALYZE_ERROR", t.message ?: "Lỗi phân tích video", t)
                }
            }
        }
    }

    init {
        reactAppContext.addActivityEventListener(activityListener)
    }

    override fun getName(): String = "SignRecognizer"

    @ReactMethod
    fun pickAndAnalyzeVideo(modelMode: String, promise: Promise) {
        val activity = reactAppContext.currentActivity
        if (activity == null) {
            promise.reject("NO_ACTIVITY", "Không tìm thấy Activity để mở trình chọn video")
            return
        }
        if (pendingPickPromise != null) {
            promise.reject("PICK_IN_PROGRESS", "Đang chờ chọn video")
            return
        }

        pendingPickPromise = promise
        pendingModelMode = if (modelMode == "isolated_20") "isolated_20" else "ctc_v3"

        try {
            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "video/*"
            }
            activity.startActivityForResult(intent, PICK_VIDEO_REQUEST_CODE)
        } catch (t: Throwable) {
            pendingPickPromise = null
            promise.reject("PICK_LAUNCH_ERROR", t.message, t)
        }
    }

    @ReactMethod
    fun analyzeSampleVideo(assetFileName: String, modelMode: String, promise: Promise) {
        val mode = if (modelMode == "isolated_20") "isolated_20" else "ctc_v3"
        videoExecutor.execute {
            try {
                emitVideoProgress(5, assetFileName)
                val res = SignVideoAnalyzer.analyzeFromAsset(
                    reactAppContext,
                    assetFileName,
                    mode
                ) { pct ->
                    emitVideoProgress(pct, assetFileName)
                }
                promise.resolve(res)
            } catch (t: Throwable) {
                promise.reject("SAMPLE_VIDEO_ERROR", t.message ?: "Lỗi chạy video mẫu", t)
            }
        }
    }

    @ReactMethod
    fun getModelInfo(promise: Promise) {
        try {
            val extractor = SignFeatureExtractor(reactAppContext)
            val ctc = CtcV3InferenceEngine(reactAppContext)
            try {
                val prep = JSONObject(extractor.preprocessingJson)
                val labelsArr = Arguments.createArray()
                for (label in extractor.labels) {
                    labelsArr.pushString(label)
                }
                val result = Arguments.createMap().apply {
                    putArray("labels", labelsArr)
                    putInt("numFrames", prep.optInt("num_frames", SignFeatureExtractor.NUM_FRAMES))
                    putInt("featureSize", prep.optInt("feature_size", SignFeatureExtractor.FEATURE_SIZE))
                    putString("featureVersion", prep.optString("feature_version", "hands_xy_screen_v1"))
                    putInt("ctcNumClasses", ctc.numClasses)
                    putInt("ctcFeatureSize", CtcV3InferenceEngine.FEATURE_DIM)
                }
                promise.resolve(result)
            } finally {
                extractor.close()
            }
        } catch (t: Throwable) {
            promise.reject("SIGN_MODEL_INFO_ERROR", t.message, t)
        }
    }

    private fun resolveUriDisplayName(uri: Uri): String {
        return try {
            reactAppContext.contentResolver.query(uri, null, null, null, null)?.use { cursor ->
                val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (idx >= 0 && cursor.moveToFirst()) {
                    cursor.getString(idx)
                } else null
            } ?: uri.lastPathSegment ?: "video.mp4"
        } catch (_: Throwable) {
            uri.lastPathSegment ?: "video.mp4"
        }
    }

    private fun emitVideoProgress(progress: Int, videoName: String) {
        if (!reactAppContext.hasActiveReactInstance()) return
        val params = Arguments.createMap().apply {
            putString("type", "videoProgress")
            putInt("progress", progress)
            putString("videoName", videoName)
        }
        reactAppContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit(SignCameraPreviewView.EVENT_NAME, params)
    }
}
