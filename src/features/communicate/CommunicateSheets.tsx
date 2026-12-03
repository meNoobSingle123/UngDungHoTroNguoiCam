import React, { useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { hapticLight, hapticSuccess } from '../../core/haptics/hapticFeedback.ts';
import { VI_STRINGS } from '../../core/i18n/vi.ts';
import { useSystemStore } from '../../core/store/systemStatus.ts';
import { LargeTextModal } from '../../core/theme/LargeTextModal.tsx';
import { AppText, useAppTheme } from '../../core/theme/ThemeProvider.tsx';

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

  const handleSpeak = () => {
    const trimmed = typedText.trim();
    if (trimmed) {
      hapticLight();
      onSubmit(trimmed);
      setTypedText('');
    }
    onClose();
  };

  const handleShowLarge = () => {
    const trimmed = typedText.trim();
    if (!trimmed) return;
    hapticLight();
    addHistoryEntry('me', trimmed);
    setTypedText('');
    setLargePreviewText(trimmed);
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={styles.sheetBackdrop} testID="type-speech-sheet">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={VI_STRINGS.communicate.closeButton}
          testID="type-sheet-backdrop"
          style={StyleSheet.absoluteFill}
          onPress={onClose}
        />
        <View
          style={[
            styles.sheet,
            {
              backgroundColor: theme.colors.bg,
              borderTopLeftRadius: 28,
              borderTopRightRadius: 28,
              padding: theme.spacing.lg,
              gap: 12,
            },
          ]}
        >
          <View style={styles.sheetHandleBar} />
          <AppText variant="title" weight="700">
            {VI_STRINGS.communicate.typeSheetTitle}
          </AppText>

          {recentPhrases.length > 0 ? (
            <View style={{ gap: 6 }}>
              <AppText variant="caption" weight="600" color={theme.colors.textMuted}>
                Câu vừa dùng gần đây (chạm để điền):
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

          <TextInput
            allowFontScaling={false}
            testID="type-speech-input"
            maxLength={200}
            multiline
            value={typedText}
            onChangeText={setTypedText}
            placeholder={VI_STRINGS.communicate.typePlaceholder}
            placeholderTextColor={theme.colors.textMuted}
            style={[
              styles.input,
              {
                fontSize: theme.fonts.body,
                color: theme.colors.text,
                borderColor: theme.colors.border,
              },
            ]}
          />
          <View style={styles.sheetBtnRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={VI_STRINGS.communicate.closeButton}
              testID="type-sheet-cancel-btn"
              onPress={onClose}
              style={[
                styles.sheetBtn,
                {
                  borderColor: theme.colors.border,
                  borderWidth: 1,
                  backgroundColor: theme.colors.surface,
                },
              ]}
            >
              <AppText variant="label" weight="600" color={theme.colors.text}>
                {VI_STRINGS.communicate.closeButton}
              </AppText>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Hiện chữ lớn"
              testID="type-sheet-show-large-btn"
              disabled={!typedText.trim()}
              onPress={handleShowLarge}
              style={[
                styles.sheetBtn,
                {
                  borderColor: theme.colors.primary,
                  borderWidth: 1,
                  backgroundColor: highContrast ? theme.colors.surface : '#EFF6FF',
                  opacity: typedText.trim() ? 1 : 0.4,
                },
              ]}
            >
              <Ionicons name="expand-outline" size={16} color={theme.colors.primary} />
              <AppText variant="label" weight="700" color={theme.colors.primary}>
                Chữ lớn
              </AppText>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={VI_STRINGS.communicate.speakButton}
              testID="type-sheet-submit-btn"
              onPress={handleSpeak}
              style={[
                styles.sheetBtn,
                {
                  flex: 1,
                  backgroundColor: theme.colors.primary,
                },
              ]}
            >
              <Ionicons name="volume-high" size={18} color={theme.colors.onPrimary} />
              <AppText variant="body" weight="600" color={theme.colors.onPrimary}>
                {VI_STRINGS.communicate.speakButton}
              </AppText>
            </Pressable>
          </View>
        </View>
      </View>

      <LargeTextModal
        visible={!!largePreviewText}
        text={largePreviewText ?? ''}
        badgeLabel="Tôi"
        onClose={() => {
          setLargePreviewText(null);
          onClose();
        }}
      />
    </Modal>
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
  const [otherText, setOtherText] = useState('');

  if (!visible) return null;

  const handleSubmit = () => {
    const trimmed = otherText.trim();
    if (trimmed) {
      hapticSuccess();
      onSubmit(trimmed);
      setOtherText('');
    }
    onClose();
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={styles.sheetBackdrop} testID="other-speech-sheet">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={VI_STRINGS.communicate.closeButton}
          testID="other-sheet-backdrop"
          style={StyleSheet.absoluteFill}
          onPress={onClose}
        />
        <View
          style={[
            styles.sheet,
            {
              backgroundColor: theme.colors.bg,
              borderTopLeftRadius: 28,
              borderTopRightRadius: 28,
              padding: theme.spacing.lg,
              gap: 12,
            },
          ]}
        >
          <View style={styles.sheetHandleBar} />
          <AppText variant="title" weight="700">
            {VI_STRINGS.communicate.otherSpeakTitle}
          </AppText>
          <AppText variant="caption" color={theme.colors.textMuted}>
            {VI_STRINGS.communicate.noisyPlaceHint}
          </AppText>
          <AppText variant="caption" weight="600" color={theme.colors.warning}>
            {VI_STRINGS.communicate.otherSpeakOfflineHint}
          </AppText>
          <TextInput
            allowFontScaling={false}
            testID="other-speech-input"
            maxLength={200}
            multiline
            value={otherText}
            onChangeText={setOtherText}
            placeholder={VI_STRINGS.communicate.otherReplyPlaceholder}
            placeholderTextColor={theme.colors.textMuted}
            style={[
              styles.input,
              {
                fontSize: theme.fonts.body,
                color: theme.colors.text,
                borderColor: theme.colors.border,
              },
            ]}
          />
          <View style={styles.sheetBtnRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={VI_STRINGS.communicate.closeButton}
              testID="other-sheet-cancel-btn"
              onPress={onClose}
              style={[
                styles.sheetBtn,
                {
                  borderColor: theme.colors.border,
                  borderWidth: 1,
                  backgroundColor: theme.colors.surface,
                },
              ]}
            >
              <AppText variant="body" weight="600" color={theme.colors.text}>
                {VI_STRINGS.communicate.closeButton}
              </AppText>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={VI_STRINGS.communicate.otherReplySubmit}
              testID="other-sheet-submit-btn"
              onPress={handleSubmit}
              style={[
                styles.sheetBtn,
                {
                  flex: 1,
                  minHeight: 48,
                  borderRadius: 16,
                  backgroundColor: theme.colors.primary,
                },
              ]}
            >
              <AppText variant="body" weight="600" color={theme.colors.onPrimary}>
                {VI_STRINGS.communicate.otherReplySubmit}
              </AppText>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  sheetBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.45)',
    justifyContent: 'flex-end',
  },
  sheet: {
    borderTopWidth: 1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: 'rgba(226, 232, 240, 0.8)',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.1,
    shadowRadius: 16,
    elevation: 10,
  },
  sheetHandleBar: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#CBD5E1',
    alignSelf: 'center',
    marginBottom: 4,
  },
  input: {
    minHeight: 100,
    borderWidth: 1,
    borderRadius: 16,
    padding: 12,
    textAlignVertical: 'top',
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
  sheetBtn: {
    minHeight: 48,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 6,
    paddingHorizontal: 14,
  },
});
