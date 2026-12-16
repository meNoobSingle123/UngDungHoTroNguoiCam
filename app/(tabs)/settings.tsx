import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useCardsStore } from '../../src/core/db/cardsStorage.ts';
import { hapticLight, hapticWarning } from '../../src/core/haptics/hapticFeedback.ts';
import { VI_STRINGS } from '../../src/core/i18n/vi.ts';
import { useSystemStore, type PermissionCheckState } from '../../src/core/store/systemStatus.ts';
import { LoadingBanner } from '../../src/core/theme/LoadingState.tsx';
import { AppText, useAppTheme } from '../../src/core/theme/ThemeProvider.tsx';
import { TopBar } from '../../src/core/theme/TopBar.tsx';
import type { FontScaleLevel } from '../../src/core/theme/tokens.ts';
import { hasVietnameseVoice, speakVietnamese } from '../../src/core/tts/speechService.ts';
import {
  checkCameraAndMicPermissions,
  openSystemAppSettings,
  requestCameraPermission,
  requestMicrophonePermission,
  type PermissionPairStatus,
} from '../../src/features/camera/cameraPermissions.ts';
import {
  AccountAuthModal,
  type AccountAuthMode,
} from '../../src/features/auth/AccountAuthModal.tsx';
import {
  deleteAccountPermanently,
  logoutAccount,
  syncAccountDataNow,
} from '../../src/features/auth/accountSyncService.ts';
import type { LogoutSyncChoice } from '../../src/features/cards/cardStore.ts';
import { ConversationHistoryModal } from '../../src/features/communicate/ConversationHistoryModal.tsx';
import { OnboardingModal } from '../../src/features/onboarding/OnboardingModal.tsx';
import { SosButton } from '../../src/features/sos/SosButton.tsx';

const FONT_LEVEL_ORDER: FontScaleLevel[] = ['small', 'medium', 'large', 'max'];
const SPEECH_RATES = [0.75, 1.0, 1.25, 1.5] as const;

export default function SettingsTab(): React.ReactElement {
  const theme = useAppTheme();
  const highContrast = theme.isHighContrast;
  const fontLevel = useSystemStore((s) => s.fontLevel);
  const speechRate = useSystemStore((s) => s.speechRate);
  const voiceGender = useSystemStore((s) => s.voiceGender);
  const dominantHand = useSystemStore((s) => s.dominantHand);
  const emergencyInfo = useSystemStore((s) => s.emergencyInfo);
  const statusLight = useSystemStore((s) => s.statusLight);
  const onboardingStatus = useSystemStore((s) => s.onboardingStatus);
  const history = useSystemStore((s) => s.history);
  const accountEnabled = useSystemStore((s) => s.accountEnabled);
  const userAccount = useSystemStore((s) => s.userAccount);
  const syncHistoryEnabled = useSystemStore((s) => s.syncHistoryEnabled);
  const isSyncing = useCardsStore((s) => s.isSyncing);
  const lastSyncAtMs = useCardsStore((s) => s.lastSyncAtMs);
  const syncError = useCardsStore((s) => s.syncError);
  const getPendingOutboxCount = useCardsStore((s) => s.getPendingOutboxCount);

  const setFontLevel = useSystemStore((s) => s.setFontLevel);
  const setHighContrast = useSystemStore((s) => s.setHighContrast);
  const setSpeechRate = useSystemStore((s) => s.setSpeechRate);
  const setVoiceGender = useSystemStore((s) => s.setVoiceGender);
  const setDominantHand = useSystemStore((s) => s.setDominantHand);
  const setEmergencyInfo = useSystemStore((s) => s.setEmergencyInfo);
  const setSyncHistoryEnabled = useSystemStore((s) => s.setSyncHistoryEnabled);
  const setStatusLight = useSystemStore((s) => s.setStatusLight);
  const clearHistory = useSystemStore((s) => s.clearHistory);

  const [voiceStatus, setVoiceStatus] = useState<string>('');
  const [checkingVoice, setCheckingVoice] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<AccountAuthMode>('login');
  const [accountMessage, setAccountMessage] = useState<string | null>(null);
  const [accountError, setAccountError] = useState<string | null>(null);
  const [accountBusy, setAccountBusy] = useState(false);
  const [logoutSheetOpen, setLogoutSheetOpen] = useState(false);
  const [confirmDeleteAccount, setConfirmDeleteAccount] = useState(false);
  const permissionState = useSystemStore((s) => s.permissionState);
  const [micPermissionState, setMicPermissionState] = useState<PermissionCheckState>('unknown');

  const refreshDevicePermissions = useCallback(async () => {
    const pair: PermissionPairStatus = await checkCameraAndMicPermissions();
    setMicPermissionState(pair.microphone);
  }, []);

  useEffect(() => {
    void refreshDevicePermissions();
    const appSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void refreshDevicePermissions();
      }
    });
    return () => {
      appSub?.remove();
    };
  }, [refreshDevicePermissions]);

  const formatPermStatus = (st: PermissionCheckState): string => {
    if (st === 'granted') return VI_STRINGS.settings.permGranted;
    if (st === 'never_ask_again') return VI_STRINGS.settings.permBlocked;
    return VI_STRINGS.settings.permDenied;
  };

  const cardSurfaceStyle = {
    backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
    borderColor: highContrast ? theme.colors.border : 'rgba(226, 232, 240, 0.85)',
  };

  const runSystemCheck = async () => {
    if (checkingVoice) return;
    hapticLight();
    setCheckingVoice(true);
    try {
      const ok = await hasVietnameseVoice();
      setStatusLight(ok ? 'ready' : 'attention');
      setVoiceStatus(ok ? 'Giọng tiếng Việt hoạt động tốt' : 'Chưa phát hiện giọng tiếng Việt (vi-VN)');
    } finally {
      setCheckingVoice(false);
    }
  };

  const handleTestSpeech = () => {
    hapticLight();
    speakVietnamese(
      voiceGender === 'male'
        ? 'Xin chào, đây là giọng đọc nam của bạn.'
        : 'Xin chào, đây là giọng đọc nữ của bạn.',
      { rate: speechRate, gender: voiceGender }
    );
  };

  const openAuthModal = (mode: AccountAuthMode) => {
    hapticLight();
    setAccountError(null);
    setAccountMessage(null);
    setAuthModalMode(mode);
    setAuthModalOpen(true);
  };

  const handleSyncNow = async () => {
    if (accountBusy || isSyncing) return;
    hapticLight();
    setAccountBusy(true);
    setAccountError(null);
    setAccountMessage(null);
    try {
      await syncAccountDataNow({ includeExistingLocalCards: true });
      setAccountMessage('Đã đồng bộ thẻ, cài đặt và SOS lên tài khoản.');
    } catch (err) {
      setAccountError(err instanceof Error ? err.message : 'Đồng bộ chưa thành công.');
    } finally {
      setAccountBusy(false);
    }
  };

  const handleLogoutChoice = async (choice: LogoutSyncChoice) => {
    if (accountBusy) return;
    hapticWarning();
    setAccountBusy(true);
    setAccountError(null);
    setAccountMessage(null);
    try {
      await logoutAccount(choice);
      setLogoutSheetOpen(false);
      setConfirmDeleteAccount(false);
      setAccountMessage('Đã đăng xuất và chuyển sang chế độ Khách.');
    } catch (err) {
      setAccountError(err instanceof Error ? err.message : 'Không thể đăng xuất lúc này.');
    } finally {
      setAccountBusy(false);
    }
  };

  const handleDeleteAccount = async () => {
    if (accountBusy) return;
    hapticWarning();
    setAccountBusy(true);
    setAccountError(null);
    setAccountMessage(null);
    try {
      await deleteAccountPermanently();
      setConfirmDeleteAccount(false);
      setLogoutSheetOpen(false);
      setAccountMessage('Đã xóa tài khoản và dữ liệu đám mây vĩnh viễn.');
    } catch (err) {
      setAccountError(err instanceof Error ? err.message : 'Không thể xóa tài khoản lúc này.');
    } finally {
      setAccountBusy(false);
    }
  };

  const formatLastSync = (tMs: number | null): string => {
    if (!tMs) return '';
    const d = new Date(tMs);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `Cập nhật lúc ${hh}:${mm}`;
  };

  return (
    <SafeAreaView
      edges={['top']}
      style={[styles.root, { backgroundColor: highContrast ? theme.colors.bg : '#F8FAFC' }]}
    >
      <TopBar title={VI_STRINGS.tabs.settings} showSos={false} />

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {/* Nhắc hướng dẫn ban đầu nếu người dùng đã bỏ qua */}
        {onboardingStatus === 'skipped' ? (
          <View
            testID="settings-onboarding-reminder"
            style={[
              styles.card,
              {
                backgroundColor: highContrast ? theme.colors.surface : '#FFFBEB',
                borderColor: highContrast ? theme.colors.border : '#FEF3C7',
              },
            ]}
          >
            <View style={styles.compactRow}>
              <Ionicons name="information-circle" size={18} color={theme.colors.warning} />
              <AppText variant="caption" weight="600" color={theme.colors.warning} style={{ flex: 1 }}>
                {VI_STRINGS.settings.onboardingReminder}
              </AppText>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={VI_STRINGS.settings.openOnboardingButton}
              onPress={() => {
                hapticLight();
                setOnboardingOpen(true);
              }}
              style={({ pressed }) => [
                styles.compactBtn,
                {
                  backgroundColor: theme.colors.primary,
                  borderColor: theme.colors.primary,
                  opacity: pressed ? 0.88 : 1,
                },
              ]}
            >
              <AppText variant="label" weight="600" color={theme.colors.onPrimary}>
                {VI_STRINGS.settings.openOnboardingButton}
              </AppText>
            </Pressable>
          </View>
        ) : null}

        {/* Hiển thị & Dễ nhìn */}
        <View style={styles.groupWrapper}>
          <AppText variant="caption" weight="600" color={theme.colors.textMuted} style={styles.groupLabel}>
            HIỂN THỊ & DỄ NHÌN
          </AppText>

          <View style={[styles.card, cardSurfaceStyle]}>
            <View style={styles.rowHeader}>
              <Ionicons name="text-outline" size={16} color={theme.colors.primary} />
              <AppText variant="subhead" weight="600" style={{ flex: 1 }}>
                {VI_STRINGS.settings.fontScaleTitle}
              </AppText>
            </View>

            <View
              style={[
                styles.fontGridRow,
                { backgroundColor: highContrast ? theme.colors.bg : '#F1F5F9' },
              ]}
            >
              {FONT_LEVEL_ORDER.map((lvl) => {
                const active = fontLevel === lvl;
                const label = VI_STRINGS.settings.fontLabels[lvl];
                return (
                  <Pressable
                    key={lvl}
                    accessibilityRole="button"
                    accessibilityLabel={label}
                    onPress={() => {
                      hapticLight();
                      setFontLevel(lvl);
                    }}
                    style={[
                      styles.fontGridBtn,
                      active
                        ? highContrast
                          ? { backgroundColor: theme.colors.primary }
                          : styles.segmentBtnActiveLight
                        : undefined,
                    ]}
                  >
                    <AppText
                      variant="caption"
                      weight={active ? '700' : '500'}
                      numberOfLines={1}
                      color={
                        active
                          ? highContrast
                            ? theme.colors.onPrimary
                            : theme.colors.primary
                          : theme.colors.textMuted
                      }
                    >
                      {label}
                    </AppText>
                  </Pressable>
                );
              })}
            </View>

            <View
              style={[
                styles.previewRow,
                {
                  backgroundColor: highContrast ? theme.colors.bg : '#F8FAFC',
                  borderColor: highContrast ? theme.colors.border : '#E2E8F0',
                },
              ]}
            >
              <Ionicons name="eye-outline" size={16} color={theme.colors.textMuted} />
              <AppText variant="body" weight="500" color={theme.colors.text} numberOfLines={1} style={{ flex: 1 }}>
                Chào bạn, tôi đang dùng ứng dụng giao tiếp.
              </AppText>
            </View>

            <View style={[styles.switchRow, { borderTopColor: highContrast ? theme.colors.border : '#F1F5F9' }]}>
              <View style={styles.switchLabelCol}>
                <AppText variant="subhead" weight="600">
                  {VI_STRINGS.settings.contrastTitle}
                </AppText>
                <AppText variant="caption" weight="500" color={theme.colors.textMuted}>
                  Chữ vàng nền đen dễ đọc ngoài nắng gắt
                </AppText>
              </View>
              <Switch
                accessibilityLabel={VI_STRINGS.settings.contrastTitle}
                value={highContrast}
                onValueChange={(val) => {
                  hapticLight();
                  setHighContrast(val);
                }}
                thumbColor={highContrast ? theme.colors.primary : '#FFFFFF'}
                trackColor={{ false: '#CBD5E1', true: theme.colors.primary }}
              />
            </View>

            {/* Tay thuận thực hiện ký hiệu (khớp SettingsDto.dominantHand) */}
            <View style={[styles.subSectionRow, { borderTopWidth: 1, borderTopColor: highContrast ? theme.colors.border : '#F1F5F9', paddingTop: 10 }]}>
              <View style={styles.rowHeader}>
                <Ionicons name="hand-left-outline" size={16} color={theme.colors.primary} />
                <AppText variant="subhead" weight="600" style={{ flex: 1 }}>
                  Tay thuận ký hiệu
                </AppText>
              </View>

              <View
                style={[
                  styles.genderSegmentedRow,
                  { backgroundColor: highContrast ? theme.colors.bg : '#F1F5F9' },
                ]}
              >
                {(['right', 'left'] as const).map((hand) => {
                  const active = dominantHand === hand;
                  const label = hand === 'right' ? 'Tay phải' : 'Tay trái';
                  return (
                    <Pressable
                      key={hand}
                      accessibilityRole="button"
                      accessibilityLabel={`Chọn ${label}`}
                      testID={`dominant-hand-${hand}`}
                      onPress={() => {
                        hapticLight();
                        setDominantHand(hand);
                      }}
                      style={[
                        styles.genderBtn,
                        active
                          ? highContrast
                            ? { backgroundColor: theme.colors.primary }
                            : styles.segmentBtnActiveLight
                          : undefined,
                      ]}
                    >
                      <AppText
                        variant="caption"
                        weight={active ? '700' : '500'}
                        color={
                          active
                            ? highContrast
                              ? theme.colors.onPrimary
                              : theme.colors.primary
                            : theme.colors.textMuted
                        }
                      >
                        {label}
                      </AppText>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          </View>
        </View>

        {/* Giọng đọc tiếng Việt */}
        <View style={styles.groupWrapper}>
          <AppText variant="caption" weight="600" color={theme.colors.textMuted} style={styles.groupLabel}>
            GIỌNG ĐỌC TIẾNG VIỆT (OFFLINE)
          </AppText>

          <View style={[styles.card, cardSurfaceStyle]}>
            {/* Kiểm tra trạng thái giọng đọc trên máy */}
            <View
              style={[
                styles.voiceStatusBox,
                {
                  backgroundColor: highContrast ? theme.colors.bg : '#F8FAFC',
                  borderColor: highContrast ? theme.colors.border : '#E2E8F0',
                },
              ]}
            >
              <View
                style={[
                  styles.statusDot,
                  {
                    backgroundColor:
                      statusLight === 'ready'
                        ? '#16A34A'
                        : statusLight === 'attention'
                          ? '#EAB308'
                          : '#DC2626',
                  },
                ]}
              />
              <AppText variant="caption" weight="600" color={theme.colors.text} style={{ flex: 1 }}>
                {checkingVoice
                  ? 'Đang kiểm tra giọng đọc...'
                  : voiceStatus ||
                    (statusLight === 'ready'
                      ? 'Giọng đọc tiếng Việt đã sẵn sàng'
                      : 'Cần kiểm tra gói giọng tiếng Việt')}
              </AppText>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={VI_STRINGS.settings.systemCheckTitle}
                testID="settings-check-voice-btn"
                disabled={checkingVoice}
                onPress={runSystemCheck}
                style={styles.textActionBtn}
              >
                {checkingVoice ? (
                  <ActivityIndicator size="small" color={theme.colors.primary} />
                ) : (
                  <Ionicons name="refresh-outline" size={16} color={theme.colors.primary} />
                )}
                <AppText variant="caption" weight="600" color={theme.colors.primary}>
                  {checkingVoice ? 'Đang kiểm...' : 'Kiểm tra'}
                </AppText>
              </Pressable>
            </View>

            {/* Chọn giọng Nữ / Nam */}
            <View style={styles.subSectionRow}>
              <View style={styles.rowHeader}>
                <Ionicons name="person-outline" size={16} color={theme.colors.primary} />
                <AppText variant="subhead" weight="600" style={{ flex: 1 }}>
                  {VI_STRINGS.settings.voiceGenderTitle}
                </AppText>
              </View>

              <View
                style={[
                  styles.genderSegmentedRow,
                  { backgroundColor: highContrast ? theme.colors.bg : '#F1F5F9' },
                ]}
              >
                {(['female', 'male'] as const).map((g) => {
                  const active = voiceGender === g;
                  const label =
                    g === 'female'
                      ? VI_STRINGS.settings.voiceGenderFemale
                      : VI_STRINGS.settings.voiceGenderMale;
                  const icon = g === 'female' ? 'woman-outline' : 'man-outline';
                  return (
                    <Pressable
                      key={g}
                      accessibilityRole="button"
                      accessibilityLabel={label}
                      onPress={() => {
                        hapticLight();
                        setVoiceGender(g);
                      }}
                      style={[
                        styles.genderBtn,
                        active
                          ? highContrast
                            ? { backgroundColor: theme.colors.primary }
                            : styles.segmentBtnActiveLight
                          : undefined,
                      ]}
                    >
                      <Ionicons
                        name={icon}
                        size={16}
                        color={
                          active
                            ? highContrast
                              ? theme.colors.onPrimary
                              : theme.colors.primary
                            : theme.colors.textMuted
                        }
                      />
                      <AppText
                        variant="caption"
                        weight={active ? '700' : '500'}
                        color={
                          active
                            ? highContrast
                              ? theme.colors.onPrimary
                              : theme.colors.primary
                            : theme.colors.textMuted
                        }
                      >
                        {label}
                      </AppText>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {/* Tốc độ đọc */}
            <View style={styles.subSectionRow}>
              <View style={styles.rowHeader}>
                <Ionicons name="speedometer-outline" size={16} color={theme.colors.primary} />
                <AppText variant="subhead" weight="600" style={{ flex: 1 }}>
                  {VI_STRINGS.settings.speechRateTitle}: {speechRate}x
                </AppText>
              </View>

              <View
                style={[
                  styles.segmentedRow,
                  { backgroundColor: highContrast ? theme.colors.bg : '#F1F5F9' },
                ]}
              >
                {SPEECH_RATES.map((rate) => {
                  const active = speechRate === rate;
                  return (
                    <Pressable
                      key={rate}
                      accessibilityRole="button"
                      accessibilityLabel={`${rate}x`}
                      onPress={() => {
                        hapticLight();
                        setSpeechRate(rate);
                      }}
                      style={[
                        styles.segmentBtn,
                        active
                          ? highContrast
                            ? { backgroundColor: theme.colors.primary }
                            : styles.segmentBtnActiveLight
                          : undefined,
                      ]}
                    >
                      <AppText
                        variant="caption"
                        weight={active ? '700' : '500'}
                        color={
                          active
                            ? highContrast
                              ? theme.colors.onPrimary
                              : theme.colors.primary
                            : theme.colors.textMuted
                        }
                      >
                        {rate}x
                      </AppText>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {/* Nghe thử giọng đọc */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={VI_STRINGS.settings.testSpeechButton}
              onPress={handleTestSpeech}
              style={({ pressed }) => [
                styles.compactBtn,
                {
                  backgroundColor: highContrast ? theme.colors.bg : '#EFF6FF',
                  borderColor: highContrast ? theme.colors.border : '#DBEAFE',
                  opacity: pressed ? 0.88 : 1,
                },
              ]}
            >
              <Ionicons name="volume-high-outline" size={18} color={theme.colors.primary} />
              <AppText variant="label" weight="600" color={theme.colors.primary}>
                {VI_STRINGS.settings.testSpeechButton} ({voiceGender === 'male' ? 'Nam' : 'Nữ'} · {speechRate}x)
              </AppText>
            </Pressable>
          </View>
        </View>

        {/* Khẩn cấp (SOS) */}
        <View style={styles.groupWrapper}>
          <AppText variant="caption" weight="600" color={theme.colors.textMuted} style={styles.groupLabel}>
            KHẨN CẤP (SOS)
          </AppText>

          <View style={[styles.card, cardSurfaceStyle]}>
            <View
              style={[
                styles.emergencyTriggerRow,
                {
                  backgroundColor: highContrast ? theme.colors.bg : '#FEF2F2',
                  borderColor: highContrast ? theme.colors.danger : '#FECACA',
                },
              ]}
            >
              <View style={{ flex: 1, gap: 2 }}>
                <AppText variant="subhead" weight="700" color={theme.colors.danger}>
                  BÁO ĐỘNG SOS
                </AppText>
                <AppText variant="caption" weight="500" color={theme.colors.textMuted}>
                  Nhấn giữ nút đỏ 1,5 giây để phát tín hiệu màn hình
                </AppText>
              </View>
              <SosButton />
            </View>

            <View style={styles.subSectionRow}>
              <AppText variant="caption" weight="600" color={theme.colors.textMuted}>
                {VI_STRINGS.settings.emergencyTitle}
              </AppText>
              <TextInput
                allowFontScaling={false}
                multiline
                value={emergencyInfo}
                onChangeText={setEmergencyInfo}
                placeholder={VI_STRINGS.settings.emergencyPlaceholder}
                placeholderTextColor={theme.colors.textMuted}
                style={[
                  styles.compactInput,
                  {
                    fontSize: theme.fonts.label,
                    color: theme.colors.text,
                    backgroundColor: highContrast ? theme.colors.bg : '#F8FAFC',
                    borderColor: highContrast ? theme.colors.border : '#E2E8F0',
                  },
                ]}
              />
            </View>

            <View
              style={[
                styles.disclaimerBox,
                {
                  backgroundColor: highContrast ? theme.colors.bg : '#FEF2F2',
                  borderColor: highContrast ? theme.colors.danger : 'transparent',
                  borderWidth: highContrast ? 1 : 0,
                },
              ]}
            >
              <Ionicons name="warning-outline" size={16} color={theme.colors.danger} />
              <AppText variant="caption" weight="500" color={theme.colors.danger} style={{ flex: 1 }}>
                {VI_STRINGS.settings.emergencyDisclaimer}
              </AppText>
            </View>
          </View>
        </View>

        {/* Dữ liệu & Hướng dẫn */}
        <View style={styles.groupWrapper}>
          <AppText variant="caption" weight="600" color={theme.colors.textMuted} style={styles.groupLabel}>
            DỮ LIỆU & HƯỚNG DẪN
          </AppText>

          <View style={[styles.card, cardSurfaceStyle]}>
            {/* Lịch sử giao tiếp lưu trên máy */}
            <View style={styles.compactRow}>
              <Ionicons name="time-outline" size={18} color={theme.colors.primary} />
              <View style={{ flex: 1, gap: 2 }}>
                <AppText variant="subhead" weight="600">
                  {VI_STRINGS.settings.historyTitle}
                </AppText>
                <AppText variant="caption" color={theme.colors.textMuted}>
                  {history.length > 0
                    ? `Đang lưu ${history.length} câu hội thoại trên máy`
                    : VI_STRINGS.settings.historyEmpty}
                </AppText>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Xem lịch sử giao tiếp"
                testID="settings-view-history-btn"
                onPress={() => {
                  hapticLight();
                  setHistoryOpen(true);
                }}
                style={styles.textActionBtn}
              >
                <Ionicons name="eye-outline" size={16} color={theme.colors.primary} />
                <AppText variant="caption" weight="600" color={theme.colors.primary}>
                  Xem
                </AppText>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={VI_STRINGS.settings.clearHistoryButton}
                testID="settings-clear-history-btn"
                disabled={history.length === 0}
                onPress={() => {
                  hapticWarning();
                  clearHistory();
                }}
                style={[
                  styles.textActionBtn,
                  { opacity: history.length === 0 ? 0.35 : 1 },
                ]}
              >
                <Ionicons name="trash-outline" size={16} color={theme.colors.danger} />
                <AppText variant="caption" weight="600" color={theme.colors.danger}>
                  Xóa
                </AppText>
              </Pressable>
            </View>

            {/* Tài khoản (Khách · Email · Google OAuth) & Đồng bộ đám mây */}
            {isSyncing ? (
              <LoadingBanner
                testID="settings-syncing-banner"
                label="Đang đồng bộ dữ liệu tài khoản..."
              />
            ) : null}

            <View
              testID="settings-cloud-sync-box"
              style={[
                styles.accountSectionBox,
                { borderTopColor: highContrast ? theme.colors.border : '#F1F5F9' },
              ]}
            >
              <View style={styles.accountHeaderRow}>
                <View
                  style={[
                    styles.accountAvatar,
                    {
                      backgroundColor:
                        accountEnabled && userAccount.isLoggedIn
                          ? theme.colors.primary
                          : highContrast
                            ? theme.colors.bg
                            : '#EFF6FF',
                    },
                  ]}
                >
                  <Ionicons
                    name={
                      accountEnabled && userAccount.isLoggedIn
                        ? userAccount.provider === 'google'
                          ? 'logo-google'
                          : 'person'
                        : 'shield-checkmark-outline'
                    }
                    size={18}
                    color={
                      accountEnabled && userAccount.isLoggedIn
                        ? theme.colors.onPrimary
                        : theme.colors.primary
                    }
                  />
                </View>

                <View style={{ flex: 1, gap: 2 }}>
                  <AppText variant="caption" weight="700" color={theme.colors.text}>
                    {accountEnabled && userAccount.isLoggedIn
                      ? userAccount.displayName || userAccount.email || 'Tài khoản HandTalk'
                      : VI_STRINGS.settings.accountGuestTitle}
                  </AppText>
                  <AppText variant="caption" weight="500" color={theme.colors.textMuted}>
                    {accountEnabled && userAccount.isLoggedIn
                      ? `${userAccount.email ?? ''}${lastSyncAtMs ? ` · ${formatLastSync(lastSyncAtMs)}` : ''}`
                      : accountEnabled
                        ? 'Dùng miễn phí không cần tài khoản. Đăng nhập để sao lưu thẻ, cài đặt và SOS sang máy mới.'
                        : `${VI_STRINGS.settings.accountGuestDesc} Tính năng đồng bộ tài khoản qua máy mới sẽ bật khi kết nối máy chủ.`}
                  </AppText>
                </View>

                <View
                  style={[
                    styles.offlinePill,
                    {
                      backgroundColor:
                        accountEnabled && userAccount.isLoggedIn
                          ? highContrast
                            ? theme.colors.bg
                            : '#ECFDF5'
                          : highContrast
                            ? theme.colors.bg
                            : '#F1F5F9',
                      borderColor:
                        accountEnabled && userAccount.isLoggedIn
                          ? theme.colors.success
                          : highContrast
                            ? theme.colors.border
                            : '#E2E8F0',
                    },
                  ]}
                >
                  <AppText
                    variant="caption"
                    weight="700"
                    color={
                      accountEnabled && userAccount.isLoggedIn
                        ? theme.colors.success
                        : theme.colors.textMuted
                    }
                  >
                    {accountEnabled && userAccount.isLoggedIn
                      ? userAccount.syncStatus === 'synced'
                        ? 'Đã đồng bộ'
                        : 'Chờ mạng'
                      : VI_STRINGS.settings.accountOfflineBadge}
                  </AppText>
                </View>
              </View>

              {accountMessage ? (
                <AppText variant="caption" weight="600" color={theme.colors.success}>
                  {accountMessage}
                </AppText>
              ) : null}

              {accountError || syncError ? (
                <AppText variant="caption" weight="600" color={theme.colors.danger}>
                  {accountError ?? syncError}
                </AppText>
              ) : null}

              {accountEnabled && !userAccount.isLoggedIn ? (
                <View style={styles.accountButtonsRow}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Đăng nhập tài khoản"
                    testID="settings-open-login-btn"
                    onPress={() => openAuthModal('login')}
                    style={[
                      styles.accountPrimaryBtn,
                      { backgroundColor: theme.colors.primary },
                    ]}
                  >
                    <Ionicons name="log-in-outline" size={17} color={theme.colors.onPrimary} />
                    <AppText variant="caption" weight="700" color={theme.colors.onPrimary}>
                      Đăng nhập
                    </AppText>
                  </Pressable>

                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Đăng ký tài khoản mới"
                    testID="settings-open-register-btn"
                    onPress={() => openAuthModal('register')}
                    style={[
                      styles.accountSecondaryBtn,
                      {
                        backgroundColor: highContrast ? theme.colors.bg : '#F8FAFC',
                        borderColor: theme.colors.primary,
                      },
                    ]}
                  >
                    <Ionicons name="person-add-outline" size={16} color={theme.colors.primary} />
                    <AppText variant="caption" weight="700" color={theme.colors.primary}>
                      Đăng ký
                    </AppText>
                  </Pressable>
                </View>
              ) : null}

              {accountEnabled && userAccount.isLoggedIn ? (
                <View style={styles.accountLoggedInControls}>
                  {/* Công tắc riêng tư: đồng bộ lịch sử hội thoại */}
                  <View style={styles.switchRow}>
                    <View style={{ flex: 1, gap: 2 }}>
                      <AppText variant="caption" weight="700" color={theme.colors.text}>
                        Sao lưu lịch sử hội thoại
                      </AppText>
                      <AppText variant="caption" color={theme.colors.textMuted}>
                        Tắt để chỉ giữ lịch sử trên máy này. Bật để đồng bộ tối đa 200 câu gần nhất.
                      </AppText>
                    </View>
                    <Switch
                      testID="settings-sync-history-switch"
                      value={syncHistoryEnabled}
                      onValueChange={(val) => {
                        hapticLight();
                        setSyncHistoryEnabled(val);
                      }}
                      trackColor={{ false: '#CBD5E1', true: theme.colors.primary }}
                      thumbColor="#FFFFFF"
                    />
                  </View>

                  <View style={styles.accountButtonsRow}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Đồng bộ dữ liệu ngay"
                      testID="settings-sync-now-btn"
                      disabled={accountBusy || isSyncing}
                      onPress={() => void handleSyncNow()}
                      style={[
                        styles.accountPrimaryBtn,
                        {
                          backgroundColor: theme.colors.primary,
                          opacity: accountBusy || isSyncing ? 0.7 : 1,
                        },
                      ]}
                    >
                      {accountBusy ? (
                        <ActivityIndicator size="small" color={theme.colors.onPrimary} />
                      ) : (
                        <Ionicons name="sync-outline" size={16} color={theme.colors.onPrimary} />
                      )}
                      <AppText variant="caption" weight="700" color={theme.colors.onPrimary}>
                        Đồng bộ ngay
                      </AppText>
                    </Pressable>

                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Đăng xuất tài khoản"
                      testID="settings-logout-btn"
                      disabled={accountBusy}
                      onPress={() => {
                        hapticLight();
                        setConfirmDeleteAccount(false);
                        setLogoutSheetOpen((prev) => !prev);
                      }}
                      style={[
                        styles.accountSecondaryBtn,
                        {
                          backgroundColor: highContrast ? theme.colors.bg : '#F8FAFC',
                          borderColor: theme.colors.border,
                        },
                      ]}
                    >
                      <Ionicons name="log-out-outline" size={16} color={theme.colors.text} />
                      <AppText variant="caption" weight="700" color={theme.colors.text}>
                        Đăng xuất
                      </AppText>
                    </Pressable>
                  </View>

                  {/* 3 lựa chọn an toàn khi Đăng xuất */}
                  {logoutSheetOpen ? (
                    <View
                      testID="settings-logout-choices"
                      style={[
                        styles.accountConfirmBox,
                        {
                          backgroundColor: highContrast ? theme.colors.bg : '#F8FAFC',
                          borderColor: theme.colors.border,
                        },
                      ]}
                    >
                      <AppText variant="caption" weight="700" color={theme.colors.text}>
                        Chọn cách xử lý thẻ trên máy trước khi đăng xuất
                        {getPendingOutboxCount() > 0
                          ? ` (${getPendingOutboxCount()} thay đổi chưa đồng bộ)`
                          : ''}:
                      </AppText>
                      <Pressable
                        accessibilityRole="button"
                        testID="logout-choice-sync"
                        onPress={() => void handleLogoutChoice('sync_then_logout')}
                        style={[styles.logoutOptionBtn, { backgroundColor: theme.colors.primary }]}
                      >
                        <AppText variant="caption" weight="700" color={theme.colors.onPrimary}>
                          Đồng bộ lên máy chủ rồi đăng xuất
                        </AppText>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        testID="logout-choice-keep"
                        onPress={() => void handleLogoutChoice('keep_local')}
                        style={[
                          styles.logoutOptionBtn,
                          {
                            backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
                            borderWidth: 1,
                            borderColor: theme.colors.border,
                          },
                        ]}
                      >
                        <AppText variant="caption" weight="700" color={theme.colors.text}>
                          Đăng xuất, giữ lại thẻ trên máy (chế độ Khách)
                        </AppText>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        testID="logout-choice-discard"
                        onPress={() => void handleLogoutChoice('discard_unsynced')}
                        style={[
                          styles.logoutOptionBtn,
                          {
                            backgroundColor: highContrast ? theme.colors.surface : '#FEF2F2',
                            borderWidth: 1,
                            borderColor: theme.colors.danger,
                          },
                        ]}
                      >
                        <AppText variant="caption" weight="700" color={theme.colors.danger}>
                          Đăng xuất và xóa thẻ cá nhân trên máy này
                        </AppText>
                      </Pressable>
                    </View>
                  ) : null}

                  {/* Xóa tài khoản vĩnh viễn */}
                  {!confirmDeleteAccount ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Xóa tài khoản vĩnh viễn"
                      testID="settings-delete-account-btn"
                      onPress={() => {
                        hapticWarning();
                        setLogoutSheetOpen(false);
                        setConfirmDeleteAccount(true);
                      }}
                      style={styles.deleteAccountLink}
                    >
                      <AppText variant="caption" weight="600" color={theme.colors.danger}>
                        Xóa tài khoản & dữ liệu đám mây
                      </AppText>
                    </Pressable>
                  ) : (
                    <View
                      testID="settings-delete-account-confirm"
                      style={[
                        styles.accountConfirmBox,
                        {
                          backgroundColor: highContrast ? theme.colors.bg : '#FEF2F2',
                          borderColor: theme.colors.danger,
                        },
                      ]}
                    >
                      <AppText variant="caption" weight="700" color={theme.colors.danger}>
                        Xóa vĩnh viễn tài khoản, thẻ và lịch sử trên máy chủ? Thao tác này không thể hoàn tác.
                      </AppText>
                      <View style={styles.accountButtonsRow}>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => setConfirmDeleteAccount(false)}
                          style={[
                            styles.accountSecondaryBtn,
                            {
                              backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
                              borderColor: theme.colors.border,
                            },
                          ]}
                        >
                          <AppText variant="caption" weight="700" color={theme.colors.text}>
                            Hủy
                          </AppText>
                        </Pressable>
                        <Pressable
                          accessibilityRole="button"
                          testID="settings-delete-account-confirm-btn"
                          onPress={() => void handleDeleteAccount()}
                          style={[
                            styles.accountPrimaryBtn,
                            { backgroundColor: theme.colors.danger },
                          ]}
                        >
                          <AppText variant="caption" weight="700" color={theme.colors.onDanger}>
                            Xóa vĩnh viễn
                          </AppText>
                        </Pressable>
                      </View>
                    </View>
                  )}
                </View>
              ) : null}
            </View>

            {/* Quyền riêng tư & Thiết bị */}
            <View
              testID="settings-privacy-box"
              style={[
                styles.privacySectionBox,
                {
                  borderTopColor: highContrast ? theme.colors.border : '#F1F5F9',
                  backgroundColor: highContrast ? theme.colors.bg : '#F8FAFC',
                  borderColor: highContrast ? theme.colors.border : '#E2E8F0',
                },
              ]}
            >
              <View style={styles.rowHeader}>
                <Ionicons name="lock-closed-outline" size={16} color={theme.colors.primary} />
                <AppText variant="subhead" weight="600" style={{ flex: 1 }}>
                  {VI_STRINGS.settings.privacyTitle}
                </AppText>
              </View>

              <View style={styles.permStatusRow}>
                <View style={{ flex: 1, gap: 2 }}>
                  <AppText variant="caption" weight="600" color={theme.colors.text}>
                    {VI_STRINGS.settings.cameraPermLabel}
                  </AppText>
                  <AppText
                    variant="caption"
                    weight="600"
                    color={
                      permissionState === 'granted' ? theme.colors.success : theme.colors.warning
                    }
                  >
                    {formatPermStatus(permissionState)}
                  </AppText>
                </View>

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    permissionState === 'granted'
                      ? 'Thay đổi quyền Camera trong Cài đặt'
                      : permissionState === 'never_ask_again'
                        ? VI_STRINGS.settings.permOpenSettingsBtn
                        : VI_STRINGS.settings.permGrantBtn
                  }
                  testID="settings-camera-perm-btn"
                  hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                  onPress={() => {
                    hapticLight();
                    if (permissionState === 'granted' || permissionState === 'never_ask_again') {
                      void openSystemAppSettings();
                    } else {
                      void requestCameraPermission().then(() => refreshDevicePermissions());
                    }
                  }}
                  style={[
                    styles.permActionBtn,
                    {
                      backgroundColor:
                        permissionState === 'granted'
                          ? highContrast
                            ? theme.colors.bg
                            : '#E2E8F0'
                          : theme.colors.primary,
                      borderColor: highContrast ? theme.colors.border : 'transparent',
                      borderWidth: highContrast ? 1 : 0,
                    },
                  ]}
                >
                  <AppText
                    variant="caption"
                    weight="700"
                    color={permissionState === 'granted' ? theme.colors.text : theme.colors.onPrimary}
                  >
                    {permissionState === 'granted'
                      ? 'Thay đổi'
                      : permissionState === 'never_ask_again'
                        ? VI_STRINGS.settings.permOpenSettingsBtn
                        : VI_STRINGS.settings.permGrantBtn}
                  </AppText>
                </Pressable>
              </View>

              <View style={styles.permStatusRow}>
                <View style={{ flex: 1, gap: 2 }}>
                  <AppText variant="caption" weight="600" color={theme.colors.text}>
                    {VI_STRINGS.settings.micPermLabel}
                  </AppText>
                  <AppText
                    variant="caption"
                    weight="500"
                    color={
                      micPermissionState === 'granted'
                        ? theme.colors.success
                        : theme.colors.textMuted
                    }
                  >
                    {formatPermStatus(micPermissionState)}
                  </AppText>
                </View>

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    micPermissionState === 'granted'
                      ? 'Thay đổi quyền Micro trong Cài đặt'
                      : 'Bật quyền Micro'
                  }
                  testID="settings-mic-perm-btn"
                  hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                  onPress={() => {
                    hapticLight();
                    if (micPermissionState === 'granted' || micPermissionState === 'never_ask_again') {
                      void openSystemAppSettings();
                    } else {
                      void requestMicrophonePermission().then(() => refreshDevicePermissions());
                    }
                  }}
                  style={[
                    styles.permActionBtn,
                    {
                      backgroundColor:
                        micPermissionState === 'granted'
                          ? highContrast
                            ? theme.colors.bg
                            : '#E2E8F0'
                          : theme.colors.primary,
                      borderColor: highContrast ? theme.colors.border : 'transparent',
                      borderWidth: highContrast ? 1 : 0,
                    },
                  ]}
                >
                  <AppText
                    variant="caption"
                    weight="700"
                    color={
                      micPermissionState === 'granted' ? theme.colors.text : theme.colors.onPrimary
                    }
                  >
                    {micPermissionState === 'granted'
                      ? 'Thay đổi'
                      : micPermissionState === 'never_ask_again'
                        ? VI_STRINGS.settings.permOpenSettingsBtn
                        : VI_STRINGS.settings.permGrantBtn}
                  </AppText>
                </Pressable>
              </View>

              <AppText variant="caption" weight="500" color={theme.colors.textMuted}>
                {VI_STRINGS.settings.privacyRamGuarantee}
              </AppText>
            </View>

            {/* Mở lại hướng dẫn ban đầu */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={VI_STRINGS.settings.openOnboardingButton}
              onPress={() => {
                hapticLight();
                setOnboardingOpen(true);
              }}
              style={({ pressed }) => [
                styles.compactBtn,
                {
                  backgroundColor: highContrast ? theme.colors.bg : '#F8FAFC',
                  borderColor: highContrast ? theme.colors.border : '#E2E8F0',
                  opacity: pressed ? 0.88 : 1,
                },
              ]}
            >
              <Ionicons name="help-circle-outline" size={18} color={theme.colors.text} />
              <AppText variant="label" weight="600">
                {VI_STRINGS.settings.openOnboardingButton}
              </AppText>
            </Pressable>

            <AppText variant="caption" weight="500" color={theme.colors.textMuted} style={styles.tipText}>
              {VI_STRINGS.settings.batteryOptimizationTip}
            </AppText>
          </View>
        </View>
      </ScrollView>

      <OnboardingModal
        visible={onboardingOpen}
        onClose={() => setOnboardingOpen(false)}
      />

      <ConversationHistoryModal
        visible={historyOpen}
        onClose={() => setHistoryOpen(false)}
      />

      <AccountAuthModal
        visible={authModalOpen}
        initialMode={authModalMode}
        onClose={() => setAuthModalOpen(false)}
        onSuccess={() => {
          setAccountError(null);
          setAccountMessage('Đăng nhập và đồng bộ dữ liệu thành công.');
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  scrollContent: {
    paddingHorizontal: 16,
    paddingTop: 8,
    gap: 14,
    paddingBottom: 112,
  },
  groupWrapper: {
    gap: 8,
  },
  groupLabel: {
    paddingHorizontal: 4,
    letterSpacing: 0.4,
  },
  card: {
    borderWidth: 1,
    borderRadius: 20,
    padding: 14,
    gap: 12,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.03,
    shadowRadius: 10,
    elevation: 2,
  },
  rowHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  subSectionRow: {
    gap: 6,
  },
  compactRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  voiceStatusBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  fontGridRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    padding: 4,
    borderRadius: 14,
    gap: 4,
  },
  fontGridBtn: {
    flexBasis: '48.5%',
    flexGrow: 1,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: 6,
    borderRadius: 11,
  },
  genderSegmentedRow: {
    flexDirection: 'row',
    padding: 3,
    borderRadius: 14,
    gap: 4,
  },
  genderBtn: {
    flex: 1,
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 8,
    borderRadius: 11,
  },
  segmentedRow: {
    flexDirection: 'row',
    padding: 3,
    borderRadius: 14,
    gap: 4,
  },
  segmentBtn: {
    flex: 1,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    borderRadius: 11,
  },
  segmentBtnActiveLight: {
    backgroundColor: '#FFFFFF',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.06,
    shadowRadius: 4,
    elevation: 2,
  },
  previewRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 10,
    borderTopWidth: 1,
    gap: 10,
  },
  switchLabelCol: {
    flex: 1,
    gap: 2,
  },
  compactBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: 48,
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 14,
  },
  emergencyTriggerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    borderWidth: 1,
    borderRadius: 14,
    padding: 12,
  },
  compactInput: {
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
    minHeight: 60,
    textAlignVertical: 'top',
  },
  statusDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  textActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 48,
    gap: 4,
    paddingHorizontal: 10,
    borderRadius: 10,
  },
  offlinePill: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
  },
  privacySectionBox: {
    borderWidth: 1,
    borderRadius: 14,
    padding: 12,
    gap: 8,
  },
  permStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  permActionBtn: {
    minHeight: 48,
    minWidth: 48,
    paddingHorizontal: 12,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tipText: {
    fontSize: 12,
    lineHeight: 18,
  },
  disclaimerBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
  },
  accountSectionBox: {
    borderTopWidth: 1,
    paddingTop: 12,
    gap: 10,
  },
  accountHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  accountAvatar: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  accountButtonsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  accountPrimaryBtn: {
    flex: 1,
    minHeight: 46,
    borderRadius: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 12,
  },
  accountSecondaryBtn: {
    flex: 1,
    minHeight: 46,
    borderRadius: 14,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 12,
  },
  accountLoggedInControls: {
    gap: 10,
  },
  accountConfirmBox: {
    padding: 12,
    borderRadius: 14,
    borderWidth: 1,
    gap: 8,
  },
  logoutOptionBtn: {
    minHeight: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  deleteAccountLink: {
    alignSelf: 'center',
    paddingVertical: 6,
  },
});
