import React, { useEffect, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useKeepAwake } from 'expo-keep-awake';
import { Ionicons } from '@expo/vector-icons';
import { hapticLight } from '../../core/haptics/hapticFeedback.ts';
import { VI_STRINGS } from '../../core/i18n/vi.ts';
import { useSystemStore } from '../../core/store/systemStatus.ts';
import { AppText, useAppTheme } from '../../core/theme/ThemeProvider.tsx';
import { speakVietnamese, stopSpeaking } from '../../core/tts/speechService.ts';
import { SOS_FLASH_INTERVAL_MS } from './sosMachine.ts';
import { useSosStore } from './useSosStore.ts';

function SosKeepAwakeGuard(): null {
  useKeepAwake();
  return null;
}

export function SosOverlay(): React.ReactElement | null {
  const theme = useAppTheme();
  const state = useSosStore((s) => s.state);
  const stop = useSosStore((s) => s.stop);
  const emergencyInfo = useSystemStore((s) => s.emergencyInfo);
  const speechRate = useSystemStore((s) => s.speechRate);
  const speakingText = useSystemStore((s) => s.speakingText);
  const [invertPhase, setInvertPhase] = useState(false);
  const [isFlipped180, setIsFlipped180] = useState(false);

  const active = state === 'active';

  useEffect(() => {
    if (!active) {
      setIsFlipped180(false);
    }
  }, [active]);

  useEffect(() => {
    if (!active || theme.reduceMotion) {
      setInvertPhase(false);
      return;
    }
    const id = setInterval(() => {
      setInvertPhase((prev) => !prev);
    }, SOS_FLASH_INTERVAL_MS);
    return () => clearInterval(id);
  }, [active, theme.reduceMotion]);

  if (!active) {
    return null;
  }

  const bgColor = invertPhase ? theme.sosColors.flashAltBg : theme.sosColors.bg;
  const fgColor = invertPhase ? theme.sosColors.flashAltText : theme.sosColors.text;
  const sosSpokenMessage = emergencyInfo.trim()
    ? `Tôi là người khiếm thính. Tôi đang cần giúp đỡ khẩn cấp! Thông tin y tế: ${emergencyInfo.trim()}`
    : 'Tôi là người khiếm thính. Tôi đang cần giúp đỡ khẩn cấp! Xin hãy hỗ trợ tôi.';
  const isSpeakingSos = speakingText === sosSpokenMessage;

  const handleToggleSpeak = () => {
    hapticLight();
    if (isSpeakingSos) {
      stopSpeaking();
    } else {
      speakVietnamese(sosSpokenMessage, { rate: Math.min(1.0, speechRate) });
    }
  };

  const handleStopSos = () => {
    stopSpeaking();
    stop();
  };

  return (
    <Modal visible animationType="none" transparent={false} onRequestClose={handleStopSos}>
      <SosKeepAwakeGuard />
      <View
        testID="sos-overlay"
        style={[
          styles.container,
          {
            backgroundColor: bgColor,
            padding: theme.spacing.xl,
            gap: theme.spacing.md,
          },
        ]}
      >
        <ScrollView
          contentContainerStyle={[
            styles.contentCenter,
            isFlipped180 && styles.flippedContent,
          ]}
          showsVerticalScrollIndicator={false}
        >
          <AppText
            variant="display"
            bold
            color={fgColor}
            style={styles.headline}
          >
            {VI_STRINGS.sos.activeHeadline}
          </AppText>

          <View
            style={[
              styles.infoBox,
              {
                borderColor: fgColor,
                borderRadius: theme.radii.card,
                padding: theme.spacing.lg,
              },
            ]}
          >
            <AppText variant="body" bold color={fgColor}>
              {VI_STRINGS.sos.emergencyInfoPrefix}
            </AppText>
            <AppText variant="subhead" color={fgColor}>
              {emergencyInfo.trim() || VI_STRINGS.sos.noEmergencyInfo}
            </AppText>
          </View>
        </ScrollView>

        <View style={styles.secondaryActions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={isSpeakingSos ? 'Dừng đọc kêu cứu' : 'Đọc kêu cứu to'}
            testID="sos-speak-button"
            onPress={handleToggleSpeak}
            style={[
              styles.secondaryBtn,
              {
                borderColor: fgColor,
                borderRadius: theme.radii.button,
              },
            ]}
          >
            <Ionicons name={isSpeakingSos ? 'stop-circle' : 'volume-high'} size={20} color={fgColor} />
            <AppText variant="label" bold color={fgColor}>
              {isSpeakingSos ? 'Dừng đọc' : 'Đọc kêu cứu'}
            </AppText>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Lật màn hình 180 độ cho người hỗ trợ đọc"
            testID="sos-flip-button"
            onPress={() => {
              hapticLight();
              setIsFlipped180((prev) => !prev);
            }}
            style={[
              styles.secondaryBtn,
              {
                borderColor: fgColor,
                borderRadius: theme.radii.button,
              },
            ]}
          >
            <Ionicons name="sync-outline" size={20} color={fgColor} />
            <AppText variant="label" bold color={fgColor}>
              {isFlipped180 ? 'Lật về' : 'Lật 180°'}
            </AppText>
          </Pressable>
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={VI_STRINGS.sos.stopButtonA11y}
          testID="sos-stop-button"
          onPress={handleStopSos}
          style={[
            styles.stopButton,
            {
              minHeight: theme.dimensions.sosStopMinHeight,
              borderRadius: theme.radii.button,
              backgroundColor: fgColor,
            },
          ]}
        >
          <AppText variant="title" bold color={bgColor}>
            {VI_STRINGS.sos.stopButtonLabel}
          </AppText>
        </Pressable>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: 'space-between',
    paddingVertical: 40,
  },
  contentCenter: {
    flexGrow: 1,
    justifyContent: 'center',
    gap: 20,
  },
  flippedContent: {
    transform: [{ rotate: '180deg' }],
  },
  headline: {
    fontSize: 36,
    textAlign: 'center',
  },
  infoBox: {
    borderWidth: 2,
    gap: 8,
  },
  secondaryActions: {
    flexDirection: 'row',
    gap: 12,
  },
  secondaryBtn: {
    flex: 1,
    minHeight: 52,
    borderWidth: 2,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 12,
  },
  stopButton: {
    width: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
});

