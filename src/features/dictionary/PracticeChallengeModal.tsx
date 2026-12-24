import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useKeepAwake } from 'expo-keep-awake';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import type { RecognizerEngine } from '@sign/recognizer-contract';
import { SignCameraScreen } from '@sign/sign-ui/camera-screen';
import { hapticLight, hapticSuccess } from '../../core/haptics/hapticFeedback.ts';
import { VI_STRINGS } from '../../core/i18n/vi.ts';
import { useSystemStore } from '../../core/store/systemStatus.ts';
import { AppText, useAppTheme } from '../../core/theme/ThemeProvider.tsx';
import { speakVietnamese } from '../../core/tts/speechService.ts';
import { CameraPermissionCard } from '../camera/CameraPermissionCard.tsx';
import {
  checkCameraPermission,
  openSystemAppSettings,
  requestCameraPermission,
} from '../camera/cameraPermissions.ts';
import {
  createAppEngine,
  createFallbackProductionEngine,
} from '../camera/createAppEngine.ts';
import { LiveCameraPreview } from '../camera/LiveCameraPreview.tsx';
import {
  createNativeRecognizerEngine,
  isNativeRecognizerAvailable,
  warmUpRecognizerModels,
} from '../camera/nativeSignRecognizer.ts';
import type { DictionaryCatalogEntry } from './dictionaryDetails.ts';
import { SignVideoPlayer, useHasDictionaryVideo } from './SignVideoPlayer.tsx';

declare const __DEV__: boolean | undefined;

export interface PracticeChallengeModalProps {
  visible: boolean;
  cameraReadyWords: readonly DictionaryCatalogEntry[];
  onClose: () => void;
}

/**
 * Picks up to `count` distinct camera-ready words spanning diverse topic groups
 * so each 5-word practice round feels balanced and practical.
 */
export function pickPracticeWords(
  pool: readonly DictionaryCatalogEntry[],
  count = 5,
  avoidIds: ReadonlySet<string> = new Set()
): DictionaryCatalogEntry[] {
  if (pool.length <= count) return [...pool];
  const fresh = pool.filter((w) => !avoidIds.has(w.id));
  const source = fresh.length >= count ? [...fresh] : [...pool];

  // Fisher-Yates shuffle for fair variety
  for (let i = source.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = source[i];
    source[i] = source[j];
    source[j] = tmp;
  }

  // Prefer unique groups first for well-rounded practice
  const picked: DictionaryCatalogEntry[] = [];
  const usedGroups = new Set<string>();
  for (const w of source) {
    if (picked.length >= count) break;
    if (!usedGroups.has(w.group)) {
      picked.push(w);
      usedGroups.add(w.group);
    }
  }
  for (const w of source) {
    if (picked.length >= count) break;
    if (!picked.some((p) => p.id === w.id)) {
      picked.push(w);
    }
  }
  return picked;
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

function KeepAwakeGuard(): null {
  useKeepAwake();
  return null;
}

/**
 * Compact 5-word Camera Practice Challenge right inside the Dictionary tab.
 * Reuses the offline 313-word MediaPipe + LiteRT engine and Native Canvas overlay
 * to give learners instant feedback without cluttering the main Communicate screen.
 */
export function PracticeChallengeModal({
  visible,
  cameraReadyWords,
  onClose,
}: PracticeChallengeModalProps): React.ReactElement | null {
  const theme = useAppTheme();
  const highContrast = theme.isHighContrast;
  const permissionState = useSystemStore((s) => s.permissionState);
  const speechRate = useSystemStore((s) => s.speechRate);

  const [words, setWords] = useState<DictionaryCatalogEntry[]>(() =>
    pickPracticeWords(cameraReadyWords, 5)
  );
  const [currentIndex, setCurrentIndex] = useState(0);
  const [results, setResults] = useState<Record<string, 'passed' | 'skipped'>>({});
  const [justMatched, setJustMatched] = useState(false);
  const [showSampleVideo, setShowSampleVideo] = useState(false);
  const [videoReplayToken, setVideoReplayToken] = useState(0);
  const [facing, setFacing] = useState<'front' | 'back'>('front');
  const [requestingPerm, setRequestingPerm] = useState(false);
  const [isAppActive, setIsAppActive] = useState(true);
  const [devPanelOpen, setDevPanelOpen] = useState(false);

  const autoAdvanceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevRoundIdsRef = useRef<Set<string>>(new Set());

  const clearAutoAdvance = useCallback(() => {
    if (autoAdvanceRef.current) {
      clearTimeout(autoAdvanceRef.current);
      autoAdvanceRef.current = null;
    }
  }, []);

  const startFreshRound = useCallback(() => {
    clearAutoAdvance();
    const nextWords = pickPracticeWords(cameraReadyWords, 5, prevRoundIdsRef.current);
    prevRoundIdsRef.current = new Set(nextWords.map((w) => w.id));
    setWords(nextWords);
    setCurrentIndex(0);
    setResults({});
    setJustMatched(false);
    setShowSampleVideo(false);
    setVideoReplayToken(0);
  }, [cameraReadyWords, clearAutoAdvance]);

  useEffect(() => {
    if (!visible) {
      clearAutoAdvance();
      setShowSampleVideo(false);
      setJustMatched(false);
      return;
    }
    startFreshRound();
    warmUpRecognizerModels();
    void checkCameraPermission();
    const appSub = AppState.addEventListener('change', (state) => {
      const active = state === 'active';
      setIsAppActive(active);
      if (active) void checkCameraPermission();
    });
    return () => {
      appSub?.remove();
      clearAutoAdvance();
    };
  }, [clearAutoAdvance, startFreshRound, visible]);

  const isCompleted = words.length > 0 && currentIndex >= words.length;
  const currentWord = !isCompleted ? words[currentIndex] : undefined;
  const hasVideo = useHasDictionaryVideo(currentWord?.id ?? '');

  const nativeReady = useMemo(() => isNativeRecognizerAvailable(), []);
  const engine = useMemo(
    () =>
      visible && permissionState === 'granted' && !isCompleted
        ? createAppEngine({
            useDevEngine: !nativeReady,
            createProductionEngine: nativeReady
              ? () => createNativeRecognizerEngine()
              : createFallbackProductionEngine,
          })
        : null,
    [isCompleted, nativeReady, permissionState, visible]
  );

  const advanceNext = useCallback(() => {
    clearAutoAdvance();
    setJustMatched(false);
    setShowSampleVideo(false);
    setCurrentIndex((prev) => prev + 1);
  }, [clearAutoAdvance]);

  useEffect(() => {
    if (!visible || !engine || !currentWord || justMatched) return;
    const unsub = engine.subscribe((evt) => {
      if (evt.type === 'locked' && evt.word === currentWord.id) {
        hapticSuccess();
        setJustMatched(true);
        setResults((prev) => ({ ...prev, [currentWord.id]: 'passed' }));
        clearAutoAdvance();
        autoAdvanceRef.current = setTimeout(() => {
          advanceNext();
        }, 1450);
      }
    });
    return () => unsub();
  }, [advanceNext, clearAutoAdvance, currentWord, engine, justMatched, visible]);

  const handleRequestCamera = useCallback(async () => {
    if (requestingPerm) return;
    setRequestingPerm(true);
    try {
      await requestCameraPermission();
    } finally {
      setRequestingPerm(false);
    }
  }, [requestingPerm]);

  const handleSkip = () => {
    if (!currentWord) return;
    hapticLight();
    setResults((prev) => ({ ...prev, [currentWord.id]: 'skipped' }));
    advanceNext();
  };

  if (!visible) return null;

  const passedCount = Object.values(results).filter((r) => r === 'passed').length;
  const cameraPermGranted = permissionState === 'granted';

  return (
    <Modal
      visible={visible}
      animationType="slide"
      onRequestClose={() => {
        hapticLight();
        onClose();
      }}
    >
      <KeepAwakeGuard />
      <SafeAreaView
        edges={['top', 'bottom']}
        testID="practice-challenge-modal"
        style={[
          styles.root,
          { backgroundColor: highContrast ? theme.colors.bg : '#F5F8FA' },
        ]}
      >
        {/* Header 1 dòng + 5 chấm tiến độ */}
        <View
          style={[
            styles.header,
            {
              backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
              borderBottomColor: highContrast ? theme.colors.border : '#E2E8F0',
            },
          ]}
        >
          <View style={styles.headerLeft}>
            <AppText variant="subhead" weight="700" color={theme.colors.text}>
              {isCompleted
                ? VI_STRINGS.dictionary.challengeDoneTitle
                : `${VI_STRINGS.dictionary.challengeModalTitle} (${Math.min(currentIndex + 1, words.length)}/${words.length})`}
            </AppText>
            <View style={styles.dotsRow}>
              {words.map((w, idx) => {
                const status = results[w.id];
                const isCurrent = idx === currentIndex && !isCompleted;
                const dotColor =
                  status === 'passed'
                    ? theme.colors.success
                    : status === 'skipped'
                      ? theme.colors.warning
                      : isCurrent
                        ? theme.colors.primary
                        : highContrast
                          ? theme.colors.border
                          : '#CBD5E1';
                return (
                  <View
                    key={w.id}
                    style={[
                      styles.progressDot,
                      {
                        backgroundColor: dotColor,
                        width: isCurrent ? 20 : 8,
                      },
                    ]}
                  />
                );
              })}
            </View>
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={VI_STRINGS.communicate.closeButton}
            testID="practice-close-btn"
            onPress={() => {
              hapticLight();
              onClose();
            }}
            style={[
              styles.closeCircle,
              {
                backgroundColor: highContrast ? theme.colors.bg : '#F1F5F9',
                borderColor: highContrast ? theme.colors.border : 'transparent',
                borderWidth: highContrast ? 1 : 0,
              },
            ]}
          >
            <Ionicons name="close" size={22} color={theme.colors.text} />
          </Pressable>
        </View>

        {isCompleted ? (
          /* Màn tổng kết sau 5 từ */
          <ScrollView contentContainerStyle={styles.summaryBody}>
            <View
              testID="practice-summary-card"
              style={[
                styles.summaryCard,
                {
                  backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
                  borderColor: highContrast ? theme.colors.border : '#E2E8F0',
                },
              ]}
            >
              <View
                style={[
                  styles.trophyCircle,
                  { backgroundColor: highContrast ? theme.colors.bg : '#DCFCE7' },
                ]}
              >
                <Ionicons name="ribbon-outline" size={38} color={theme.colors.success} />
              </View>
              <AppText variant="title" weight="700" color={theme.colors.text}>
                {`Hoàn thành ${passedCount}/${words.length} từ!`}
              </AppText>
              <AppText
                variant="body"
                color={theme.colors.textMuted}
                style={{ textAlign: 'center' }}
              >
                {passedCount >= 4
                  ? 'Rất tốt! Bạn đã làm quen nhịp ký hiệu rất vững.'
                  : 'Mỗi ngày tập vài phút sẽ nhớ nhanh và tự nhiên hơn.'}
              </AppText>

              <View style={styles.summaryList}>
                {words.map((w) => {
                  const passed = results[w.id] === 'passed';
                  return (
                    <View
                      key={w.id}
                      style={[
                        styles.summaryChip,
                        {
                          backgroundColor: highContrast
                            ? theme.colors.bg
                            : passed
                              ? '#F0FDF4'
                              : '#FEF3C7',
                          borderColor: passed ? theme.colors.success : theme.colors.warning,
                        },
                      ]}
                    >
                      <Ionicons
                        name={passed ? 'checkmark-circle' : 'arrow-forward-circle-outline'}
                        size={16}
                        color={passed ? theme.colors.success : theme.colors.warning}
                      />
                      <AppText variant="caption" weight="700" color={theme.colors.text}>
                        {w.vi}
                      </AppText>
                    </View>
                  );
                })}
              </View>

              <View style={styles.summaryBtns}>
                <Pressable
                  accessibilityRole="button"
                  testID="practice-new-round-btn"
                  onPress={() => {
                    hapticLight();
                    startFreshRound();
                  }}
                  style={[styles.primaryBtn, { backgroundColor: theme.colors.primary }]}
                >
                  <Ionicons name="refresh" size={18} color={theme.colors.onPrimary} />
                  <AppText variant="subhead" weight="700" color={theme.colors.onPrimary}>
                    {VI_STRINGS.dictionary.challengeNewSetBtn}
                  </AppText>
                </Pressable>

                <Pressable
                  accessibilityRole="button"
                  testID="practice-finish-btn"
                  onPress={() => {
                    hapticLight();
                    onClose();
                  }}
                  style={[
                    styles.secondaryBtn,
                    {
                      backgroundColor: highContrast ? theme.colors.bg : '#F1F5F9',
                      borderColor: highContrast ? theme.colors.border : '#E2E8F0',
                    },
                  ]}
                >
                  <AppText variant="subhead" weight="600" color={theme.colors.text}>
                    {VI_STRINGS.dictionary.challengeFinishBtn}
                  </AppText>
                </Pressable>
              </View>
            </View>
          </ScrollView>
        ) : currentWord ? (
          <View style={styles.workspace}>
            {/* Thẻ từ mục tiêu gọn gàng phía trên Camera */}
            <View
              testID="practice-target-card"
              style={[
                styles.targetCard,
                {
                  backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
                  borderColor: justMatched
                    ? theme.colors.success
                    : highContrast
                      ? theme.colors.border
                      : '#E2E8F0',
                  borderWidth: justMatched ? 2 : 1,
                },
              ]}
            >
              <View style={styles.targetTopRow}>
                <View style={{ flex: 1, gap: 2 }}>
                  <AppText variant="caption" weight="600" color={theme.colors.textMuted}>
                    {VI_STRINGS.dictionary.practiceTargetPrefix}
                  </AppText>
                  <AppText
                    testID="practice-target-word"
                    variant="title"
                    weight="700"
                    color={theme.colors.text}
                  >
                    {currentWord.vi}
                  </AppText>
                </View>

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={VI_STRINGS.dictionary.speakWordButton}
                  onPress={() => {
                    hapticLight();
                    speakVietnamese(currentWord.vi, { rate: speechRate });
                  }}
                  style={[
                    styles.miniIconBtn,
                    { backgroundColor: highContrast ? theme.colors.bg : '#EDF6FB' },
                  ]}
                >
                  <Ionicons name="volume-high-outline" size={20} color={theme.colors.primary} />
                </Pressable>

                {hasVideo ? (
                  <Pressable
                    accessibilityRole="button"
                    testID="practice-toggle-video-btn"
                    onPress={() => {
                      hapticLight();
                      setShowSampleVideo((prev) => {
                        if (!prev) setVideoReplayToken((t) => t + 1);
                        return !prev;
                      });
                    }}
                    style={[
                      styles.sampleToggleBtn,
                      {
                        backgroundColor: showSampleVideo
                          ? theme.colors.primary
                          : highContrast
                            ? theme.colors.bg
                            : '#F1F5F9',
                      },
                    ]}
                  >
                    <Ionicons
                      name={showSampleVideo ? 'videocam-off-outline' : 'play-circle-outline'}
                      size={16}
                      color={showSampleVideo ? theme.colors.onPrimary : theme.colors.primary}
                    />
                    <AppText
                      variant="caption"
                      weight="700"
                      color={showSampleVideo ? theme.colors.onPrimary : theme.colors.primary}
                    >
                      {showSampleVideo
                        ? VI_STRINGS.dictionary.challengeHideVideo
                        : VI_STRINGS.dictionary.challengeShowVideo}
                    </AppText>
                  </Pressable>
                ) : null}
              </View>

              <AppText
                variant="caption"
                color={theme.colors.textMuted}
                numberOfLines={2}
              >
                {currentWord.movement}
              </AppText>
            </View>

            {/* Khung giữa: xem video mẫu nhanh HOẶC Camera nhận diện trực tiếp */}
            <View style={styles.stageBox}>
              {showSampleVideo && hasVideo ? (
                <View style={styles.videoWrap}>
                  <SignVideoPlayer
                    wordId={currentWord.id}
                    slowMotion={false}
                    paused={false}
                    replayToken={videoReplayToken}
                    onCompleted={() => setVideoReplayToken((t) => t + 1)}
                    style={styles.videoFill}
                  />
                </View>
              ) : !cameraPermGranted ? (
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
                    void checkCameraPermission();
                  }}
                />
              ) : engine ? (
                <View
                  style={[
                    styles.cameraFrame,
                    {
                      borderColor: justMatched ? theme.colors.success : theme.colors.border,
                      borderWidth: justMatched ? 2 : 1,
                    },
                  ]}
                >
                  <SignCameraScreen
                    engine={engine}
                    active={visible && isAppActive && !showSampleVideo && !justMatched}
                    facing={facing}
                    stageMinHeight={240}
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
                        size={20}
                        color={highContrast ? theme.colors.primary : '#FFFFFF'}
                      />
                    }
                    onToggleFacing={() => {
                      hapticLight();
                      setFacing((prev) => (prev === 'front' ? 'back' : 'front'));
                    }}
                    onPressMockBadge={() => setDevPanelOpen((p) => !p)}
                    modelPendingLabel={VI_STRINGS.camera.modelPendingBanner}
                    renderCameraPreview={({ active: capActive, facing: previewFacing }) => (
                      <LiveCameraPreview facing={previewFacing} active={capActive} />
                    )}
                    hideTranscript
                    renderDebugPanel={
                      typeof __DEV__ !== 'undefined' && __DEV__ === true && devPanelOpen
                        ? renderDevPanel
                        : undefined
                    }
                  />
                </View>
              ) : null}
            </View>

            {/* Thanh điều khiển gọn dưới cùng */}
            <View style={styles.bottomBar}>
              {justMatched ? (
                <Pressable
                  accessibilityRole="button"
                  testID="practice-next-btn"
                  onPress={() => {
                    hapticLight();
                    advanceNext();
                  }}
                  style={[styles.primaryBtn, { flex: 1, backgroundColor: theme.colors.success }]}
                >
                  <Ionicons name="checkmark-circle" size={20} color="#FFFFFF" />
                  <AppText variant="subhead" weight="700" color="#FFFFFF">
                    {`${VI_STRINGS.dictionary.challengeMatchedLabel} · ${VI_STRINGS.dictionary.challengeNextBtn}`}
                  </AppText>
                </Pressable>
              ) : (
                <>
                  <View
                    style={[
                      styles.statusHintBox,
                      {
                        backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
                        borderColor: highContrast ? theme.colors.border : '#E2E8F0',
                      },
                    ]}
                  >
                    <Ionicons name="hand-left-outline" size={18} color={theme.colors.primary} />
                    <AppText
                      variant="caption"
                      weight="600"
                      color={theme.colors.textMuted}
                      numberOfLines={2}
                      style={{ flex: 1 }}
                    >
                      {`Thực hiện ký hiệu "${currentWord.vi}" trước camera`}
                    </AppText>
                  </View>

                  <Pressable
                    accessibilityRole="button"
                    testID="practice-skip-btn"
                    onPress={handleSkip}
                    style={[
                      styles.skipBtn,
                      {
                        backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
                        borderColor: highContrast ? theme.colors.border : '#CBD5E1',
                      },
                    ]}
                  >
                    <AppText variant="caption" weight="700" color={theme.colors.text}>
                      {VI_STRINGS.dictionary.challengeSkipBtn}
                    </AppText>
                    <Ionicons name="chevron-forward" size={16} color={theme.colors.text} />
                  </Pressable>
                </>
              )}
            </View>
          </View>
        ) : null}
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    gap: 10,
  },
  headerLeft: {
    flex: 1,
    gap: 6,
  },
  dotsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  progressDot: {
    height: 8,
    borderRadius: 4,
  },
  closeCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  workspace: {
    flex: 1,
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 12,
    gap: 10,
  },
  targetCard: {
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 6,
  },
  targetTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  miniIconBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sampleToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 40,
    paddingHorizontal: 11,
    borderRadius: 20,
  },
  stageBox: {
    flex: 1,
    minHeight: 240,
  },
  cameraFrame: {
    flex: 1,
    borderRadius: 20,
    overflow: 'hidden',
  },
  videoWrap: {
    flex: 1,
    borderRadius: 20,
    overflow: 'hidden',
    backgroundColor: '#0F172A',
  },
  videoFill: {
    width: '100%',
    height: '100%',
  },
  bottomBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  statusHintBox: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 50,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 16,
    borderWidth: 1,
  },
  skipBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
    minHeight: 50,
    paddingHorizontal: 14,
    borderRadius: 16,
    borderWidth: 1,
  },
  summaryBody: {
    flexGrow: 1,
    padding: 18,
    justifyContent: 'center',
  },
  summaryCard: {
    borderRadius: 24,
    borderWidth: 1,
    padding: 22,
    alignItems: 'center',
    gap: 14,
  },
  trophyCircle: {
    width: 76,
    height: 76,
    borderRadius: 38,
    alignItems: 'center',
    justifyContent: 'center',
  },
  summaryList: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8,
    width: '100%',
  },
  summaryChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  summaryBtns: {
    width: '100%',
    gap: 10,
    marginTop: 6,
  },
  primaryBtn: {
    minHeight: 52,
    borderRadius: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 14,
  },
  secondaryBtn: {
    minHeight: 48,
    borderRadius: 16,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
