import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { VI_STRINGS } from '../../core/i18n/vi.ts';
import type { PermissionCheckState } from '../../core/store/systemStatus.ts';
import { AppText, useAppTheme } from '../../core/theme/ThemeProvider.tsx';

export interface CameraPermissionCardProps {
  permissionState: PermissionCheckState;
  requesting?: boolean;
  onRequestPermission: () => void;
  onOpenSettings: () => void;
  onRecheck: () => void;
  testID?: string;
}

/**
 * Google Play Prominent Disclosure & Camera permission prompt card for Deaf accessibility.
 */
export function CameraPermissionCard({
  permissionState,
  requesting = false,
  onRequestPermission,
  onOpenSettings,
  onRecheck,
  testID = 'camera-permission-disclosure',
}: CameraPermissionCardProps): React.ReactElement {
  const theme = useAppTheme();
  const isBlocked = permissionState === 'never_ask_again';
  const isDenied = permissionState === 'denied';

  return (
    <View
      testID={testID}
      style={[
        styles.card,
        {
          backgroundColor: theme.colors.surface,
          borderColor: isBlocked || isDenied ? theme.colors.warning : theme.colors.border,
          borderRadius: theme.radii.card,
          padding: theme.spacing.lg,
          gap: theme.spacing.md,
        },
      ]}
    >
      <View style={styles.iconRow}>
        <View
          style={[
            styles.iconCircle,
            {
              backgroundColor: theme.colors.bg,
              borderColor: theme.colors.primary,
            },
          ]}
        >
          <Ionicons name="videocam-outline" size={28} color={theme.colors.primary} />
        </View>
        <View style={{ flex: 1, gap: 4 }}>
          <AppText variant="subhead" bold color={theme.colors.text}>
            {VI_STRINGS.camera.disclosureTitle}
          </AppText>
          <AppText variant="caption" color={theme.colors.textMuted}>
            {VI_STRINGS.camera.disclosureBody}
          </AppText>
        </View>
      </View>

      <View
        style={[
          styles.privacyBox,
          {
            backgroundColor: theme.colors.bg,
            borderColor: theme.colors.border,
            borderRadius: theme.radii.subCard,
            padding: theme.spacing.md,
          },
        ]}
      >
        <Ionicons name="shield-checkmark-outline" size={18} color={theme.colors.success} />
        <AppText variant="caption" bold color={theme.colors.text} style={{ flex: 1 }}>
          {VI_STRINGS.camera.disclosurePrivacy}
        </AppText>
      </View>

      {isBlocked || isDenied ? (
        <View style={styles.warningRow}>
          <Ionicons name="alert-circle-outline" size={18} color={theme.colors.warning} />
          <AppText variant="caption" bold color={theme.colors.warning} style={{ flex: 1 }}>
            {isBlocked
              ? VI_STRINGS.camera.disclosurePermanentHint
              : VI_STRINGS.camera.disclosureDeniedHint}
          </AppText>
        </View>
      ) : null}

      <View style={styles.actionsCol}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            isBlocked
              ? VI_STRINGS.camera.disclosureSettingsButton
              : VI_STRINGS.camera.disclosureAllowButton
          }
          testID={isBlocked ? 'camera-permission-settings-btn' : 'camera-permission-allow-btn'}
          disabled={requesting}
          onPress={isBlocked ? onOpenSettings : onRequestPermission}
          style={({ pressed }) => [
            styles.primaryBtn,
            {
              minHeight: theme.dimensions.primaryActionMinHeight,
              borderRadius: theme.radii.button,
              backgroundColor: theme.colors.primary,
              opacity: requesting ? 0.65 : pressed ? 0.9 : 1,
            },
          ]}
        >
          <Ionicons
            name={isBlocked ? 'settings-outline' : 'camera-outline'}
            size={20}
            color={theme.colors.onPrimary}
          />
          <AppText variant="body" bold color={theme.colors.onPrimary}>
            {isBlocked
              ? VI_STRINGS.camera.disclosureSettingsButton
              : VI_STRINGS.camera.disclosureAllowButton}
          </AppText>
        </Pressable>

        {isBlocked ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={VI_STRINGS.camera.disclosureRetryButton}
            testID="camera-permission-recheck-btn"
            onPress={onRecheck}
            style={({ pressed }) => [
              styles.secondaryBtn,
              {
                minHeight: theme.dimensions.minTouchTarget,
                borderRadius: theme.radii.button,
                backgroundColor: theme.colors.bg,
                borderColor: theme.colors.border,
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <Ionicons name="refresh-outline" size={18} color={theme.colors.text} />
            <AppText variant="label" bold color={theme.colors.text}>
              {VI_STRINGS.camera.disclosureRetryButton}
            </AppText>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
  },
  iconRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  iconCircle: {
    width: 52,
    height: 52,
    borderRadius: 26,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  privacyBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
  },
  warningRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  actionsCol: {
    gap: 8,
  },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 16,
  },
  secondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderWidth: 1,
    paddingHorizontal: 14,
  },
});
