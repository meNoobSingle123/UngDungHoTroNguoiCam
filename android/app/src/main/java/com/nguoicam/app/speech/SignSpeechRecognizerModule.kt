package com.nguoicam.app.speech

import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.uimanager.ViewManager
import kotlin.math.max
import kotlin.math.min

/**
 * Continuous Vietnamese Speech-to-Text native module built on Android's SpeechRecognizer.
 *
 * Key production safeguards:
 * - All SpeechRecognizer calls run strictly on Android's Main Looper (prevents thread crashes).
 * - Automatically stitches long/multi-sentence speech by restarting after phrase finalization
 *   or transient silence/no-match while the user keeps listening active.
 * - Streams real-time RMS microphone loudness (0..1) so deaf users get instant visual feedback.
 * - Releases the microphone cleanly on stop(), app pause, and Catalyst destroy.
 */
class SignSpeechRecognizerModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext), LifecycleEventListener {

    private val mainHandler = Handler(Looper.getMainLooper())
    private var recognizer: SpeechRecognizer? = null
    private var isListeningRequested = false
    private var preferOfflineMode = false
    private var activeLocale = "vi-VN"
    private var sessionGeneration = 0
    private var lastRmsEmitMs = 0L
    private var consecutiveUnknownErrors = 0

    init {
        reactContext.addLifecycleEventListener(this)
    }

    override fun getName(): String = "HandTalkSpeechToText"

    @ReactMethod
    fun addListener(eventName: String) {
        // Required by NativeEventEmitter
    }

    @ReactMethod
    fun removeListeners(count: Int) {
        // Required by NativeEventEmitter
    }

    @ReactMethod
    fun isAvailable(promise: Promise) {
        mainHandler.post {
            try {
                val available = SpeechRecognizer.isRecognitionAvailable(reactContext)
                promise.resolve(available)
            } catch (_: Exception) {
                promise.resolve(false)
            }
        }
    }

    @ReactMethod
    fun startListening(locale: String?, preferOffline: Boolean, promise: Promise) {
        mainHandler.post {
            try {
                if (!SpeechRecognizer.isRecognitionAvailable(reactContext)) {
                    promise.reject(
                        "SPEECH_UNAVAILABLE",
                        "Thiết bị này chưa bật dịch vụ nhận diện giọng nói của Google."
                    )
                    return@post
                }

                activeLocale = locale?.trim()?.takeIf { it.isNotEmpty() } ?: "vi-VN"
                preferOfflineMode = preferOffline
                isListeningRequested = true
                consecutiveUnknownErrors = 0
                sessionGeneration += 1
                val gen = sessionGeneration

                ensureRecognizerLocked()
                startListeningInternal(gen)
                emitEvent("state", "listening", null, 0.0)
                promise.resolve(null)
            } catch (ex: Exception) {
                isListeningRequested = false
                promise.reject(
                    "SPEECH_START_ERROR",
                    ex.message ?: "Không khởi động được micro nhận diện giọng nói.",
                    ex
                )
            }
        }
    }

    @ReactMethod
    fun stopListening(promise: Promise) {
        mainHandler.post {
            stopAndReleaseInternal(emitIdle = true)
            promise.resolve(null)
        }
    }

    private fun ensureRecognizerLocked() {
        if (recognizer != null) return
        val instance = SpeechRecognizer.createSpeechRecognizer(reactContext)
        instance.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {
                if (!isListeningRequested) return
                consecutiveUnknownErrors = 0
                emitEvent("state", "listening", null, 0.05)
            }

            override fun onBeginningOfSpeech() {}

            override fun onRmsChanged(rmsdB: Float) {
                if (!isListeningRequested) return
                val now = System.currentTimeMillis()
                if (now - lastRmsEmitMs < 65L) return
                lastRmsEmitMs = now
                // Android rmsdB typically ranges from -2dB (silence) to +10dB (loud voice)
                val normalized = min(1.0, max(0.0, ((rmsdB + 2.0) / 12.0)))
                emitEvent("rms", null, null, normalized)
            }

            override fun onBufferReceived(buffer: ByteArray?) {}

            override fun onEndOfSpeech() {
                if (!isListeningRequested) return
                emitEvent("rms", null, null, 0.0)
            }

            override fun onError(error: Int) {
                if (!isListeningRequested) return
                val gen = sessionGeneration
                when (error) {
                    // Natural pause or momentary silence -> seamlessly restart for long continuous speech
                    SpeechRecognizer.ERROR_NO_MATCH,
                    SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> {
                        scheduleRestart(gen, 180L)
                    }

                    SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> {
                        destroyRecognizerOnly()
                        scheduleRestart(gen, 260L)
                    }

                    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> {
                        stopAndReleaseInternal(emitIdle = false)
                        emitEvent(
                            "error",
                            "permission",
                            "Chưa có quyền Micro. Hãy cấp quyền Micro để nhận diện giọng nói.",
                            0.0
                        )
                    }

                    SpeechRecognizer.ERROR_NETWORK,
                    SpeechRecognizer.ERROR_NETWORK_TIMEOUT,
                    SpeechRecognizer.ERROR_SERVER,
                    SpeechRecognizer.ERROR_SERVER_DISCONNECTED -> {
                        stopAndReleaseInternal(emitIdle = false)
                        emitEvent(
                            "error",
                            "network",
                            "Không nhận được giọng nói khi ngoại tuyến (cần mạng hoặc gói tiếng Việt ngoại tuyến của Google). Mời bạn gõ trực tiếp bên dưới.",
                            0.0
                        )
                    }

                    SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED,
                    SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> {
                        stopAndReleaseInternal(emitIdle = false)
                        emitEvent(
                            "error",
                            "language",
                            "Máy chưa có gói nhận diện tiếng Việt (vi-VN). Mời bạn gõ trực tiếp bên dưới.",
                            0.0
                        )
                    }

                    SpeechRecognizer.ERROR_AUDIO -> {
                        stopAndReleaseInternal(emitIdle = false)
                        emitEvent(
                            "error",
                            "audio",
                            "Micro đang bị ứng dụng khác sử dụng hoặc không thu được âm thanh.",
                            0.0
                        )
                    }

                    else -> {
                        consecutiveUnknownErrors += 1
                        if (consecutiveUnknownErrors >= 3) {
                            stopAndReleaseInternal(emitIdle = false)
                            emitEvent(
                                "error",
                                "unknown",
                                "Dịch vụ nhận diện giọng nói trên máy đang bận. Mời bạn thử lại hoặc gõ trực tiếp bên dưới.",
                                0.0
                            )
                        } else {
                            destroyRecognizerOnly()
                            scheduleRestart(gen, 350L)
                        }
                    }
                }
            }

            override fun onResults(results: Bundle?) {
                if (!isListeningRequested) return
                val gen = sessionGeneration
                val matches = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                val best = matches?.firstOrNull()?.trim()
                if (!best.isNullOrEmpty()) {
                    emitEvent("final", null, best, 0.0)
                }
                // Keep listening continuously until user taps Stop
                scheduleRestart(gen, 160L)
            }

            override fun onPartialResults(partialResults: Bundle?) {
                if (!isListeningRequested) return
                val matches = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                val partial = matches?.firstOrNull()?.trim()
                if (!partial.isNullOrEmpty()) {
                    emitEvent("partial", null, partial, 0.0)
                }
            }

            override fun onEvent(eventType: Int, params: Bundle?) {}
        })
        recognizer = instance
    }

    private fun startListeningInternal(expectedGen: Int) {
        if (!isListeningRequested || expectedGen != sessionGeneration) return
        ensureRecognizerLocked()
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, activeLocale)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, activeLocale)
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, reactContext.packageName)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 2800L)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 2200L)
            if (preferOfflineMode) {
                putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
            }
        }
        try {
            recognizer?.startListening(intent)
        } catch (_: Exception) {
            destroyRecognizerOnly()
            ensureRecognizerLocked()
            recognizer?.startListening(intent)
        }
    }

    private fun scheduleRestart(expectedGen: Int, delayMs: Long) {
        mainHandler.postDelayed({
            if (!isListeningRequested || expectedGen != sessionGeneration) return@postDelayed
            try {
                startListeningInternal(expectedGen)
            } catch (_: Exception) {
                stopAndReleaseInternal(emitIdle = false)
                emitEvent(
                    "error",
                    "restart_failed",
                    "Micro tạm dừng đột ngột. Bạn có thể bấm nghe lại hoặc gõ trực tiếp.",
                    0.0
                )
            }
        }, delayMs)
    }

    private fun destroyRecognizerOnly() {
        try {
            recognizer?.cancel()
        } catch (_: Exception) {}
        try {
            recognizer?.destroy()
        } catch (_: Exception) {}
        recognizer = null
    }

    private fun stopAndReleaseInternal(emitIdle: Boolean) {
        isListeningRequested = false
        sessionGeneration += 1
        mainHandler.removeCallbacksAndMessages(null)
        destroyRecognizerOnly()
        if (emitIdle) {
            emitEvent("state", "idle", null, 0.0)
        }
    }

    private fun emitEvent(type: String, code: String?, text: String?, rms: Double) {
        if (!reactContext.hasActiveReactInstance()) return
        try {
            val map = Arguments.createMap().apply {
                putString("type", type)
                if (code != null) putString("code", code)
                if (text != null) putString("text", text)
                putDouble("rms", rms)
            }
            reactContext
                .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                .emit(EVENT_NAME, map)
        } catch (_: Exception) {
            // Safe guard if JS runtime is tearing down
        }
    }

    override fun onHostResume() {}

    override fun onHostPause() {
        mainHandler.post {
            if (isListeningRequested) {
                stopAndReleaseInternal(emitIdle = true)
            }
        }
    }

    override fun onHostDestroy() {
        mainHandler.post {
            stopAndReleaseInternal(emitIdle = false)
        }
    }

    override fun invalidate() {
        reactContext.removeLifecycleEventListener(this)
        mainHandler.post {
            stopAndReleaseInternal(emitIdle = false)
        }
        super.invalidate()
    }

    companion object {
        const val EVENT_NAME = "HandTalkSpeechToTextEvent"
    }
}

class SignSpeechRecognizerPackage : ReactPackage {
    @Suppress("OVERRIDE_DEPRECATION")
    override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
        listOf(SignSpeechRecognizerModule(reactContext))

    @Suppress("OVERRIDE_DEPRECATION")
    override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
        emptyList()
}
