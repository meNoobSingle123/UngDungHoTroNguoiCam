import React, { useEffect, useState } from 'react';
import {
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
  style?: StyleProp<ViewStyle>;
}

interface SignVideoNativeModule {
  listAvailableVideos?: () => Promise<string[]>;
}

let cachedNativeView: React.ComponentType<NativeSignVideoProps> | null | undefined;
let cachedAvailableIds: Set<string> | null = null;
let inflightListPromise: Promise<Set<string>> | null = null;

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
  style,
}: {
  wordId: string;
  paused?: boolean;
  slowMotion?: boolean;
  style?: StyleProp<ViewStyle>;
}): React.ReactElement | null {
  const NativeView = getNativeSignVideoView();
  if (!NativeView) return null;
  return (
    <NativeView
      assetPath={`dictionary-videos/${wordId}.mp4`}
      paused={paused}
      slowMotion={slowMotion}
      style={style}
    />
  );
}
