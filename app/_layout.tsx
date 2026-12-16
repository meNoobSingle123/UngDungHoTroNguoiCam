import React, { useEffect, useState } from 'react';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useCardsStore } from '../src/core/db/cardsStorage.ts';
import { useSystemStore } from '../src/core/store/systemStatus.ts';
import { LaunchSplashView } from '../src/core/theme/LaunchSplashView.tsx';
import { ThemeProvider, useAppTheme } from '../src/core/theme/ThemeProvider.tsx';
import { hasVietnameseVoice, preloadVietnameseVoices } from '../src/core/tts/speechService.ts';
import { bootstrapCloudAuth } from '../src/features/auth/accountSyncService.ts';
import { OnboardingModal } from '../src/features/onboarding/OnboardingModal.tsx';
import { SosOverlay } from '../src/features/sos/SosOverlay.tsx';

declare const __DEV__: boolean | undefined;

const MIN_LAUNCH_SPLASH_MS = 1350;

SplashScreen.preventAutoHideAsync().catch(() => {});

function RootShell(): React.ReactElement {
  const theme = useAppTheme();
  const hydrateSqlite = useCardsStore((s) => s.hydrateSqlite);
  const setStatusLight = useSystemStore((s) => s.setStatusLight);
  const onboardingStatus = useSystemStore((s) => s.onboardingStatus);
  const [ready, setReady] = useState(false);
  const [loadingStage, setLoadingStage] = useState('Đang nạp thẻ câu, cài đặt và giọng đọc...');

  useEffect(() => {
    if (typeof __DEV__ !== 'undefined' && __DEV__) {
      try {
        const DevMenu = require('expo-dev-menu');
        DevMenu.setToolsButtonVisible?.(true);
      } catch {}
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    // Hide native splash immediately so our branded HandTalk launch screen is visible cleanly (Zalo-style).
    SplashScreen.hideAsync().catch(() => {});

    // Warm up TTS voices in parallel with SQLite hydration.
    preloadVietnameseVoices();
    const minWaitMs = theme.reduceMotion ? 450 : MIN_LAUNCH_SPLASH_MS;
    const minDelay = new Promise<void>((resolve) => {
      setTimeout(resolve, minWaitMs);
    });

    const hydrateTask = hydrateSqlite()
      .catch(() => {})
      .then(() => {
        // Restore saved cloud auth session asynchronously without delaying offline launch.
        bootstrapCloudAuth().catch(() => {});
        if (mounted) {
          setLoadingStage('Sẵn sàng giao tiếp ngoại tuyến');
        }
      });

    Promise.all([hydrateTask, minDelay]).finally(() => {
      if (mounted) {
        setReady(true);
      }
      hasVietnameseVoice()
        .then((ok) => {
          if (!ok) {
            setStatusLight('attention');
          }
        })
        .catch(() => {});
    });

    return () => {
      mounted = false;
    };
  }, [hydrateSqlite, setStatusLight, theme.reduceMotion]);

  if (!ready) {
    return <LaunchSplashView statusText={loadingStage} />;
  }

  return (
    <>
      <StatusBar style={theme.isHighContrast ? 'light' : 'dark'} />
      <Stack screenOptions={{ headerShown: false }}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen
          name="word-detail"
          options={{
            animation: 'slide_from_right',
          }}
        />
      </Stack>
      <OnboardingModal
        visible={ready && onboardingStatus === 'pending'}
        onClose={() => {}}
      />
      <SosOverlay />
    </>
  );
}

export default function RootLayout(): React.ReactElement {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <RootShell />
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
