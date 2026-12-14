import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Linking,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { hapticLight, hapticSuccess } from '../../core/haptics/hapticFeedback.ts';
import { VI_STRINGS } from '../../core/i18n/vi.ts';
import { useSystemStore } from '../../core/store/systemStatus.ts';
import { AppText, useAppTheme } from '../../core/theme/ThemeProvider.tsx';
import type { FontScaleLevel } from '../../core/theme/tokens.ts';
import { hasVietnameseVoice, speakVietnamese } from '../../core/tts/speechService.ts';
import { checkCameraPermission, requestCameraPermission } from '../camera/cameraPermissions.ts';

export interface OnboardingModalProps {
  visible: boolean;
  onClose: () => void;
}

const FONT_LEVEL_OPTIONS: Array<{ level: FontScaleLevel; shortLabel: string }> = [
  { level: 'small', shortLabel: 'Nhỏ' },
  { level: 'medium', shortLabel: 'Vừa' },
  { level: 'large', shortLabel: 'To' },
  { level: 'max', shortLabel: 'Cực đại' },
];

const STEP1_ICONS: Array<React.ComponentProps<typeof Ionicons>['name']> = [
  'hand-left-outline',
  'albums-outline',
  'shield-checkmark-outline',
];

export function OnboardingModal({
  visible,
  onClose,
}: OnboardingModalProps): React.ReactElement {
  const theme = useAppTheme();
  const highContrast = theme.isHighContrast;

  const permissionState = useSystemStore((s) => s.permissionState);
  const fontLevel = useSystemStore((s) => s.fontLevel);
  const speechRate = useSystemStore((s) => s.speechRate);
  const setFontLevel = useSystemStore((s) => s.setFontLevel);
  const setOnboardingStatus = useSystemStore((s) => s.setOnboardingStatus);
  const setStatusLight = useSystemStore((s) => s.setStatusLight);

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [requestingCam, setRequestingCam] = useState(false);
  const [voiceReady, setVoiceReady] = useState<boolean | null>(null);
  const [checkingVoice, setCheckingVoice] = useState(false);

  useEffect(() => {
    if (!visible) return;
    void checkCameraPermission();
    const appSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void checkCameraPermission();
      }
    });
    return () => {
      appSub.remove();
    };
  }, [visible]);

  const handleRequestCamera = async () => {
    if (requestingCam) return;
    hapticLight();
    setRequestingCam(true);
    try {
      const next = await requestCameraPermission();
      if (next === 'granted') {
        hapticSuccess();
      } else {
        setStatusLight('attention');
      }
    } finally {
      setRequestingCam(false);
    }
  };

  const handleCheckVoice = async () => {
    if (checkingVoice) return;
    hapticLight();
    setCheckingVoice(true);
    try {
      const ok = await hasVietnameseVoice();
      setVoiceReady(ok);
      if (ok) {
        hapticSuccess();
        speakVietnamese(VI_STRINGS.onboarding.fontPreviewSample, { rate: speechRate });
      } else {
        setStatusLight('attention');
      }
    } finally {
      setCheckingVoice(false);
    }
  };

  const handleSkip = () => {
    hapticLight();
    setOnboardingStatus('skipped');
    setStep(1);
    onClose();
  };

  const handleFinish = () => {
    hapticSuccess();
    setOnboardingStatus('completed');
    setStep(1);
    onClose();
  };

  const isCamGranted = permissionState === 'granted';
  const isCamBlocked = permissionState === 'never_ask_again';

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={handleSkip}>
      <SafeAreaView
        testID="onboarding-modal"
        style={[
          styles.root,
          {
            backgroundColor: theme.colors.bg,
          },
        ]}
      >
        {/* Thanh tiến trình gọn 3 bước & nút Bỏ qua */}
        <View style={[styles.topRow, { paddingHorizontal: theme.spacing.lg, paddingTop: theme.spacing.sm }]}>
          <View style={styles.progressCol}>
            <View style={styles.progressBarsRow} accessibilityLabel={`${VI_STRINGS.onboarding.stepLabel} ${step}/3`}>
              {([1, 2, 3] as const).map((idx) => {
                const filled = idx <= step;
                return (
                  <View
                    key={idx}
                    testID={`onboarding-progress-${idx}`}
                    style={[
                      styles.progressSegment,
                      {
                        backgroundColor: filled
                          ? theme.colors.primary
                          : highContrast
                            ? theme.colors.surface
                            : theme.colors.border,
                        borderColor: highContrast ? theme.colors.border : 'transparent',
                        borderWidth: highContrast ? 1 : 0,
                      },
                    ]}
                  />
                );
              })}
            </View>
            <AppText variant="caption" weight="600" color={theme.colors.textMuted}>
              {VI_STRINGS.onboarding.stepLabel} {step} / 3
            </AppText>
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={VI_STRINGS.onboarding.skip}
            testID="onboarding-skip-btn"
            onPress={handleSkip}
            style={({ pressed }) => [
              styles.skipBtn,
              {
                minHeight: theme.dimensions.minTouchTarget,
                borderRadius: theme.radii.button,
                borderColor: highContrast ? theme.colors.border : 'transparent',
                borderWidth: highContrast ? 1 : 0,
                backgroundColor: pressed ? theme.colors.surface : 'transparent',
              },
            ]}
          >
            <AppText variant="label" weight="600" color={theme.colors.textMuted}>
              {VI_STRINGS.onboarding.skip}
            </AppText>
          </Pressable>
        </View>

        {/* Nội dung có cuộn để chữ To / Cực đại không bao giờ bị cắt */}
        <ScrollView
          contentContainerStyle={[
            styles.scrollBody,
            {
              paddingHorizontal: theme.spacing.lg,
              paddingVertical: theme.spacing.md,
              gap: theme.spacing.lg,
            },
          ]}
          showsVerticalScrollIndicator={false}
        >
          {step === 1 ? (
            <View style={{ gap: theme.spacing.lg }}>
              <View style={styles.heroHeader}>
                <View
                  style={[
                    styles.emblemBox,
                    {
                      backgroundColor: highContrast ? theme.colors.surface : '#EFF6FF',
                      borderColor: highContrast ? theme.colors.primary : '#DBEAFE',
                    },
                  ]}
                >
                  <Ionicons name="hand-left" size={32} color={theme.colors.primary} />
                </View>
                <AppText variant="display" weight="700" color={theme.colors.text}>
                  {VI_STRINGS.onboarding.step1Title}
                </AppText>
                <AppText variant="body" color={theme.colors.textMuted}>
                  {VI_STRINGS.onboarding.step1Body}
                </AppText>
              </View>

              <View style={{ gap: theme.spacing.md }}>
                {VI_STRINGS.onboarding.step1Points.map((pt, idx) => (
                  <View
                    key={pt.title}
                    style={[
                      styles.featureRow,
                      {
                        backgroundColor: theme.colors.surface,
                        borderColor: theme.colors.border,
                        borderRadius: theme.radii.subCard,
                        padding: theme.spacing.md,
                      },
                    ]}
                  >
                    <View
                      style={[
                        styles.featureIconCircle,
                        {
                          backgroundColor: theme.colors.bg,
                          borderColor: theme.colors.border,
                        },
                      ]}
                    >
                      <Ionicons
                        name={STEP1_ICONS[idx] ?? 'checkmark-outline'}
                        size={20}
                        color={theme.colors.primary}
                      />
                    </View>
                    <View style={{ flex: 1, gap: 2 }}>
                      <AppText variant="subhead" weight="700" color={theme.colors.text}>
                        {pt.title}
                      </AppText>
                      <AppText variant="label" color={theme.colors.textMuted}>
                        {pt.desc}
                      </AppText>
                    </View>
                  </View>
                ))}
              </View>
            </View>
          ) : null}

          {step === 2 ? (
            <View style={{ gap: theme.spacing.lg }}>
              <View style={styles.heroHeader}>
                <View
                  style={[
                    styles.emblemBox,
                    {
                      backgroundColor: highContrast ? theme.colors.surface : '#EFF6FF',
                      borderColor: highContrast ? theme.colors.primary : '#DBEAFE',
                    },
                  ]}
                >
                  <Ionicons
                    name={isCamGranted ? 'checkmark-circle' : 'videocam-outline'}
                    size={32}
                    color={isCamGranted ? theme.colors.success : theme.colors.primary}
                  />
                </View>
                <AppText variant="display" weight="700" color={theme.colors.text}>
                  {VI_STRINGS.onboarding.step2Title}
                </AppText>
                <AppText variant="body" color={theme.colors.textMuted}>
                  {VI_STRINGS.onboarding.step2Body}
                </AppText>
              </View>

              <View
                style={[
                  styles.infoStrip,
                  {
                    backgroundColor: theme.colors.surface,
                    borderColor: theme.colors.border,
                    borderRadius: theme.radii.subCard,
                    padding: theme.spacing.md,
                  },
                ]}
              >
                <Ionicons name="shield-checkmark-outline" size={20} color={theme.colors.success} />
                <AppText variant="label" weight="600" color={theme.colors.text} style={{ flex: 1 }}>
                  {VI_STRINGS.onboarding.step2Privacy}
                </AppText>
              </View>

              <View
                style={[
                  styles.statusCard,
                  {
                    backgroundColor: theme.colors.surface,
                    borderColor: isCamGranted ? theme.colors.success : theme.colors.border,
                    borderRadius: theme.radii.subCard,
                    padding: theme.spacing.md,
                    gap: theme.spacing.md,
                  },
                ]}
              >
                <View style={styles.statusRow}>
                  <Ionicons
                    name={isCamGranted ? 'checkmark-circle' : 'information-circle-outline'}
                    size={20}
                    color={
                      isCamGranted
                        ? theme.colors.success
                        : permissionState === 'unknown'
                          ? theme.colors.textMuted
                          : theme.colors.warning
                    }
                  />
                  <AppText
                    variant="label"
                    weight="700"
                    testID="onboarding-permission-status"
                    style={{ flex: 1 }}
                    color={
                      isCamGranted
                        ? theme.colors.success
                        : permissionState === 'unknown'
                          ? theme.colors.text
                          : theme.colors.warning
                    }
                  >
                    {VI_STRINGS.onboarding.permissionLabels[permissionState]}
                  </AppText>
                </View>

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    isCamGranted
                      ? VI_STRINGS.onboarding.permissionReadyButton
                      : VI_STRINGS.onboarding.requestPermissions
                  }
                  testID="onboarding-request-perm-btn"
                  disabled={requestingCam || isCamGranted}
                  onPress={handleRequestCamera}
                  style={({ pressed }) => [
                    styles.actionBtn,
                    {
                      minHeight: theme.dimensions.primaryActionMinHeight,
                      borderRadius: theme.radii.button,
                      backgroundColor: isCamGranted ? theme.colors.bg : theme.colors.primary,
                      borderColor: isCamGranted ? theme.colors.success : theme.colors.primary,
                      borderWidth: 1,
                      opacity: requestingCam ? 0.7 : pressed ? 0.9 : 1,
                    },
                  ]}
                >
                  {requestingCam ? (
                    <ActivityIndicator size="small" color={theme.colors.onPrimary} />
                  ) : (
                    <Ionicons
                      name={isCamGranted ? 'checkmark-outline' : 'camera-outline'}
                      size={20}
                      color={isCamGranted ? theme.colors.success : theme.colors.onPrimary}
                    />
                  )}
                  <AppText
                    variant="body"
                    weight="700"
                    color={isCamGranted ? theme.colors.success : theme.colors.onPrimary}
                  >
                    {isCamGranted
                      ? VI_STRINGS.onboarding.permissionReadyButton
                      : VI_STRINGS.onboarding.requestPermissions}
                  </AppText>
                </Pressable>

                {isCamBlocked ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={VI_STRINGS.onboarding.openSystemSettings}
                    onPress={() => Linking.openSettings().catch(() => {})}
                    style={[
                      styles.secondaryBtn,
                      {
                        minHeight: theme.dimensions.minTouchTarget,
                        borderRadius: theme.radii.button,
                        borderColor: theme.colors.border,
                        backgroundColor: theme.colors.bg,
                      },
                    ]}
                  >
                    <AppText variant="label" weight="700" color={theme.colors.text}>
                      {VI_STRINGS.onboarding.openSystemSettings}
                    </AppText>
                  </Pressable>
                ) : null}
              </View>
            </View>
          ) : null}

          {step === 3 ? (
            <View style={{ gap: theme.spacing.lg }}>
              <View style={styles.heroHeader}>
                <View
                  style={[
                    styles.emblemBox,
                    {
                      backgroundColor: highContrast ? theme.colors.surface : '#EFF6FF',
                      borderColor: highContrast ? theme.colors.primary : '#DBEAFE',
                    },
                  ]}
                >
                  <Ionicons name="volume-high-outline" size={32} color={theme.colors.primary} />
                </View>
                <AppText variant="display" weight="700" color={theme.colors.text}>
                  {VI_STRINGS.onboarding.step3Title}
                </AppText>
                <AppText variant="body" color={theme.colors.textMuted}>
                  {VI_STRINGS.onboarding.step3Body}
                </AppText>
              </View>

              {/* Chọn cỡ chữ ngay trong lúc chào mừng */}
              <View
                style={[
                  styles.statusCard,
                  {
                    backgroundColor: theme.colors.surface,
                    borderColor: theme.colors.border,
                    borderRadius: theme.radii.subCard,
                    padding: theme.spacing.md,
                    gap: theme.spacing.md,
                  },
                ]}
              >
                <AppText variant="label" weight="700" color={theme.colors.textMuted}>
                  {VI_STRINGS.settings.fontScaleTitle}
                </AppText>
                <View style={styles.fontRow}>
                  {FONT_LEVEL_OPTIONS.map((opt) => {
                    const active = fontLevel === opt.level;
                    return (
                      <Pressable
                        key={opt.level}
                        accessibilityRole="button"
                        accessibilityLabel={VI_STRINGS.settings.fontLabels[opt.level]}
                        testID={`onboarding-font-${opt.level}`}
                        onPress={() => {
                          hapticLight();
                          setFontLevel(opt.level);
                        }}
                        style={[
                          styles.fontBtn,
                          {
                            minHeight: theme.dimensions.minTouchTarget,
                            borderRadius: theme.radii.subCard,
                            backgroundColor: active ? theme.colors.primary : theme.colors.bg,
                            borderColor: active ? theme.colors.primary : theme.colors.border,
                          },
                        ]}
                      >
                        <AppText
                          variant="label"
                          weight="700"
                          numberOfLines={1}
                          color={active ? theme.colors.onPrimary : theme.colors.text}
                        >
                          {opt.shortLabel}
                        </AppText>
                      </Pressable>
                    );
                  })}
                </View>

                <View
                  style={[
                    styles.previewBox,
                    {
                      backgroundColor: theme.colors.bg,
                      borderColor: theme.colors.border,
                      borderRadius: theme.radii.subCard,
                      padding: theme.spacing.md,
                    },
                  ]}
                >
                  <AppText variant="body" weight="600" color={theme.colors.text} testID="onboarding-font-preview">
                    {VI_STRINGS.onboarding.fontPreviewSample}
                  </AppText>
                </View>
              </View>

              {/* Kiểm tra & nghe thử giọng tiếng Việt */}
              <View
                style={[
                  styles.statusCard,
                  {
                    backgroundColor: theme.colors.surface,
                    borderColor: voiceReady ? theme.colors.success : theme.colors.border,
                    borderRadius: theme.radii.subCard,
                    padding: theme.spacing.md,
                    gap: theme.spacing.sm,
                  },
                ]}
              >
                {voiceReady !== null ? (
                  <View style={styles.statusRow}>
                    <Ionicons
                      name={voiceReady ? 'checkmark-circle' : 'alert-circle-outline'}
                      size={20}
                      color={voiceReady ? theme.colors.success : theme.colors.warning}
                    />
                    <AppText
                      variant="label"
                      weight="700"
                      style={{ flex: 1 }}
                      color={voiceReady ? theme.colors.success : theme.colors.warning}
                    >
                      {voiceReady
                        ? VI_STRINGS.onboarding.voiceReady
                        : VI_STRINGS.onboarding.voiceMissing}
                    </AppText>
                  </View>
                ) : null}

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={VI_STRINGS.onboarding.checkVoice}
                  testID="onboarding-check-voice-btn"
                  disabled={checkingVoice}
                  onPress={handleCheckVoice}
                  style={({ pressed }) => [
                    styles.secondaryBtn,
                    {
                      minHeight: theme.dimensions.primaryActionMinHeight,
                      borderRadius: theme.radii.button,
                      borderColor: theme.colors.primary,
                      backgroundColor: theme.colors.bg,
                      opacity: checkingVoice ? 0.7 : pressed ? 0.88 : 1,
                    },
                  ]}
                >
                  {checkingVoice ? (
                    <ActivityIndicator size="small" color={theme.colors.primary} />
                  ) : (
                    <Ionicons name="volume-medium-outline" size={20} color={theme.colors.primary} />
                  )}
                  <AppText variant="body" weight="700" color={theme.colors.primary}>
                    {checkingVoice ? 'Đang kiểm tra...' : VI_STRINGS.onboarding.checkVoice}
                  </AppText>
                </Pressable>
              </View>
            </View>
          ) : null}
        </ScrollView>

        {/* Thanh nút điều hướng cố định dưới đáy */}
        <View
          style={[
            styles.footerRow,
            {
              paddingHorizontal: theme.spacing.lg,
              paddingTop: theme.spacing.sm,
              paddingBottom: theme.spacing.lg,
              borderTopColor: theme.colors.border,
              backgroundColor: theme.colors.bg,
            },
          ]}
        >
          {step > 1 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={VI_STRINGS.onboarding.back}
              onPress={() => {
                hapticLight();
                setStep((s) => (s === 3 ? 2 : 1));
              }}
              style={({ pressed }) => [
                styles.secondaryBtn,
                {
                  flex: 1,
                  minHeight: theme.dimensions.primaryActionMinHeight,
                  borderRadius: theme.radii.button,
                  borderColor: theme.colors.border,
                  backgroundColor: theme.colors.surface,
                  opacity: pressed ? 0.88 : 1,
                },
              ]}
            >
              <AppText variant="body" weight="700" color={theme.colors.text}>
                {VI_STRINGS.onboarding.back}
              </AppText>
            </Pressable>
          ) : null}

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              step === 3 ? VI_STRINGS.onboarding.finish : VI_STRINGS.onboarding.next
            }
            testID="onboarding-next-btn"
            onPress={() => {
              if (step < 3) {
                hapticLight();
                setStep((s) => (s === 1 ? 2 : 3));
              } else {
                handleFinish();
              }
            }}
            style={({ pressed }) => [
              styles.actionBtn,
              {
                flex: 1.5,
                minHeight: theme.dimensions.primaryActionMinHeight,
                borderRadius: theme.radii.button,
                backgroundColor: theme.colors.primary,
                opacity: pressed ? 0.9 : 1,
              },
            ]}
          >
            <AppText variant="body" weight="700" color={theme.colors.onPrimary}>
              {step === 3 ? VI_STRINGS.onboarding.finish : VI_STRINGS.onboarding.next}
            </AppText>
          </Pressable>
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  topRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
  },
  progressCol: {
    flex: 1,
    gap: 6,
  },
  progressBarsRow: {
    flexDirection: 'row',
    gap: 6,
  },
  progressSegment: {
    flex: 1,
    height: 6,
    borderRadius: 999,
  },
  skipBtn: {
    paddingHorizontal: 12,
    justifyContent: 'center',
    alignItems: 'center',
  },
  scrollBody: {
    flexGrow: 1,
    justifyContent: 'center',
  },
  heroHeader: {
    gap: 10,
  },
  emblemBox: {
    width: 64,
    height: 64,
    borderRadius: 20,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  featureRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    borderWidth: 1,
  },
  featureIconCircle: {
    width: 40,
    height: 40,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  infoStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
  },
  statusCard: {
    borderWidth: 1,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  fontRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  fontBtn: {
    flexGrow: 1,
    flexBasis: '22%',
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
  },
  previewBox: {
    borderWidth: 1,
  },
  actionBtn: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
  },
  secondaryBtn: {
    flexDirection: 'row',
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
  },
  footerRow: {
    flexDirection: 'row',
    gap: 10,
    borderTopWidth: 1,
  },
});
