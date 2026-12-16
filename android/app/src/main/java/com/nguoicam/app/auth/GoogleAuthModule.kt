package com.nguoicam.app.auth

import android.content.Context
import android.os.CancellationSignal
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.credentials.ClearCredentialStateRequest
import androidx.credentials.CredentialManager
import androidx.credentials.CredentialManagerCallback
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetCredentialResponse
import androidx.credentials.exceptions.ClearCredentialException
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.NoCredentialException
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.google.android.libraries.identity.googleid.GetGoogleIdOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import java.util.concurrent.Executors
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Native bridge providing:
 * 1) Official Android Credential Manager Google OAuth (ID token for Firebase Auth).
 * 2) Hardware-backed AndroidKeyStore AES-GCM encrypted key-value storage for refresh tokens.
 */
class GoogleAuthModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    private val authExecutor = Executors.newSingleThreadExecutor()

    override fun getName(): String = "HandTalkGoogleAuth"

    @ReactMethod
    fun signInWithGoogle(webClientId: String, promise: Promise) {
        val cleanClientId = webClientId.trim()
        if (cleanClientId.isEmpty()) {
            promise.reject("MISSING_CLIENT_ID", "Chưa cấu hình Google Web Client ID.")
            return
        }
        val activity = reactApplicationContext.currentActivity
        if (activity == null) {
            promise.reject("NO_ACTIVITY", "Không tìm thấy màn hình hiện tại để mở chọn tài khoản Google.")
            return
        }

        try {
            val googleIdOption = GetGoogleIdOption.Builder()
                .setFilterByAuthorizedAccounts(false)
                .setServerClientId(cleanClientId)
                .setAutoSelectEnabled(false)
                .build()

            val request = GetCredentialRequest.Builder()
                .addCredentialOption(googleIdOption)
                .build()

            val credentialManager = CredentialManager.create(activity)
            credentialManager.getCredentialAsync(
                context = activity,
                request = request,
                cancellationSignal = CancellationSignal(),
                executor = authExecutor,
                callback = object : CredentialManagerCallback<GetCredentialResponse, GetCredentialException> {
                    override fun onResult(result: GetCredentialResponse) {
                        try {
                            val credential = result.credential
                            if (credential is CustomCredential &&
                                credential.type == GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL
                            ) {
                                val googleCred = GoogleIdTokenCredential.createFrom(credential.data)
                                val map = Arguments.createMap().apply {
                                    putString("idToken", googleCred.idToken)
                                    putString("email", googleCred.id)
                                    if (!googleCred.displayName.isNullOrBlank()) {
                                        putString("displayName", googleCred.displayName)
                                    }
                                }
                                promise.resolve(map)
                            } else {
                                promise.reject(
                                    "UNSUPPORTED_CREDENTIAL",
                                    "Phản hồi đăng nhập Google không đúng định dạng."
                                )
                            }
                        } catch (ex: Exception) {
                            promise.reject("PARSE_ERROR", ex.message ?: "Không đọc được thông tin Google.", ex)
                        }
                    }

                    override fun onError(e: GetCredentialException) {
                        when (e) {
                            is GetCredentialCancellationException ->
                                promise.reject("CANCELLED", "Người dùng đã hủy chọn tài khoản Google.")
                            is NoCredentialException ->
                                promise.reject(
                                    "NO_GOOGLE_ACCOUNT",
                                    "Chưa có tài khoản Google trên máy hoặc cấu hình Google OAuth chưa khớp SHA-1."
                                )
                            else ->
                                promise.reject(
                                    "GOOGLE_SIGN_IN_FAILED",
                                    e.errorMessage?.toString() ?: e.message ?: "Đăng nhập Google thất bại."
                                )
                        }
                    }
                }
            )
        } catch (ex: Exception) {
            promise.reject("GOOGLE_INIT_ERROR", ex.message ?: "Không khởi tạo được Google Sign-In.", ex)
        }
    }

    @ReactMethod
    fun signOutGoogle(promise: Promise) {
        try {
            val credentialManager = CredentialManager.create(reactApplicationContext)
            credentialManager.clearCredentialStateAsync(
                request = ClearCredentialStateRequest(),
                cancellationSignal = CancellationSignal(),
                executor = authExecutor,
                callback = object : CredentialManagerCallback<Void?, ClearCredentialException> {
                    override fun onResult(result: Void?) {
                        promise.resolve(null)
                    }

                    override fun onError(e: ClearCredentialException) {
                        // Clearing credential state is best-effort on logout
                        promise.resolve(null)
                    }
                }
            )
        } catch (_: Exception) {
            promise.resolve(null)
        }
    }

    @ReactMethod
    fun saveSecureItem(key: String, value: String, promise: Promise) {
        try {
            val cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION)
            cipher.init(Cipher.ENCRYPT_MODE, getOrCreateSecretKey())
            val iv = cipher.iv
            val ciphertext = cipher.doFinal(value.toByteArray(StandardCharsets.UTF_8))
            val combined = ByteArray(iv.size + ciphertext.size)
            System.arraycopy(iv, 0, combined, 0, iv.size)
            System.arraycopy(ciphertext, 0, combined, iv.size, ciphertext.size)
            val encoded = Base64.encodeToString(combined, Base64.NO_WRAP)

            prefs().edit().putString(key, encoded).apply()
            promise.resolve(null)
        } catch (ex: Exception) {
            promise.reject("SECURE_WRITE_ERROR", ex.message ?: "Không thể lưu phiên bảo mật.", ex)
        }
    }

    @ReactMethod
    fun getSecureItem(key: String, promise: Promise) {
        try {
            val encoded = prefs().getString(key, null)
            if (encoded.isNullOrEmpty()) {
                promise.resolve(null)
                return
            }
            val combined = Base64.decode(encoded, Base64.NO_WRAP)
            if (combined.size <= GCM_IV_LENGTH) {
                promise.resolve(null)
                return
            }
            val iv = combined.copyOfRange(0, GCM_IV_LENGTH)
            val ciphertext = combined.copyOfRange(GCM_IV_LENGTH, combined.size)
            val cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateSecretKey(), GCMParameterSpec(GCM_TAG_BITS, iv))
            val plaintext = String(cipher.doFinal(ciphertext), StandardCharsets.UTF_8)
            promise.resolve(plaintext)
        } catch (_: Exception) {
            // Key invalidated (e.g. reinstall/backup restore) -> treat as logged out safely
            prefs().edit().remove(key).apply()
            promise.resolve(null)
        }
    }

    @ReactMethod
    fun deleteSecureItem(key: String, promise: Promise) {
        try {
            prefs().edit().remove(key).apply()
            promise.resolve(null)
        } catch (ex: Exception) {
            promise.reject("SECURE_DELETE_ERROR", ex.message ?: "Không thể xóa phiên bảo mật.", ex)
        }
    }

    private fun prefs() =
        reactApplicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    private fun getOrCreateSecretKey(): SecretKey {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val existing = keyStore.getKey(KEY_ALIAS, null) as? SecretKey
        if (existing != null) return existing

        val keyGenerator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        val spec = KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        keyGenerator.init(spec)
        return keyGenerator.generateKey()
    }

    companion object {
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val KEY_ALIAS = "handtalk_auth_aes_key_v1"
        private const val PREFS_NAME = "handtalk_secure_auth_prefs"
        private const val AES_GCM_TRANSFORMATION = "AES/GCM/NoPadding"
        private const val GCM_IV_LENGTH = 12
        private const val GCM_TAG_BITS = 128
    }
}
