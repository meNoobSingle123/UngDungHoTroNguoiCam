import React, { useEffect, useRef } from 'react';
import { ActivityIndicator, Animated, StyleSheet, View } from 'react-native';
import { AppText, useAppTheme } from './ThemeProvider.tsx';

export interface SkeletonCardProps {
  lines?: 2 | 3;
  testID?: string;
}

/**
 * Accessible skeleton placeholder for slow local SQLite or cloud sync loads.
 * Honors user's Reduce Motion preference and High Contrast palette.
 */
export function SkeletonCard({
  lines = 2,
  testID,
}: SkeletonCardProps): React.ReactElement {
  const theme = useAppTheme();
  const highContrast = theme.isHighContrast;
  const opacity = useRef(new Animated.Value(0.65)).current;

  useEffect(() => {
    if (theme.reduceMotion) {
      opacity.setValue(0.8);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, {
          toValue: 1,
          duration: 650,
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: 0.5,
          duration: 650,
          useNativeDriver: true,
        }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [opacity, theme.reduceMotion]);

  const cardBg = highContrast ? theme.colors.surface : '#FFFFFF';
  const cardBorder = highContrast ? theme.colors.border : 'rgba(226, 232, 240, 0.85)';
  const blockBg = highContrast ? '#2A2A2A' : '#E2E8F0';

  return (
    <Animated.View
      testID={testID}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.skeletonCard,
        {
          backgroundColor: cardBg,
          borderColor: cardBorder,
          opacity,
        },
      ]}
    >
      <View style={[styles.badgeBar, { backgroundColor: blockBg }]} />
      <View style={[styles.lineWide, { backgroundColor: blockBg }]} />
      {lines >= 3 ? (
        <View style={[styles.lineShort, { backgroundColor: blockBg }]} />
      ) : null}
    </Animated.View>
  );
}

export interface LoadingBannerProps {
  label: string;
  sublabel?: string;
  testID?: string;
}

/**
 * Non-blocking status banner indicating active data loading or cloud sync.
 */
export function LoadingBanner({
  label,
  sublabel,
  testID,
}: LoadingBannerProps): React.ReactElement {
  const theme = useAppTheme();
  const highContrast = theme.isHighContrast;

  return (
    <View
      testID={testID}
      accessibilityRole="progressbar"
      accessibilityLabel={sublabel ? `${label}. ${sublabel}` : label}
      accessibilityLiveRegion="polite"
      style={[
        styles.banner,
        {
          backgroundColor: highContrast ? theme.colors.surface : '#EFF6FF',
          borderColor: highContrast ? theme.colors.primary : '#BFDBFE',
        },
      ]}
    >
      <ActivityIndicator size="small" color={theme.colors.primary} />
      <View style={{ flex: 1, gap: 2 }}>
        <AppText variant="label" weight="700" color={theme.colors.primary}>
          {label}
        </AppText>
        {sublabel ? (
          <AppText variant="caption" color={theme.colors.textMuted}>
            {sublabel}
          </AppText>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  skeletonCard: {
    borderWidth: 1,
    borderRadius: 20,
    padding: 16,
    gap: 10,
  },
  badgeBar: {
    width: 84,
    height: 18,
    borderRadius: 8,
  },
  lineWide: {
    width: '88%',
    height: 18,
    borderRadius: 8,
  },
  lineShort: {
    width: '56%',
    height: 16,
    borderRadius: 8,
  },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
});
