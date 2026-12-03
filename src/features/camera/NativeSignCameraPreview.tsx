import React from 'react';
import {
  NativeModules,
  Platform,
  UIManager,
  View,
  requireNativeComponent,
  type HostComponent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

export type ColabModelMode = 'ctc_v3' | 'isolated_20';

export interface NativeSignCameraPreviewProps {
  active: boolean;
  facing: 'front' | 'back';
  modelMode?: ColabModelMode;
  style?: StyleProp<ViewStyle>;
}

export interface VideoCandidateScore {
  label: string;
  confidence: number;
}

export interface VideoAnalysisResult {
  cancelled?: boolean;
  modelMode?: ColabModelMode;
  videoName?: string;
  durationMs?: number;
  framesAnalyzed?: number;
  handDetectionRate?: number;
  words?: string[];
  topCandidates?: VideoCandidateScore[];
  confidence?: number;
  thumbnailDataUri?: string;
}

export const BUNDLED_SAMPLE_VIDEOS = [
  { id: 'benh_vien', label: 'Bệnh viện', file: 'sign_benh_vien.mp4' },
  { id: 'cuu', label: 'Cứu', file: 'sign_cuu.mp4' },
  { id: 'an', label: 'Ăn', file: 'sign_an.mp4' },
  { id: 'xin_loi', label: 'Xin lỗi', file: 'sign_xin_loi.mp4' },
] as const;

export interface NativeSignModelInfo {
  labels: string[];
  numFrames: number;
  featureSize: number;
  featureVersion: string;
  ctcNumClasses?: number;
  ctcFeatureSize?: number;
}

const VIEW_NAME = 'SignCameraPreview';

let cachedHostComponent: HostComponent<NativeSignCameraPreviewProps> | null = null;

export function isNativeSignCameraAvailable(): boolean {
  if (Platform.OS !== 'android') {
    return false;
  }
  try {
    return Boolean(UIManager.getViewManagerConfig?.(VIEW_NAME));
  } catch {
    return false;
  }
}

function getHostComponent(): HostComponent<NativeSignCameraPreviewProps> | null {
  if (!isNativeSignCameraAvailable()) {
    return null;
  }
  if (!cachedHostComponent) {
    cachedHostComponent = requireNativeComponent<NativeSignCameraPreviewProps>(VIEW_NAME);
  }
  return cachedHostComponent;
}

export function NativeSignCameraPreview(
  props: NativeSignCameraPreviewProps
): React.ReactElement {
  const Host = getHostComponent();
  if (!Host) {
    return <View style={props.style} />;
  }
  return <Host {...props} />;
}

export async function pickAndAnalyzeVideoOnDevice(
  modelMode: ColabModelMode
): Promise<VideoAnalysisResult | null> {
  const mod = NativeModules?.SignRecognizer;
  if (!mod || typeof mod.pickAndAnalyzeVideo !== 'function') {
    return null;
  }
  return mod.pickAndAnalyzeVideo(modelMode);
}

export async function analyzeSampleVideoOnDevice(
  assetFileName: string,
  modelMode: ColabModelMode
): Promise<VideoAnalysisResult | null> {
  const mod = NativeModules?.SignRecognizer;
  if (!mod || typeof mod.analyzeSampleVideo !== 'function') {
    return null;
  }
  return mod.analyzeSampleVideo(assetFileName, modelMode);
}

export async function getNativeSignModelInfo(): Promise<NativeSignModelInfo | null> {
  const mod = NativeModules?.SignRecognizer;
  if (!mod || typeof mod.getModelInfo !== 'function') {
    return null;
  }
  return mod.getModelInfo();
}
