import React, { useEffect, useState } from 'react';
import {
  DeviceEventEmitter,
  NativeModules,
  Platform,
  requireNativeComponent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

interface NativeSignVideoProps {
  assetPath: string;
  paused?: boolean;
  slowMotion?: boolean;
  replayToken?: number;
  style?: StyleProp<ViewStyle>;
}

interface SignVideoNativeModule {
  listAvailableVideos?: () => Promise<string[]>;
}

let cachedNativeView: React.ComponentType<NativeSignVideoProps> | null | undefined;
let cachedAvailableIds: Set<string> | null = null;
let inflightListPromise: Promise<Set<string>> | null = null;

export function resetDictionaryVideoCache(): void {
  cachedNativeView = undefined;
  cachedAvailableIds = null;
  inflightListPromise = null;
}

function getNativeSignVideoView(): React.ComponentType<NativeSignVideoProps> | null {
  if (cachedNativeView !== undefined) return cachedNativeView;
  if (Platform.OS !== 'android') {
    cachedNativeView = null;
    return null;
  }
  try {
    cachedNativeView = requireNativeComponent<NativeSignVideoProps>('HandTalkSignVideoView');
  } catch {
    cachedNativeView = null;
  }
  return cachedNativeView;
}

export async function getAvailableDictionaryVideoIds(): Promise<Set<string>> {
  if (cachedAvailableIds) return cachedAvailableIds;
  if (inflightListPromise) return inflightListPromise;

  const mod = NativeModules?.HandTalkSignVideo as SignVideoNativeModule | undefined;
  if (Platform.OS !== 'android' || !mod?.listAvailableVideos) {
    cachedAvailableIds = new Set();
    return cachedAvailableIds;
  }

  inflightListPromise = mod
    .listAvailableVideos()
    .then((ids) => {
      cachedAvailableIds = new Set(Array.isArray(ids) ? ids : []);
      return cachedAvailableIds;
    })
    .catch(() => {
      cachedAvailableIds = new Set();
      return cachedAvailableIds;
    });
  return inflightListPromise;
}

export function useHasDictionaryVideo(wordId: string): boolean {
  const [hasVideo, setHasVideo] = useState<boolean>(
    () => cachedAvailableIds?.has(wordId) ?? false
  );

  useEffect(() => {
    let mounted = true;
    void getAvailableDictionaryVideoIds().then((set) => {
      if (mounted) {
        setHasVideo(set.has(wordId));
      }
    });
    return () => {
      mounted = false;
    };
  }, [wordId]);

  return hasVideo;
}

export function SignVideoPlayer({
  wordId,
  paused = false,
  slowMotion = false,
  replayToken = 0,
  onCompleted,
  style,
}: {
  wordId: string;
  paused?: boolean;
  slowMotion?: boolean;
  replayToken?: number;
  onCompleted?: () => void;
  style?: StyleProp<ViewStyle>;
}): React.ReactElement | null {
  const assetPath = `dictionary-videos/${wordId}.mp4`;

  useEffect(() => {
    if (!onCompleted) return;
    const sub = DeviceEventEmitter.addListener(
      'HandTalkSignVideoCompleted',
      (payload?: { assetPath?: string }) => {
        if (!payload?.assetPath || payload.assetPath === assetPath) {
          onCompleted();
        }
      }
    );
    return () => {
      sub?.remove();
    };
  }, [assetPath, onCompleted]);

  const NativeView = getNativeSignVideoView();
  if (!NativeView) return null;
  return (
    <NativeView
      assetPath={assetPath}
      paused={paused}
      slowMotion={slowMotion}
      replayToken={replayToken}
      style={style}
    />
  );
}
