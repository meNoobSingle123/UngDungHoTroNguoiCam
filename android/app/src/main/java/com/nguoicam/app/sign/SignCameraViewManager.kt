package com.nguoicam.app.sign

import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.annotations.ReactProp

class SignCameraViewManager(
    private val reactAppContext: ReactApplicationContext
) : SimpleViewManager<SignCameraPreviewView>() {
    override fun getName(): String = "SignCameraPreview"

    override fun createViewInstance(reactContext: ThemedReactContext): SignCameraPreviewView {
        return SignCameraPreviewView(reactAppContext)
    }

    @ReactProp(name = "active")
    fun setActive(view: SignCameraPreviewView, active: Boolean) {
        view.setCameraActive(active)
    }

    @ReactProp(name = "facing")
    fun setFacing(view: SignCameraPreviewView, facing: String?) {
        view.setCameraFacing(facing)
    }

    @ReactProp(name = "modelMode")
    fun setModelMode(view: SignCameraPreviewView, modelMode: String?) {
        view.setModelMode(modelMode)
    }

    override fun onAfterUpdateTransaction(view: SignCameraPreviewView) {
        super.onAfterUpdateTransaction(view)
        view.applyConfig()
    }

    override fun onDropViewInstance(view: SignCameraPreviewView) {
        view.release()
        super.onDropViewInstance(view)
    }
}
