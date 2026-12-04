import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppState,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import type { RecognizerEngine, RecognizerEvent } from '@sign/recognizer-contract';
import { buildSentence, type SentenceModifier } from '@sign/sentence-builder';
import { getWordDisplayText } from '@sign/sign-ui';
import { SignCameraScreen } from '@sign/sign-ui/camera-screen';
import {
  hapticLight,
  hapticSuccess,
  hapticWarning,
} from '../../core/haptics/hapticFeedback.ts';
import { VI_STRINGS } from '../../core/i18n/vi.ts';
import { findLatestBySpeaker, useSystemStore } from '../../core/store/systemStatus.ts';
import { LargeTextModal } from '../../core/theme/LargeTextModal.tsx';
import { AppText, useAppTheme } from '../../core/theme/ThemeProvider.tsx';
import { speakVietnamese } from '../../core/tts/speechService.ts';
import { CameraPermissionCard } from './CameraPermissionCard.tsx';
import {
  checkCameraPermission,
  openSystemAppSettings,
  requestCameraPermission,
} from './cameraPermissions.ts';
import {
  createCameraSentenceFlow,
  type CameraSentenceSnapshot,
} from './cameraSentenceFlow.ts';
import { createAppEngine, createFallbackProductionEngine } from './createAppEngine.ts';
import { LiveCameraPreview } from './LiveCameraPreview.tsx';

declare const __DEV__: boolean | undefined;

function renderDevPanel(engine: RecognizerEngine): React.ReactNode {
  if (typeof __DEV__ !== 'undefined' && __DEV__ === true) {
    if (engine.info().engine !== 'mock') return null;
    const { MockDebugPanel } = require('@sign/recognizer-mock/debug-panel') as {
      MockDebugPanel: React.ComponentType<{ engine: RecognizerEngine }>;
    };
    return <MockDebugPanel engine={engine} />;
  }
  return null;
}

/** Icon name for modifier pills */
const MODIFIER_ICONS: Record<SentenceModifier, React.ComponentProps<typeof Ionicons>['name']> = {
  none: 'chatbubble-outline',
  question: 'help-circle-outline',
  urgent: 'alert-circle-outline',
};

export interface CameraModalProps {
  visible: boolean;
  onClose: () => void;
}

export function CameraModal({
  visible,
  onClose,
}: CameraModalProps): React.ReactElement {
  const theme = useAppTheme();
  const highContrast = theme.isHighContrast;
  const { height: windowHeight } = useWindowDimensions();
  const stageHeight = Math.max(350, Math.min(460, Math.round(windowHeight * 0.48)));

  const history = useSystemStore((s) => s.history);
  const addHistoryEntry = useSystemStore((s) => s.addHistoryEntry);
  const permissionState = useSystemStore((s) => s.permissionState);
  const latestOther = useMemo(() => findLatestBySpeaker(history, 'other'), [history]);

  const engine = useMemo(
    () =>
      createAppEngine({
        useDevEngine: true,
        createProductionEngine: createFallbackProductionEngine,
      }),
    []
  );

  const flowRef = useRef<ReturnType<typeof createCameraSentenceFlow> | null>(null);
  if (!flowRef.current) {
    flowRef.current = createCameraSentenceFlow({
      enabledWords: engine.info().enabledWords,
      onSpeak: (text) => {
        hapticSuccess();
        speakVietnamese(text, { rate: useSystemStore.getState().speechRate });
      },
      onRecordHistory: ({ text, tMs }) => addHistoryEntry('me', text, tMs),
    });
  }
  const flow = flowRef.current;

  const [snapshot, setSnapshot] = useState<CameraSentenceSnapshot>(() => flow.getSnapshot());
  const [modifier, setModifier] = useState<SentenceModifier>('none');
  const [facing, setFacing] = useState<'front' | 'back'>('front');
  const [autoPauseSpeak, setAutoPauseSpeak] = useState(true);
  const [devPanelOpen, setDevPanelOpen] = useState(false);
  const [requestingPerm, setRequestingPerm] = useState(false);
  const [largeTextSentence, setLargeTextSentence] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const refreshPermission = useCallback(async () => {
    await checkCameraPermission();
  }, []);

  useEffect(() => {
    if (!visible) return;
    void refreshPermission();
    const appSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void refreshPermission();
      }
    });
    return () => {
      appSub.remove();
    };
  }, [refreshPermission, visible]);

  useEffect(() => {
    if (!visible) return;
    const unsub = engine.subscribe((event: RecognizerEvent) => {
      setSnapshot(flow.handleEvent(event, Date.now()));
    });
    return () => {
      unsub();
    };
  }, [engine, flow, visible]);

  const canCorrect = flow.canCorrectAt(nowMs);
  const shouldTick =
    visible &&
    (snapshot.phase === 'capturing' || snapshot.phase === 'reviewing' || canCorrect);

  useEffect(() => {
    if (!shouldTick) return;
    const timer = setInterval(() => {
      const t = Date.now();
      const next = flow.tick(
        t,
        autoPauseSpeak ? { autoFinishModifier: modifier } : undefined
      );
      setSnapshot((prev) => (next !== prev ? next : prev));
      if (next.phase === 'reviewing' || !flow.canCorrectAt(t)) {
        setNowMs(t);
      }
    }, 250);
    return () => {
      clearInterval(timer);
    };
  }, [autoPauseSpeak, flow, modifier, shouldTick]);

  const handleRequestCamera = useCallback(async () => {
    if (requestingPerm) return;
    hapticLight();
    setRequestingPerm(true);
    try {
      await requestCameraPermission();
    } finally {
      setRequestingPerm(false);
    }
  }, [requestingPerm]);

  const handleToggleCapture = () => {
    if (permissionState !== 'granted') {
      if (permissionState === 'never_ask_again') {
        void openSystemAppSettings();
      } else {
        void handleRequestCamera();
      }
      return;
    }

    hapticLight();
    const t = Date.now();
    setNowMs(t);
    if (snapshot.phase === 'capturing' || snapshot.phase === 'unmatched_review') {
      setSnapshot(flow.finishCapture(modifier, t));
    } else {
      setSnapshot(flow.startCapture(t));
    }
  };

  const previewSentence = useMemo(() => {
    if (snapshot.composingWords.length === 0) return null;
    return buildSentence(
      snapshot.composingWords.map((item) => item.word),
      modifier
    );
  }, [modifier, snapshot.composingWords]);

  const reviewRemainingSeconds =
    snapshot.phase === 'reviewing' && snapshot.reviewDeadlineMs !== null
      ? Math.max(1, Math.ceil((snapshot.reviewDeadlineMs - nowMs) / 1000))
      : 2;

  const isCapturing = snapshot.phase === 'capturing' || snapshot.phase === 'unmatched_review';
  const cameraPermGranted = permissionState === 'granted';

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={[styles.root, { backgroundColor: theme.colors.bg }]}>
        {/* ─── Compact Header ─── */}
        <View
          style={[
            styles.header,
            {
              paddingHorizontal: theme.spacing.lg,
              paddingVertical: theme.spacing.xs,
              borderBottomColor: theme.colors.border,
              backgroundColor: theme.colors.surface,
            },
          ]}
        >
          <View style={styles.headerLeft}>
            <View
              style={[
                styles.headerIconCircle,
                {
                  backgroundColor: theme.colors.bg,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <Ionicons name="hand-right" size={18} color={theme.colors.primary} />
            </View>
            <AppText variant="title" bold color={theme.colors.text} numberOfLines={1}>
              {VI_STRINGS.camera.title}
            </AppText>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={VI_STRINGS.camera.closeButton}
            onPress={onClose}
            style={({ pressed }) => [
              styles.closeCircle,
              {
                minWidth: theme.dimensions.minTouchTarget,
                minHeight: theme.dimensions.minTouchTarget,
                backgroundColor: theme.colors.bg,
                borderColor: theme.colors.border,
                opacity: pressed ? 0.75 : 1,
              },
            ]}
          >
            <Ionicons name="close" size={22} color={theme.colors.text} />
          </Pressable>
        </View>

        <ScrollView
          contentContainerStyle={{
            paddingHorizontal: theme.spacing.md,
            paddingTop: theme.spacing.sm,
            paddingBottom: theme.spacing.xl,
            gap: theme.spacing.md,
            flexGrow: 1,
          }}
          showsVerticalScrollIndicator={false}
        >
          {/* ─── Người kia vừa nói ─── */}
          {latestOther ? (
            <View
              style={[
                styles.otherSaidCard,
                {
                  backgroundColor: theme.colors.surface,
                  borderColor: theme.colors.primary,
                  borderRadius: theme.radii.subCard,
                  padding: theme.spacing.sm,
                },
              ]}
            >
              <Ionicons name="chatbubble-ellipses" size={16} color={theme.colors.primary} />
              <AppText
                testID="camera-other-pinned"
                variant="label"
                bold
                color={theme.colors.primary}
                style={{ flex: 1 }}
              >
                {VI_STRINGS.camera.otherSaidPrefix} {latestOther.text}
              </AppText>
            </View>
          ) : null}

          {/* ─── Mục 1: Khung Camera nhận diện (chiếm không gian lớn cho ký hiệu) ─── */}
          <View style={styles.sectionBlock}>
            <AppText
              variant="caption"
              weight="600"
              color={theme.colors.textMuted}
              style={styles.sectionLabel}
            >
              1. KHUNG CAMERA NHẬN DIỆN
            </AppText>

            {!cameraPermGranted ? (
              <CameraPermissionCard
                permissionState={permissionState}
                requesting={requestingPerm}
                onRequestPermission={() => {
                  void handleRequestCamera();
                }}
                onOpenSettings={() => {
                  void openSystemAppSettings();
                }}
                onRecheck={() => {
                  void refreshPermission();
                }}
              />
            ) : (
              <View
                style={[
                  styles.cameraBox,
                  {
                    minHeight: stageHeight,
                    borderRadius: theme.radii.card,
                    borderColor: theme.colors.border,
                    ...(highContrast ? {} : theme.shadows.card),
                  },
                ]}
              >
                <SignCameraScreen
                  engine={engine}
                  active={visible && snapshot.phase === 'capturing'}
                  facing={facing}
                  stageMinHeight={stageHeight}
                  highContrast={highContrast}
                  facingLabel={
                    facing === 'front'
                      ? VI_STRINGS.camera.frontCameraLabel
                      : VI_STRINGS.camera.backCameraLabel
                  }
                  flipButtonLabel={VI_STRINGS.camera.flipCameraButton}
                  flipIcon={
                    <Ionicons
                      name="camera-reverse-outline"
                      size={22}
                      color={highContrast ? theme.colors.primary : '#FFFFFF'}
                    />
                  }
                  onToggleFacing={() => {
                    hapticLight();
                    setFacing((prev) => (prev === 'front' ? 'back' : 'front'));
                  }}
                  onPressMockBadge={() => {
                    hapticLight();
                    setDevPanelOpen((prev) => !prev);
                  }}
                  modelPendingLabel={VI_STRINGS.camera.modelPendingBanner}
                  renderCameraPreview={({ facing: previewFacing }) => (
                    <LiveCameraPreview facing={previewFacing} active={visible} />
                  )}
                  hideTranscript
                  renderDebugPanel={
                    typeof __DEV__ !== 'undefined' && __DEV__ === true && devPanelOpen
                      ? renderDevPanel
                      : undefined
                  }
                />
              </View>
            )}
          </View>

          {/* ─── Mục 2: Câu đang ghép & Ngữ điệu ─── */}
          <View style={styles.sectionBlock}>
            <AppText
              variant="caption"
              weight="600"
              color={theme.colors.textMuted}
              style={styles.sectionLabel}
            >
              2. CÂU ĐANG GHÉP & NGỮ ĐIỆU
            </AppText>
            <View
              style={[
                styles.composingPanel,
                {
                  backgroundColor: theme.colors.surface,
                  borderColor: theme.colors.border,
                  borderRadius: theme.radii.card,
                  padding: theme.spacing.md,
                  ...(highContrast ? {} : theme.shadows.soft),
                },
              ]}
            >
              {/* Sau khi câu đã nhận diện xong (VD: "Cảm ơn.") -> Luồng hành động kế tiếp rõ ràng */}
              {snapshot.phase === 'committed' && snapshot.committedSentence ? (
                <View
                  testID="camera-committed-box"
                  style={[
                    styles.committedCard,
                    {
                      backgroundColor: theme.colors.bg,
                      borderColor: theme.colors.success,
                      borderRadius: theme.radii.subCard,
                      padding: theme.spacing.md,
                    },
                  ]}
                >
                  <View style={styles.reviewingRow}>
                    <Ionicons name="checkmark-circle" size={20} color={theme.colors.success} />
                    <AppText variant="subhead" bold color={theme.colors.text} style={{ flex: 1 }}>
                      {VI_STRINGS.camera.committedLabel} {snapshot.committedSentence}
                    </AppText>
                  </View>

                  <View style={styles.reviewActionsRow}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={VI_STRINGS.camera.showLargeButton}
                      testID="camera-show-large-btn"
                      onPress={() => {
                        hapticLight();
                        setLargeTextSentence(snapshot.committedSentence);
                      }}
                      style={[
                        styles.reviewActionBtn,
                        {
                          minHeight: theme.dimensions.minTouchTarget,
                          borderRadius: theme.radii.button,
                          backgroundColor: theme.colors.primary,
                        },
                      ]}
                    >
                      <Ionicons name="expand-outline" size={16} color={theme.colors.onPrimary} />
                      <AppText variant="label" bold color={theme.colors.onPrimary}>
                        {VI_STRINGS.camera.showLargeButton}
                      </AppText>
                    </Pressable>

                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={VI_STRINGS.camera.replayCommittedButton}
                      testID="camera-replay-committed-btn"
                      onPress={() => {
                        if (!snapshot.committedSentence) return;
                        hapticLight();
                        speakVietnamese(snapshot.committedSentence, {
                          rate: useSystemStore.getState().speechRate,
                        });
                      }}
                      style={[
                        styles.reviewActionBtn,
                        {
                          minHeight: theme.dimensions.minTouchTarget,
                          borderRadius: theme.radii.button,
                          backgroundColor: theme.colors.surface,
                          borderWidth: 1,
                          borderColor: theme.colors.border,
                        },
                      ]}
                    >
                      <Ionicons name="volume-medium-outline" size={16} color={theme.colors.text} />
                      <AppText variant="label" bold color={theme.colors.text}>
                        {VI_STRINGS.camera.replayCommittedButton}
                      </AppText>
                    </Pressable>
                  </View>

                  <View style={styles.reviewActionsRow}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={VI_STRINGS.camera.signNextButton}
                      testID="camera-sign-next-btn"
                      onPress={() => {
                        hapticLight();
                        const t = Date.now();
                        setNowMs(t);
                        setSnapshot(flow.startCapture(t));
                      }}
                      style={[
                        styles.reviewActionBtn,
                        {
                          minHeight: theme.dimensions.minTouchTarget,
                          borderRadius: theme.radii.button,
                          backgroundColor: theme.colors.surface,
                          borderWidth: 1,
                          borderColor: theme.colors.primary,
                        },
                      ]}
                    >
                      <Ionicons name="hand-left-outline" size={16} color={theme.colors.primary} />
                      <AppText variant="label" bold color={theme.colors.primary}>
                        {VI_STRINGS.camera.signNextButton}
                      </AppText>
                    </Pressable>

                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={VI_STRINGS.camera.backToChatButton}
                      testID="camera-back-to-chat-btn"
                      onPress={() => {
                        hapticLight();
                        onClose();
                      }}
                      style={[
                        styles.reviewActionBtn,
                        {
                          minHeight: theme.dimensions.minTouchTarget,
                          borderRadius: theme.radii.button,
                          backgroundColor: theme.colors.surface,
                          borderWidth: 1,
                          borderColor: theme.colors.border,
                        },
                      ]}
                    >
                      <Ionicons name="chatbubbles-outline" size={16} color={theme.colors.text} />
                      <AppText variant="label" bold color={theme.colors.text}>
                        {VI_STRINGS.camera.backToChatButton}
                      </AppText>
                    </Pressable>
                  </View>
                </View>
              ) : (
                <>
                  <View style={styles.composingTopRow}>
                    <View style={styles.composingHeader}>
                      <Ionicons name="text-outline" size={16} color={theme.colors.textMuted} />
                      <AppText variant="label" bold color={theme.colors.textMuted}>
                        {VI_STRINGS.camera.composingLabel}
                      </AppText>
                    </View>

                    <Pressable
                      accessibilityRole="switch"
                      accessibilityState={{ checked: autoPauseSpeak }}
                      accessibilityLabel={VI_STRINGS.camera.autoPauseLabel}
                      testID="auto-pause-toggle"
                      onPress={() => {
                        hapticLight();
                        setAutoPauseSpeak((v) => !v);
                      }}
                      style={[
                        styles.autoPausePill,
                        {
                          borderColor: autoPauseSpeak ? theme.colors.primary : theme.colors.border,
                          backgroundColor: autoPauseSpeak ? theme.colors.bg : theme.colors.surface,
                        },
                      ]}
                    >
                      <Ionicons
                        name={autoPauseSpeak ? 'checkmark-circle' : 'ellipse-outline'}
                        size={15}
                        color={autoPauseSpeak ? theme.colors.primary : theme.colors.textMuted}
                      />
                      <AppText
                        variant="caption"
                        bold
                        color={autoPauseSpeak ? theme.colors.primary : theme.colors.textMuted}
                      >
                        {VI_STRINGS.camera.autoPauseLabel}
                      </AppText>
                    </Pressable>
                  </View>

                  <View style={styles.chipsRow}>
                    {snapshot.composingWords.length === 0 ? (
                      <AppText variant="body" color={theme.colors.textMuted}>
                        {VI_STRINGS.camera.composingEmpty}
                      </AppText>
                    ) : (
                      snapshot.composingWords.map((item, idx) => (
                        <Pressable
                          key={`${item.word}-${item.tMs}-${idx}`}
                          accessibilityRole="button"
                          accessibilityLabel={`${VI_STRINGS.cards.deleteButton} ${getWordDisplayText(item.word)}`}
                          onPress={() => {
                            hapticLight();
                            setSnapshot(flow.removeWordAt(idx));
                          }}
                          style={[
                            styles.wordChip,
                            {
                              minHeight: theme.dimensions.minTouchTarget,
                              borderRadius: theme.radii.chip,
                              backgroundColor: theme.colors.primary,
                            },
                          ]}
                        >
                          <AppText variant="label" bold color={theme.colors.onPrimary}>
                            {getWordDisplayText(item.word)} ×
                          </AppText>
                        </Pressable>
                      ))
                    )}
                  </View>

                  {/* Live sentence preview while composing */}
                  {snapshot.composingWords.length > 0 && snapshot.phase !== 'reviewing' ? (
                    <View
                      testID="camera-sentence-preview"
                      style={[
                        styles.previewSentenceBox,
                        {
                          backgroundColor: theme.colors.bg,
                          borderColor: previewSentence
                            ? theme.colors.primary
                            : theme.colors.border,
                          borderRadius: theme.radii.subCard,
                          padding: theme.spacing.sm,
                        },
                      ]}
                    >
                      <Ionicons
                        name={previewSentence ? 'checkmark-circle-outline' : 'bulb-outline'}
                        size={16}
                        color={previewSentence ? theme.colors.primary : theme.colors.textMuted}
                      />
                      <AppText
                        variant="label"
                        bold={!!previewSentence}
                        color={previewSentence ? theme.colors.text : theme.colors.textMuted}
                        style={{ flex: 1 }}
                      >
                        {previewSentence
                          ? `${VI_STRINGS.camera.previewSentenceLabel} ${previewSentence.text}`
                          : VI_STRINGS.camera.previewSentenceUnmatched}
                      </AppText>
                    </View>
                  ) : null}

                  {snapshot.notice ? (
                    <View style={styles.noticeRow}>
                      <Ionicons name="information-circle" size={18} color={theme.colors.warning} />
                      <AppText variant="body" bold color={theme.colors.warning} style={{ flex: 1 }}>
                        {snapshot.notice}
                      </AppText>
                    </View>
                  ) : null}

                  {/* Ngữ điệu câu: 3 nút nằm đều trên 1 hàng ngang */}
                  <View style={styles.modifierRow}>
                    {(['none', 'question', 'urgent'] as const).map((mod) => {
                      const active = modifier === mod;
                      const label = VI_STRINGS.camera.modifiers[mod];
                      return (
                        <Pressable
                          key={mod}
                          accessibilityRole="button"
                          accessibilityLabel={label}
                          testID={`modifier-${mod}`}
                          onPress={() => {
                            hapticLight();
                            setModifier(mod);
                          }}
                          style={[
                            styles.modifierPill,
                            {
                              minHeight: theme.dimensions.minTouchTarget,
                              borderRadius: theme.radii.chip,
                              backgroundColor: active ? theme.colors.primary : theme.colors.bg,
                              borderWidth: 1,
                              borderColor: active ? theme.colors.primary : theme.colors.border,
                            },
                          ]}
                        >
                          <Ionicons
                            name={MODIFIER_ICONS[mod]}
                            size={15}
                            color={active ? theme.colors.onPrimary : theme.colors.textMuted}
                          />
                          <AppText
                            variant="caption"
                            bold
                            numberOfLines={1}
                            color={active ? theme.colors.onPrimary : theme.colors.text}
                          >
                            {label}
                          </AppText>
                        </Pressable>
                      );
                    })}
                  </View>

                  {/* Reviewing state (2s safety countdown + Speak Now + Cancel) */}
                  {snapshot.phase === 'reviewing' && snapshot.pendingSentence ? (
                    <View
                      style={[
                        styles.committedCard,
                        {
                          backgroundColor: theme.colors.bg,
                          borderColor: theme.colors.primary,
                          borderRadius: theme.radii.subCard,
                          padding: theme.spacing.md,
                        },
                      ]}
                    >
                      <View style={styles.reviewingRow}>
                        <Ionicons name="time-outline" size={18} color={theme.colors.primary} />
                        <AppText
                          variant="body"
                          bold
                          color={theme.colors.primary}
                          style={{ flex: 1 }}
                        >
                          {VI_STRINGS.camera.reviewingPrefix} {reviewRemainingSeconds} giây:{' '}
                          {snapshot.pendingSentence}
                        </AppText>
                      </View>
                      <View style={styles.reviewActionsRow}>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={VI_STRINGS.camera.speakNowButton}
                          testID="camera-speak-now-btn"
                          onPress={() => {
                            hapticLight();
                            const t = Date.now();
                            setNowMs(t);
                            setSnapshot(flow.commitReviewNow(t));
                          }}
                          style={[
                            styles.reviewActionBtn,
                            {
                              minHeight: theme.dimensions.minTouchTarget,
                              borderRadius: theme.radii.button,
                              backgroundColor: theme.colors.primary,
                            },
                          ]}
                        >
                          <Ionicons name="volume-high" size={16} color={theme.colors.onPrimary} />
                          <AppText variant="label" bold color={theme.colors.onPrimary}>
                            {VI_STRINGS.camera.speakNowButton}
                          </AppText>
                        </Pressable>

                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={VI_STRINGS.camera.cancelReviewButton}
                          testID="camera-cancel-review-btn"
                          onPress={() => {
                            hapticWarning();
                            setSnapshot(flow.cancelReview());
                          }}
                          style={[
                            styles.reviewActionBtn,
                            {
                              minHeight: theme.dimensions.minTouchTarget,
                              borderRadius: theme.radii.button,
                              backgroundColor: theme.colors.danger,
                            },
                          ]}
                        >
                          <Ionicons name="close-circle" size={16} color={theme.colors.onDanger} />
                          <AppText variant="label" bold color={theme.colors.onDanger}>
                            {VI_STRINGS.camera.cancelReviewButton}
                          </AppText>
                        </Pressable>
                      </View>
                    </View>
                  ) : null}
                </>
              )}
            </View>
          </View>

          {/* ─── Mục 3: Điều khiển ─── */}
          <View style={styles.sectionBlock}>
            <AppText
              variant="caption"
              weight="600"
              color={theme.colors.textMuted}
              style={styles.sectionLabel}
            >
              3. ĐIỀU KHIỂN
            </AppText>
            <View style={styles.controlsStack}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={
                  isCapturing ? VI_STRINGS.camera.stopButton : VI_STRINGS.camera.startButton
                }
                testID="camera-toggle-capture-btn"
                onPress={handleToggleCapture}
                style={({ pressed }) => [
                  styles.primaryActionFull,
                  {
                    minHeight: theme.dimensions.primaryActionMinHeight,
                    borderRadius: theme.radii.button,
                    backgroundColor: isCapturing ? theme.colors.danger : theme.colors.primary,
                    opacity: pressed ? 0.9 : 1,
                    ...(highContrast ? {} : theme.shadows.card),
                  },
                ]}
              >
                <Ionicons
                  name={isCapturing ? 'stop-circle' : 'play'}
                  size={20}
                  color={isCapturing ? theme.colors.onDanger : theme.colors.onPrimary}
                />
                <AppText
                  variant="body"
                  bold
                  color={isCapturing ? theme.colors.onDanger : theme.colors.onPrimary}
                >
                  {isCapturing ? VI_STRINGS.camera.stopButton : VI_STRINGS.camera.startButton}
                </AppText>
              </Pressable>

              <View style={styles.secondaryControlsRow}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={VI_STRINGS.camera.dropWordButton}
                  onPress={() => {
                    hapticLight();
                    setSnapshot(flow.dropLastWord());
                  }}
                  style={({ pressed }) => [
                    styles.secondaryActionBtn,
                    {
                      minHeight: theme.dimensions.minTouchTarget,
                      borderRadius: theme.radii.button,
                      backgroundColor: theme.colors.surface,
                      borderWidth: 1,
                      borderColor: theme.colors.border,
                      opacity: pressed ? 0.88 : 1,
                    },
                  ]}
                >
                  <Ionicons name="backspace-outline" size={18} color={theme.colors.text} />
                  <AppText variant="label" bold color={theme.colors.text}>
                    {VI_STRINGS.camera.dropWordButton}
                  </AppText>
                </Pressable>

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={VI_STRINGS.camera.correctButton}
                  disabled={!canCorrect}
                  onPress={() => {
                    hapticWarning();
                    flow.correctLastSentence(Date.now());
                    setSnapshot(flow.getSnapshot());
                  }}
                  style={({ pressed }) => [
                    styles.secondaryActionBtn,
                    {
                      minHeight: theme.dimensions.minTouchTarget,
                      borderRadius: theme.radii.button,
                      backgroundColor: canCorrect ? theme.colors.warning : theme.colors.surface,
                      borderWidth: 1,
                      borderColor: canCorrect ? theme.colors.warning : theme.colors.border,
                      opacity: !canCorrect ? 0.55 : pressed ? 0.88 : 1,
                    },
                  ]}
                >
                  <Ionicons
                    name="arrow-undo"
                    size={18}
                    color={canCorrect ? theme.colors.onPrimary : theme.colors.textMuted}
                  />
                  <AppText
                    variant="label"
                    bold
                    color={canCorrect ? theme.colors.onPrimary : theme.colors.textMuted}
                  >
                    {VI_STRINGS.camera.correctButton}
                  </AppText>
                </Pressable>
              </View>
            </View>
          </View>
        </ScrollView>

        <LargeTextModal
          visible={!!largeTextSentence}
          text={largeTextSentence ?? ''}
          badgeLabel="Tôi"
          onClose={() => setLargeTextSentence(null)}
        />
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: 1,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
  },
  headerIconCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeCircle: {
    borderRadius: 24,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  otherSaidCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
  },
  sectionBlock: {
    gap: 6,
  },
  sectionLabel: {
    paddingHorizontal: 4,
    letterSpacing: 0.4,
  },
  cameraBox: {
    borderWidth: 1,
    overflow: 'hidden',
  },
  composingPanel: {
    borderWidth: 1,
    gap: 10,
  },
  composingTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    flexWrap: 'wrap',
  },
  composingHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  autoPausePill: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 40,
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  chipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  wordChip: {
    paddingHorizontal: 14,
    justifyContent: 'center',
    alignItems: 'center',
  },
  previewSentenceBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
  },
  modifierRow: {
    flexDirection: 'row',
    gap: 8,
  },
  modifierPill: {
    flex: 1,
    flexDirection: 'row',
    paddingHorizontal: 8,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 4,
  },
  noticeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  committedCard: {
    borderWidth: 1,
    gap: 10,
  },
  reviewingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  reviewActionsRow: {
    flexDirection: 'row',
    gap: 10,
  },
  reviewActionBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 12,
  },
  controlsStack: {
    gap: 10,
  },
  primaryActionFull: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 16,
  },
  secondaryControlsRow: {
    flexDirection: 'row',
    gap: 10,
  },
  secondaryActionBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 12,
  },
});
