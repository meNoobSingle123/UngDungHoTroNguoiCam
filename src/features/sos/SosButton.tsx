import React, { useEffect } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import { VI_STRINGS } from '../../core/i18n/vi.ts';
import { AppText, useAppTheme } from '../../core/theme/ThemeProvider.tsx';
import { useSosStore } from './useSosStore.ts';

export interface SosButtonProps {
  /** Compact 48dp variant for TopBar quick emergency access across tabs. */
  compact?: boolean;
}

export function SosButton({ compact = false }: SosButtonProps = {}): React.ReactElement {
  const theme = useAppTheme();
  const state = useSosStore((s) => s.state);
  const progress = useSosStore((s) => s.progress);
  const hint = useSosStore((s) => s.hint);
  const pressIn = useSosStore((s) => s.pressIn);
  const tick = useSosStore((s) => s.tick);
  const pressOut = useSosStore((s) => s.pressOut);

  useEffect(() => {
    if (state !== 'arming') return;
    const id = setInterval(() => {
      tick(Date.now());
    }, 50);
    return () => clearInterval(id);
  }, [state, tick]);

  useEffect(() => {
    if (state === 'active') {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
    }
  }, [state]);

  const pct = Math.round(progress * 100);
  const btnSize = compact ? Math.max(48, theme.dimensions.minTouchTarget) : theme.dimensions.sosButtonSize;

  return (
    <View style={[styles.wrapper, compact && styles.compactWrapper]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={VI_STRINGS.sos.buttonA11y}
        accessibilityHint={hint ?? VI_STRINGS.sos.holdHint}
        testID={compact ? 'topbar-sos-button' : 'sos-button'}
        onPressIn={() => pressIn(Date.now())}
        onPressOut={() => pressOut()}
        style={({ pressed }) => [
          styles.button,
          {
            width: btnSize,
            height: btnSize,
            borderRadius: btnSize / 2,
            backgroundColor: theme.sosColors.bg,
            transform: [{ scale: pressed ? 0.94 : 1 }],
          },
        ]}
      >
        <AppText
          variant={compact ? 'caption' : 'label'}
          weight="700"
          color={theme.sosColors.text}
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.5}
          style={{ fontSize: compact ? 14 : 16, lineHeight: compact ? 18 : 20 }}
        >
          {state === 'arming' ? `${pct}%` : VI_STRINGS.sos.buttonLabel}
        </AppText>
      </Pressable>
      {hint && !compact ? (
        <AppText
          variant="caption"
          weight="600"
          color={theme.colors.danger}
          testID="sos-hint-text"
          style={styles.hintText}
        >
          {hint}
        </AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    shadowColor: '#DC2626',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 4,
  },
  compactWrapper: {
    shadowOpacity: 0.18,
    shadowRadius: 4,
    elevation: 2,
  },
  button: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },
  hintText: {
    textAlign: 'center',
    maxWidth: 120,
  },
});
