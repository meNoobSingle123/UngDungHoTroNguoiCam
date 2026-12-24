import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import {
  hapticLight,
  hapticSuccess,
  hapticWarning,
} from '../../core/haptics/hapticFeedback.ts';
import { AppText, useAppTheme } from '../../core/theme/ThemeProvider.tsx';
import {
  sendResetPasswordEmail,
  signInWithEmailAccount,
  signInWithGoogleAccount,
  signUpWithEmailAccount,
} from './accountSyncService.ts';
import { isGoogleOAuthConfigured } from './authConfig.ts';

export type AccountAuthMode = 'login' | 'register' | 'reset';

export interface AccountAuthModalProps {
  visible: boolean;
  initialMode?: AccountAuthMode;
  onClose: () => void;
  onSuccess?: () => void;
}

export function AccountAuthModal({
  visible,
  initialMode = 'login',
  onClose,
  onSuccess,
}: AccountAuthModalProps): React.ReactElement | null {
  const theme = useAppTheme();
  const highContrast = theme.isHighContrast;

  const [mode, setMode] = useState<AccountAuthMode>(initialMode);
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [keyboardHeight, setKeyboardHeight] = useState(0);

  const googleEnabled = isGoogleOAuthConfigured();

  useEffect(() => {
    if (visible) {
      setMode(initialMode);
      setErrorMsg(null);
      setInfoMsg(null);
      setPassword('');
      setConfirmPassword('');
      setShowPassword(false);
    }
  }, [visible, initialMode]);

  useEffect(() => {
    const showSub = Keyboard.addListener('keyboardDidShow', (e) => {
      setKeyboardHeight(e.endCoordinates?.height ?? 0);
    });
    const hideSub = Keyboard.addListener('keyboardDidHide', () => {
      setKeyboardHeight(0);
    });
    return () => {
      showSub?.remove();
      hideSub?.remove();
    };
  }, []);

  if (!visible) return null;

  const switchMode = (next: AccountAuthMode) => {
    hapticLight();
    setMode(next);
    setErrorMsg(null);
    setInfoMsg(null);
  };

  const handleEmailSubmit = async () => {
    if (busy || googleBusy) return;
    Keyboard.dismiss();
    setErrorMsg(null);
    setInfoMsg(null);

    const cleanEmail = email.trim();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      setErrorMsg('Vui lòng nhập địa chỉ email hợp lệ.');
      return;
    }

    if (mode === 'reset') {
      setBusy(true);
      try {
        await sendResetPasswordEmail(cleanEmail);
        hapticSuccess();
        setInfoMsg(
          'Đã gửi liên kết đặt lại mật khẩu tới email của bạn. Hãy kiểm tra hộp thư (kể cả mục Thư rác).'
        );
      } catch (err) {
        hapticWarning();
        setErrorMsg(err instanceof Error ? err.message : 'Không thể gửi email khôi phục.');
      } finally {
        setBusy(false);
      }
      return;
    }

    if (password.length < 6) {
      setErrorMsg('Mật khẩu cần ít nhất 6 ký tự.');
      return;
    }

    if (mode === 'register' && password !== confirmPassword) {
      setErrorMsg('Mật khẩu nhập lại chưa khớp.');
      return;
    }

    setBusy(true);
    try {
      if (mode === 'register') {
        await signUpWithEmailAccount({
          email: cleanEmail,
          password,
          displayName: displayName.trim() || undefined,
        });
      } else {
        await signInWithEmailAccount({
          email: cleanEmail,
          password,
        });
      }
      hapticSuccess();
      setPassword('');
      setConfirmPassword('');
      onSuccess?.();
      onClose();
    } catch (err) {
      hapticWarning();
      setErrorMsg(err instanceof Error ? err.message : 'Đăng nhập chưa thành công.');
    } finally {
      setBusy(false);
    }
  };

  const handleGoogleSignIn = async () => {
    if (busy || googleBusy) return;
    Keyboard.dismiss();
    setErrorMsg(null);
    setInfoMsg(null);
    setGoogleBusy(true);
    try {
      await signInWithGoogleAccount();
      hapticSuccess();
      onSuccess?.();
      onClose();
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      if (code === 'CANCELLED') {
        return;
      }
      hapticWarning();
      setErrorMsg(err instanceof Error ? err.message : 'Đăng nhập bằng Google chưa thành công.');
    } finally {
      setGoogleBusy(false);
    }
  };

  const surfaceBg = highContrast ? theme.colors.surface : '#FFFFFF';
  const inputBg = highContrast ? theme.colors.bg : '#F5F8FA';
  const borderColor = highContrast ? theme.colors.border : '#CBD5E1';

  const titleText =
    mode === 'register'
      ? 'Tạo tài khoản HandTalk'
      : mode === 'reset'
        ? 'Quên mật khẩu'
        : 'Đăng nhập tài khoản';

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView
        testID="account-auth-modal"
        edges={['top', 'bottom']}
        style={[
          styles.root,
          { backgroundColor: highContrast ? theme.colors.bg : '#F5F8FA' },
        ]}
      >
        {/* Thanh tiêu đề cố định trên cùng */}
        <View
          style={[
            styles.topBar,
            {
              backgroundColor: surfaceBg,
              borderBottomColor: theme.colors.border,
            },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Đóng màn hình tài khoản"
            testID="auth-modal-close-btn"
            onPress={() => {
              Keyboard.dismiss();
              onClose();
            }}
            style={[
              styles.closeBtn,
              {
                backgroundColor: highContrast ? theme.colors.bg : '#F1F5F9',
                borderColor: highContrast ? theme.colors.border : 'transparent',
                borderWidth: highContrast ? 1 : 0,
              },
            ]}
          >
            <Ionicons name="close" size={22} color={theme.colors.text} />
          </Pressable>

          <AppText
            variant="subhead"
            weight="700"
            color={theme.colors.text}
            style={{ flex: 1, textAlign: 'center' }}
          >
            {titleText}
          </AppText>

          {keyboardHeight > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Ẩn bàn phím"
              onPress={() => Keyboard.dismiss()}
              style={[
                styles.hideKbBtn,
                {
                  backgroundColor: highContrast ? theme.colors.bg : '#EDF6FB',
                  borderColor: theme.colors.primary,
                },
              ]}
            >
              <AppText variant="caption" weight="700" color={theme.colors.primary}>
                Ẩn phím
              </AppText>
            </Pressable>
          ) : (
            <View style={{ width: 44 }} />
          )}
        </View>

        <ScrollView
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={[
            styles.scrollContent,
            { paddingBottom: Math.max(32, keyboardHeight + 28) },
          ]}
        >
          {/* Chuyển nhanh Đăng nhập / Đăng ký */}
          {mode !== 'reset' ? (
            <View
              style={[
                styles.modeSwitchRow,
                {
                  backgroundColor: highContrast ? theme.colors.surface : '#E2E8F0',
                  borderColor: highContrast ? theme.colors.border : 'transparent',
                  borderWidth: highContrast ? 1 : 0,
                },
              ]}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Chuyển sang Đăng nhập"
                testID="auth-tab-login"
                onPress={() => switchMode('login')}
                style={[
                  styles.modeTabBtn,
                  mode === 'login' && {
                    backgroundColor: highContrast ? theme.colors.primary : '#FFFFFF',
                  },
                ]}
              >
                <AppText
                  variant="label"
                  weight="700"
                  color={
                    mode === 'login'
                      ? highContrast
                        ? theme.colors.onPrimary
                        : theme.colors.primary
                      : theme.colors.textMuted
                  }
                >
                  Đăng nhập
                </AppText>
              </Pressable>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Chuyển sang Đăng ký"
                testID="auth-tab-register"
                onPress={() => switchMode('register')}
                style={[
                  styles.modeTabBtn,
                  mode === 'register' && {
                    backgroundColor: highContrast ? theme.colors.primary : '#FFFFFF',
                  },
                ]}
              >
                <AppText
                  variant="label"
                  weight="700"
                  color={
                    mode === 'register'
                      ? highContrast
                        ? theme.colors.onPrimary
                        : theme.colors.primary
                      : theme.colors.textMuted
                  }
                >
                  Đăng ký mới
                </AppText>
              </Pressable>
            </View>
          ) : null}

          <AppText variant="caption" weight="500" color={theme.colors.textMuted}>
            {mode === 'reset'
              ? 'Nhập email bạn đã đăng ký để nhận liên kết đặt lại mật khẩu mới.'
              : 'Sao lưu bộ thẻ cá nhân, cài đặt giọng đọc và thông tin SOS khi đổi điện thoại mới.'}
          </AppText>

          {/* Nút Đăng nhập bằng Google (OAuth 1 chạm) */}
          {mode !== 'reset' && googleEnabled ? (
            <>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Tiếp tục bằng tài khoản Google"
                testID="auth-google-btn"
                disabled={busy || googleBusy}
                onPress={() => void handleGoogleSignIn()}
                style={({ pressed }) => [
                  styles.googleBtn,
                  {
                    backgroundColor: surfaceBg,
                    borderColor: highContrast ? theme.colors.primary : '#CBD5E1',
                    opacity: pressed || busy || googleBusy ? 0.8 : 1,
                  },
                ]}
              >
                {googleBusy ? (
                  <ActivityIndicator size="small" color={theme.colors.primary} />
                ) : (
                  <Ionicons name="logo-google" size={20} color={highContrast ? theme.colors.primary : '#DB4437'} />
                )}
                <AppText variant="label" weight="700" color={theme.colors.text}>
                  Tiếp tục bằng Google
                </AppText>
              </Pressable>

              <View style={styles.dividerRow}>
                <View style={[styles.dividerLine, { backgroundColor: theme.colors.border }]} />
                <AppText variant="caption" weight="600" color={theme.colors.textMuted}>
                  Hoặc dùng Email & Mật khẩu
                </AppText>
                <View style={[styles.dividerLine, { backgroundColor: theme.colors.border }]} />
              </View>
            </>
          ) : null}

          {/* Thông báo lỗi / thành công */}
          {errorMsg ? (
            <View
              testID="auth-error-banner"
              style={[
                styles.feedbackBox,
                {
                  backgroundColor: highContrast ? theme.colors.surface : '#FEF2F2',
                  borderColor: theme.colors.danger,
                },
              ]}
            >
              <Ionicons name="alert-circle" size={18} color={theme.colors.danger} />
              <AppText variant="caption" weight="600" color={theme.colors.danger} style={{ flex: 1 }}>
                {errorMsg}
              </AppText>
            </View>
          ) : null}

          {infoMsg ? (
            <View
              testID="auth-info-banner"
              style={[
                styles.feedbackBox,
                {
                  backgroundColor: highContrast ? theme.colors.surface : '#ECFDF5',
                  borderColor: theme.colors.success,
                },
              ]}
            >
              <Ionicons name="checkmark-circle" size={18} color={theme.colors.success} />
              <AppText variant="caption" weight="600" color={theme.colors.success} style={{ flex: 1 }}>
                {infoMsg}
              </AppText>
            </View>
          ) : null}

          {/* Form Email & Mật khẩu */}
          <View
            style={[
              styles.formCard,
              {
                backgroundColor: surfaceBg,
                borderColor: highContrast ? theme.colors.border : 'rgba(226, 232, 240, 0.9)',
              },
            ]}
          >
            {mode === 'register' ? (
              <View style={styles.fieldGroup}>
                <AppText variant="caption" weight="700" color={theme.colors.textMuted}>
                  TÊN HIỂN THỊ (TÙY CHỌN)
                </AppText>
                <TextInput
                  allowFontScaling={false}
                  testID="auth-name-input"
                  value={displayName}
                  onChangeText={setDisplayName}
                  placeholder="Ví dụ: Minh Anh"
                  placeholderTextColor={theme.colors.textMuted}
                  autoCapitalize="words"
                  style={[
                    styles.input,
                    {
                      backgroundColor: inputBg,
                      borderColor,
                      color: theme.colors.text,
                      fontSize: theme.fonts.label,
                    },
                  ]}
                />
              </View>
            ) : null}

            <View style={styles.fieldGroup}>
              <AppText variant="caption" weight="700" color={theme.colors.textMuted}>
                EMAIL
              </AppText>
              <TextInput
                allowFontScaling={false}
                testID="auth-email-input"
                value={email}
                onChangeText={setEmail}
                placeholder="ban@example.com"
                placeholderTextColor={theme.colors.textMuted}
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
                style={[
                  styles.input,
                  {
                    backgroundColor: inputBg,
                    borderColor,
                    color: theme.colors.text,
                    fontSize: theme.fonts.label,
                  },
                ]}
              />
            </View>

            {mode !== 'reset' ? (
              <View style={styles.fieldGroup}>
                <AppText variant="caption" weight="700" color={theme.colors.textMuted}>
                  MẬT KHẨU
                </AppText>
                <View
                  style={[
                    styles.passwordWrap,
                    { backgroundColor: inputBg, borderColor },
                  ]}
                >
                  <TextInput
                    allowFontScaling={false}
                    testID="auth-password-input"
                    value={password}
                    onChangeText={setPassword}
                    placeholder="Ít nhất 6 ký tự"
                    placeholderTextColor={theme.colors.textMuted}
                    secureTextEntry={!showPassword}
                    autoCapitalize="none"
                    autoCorrect={false}
                    style={[
                      styles.passwordInput,
                      {
                        color: theme.colors.text,
                        fontSize: theme.fonts.label,
                      },
                    ]}
                  />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                    onPress={() => setShowPassword((prev) => !prev)}
                    style={styles.eyeBtn}
                  >
                    <Ionicons
                      name={showPassword ? 'eye-off-outline' : 'eye-outline'}
                      size={20}
                      color={theme.colors.textMuted}
                    />
                  </Pressable>
                </View>
              </View>
            ) : null}

            {mode === 'register' ? (
              <View style={styles.fieldGroup}>
                <AppText variant="caption" weight="700" color={theme.colors.textMuted}>
                  NHẬP LẠI MẬT KHẨU
                </AppText>
                <TextInput
                  allowFontScaling={false}
                  testID="auth-confirm-password-input"
                  value={confirmPassword}
                  onChangeText={setConfirmPassword}
                  placeholder="Nhập lại mật khẩu"
                  placeholderTextColor={theme.colors.textMuted}
                  secureTextEntry={!showPassword}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={[
                    styles.input,
                    {
                      backgroundColor: inputBg,
                      borderColor,
                      color: theme.colors.text,
                      fontSize: theme.fonts.label,
                    },
                  ]}
                />
              </View>
            ) : null}

            {mode === 'login' ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Quên mật khẩu"
                testID="auth-forgot-password-btn"
                onPress={() => switchMode('reset')}
                style={styles.forgotLink}
              >
                <AppText variant="caption" weight="700" color={theme.colors.primary}>
                  Quên mật khẩu?
                </AppText>
              </Pressable>
            ) : null}

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={titleText}
              testID="auth-submit-btn"
              disabled={busy || googleBusy}
              onPress={() => void handleEmailSubmit()}
              style={({ pressed }) => [
                styles.submitBtn,
                {
                  backgroundColor: theme.colors.primary,
                  opacity: pressed || busy || googleBusy ? 0.85 : 1,
                },
              ]}
            >
              {busy ? (
                <ActivityIndicator size="small" color={theme.colors.onPrimary} />
              ) : null}
              <AppText variant="subhead" weight="700" color={theme.colors.onPrimary}>
                {mode === 'register'
                  ? 'Tạo tài khoản & Sao lưu'
                  : mode === 'reset'
                    ? 'Gửi email đặt lại mật khẩu'
                    : 'Đăng nhập'}
              </AppText>
            </Pressable>

            {mode === 'reset' ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Quay lại Đăng nhập"
                onPress={() => switchMode('login')}
                style={styles.backToLoginBtn}
              >
                <AppText variant="caption" weight="700" color={theme.colors.primary}>
                  Quay lại Đăng nhập
                </AppText>
              </Pressable>
            ) : null}
          </View>

          {/* Chế độ Khách */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Tiếp tục với chế độ Khách"
            testID="auth-continue-guest-btn"
            onPress={() => {
              Keyboard.dismiss();
              onClose();
            }}
            style={styles.guestBtn}
          >
            <AppText variant="caption" weight="700" color={theme.colors.textMuted}>
              Tiếp tục với chế độ Khách (không cần tài khoản)
            </AppText>
          </Pressable>

          <AppText
            variant="caption"
            color={theme.colors.textMuted}
            style={{ textAlign: 'center', lineHeight: 19 }}
          >
            Mật khẩu được quản lý bảo mật qua Firebase Authentication, không lưu trên máy. Camera nhận diện ký hiệu luôn xử lý ngoại tuyến.
          </AppText>
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    gap: 10,
  },
  closeBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hideKbBtn: {
    minHeight: 36,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollContent: {
    padding: 16,
    gap: 14,
  },
  modeSwitchRow: {
    flexDirection: 'row',
    padding: 4,
    borderRadius: 16,
    gap: 4,
  },
  modeTabBtn: {
    flex: 1,
    minHeight: 46,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  googleBtn: {
    minHeight: 52,
    borderRadius: 16,
    borderWidth: 1.5,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingHorizontal: 16,
  },
  dividerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  dividerLine: {
    flex: 1,
    height: 1,
  },
  feedbackBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    borderRadius: 14,
    borderWidth: 1,
  },
  formCard: {
    padding: 16,
    borderRadius: 20,
    borderWidth: 1,
    gap: 14,
  },
  fieldGroup: {
    gap: 6,
  },
  input: {
    minHeight: 50,
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  passwordWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 50,
    borderRadius: 14,
    borderWidth: 1,
    paddingLeft: 14,
    paddingRight: 6,
  },
  passwordInput: {
    flex: 1,
    paddingVertical: 12,
  },
  eyeBtn: {
    width: 42,
    height: 42,
    alignItems: 'center',
    justifyContent: 'center',
  },
  forgotLink: {
    alignSelf: 'flex-end',
    paddingVertical: 4,
  },
  submitBtn: {
    minHeight: 52,
    borderRadius: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginTop: 4,
  },
  backToLoginBtn: {
    alignSelf: 'center',
    paddingVertical: 6,
  },
  guestBtn: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
});
