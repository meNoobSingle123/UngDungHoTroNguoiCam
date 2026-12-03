import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Image, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { RecognizerEngine, RecognizerEvent, WordId } from '@sign/recognizer-contract';
import type { SentenceModifier } from '@sign/sentence-builder';
import { getWordDisplayText } from '@sign/sign-ui';
import { SignCameraScreen } from '@sign/sign-ui/camera-screen';
import { VI_STRINGS } from '../../core/i18n/vi.ts';
import { useSystemStore } from '../../core/store/systemStatus.ts';
import { AppText, useAppTheme } from '../../core/theme/ThemeProvider.tsx';
import { speakVietnamese } from '../../core/tts/speechService.ts';
import { ColabTfliteEngine } from './ColabTfliteEngine.ts';
import {
  BUNDLED_SAMPLE_VIDEOS,
  NativeSignCameraPreview,
  analyzeSampleVideoOnDevice,
  isNativeSignCameraAvailable,
  pickAndAnalyzeVideoOnDevice,
  type ColabModelMode,
  type VideoAnalysisResult,
} from './NativeSignCameraPreview.tsx';
import { createAppEngine } from './createAppEngine.ts';
import {
  createCameraSentenceFlow,
  type CameraSentenceSnapshot,
} from './cameraSentenceFlow.ts';

declare const __DEV__: boolean | undefined;

function formatDirectColabPhrase(
  words: readonly WordId[],
  modifier: SentenceModifier
): string | null {
  if (words.length === 0) {
    return null;
  }
  const joined = words.map((w) => getWordDisplayText(w)).join(' ').trim();
  if (!joined) {
    return null;
  }
  const clean = joined.replace(/[.?!]+$/, '');
  if (modifier === 'question') {
    return `${clean}?`;
  }
  if (modifier === 'urgent') {
    return `${clean}!`;
  }
  return `${clean}.`;
}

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

export interface CameraModalProps {
  visible: boolean;
  onClose: () => void;
}

export function CameraModal({
  visible,
  onClose,
}: CameraModalProps): React.ReactElement {
  const theme = useAppTheme();
  const speechRate = useSystemStore((s) => s.speechRate);
  const history = useSystemStore((s) => s.history);
  const addHistoryEntry = useSystemStore((s) => s.addHistoryEntry);
  const latestOther = [...history].reverse().find((h) => h.speaker === 'other');

  const hasNativeCamera = isNativeSignCameraAvailable();
  const [facing, setFacing] = useState<'front' | 'back'>('front');
  const [modelMode, setModelMode] = useState<ColabModelMode>('ctc_v3');
  const [sourceMode, setSourceMode] = useState<'camera' | 'video'>('camera');
  const [useSimMode, setUseSimMode] = useState<boolean>(() => !hasNativeCamera);

  const [videoBusy, setVideoBusy] = useState(false);
  const [videoProgress, setVideoProgress] = useState<{ progress: number; videoName: string } | null>(
    null
  );
  const [videoResult, setVideoResult] = useState<VideoAnalysisResult | null>(null);
  const [videoError, setVideoError] = useState<string | null>(null);

  const isDevMode = typeof __DEV__ !== 'undefined' && __DEV__ === true;

  const colabEngineRef = useRef<ColabTfliteEngine | null>(null);
  const engine = useMemo(() => {
    const prod = new ColabTfliteEngine(modelMode);
    colabEngineRef.current = prod;
    return createAppEngine({
      useDevEngine: useSimMode,
      createProductionEngine: () => prod,
    });
  }, [useSimMode, modelMode]);

  const isColabActive =
    hasNativeCamera && engine.info().engine === 'mediapipe-litert';
  const showLiveCamera = isColabActive && sourceMode === 'camera' && !videoBusy;

  const speechRateRef = useRef(speechRate);
  speechRateRef.current = speechRate;

  const flow = useMemo(
    () =>
      createCameraSentenceFlow({
        enabledWords: engine.info().enabledWords,
        acceptAllLockedWords: engine.info().engine === 'mediapipe-litert',
        onSpeak: (text) => speakVietnamese(text, { rate: speechRateRef.current }),
        onRecordHistory: ({ text, tMs }) => addHistoryEntry('me', text, tMs),
        fallbackJoinWords:
          engine.info().engine === 'mediapipe-litert'
            ? formatDirectColabPhrase
            : undefined,
      }),
    [engine, addHistoryEntry]
  );

  const [snapshot, setSnapshot] = useState<CameraSentenceSnapshot>(() => flow.getSnapshot());
  const [modifier, setModifier] = useState<SentenceModifier>('none');
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    setSnapshot(flow.getSnapshot());
  }, [flow]);

  useEffect(() => {
    if (!visible) {
      engine.stop().catch(() => {});
      return;
    }

    if (isColabActive && flow.getSnapshot().phase === 'idle') {
      setSnapshot(flow.startCapture(Date.now()));
    }

    const unsub = engine.subscribe((event: RecognizerEvent) => {
      setSnapshot(flow.handleEvent(event, Date.now()));
    });

    const unsubProgress = colabEngineRef.current
      ? colabEngineRef.current.subscribeVideoProgress((info) => {
          setVideoProgress(info);
        })
      : () => {};

    const timer = setInterval(() => {
      const t = Date.now();
      setNowMs(t);
      setSnapshot(flow.tick(t));
    }, 250);

    return () => {
      unsub();
      unsubProgress();
      clearInterval(timer);
    };
  }, [engine, flow, visible, isColabActive]);

  const applyAnalyzedVideo = (res: VideoAnalysisResult | null) => {
    setVideoBusy(false);
    setVideoProgress(null);
    if (!res || res.cancelled) {
      return;
    }
    setSourceMode('video');
    setVideoResult(res);
    setVideoError(null);

    if (flow.getSnapshot().phase !== 'capturing') {
      setSnapshot(flow.startCapture(Date.now()));
    }
    colabEngineRef.current?.injectVideoResult(res.words ?? [], res.confidence ?? 0.85);
  };

  const handlePickDeviceVideo = async () => {
    if (videoBusy) return;
    setVideoError(null);
    setSourceMode('video');
    setVideoBusy(true);
    try {
      const res = await pickAndAnalyzeVideoOnDevice(modelMode);
      if (!res || res.cancelled) {
        setVideoBusy(false);
        setVideoProgress(null);
        return;
      }
      applyAnalyzedVideo(res);
    } catch (err) {
      setVideoBusy(false);
      setVideoProgress(null);
      setVideoError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRunSampleVideo = async (assetFileName: string) => {
    if (videoBusy) return;
    setVideoError(null);
    setSourceMode('video');
    setVideoBusy(true);
    try {
      const res = await analyzeSampleVideoOnDevice(assetFileName, modelMode);
      applyAnalyzedVideo(res);
    } catch (err) {
      setVideoBusy(false);
      setVideoProgress(null);
      setVideoError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSwitchToLiveFrontCam = () => {
    setSourceMode('camera');
    setUseSimMode(false);
    setVideoError(null);
    if (flow.getSnapshot().phase !== 'capturing') {
      setSnapshot(flow.startCapture(Date.now()));
    }
  };

  const handleToggleCapture = () => {
    const t = Date.now();
    if (snapshot.phase === 'capturing' || snapshot.phase === 'unmatched_review') {
      setSnapshot(flow.finishCapture(modifier, t));
    } else {
      setSnapshot(flow.startCapture(t));
    }
  };

  const canCorrect = flow.canCorrectAt(nowMs);

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={[styles.root, { backgroundColor: theme.colors.bg }]}>
        <View
          style={[
            styles.header,
            {
              paddingHorizontal: theme.spacing.md,
              paddingVertical: theme.spacing.sm,
              borderBottomColor: theme.colors.border,
            },
          ]}
        >
          <AppText variant="title" bold>
            {VI_STRINGS.camera.title}
          </AppText>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={VI_STRINGS.camera.closeButton}
            onPress={onClose}
            style={[
              styles.smallBtn,
              {
                minHeight: theme.dimensions.minTouchTarget,
                borderRadius: theme.radii.button,
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <AppText variant="label" bold>
              {VI_STRINGS.camera.closeButton}
            </AppText>
          </Pressable>
        </View>

        <ScrollView contentContainerStyle={{ padding: theme.spacing.md, gap: theme.spacing.md, flexGrow: 1 }}>
          {latestOther ? (
            <View
              testID="camera-other-pinned"
              style={[
                styles.panel,
                {
                  backgroundColor: theme.colors.surface,
                  borderColor: theme.colors.primary,
                  borderRadius: theme.radii.card,
                  padding: theme.spacing.sm,
                },
              ]}
            >
              <AppText variant="label" bold color={theme.colors.primary}>
                {VI_STRINGS.camera.otherSaidPrefix} {latestOther.text}
              </AppText>
            </View>
          ) : null}

          {hasNativeCamera ? (
            <View
              style={[
                styles.panel,
                {
                  backgroundColor: theme.colors.surface,
                  borderColor: theme.colors.border,
                  borderRadius: theme.radii.card,
                  padding: theme.spacing.sm,
                },
              ]}
            >
              <AppText variant="caption" bold color={theme.colors.textMuted}>
                MÔ HÌNH COLAB ĐANG DEPLOY:
              </AppText>
              <View style={styles.chipsRow}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Colab CTC V3 câu liên tục"
                  onPress={() => {
                    setUseSimMode(false);
                    setModelMode('ctc_v3');
                  }}
                  style={[
                    styles.toolbarChip,
                    {
                      backgroundColor:
                        !useSimMode && modelMode === 'ctc_v3'
                          ? theme.colors.primary
                          : theme.colors.bg,
                      borderColor:
                        !useSimMode && modelMode === 'ctc_v3'
                          ? theme.colors.primary
                          : theme.colors.border,
                    },
                  ]}
                >
                  <AppText
                    variant="caption"
                    bold
                    color={
                      !useSimMode && modelMode === 'ctc_v3'
                        ? theme.colors.onPrimary
                        : theme.colors.text
                    }
                  >
                    Colab CTC V3 (Câu liên tục)
                  </AppText>
                </Pressable>

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Colab 20 từ TFLite"
                  onPress={() => {
                    setUseSimMode(false);
                    setModelMode('isolated_20');
                  }}
                  style={[
                    styles.toolbarChip,
                    {
                      backgroundColor:
                        !useSimMode && modelMode === 'isolated_20'
                          ? theme.colors.primary
                          : theme.colors.bg,
                      borderColor:
                        !useSimMode && modelMode === 'isolated_20'
                          ? theme.colors.primary
                          : theme.colors.border,
                    },
                  ]}
                >
                  <AppText
                    variant="caption"
                    bold
                    color={
                      !useSimMode && modelMode === 'isolated_20'
                        ? theme.colors.onPrimary
                        : theme.colors.text
                    }
                  >
                    Colab 20 Từ (TFLite)
                  </AppText>
                </Pressable>

                {isDevMode ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Chế độ giả lập"
                    onPress={() => setUseSimMode((prev) => !prev)}
                    style={[
                      styles.toolbarChip,
                      {
                        backgroundColor: useSimMode ? '#FEF3C7' : theme.colors.bg,
                        borderColor: useSimMode ? '#F59E0B' : theme.colors.border,
                      },
                    ]}
                  >
                    <AppText variant="caption" bold color={useSimMode ? '#B45309' : theme.colors.text}>
                      Giả lập
                    </AppText>
                  </Pressable>
                ) : null}
              </View>

              {!useSimMode ? (
                <>
                  <AppText variant="caption" bold color={theme.colors.textMuted}>
                    NGUỒN TEST (CAM TRƯỚC HOẶC VIDEO):
                  </AppText>
                  <View style={styles.chipsRow}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Dùng Camera trực tiếp"
                      onPress={handleSwitchToLiveFrontCam}
                      style={[
                        styles.toolbarChip,
                        {
                          backgroundColor:
                            sourceMode === 'camera' ? '#DCFCE7' : theme.colors.bg,
                          borderColor:
                            sourceMode === 'camera' ? '#22C55E' : theme.colors.border,
                        },
                      ]}
                    >
                      <AppText
                        variant="caption"
                        bold
                        color={sourceMode === 'camera' ? '#15803D' : theme.colors.text}
                      >
                        {facing === 'front' ? '● Cam trước (Live)' : '● Cam sau (Live)'}
                      </AppText>
                    </Pressable>

                    {sourceMode === 'camera' ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Đổi camera trước hoặc sau"
                        onPress={() => setFacing((prev) => (prev === 'front' ? 'back' : 'front'))}
                        style={[
                          styles.toolbarChip,
                          {
                            backgroundColor: theme.colors.bg,
                            borderColor: theme.colors.border,
                          },
                        ]}
                      >
                        <AppText variant="caption" bold>
                          Đổi {facing === 'front' ? 'Cam sau' : 'Cam trước'}
                        </AppText>
                      </Pressable>
                    ) : null}

                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Chọn file video từ máy để test"
                      disabled={videoBusy}
                      onPress={handlePickDeviceVideo}
                      style={[
                        styles.toolbarChip,
                        {
                          backgroundColor:
                            sourceMode === 'video' ? theme.colors.primary : '#EFF6FF',
                          borderColor: theme.colors.primary,
                        },
                      ]}
                    >
                      <AppText
                        variant="caption"
                        bold
                        color={
                          sourceMode === 'video'
                            ? theme.colors.onPrimary
                            : theme.colors.primary
                        }
                      >
                        Chọn Video (.mp4)
                      </AppText>
                    </Pressable>
                  </View>

                  <View style={styles.sampleRow}>
                    <AppText variant="caption" color={theme.colors.textMuted}>
                      Test nhanh video mẫu:
                    </AppText>
                    {BUNDLED_SAMPLE_VIDEOS.map((vid) => (
                      <Pressable
                        key={vid.id}
                        accessibilityRole="button"
                        accessibilityLabel={`Chạy video mẫu ${vid.label}`}
                        disabled={videoBusy}
                        onPress={() => handleRunSampleVideo(vid.file)}
                        style={[
                          styles.sampleChip,
                          {
                            backgroundColor: theme.colors.bg,
                            borderColor: theme.colors.border,
                            opacity: videoBusy ? 0.5 : 1,
                          },
                        ]}
                      >
                        <AppText variant="caption" bold color={theme.colors.primary}>
                          ▶ {vid.label}
                        </AppText>
                      </Pressable>
                    ))}
                  </View>
                </>
              ) : null}
            </View>
          ) : null}

          {videoBusy ? (
            <View
              style={[
                styles.panel,
                {
                  backgroundColor: '#EFF6FF',
                  borderColor: theme.colors.primary,
                  borderRadius: theme.radii.card,
                  padding: theme.spacing.md,
                },
              ]}
            >
              <AppText variant="body" bold color={theme.colors.primary}>
                Đang trích xuất MediaPipe & chạy model Colab:{' '}
                {videoProgress ? `${videoProgress.progress}% (${videoProgress.videoName})` : '...'}
              </AppText>
            </View>
          ) : null}

          {videoError ? (
            <View
              style={[
                styles.panel,
                {
                  backgroundColor: '#FEF2F2',
                  borderColor: theme.colors.danger,
                  borderRadius: theme.radii.card,
                  padding: theme.spacing.sm,
                },
              ]}
            >
              <AppText variant="caption" bold color={theme.colors.danger}>
                Lỗi video: {videoError}
              </AppText>
            </View>
          ) : null}

          {sourceMode === 'video' && videoResult && !videoBusy ? (
            <View
              style={[
                styles.panel,
                {
                  backgroundColor: theme.colors.surface,
                  borderColor: theme.colors.primary,
                  borderRadius: theme.radii.card,
                  padding: theme.spacing.md,
                },
              ]}
            >
              <View style={styles.videoResultHeader}>
                <AppText variant="subhead" bold color={theme.colors.primary}>
                  Kết quả phân tích Video ({videoResult.videoName})
                </AppText>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Quay lại Camera trước"
                  onPress={handleSwitchToLiveFrontCam}
                  style={[
                    styles.sampleChip,
                    {
                      backgroundColor: '#DCFCE7',
                      borderColor: '#22C55E',
                    },
                  ]}
                >
                  <AppText variant="caption" bold color="#15803D">
                    Mở Cam trước
                  </AppText>
                </Pressable>
              </View>

              {videoResult.thumbnailDataUri ? (
                <Image
                  source={{ uri: videoResult.thumbnailDataUri }}
                  style={styles.videoThumb}
                  resizeMode="cover"
                />
              ) : null}

              <AppText variant="caption" color={theme.colors.textMuted}>
                Model: {videoResult.modelMode === 'ctc_v3' ? 'Colab CTC V3 (300 chiều)' : 'Colab 20 Từ (128 chiều)'}{' '}
                · Thời lượng: {Math.round(videoResult.durationMs ?? 0)} ms · Frame:{' '}
                {videoResult.framesAnalyzed ?? 0} · Thấy tay:{' '}
                {Math.round((videoResult.handDetectionRate ?? 0) * 100)}%
              </AppText>

              <AppText variant="body" bold>
                Nhận diện:{' '}
                {videoResult.words && videoResult.words.length > 0
                  ? `${videoResult.words.join(' | ')} (${Math.round((videoResult.confidence ?? 0) * 100)}%)`
                  : 'Chưa phát hiện ký hiệu rõ ràng'}
              </AppText>

              {videoResult.topCandidates && videoResult.topCandidates.length > 1 ? (
                <AppText variant="caption" color={theme.colors.textMuted}>
                  Top dự đoán:{' '}
                  {videoResult.topCandidates
                    .map((c) => `${c.label} (${Math.round(c.confidence * 100)}%)`)
                    .join(' · ')}
                </AppText>
              ) : null}
            </View>
          ) : null}

          <View style={styles.cameraBox}>
            <SignCameraScreen
              engine={engine}
              active={visible && (showLiveCamera || (!isColabActive && snapshot.phase === 'capturing'))}
              facing={facing}
              renderCameraPreview={
                showLiveCamera
                  ? ({ active: camActive, facing: camFacing }) => (
                      <NativeSignCameraPreview
                        active={camActive}
                        facing={camFacing}
                        modelMode={modelMode}
                        style={StyleSheet.absoluteFill}
                      />
                    )
                  : undefined
              }
              renderDebugPanel={
                typeof __DEV__ !== 'undefined' && __DEV__ === true
                  ? renderDevPanel
                  : undefined
              }
            />
          </View>

          <View
            style={[
              styles.panel,
              {
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.border,
                borderRadius: theme.radii.card,
                padding: theme.spacing.md,
              },
            ]}
          >
            <AppText variant="label" bold color={theme.colors.textMuted}>
              {VI_STRINGS.camera.composingLabel}
            </AppText>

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
                    onPress={() => setSnapshot(flow.removeWordAt(idx))}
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

            {snapshot.notice ? (
              <AppText variant="body" bold color={theme.colors.warning}>
                {snapshot.notice}
              </AppText>
            ) : null}

            <View style={styles.chipsRow}>
              {(['none', 'question', 'urgent'] as const).map((mod) => {
                const active = modifier === mod;
                const label = VI_STRINGS.camera.modifiers[mod];
                return (
                  <Pressable
                    key={mod}
                    accessibilityRole="button"
                    accessibilityLabel={label}
                    testID={`modifier-${mod}`}
                    onPress={() => setModifier(mod)}
                    style={[
                      styles.wordChip,
                      {
                        minHeight: theme.dimensions.minTouchTarget,
                        borderRadius: theme.radii.chip,
                        backgroundColor: active ? theme.colors.primary : theme.colors.bg,
                        borderWidth: 1,
                        borderColor: theme.colors.border,
                      },
                    ]}
                  >
                    <AppText
                      variant="label"
                      bold
                      color={active ? theme.colors.onPrimary : theme.colors.text}
                    >
                      {label}
                    </AppText>
                  </Pressable>
                );
              })}
            </View>

            {snapshot.phase === 'reviewing' && snapshot.pendingSentence ? (
              <View style={{ gap: theme.spacing.sm }}>
                <AppText variant="body" bold color={theme.colors.primary}>
                  {VI_STRINGS.camera.reviewingPrefix} {snapshot.pendingSentence}
                </AppText>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={VI_STRINGS.camera.cancelReviewButton}
                  onPress={() => setSnapshot(flow.cancelReview())}
                  style={[
                    styles.actionBtn,
                    {
                      minHeight: theme.dimensions.primaryActionMinHeight,
                      borderRadius: theme.radii.button,
                      backgroundColor: theme.colors.danger,
                    },
                  ]}
                >
                  <AppText variant="body" bold color={theme.colors.onDanger}>
                    {VI_STRINGS.camera.cancelReviewButton}
                  </AppText>
                </Pressable>
              </View>
            ) : null}
          </View>

          <View style={styles.controlsRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={VI_STRINGS.camera.correctButton}
              disabled={!canCorrect}
              onPress={() => {
                flow.correctLastSentence(Date.now());
                setSnapshot(flow.getSnapshot());
              }}
              style={[
                styles.actionBtn,
                {
                  flex: 1,
                  minHeight: theme.dimensions.primaryActionMinHeight,
                  borderRadius: theme.radii.button,
                  backgroundColor: canCorrect ? theme.colors.warning : theme.colors.surface,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <AppText
                variant="label"
                bold
                color={canCorrect ? theme.colors.onPrimary : theme.colors.textMuted}
              >
                {VI_STRINGS.camera.correctButton}
              </AppText>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                snapshot.phase === 'capturing'
                  ? VI_STRINGS.camera.stopButton
                  : VI_STRINGS.camera.startButton
              }
              onPress={handleToggleCapture}
              style={[
                styles.actionBtn,
                {
                  flex: 1.4,
                  minHeight: theme.dimensions.primaryActionMinHeight,
                  borderRadius: theme.radii.button,
                  backgroundColor: theme.colors.primary,
                },
              ]}
            >
              <AppText variant="body" bold color={theme.colors.onPrimary}>
                {snapshot.phase === 'capturing' || snapshot.phase === 'unmatched_review'
                  ? VI_STRINGS.camera.stopButton
                  : VI_STRINGS.camera.startButton}
              </AppText>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={VI_STRINGS.camera.dropWordButton}
              onPress={() => setSnapshot(flow.dropLastWord())}
              style={[
                styles.actionBtn,
                {
                  flex: 1,
                  minHeight: theme.dimensions.primaryActionMinHeight,
                  borderRadius: theme.radii.button,
                  backgroundColor: theme.colors.surface,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <AppText variant="label" bold>
                {VI_STRINGS.camera.dropWordButton}
              </AppText>
            </Pressable>
          </View>
        </ScrollView>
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
  smallBtn: {
    paddingHorizontal: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  toolbarChip: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  sampleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    paddingTop: 2,
  },
  sampleChip: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  videoResultHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  videoThumb: {
    width: '100%',
    height: 180,
    borderRadius: 12,
    backgroundColor: '#0F172A',
  },
  cameraBox: {
    minHeight: 300,
    borderRadius: 16,
    overflow: 'hidden',
  },
  panel: {
    borderWidth: 1,
    gap: 8,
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
  controlsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  actionBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
  },
});
