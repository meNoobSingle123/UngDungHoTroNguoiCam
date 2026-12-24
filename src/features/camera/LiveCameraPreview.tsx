import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { CameraView, type CameraType } from 'expo-camera';
import { Ionicons } from '@expo/vector-icons';
import { VI_STRINGS } from '../../core/i18n/vi.ts';
import { AppText, useAppTheme } from '../../core/theme/ThemeProvider.tsx';
import { HandPoseSkeletonOverlay } from './HandPoseSkeletonOverlay.tsx';
import {
  getNativeCameraPreviewComponent,
  subscribeSkeletonOverlay,
  type FaceExpressionData,
  type RecognizerSkeletonFrame,
} from './nativeSignRecognizer.ts';

export interface LiveCameraPreviewProps {
  facing: CameraType;
  active: boolean;
  onCameraReady?: () => void;
  onFaceExpressionChange?: (face: FaceExpressionData | null) => void;
}

/**
 * Preview-only CameraX view (zero disk recording or network streaming) with in-RAM hand/pose/face overlay.
 */
export function LiveCameraPreview({
  facing,
  active,
  onCameraReady,
  onFaceExpressionChange,
}: LiveCameraPreviewProps): React.ReactElement {
  const theme = useAppTheme();
  const [mountError, setMountError] = useState<string | null>(null);
  const [skeleton, setSkeleton] = useState<RecognizerSkeletonFrame | null>(null);
  const lastFaceKeyRef = useRef<string>('none');
  const faceCallbackRef = useRef(onFaceExpressionChange);
  faceCallbackRef.current = onFaceExpressionChange;

  useEffect(() => {
    setMountError(null);
  }, [facing, active]);

  useEffect(() => {
    if (!active) {
      setSkeleton(null);
      if (lastFaceKeyRef.current !== 'none') {
        lastFaceKeyRef.current = 'none';
        faceCallbackRef.current?.(null);
      }
      return;
    }
    return subscribeSkeletonOverlay((frame) => {
      setSkeleton(frame);
      const face = frame.face ?? null;
      const key = face
        ? `${face.expression}:${face.isQuestion ? 1 : 0}:${face.isNegation ? 1 : 0}`
        : 'none';
      if (key !== lastFaceKeyRef.current) {
        lastFaceKeyRef.current = key;
        faceCallbackRef.current?.(face);
      }
    });
  }, [active]);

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

  const NativePreview = getNativeCameraPreviewComponent();
  if (NativePreview) {
    return (
      <View style={StyleSheet.absoluteFill} pointerEvents="none">
        <NativePreview
          testID="live-camera-view"
          style={StyleSheet.absoluteFill}
          facing={facing === 'back' ? 'back' : 'front'}
          active={active}
        />
        <HandPoseSkeletonOverlay skeleton={skeleton} active={active} nativeCanvasEnabled />
      </View>
    );
  }

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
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
      <HandPoseSkeletonOverlay skeleton={skeleton} active={active} />
    </View>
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
