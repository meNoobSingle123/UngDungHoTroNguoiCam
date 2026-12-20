package com.nguoicam.app.video

import android.content.Context
import android.graphics.Matrix
import android.graphics.SurfaceTexture
import android.media.MediaPlayer
import android.os.Build
import android.view.Surface
import android.view.TextureView
import android.widget.FrameLayout
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.ViewManager
import com.facebook.react.uimanager.annotations.ReactProp

/**
 * Lightweight offline MP4 player reading uncompressed assets from `assets/dictionary-videos/`.
 * Auto-plays once on open, stops cleanly on completion (emitting `HandTalkSignVideoCompleted`),
 * supports explicit tap-to-replay (`replayToken`), pause/resume, muted playback (never interrupts TTS),
 * and 0.5x slow motion.
 */
class SignAssetVideoView(context: Context) : FrameLayout(context), TextureView.SurfaceTextureListener {

    private val textureView = TextureView(context)
    private var mediaPlayer: MediaPlayer? = null
    private var activeSurface: Surface? = null
    private var assetPath: String? = null
    private var isPaused: Boolean = false
    private var isSlowMotion: Boolean = false
    private var hasCompleted: Boolean = false
    private var lastReplayToken: Int = 0
    private var videoWidth: Int = 0
    private var videoHeight: Int = 0
    private var isPrepared: Boolean = false

    init {
        textureView.surfaceTextureListener = this
        addView(
            textureView,
            LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT)
        )
    }

    private fun emitCompleted(path: String) {
        val rc = context as? ReactContext ?: return
        if (!rc.hasActiveReactInstance()) return
        try {
            val map = Arguments.createMap()
            map.putString("assetPath", path)
            rc.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                .emit("HandTalkSignVideoCompleted", map)
        } catch (_: Exception) {
            // Safe guard if React instance is tearing down
        }
    }

    fun setAssetPath(path: String?) {
        val next = path?.trim()?.takeIf { it.isNotEmpty() }
        if (next == assetPath) return
        assetPath = next
        hasCompleted = false
        if (textureView.isAvailable) {
            preparePlayer()
        }
    }

    fun setPaused(paused: Boolean) {
        isPaused = paused
        val mp = mediaPlayer ?: return
        if (!isPrepared) return
        try {
            if (paused) {
                if (mp.isPlaying) mp.pause()
            } else {
                if (hasCompleted) {
                    mp.seekTo(0)
                    hasCompleted = false
                }
                applyPlaybackSpeed(mp)
                if (!mp.isPlaying) mp.start()
            }
        } catch (_: Exception) {
            // Safe guard against transient MediaPlayer state
        }
    }

    fun setReplayToken(token: Int) {
        if (token == lastReplayToken) return
        lastReplayToken = token
        isPaused = false
        hasCompleted = false
        val mp = mediaPlayer
        if (mp != null && isPrepared) {
            try {
                mp.seekTo(0)
                applyPlaybackSpeed(mp)
                if (!mp.isPlaying) mp.start()
            } catch (_: Exception) {
                preparePlayer()
            }
        } else if (textureView.isAvailable && assetPath != null) {
            preparePlayer()
        }
    }

    fun setSlowMotion(slow: Boolean) {
        isSlowMotion = slow
        val mp = mediaPlayer ?: return
        if (!isPrepared) return
        applyPlaybackSpeed(mp)
    }

    private fun applyPlaybackSpeed(mp: MediaPlayer) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            try {
                val wasPlaying = mp.isPlaying
                val params = mp.playbackParams
                params.speed = if (isSlowMotion) 0.5f else 1.0f
                mp.playbackParams = params
                if (!wasPlaying && isPaused && mp.isPlaying) {
                    mp.pause()
                }
            } catch (_: Exception) {
                // Some codecs ignore speed changes; keep normal playback safely
            }
        }
    }

    private fun updateAspectTransform() {
        val vw = videoWidth.toFloat()
        val vh = videoHeight.toFloat()
        val cw = textureView.width.toFloat()
        val ch = textureView.height.toFloat()
        if (vw <= 0f || vh <= 0f || cw <= 0f || ch <= 0f) return

        val viewRatio = cw / ch
        val videoRatio = vw / vh
        val scaleX: Float
        val scaleY: Float
        if (videoRatio > viewRatio) {
            scaleX = 1f
            scaleY = viewRatio / videoRatio
        } else {
            scaleX = videoRatio / viewRatio
            scaleY = 1f
        }
        val matrix = Matrix()
        matrix.setScale(scaleX, scaleY, cw / 2f, ch / 2f)
        textureView.setTransform(matrix)
    }

    private fun preparePlayer() {
        releasePlayer()
        val path = assetPath ?: return
        val st = textureView.surfaceTexture ?: return
        try {
            val afd = context.assets.openFd(path)
            val surface = Surface(st)
            activeSurface = surface
            val mp = MediaPlayer()
            mediaPlayer = mp
            mp.setDataSource(afd.fileDescriptor, afd.startOffset, afd.length)
            afd.close()
            mp.setSurface(surface)
            mp.isLooping = false
            mp.setVolume(0f, 0f)
            mp.setOnVideoSizeChangedListener { _, w, h ->
                videoWidth = w
                videoHeight = h
                post { updateAspectTransform() }
            }
            mp.setOnCompletionListener {
                hasCompleted = true
                isPaused = true
                post { emitCompleted(path) }
            }
            mp.setOnPreparedListener { preparedMp ->
                isPrepared = true
                hasCompleted = false
                videoWidth = preparedMp.videoWidth
                videoHeight = preparedMp.videoHeight
                post { updateAspectTransform() }
                if (!isPaused) {
                    applyPlaybackSpeed(preparedMp)
                    preparedMp.start()
                }
            }
            mp.prepareAsync()
        } catch (_: Exception) {
            releasePlayer()
        }
    }

    fun releasePlayer() {
        isPrepared = false
        try {
            mediaPlayer?.stop()
        } catch (_: Exception) {}
        try {
            mediaPlayer?.release()
        } catch (_: Exception) {}
        mediaPlayer = null
        try {
            activeSurface?.release()
        } catch (_: Exception) {}
        activeSurface = null
    }

    override fun onSurfaceTextureAvailable(surface: SurfaceTexture, width: Int, height: Int) {
        preparePlayer()
    }

    override fun onSurfaceTextureSizeChanged(surface: SurfaceTexture, width: Int, height: Int) {
        updateAspectTransform()
    }

    override fun onSurfaceTextureDestroyed(surface: SurfaceTexture): Boolean {
        releasePlayer()
        return true
    }

    override fun onSurfaceTextureUpdated(surface: SurfaceTexture) {}
}

class SignVideoViewManager : SimpleViewManager<SignAssetVideoView>() {
    override fun getName(): String = "HandTalkSignVideoView"

    override fun createViewInstance(reactContext: ThemedReactContext): SignAssetVideoView =
        SignAssetVideoView(reactContext)

    @ReactProp(name = "assetPath")
    fun setAssetPath(view: SignAssetVideoView, assetPath: String?) {
        view.setAssetPath(assetPath)
    }

    @ReactProp(name = "paused", defaultBoolean = false)
    fun setPaused(view: SignAssetVideoView, paused: Boolean) {
        view.setPaused(paused)
    }

    @ReactProp(name = "slowMotion", defaultBoolean = false)
    fun setSlowMotion(view: SignAssetVideoView, slowMotion: Boolean) {
        view.setSlowMotion(slowMotion)
    }

    @ReactProp(name = "replayToken", defaultInt = 0)
    fun setReplayToken(view: SignAssetVideoView, replayToken: Int) {
        view.setReplayToken(replayToken)
    }

    override fun onDropViewInstance(view: SignAssetVideoView) {
        view.releasePlayer()
        super.onDropViewInstance(view)
    }
}

class SignVideoModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "HandTalkSignVideo"

    @ReactMethod
    fun addListener(eventName: String) {}

    @ReactMethod
    fun removeListeners(count: Int) {}

    @ReactMethod
    fun listAvailableVideos(promise: Promise) {
        try {
            val files = reactApplicationContext.assets.list("dictionary-videos") ?: emptyArray()
            val arr = Arguments.createArray()
            for (name in files) {
                if (name.endsWith(".mp4", ignoreCase = true)) {
                    arr.pushString(name.removeSuffix(".mp4"))
                }
            }
            promise.resolve(arr)
        } catch (_: Exception) {
            promise.resolve(Arguments.createArray())
        }
    }
}

class SignVideoPackage : ReactPackage {
    @Suppress("OVERRIDE_DEPRECATION")
    override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
        listOf(SignVideoModule(reactContext))

    @Suppress("OVERRIDE_DEPRECATION")
    override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
        listOf(SignVideoViewManager())
}
