import React, { useMemo, useState } from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import { useKeepAwake } from 'expo-keep-awake';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { hapticLight } from '../../core/haptics/hapticFeedback.ts';
import { VI_STRINGS } from '../../core/i18n/vi.ts';
import { AppText, useAppTheme } from '../../core/theme/ThemeProvider.tsx';

export type NumberPadMode = 'money' | 'phone' | 'plain';

export interface NumberMoneySheetProps {
  visible: boolean;
  onClose: () => void;
  onSubmitSpeech: (spokenText: string, displayText: string) => void;
}

const MAX_DIGITS: Record<NumberPadMode, number> = {
  money: 11,
  phone: 11,
  plain: 12,
};

/**
 * Formats raw digit string into an easy-to-scan display string for face-to-face viewing.
 */
export function formatNumberDisplay(rawDigits: string, mode: NumberPadMode): string {
  const digits = rawDigits.replace(/\D/g, '');
  if (!digits) {
    return mode === 'money' ? '0 đ' : '0';
  }
  if (mode === 'money') {
    const trimmed = digits.replace(/^0+(?=\d)/, '');
    const grouped = trimmed.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return `${grouped} đ`;
  }
  if (mode === 'phone') {
    if (digits.length <= 4) return digits;
    if (digits.length <= 7) return `${digits.slice(0, 4)} ${digits.slice(4)}`;
    return `${digits.slice(0, 4)} ${digits.slice(4, 7)} ${digits.slice(7)}`;
  }
  return digits;
}

/**
 * Formats raw digits into natural Vietnamese TTS speech so Android TTS does not
 * misread phone numbers as billion-scale integers.
 */
export function formatNumberSpeech(rawDigits: string, mode: NumberPadMode): string {
  const digits = rawDigits.replace(/\D/g, '');
  if (!digits) return '';
  if (mode === 'money') {
    const trimmed = digits.replace(/^0+(?=\d)/, '');
    const grouped = trimmed.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return `${grouped} đồng`;
  }
  if (mode === 'phone') {
    const groups: string[] = [];
    if (digits.length <= 4) {
      groups.push(digits.split('').join(' '));
    } else if (digits.length <= 7) {
      groups.push(digits.slice(0, 4).split('').join(' '));
      groups.push(digits.slice(4).split('').join(' '));
    } else {
      groups.push(digits.slice(0, 4).split('').join(' '));
      groups.push(digits.slice(4, 7).split('').join(' '));
      groups.push(digits.slice(7).split('').join(' '));
    }
    return `Số điện thoại: ${groups.join(', ')}`;
  }
  return digits;
}

function KeepAwakeGuard(): null {
  useKeepAwake();
  return null;
}

/**
 * Large-format offline number & Vietnamese currency pad with instant 180-degree flip
 * and natural Vietnamese TTS for shopping, transport, and sharing phone numbers.
 */
export function NumberMoneySheet({
  visible,
  onClose,
  onSubmitSpeech,
}: NumberMoneySheetProps): React.ReactElement | null {
  const theme = useAppTheme();
  const highContrast = theme.isHighContrast;

  const [mode, setMode] = useState<NumberPadMode>('money');
  const [digits, setDigits] = useState('');
  const [isFlipped180, setIsFlipped180] = useState(false);

  const displayValue = useMemo(() => formatNumberDisplay(digits, mode), [digits, mode]);
  const hasValue = digits.length > 0;

  if (!visible) return null;

  const appendDigits = (chunk: string) => {
    hapticLight();
    setDigits((prev) => {
      if (mode === 'money' && prev === '' && chunk === '000') {
        return '';
      }
      const next = (prev + chunk).slice(0, MAX_DIGITS[mode]);
      return next;
    });
  };

  const handleBackspace = () => {
    hapticLight();
    setDigits((prev) => prev.slice(0, -1));
  };

  const handleClear = () => {
    hapticLight();
    setDigits('');
  };

  const handleModeChange = (nextMode: NumberPadMode) => {
    hapticLight();
    setMode(nextMode);
    setDigits((prev) => prev.slice(0, MAX_DIGITS[nextMode]));
  };

  const handleSpeak = () => {
    if (!hasValue) return;
    hapticLight();
    const speech = formatNumberSpeech(digits, mode);
    if (speech) {
      onSubmitSpeech(speech, displayValue);
    }
  };

  const displayFontSize =
    displayValue.length <= 8 ? 50 : displayValue.length <= 12 ? 40 : 32;

  const keypadRows: Array<Array<{ key: string; label: string; kind?: 'action' | 'accent' }>> = [
    [
      { key: '1', label: '1' },
      { key: '2', label: '2' },
      { key: '3', label: '3' },
    ],
    [
      { key: '4', label: '4' },
      { key: '5', label: '5' },
      { key: '6', label: '6' },
    ],
    [
      { key: '7', label: '7' },
      { key: '8', label: '8' },
      { key: '9', label: '9' },
    ],
    [
      mode === 'money'
        ? { key: '000', label: '.000', kind: 'accent' }
        : { key: 'clear', label: 'C', kind: 'action' },
      { key: '0', label: '0' },
      { key: 'back', label: '⌫', kind: 'action' },
    ],
  ];

  const modeTabs: Array<{ id: NumberPadMode; label: string; icon: keyof typeof Ionicons.glyphMap }> =
    [
      { id: 'money', label: VI_STRINGS.numberPad.modeMoney, icon: 'cash-outline' },
      { id: 'phone', label: VI_STRINGS.numberPad.modePhone, icon: 'call-outline' },
      { id: 'plain', label: VI_STRINGS.numberPad.modePlain, icon: 'keypad-outline' },
    ];

  return (
    <Modal
      visible={visible}
      animationType="slide"
      onRequestClose={() => {
        hapticLight();
        setIsFlipped180(false);
        onClose();
      }}
    >
      <KeepAwakeGuard />
      <SafeAreaView
        edges={['top', 'bottom']}
        testID="number-money-sheet"
        style={[
          styles.root,
          { backgroundColor: highContrast ? theme.colors.bg : '#F5F8FA' },
        ]}
      >
        {/* Header gọn 1 dòng */}
        <View
          style={[
            styles.header,
            {
              backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
              borderBottomColor: highContrast ? theme.colors.border : '#E2E8F0',
            },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={VI_STRINGS.communicate.closeButton}
            testID="number-sheet-close-btn"
            onPress={() => {
              hapticLight();
              setIsFlipped180(false);
              onClose();
            }}
            style={[
              styles.iconCircle,
              {
                backgroundColor: highContrast ? theme.colors.bg : '#F1F5F9',
                borderColor: highContrast ? theme.colors.border : 'transparent',
                borderWidth: highContrast ? 1 : 0,
              },
            ]}
          >
            <Ionicons name="close" size={22} color={theme.colors.text} />
          </Pressable>

          <AppText variant="subhead" weight="700" color={theme.colors.text} style={{ flex: 1, textAlign: 'center' }}>
            {VI_STRINGS.numberPad.title}
          </AppText>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={VI_STRINGS.communicate.flip180}
            testID="number-sheet-flip-btn"
            onPress={() => {
              hapticLight();
              setIsFlipped180((prev) => !prev);
            }}
            style={[
              styles.flipPill,
              {
                backgroundColor: isFlipped180
                  ? theme.colors.primary
                  : highContrast
                    ? theme.colors.bg
                    : '#EDF6FB',
                borderColor: isFlipped180
                  ? theme.colors.primary
                  : highContrast
                    ? theme.colors.border
                    : '#BAE6FD',
              },
            ]}
          >
            <Ionicons
              name="swap-vertical"
              size={16}
              color={isFlipped180 ? theme.colors.onPrimary : theme.colors.primary}
            />
            <AppText
              variant="caption"
              weight="700"
              color={isFlipped180 ? theme.colors.onPrimary : theme.colors.primary}
            >
              180°
            </AppText>
          </Pressable>
        </View>

        <View style={styles.body}>
          {/* Chọn chế độ Tiền / SĐT / Số */}
          <View
            style={[
              styles.modeBar,
              {
                backgroundColor: highContrast ? theme.colors.surface : '#E2E8F0',
                borderColor: highContrast ? theme.colors.border : 'transparent',
                borderWidth: highContrast ? 1 : 0,
              },
            ]}
          >
            {modeTabs.map((tab) => {
              const active = mode === tab.id;
              return (
                <Pressable
                  key={tab.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  testID={`number-mode-${tab.id}`}
                  onPress={() => handleModeChange(tab.id)}
                  style={[
                    styles.modeTab,
                    active && {
                      backgroundColor: highContrast ? theme.colors.primary : '#FFFFFF',
                    },
                  ]}
                >
                  <Ionicons
                    name={tab.icon}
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
                    weight="700"
                    color={
                      active
                        ? highContrast
                          ? theme.colors.onPrimary
                          : theme.colors.primary
                        : theme.colors.textMuted
                    }
                  >
                    {tab.label}
                  </AppText>
                </Pressable>
              );
            })}
          </View>

          {/* Khung số cỡ đại (hỗ trợ xoay 180° cho người đối diện đọc ngay) */}
          <View
            style={[
              styles.displayCard,
              {
                backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
                borderColor: isFlipped180
                  ? theme.colors.primary
                  : highContrast
                    ? theme.colors.border
                    : '#E2E8F0',
                borderWidth: isFlipped180 ? 2 : 1,
              },
            ]}
          >
            <View style={styles.displayTopRow}>
              <AppText variant="caption" weight="600" color={theme.colors.textMuted}>
                {isFlipped180 ? VI_STRINGS.numberPad.flippedHint : VI_STRINGS.numberPad.displayHint}
              </AppText>
              {hasValue ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={VI_STRINGS.communicate.clear}
                  testID="number-clear-btn"
                  onPress={handleClear}
                  hitSlop={{ top: 8, bottom: 8, left: 10, right: 10 }}
                  style={styles.clearChip}
                >
                  <AppText variant="caption" weight="700" color={theme.colors.danger}>
                    {VI_STRINGS.communicate.clear}
                  </AppText>
                </Pressable>
              ) : null}
            </View>

            <View
              style={[
                styles.displayCenter,
                isFlipped180 ? { transform: [{ rotate: '180deg' }] } : null,
              ]}
            >
              <AppText
                testID="number-display-value"
                weight="700"
                numberOfLines={1}
                adjustsFontSizeToFit
                color={hasValue ? theme.colors.text : theme.colors.textMuted}
                style={{
                  fontSize: displayFontSize,
                  lineHeight: Math.round(displayFontSize * 1.18),
                  textAlign: 'center',
                }}
              >
                {displayValue}
              </AppText>
            </View>
          </View>

          {/* Bàn phím số lớn 4x3 tối ưu cho ngón tay */}
          <View style={styles.keypad}>
            {keypadRows.map((row, rIdx) => (
              <View key={rIdx} style={styles.keypadRow}>
                {row.map((item) => {
                  const isAccent = item.kind === 'accent';
                  const isAction = item.kind === 'action';
                  return (
                    <Pressable
                      key={item.key}
                      accessibilityRole="button"
                      accessibilityLabel={item.label}
                      testID={`numkey-${item.key}`}
                      onPress={() => {
                        if (item.key === 'back') {
                          handleBackspace();
                        } else if (item.key === 'clear') {
                          handleClear();
                        } else {
                          appendDigits(item.key);
                        }
                      }}
                      style={({ pressed }) => [
                        styles.keyBtn,
                        {
                          backgroundColor: isAccent
                            ? highContrast
                              ? theme.colors.surface
                              : '#EDF6FB'
                            : isAction
                              ? highContrast
                                ? theme.colors.surface
                                : '#F1F5F9'
                              : highContrast
                                ? theme.colors.surface
                                : '#FFFFFF',
                          borderColor: isAccent
                            ? highContrast
                              ? theme.colors.primary
                              : '#BAE6FD'
                            : highContrast
                              ? theme.colors.border
                              : '#E2E8F0',
                          opacity: pressed ? 0.72 : 1,
                        },
                      ]}
                    >
                      <AppText
                        variant="title"
                        weight="700"
                        color={isAccent ? theme.colors.primary : theme.colors.text}
                      >
                        {item.label}
                      </AppText>
                    </Pressable>
                  );
                })}
              </View>
            ))}
          </View>

          {/* Nút Đọc to & lưu hội thoại */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={VI_STRINGS.numberPad.speakButton}
            testID="number-speak-btn"
            disabled={!hasValue}
            onPress={handleSpeak}
            style={({ pressed }) => [
              styles.speakBtn,
              {
                backgroundColor: hasValue
                  ? theme.colors.primary
                  : highContrast
                    ? theme.colors.surface
                    : '#CBD5E1',
                opacity: pressed ? 0.88 : 1,
              },
            ]}
          >
            <Ionicons
              name="volume-high"
              size={22}
              color={hasValue ? theme.colors.onPrimary : theme.colors.textMuted}
            />
            <AppText
              variant="subhead"
              weight="700"
              color={hasValue ? theme.colors.onPrimary : theme.colors.textMuted}
            >
              {VI_STRINGS.numberPad.speakButton}
            </AppText>
          </Pressable>
        </View>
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
  iconCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  flipPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 12,
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
  },
  body: {
    flex: 1,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 14,
    gap: 12,
  },
  modeBar: {
    flexDirection: 'row',
    borderRadius: 14,
    padding: 4,
    gap: 4,
  },
  modeTab: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    minHeight: 40,
    borderRadius: 10,
  },
  displayCard: {
    borderRadius: 22,
    paddingHorizontal: 18,
    paddingVertical: 14,
    minHeight: 132,
    justifyContent: 'space-between',
  },
  displayTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  clearChip: {
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  displayCenter: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
  },
  keypad: {
    flex: 1,
    gap: 10,
    justifyContent: 'center',
  },
  keypadRow: {
    flex: 1,
    flexDirection: 'row',
    gap: 10,
    maxHeight: 74,
  },
  keyBtn: {
    flex: 1,
    minHeight: 56,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  speakBtn: {
    minHeight: 56,
    borderRadius: 18,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
});
