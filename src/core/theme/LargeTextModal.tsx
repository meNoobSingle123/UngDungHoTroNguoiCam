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
  onClose,
}: LargeTextModalProps): React.ReactElement | null {
  const theme = useAppTheme();
  const highContrast = theme.isHighContrast;
  const speechRate = useSystemStore((s) => s.speechRate);
  const speakingText = useSystemStore((s) => s.speakingText);
  const [isFlipped180, setIsFlipped180] = useState(false);

  useEffect(() => {
    if (visible) {
      setIsFlipped180(false);
    }
  }, [visible, text]);

  if (!visible) return null;

  const isCurrentlySpeaking = speakingText === text.trim() && text.trim().length > 0;
  const displayFontSize = text.length > 70 ? 26 : 34;
  const displayLineHeight = text.length > 70 ? 36 : 46;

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
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  presenterBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.72)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  presenterCard: {
    width: '100%',
    maxHeight: '85%',
    borderRadius: 24,
    borderWidth: 1,
    padding: 24,
    gap: 16,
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
});
