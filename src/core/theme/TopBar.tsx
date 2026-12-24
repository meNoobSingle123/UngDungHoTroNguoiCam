import React from 'react';
import { StyleSheet, View } from 'react-native';
import { SosButton } from '../../features/sos/SosButton.tsx';
import { useSosStore } from '../../features/sos/useSosStore.ts';
import { AppText, useAppTheme } from './ThemeProvider.tsx';

export interface TopBarProps {
  title: string;
  /** Shows compact hold-1.5s SOS button on the right (disabled in Settings where dedicated SOS block sits). */
  showSos?: boolean;
}

export function TopBar({ title, showSos = true }: TopBarProps): React.ReactElement {
  const theme = useAppTheme();
  const sosHint = useSosStore((s) => s.hint);

  return (
    <View
      style={[
        styles.container,
        { backgroundColor: theme.isHighContrast ? theme.colors.bg : '#F5F8FA' },
      ]}
    >
      <View style={styles.row}>
        <View style={styles.sideSlot} />
        <AppText
          variant="title"
          weight="700"
          numberOfLines={1}
          style={styles.title}
        >
          {title}
        </AppText>
        <View style={styles.sideSlot}>
          {showSos ? <SosButton compact /> : null}
        </View>
      </View>
      {showSos && sosHint ? (
        <AppText
          variant="caption"
          weight="600"
          color={theme.colors.danger}
          testID="topbar-sos-hint"
          style={styles.hintBanner}
        >
          {sosHint}
        </AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    paddingBottom: 4,
    paddingTop: 2,
  },
  row: {
    minHeight: 54,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
  },
  sideSlot: {
    width: 52,
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
  title: {
    flex: 1,
    textAlign: 'center',
    letterSpacing: -0.3,
  },
  hintBanner: {
    textAlign: 'center',
    paddingHorizontal: 16,
    paddingBottom: 4,
  },
});
