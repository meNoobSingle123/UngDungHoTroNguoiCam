import React, { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { CameraView, type CameraType } from 'expo-camera';
import { Ionicons } from '@expo/vector-icons';
import { VI_STRINGS } from '../../core/i18n/vi.ts';
import { AppText, useAppTheme } from '../../core/theme/ThemeProvider.tsx';

export interface LiveCameraPreviewProps {
  facing: CameraType;
  active: boolean;
  onCameraReady?: () => void;
}

/**
 * Preview-only CameraX view via expo-camera (mute=true, zero disk recording or network streaming).
 */
export function LiveCameraPreview({
  facing,
  active,
  onCameraReady,
}: LiveCameraPreviewProps): React.ReactElement {
  const theme = useAppTheme();
  const [mountError, setMountError] = useState<string | null>(null);

  useEffect(() => {
    setMountError(null);
  }, [facing, active]);

  if (mountError) {
    return (
      <View
        testID="camera-mount-error"
        style={[styles.fallbackBox, { backgroundColor: theme.colors.surface }]}
      >
        <Ionicons name="videocam-off-outline" size={28} color={theme.colors.warning} />
        <AppText variant="caption" bold color={theme.colors.text} style={styles.fallbackText}>
          {VI_STRINGS.camera.cameraUnavailable}
        </AppText>
      </View>
    );
  }

  return (
    <CameraView
      testID="live-camera-view"
      style={StyleSheet.absoluteFill}
      facing={facing}
      active={active}
      mute
      animateShutter={false}
      onCameraReady={onCameraReady}
      onMountError={(event) => {
        setMountError(event.message || VI_STRINGS.camera.cameraUnavailable);
      }}
    />
  );
}

const styles = StyleSheet.create({
  fallbackBox: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
    gap: 8,
  },
  fallbackText: {
    textAlign: 'center',
  },
});
