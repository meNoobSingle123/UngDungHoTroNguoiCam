import React, { useEffect, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useKeepAwake } from 'expo-keep-awake';
import { Ionicons } from '@expo/vector-icons';
import { hapticLight } from '../haptics/hapticFeedback.ts';
import { VI_STRINGS } from '../i18n/vi.ts';
import { useSystemStore } from '../store/systemStatus.ts';
import { speakVietnamese, stopSpeaking } from '../tts/speechService.ts';
import { AppText, useAppTheme } from './ThemeProvider.tsx';

export interface LargeTextModalProps {
  visible: boolean;
  text: string;
  badgeLabel?: string;
  badgeBgColor?: string;
  badgeTextColor?: string;
  /** Optional card-management actions shown when opened from the Cards tab. */
  isPinned?: boolean;
  onTogglePin?: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
  onCopyToMine?: () => void;
  onClose: () => void;
}

function KeepAwakeGuard(): null {
  useKeepAwake();
  return null;
}

/**
 * Full-screen high-contrast large text card presenter for noisy environments
 * and face-to-face communication (180-degree flip, TTS playback & keep-awake).
 */
export function LargeTextModal({
  visible,
  text,
  badgeLabel,
  badgeBgColor,
  badgeTextColor,
  isPinned,
  onTogglePin,
  onEdit,
  onDelete,
  onCopyToMine,
  onClose,
}: LargeTextModalProps): React.ReactElement | null {
  const theme = useAppTheme();
  const highContrast = theme.isHighContrast;
  const speechRate = useSystemStore((s) => s.speechRate);
  const speakingText = useSystemStore((s) => s.speakingText);
  const [isFlipped180, setIsFlipped180] = useState(false);
  const [zoomOffset, setZoomOffset] = useState(0);

  useEffect(() => {
    if (visible) {
      setIsFlipped180(false);
      setZoomOffset(0);
    }
  }, [visible, text]);

  if (!visible) return null;

  const isCurrentlySpeaking = speakingText === text.trim() && text.trim().length > 0;
  const baseAutoSize = text.length <= 24 ? 50 : text.length <= 60 ? 40 : 30;
  const userScale = theme.fonts.body / 18;
  const scaledSize = Math.round(baseAutoSize * Math.min(1.28, Math.max(1, userScale * 0.85)));
  const displayFontSize = Math.min(68, Math.max(24, scaledSize + zoomOffset));
  const displayLineHeight = Math.round(displayFontSize * 1.28);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={() => {
        hapticLight();
        onClose();
      }}
    >
      <KeepAwakeGuard />
      <View style={styles.presenterBackdrop} testID="large-text-presenter-modal">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={VI_STRINGS.communicate.closeButton}
          style={StyleSheet.absoluteFill}
          onPress={() => {
            hapticLight();
            onClose();
          }}
        />
        <View
          style={[
            styles.presenterCard,
            {
              backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
              borderColor: highContrast ? theme.colors.border : '#E2E8F0',
            },
          ]}
        >
          <View style={styles.presenterHeader}>
            {badgeLabel ? (
              <View
                style={[
                  styles.topicBadge,
                  {
                    backgroundColor: highContrast
                      ? theme.colors.bg
                      : (badgeBgColor ?? '#EEF2FF'),
                    borderColor: highContrast ? theme.colors.border : 'transparent',
                    borderWidth: highContrast ? 1 : 0,
                  },
                ]}
              >
                <AppText
                  variant="subhead"
                  weight="700"
                  color={highContrast ? theme.colors.text : (badgeTextColor ?? theme.colors.primary)}
                >
                  {badgeLabel}
                </AppText>
              </View>
            ) : (
              <View />
            )}

            <View style={styles.headerRightGroup}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Giảm cỡ chữ"
                testID="presenter-zoom-out-btn"
                onPress={() => {
                  hapticLight();
                  setZoomOffset((prev) => Math.max(-12, prev - 6));
                }}
                style={[
                  styles.zoomBtn,
                  {
                    backgroundColor: highContrast ? theme.colors.bg : 'rgba(148, 163, 184, 0.15)',
                    borderColor: highContrast ? theme.colors.border : 'transparent',
                    borderWidth: highContrast ? 1 : 0,
                  },
                ]}
              >
                <AppText variant="label" weight="700" color={theme.colors.text}>
                  A-
                </AppText>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Tăng cỡ chữ"
                testID="presenter-zoom-in-btn"
                onPress={() => {
                  hapticLight();
                  setZoomOffset((prev) => Math.min(18, prev + 6));
                }}
                style={[
                  styles.zoomBtn,
                  {
                    backgroundColor: highContrast ? theme.colors.bg : 'rgba(148, 163, 184, 0.15)',
                    borderColor: highContrast ? theme.colors.border : 'transparent',
                    borderWidth: highContrast ? 1 : 0,
                  },
                ]}
              >
                <AppText variant="label" weight="700" color={theme.colors.text}>
                  A+
                </AppText>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={VI_STRINGS.communicate.closeButton}
                testID="presenter-close-btn"
                onPress={() => {
                  hapticLight();
                  onClose();
                }}
                style={[
                  styles.presenterCloseBtn,
                  {
                    backgroundColor: highContrast
                      ? theme.colors.bg
                      : 'rgba(148, 163, 184, 0.15)',
                    borderColor: highContrast ? theme.colors.border : 'transparent',
                    borderWidth: highContrast ? 1 : 0,
                  },
                ]}
              >
                <Ionicons name="close" size={24} color={theme.colors.text} />
              </Pressable>
            </View>
          </View>

          <ScrollView
            showsVerticalScrollIndicator={true}
            contentContainerStyle={[
              styles.presenterBody,
              isFlipped180 && styles.presenterFlipped,
            ]}
          >
            <AppText
              testID="presenter-text"
              variant="display"
              weight="700"
              style={[
                styles.presenterText,
                {
                  color: theme.colors.text,
                  fontSize: displayFontSize,
                  lineHeight: displayLineHeight,
                },
              ]}
            >
              {text}
            </AppText>
          </ScrollView>

          <View style={styles.presenterActions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={isCurrentlySpeaking ? 'Dừng đọc' : 'Đọc câu này'}
              testID="presenter-speak-btn"
              onPress={() => {
                hapticLight();
                if (isCurrentlySpeaking) {
                  stopSpeaking();
                } else {
                  speakVietnamese(text, { rate: speechRate });
                }
              }}
              style={[
                styles.presenterActionBtn,
                {
                  backgroundColor: isCurrentlySpeaking
                    ? theme.colors.danger
                    : theme.colors.primary,
                },
              ]}
            >
              <Ionicons
                name={isCurrentlySpeaking ? 'stop-circle' : 'volume-high'}
                size={20}
                color={isCurrentlySpeaking ? theme.colors.onDanger : theme.colors.onPrimary}
              />
              <AppText
                variant="subhead"
                weight="700"
                color={isCurrentlySpeaking ? theme.colors.onDanger : theme.colors.onPrimary}
              >
                {isCurrentlySpeaking ? 'Dừng đọc' : 'Đọc câu này'}
              </AppText>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Lật 180°"
              testID="presenter-flip-btn"
              onPress={() => {
                hapticLight();
                setIsFlipped180((prev) => !prev);
              }}
              style={[
                styles.presenterActionBtn,
                {
                  backgroundColor: highContrast ? theme.colors.bg : '#F1F5F9',
                  borderColor: theme.colors.border,
                  borderWidth: 1,
                },
              ]}
            >
              <Ionicons name="sync-outline" size={18} color={theme.colors.text} />
              <AppText variant="subhead" weight="600" color={theme.colors.text}>
                {isFlipped180 ? 'Lật về' : 'Lật 180°'}
              </AppText>
            </Pressable>
          </View>

          {onTogglePin || onEdit || onDelete || onCopyToMine ? (
            <View
              testID="presenter-card-manage-row"
              style={[
                styles.manageRow,
                { borderTopColor: highContrast ? theme.colors.border : '#E2E8F0' },
              ]}
            >
              {onTogglePin ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={isPinned ? 'Bỏ ghim thẻ' : 'Ghim thẻ'}
                  testID="presenter-pin-btn"
                  onPress={() => {
                    hapticLight();
                    onTogglePin();
                  }}
                  style={[
                    styles.managePill,
                    {
                      backgroundColor: isPinned
                        ? highContrast
                          ? theme.colors.bg
                          : '#EEF2FF'
                        : highContrast
                          ? theme.colors.bg
                          : '#F8FAFC',
                      borderColor: isPinned ? theme.colors.primary : theme.colors.border,
                    },
                  ]}
                >
                  <Ionicons
                    name={isPinned ? 'bookmark' : 'bookmark-outline'}
                    size={16}
                    color={isPinned ? theme.colors.primary : theme.colors.text}
                  />
                  <AppText
                    variant="caption"
                    weight="700"
                    color={isPinned ? theme.colors.primary : theme.colors.text}
                  >
                    {isPinned ? 'Bỏ ghim' : 'Ghim'}
                  </AppText>
                </Pressable>
              ) : null}

              {onEdit ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Sửa thẻ này"
                  testID="presenter-edit-btn"
                  onPress={() => {
                    hapticLight();
                    onEdit();
                  }}
                  style={[
                    styles.managePill,
                    {
                      backgroundColor: highContrast ? theme.colors.bg : '#F8FAFC',
                      borderColor: theme.colors.border,
                    },
                  ]}
                >
                  <Ionicons name="create-outline" size={16} color={theme.colors.text} />
                  <AppText variant="caption" weight="700" color={theme.colors.text}>
                    Sửa
                  </AppText>
                </Pressable>
              ) : null}

              {onCopyToMine ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Lưu thành thẻ riêng để sửa"
                  testID="presenter-copy-btn"
                  onPress={() => {
                    hapticLight();
                    onCopyToMine();
                  }}
                  style={[
                    styles.managePill,
                    {
                      backgroundColor: highContrast ? theme.colors.bg : '#EFF6FF',
                      borderColor: theme.colors.primary,
                    },
                  ]}
                >
                  <Ionicons name="copy-outline" size={16} color={theme.colors.primary} />
                  <AppText variant="caption" weight="700" color={theme.colors.primary}>
                    Chép để sửa
                  </AppText>
                </Pressable>
              ) : null}

              {onDelete ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Xóa thẻ này"
                  testID="presenter-delete-btn"
                  onPress={() => {
                    hapticLight();
                    onDelete();
                  }}
                  style={[
                    styles.managePill,
                    {
                      backgroundColor: highContrast ? theme.colors.bg : '#FEF2F2',
                      borderColor: theme.colors.danger,
                    },
                  ]}
                >
                  <Ionicons name="trash-outline" size={16} color={theme.colors.danger} />
                  <AppText variant="caption" weight="700" color={theme.colors.danger}>
                    Xóa
                  </AppText>
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  presenterBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.85)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 10,
  },
  presenterCard: {
    width: '100%',
    height: '92%',
    borderRadius: 24,
    borderWidth: 1,
    padding: 20,
    gap: 14,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.25,
    shadowRadius: 28,
    elevation: 24,
  },
  presenterHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  headerRightGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  zoomBtn: {
    minWidth: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
  },
  topicBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
  },
  presenterCloseBtn: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  presenterBody: {
    minHeight: 180,
    flexGrow: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingVertical: 20,
  },
  presenterFlipped: {
    transform: [{ rotate: '180deg' }],
  },
  presenterText: {
    textAlign: 'center',
    letterSpacing: -0.5,
  },
  presenterActions: {
    flexDirection: 'row',
    gap: 12,
    marginTop: 4,
  },
  presenterActionBtn: {
    flex: 1,
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 16,
    paddingHorizontal: 12,
  },
  manageRow: {
    flexDirection: 'row',
    gap: 8,
    paddingTop: 10,
    borderTopWidth: 1,
  },
  managePill: {
    flex: 1,
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 8,
  },
});
