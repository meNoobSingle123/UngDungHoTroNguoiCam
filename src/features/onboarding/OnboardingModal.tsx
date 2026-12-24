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
        edges={['top', 'bottom']}
        style={[
          styles.root,
          { backgroundColor: highContrast ? theme.colors.bg : '#FFFFFF' },
        ]}
      >
        {/* Top bar: minimal pill dots + subtle skip */}
        <View style={styles.topRow}>
          <View
            style={styles.dotsRow}
            accessibilityLabel={`${VI_STRINGS.onboarding.stepLabel} ${step}/3`}
          >
            {([1, 2, 3] as const).map((idx) => {
              const isCurrent = idx === step;
              const isPassed = idx < step;
              return (
                <View
                  key={idx}
                  testID={`onboarding-progress-${idx}`}
                  style={[
                    styles.dot,
                    isCurrent && styles.dotActive,
                    {
                      backgroundColor: isCurrent
                        ? theme.colors.primary
                        : isPassed
                          ? highContrast
                            ? theme.colors.primary
                            : '#7DD3FC'
                          : highContrast
                            ? theme.colors.surface
                            : '#E2E8F0',
                      borderColor: highContrast ? theme.colors.border : 'transparent',
                      borderWidth: highContrast ? 1 : 0,
                    },
                  ]}
                />
              );
            })}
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
                opacity: pressed ? 0.65 : 1,
              },
            ]}
          >
            <AppText variant="label" weight="600" color={theme.colors.textMuted}>
              {VI_STRINGS.onboarding.skip}
            </AppText>
          </Pressable>
        </View>

        <ScrollView
          contentContainerStyle={styles.scrollBody}
          showsVerticalScrollIndicator={false}
        >
          {/* ─── BƯỚC 1: Minh họa hội thoại 2 chiều sống động ─── */}
          {step === 1 ? (
            <View style={styles.stepContent}>
              <View
                style={[
                  styles.visualStage,
                  {
                    backgroundColor: highContrast ? theme.colors.surface : '#EDF6FB',
                    borderColor: highContrast ? theme.colors.border : '#DCEEF8',
                  },
                ]}
              >
                <View style={styles.stageTopPills}>
                  <View
                    style={[
                      styles.miniBadge,
                      {
                        backgroundColor: highContrast ? theme.colors.bg : '#FFFFFF',
                        borderColor: highContrast ? theme.colors.primary : '#B8D9EC',
                      },
                    ]}
                  >
                    <Ionicons name="cloud-offline-outline" size={13} color={theme.colors.primary} />
                    <AppText variant="caption" weight="700" color={theme.colors.primary}>
                      Không cần mạng
                    </AppText>
                  </View>
                  <View
                    style={[
                      styles.miniBadge,
                      {
                        backgroundColor: highContrast ? theme.colors.bg : '#FEF2F2',
                        borderColor: highContrast ? theme.colors.danger : '#FECACA',
                      },
                    ]}
                  >
                    <AppText variant="caption" weight="700" color={theme.colors.danger}>
                      SOS 1,5s
                    </AppText>
                  </View>
                </View>

                <View style={styles.mockChatWrap}>
                  <View
                    style={[
                      styles.mockBubbleMe,
                      { backgroundColor: theme.colors.primary },
                    ]}
                  >
                    <AppText variant="label" weight="700" color={theme.colors.onPrimary}>
                      Tôi muốn uống nước.
                    </AppText>
                    <View style={styles.mockBubbleMeta}>
                      <Ionicons name="volume-high" size={12} color={theme.colors.onPrimary} />
                      <AppText variant="caption" color={theme.colors.onPrimary}>
                        Đọc to · Chữ lớn 180°
                      </AppText>
                    </View>
                  </View>

                  <View
                    style={[
                      styles.mockBubbleOther,
                      {
                        backgroundColor: highContrast ? theme.colors.bg : '#FFFFFF',
                        borderColor: highContrast ? theme.colors.border : '#E2E8F0',
                      },
                    ]}
                  >
                    <AppText variant="label" weight="600" color={theme.colors.text}>
                      Đợi mình một chút nhé!
                    </AppText>
                    <AppText variant="caption" color={theme.colors.textMuted}>
                      Người đối diện chọn 1 chạm
                    </AppText>
                  </View>
                </View>
              </View>

              <View style={styles.copyBlock}>
                <AppText variant="title" weight="700" color={theme.colors.text} style={styles.heroTitle}>
                  {VI_STRINGS.onboarding.step1Title}
                </AppText>
                <AppText variant="body" color={theme.colors.textMuted} style={styles.heroSubtitle}>
                  {VI_STRINGS.onboarding.step1Body}
                </AppText>
              </View>

              <View style={styles.cleanList}>
                {VI_STRINGS.onboarding.step1Points.map((pt) => (
                  <View key={pt.title} style={styles.cleanListRow}>
                    <Ionicons
                      name="checkmark-circle"
                      size={20}
                      color={theme.colors.primary}
                      style={{ marginTop: 2 }}
                    />
                    <View style={{ flex: 1, gap: 2 }}>
                      <AppText variant="subhead" weight="700" color={theme.colors.text}>
                        {pt.title}
                      </AppText>
                      <AppText variant="caption" color={theme.colors.textMuted}>
                        {pt.desc}
                      </AppText>
                    </View>
                  </View>
                ))}
              </View>
            </View>
          ) : null}

          {/* ─── BƯỚC 2: Minh họa khung ngắm Camera & quyền riêng tư ─── */}
          {step === 2 ? (
            <View style={styles.stepContent}>
              <View
                style={[
                  styles.cameraPreviewStage,
                  {
                    backgroundColor: highContrast ? '#000000' : '#0F172A',
                    borderColor: isCamGranted
                      ? theme.colors.success
                      : highContrast
                        ? theme.colors.primary
                        : '#1E293B',
                  },
                ]}
              >
                <View style={[styles.bracket, styles.bTL, { borderColor: isCamGranted ? '#4ADE80' : '#60A5FA' }]} />
                <View style={[styles.bracket, styles.bTR, { borderColor: isCamGranted ? '#4ADE80' : '#60A5FA' }]} />
                <View style={[styles.bracket, styles.bBL, { borderColor: isCamGranted ? '#4ADE80' : '#60A5FA' }]} />
                <View style={[styles.bracket, styles.bBR, { borderColor: isCamGranted ? '#4ADE80' : '#60A5FA' }]} />

                <View
                  style={[
                    styles.cameraCenterCircle,
                    {
                      backgroundColor: isCamGranted
                        ? 'rgba(34, 197, 94, 0.18)'
                        : 'rgba(96, 165, 250, 0.18)',
                    },
                  ]}
                >
                  <Ionicons
                    name={isCamGranted ? 'checkmark-circle' : 'hand-left'}
                    size={42}
                    color={isCamGranted ? '#4ADE80' : '#60A5FA'}
                  />
                </View>

                <View style={styles.privacyPillDark}>
                  <Ionicons name="shield-checkmark" size={14} color="#4ADE80" />
                  <AppText variant="caption" weight="600" color="#E2E8F0">
                    {VI_STRINGS.onboarding.step2Privacy}
                  </AppText>
                </View>
              </View>

              <View style={styles.copyBlock}>
                <AppText variant="title" weight="700" color={theme.colors.text} style={styles.heroTitle}>
                  {VI_STRINGS.onboarding.step2Title}
                </AppText>
                <AppText variant="body" color={theme.colors.textMuted} style={styles.heroSubtitle}>
                  {VI_STRINGS.onboarding.step2Body}
                </AppText>
              </View>

              <View style={styles.cameraActionBlock}>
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
                    styles.inlineActionBtn,
                    {
                      minHeight: theme.dimensions.primaryActionMinHeight,
                      backgroundColor: isCamGranted
                        ? highContrast
                          ? theme.colors.surface
                          : '#F0FDF4'
                        : theme.colors.primary,
                      borderColor: isCamGranted ? theme.colors.success : theme.colors.primary,
                      opacity: requestingCam ? 0.7 : pressed ? 0.9 : 1,
                    },
                  ]}
                >
                  {requestingCam ? (
                    <ActivityIndicator size="small" color={theme.colors.onPrimary} />
                  ) : (
                    <Ionicons
                      name={isCamGranted ? 'checkmark-circle' : 'camera-outline'}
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

                <AppText
                  variant="caption"
                  weight="600"
                  testID="onboarding-permission-status"
                  color={
                    isCamGranted
                      ? theme.colors.success
                      : permissionState === 'unknown'
                        ? theme.colors.textMuted
                        : theme.colors.warning
                  }
                  style={styles.centerText}
                >
                  {VI_STRINGS.onboarding.permissionLabels[permissionState]}
                </AppText>

                {isCamBlocked ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={VI_STRINGS.onboarding.openSystemSettings}
                    onPress={() => Linking.openSettings().catch(() => {})}
                    style={[
                      styles.secondaryBtn,
                      {
                        minHeight: theme.dimensions.minTouchTarget,
                        borderColor: theme.colors.border,
                        backgroundColor: theme.colors.surface,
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

          {/* ─── BƯỚC 3: Xem trước cỡ chữ trực tiếp & thử giọng đọc ─── */}
          {step === 3 ? (
            <View style={styles.stepContent}>
              <View style={styles.copyBlock}>
                <AppText variant="title" weight="700" color={theme.colors.text} style={styles.heroTitle}>
                  {VI_STRINGS.onboarding.step3Title}
                </AppText>
                <AppText variant="body" color={theme.colors.textMuted} style={styles.heroSubtitle}>
                  {VI_STRINGS.onboarding.step3Body}
                </AppText>
              </View>

              {/* Xem trước bong bóng tin nhắn thực tế theo cỡ chữ */}
              <View
                style={[
                  styles.liveBubbleStage,
                  {
                    backgroundColor: highContrast ? theme.colors.surface : '#F5F8FA',
                    borderColor: theme.colors.border,
                  },
                ]}
              >
                <View
                  style={[
                    styles.livePreviewBubble,
                    {
                      backgroundColor: highContrast ? theme.colors.bg : '#EDF6FB',
                      borderColor: highContrast ? theme.colors.primary : '#B8D9EC',
                    },
                  ]}
                >
                  <AppText variant="caption" weight="700" color={theme.colors.primary}>
                    Tôi
                  </AppText>
                  <AppText
                    variant="body"
                    weight="600"
                    color={theme.colors.text}
                    testID="onboarding-font-preview"
                  >
                    {VI_STRINGS.onboarding.fontPreviewSample}
                  </AppText>
                </View>

                <View
                  style={[
                    styles.segmentedTrack,
                    { backgroundColor: highContrast ? theme.colors.bg : '#E2E8F0' },
                  ]}
                >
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
                          styles.segmentItem,
                          active && {
                            backgroundColor: highContrast ? theme.colors.primary : '#FFFFFF',
                            shadowColor: '#0F172A',
                            shadowOffset: { width: 0, height: 1 },
                            shadowOpacity: 0.08,
                            shadowRadius: 3,
                            elevation: 2,
                          },
                        ]}
                      >
                        <AppText
                          variant="caption"
                          weight="700"
                          numberOfLines={1}
                          color={
                            active
                              ? highContrast
                                ? theme.colors.onPrimary
                                : theme.colors.primary
                              : theme.colors.textMuted
                          }
                        >
                          {opt.shortLabel}
                        </AppText>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              {/* Nút thử giọng tiếng Việt gọn đẹp */}
              <View style={styles.voiceCheckWrap}>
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
                      borderColor: voiceReady ? theme.colors.success : theme.colors.primary,
                      backgroundColor: voiceReady
                        ? highContrast
                          ? theme.colors.surface
                          : '#F0FDF4'
                        : highContrast
                          ? theme.colors.surface
                          : '#FFFFFF',
                      opacity: checkingVoice ? 0.7 : pressed ? 0.88 : 1,
                    },
                  ]}
                >
                  {checkingVoice ? (
                    <ActivityIndicator size="small" color={theme.colors.primary} />
                  ) : (
                    <Ionicons
                      name={voiceReady ? 'checkmark-circle' : 'volume-high-outline'}
                      size={20}
                      color={voiceReady ? theme.colors.success : theme.colors.primary}
                    />
                  )}
                  <AppText
                    variant="body"
                    weight="700"
                    color={voiceReady ? theme.colors.success : theme.colors.primary}
                  >
                    {checkingVoice ? 'Đang kiểm tra...' : VI_STRINGS.onboarding.checkVoice}
                  </AppText>
                </Pressable>

                {voiceReady !== null ? (
                  <AppText
                    variant="caption"
                    weight="600"
                    color={voiceReady ? theme.colors.success : theme.colors.warning}
                    style={styles.centerText}
                  >
                    {voiceReady
                      ? VI_STRINGS.onboarding.voiceReady
                      : VI_STRINGS.onboarding.voiceMissing}
                  </AppText>
                ) : null}
              </View>
            </View>
          ) : null}
        </ScrollView>

        {/* Footer buttons */}
        <View
          style={[
            styles.footerRow,
            { backgroundColor: highContrast ? theme.colors.bg : '#FFFFFF' },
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
                styles.backBtn,
                {
                  minHeight: theme.dimensions.primaryActionMinHeight,
                  borderColor: theme.colors.border,
                  backgroundColor: highContrast ? theme.colors.surface : '#F5F8FA',
                  opacity: pressed ? 0.85 : 1,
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
              styles.nextBtn,
              {
                minHeight: theme.dimensions.primaryActionMinHeight,
                backgroundColor: theme.colors.primary,
                opacity: pressed ? 0.9 : 1,
              },
            ]}
          >
            <AppText variant="body" weight="700" color={theme.colors.onPrimary}>
              {step === 3 ? VI_STRINGS.onboarding.finish : VI_STRINGS.onboarding.next}
            </AppText>
            <Ionicons
              name={step === 3 ? 'checkmark' : 'arrow-forward'}
              size={20}
              color={theme.colors.onPrimary}
            />
          </Pressable>
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  topRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingTop: 8,
    paddingBottom: 4,
  },
  dotsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  dotActive: {
    width: 28,
  },
  skipBtn: {
    paddingHorizontal: 10,
    justifyContent: 'center',
    alignItems: 'center',
  },
  scrollBody: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: 22,
    paddingVertical: 14,
  },
  stepContent: {
    gap: 22,
  },
  visualStage: {
    borderRadius: 24,
    borderWidth: 1,
    padding: 18,
    gap: 14,
  },
  stageTopPills: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  miniBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
  },
  mockChatWrap: {
    gap: 10,
  },
  mockBubbleMe: {
    alignSelf: 'flex-end',
    maxWidth: '86%',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 18,
    borderBottomRightRadius: 4,
    gap: 4,
  },
  mockBubbleMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    opacity: 0.9,
  },
  mockBubbleOther: {
    alignSelf: 'flex-start',
    maxWidth: '86%',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 18,
    borderBottomLeftRadius: 4,
    borderWidth: 1,
    gap: 2,
  },
  copyBlock: {
    gap: 6,
  },
  heroTitle: {
    letterSpacing: -0.4,
  },
  heroSubtitle: {
    lineHeight: 24,
  },
  cleanList: {
    gap: 14,
  },
  cleanListRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
  },
  cameraPreviewStage: {
    height: 196,
    borderRadius: 24,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 18,
    gap: 14,
  },
  bracket: {
    position: 'absolute',
    width: 24,
    height: 24,
  },
  bTL: { top: 16, left: 16, borderTopWidth: 3, borderLeftWidth: 3, borderTopLeftRadius: 8 },
  bTR: { top: 16, right: 16, borderTopWidth: 3, borderRightWidth: 3, borderTopRightRadius: 8 },
  bBL: { bottom: 16, left: 16, borderBottomWidth: 3, borderLeftWidth: 3, borderBottomLeftRadius: 8 },
  bBR: { bottom: 16, right: 16, borderBottomWidth: 3, borderRightWidth: 3, borderBottomRightRadius: 8 },
  cameraCenterCircle: {
    width: 82,
    height: 82,
    borderRadius: 41,
    alignItems: 'center',
    justifyContent: 'center',
  },
  privacyPillDark: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(15, 23, 42, 0.72)',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
  },
  cameraActionBlock: {
    gap: 10,
  },
  inlineActionBtn: {
    borderRadius: 18,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 18,
  },
  liveBubbleStage: {
    borderRadius: 22,
    borderWidth: 1,
    padding: 16,
    gap: 14,
  },
  livePreviewBubble: {
    borderRadius: 16,
    borderBottomRightRadius: 4,
    borderWidth: 1,
    padding: 14,
    gap: 4,
  },
  segmentedTrack: {
    flexDirection: 'row',
    borderRadius: 14,
    padding: 4,
    gap: 4,
  },
  segmentItem: {
    flex: 1,
    minHeight: 44,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  voiceCheckWrap: {
    gap: 8,
  },
  secondaryBtn: {
    borderRadius: 18,
    borderWidth: 1.5,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 16,
  },
  centerText: {
    textAlign: 'center',
  },
  footerRow: {
    flexDirection: 'row',
    gap: 10,
    paddingHorizontal: 22,
    paddingTop: 10,
    paddingBottom: 16,
  },
  backBtn: {
    flex: 1,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
  },
  nextBtn: {
    flex: 1.7,
    borderRadius: 18,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 18,
  },
});
