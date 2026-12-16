import React, { useEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { Ionicons } from '@expo/vector-icons';
import { AppText, useAppTheme } from './ThemeProvider.tsx';

export interface LaunchSplashViewProps {
  /** Short status line shown under the progress bar during startup hydration. */
  statusText?: string;
}

/**
 * Zalo-style branded startup screen shown while SQLite cards/settings and TTS voices warm up.
 * Respects both High Contrast mode and system Reduce Motion preference.
 */
export function LaunchSplashView({
  statusText = 'Đang chuẩn bị dữ liệu trên máy...',
}: LaunchSplashViewProps): React.ReactElement {
  const theme = useAppTheme();
  const highContrast = theme.isHighContrast;

  const progressAnim = useRef(new Animated.Value(theme.reduceMotion ? 0.85 : 0.08)).current;
  const scaleAnim = useRef(new Animated.Value(theme.reduceMotion ? 1 : 0.92)).current;

  useEffect(() => {
    if (theme.reduceMotion) {
      progressAnim.setValue(0.85);
      scaleAnim.setValue(1);
      return;
    }

    const anim = Animated.parallel([
      Animated.timing(scaleAnim, {
        toValue: 1,
        duration: 420,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(progressAnim, {
        toValue: 1,
        duration: 1250,
        easing: Easing.inOut(Easing.quad),
        useNativeDriver: false,
      }),
    ]);
    anim.start();
    return () => {
      anim.stop();
    };
  }, [progressAnim, scaleAnim, theme.reduceMotion]);

  const barWidth = progressAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['12%', '100%'],
  });

  const bgColor = highContrast ? theme.colors.bg : theme.colors.primary;
  const fgColor = highContrast ? theme.colors.primary : theme.colors.onPrimary;
  const mutedFg = highContrast ? theme.colors.text : 'rgba(255, 255, 255, 0.86)';
  const trackBg = highContrast ? theme.colors.surface : 'rgba(255, 255, 255, 0.24)';
  const fillBg = highContrast ? theme.colors.primary : '#FFFFFF';

  return (
    <View
      testID="launch-splash-view"
      style={[styles.container, { backgroundColor: bgColor }]}
    >
      <StatusBar style="light" />

      <Animated.View style={[styles.centerBrand, { transform: [{ scale: scaleAnim }] }]}>
        <View
          style={[
            styles.logoBadge,
            {
              backgroundColor: highContrast ? theme.colors.surface : 'rgba(255, 255, 255, 0.16)',
              borderColor: highContrast ? theme.colors.primary : 'rgba(255, 255, 255, 0.35)',
            },
          ]}
        >
          <Ionicons name="hand-left" size={50} color={fgColor} />
        </View>

        <AppText variant="display" weight="700" color={fgColor} style={styles.brandTitle}>
          HandTalk
        </AppText>

        <AppText variant="subhead" weight="500" color={mutedFg} style={styles.tagline}>
          Giao tiếp hai chiều, không cần mạng
        </AppText>
      </Animated.View>

      <View style={styles.footerLoader}>
        <View style={[styles.progressTrack, { backgroundColor: trackBg }]}>
          <Animated.View
            testID="launch-progress-fill"
            style={[
              styles.progressFill,
              {
                width: barWidth,
                backgroundColor: fillBg,
              },
            ]}
          />
        </View>
        <AppText variant="caption" weight="500" color={mutedFg} style={styles.statusText}>
          {statusText}
        </AppText>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 32,
    paddingTop: 110,
    paddingBottom: 64,
  },
  centerBrand: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  logoBadge: {
    width: 104,
    height: 104,
    borderRadius: 32,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 8,
  },
  brandTitle: {
    letterSpacing: -0.6,
    textAlign: 'center',
  },
  tagline: {
    textAlign: 'center',
  },
  footerLoader: {
    width: '100%',
    maxWidth: 260,
    alignItems: 'center',
    gap: 10,
  },
  progressTrack: {
    width: '100%',
    height: 5,
    borderRadius: 999,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 999,
  },
  statusText: {
    textAlign: 'center',
  },
});
