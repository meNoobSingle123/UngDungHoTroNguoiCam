import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Keyboard,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useKeepAwake } from 'expo-keep-awake';
import { Ionicons } from '@expo/vector-icons';
import { hapticLight, hapticSuccess } from '../../core/haptics/hapticFeedback.ts';
import { VI_STRINGS } from '../../core/i18n/vi.ts';
import { useSystemStore } from '../../core/store/systemStatus.ts';
import { LargeTextModal } from '../../core/theme/LargeTextModal.tsx';
import { AppText, useAppTheme } from '../../core/theme/ThemeProvider.tsx';
import { stopSpeaking } from '../../core/tts/speechService.ts';
import {
  openSystemAppSettings,
  requestMicrophonePermission,
} from '../camera/cameraPermissions.ts';
import {
  composeLiveTranscript,
  startContinuousVietnameseSpeech,
  stitchTranscriptSegment,
  stopContinuousVietnameseSpeech,
  subscribeSpeechToTextEvents,
} from './nativeSpeechToText.ts';

const OTHER_QUICK_REPLIES = ['Có', 'Không', 'Đợi một chút', 'Cảm ơn bạn', 'Bao nhiêu tiền?'] as const;
const RMS_BAR_WEIGHTS = [0.42, 0.75, 1.0, 0.72, 0.45] as const;

function ListeningKeepAwake(): null {
  useKeepAwake();
  return null;
}

function formatListeningDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function countTranscriptWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

function useSmartModalKeyboardPadding(): {
  keyboardInset: number;
  effectiveBottomPad: number;
  onRootLayout: (e: { nativeEvent: { layout: { height: number } } }) => void;
} {
  const [keyboardInset, setKeyboardInset] = useState(0);
  const [layoutHeight, setLayoutHeight] = useState(0);
  const baseHeightRef = useRef(0);

  useEffect(() => {
    const showSub = Keyboard.addListener('keyboardDidShow', (e) => {
      setKeyboardInset(e.endCoordinates?.height ?? 0);
    });
    const hideSub = Keyboard.addListener('keyboardDidHide', () => {
      setKeyboardInset(0);
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  const onRootLayout = (e: { nativeEvent: { layout: { height: number } } }) => {
    const h = e.nativeEvent.layout.height;
    if (h <= 0) return;
    setLayoutHeight(h);
    if (keyboardInset === 0 && h > baseHeightRef.current) {
      baseHeightRef.current = h;
    }
  };

  // Prevent double bottom gap when Android OEM already resizes the Modal window
  const alreadyShrunkByOs =
    keyboardInset > 0 &&
    baseHeightRef.current > 0 &&
    layoutHeight > 0 &&
    baseHeightRef.current - layoutHeight > keyboardInset * 0.4;

  return {
    keyboardInset,
    effectiveBottomPad: alreadyShrunkByOs ? 0 : keyboardInset,
    onRootLayout,
  };
}

export interface TypeSpeechSheetProps {
  visible: boolean;
  onClose: () => void;
  onSubmit: (text: string) => void;
}

export function TypeSpeechSheet({
  visible,
  onClose,
  onSubmit,
}: TypeSpeechSheetProps): React.ReactElement | null {
  const theme = useAppTheme();
  const highContrast = theme.isHighContrast;
  const history = useSystemStore((s) => s.history);
  const addHistoryEntry = useSystemStore((s) => s.addHistoryEntry);

  const [typedText, setTypedText] = useState('');
  const [largePreviewText, setLargePreviewText] = useState<string | null>(null);
  const { keyboardInset, effectiveBottomPad, onRootLayout } = useSmartModalKeyboardPadding();

  // Recent unique phrases typed/spoken by 'me' (Speech Assistant AAC quick-reuse pattern)
  const recentPhrases = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (let i = history.length - 1; i >= 0 && list.length < 3; i -= 1) {
      const entry = history[i];
      if (entry.speaker === 'me' && entry.text.trim() && !seen.has(entry.text)) {
        seen.add(entry.text);
        list.push(entry.text);
      }
    }
    return list;
  }, [history]);

  if (!visible) return null;

  const handleClose = () => {
    Keyboard.dismiss();
    onClose();
  };

  const handleSpeak = () => {
    const trimmed = typedText.trim();
    if (!trimmed) return;
    Keyboard.dismiss();
    hapticLight();
    onSubmit(trimmed);
    setTypedText('');
    onClose();
  };

  const handleShowLarge = () => {
    Keyboard.dismiss();
    const trimmed = typedText.trim();
    if (!trimmed) return;
    hapticLight();
    addHistoryEntry('me', trimmed);
    setTypedText('');
    setLargePreviewText(trimmed);
  };

  const hasTypedText = typedText.trim().length > 0;
  const typeFontSize = Math.max(20, theme.fonts.conversation);

  return (
    <>
      <Modal
        visible={visible && !largePreviewText}
        transparent={false}
        animationType="slide"
        onRequestClose={handleClose}
      >
        <SafeAreaView
          edges={['top', 'bottom']}
          testID="type-speech-sheet"
          onLayout={onRootLayout}
          style={[
            styles.fullScreenRoot,
            { backgroundColor: highContrast ? theme.colors.bg : '#F5F8FA' },
          ]}
        >
          {/* Sticky top navigation bar */}
          <View
            style={[
              styles.fullHeader,
              {
                backgroundColor: theme.colors.bg,
                borderBottomColor: theme.colors.border,
              },
            ]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={VI_STRINGS.communicate.closeButton}
              testID="type-sheet-cancel-btn"
              onPress={handleClose}
              style={[
                styles.headerIconBtn,
                {
                  backgroundColor: theme.colors.surface,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <Ionicons name="close" size={22} color={theme.colors.text} />
            </Pressable>

            <AppText
              variant="subhead"
              weight="700"
              color={theme.colors.text}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.72}
              style={styles.fullHeaderTitle}
            >
              {VI_STRINGS.communicate.typeSheetTitle}
            </AppText>

            <View style={styles.headerRightGroup}>
              {keyboardInset > 0 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Ẩn bàn phím"
                  testID="type-sheet-hide-kb-btn"
                  onPress={() => Keyboard.dismiss()}
                  style={[
                    styles.headerPillBtn,
                    {
                      backgroundColor: theme.colors.surface,
                      borderColor: theme.colors.border,
                    },
                  ]}
                >
                  <Ionicons name="chevron-down" size={18} color={theme.colors.primary} />
                  <AppText
                    variant="caption"
                    weight="700"
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.7}
                    color={theme.colors.primary}
                  >
                    Ẩn phím
                  </AppText>
                </Pressable>
              ) : typedText.length > 0 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Xóa chữ đang nhập"
                  testID="type-sheet-clear-input-btn"
                  onPress={() => {
                    hapticLight();
                    setTypedText('');
                  }}
                  style={[
                    styles.headerPillBtn,
                    {
                      backgroundColor: theme.colors.surface,
                      borderColor: theme.colors.border,
                    },
                  ]}
                >
                  <Ionicons name="trash-outline" size={17} color={theme.colors.danger} />
                  <AppText
                    variant="caption"
                    weight="700"
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.7}
                    color={theme.colors.danger}
                  >
                    Xóa
                  </AppText>
                </Pressable>
              ) : (
                <View style={{ width: 44 }} />
              )}
            </View>
          </View>

          {/* Full-height large-font typing canvas */}
          <View style={styles.fullBody}>
            <View
              style={[
                styles.transcriptCard,
                {
                  backgroundColor: theme.colors.bg,
                  borderColor: hasTypedText ? theme.colors.primary : theme.colors.border,
                  borderWidth: hasTypedText ? 1.5 : 1,
                },
              ]}
            >
              <ScrollView
                style={{ flex: 1 }}
                contentContainerStyle={styles.transcriptScrollContent}
                keyboardShouldPersistTaps="handled"
                showsVerticalScrollIndicator
              >
                <TextInput
                  allowFontScaling={false}
                  autoFocus
                  testID="type-speech-input"
                  maxLength={1000}
                  multiline
                  scrollEnabled={false}
                  value={typedText}
                  onChangeText={setTypedText}
                  placeholder={VI_STRINGS.communicate.typePlaceholder}
                  placeholderTextColor={theme.colors.textMuted}
                  style={[
                    styles.fullTranscriptInput,
                    {
                      fontSize: typeFontSize,
                      lineHeight: Math.round(typeFontSize * 1.45),
                      color: theme.colors.text,
                    },
                  ]}
                />
              </ScrollView>

              <View style={[styles.transcriptMetaRow, { borderTopColor: theme.colors.border }]}>
                <AppText
                  variant="caption"
                  weight="600"
                  color={theme.colors.textMuted}
                  numberOfLines={1}
                  style={{ flex: 1 }}
                >
                  {hasTypedText
                    ? `${countTranscriptWords(typedText)} từ · ${typedText.length}/1000 ký tự`
                    : 'Gõ câu ngắn hoặc đoạn dài, rồi bấm Đọc hoặc Chữ lớn'}
                </AppText>
                {typedText.length > 0 && keyboardInset > 0 ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Xóa chữ đang nhập"
                    testID="type-sheet-clear-input-btn"
                    onPress={() => {
                      hapticLight();
                      setTypedText('');
                    }}
                    style={styles.clearInputBtn}
                  >
                    <Ionicons name="close-circle" size={18} color={theme.colors.textMuted} />
                    <AppText variant="caption" weight="700" color={theme.colors.textMuted}>
                      Xóa
                    </AppText>
                  </Pressable>
                ) : null}
              </View>
            </View>
          </View>

          {/* Keyboard-safe bottom dock */}
          <View
            style={[
              styles.bottomDock,
              {
                backgroundColor: theme.colors.bg,
                borderTopColor: theme.colors.border,
                paddingBottom: Math.max(12, effectiveBottomPad + 8),
              },
            ]}
          >
            {recentPhrases.length > 0 ? (
              <View style={{ gap: 4 }}>
                <AppText variant="caption" weight="600" color={theme.colors.textMuted} numberOfLines={1}>
                  Câu vừa dùng gần đây:
                </AppText>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.recentScroll}
                >
                  {recentPhrases.map((phrase, idx) => (
                    <Pressable
                      key={`${phrase}-${idx}`}
                      accessibilityRole="button"
                      accessibilityLabel={`Điền lại câu: ${phrase}`}
                      testID={`recent-phrase-chip-${idx}`}
                      onPress={() => {
                        hapticLight();
                        setTypedText(phrase);
                      }}
                      style={[
                        styles.recentChip,
                        {
                          backgroundColor: highContrast ? theme.colors.surface : '#F1F5F9',
                          borderColor: highContrast ? theme.colors.border : '#E2E8F0',
                        },
                      ]}
                    >
                      <AppText variant="caption" weight="600" color={theme.colors.text} numberOfLines={1}>
                        {phrase}
                      </AppText>
                    </Pressable>
                  ))}
                </ScrollView>
              </View>
            ) : null}

            <View style={styles.sheetBtnRow}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Hiện chữ lớn"
                testID="type-sheet-show-large-btn"
                disabled={!hasTypedText}
                onPress={handleShowLarge}
                style={({ pressed }) => [
                  styles.dockActionBtn,
                  {
                    borderColor: theme.colors.primary,
                    borderWidth: 1.5,
                    backgroundColor: highContrast ? theme.colors.surface : '#EDF6FB',
                    opacity: hasTypedText ? (pressed ? 0.85 : 1) : 0.4,
                  },
                ]}
              >
                <Ionicons name="expand-outline" size={20} color={theme.colors.primary} />
                <AppText
                  variant="body"
                  weight="700"
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.68}
                  color={theme.colors.primary}
                >
                  Chữ lớn
                </AppText>
              </Pressable>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel={VI_STRINGS.communicate.speakButton}
                testID="type-sheet-submit-btn"
                disabled={!hasTypedText}
                onPress={handleSpeak}
                style={({ pressed }) => [
                  styles.dockActionBtn,
                  {
                    flex: 1,
                    backgroundColor: hasTypedText ? theme.colors.primary : theme.colors.surface,
                    borderColor: hasTypedText ? theme.colors.primary : theme.colors.border,
                    borderWidth: 1,
                    opacity: hasTypedText ? (pressed ? 0.88 : 1) : 0.55,
                  },
                ]}
              >
                <Ionicons
                  name="volume-high"
                  size={22}
                  color={hasTypedText ? theme.colors.onPrimary : theme.colors.textMuted}
                />
                <AppText
                  variant="body"
                  weight="700"
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.68}
                  color={hasTypedText ? theme.colors.onPrimary : theme.colors.textMuted}
                >
                  {VI_STRINGS.communicate.speakButton}
                </AppText>
              </Pressable>
            </View>
          </View>
        </SafeAreaView>
      </Modal>

      <LargeTextModal
        visible={!!largePreviewText}
        text={largePreviewText ?? ''}
        badgeLabel="Tôi"
        onClose={() => {
          setLargePreviewText(null);
          onClose();
        }}
      />
    </>
  );
}

export interface OtherSpeechSheetProps {
  visible: boolean;
  onClose: () => void;
  onSubmit: (text: string) => void;
}

export function OtherSpeechSheet({
  visible,
  onClose,
  onSubmit,
}: OtherSpeechSheetProps): React.ReactElement | null {
  const theme = useAppTheme();
  const highContrast = theme.isHighContrast;
  const [otherText, setOtherText] = useState('');
  const [partialText, setPartialText] = useState('');
  const [isListening, setIsListening] = useState(false);
  const [isStartingMic, setIsStartingMic] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [speechError, setSpeechError] = useState<string | null>(null);
  const [micPermBlocked, setMicPermBlocked] = useState(false);
  const [isFlipped180, setIsFlipped180] = useState(false);
  const { keyboardInset, effectiveBottomPad, onRootLayout } = useSmartModalKeyboardPadding();

  const scrollRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);
  const otherTextRef = useRef(otherText);
  const partialTextRef = useRef(partialText);
  otherTextRef.current = otherText;
  partialTextRef.current = partialText;

  // Subscribe to native continuous Vietnamese speech-to-text events while modal is open
  useEffect(() => {
    if (!visible) {
      void stopContinuousVietnameseSpeech();
      setIsListening(false);
      setIsStartingMic(false);
      setPartialText('');
      setAudioLevel(0);
      setElapsedSec(0);
      setSpeechError(null);
      setMicPermBlocked(false);
      setIsFlipped180(false);
      return;
    }

    const unsubscribe = subscribeSpeechToTextEvents((event) => {
      if (event.type === 'state') {
        const active = event.code === 'listening';
        setIsListening(active);
        setIsStartingMic(false);
        if (!active) {
          setAudioLevel(0);
        }
      } else if (event.type === 'partial') {
        setPartialText(event.text);
        setSpeechError(null);
      } else if (event.type === 'final') {
        setOtherText((prev) => stitchTranscriptSegment(prev, event.text));
        setPartialText('');
        setSpeechError(null);
      } else if (event.type === 'rms') {
        setAudioLevel(event.rms);
      } else if (event.type === 'error') {
        setIsListening(false);
        setIsStartingMic(false);
        setAudioLevel(0);
        setSpeechError(event.text);
        if (event.code === 'permission') {
          setMicPermBlocked(true);
        }
      }
    });

    return () => {
      unsubscribe();
      void stopContinuousVietnameseSpeech();
    };
  }, [visible]);

  // Track elapsed speaking seconds while listening so deaf users see active duration
  useEffect(() => {
    if (!visible || !isListening) {
      setElapsedSec(0);
      return;
    }
    const timer = setInterval(() => {
      setElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [visible, isListening]);

  if (!visible) return null;

  const liveCombinedText = composeLiveTranscript(otherText, partialText);
  const wordCount = countTranscriptWords(liveCombinedText);
  const hasAnyText = liveCombinedText.trim().length > 0;
  const transcriptFontSize = Math.max(20, theme.fonts.conversation);
  const showWelcomeBanner = !isListening && liveCombinedText.length < 100;
  const showQuickReplies = !isListening && keyboardInset === 0;

  const stopMicAndFlushPartial = () => {
    const pendingPartial = partialTextRef.current.trim();
    if (pendingPartial) {
      setOtherText((prev) => stitchTranscriptSegment(prev, pendingPartial));
      setPartialText('');
    }
    setIsListening(false);
    setIsStartingMic(false);
    setAudioLevel(0);
    void stopContinuousVietnameseSpeech();
  };

  const handleToggleMicrophone = async () => {
    hapticLight();
    if (isListening || isStartingMic) {
      stopMicAndFlushPartial();
      return;
    }

    Keyboard.dismiss();
    stopSpeaking();
    setSpeechError(null);
    setMicPermBlocked(false);
    setIsStartingMic(true);

    try {
      const perm = await requestMicrophonePermission();
      if (perm !== 'granted') {
        setIsStartingMic(false);
        setMicPermBlocked(perm === 'never_ask_again');
        setSpeechError(
          perm === 'never_ask_again'
            ? 'Quyền Micro đang bị tắt trong Cài đặt máy. Mở Cài đặt để bật lại hoặc gõ trực tiếp bên dưới.'
            : 'Chưa cấp quyền Micro. Bạn có thể bấm lại để cho phép hoặc gõ trực tiếp bên dưới.'
        );
        return;
      }

      await startContinuousVietnameseSpeech({ locale: 'vi-VN', preferOffline: false });
      setIsListening(true);
      setIsStartingMic(false);
    } catch (err) {
      setIsListening(false);
      setIsStartingMic(false);
      setAudioLevel(0);
      setSpeechError(
        err instanceof Error && err.message
          ? err.message
          : VI_STRINGS.communicate.otherSpeakOfflineHint
      );
    }
  };

  const handleClose = () => {
    stopMicAndFlushPartial();
    Keyboard.dismiss();
    onClose();
  };

  const handleClear = () => {
    hapticLight();
    setOtherText('');
    setPartialText('');
    setSpeechError(null);
  };

  const handleSubmit = () => {
    const finalTranscript = composeLiveTranscript(otherTextRef.current, partialTextRef.current).trim();
    if (!finalTranscript) return;
    setIsListening(false);
    setIsStartingMic(false);
    setAudioLevel(0);
    setPartialText('');
    void stopContinuousVietnameseSpeech();
    Keyboard.dismiss();

    hapticSuccess();
    onSubmit(finalTranscript);
    setOtherText('');
    onClose();
  };

  const handleQuickOtherReply = (reply: string) => {
    stopMicAndFlushPartial();
    Keyboard.dismiss();
    hapticSuccess();
    onSubmit(reply);
    setOtherText('');
    onClose();
  };

  return (
    <Modal
      visible={visible}
      transparent={false}
      animationType="slide"
      onRequestClose={handleClose}
    >
      {isListening ? <ListeningKeepAwake /> : null}
      <SafeAreaView
        edges={['top', 'bottom']}
        testID="other-speech-sheet"
        onLayout={onRootLayout}
        style={[
          styles.fullScreenRoot,
          { backgroundColor: highContrast ? theme.colors.bg : '#F5F8FA' },
        ]}
      >
        {/* Sticky top navigation bar */}
        <View
          style={[
            styles.fullHeader,
            {
              backgroundColor: theme.colors.bg,
              borderBottomColor: theme.colors.border,
            },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={VI_STRINGS.communicate.closeButton}
            testID="other-sheet-cancel-btn"
            onPress={handleClose}
            style={[
              styles.headerIconBtn,
              {
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <Ionicons name="close" size={22} color={theme.colors.text} />
          </Pressable>

          <AppText
            variant="subhead"
            weight="700"
            color={theme.colors.text}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.72}
            style={styles.fullHeaderTitle}
          >
            {VI_STRINGS.communicate.otherSpeakTitle}
          </AppText>

          <View style={styles.headerRightGroup}>
            {keyboardInset > 0 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Ẩn bàn phím"
                testID="other-sheet-hide-kb-btn"
                onPress={() => Keyboard.dismiss()}
                style={[
                  styles.headerPillBtn,
                  {
                    backgroundColor: theme.colors.surface,
                    borderColor: theme.colors.border,
                  },
                ]}
              >
                <Ionicons name="chevron-down" size={18} color={theme.colors.primary} />
                <AppText
                  variant="caption"
                  weight="700"
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.7}
                  color={theme.colors.primary}
                >
                  Ẩn phím
                </AppText>
              </Pressable>
            ) : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={isFlipped180 ? 'Xoay màn hình về bình thường' : 'Lật 180 độ cho người đối diện'}
                testID="other-sheet-flip-btn"
                onPress={() => {
                  hapticLight();
                  setIsFlipped180((prev) => !prev);
                }}
                style={[
                  styles.headerPillBtn,
                  {
                    backgroundColor: isFlipped180 ? theme.colors.primary : theme.colors.surface,
                    borderColor: isFlipped180 ? theme.colors.primary : theme.colors.border,
                  },
                ]}
              >
                <Ionicons
                  name="swap-vertical"
                  size={18}
                  color={isFlipped180 ? theme.colors.onPrimary : theme.colors.text}
                />
                <AppText
                  variant="caption"
                  weight="700"
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.7}
                  color={isFlipped180 ? theme.colors.onPrimary : theme.colors.text}
                >
                  {isFlipped180 ? 'Lật về' : VI_STRINGS.communicate.flip180}
                </AppText>
              </Pressable>
            )}
          </View>
        </View>

        {/* Main full-height Live Transcribe & editable reading canvas */}
        <View
          testID="other-speech-canvas"
          style={[
            styles.fullBody,
            isFlipped180 ? { transform: [{ rotate: '180deg' }] } : null,
          ]}
        >
          {showWelcomeBanner ? (
            <View
              testID="other-person-welcome-banner"
              style={[
                styles.strangerBanner,
                {
                  backgroundColor: highContrast ? theme.colors.surface : '#EDF6FB',
                  borderColor: highContrast ? theme.colors.primary : '#B8D9EC',
                },
              ]}
            >
              <Ionicons name="hand-left-outline" size={22} color={theme.colors.primary} />
              <AppText variant="label" weight="700" color={theme.colors.text} style={{ flex: 1 }}>
                Tôi là người khiếm thính. Bạn vui lòng bấm micro để nói, chọn nhanh hoặc gõ câu trả lời giúp tôi nhé.
              </AppText>
            </View>
          ) : null}

          {/* Visual listening & live RMS loudness bar for deaf users */}
          {isListening || isStartingMic ? (
            <View
              testID="other-speech-listening-bar"
              style={[
                styles.listeningBar,
                {
                  backgroundColor: highContrast ? theme.colors.surface : '#FEF2F2',
                  borderColor: highContrast ? theme.colors.danger : '#FECACA',
                },
              ]}
            >
              <View style={styles.listeningLeft}>
                <View style={[styles.liveDot, { backgroundColor: theme.colors.danger }]} />
                <View style={{ flex: 1 }}>
                  <AppText variant="label" weight="700" color={theme.colors.danger}>
                    {isStartingMic
                      ? 'Đang bật micro...'
                      : `Đang nghe tiếng Việt · ${formatListeningDuration(elapsedSec)}`}
                  </AppText>
                  <AppText variant="caption" weight="500" color={theme.colors.textMuted}>
                    Nói tự nhiên, nghỉ giữa câu máy vẫn tự nối tiếp.
                  </AppText>
                </View>
              </View>

              <View testID="other-speech-rms-meter" style={styles.rmsMeter}>
                {RMS_BAR_WEIGHTS.map((weight, idx) => {
                  const level = isListening ? Math.max(0.12, audioLevel) : 0.12;
                  const barHeight = Math.round(6 + level * weight * 22);
                  return (
                    <View
                      key={idx}
                      style={[
                        styles.rmsBar,
                        {
                          height: barHeight,
                          backgroundColor: theme.colors.danger,
                        },
                      ]}
                    />
                  );
                })}
              </View>
            </View>
          ) : null}

          {/* Friendly inline fallback / permission banner */}
          {speechError ? (
            <View
              testID="other-speech-error-banner"
              style={[
                styles.errorBanner,
                {
                  backgroundColor: highContrast ? theme.colors.surface : '#FFFBEB',
                  borderColor: highContrast ? theme.colors.warning : '#FDE68A',
                },
              ]}
            >
              <Ionicons name="alert-circle-outline" size={20} color={theme.colors.warning} />
              <AppText variant="caption" weight="600" color={theme.colors.text} style={{ flex: 1 }}>
                {speechError}
              </AppText>
              {micPermBlocked ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={VI_STRINGS.settings.permOpenSettingsBtn}
                  testID="other-speech-open-settings-btn"
                  onPress={() => void openSystemAppSettings()}
                  style={[
                    styles.inlineActionBtn,
                    { backgroundColor: theme.colors.primary },
                  ]}
                >
                  <AppText variant="caption" weight="700" color={theme.colors.onPrimary}>
                    {VI_STRINGS.settings.permOpenSettingsBtn}
                  </AppText>
                </Pressable>
              ) : null}
            </View>
          ) : null}

          {/* Full-height scrollable large-font transcript & editor */}
          <View
            style={[
              styles.transcriptCard,
              {
                backgroundColor: theme.colors.bg,
                borderColor: isListening ? theme.colors.danger : theme.colors.border,
                borderWidth: isListening ? 2 : 1,
              },
            ]}
          >
            <ScrollView
              ref={scrollRef}
              style={{ flex: 1 }}
              contentContainerStyle={styles.transcriptScrollContent}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator
              onContentSizeChange={() => {
                if (isListening) {
                  scrollRef.current?.scrollToEnd({ animated: true });
                }
              }}
            >
              <TextInput
                allowFontScaling={false}
                testID="other-speech-input"
                editable={!isListening}
                maxLength={4000}
                multiline
                scrollEnabled={false}
                value={otherText}
                onChangeText={setOtherText}
                placeholder={VI_STRINGS.communicate.otherReplyPlaceholder}
                placeholderTextColor={theme.colors.textMuted}
                style={[
                  styles.fullTranscriptInput,
                  {
                    fontSize: transcriptFontSize,
                    lineHeight: Math.round(transcriptFontSize * 1.45),
                    color: theme.colors.text,
                  },
                ]}
              />

              {partialText.trim() ? (
                <View
                  testID="other-speech-partial-text"
                  style={[
                    styles.partialChip,
                    {
                      backgroundColor: highContrast ? theme.colors.surface : '#EDF6FB',
                      borderColor: theme.colors.primary,
                    },
                  ]}
                >
                  <AppText
                    variant="subhead"
                    weight="700"
                    color={theme.colors.primary}
                    style={{
                      fontSize: transcriptFontSize,
                      lineHeight: Math.round(transcriptFontSize * 1.4),
                    }}
                  >
                    {`… ${partialText.trim()}`}
                  </AppText>
                </View>
              ) : null}
            </ScrollView>

            {/* Footer inside reading card: word count + quick clear */}
            <View style={[styles.transcriptMetaRow, { borderTopColor: theme.colors.border }]}>
              <AppText
                variant="caption"
                weight="600"
                color={theme.colors.textMuted}
                numberOfLines={1}
                style={{ flex: 1 }}
              >
                {isListening
                  ? `${wordCount} từ · Bấm Dừng mic để sửa tay`
                  : hasAnyText
                    ? `${wordCount} từ · Chạm vào chữ để sửa nếu cần`
                    : 'Chữ nói dài sẽ tự động xuống dòng và cuộn mượt'}
              </AppText>
              {hasAnyText ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Xóa toàn bộ nội dung vừa nhập"
                  testID="other-speech-clear-btn"
                  onPress={handleClear}
                  style={styles.clearInputBtn}
                >
                  <Ionicons name="trash-outline" size={16} color={theme.colors.danger} />
                  <AppText variant="caption" weight="700" color={theme.colors.danger}>
                    {VI_STRINGS.communicate.clear}
                  </AppText>
                </Pressable>
              ) : null}
            </View>
          </View>
        </View>

        {/* Bottom action dock (keyboard-safe) */}
        <View
          style={[
            styles.bottomDock,
            {
              backgroundColor: theme.colors.bg,
              borderTopColor: theme.colors.border,
              paddingBottom: Math.max(12, effectiveBottomPad + 8),
            },
          ]}
        >
          {showQuickReplies ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.recentScroll}
            >
              {OTHER_QUICK_REPLIES.map((reply, idx) => (
                <Pressable
                  key={reply}
                  accessibilityRole="button"
                  accessibilityLabel={`Trả lời nhanh: ${reply}`}
                  testID={`other-quick-reply-${idx}`}
                  onPress={() => handleQuickOtherReply(reply)}
                  style={[
                    styles.otherQuickChip,
                    {
                      backgroundColor: highContrast ? theme.colors.surface : '#FEF3C7',
                      borderColor: highContrast ? theme.colors.warning : '#FCD34D',
                    },
                  ]}
                >
                  <AppText
                    variant="label"
                    weight="700"
                    color={highContrast ? theme.colors.warning : '#92400E'}
                  >
                    {reply}
                  </AppText>
                </Pressable>
              ))}
            </ScrollView>
          ) : null}

          <View style={styles.sheetBtnRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={isListening ? 'Dừng nghe micro' : 'Bật micro để nói tiếng Việt'}
              accessibilityState={{ busy: isStartingMic, selected: isListening }}
              testID="other-speech-mic-btn"
              onPress={() => void handleToggleMicrophone()}
              style={({ pressed }) => [
                styles.dockActionBtn,
                {
                  backgroundColor: isListening
                    ? theme.colors.danger
                    : highContrast
                      ? theme.colors.surface
                      : '#EDF6FB',
                  borderColor: isListening ? theme.colors.danger : theme.colors.primary,
                  borderWidth: 1.5,
                  opacity: pressed ? 0.88 : 1,
                },
              ]}
            >
              <Ionicons
                name={isListening ? 'stop-circle' : 'mic'}
                size={22}
                color={isListening ? theme.colors.onPrimary : theme.colors.primary}
              />
              <AppText
                variant="body"
                weight="700"
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.68}
                color={isListening ? theme.colors.onPrimary : theme.colors.primary}
              >
                {isListening ? 'Dừng mic' : isStartingMic ? 'Đang bật...' : 'Bật mic nói'}
              </AppText>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={VI_STRINGS.communicate.otherReplySubmit}
              testID="other-sheet-submit-btn"
              disabled={!hasAnyText}
              onPress={handleSubmit}
              style={({ pressed }) => [
                styles.dockActionBtn,
                {
                  flex: 1,
                  backgroundColor: hasAnyText ? theme.colors.primary : theme.colors.surface,
                  borderColor: hasAnyText ? theme.colors.primary : theme.colors.border,
                  borderWidth: 1,
                  opacity: hasAnyText ? (pressed ? 0.88 : 1) : 0.55,
                },
              ]}
            >
              <Ionicons
                name="send"
                size={18}
                color={hasAnyText ? theme.colors.onPrimary : theme.colors.textMuted}
              />
              <AppText
                variant="body"
                weight="700"
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.65}
                color={hasAnyText ? theme.colors.onPrimary : theme.colors.textMuted}
              >
                {VI_STRINGS.communicate.otherReplySubmit}
              </AppText>
            </Pressable>
          </View>
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  clearInputBtn: {
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    borderRadius: 999,
  },
  strangerBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderRadius: 16,
    borderWidth: 1,
  },
  otherQuickChip: {
    minHeight: 48,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 999,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  sheetBtnRow: {
    flexDirection: 'row',
    gap: 8,
  },
  recentScroll: {
    gap: 8,
    paddingVertical: 2,
  },
  recentChip: {
    minHeight: 40,
    maxWidth: 220,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    justifyContent: 'center',
  },
  fullScreenRoot: {
    flex: 1,
  },
  fullHeader: {
    minHeight: 60,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderBottomWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  fullHeaderTitle: {
    flex: 1,
    textAlign: 'center',
  },
  headerRightGroup: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  headerIconBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerPillBtn: {
    minHeight: 44,
    maxWidth: 120,
    paddingHorizontal: 12,
    borderRadius: 999,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
  },
  fullBody: {
    flex: 1,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 10,
    gap: 10,
  },
  listeningBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 16,
    borderWidth: 1,
  },
  listeningLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  liveDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  rmsMeter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 30,
  },
  rmsBar: {
    width: 5,
    borderRadius: 3,
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 14,
    borderWidth: 1,
  },
  inlineActionBtn: {
    minHeight: 36,
    paddingHorizontal: 10,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  transcriptCard: {
    flex: 1,
    borderRadius: 20,
    overflow: 'hidden',
  },
  transcriptScrollContent: {
    flexGrow: 1,
    padding: 16,
    gap: 12,
  },
  fullTranscriptInput: {
    minHeight: 150,
    textAlignVertical: 'top',
    padding: 0,
  },
  partialChip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 14,
    borderWidth: 1,
    borderStyle: 'dashed',
  },
  transcriptMetaRow: {
    minHeight: 42,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderTopWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  bottomDock: {
    paddingHorizontal: 16,
    paddingTop: 10,
    borderTopWidth: 1,
    gap: 10,
  },
  dockActionBtn: {
    minHeight: 54,
    borderRadius: 16,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
});
