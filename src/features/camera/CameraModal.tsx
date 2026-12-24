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
import type { RecognizerEngine, RecognizerEvent, WordId } from '@sign/recognizer-contract';
import { buildSentence } from '@sign/sentence-builder';
import { getWordDisplayText } from '@sign/sign-ui';
import { SignCameraScreen } from '@sign/sign-ui/camera-screen';
import {
  composeVietnameseSentence,
  type NonManualMarkerInput,
} from './vslSentenceComposer.ts';
import { useCardsStore } from '../../core/db/cardsStorage.ts';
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
import {
  createNativeRecognizerEngine,
  isNativeRecognizerAvailable,
  setCameraOrientationUnlocked,
  warmUpRecognizerModels,
  type FaceExpressionData,
} from './nativeSignRecognizer.ts';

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

function composeNaturalText(
  words: readonly WordId[],
  nmm?: NonManualMarkerInput | null
): string | null {
  return composeVietnameseSentence(words, undefined, nmm);
}

interface ExpressionBadgeMeta {
  label: string;
  icon: 'happy-outline' | 'help-circle-outline' | 'alert-circle-outline' | 'swap-horizontal-outline' | 'sparkles-outline';
  accent: string;
}

function getExpressionBadgeMeta(
  face: FaceExpressionData | null
): ExpressionBadgeMeta | null {
  if (!face) return null;
  if (face.isNegation) {
    return { label: 'Lắc đầu · Phủ định', icon: 'swap-horizontal-outline', accent: '#F87171' };
  }
  if (face.isQuestion || face.expression === 'question') {
    return { label: 'Nhướng mày · Câu hỏi', icon: 'help-circle-outline', accent: '#FBBF24' };
  }
  if (face.expression === 'tense') {
    return { label: 'Nhăn mặt · Nhấn mạnh', icon: 'alert-circle-outline', accent: '#FB7185' };
  }
  if (face.expression === 'happy') {
    return { label: 'Cười · Thân thiện', icon: 'happy-outline', accent: '#4ADE80' };
  }
  if (face.expression === 'surprised') {
    return { label: 'Ngạc nhiên', icon: 'sparkles-outline', accent: '#38BDF8' };
  }
  return null;
}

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
  const { width: winWidth, height: winHeight } = useWindowDimensions();
  const isLandscape = winWidth > winHeight;

  const history = useSystemStore((s) => s.history);
  const addHistoryEntry = useSystemStore((s) => s.addHistoryEntry);
  const permissionState = useSystemStore((s) => s.permissionState);
  const latestOther = useMemo(() => findLatestBySpeaker(history, 'other'), [history]);

  const nativeRecognizerReady = useMemo(() => isNativeRecognizerAvailable(), []);
  const engine = useMemo(
    () =>
      createAppEngine({
        useDevEngine: !nativeRecognizerReady,
        createProductionEngine: nativeRecognizerReady
          ? () => createNativeRecognizerEngine()
          : createFallbackProductionEngine,
      }),
    [nativeRecognizerReady]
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
  const [facing, setFacing] = useState<'front' | 'back'>('front');
  const [devPanelOpen, setDevPanelOpen] = useState(false);
  const [requestingPerm, setRequestingPerm] = useState(false);
  const [largeTextSentence, setLargeTextSentence] = useState<string | null>(null);
  const [savedCardSentence, setSavedCardSentence] = useState<string | null>(null);
  const [liveFace, setLiveFace] = useState<FaceExpressionData | null>(null);
  const [capturedNmm, setCapturedNmm] = useState<NonManualMarkerInput | null>(null);
  const [isAppActive, setIsAppActive] = useState(
    () => AppState.currentState !== 'background' && AppState.currentState !== 'inactive'
  );
  const [nowMs, setNowMs] = useState(() => Date.now());
  const hudScrollRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);

  const enabledWordsLabel = useMemo(() => {
    const words = engine.info().enabledWords;
    if (words.length === 0) return '';
    if (words.length <= 8) {
      return words.map((w) => getWordDisplayText(w)).join(', ');
    }
    const preview = words
      .slice(0, 4)
      .map((w) => getWordDisplayText(w))
      .join(', ');
    return `${words.length} ký hiệu quen thuộc (${preview} và ${words.length - 4} từ khác)`;
  }, [engine]);

  const refreshPermission = useCallback(async () => {
    await checkCameraPermission();
  }, []);

  useEffect(() => {
    setCameraOrientationUnlocked(visible);
    if (visible) {
      warmUpRecognizerModels();
    } else {
      setLiveFace(null);
      setCapturedNmm(null);
      setLargeTextSentence(null);
      setSavedCardSentence(null);
      setSnapshot((prev) => (prev.phase === 'capturing' ? flow.stopCapture() : prev));
    }
    return () => {
      setCameraOrientationUnlocked(false);
    };
  }, [flow, visible]);

  useEffect(() => {
    if (!visible) return;
    setIsAppActive(
      AppState.currentState !== 'background' && AppState.currentState !== 'inactive'
    );
    void refreshPermission();
    const appSub = AppState.addEventListener('change', (state) => {
      const activeNow = state !== 'background' && state !== 'inactive';
      setIsAppActive(activeNow);
      if (state === 'active') {
        void refreshPermission();
      }
    });
    return () => {
      appSub?.remove();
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
      const next = flow.tick(t, {
        pauseOnHandDown: true,
        handDownFinishMs: 2800,
        autoFinishModifier: 'none',
      });
      setSnapshot((prev) => (next !== prev ? next : prev));
      if (next.phase === 'reviewing' || !flow.canCorrectAt(t)) {
        setNowMs(t);
      }
    }, 250);
    return () => {
      clearInterval(timer);
    };
  }, [flow, shouldTick]);

  useEffect(() => {
    if (snapshot.composingWords.length === 0) {
      setCapturedNmm(null);
      return;
    }
    hudScrollRef.current?.scrollToEnd({ animated: true });
  }, [snapshot.composingWords.length]);

  const handleFaceExpressionChange = useCallback((face: FaceExpressionData | null) => {
    setLiveFace(face);
    if (!face) return;
    if (face.isQuestion || face.isNegation || face.expression === 'tense') {
      setCapturedNmm((prev) => ({
        expression:
          face.expression === 'tense'
            ? 'tense'
            : prev?.expression === 'tense'
              ? 'tense'
              : face.expression,
        isQuestion: Boolean(prev?.isQuestion || face.isQuestion || face.expression === 'question'),
        isNegation: Boolean(prev?.isNegation || face.isNegation),
      }));
    }
  }, []);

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

  const isCapturing = snapshot.phase === 'capturing';
  const cameraPermGranted = permissionState === 'granted';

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
    if (isCapturing) {
      if (snapshot.composingWords.length === 0) {
        setSnapshot(flow.stopCapture());
      } else {
        setSnapshot(flow.finishCapture('none', t, true));
      }
    } else {
      setSnapshot(flow.startCapture(t));
    }
  };

  const composedText = useMemo(
    () =>
      composeNaturalText(
        snapshot.composingWords.map((item) => item.word),
        capturedNmm
      ),
    [snapshot.composingWords, capturedNmm]
  );

  const templateMatch = useMemo(() => {
    if (snapshot.composingWords.length === 0) return null;
    return buildSentence(
      snapshot.composingWords.map((item) => item.word),
      'none'
    );
  }, [snapshot.composingWords]);

  const hasActiveNmm = Boolean(
    capturedNmm &&
      (capturedNmm.isQuestion || capturedNmm.isNegation || capturedNmm.expression === 'tense')
  );

  const expressionBadge = useMemo(() => getExpressionBadgeMeta(liveFace), [liveFace]);

  const handleSpeakNow = () => {
    const t = Date.now();
    setNowMs(t);
    if (composedText && hasActiveNmm) {
      setSnapshot(flow.commitFreeText(composedText, t));
      return;
    }
    if (snapshot.phase === 'reviewing' && snapshot.pendingSentence) {
      setSnapshot(flow.commitReviewNow(t));
      return;
    }
    if (composedText) {
      setSnapshot(flow.commitFreeText(composedText, t));
    }
  };

  const showCompletedSheet =
    (snapshot.phase === 'reviewing' || snapshot.phase === 'unmatched_review') &&
    snapshot.composingWords.length > 0;
  const showLandscapeSheet =
    isLandscape &&
    (isCapturing ||
      (snapshot.phase === 'committed' && Boolean(snapshot.committedSentence)) ||
      showCompletedSheet);

  return (
    <>
    <Modal visible={visible && !largeTextSentence} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView edges={['top', 'bottom']} style={[styles.root, { backgroundColor: theme.colors.bg }]}>
        {/* ─── Compact Header ─── */}
        <View
          style={[
            styles.header,
            {
              paddingHorizontal: theme.spacing.md,
              paddingVertical: isLandscape ? 4 : theme.spacing.xs,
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

        {latestOther ? (
          <View
            style={[
              styles.otherPinnedStrip,
              {
                backgroundColor: highContrast ? theme.colors.bg : '#EDF6FB',
                borderBottomColor: highContrast ? theme.colors.primary : '#B8D9EC',
              },
            ]}
          >
            <Ionicons name="chatbubble-ellipses-outline" size={15} color={theme.colors.primary} />
            <AppText
              testID="camera-other-pinned"
              variant="caption"
              bold
              color={theme.colors.primary}
              numberOfLines={1}
              style={{ flex: 1 }}
            >
              {VI_STRINGS.camera.otherSaidPrefix} {latestOther.text}
            </AppText>
          </View>
        ) : null}

        {/* ─── Workspace (Portrait stacked / Landscape side-by-side) ─── */}
        <View
          style={[
            styles.workspace,
            isLandscape && styles.workspaceLandscape,
            {
              paddingHorizontal: theme.spacing.sm,
              paddingTop: theme.spacing.xs,
              paddingBottom: theme.spacing.xs,
              gap: theme.spacing.xs,
            },
          ]}
        >
          {/* ─── Khung Camera ─── */}
          <View style={styles.stageSection}>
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
                    borderRadius: theme.radii.card,
                    borderColor: isCapturing ? theme.colors.primary : theme.colors.border,
                    ...(highContrast ? {} : theme.shadows.card),
                  },
                ]}
              >
                <SignCameraScreen
                  engine={engine}
                  active={visible && isCapturing && isAppActive}
                  facing={facing}
                  stageMinHeight={isLandscape ? 200 : 260}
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
                  renderCameraPreview={({ active: capActive, facing: previewFacing }) => (
                    <LiveCameraPreview
                      facing={previewFacing}
                      active={capActive}
                      onFaceExpressionChange={handleFaceExpressionChange}
                    />
                  )}
                  hideTranscript
                  renderDebugPanel={
                    typeof __DEV__ !== 'undefined' && __DEV__ === true && devPanelOpen
                      ? renderDevPanel
                      : undefined
                  }
                />

                {/* ─── Nút Bắt đầu ở giữa trước khi quay ─── */}
                {snapshot.phase === 'idle' ? (
                  <View
                    style={[styles.heroOverlayWrap, isLandscape && styles.heroOverlayWrapLandscape]}
                    pointerEvents="box-none"
                  >
                    <View
                      testID="camera-hero-start-overlay"
                      style={[
                        styles.heroCard,
                        isLandscape && styles.heroCardLandscape,
                        {
                          backgroundColor: highContrast
                            ? '#000000'
                            : 'rgba(15, 23, 42, 0.90)',
                          borderColor: highContrast ? '#FFD600' : 'rgba(148, 163, 184, 0.35)',
                          borderRadius: theme.radii.card,
                        },
                      ]}
                    >
                      <ScrollView
                        showsVerticalScrollIndicator={false}
                        bounces={false}
                        style={styles.heroCardScroll}
                        contentContainerStyle={styles.heroCardScrollContent}
                      >
                      {!isLandscape ? (
                        <View
                          style={[
                            styles.heroIconBadge,
                            {
                              backgroundColor: highContrast ? '#000000' : theme.colors.primary,
                              borderColor: highContrast ? '#FFD600' : 'transparent',
                              borderWidth: highContrast ? 1 : 0,
                            },
                          ]}
                        >
                          <Ionicons
                            name="videocam"
                            size={28}
                            color={highContrast ? '#FFD600' : theme.colors.onPrimary}
                          />
                        </View>
                      ) : null}
                      <AppText
                        variant="subhead"
                        bold
                        color={highContrast ? '#FFD600' : '#FFFFFF'}
                        style={styles.centerText}
                      >
                        Bấm Bắt đầu để mở camera
                      </AppText>
                      <AppText
                        variant="caption"
                        color={highContrast ? '#FFFFFF' : '#CBD5E1'}
                        style={styles.centerText}
                        numberOfLines={isLandscape ? 1 : 2}
                      >
                        Hỗ trợ cả màn hình dọc và ngang · Hạ tay xuống để xem lại câu
                      </AppText>

                      {enabledWordsLabel ? (
                        <View
                          style={[
                            styles.wordGuideBox,
                            isLandscape && styles.wordGuideBoxLandscape,
                            {
                              backgroundColor: highContrast
                                ? '#111111'
                                : 'rgba(30, 41, 59, 0.9)',
                              borderColor: highContrast ? '#FFD600' : 'rgba(96, 165, 250, 0.35)',
                            },
                          ]}
                        >
                          <AppText variant="caption" bold color={highContrast ? '#FFD600' : '#7DD3FC'}>
                            Hỗ trợ nhận diện ngoại tuyến
                          </AppText>
                          <AppText
                            variant="caption"
                            color="#E2E8F0"
                            numberOfLines={2}
                          >
                            {enabledWordsLabel}
                          </AppText>
                        </View>
                      ) : null}

                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Bắt đầu mở camera nhận diện"
                        testID="camera-hero-start-btn"
                        onPress={handleToggleCapture}
                        style={({ pressed }) => [
                          styles.heroStartBtn,
                          {
                            minHeight: theme.dimensions.primaryActionMinHeight,
                            borderRadius: theme.radii.button,
                            backgroundColor: highContrast ? '#FFD600' : theme.colors.primary,
                            opacity: pressed ? 0.88 : 1,
                          },
                        ]}
                      >
                        <Ionicons
                          name="play"
                          size={22}
                          color={highContrast ? '#000000' : theme.colors.onPrimary}
                        />
                        <AppText
                          variant="body"
                          bold
                          color={highContrast ? '#000000' : theme.colors.onPrimary}
                        >
                          {VI_STRINGS.camera.startButton}
                        </AppText>
                      </Pressable>
                      </ScrollView>
                    </View>
                  </View>
                ) : null}

                {/* ─── Nhãn biểu cảm khuôn mặt (Kênh 2 phi thủ công) gọn trên góc phải ─── */}
                {isCapturing && expressionBadge ? (
                  <View style={styles.expressionBadgeWrap} pointerEvents="none">
                    <View
                      testID="camera-face-expression-badge"
                      style={[
                        styles.expressionBadgePill,
                        {
                          backgroundColor: highContrast ? '#000000' : 'rgba(15, 23, 42, 0.84)',
                          borderColor: highContrast ? '#FFD600' : expressionBadge.accent,
                        },
                      ]}
                    >
                      <Ionicons
                        name={expressionBadge.icon}
                        size={14}
                        color={highContrast ? '#FFD600' : expressionBadge.accent}
                      />
                      <AppText
                        variant="caption"
                        bold
                        color={highContrast ? '#FFD600' : '#FFFFFF'}
                      >
                        {expressionBadge.label}
                      </AppText>
                    </View>
                  </View>
                ) : null}
              </View>
            )}
          </View>

          {/* ─── Bảng phụ đề chữ chạy & điều khiển (không che mặt/tay trong khung camera) ─── */}
          <View
            testID="camera-bottom-column"
            style={[
              styles.bottomColumn,
              isLandscape &&
                (showLandscapeSheet
                  ? styles.bottomColumnLandscapeExpanded
                  : styles.bottomColumnLandscapeRail),
            ]}
          >
            {isCapturing ? (
              <View
                testID="in-camera-word-hud"
                style={[
                  styles.liveCaptionPanel,
                  {
                    backgroundColor: highContrast ? '#000000' : theme.colors.surface,
                    borderColor: highContrast
                      ? '#FFD600'
                      : composedText
                        ? theme.colors.primary
                        : theme.colors.border,
                    borderRadius: theme.radii.subCard,
                  },
                ]}
              >
                {snapshot.composingWords.length === 0 ? (
                  <View style={styles.hudEmptyRow}>
                    <Ionicons
                      name="hand-left-outline"
                      size={18}
                      color={highContrast ? '#FFD600' : theme.colors.primary}
                    />
                    <AppText
                      variant="label"
                      bold
                      color={highContrast ? '#FFD600' : theme.colors.textMuted}
                      style={{ flex: 1 }}
                    >
                      Làm từng ký hiệu rồi hạ tay để hoàn tất câu
                    </AppText>
                  </View>
                ) : (
                  <>
                    {composedText ? (
                      <View testID="camera-sentence-preview" style={styles.hudSentenceRow}>
                        <Ionicons
                          name={templateMatch ? 'checkmark-circle' : 'chatbubble-ellipses-outline'}
                          size={20}
                          color={
                            highContrast
                              ? '#FFD600'
                              : templateMatch
                                ? theme.colors.success
                                : theme.colors.primary
                          }
                        />
                        <AppText
                          variant="subhead"
                          bold
                          numberOfLines={2}
                          color={highContrast ? '#FFD600' : theme.colors.text}
                          style={{ flex: 1 }}
                        >
                          {templateMatch && !hasActiveNmm
                            ? `${VI_STRINGS.camera.previewSentenceLabel} ${templateMatch.text}`
                            : composedText}
                        </AppText>
                      </View>
                    ) : null}

                    <ScrollView
                      ref={hudScrollRef}
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      contentContainerStyle={styles.horizontalWordRibbon}
                      testID="horizontal-word-ribbon"
                    >
                      {snapshot.composingWords.map((item, idx) => (
                        <Pressable
                          key={`${item.word}-${item.tMs}-${idx}`}
                          accessibilityRole="button"
                          accessibilityLabel={`${VI_STRINGS.cards.deleteButton} ${getWordDisplayText(item.word)}`}
                          hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                          onPress={() => {
                            hapticLight();
                            setSnapshot(flow.removeWordAt(idx));
                          }}
                          style={[
                            styles.hudWordChip,
                            {
                              backgroundColor: highContrast ? '#FFD600' : theme.colors.primary,
                              borderRadius: theme.radii.chip,
                            },
                          ]}
                        >
                          <AppText
                            variant="label"
                            bold
                            color={highContrast ? '#000000' : theme.colors.onPrimary}
                          >
                            {getWordDisplayText(item.word)} ×
                          </AppText>
                        </Pressable>
                      ))}
                    </ScrollView>
                  </>
                )}

                {snapshot.notice ? (
                  <View style={styles.hudNoticeRow}>
                    <Ionicons
                      name="information-circle"
                      size={15}
                      color={highContrast ? '#FFD600' : theme.colors.warning}
                    />
                    <AppText
                      variant="caption"
                      bold
                      color={highContrast ? '#FFD600' : theme.colors.textMuted}
                      style={{ flex: 1 }}
                    >
                      {snapshot.notice}
                    </AppText>
                  </View>
                ) : null}
              </View>
            ) : null}
            {snapshot.phase === 'committed' && snapshot.committedSentence ? (
              <View
                testID="camera-committed-box"
                style={[
                  styles.bottomSheetCard,
                  {
                    backgroundColor: theme.colors.surface,
                    borderColor: theme.colors.success,
                    borderRadius: theme.radii.card,
                    padding: theme.spacing.sm,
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
                        backgroundColor: theme.colors.bg,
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
                        backgroundColor: theme.colors.bg,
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
                        backgroundColor: theme.colors.bg,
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

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    savedCardSentence === snapshot.committedSentence
                      ? VI_STRINGS.camera.savedAsCardButton
                      : VI_STRINGS.camera.saveAsCardButton
                  }
                  testID="camera-save-card-btn"
                  disabled={savedCardSentence === snapshot.committedSentence}
                  onPress={() => {
                    const text = snapshot.committedSentence?.trim();
                    if (!text || savedCardSentence === text) return;
                    useCardsStore.getState().createCard({
                      content: text.slice(0, 140),
                      topic: 'Khác',
                    });
                    hapticSuccess();
                    setSavedCardSentence(text);
                  }}
                  style={[
                    styles.reviewActionBtn,
                    {
                      flex: 0,
                      width: '100%',
                      minHeight: theme.dimensions.minTouchTarget,
                      borderRadius: theme.radii.button,
                      backgroundColor:
                        savedCardSentence === snapshot.committedSentence
                          ? theme.colors.bg
                          : highContrast
                            ? theme.colors.bg
                            : '#EDF6FB',
                      borderWidth: 1,
                      borderColor:
                        savedCardSentence === snapshot.committedSentence
                          ? theme.colors.success
                          : theme.colors.primary,
                    },
                  ]}
                >
                  <Ionicons
                    name={
                      savedCardSentence === snapshot.committedSentence
                        ? 'checkmark-circle'
                        : 'bookmark-outline'
                    }
                    size={16}
                    color={
                      savedCardSentence === snapshot.committedSentence
                        ? theme.colors.success
                        : theme.colors.primary
                    }
                  />
                  <AppText
                    variant="label"
                    bold
                    color={
                      savedCardSentence === snapshot.committedSentence
                        ? theme.colors.success
                        : theme.colors.primary
                    }
                  >
                    {savedCardSentence === snapshot.committedSentence
                      ? VI_STRINGS.camera.savedAsCardButton
                      : VI_STRINGS.camera.saveAsCardButton}
                  </AppText>
                </Pressable>
              </View>
            ) : showCompletedSheet ? (
              <View
                testID="completed-words-panel"
                style={[
                  styles.bottomSheetCard,
                  {
                    backgroundColor: theme.colors.surface,
                    borderColor: theme.colors.primary,
                    borderRadius: theme.radii.card,
                    padding: theme.spacing.sm,
                  },
                ]}
              >
                <View style={styles.sheetHeaderRow}>
                  <AppText variant="label" bold color={theme.colors.textMuted}>
                    Các từ vừa nhận (chạm từ sai để bỏ)
                  </AppText>
                </View>

                <ScrollView
                  showsVerticalScrollIndicator={false}
                  style={{ maxHeight: 96 }}
                  contentContainerStyle={[
                    styles.horizontalWordRibbon,
                    { flexWrap: 'wrap' },
                  ]}
                  testID="completed-words-scroll"
                >
                  {snapshot.composingWords.map((item, idx) => (
                    <Pressable
                      key={`done-${item.word}-${item.tMs}-${idx}`}
                      accessibilityRole="button"
                      accessibilityLabel={`Xóa từ ${getWordDisplayText(item.word)}`}
                      testID={`completed-word-chip-${idx}`}
                      hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                      onPress={() => {
                        hapticLight();
                        setSnapshot(flow.removeWordAt(idx));
                      }}
                      style={[
                        styles.hudWordChip,
                        {
                          backgroundColor: theme.colors.primary,
                          borderRadius: theme.radii.chip,
                        },
                      ]}
                    >
                      <AppText variant="label" bold color={theme.colors.onPrimary}>
                        {getWordDisplayText(item.word)} ×
                      </AppText>
                    </Pressable>
                  ))}
                </ScrollView>

                {composedText ? (
                  <View
                    testID="camera-sentence-preview"
                    style={[
                      styles.sheetSentenceBox,
                      { backgroundColor: theme.colors.bg, borderColor: theme.colors.border },
                    ]}
                  >
                    <Ionicons name="chatbubble-outline" size={16} color={theme.colors.primary} />
                    <AppText variant="subhead" bold color={theme.colors.text} style={{ flex: 1 }}>
                      {composedText}
                    </AppText>
                  </View>
                ) : null}

                <View style={styles.reviewActionsRow}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={VI_STRINGS.camera.speakNowButton}
                    testID="camera-speak-now-btn"
                    onPress={handleSpeakNow}
                    style={[
                      styles.reviewActionBtn,
                      {
                        minHeight: theme.dimensions.primaryActionMinHeight,
                        borderRadius: theme.radii.button,
                        backgroundColor: theme.colors.primary,
                      },
                    ]}
                  >
                    <Ionicons name="volume-high" size={18} color={theme.colors.onPrimary} />
                    <AppText variant="label" bold color={theme.colors.onPrimary}>
                      Đọc câu
                    </AppText>
                  </Pressable>

                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Làm tiếp ký hiệu"
                    testID="camera-resume-capture-btn"
                    onPress={() => {
                      hapticLight();
                      const t = Date.now();
                      setNowMs(t);
                      setSnapshot(flow.resumeCapture(t));
                    }}
                    style={[
                      styles.reviewActionBtn,
                      {
                        minHeight: theme.dimensions.primaryActionMinHeight,
                        borderRadius: theme.radii.button,
                        backgroundColor: theme.colors.bg,
                        borderWidth: 1,
                        borderColor: theme.colors.primary,
                      },
                    ]}
                  >
                    <Ionicons name="videocam-outline" size={18} color={theme.colors.primary} />
                    <AppText variant="label" bold color={theme.colors.primary}>
                      Làm tiếp
                    </AppText>
                  </Pressable>

                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Quay lại từ đầu"
                    testID="camera-restart-capture-btn"
                    onPress={() => {
                      hapticWarning();
                      const t = Date.now();
                      setNowMs(t);
                      setSnapshot(flow.stopCapture());
                    }}
                    style={[
                      styles.compactIconBtn,
                      {
                        minHeight: theme.dimensions.primaryActionMinHeight,
                        minWidth: theme.dimensions.minTouchTarget,
                        borderRadius: theme.radii.button,
                        backgroundColor: theme.colors.bg,
                        borderWidth: 1,
                        borderColor: theme.colors.border,
                      },
                    ]}
                  >
                    <Ionicons name="trash-outline" size={18} color={theme.colors.danger} />
                  </Pressable>
                </View>
              </View>
            ) : (
              <View
                testID="camera-controls-bar"
                style={[styles.controlsRow, isLandscape && styles.controlsColumnLandscape]}
              >
                {isCapturing ? (
                  <>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={VI_STRINGS.camera.stopButton}
                      testID="camera-toggle-capture-btn"
                      onPress={handleToggleCapture}
                      style={({ pressed }) => [
                        styles.primaryActionGrow,
                        isLandscape && styles.primaryActionLandscape,
                        {
                          minHeight: theme.dimensions.primaryActionMinHeight,
                          borderRadius: theme.radii.button,
                          backgroundColor: theme.colors.danger,
                          opacity: pressed ? 0.9 : 1,
                          ...(highContrast ? {} : theme.shadows.card),
                        },
                      ]}
                    >
                      <Ionicons
                        name="stop-circle"
                        size={isLandscape ? 24 : 20}
                        color={theme.colors.onDanger}
                      />
                      <AppText
                        variant={isLandscape ? 'label' : 'body'}
                        bold
                        color={theme.colors.onDanger}
                        style={isLandscape ? styles.centerText : undefined}
                      >
                        {VI_STRINGS.camera.stopButton}
                      </AppText>
                    </Pressable>

                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={VI_STRINGS.camera.dropWordButton}
                      onPress={() => {
                        hapticLight();
                        setSnapshot(flow.dropLastWord());
                      }}
                      style={({ pressed }) => [
                        styles.compactSecondaryBtn,
                        isLandscape && styles.compactSecondaryBtnLandscape,
                        {
                          minHeight: theme.dimensions.primaryActionMinHeight,
                          borderRadius: theme.radii.button,
                          backgroundColor: theme.colors.surface,
                          borderWidth: 1,
                          borderColor: theme.colors.border,
                          opacity: pressed ? 0.88 : 1,
                        },
                      ]}
                    >
                      <Ionicons name="backspace-outline" size={18} color={theme.colors.text} />
                      <AppText variant="caption" bold color={theme.colors.text} style={isLandscape ? styles.centerText : undefined}>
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
                        styles.compactSecondaryBtn,
                        isLandscape && styles.compactSecondaryBtnLandscape,
                        {
                          minHeight: theme.dimensions.primaryActionMinHeight,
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
                        variant="caption"
                        bold
                        color={canCorrect ? theme.colors.onPrimary : theme.colors.textMuted}
                        style={isLandscape ? styles.centerText : undefined}
                      >
                        {VI_STRINGS.camera.correctButton}
                      </AppText>
                    </Pressable>
                  </>
                ) : (
                  <View
                    style={[
                      styles.idleHintBar,
                      {
                        backgroundColor: theme.colors.surface,
                        borderColor: theme.colors.border,
                        borderRadius: theme.radii.button,
                      },
                    ]}
                  >
                    <Ionicons name="shield-checkmark-outline" size={18} color={theme.colors.primary} />
                    <AppText
                      variant="caption"
                      color={theme.colors.textMuted}
                      style={{ flex: 1 }}
                      numberOfLines={2}
                    >
                      Hình ảnh chỉ xử lý trên máy, không lưu video và không gửi ra ngoài.
                    </AppText>
                  </View>
                )}
              </View>
            )}
          </View>
        </View>
      </SafeAreaView>
    </Modal>

    <LargeTextModal
      visible={visible && !!largeTextSentence}
      text={largeTextSentence ?? ''}
      badgeLabel="Tôi"
      onClose={() => setLargeTextSentence(null)}
    />
    </>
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
    gap: 8,
    borderBottomWidth: 1,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 1,
  },
  headerIconCircle: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  otherPinnedStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderBottomWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
  closeCircle: {
    borderRadius: 24,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  workspace: {
    flex: 1,
  },
  workspaceLandscape: {
    flexDirection: 'row',
  },
  stageSection: {
    flex: 1,
  },
  bottomColumn: {
    gap: 6,
  },
  bottomColumnLandscapeRail: {
    width: 96,
    alignSelf: 'stretch',
    justifyContent: 'center',
  },
  bottomColumnLandscapeExpanded: {
    width: 270,
    justifyContent: 'center',
  },
  cameraBox: {
    flex: 1,
    borderWidth: 1,
    overflow: 'hidden',
    position: 'relative',
  },
  heroOverlayWrap: {
    position: 'absolute',
    top: 66,
    left: 12,
    right: 12,
    bottom: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroOverlayWrapLandscape: {
    top: 48,
    bottom: 8,
  },
  heroCard: {
    width: '100%',
    maxWidth: 420,
    maxHeight: '100%',
    borderWidth: 1,
    padding: 16,
    alignItems: 'center',
  },
  heroCardLandscape: {
    maxWidth: 480,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  heroCardScroll: {
    width: '100%',
  },
  heroCardScrollContent: {
    alignItems: 'center',
    gap: 8,
  },
  heroIconBadge: {
    width: 54,
    height: 54,
    borderRadius: 27,
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerText: {
    textAlign: 'center',
  },
  wordGuideBox: {
    width: '100%',
    borderRadius: 12,
    borderWidth: 1,
    padding: 10,
    gap: 4,
  },
  wordGuideBoxLandscape: {
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  heroStartBtn: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 20,
    marginTop: 4,
  },
  expressionBadgeWrap: {
    position: 'absolute',
    top: 64,
    right: 10,
  },
  expressionBadgePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  liveCaptionPanel: {
    borderWidth: 1.5,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
  },
  hudEmptyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  horizontalWordRibbon: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingRight: 8,
  },
  hudWordChip: {
    minHeight: 38,
    paddingHorizontal: 12,
    justifyContent: 'center',
    alignItems: 'center',
  },
  hudSentenceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  hudNoticeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  bottomSheetCard: {
    borderWidth: 1,
    gap: 8,
  },
  sheetHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sheetSentenceBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
  },
  reviewingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  reviewActionsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  reviewActionBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 10,
  },
  compactIconBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  controlsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  idleHintBar: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  controlsColumnLandscape: {
    flex: 1,
    flexDirection: 'column',
    gap: 8,
  },
  primaryActionGrow: {
    flex: 2,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 14,
  },
  primaryActionLandscape: {
    flex: 2,
    flexDirection: 'column',
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 10,
  },
  compactSecondaryBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: 8,
  },
  compactSecondaryBtnLandscape: {
    flex: 1,
    flexDirection: 'column',
    gap: 2,
    paddingHorizontal: 6,
  },
});
