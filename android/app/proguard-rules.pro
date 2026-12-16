# Add project specific ProGuard rules here.
# By default, the flags in this file are appended to flags specified
# in /usr/local/Cellar/android-sdk/24.3.3/tools/proguard/proguard-android.txt
# You can edit the include path and order by changing the proguardFiles
# directive in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# react-native-reanimated
-keep class com.swmansion.reanimated.** { *; }
-keep class com.facebook.react.turbomodule.** { *; }

# Add any project specific keep options here:

# HandTalk native recognizer, ViewManager & React Native bridges
-keep class com.nguoicam.app.** { *; }
-keepclassmembers class * {
    @com.facebook.react.bridge.ReactMethod <methods>;
    @com.facebook.react.uimanager.annotations.ReactProp <methods>;
}

# MediaPipe Tasks Vision & JNI
-keep class com.google.mediapipe.** { *; }
-dontwarn com.google.mediapipe.**

# Flogger (required by MediaPipe Graph.<clinit> FluentLogger.forEnclosingClass)
-keepattributes SourceFile,LineNumberTable
-keep class com.google.common.flogger.** { *; }
-keepnames class com.google.common.flogger.**
-dontwarn com.google.common.flogger.**
-dontwarn com.google.errorprone.annotations.**
-dontwarn javax.annotation.**

# Google AI Edge LiteRT (TensorFlow Lite Interpreter & JNI)
-keep class org.tensorflow.lite.** { *; }
-dontwarn org.tensorflow.lite.**
-keep class com.google.ai.edge.** { *; }
-dontwarn com.google.ai.edge.**

# AutoValue & Protobuf javalite (MediaPipe containers)
-keep class com.google.protobuf.** { *; }
-dontwarn com.google.protobuf.**
-keep @com.google.auto.value.AutoValue class * { *; }
-keep class com.google.auto.value.** { *; }

# Guava & ListenableFuture for CameraX/MediaPipe
-keep class com.google.common.util.concurrent.ListenableFuture { *; }
-dontwarn com.google.common.util.concurrent.**
-dontwarn org.codehaus.mojo.animal_sniffer.**

# CameraX config providers
-keep class androidx.camera.** { *; }
-keep class androidx.camera.camera2.** { *; }
-keepclassmembers class * implements androidx.camera.core.CameraXConfig$Provider { *; }

# Android Credential Manager & Google Identity OAuth
-keep class androidx.credentials.** { *; }
-keep class com.google.android.libraries.identity.googleid.** { *; }
-dontwarn androidx.credentials.**
-dontwarn com.google.android.libraries.identity.googleid.**
