import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  AppState,
  Easing,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { WORD_IDS, type RecognizerEngine, type WordId } from '@sign/recognizer-contract';
import { SignCameraScreen } from '@sign/sign-ui/camera-screen';
import recognizerLabels from '../recognizer-bundle/labels.json';
import { useCardsStore } from '../src/core/db/cardsStorage.ts';
import { VI_STRINGS } from '../src/core/i18n/vi.ts';
import { useSystemStore } from '../src/core/store/systemStatus.ts';
import { AppText, useAppTheme } from '../src/core/theme/ThemeProvider.tsx';
import { speakVietnamese } from '../src/core/tts/speechService.ts';
import { CameraPermissionCard } from '../src/features/camera/CameraPermissionCard.tsx';
import {
  checkCameraPermission,
  openSystemAppSettings,
  requestCameraPermission,
} from '../src/features/camera/cameraPermissions.ts';
import { createAppEngine, createFallbackProductionEngine } from '../src/features/camera/createAppEngine.ts';
import { LiveCameraPreview } from '../src/features/camera/LiveCameraPreview.tsx';
import {
  createNativeRecognizerEngine,
  isNativeRecognizerAvailable,
} from '../src/features/camera/nativeSignRecognizer.ts';
import {
  DICTIONARY_GROUP_LABELS,
  getDictionaryWordDetail,
  type DictionaryCatalogEntry,
} from '../src/features/dictionary/dictionaryDetails.ts';
import {
  SignVideoPlayer,
  useHasDictionaryVideo,
} from '../src/features/dictionary/SignVideoPlayer.tsx';

declare const __DEV__: boolean | undefined;

const BUNDLED_MODEL_WORD_SET = new Set<string>([
  ...WORD_IDS,
  ...(Array.isArray(recognizerLabels) ? recognizerLabels.slice(1) : []),
]);
const GROUP_LABELS = DICTIONARY_GROUP_LABELS;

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

export default function WordDetailScreen(): React.ReactElement {
  const theme = useAppTheme();
  const highContrast = theme.isHighContrast;
  const speechRate = useSystemStore((s) => s.speechRate);
  const permissionState = useSystemStore((s) => s.permissionState);
  const createCard = useCardsStore((s) => s.createCard);

  const params = useLocalSearchParams<{ wordId?: string }>();
  const rawWordId = params.wordId || 'xin_chao';
  const isCameraSupportedWord = BUNDLED_MODEL_WORD_SET.has(rawWordId);
  const wordId = (isCameraSupportedWord ? rawWordId : 'xin_chao') as WordId;
  const hasOfflineVideo = useHasDictionaryVideo(rawWordId);

  const currentDetail: DictionaryCatalogEntry = useMemo(() => {
    return (
      getDictionaryWordDetail(rawWordId) ?? {
        id: rawWordId,
        vi: 'Từ ký hiệu',
        group: 'co_ban',
        handshape: 'Đang cập nhật mô tả bàn tay...',
        location: 'Vị trí tự nhiên trước cơ thể.',
        movement: 'Chuyển động ký hiệu tự nhiên.',
        facial: 'Biểu cảm phù hợp với ý nghĩa.',
        exampleSentence: 'Xin chào.',
        notes: 'Nguyên mẫu tham chiếu, đang đối chiếu nguồn.',
        isCoreContractWord: isCameraSupportedWord,
      }
    );
  }, [rawWordId, isCameraSupportedWord]);

  const currentWord = currentDetail;

  const [isSlowMotion, setIsSlowMotion] = useState(false);
  const [isSimulatingAnim, setIsSimulatingAnim] = useState(true);
  const [videoState, setVideoState] = useState<'playing' | 'paused' | 'ended'>('playing');
  const [videoReplayToken, setVideoReplayToken] = useState(0);
  const [saveToast, setSaveToast] = useState(false);
  const [practicing, setPracticing] = useState(false);
  const [practiceFacing, setPracticeFacing] = useState<'front' | 'back'>('front');
  const [devPanelOpen, setDevPanelOpen] = useState(false);
  const [requestingPerm, setRequestingPerm] = useState(false);
  const [matched, setMatched] = useState(false);

  // Hiệu ứng nhịp điệu cử chỉ trực quan
  const pulseAnim = useRef(new Animated.Value(1)).current;
  const saveToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (saveToastTimerRef.current) {
        clearTimeout(saveToastTimerRef.current);
      }
    };
  }, []);

  const triggerVisualPulse = useCallback(() => {
    if (theme.reduceMotion) {
      pulseAnim.setValue(1);
      setIsSimulatingAnim(false);
      return;
    }
    pulseAnim.setValue(0.95);
    Animated.sequence([
      Animated.timing(pulseAnim, {
        toValue: 1.08,
        duration: isSlowMotion ? 400 : 220,
        easing: Easing.out(Easing.ease),
        useNativeDriver: true,
      }),
      Animated.timing(pulseAnim, {
        toValue: 1,
        duration: isSlowMotion ? 350 : 200,
        easing: Easing.inOut(Easing.ease),
        useNativeDriver: true,
      }),
    ]).start(() => {
      setIsSimulatingAnim(false);
    });
  }, [isSlowMotion, pulseAnim, theme.reduceMotion]);

  useEffect(() => {
    triggerVisualPulse();
  }, [wordId, triggerVisualPulse]);

  // Mở từ mới -> tự động phát video mẫu ngay 1 lượt rồi dừng chờ người dùng bấm xem lại
  useEffect(() => {
    setVideoState('playing');
    setVideoReplayToken(0);
  }, [rawWordId]);

  const handleVideoCompleted = useCallback(() => {
    setVideoState('ended');
  }, []);

  const handleVideoReplay = useCallback(() => {
    setVideoState('playing');
    setVideoReplayToken((prev) => prev + 1);
  }, []);

  const handleVideoPrimaryAction = useCallback(() => {
    if (videoState === 'ended') {
      handleVideoReplay();
    } else if (videoState === 'playing') {
      setVideoState('paused');
    } else {
      setVideoState('playing');
    }
  }, [handleVideoReplay, videoState]);

  const handleSelectSpeed = useCallback(
    (slow: boolean) => {
      setIsSlowMotion(slow);
      if (hasOfflineVideo && videoState === 'ended') {
        handleVideoReplay();
      }
    },
    [handleVideoReplay, hasOfflineVideo, videoState]
  );

  useEffect(() => {
    if (!practicing) return;
    void checkCameraPermission();
    const appSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void checkCameraPermission();
      }
    });
    return () => {
      appSub?.remove();
    };
  }, [practicing]);

  const handleRequestPracticeCamera = useCallback(async () => {
    if (requestingPerm) return;
    setRequestingPerm(true);
    try {
      await requestCameraPermission();
    } finally {
      setRequestingPerm(false);
    }
  }, [requestingPerm]);

  const nativeRecognizerReady = useMemo(() => isNativeRecognizerAvailable(), []);
  const engine = useMemo(
    () =>
      practicing && permissionState === 'granted'
        ? createAppEngine({
            useDevEngine: !nativeRecognizerReady,
            createProductionEngine: nativeRecognizerReady
              ? () => createNativeRecognizerEngine()
              : createFallbackProductionEngine,
          })
        : null,
    [nativeRecognizerReady, permissionState, practicing]
  );

  useEffect(() => {
    if (!practicing || !engine) return;
    setMatched(false);
    const unsub = engine.subscribe((evt) => {
      if (evt.type === 'locked' && evt.word === wordId) {
        setMatched(true);
      }
    });
    return () => unsub();
  }, [engine, practicing, wordId]);

  const handleSaveToCards = useCallback(() => {
    const topic = GROUP_LABELS[currentWord.group] || 'Cơ bản';
    createCard({ content: currentWord.vi, topic });
    setSaveToast(true);
    if (saveToastTimerRef.current) {
      clearTimeout(saveToastTimerRef.current);
    }
    saveToastTimerRef.current = setTimeout(() => {
      saveToastTimerRef.current = null;
      setSaveToast(false);
    }, 2500);
  }, [currentWord, createCard]);

  const handleReplayGesture = () => {
    setIsSimulatingAnim(true);
    triggerVisualPulse();
  };

  return (
    <SafeAreaView edges={['top', 'bottom']} style={[styles.root, { backgroundColor: highContrast ? theme.colors.bg : '#F5F8FA' }]}>
      {/* Top Header thanh thoát, không che khuất Status Bar */}
      <View
        style={[
          styles.topBar,
          {
            backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
            borderBottomColor: highContrast ? theme.colors.border : '#E2E8F0',
          },
        ]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={VI_STRINGS.dictionary.backToList}
          onPress={() => router.back()}
          hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
          style={({ pressed }) => [
            styles.backBtn,
            {
              backgroundColor: highContrast ? theme.colors.bg : '#F1F5F9',
              opacity: pressed ? 0.7 : 1,
            },
          ]}
        >
          <Ionicons name="arrow-back" size={20} color={theme.colors.text} />
          <AppText variant="caption" weight="600" color={theme.colors.text}>
            {VI_STRINGS.dictionary.backToList}
          </AppText>
        </Pressable>

        <AppText variant="title" weight="700" color={theme.colors.text} numberOfLines={1} style={styles.topBarTitle}>
          {VI_STRINGS.dictionary.detailTitle}
        </AppText>

        <View style={styles.topBarSpacer} />
      </View>

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.scrollContent}
      >
        {/* Banner Từ vựng: Hàng trên tên từ + Loa, Hàng dưới nhóm & Lưu thẻ */}
        <View
          style={[
            styles.bannerCard,
            {
              backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
              borderColor: highContrast ? theme.colors.border : 'rgba(226, 232, 240, 0.9)',
            },
          ]}
        >
          <View style={styles.wordTitleRow}>
            <AppText variant="display" weight="700" color={theme.colors.text} style={{ flex: 1 }}>
              {currentWord.vi}
            </AppText>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={VI_STRINGS.dictionary.speakWordButton}
              onPress={() => speakVietnamese(currentWord.vi, { rate: isSlowMotion ? 0.7 : speechRate })}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              style={({ pressed }) => [
                styles.speakerBtn,
                {
                  backgroundColor: highContrast ? theme.colors.bg : '#EDF6FB',
                  borderColor: highContrast ? theme.colors.border : '#B8D9EC',
                  opacity: pressed ? 0.7 : 1,
                },
              ]}
            >
              <Ionicons name="volume-high" size={22} color={theme.colors.primary} />
            </Pressable>
          </View>

          <View style={styles.bannerFooterRow}>
            <View style={styles.badgeRow}>
              <View
                style={[
                  styles.tagPill,
                  { backgroundColor: highContrast ? theme.colors.bg : '#EDF6FB' },
                ]}
              >
                <AppText variant="caption" weight="600" color={theme.colors.primary}>
                  {GROUP_LABELS[currentWord.group] || currentWord.group}
                </AppText>
              </View>
            </View>

            {/* Nút lưu vào thẻ câu cá nhân */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={VI_STRINGS.dictionary.saveToCardsButton}
              onPress={handleSaveToCards}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              style={({ pressed }) => [
                styles.bookmarkBtn,
                {
                  backgroundColor: highContrast ? theme.colors.bg : '#F5F8FA',
                  borderColor: highContrast ? theme.colors.border : '#E2E8F0',
                  opacity: pressed ? 0.7 : 1,
                },
              ]}
            >
              <Ionicons name="bookmark-outline" size={16} color={theme.colors.primary} />
              <AppText variant="caption" weight="600" color={theme.colors.primary}>
                {VI_STRINGS.dictionary.saveToCardsButton}
              </AppText>
            </Pressable>
          </View>

          {saveToast ? (
            <View
              style={[
                styles.saveToastBox,
                { backgroundColor: highContrast ? theme.colors.bg : '#DCFCE7' },
              ]}
            >
              <Ionicons name="checkmark-circle" size={16} color={theme.colors.success} />
              <AppText variant="caption" weight="600" color={theme.colors.success}>
                {VI_STRINGS.dictionary.saveToCardsSuccess}
              </AppText>
            </View>
          ) : null}
        </View>

        {/* Khối Minh họa cử chỉ thị giác */}
        <View
          style={[
            styles.visualCard,
            {
              backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
              borderColor: highContrast ? theme.colors.border : 'rgba(226, 232, 240, 0.8)',
            },
          ]}
        >
          <View style={styles.cardHeaderRow}>
            <View style={[styles.cardHeaderLeft, { flex: 1 }]}>
              <View
                style={[
                  styles.headerIconCircle,
                  { backgroundColor: highContrast ? theme.colors.bg : '#EDF6FB' },
                ]}
              >
                <Ionicons name="eye-outline" size={16} color={theme.colors.primary} />
              </View>
              <AppText variant="subhead" weight="700" color={theme.colors.text} style={{ flexShrink: 1 }}>
                {VI_STRINGS.dictionary.videoSectionTitle}
              </AppText>
            </View>

            <View
              style={[
                styles.viewBadge,
                { backgroundColor: highContrast ? theme.colors.bg : '#F1F5F9' },
              ]}
            >
              <AppText variant="caption" weight="600" color={theme.colors.textMuted} numberOfLines={1}>
                {hasOfflineVideo ? (isSlowMotion ? 'Video chậm 0.5x' : 'Video mẫu') : 'Nhịp gợi ý'}
              </AppText>
            </View>
          </View>

          {/* Video mẫu ký hiệu thực tế (offline) hoặc khung nhịp gợi ý nếu chưa có clip */}
          <View style={styles.gestureDisplayArea}>
            {hasOfflineVideo ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={
                  videoState === 'ended'
                    ? 'Xem lại video mẫu'
                    : videoState === 'playing'
                      ? 'Tạm dừng video mẫu'
                      : 'Tiếp tục phát video mẫu'
                }
                testID="word-detail-video-box"
                onPress={handleVideoPrimaryAction}
                style={[
                  styles.videoFrameBox,
                  {
                    backgroundColor: '#0F172A',
                    borderColor: highContrast ? theme.colors.primary : '#CBD5E1',
                  },
                ]}
              >
                <SignVideoPlayer
                  wordId={rawWordId}
                  paused={videoState !== 'playing'}
                  slowMotion={isSlowMotion}
                  replayToken={videoReplayToken}
                  onCompleted={handleVideoCompleted}
                  style={styles.videoSurface}
                />
                {videoState === 'ended' ? (
                  <View
                    testID="word-detail-video-replay-overlay"
                    style={styles.videoEndedOverlay}
                    pointerEvents="none"
                  >
                    <View
                      style={[
                        styles.videoReplayPill,
                        {
                          backgroundColor: highContrast ? '#FFD600' : theme.colors.primary,
                        },
                      ]}
                    >
                      <Ionicons
                        name="refresh"
                        size={20}
                        color={highContrast ? '#000000' : theme.colors.onPrimary}
                      />
                      <AppText
                        variant="body"
                        weight="700"
                        color={highContrast ? '#000000' : theme.colors.onPrimary}
                      >
                        Xem lại
                      </AppText>
                    </View>
                  </View>
                ) : null}
                <View style={styles.videoOverlayCaption} pointerEvents="none">
                  <AppText variant="caption" weight="600" color="#FFFFFF">
                    {videoState === 'playing'
                      ? isSlowMotion
                        ? 'Đang phát chậm 0.5x'
                        : 'Đang phát mẫu'
                      : videoState === 'ended'
                        ? 'Đã phát xong · Chạm để xem lại'
                        : 'Đang tạm dừng · Chạm để phát tiếp'}
                  </AppText>
                </View>
              </Pressable>
            ) : (
              <View
                style={[
                  styles.gestureGraphicBox,
                  {
                    backgroundColor: highContrast ? theme.colors.bg : '#F5F8FA',
                    borderColor: highContrast ? theme.colors.border : '#E2E8F0',
                  },
                ]}
              >
                <Animated.View
                  style={[
                    styles.handIconRing,
                    {
                      transform: [{ scale: pulseAnim }],
                      borderColor: isSimulatingAnim ? theme.colors.primary : theme.colors.border,
                      backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
                    },
                  ]}
                >
                  <Ionicons
                    name="hand-left"
                    size={52}
                    color={isSimulatingAnim ? theme.colors.primary : theme.colors.textMuted}
                  />
                </Animated.View>

                <View style={styles.gestureMetaBox}>
                  <AppText variant="body" weight="700" color={theme.colors.text} style={{ textAlign: 'center' }}>
                    Ký hiệu: {currentWord.vi}
                  </AppText>
                  <AppText
                    variant="caption"
                    color={theme.colors.textMuted}
                    style={{ marginTop: 4, lineHeight: 18, textAlign: 'center' }}
                  >
                    {currentDetail.handshape}
                  </AppText>
                </View>
              </View>
            )}
          </View>

          {/* Điều khiển tốc độ và phát lại */}
          <View style={styles.playbackControlsRow}>
            <View style={styles.speedToggleGroup}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={VI_STRINGS.dictionary.speedNormal}
                onPress={() => handleSelectSpeed(false)}
                style={[
                  styles.speedBtn,
                  {
                    backgroundColor: highContrast ? theme.colors.bg : '#F5F8FA',
                    borderColor: highContrast ? theme.colors.border : '#E2E8F0',
                  },
                  !isSlowMotion && {
                    backgroundColor: theme.colors.primary,
                    borderColor: theme.colors.primary,
                  },
                ]}
              >
                <AppText
                  variant="caption"
                  weight="600"
                  color={!isSlowMotion ? theme.colors.onPrimary : theme.colors.text}
                >
                  {VI_STRINGS.dictionary.speedNormal}
                </AppText>
              </Pressable>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel={VI_STRINGS.dictionary.speedSlow}
                onPress={() => handleSelectSpeed(true)}
                style={[
                  styles.speedBtn,
                  {
                    backgroundColor: highContrast ? theme.colors.bg : '#F5F8FA',
                    borderColor: highContrast ? theme.colors.border : '#E2E8F0',
                  },
                  isSlowMotion && {
                    backgroundColor: theme.colors.primary,
                    borderColor: theme.colors.primary,
                  },
                ]}
              >
                <AppText
                  variant="caption"
                  weight="600"
                  color={isSlowMotion ? theme.colors.onPrimary : theme.colors.text}
                >
                  {VI_STRINGS.dictionary.speedSlow}
                </AppText>
              </Pressable>
            </View>

            <Pressable
              accessibilityRole="button"
              testID="word-detail-playback-btn"
              accessibilityLabel={
                hasOfflineVideo
                  ? videoState === 'ended'
                    ? 'Xem lại video'
                    : videoState === 'playing'
                      ? 'Tạm dừng video'
                      : 'Phát tiếp video'
                  : VI_STRINGS.dictionary.replayButton
              }
              onPress={() => {
                if (hasOfflineVideo) {
                  handleVideoPrimaryAction();
                } else {
                  handleReplayGesture();
                }
              }}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              style={({ pressed }) => [
                styles.replayBtn,
                {
                  backgroundColor:
                    hasOfflineVideo && videoState === 'ended'
                      ? theme.colors.primary
                      : highContrast
                        ? theme.colors.bg
                        : '#F1F5F9',
                  borderColor: highContrast ? theme.colors.border : 'transparent',
                  borderWidth: highContrast ? 1 : 0,
                  opacity: pressed ? 0.7 : 1,
                },
              ]}
            >
              <Ionicons
                name={
                  hasOfflineVideo
                    ? videoState === 'ended'
                      ? 'refresh'
                      : videoState === 'playing'
                        ? 'pause'
                        : 'play'
                    : 'refresh'
                }
                size={16}
                color={
                  hasOfflineVideo && videoState === 'ended'
                    ? theme.colors.onPrimary
                    : theme.colors.text
                }
              />
              <AppText
                variant="caption"
                weight="600"
                color={
                  hasOfflineVideo && videoState === 'ended'
                    ? theme.colors.onPrimary
                    : theme.colors.text
                }
              >
                {hasOfflineVideo
                  ? videoState === 'ended'
                    ? 'Xem lại'
                    : videoState === 'playing'
                      ? 'Tạm dừng'
                      : 'Phát tiếp'
                  : VI_STRINGS.dictionary.replayButton}
              </AppText>
            </Pressable>
          </View>
        </View>

        {/* 4 Thành phần ký hiệu phân tách trực quan */}
        <View style={styles.componentsSectionWrapper}>
          <View style={styles.componentsSectionHeader}>
            <Ionicons name="layers-outline" size={18} color={theme.colors.primary} />
            <AppText variant="subhead" weight="700" color={theme.colors.text}>
              {VI_STRINGS.dictionary.componentsTitle}
            </AppText>
          </View>

          <View style={styles.componentsCardGrid}>
            {/* 1. Hình dáng bàn tay */}
            <View
              style={[
                styles.componentBox,
                {
                  backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
                  borderColor: highContrast ? theme.colors.border : 'rgba(226, 232, 240, 0.8)',
                },
              ]}
            >
              <View style={styles.componentBoxHeader}>
                <View style={styles.compHeaderLeft}>
                  <View
                    style={[
                      styles.compNumberBadge,
                      { backgroundColor: highContrast ? theme.colors.bg : '#EDF6FB' },
                    ]}
                  >
                    <AppText variant="caption" weight="700" color={theme.colors.primary}>
                      1
                    </AppText>
                  </View>
                  <AppText variant="body" weight="700" color={theme.colors.text}>
                    {VI_STRINGS.dictionary.handshapeLabel}
                  </AppText>
                </View>
              </View>
              <AppText variant="body" color={theme.colors.text} style={styles.compDescText}>
                {currentDetail.handshape}
              </AppText>
            </View>

            {/* 2. Vị trí thực hiện */}
            <View
              style={[
                styles.componentBox,
                {
                  backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
                  borderColor: highContrast ? theme.colors.border : 'rgba(226, 232, 240, 0.8)',
                },
              ]}
            >
              <View style={styles.componentBoxHeader}>
                <View style={styles.compHeaderLeft}>
                  <View
                    style={[
                      styles.compNumberBadge,
                      { backgroundColor: highContrast ? theme.colors.bg : '#F0FDF4' },
                    ]}
                  >
                    <AppText variant="caption" weight="700" color={theme.colors.success}>
                      2
                    </AppText>
                  </View>
                  <AppText variant="body" weight="700" color={theme.colors.text}>
                    {VI_STRINGS.dictionary.locationLabel}
                  </AppText>
                </View>
              </View>
              <AppText variant="body" color={theme.colors.text} style={styles.compDescText}>
                {currentDetail.location}
              </AppText>
            </View>

            {/* 3. Chuyển động & Hướng */}
            <View
              style={[
                styles.componentBox,
                {
                  backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
                  borderColor: highContrast ? theme.colors.border : 'rgba(226, 232, 240, 0.8)',
                },
              ]}
            >
              <View style={styles.componentBoxHeader}>
                <View style={styles.compHeaderLeft}>
                  <View
                    style={[
                      styles.compNumberBadge,
                      { backgroundColor: highContrast ? theme.colors.bg : '#FFFBEB' },
                    ]}
                  >
                    <AppText variant="caption" weight="700" color="#D97706">
                      3
                    </AppText>
                  </View>
                  <AppText variant="body" weight="700" color={theme.colors.text}>
                    {VI_STRINGS.dictionary.movementLabel}
                  </AppText>
                </View>
              </View>
              <AppText variant="body" color={theme.colors.text} style={styles.compDescText}>
                {currentDetail.movement}
              </AppText>
            </View>

            {/* 4. Biểu cảm khuôn mặt */}
            <View
              style={[
                styles.componentBox,
                {
                  backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
                  borderColor: highContrast ? theme.colors.border : 'rgba(226, 232, 240, 0.8)',
                },
              ]}
            >
              <View style={styles.componentBoxHeader}>
                <View style={styles.compHeaderLeft}>
                  <View
                    style={[
                      styles.compNumberBadge,
                      { backgroundColor: highContrast ? theme.colors.bg : '#FAF5FF' },
                    ]}
                  >
                    <AppText variant="caption" weight="700" color="#9333EA">
                      4
                    </AppText>
                  </View>
                  <AppText variant="body" weight="700" color={theme.colors.text}>
                    {VI_STRINGS.dictionary.facialLabel}
                  </AppText>
                </View>
              </View>
              <AppText variant="body" color={theme.colors.text} style={styles.compDescText}>
                {currentDetail.facial}
              </AppText>
            </View>
          </View>
        </View>

        {/* Ngữ cảnh giao tiếp & Ghi chú thực tế */}
        <View
          style={[
            styles.exampleCard,
            {
              backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
              borderColor: highContrast ? theme.colors.border : 'rgba(226, 232, 240, 0.8)',
            },
          ]}
        >
          <View style={styles.cardHeaderRow}>
            <View style={styles.cardHeaderLeft}>
              <View
                style={[
                  styles.headerIconCircle,
                  { backgroundColor: highContrast ? theme.colors.bg : '#EDF6FB' },
                ]}
              >
                <Ionicons name="chatbubble-ellipses-outline" size={16} color={theme.colors.primary} />
              </View>
              <AppText variant="subhead" weight="700" color={theme.colors.text}>
                {VI_STRINGS.dictionary.exampleTitle}
              </AppText>
            </View>
          </View>

          <View
            style={[
              styles.exampleContentBox,
              {
                backgroundColor: highContrast ? theme.colors.bg : '#F5F8FA',
                borderColor: highContrast ? theme.colors.border : '#E2E8F0',
              },
            ]}
          >
            <AppText
              variant="body"
              weight="500"
              color={theme.colors.text}
              style={styles.exampleSentenceText}
            >
              "{currentDetail.exampleSentence}"
            </AppText>

            <Pressable
              accessibilityRole="button"
              onPress={() => speakVietnamese(currentDetail.exampleSentence, { rate: speechRate })}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              style={({ pressed }) => [
                styles.listenExampleBtn,
                {
                  backgroundColor: highContrast ? theme.colors.surface : '#EDF6FB',
                  borderColor: highContrast ? theme.colors.border : '#B8D9EC',
                  opacity: pressed ? 0.7 : 1,
                },
              ]}
            >
              <Ionicons name="volume-medium-outline" size={16} color={theme.colors.primary} />
              <AppText variant="caption" weight="600" color={theme.colors.primary}>
                Nghe câu ví dụ
              </AppText>
            </Pressable>
          </View>
        </View>

        {/* Khối Ghi chú học viên */}
        <View
          style={[
            styles.notesCard,
            {
              backgroundColor: highContrast ? theme.colors.surface : '#FFFBEB',
              borderColor: highContrast ? theme.colors.border : '#FEF3C7',
            },
          ]}
        >
          <View style={styles.cardHeaderLeft}>
            <Ionicons
              name="bulb-outline"
              size={18}
              color={highContrast ? theme.colors.warning : '#D97706'}
            />
            <AppText
              variant="caption"
              weight="700"
              color={highContrast ? theme.colors.warning : '#B45309'}
            >
              {VI_STRINGS.dictionary.learnerNotesTitle}
            </AppText>
          </View>
          <AppText
            variant="caption"
            color={highContrast ? theme.colors.text : '#92400E'}
            style={{ lineHeight: 20 }}
          >
            {currentDetail.notes}
          </AppText>
        </View>

        {/* Nút hành động chính: Bật Camera tập ký hiệu */}
        {isCameraSupportedWord ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              practicing
                ? VI_STRINGS.dictionary.stopPracticeButton
                : VI_STRINGS.dictionary.practiceButton
            }
            onPress={() => setPracticing(!practicing)}
            style={({ pressed }) => [
              styles.practiceMainBtn,
              {
                backgroundColor: practicing ? theme.colors.danger : theme.colors.primary,
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <Ionicons
              name={practicing ? 'stop-circle-outline' : 'videocam-outline'}
              size={20}
              color={theme.colors.onPrimary}
            />
            <AppText variant="subhead" weight="700" color={theme.colors.onPrimary}>
              {practicing
                ? VI_STRINGS.dictionary.stopPracticeButton
                : VI_STRINGS.dictionary.practiceButton}
            </AppText>
          </Pressable>
        ) : (
          <View
            testID="word-detail-upcoming-camera-box"
            style={[
              styles.upcomingCameraBox,
              {
                backgroundColor: highContrast ? theme.colors.surface : '#EDF6FB',
                borderColor: highContrast ? theme.colors.border : '#B8D9EC',
              },
            ]}
          >
            <Ionicons name="sparkles-outline" size={18} color={theme.colors.primary} />
            <AppText variant="caption" weight="600" color={theme.colors.primary} style={{ flex: 1 }}>
              Tập thử bằng Camera cho từ này sẽ tự mở khóa ngay khi nạp mô hình AI 55 từ Miền Nam sau khi train xong.
            </AppText>
          </View>
        )}

        {/* Khung camera khi bật chế độ tập thử */}
        {practicing ? (
          <View
            style={[
              styles.practiceContainer,
              {
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <View style={styles.practiceStatusBox}>
              <Ionicons name="videocam-outline" size={16} color={theme.colors.primary} />
              <AppText variant="caption" weight="600" color={theme.colors.primary}>
                {VI_STRINGS.dictionary.practiceTargetPrefix} {currentWord.vi}
              </AppText>
            </View>

            {permissionState !== 'granted' ? (
              <CameraPermissionCard
                testID="practice-permission-disclosure"
                permissionState={permissionState}
                requesting={requestingPerm}
                onRequestPermission={() => {
                  void handleRequestPracticeCamera();
                }}
                onOpenSettings={() => {
                  void openSystemAppSettings();
                }}
                onRecheck={() => {
                  void checkCameraPermission();
                }}
              />
            ) : engine ? (
              <>
                {matched ? (
                  <View
                    style={[
                      styles.matchedBanner,
                      {
                        backgroundColor: highContrast ? theme.colors.bg : '#DCFCE7',
                      },
                    ]}
                  >
                    <Ionicons
                      name="checkmark-circle-outline"
                      size={18}
                      color={theme.colors.success}
                    />
                    <AppText variant="caption" weight="600" color={theme.colors.success}>
                      {VI_STRINGS.dictionary.practiceMatched}
                    </AppText>
                  </View>
                ) : null}

                <View style={styles.cameraBox}>
                  <SignCameraScreen
                    engine={engine}
                    active={practicing}
                    facing={practiceFacing}
                    stageMinHeight={320}
                    highContrast={highContrast}
                    facingLabel={
                      practiceFacing === 'front'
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
                    onToggleFacing={() =>
                      setPracticeFacing((prev) => (prev === 'front' ? 'back' : 'front'))
                    }
                    onPressMockBadge={() => setDevPanelOpen((prev) => !prev)}
                    modelPendingLabel={VI_STRINGS.camera.modelPendingBanner}
                    renderCameraPreview={({ facing: previewFacing }) => (
                      <LiveCameraPreview facing={previewFacing} active={practicing} />
                    )}
                    renderDebugPanel={
                      typeof __DEV__ !== 'undefined' && __DEV__ === true && devPanelOpen
                        ? renderDevPanel
                        : undefined
                    }
                  />
                </View>
              </>
            ) : null}
          </View>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    minHeight: 56,
    borderBottomWidth: 1,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 6,
    elevation: 3,
  },
  backBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 24,
  },
  topBarTitle: {
    flex: 1,
    textAlign: 'center',
    letterSpacing: -0.2,
  },
  topBarSpacer: {
    width: 60,
  },
  scrollContent: {
    padding: 16,
    gap: 16,
    paddingBottom: 40,
  },
  bannerCard: {
    borderWidth: 1,
    borderRadius: 20,
    padding: 18,
    gap: 12,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.05,
    shadowRadius: 12,
    elevation: 3,
  },
  bannerFooterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
  },
  wordTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  speakerBtn: {
    width: 48,
    height: 48,
    borderRadius: 24,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  tagPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
  },
  bookmarkBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 16,
    borderWidth: 1,
  },
  saveToastBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#86EFAC',
  },
  visualCard: {
    borderWidth: 1,
    borderRadius: 20,
    padding: 16,
    gap: 14,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.04,
    shadowRadius: 10,
    elevation: 2,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  cardHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  headerIconCircle: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  viewBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  gestureDisplayArea: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  gestureGraphicBox: {
    width: '100%',
    minHeight: 180,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
  },
  handIconRing: {
    width: 90,
    height: 90,
    borderRadius: 45,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 10,
  },
  gestureMetaBox: {
    alignItems: 'center',
    maxWidth: '92%',
  },
  playbackControlsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  speedToggleGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  speedBtn: {
    minHeight: 48,
    justifyContent: 'center',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#D5E1EA',
    backgroundColor: '#F5F8FA',
  },
  replayBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 12,
  },
  componentsSectionWrapper: {
    gap: 10,
  },
  componentsSectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 4,
  },
  componentsCardGrid: {
    gap: 10,
  },
  componentBox: {
    borderWidth: 1,
    borderRadius: 18,
    padding: 14,
    gap: 10,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.03,
    shadowRadius: 8,
    elevation: 2,
  },
  componentBoxHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  compHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  compNumberBadge: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  compDescText: {
    lineHeight: 22,
    paddingLeft: 30,
  },
  exampleCard: {
    borderWidth: 1,
    borderRadius: 20,
    padding: 16,
    gap: 12,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.04,
    shadowRadius: 10,
    elevation: 2,
  },
  exampleContentBox: {
    padding: 14,
    borderRadius: 14,
    borderWidth: 1,
    gap: 10,
  },
  exampleSentenceText: {
    fontSize: 16,
    lineHeight: 24,
    fontStyle: 'italic',
  },
  listenExampleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    minHeight: 48,
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
  },
  notesCard: {
    borderWidth: 1,
    borderRadius: 20,
    padding: 16,
    gap: 10,
  },
  practiceMainBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: 64,
    borderRadius: 16,
    paddingHorizontal: 16,
  },
  practiceContainer: {
    borderWidth: 1,
    borderRadius: 20,
    padding: 16,
    gap: 12,
  },
  practiceStatusBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  matchedBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
  },
  cameraBox: {
    minHeight: 360,
    borderRadius: 18,
    overflow: 'hidden',
  },
  videoFrameBox: {
    width: '100%',
    height: 240,
    borderRadius: 16,
    borderWidth: 1,
    overflow: 'hidden',
    position: 'relative',
  },
  videoSurface: {
    width: '100%',
    height: '100%',
  },
  videoEndedOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: 'rgba(15, 23, 42, 0.48)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  videoReplayPill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: 48,
    paddingHorizontal: 22,
    paddingVertical: 12,
    borderRadius: 999,
  },
  videoOverlayCaption: {
    position: 'absolute',
    left: 10,
    bottom: 10,
    backgroundColor: 'rgba(15, 23, 42, 0.72)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 10,
  },
  upcomingCameraBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
  },
});
