import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Tabs } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { VI_STRINGS } from '../../src/core/i18n/vi.ts';
import { useSystemStore } from '../../src/core/store/systemStatus.ts';
import { useAppTheme } from '../../src/core/theme/ThemeProvider.tsx';

type IoniconsName = React.ComponentProps<typeof Ionicons>['name'];

export default function TabsLayout(): React.ReactElement {
  const theme = useAppTheme();
  const highContrast = theme.isHighContrast;
  const fontLevel = useSystemStore((s) => s.fontLevel);
  const insets = useSafeAreaInsets();
  const tabBottomOffset = Math.max(12, insets.bottom + 8);
  const isLargeFont = fontLevel === 'large' || fontLevel === 'max';
  const tabHeight = isLargeFont ? 76 : 70;
  const tabIconSize = isLargeFont ? 23 : 21;
  const tabLabelSize = isLargeFont ? 13 : 12;

  const renderIcon = (focusedIcon: IoniconsName, defaultIcon: IoniconsName) =>
    ({ focused }: { focused: boolean; size: number }) => {
      const iconColor = focused
        ? highContrast
          ? '#000000'
          : theme.colors.primary
        : theme.colors.textMuted;

      return (
        <View
          style={[
            styles.iconWrapper,
            focused && {
              backgroundColor: highContrast ? theme.colors.primary : '#EDF6FB',
            },
          ]}
        >
          <Ionicons
            name={focused ? focusedIcon : defaultIcon}
            size={tabIconSize}
            color={iconColor}
          />
        </View>
      );
    };

  return (
    <Tabs
      detachInactiveScreens={false}
      screenOptions={{
        headerShown: false,
        animation: 'none',
        lazy: false,
        sceneStyle: {
          backgroundColor: highContrast ? theme.colors.bg : '#F5F8FA',
        },
        tabBarActiveTintColor: theme.colors.primary,
        tabBarInactiveTintColor: theme.colors.textMuted,
        tabBarAllowFontScaling: false,
        tabBarStyle: [
          styles.floatingBar,
          {
            height: tabHeight,
            bottom: tabBottomOffset,
            backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
            borderColor: highContrast ? theme.colors.border : 'rgba(226, 232, 240, 0.8)',
          },
        ],
        tabBarItemStyle: styles.tabItem,
        tabBarLabelStyle: [styles.tabLabel, { fontSize: tabLabelSize }],
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: VI_STRINGS.tabs.communicate,
          tabBarIcon: renderIcon('chatbubbles', 'chatbubbles-outline'),
        }}
      />
      <Tabs.Screen
        name="cards"
        options={{
          title: VI_STRINGS.tabs.cards,
          tabBarIcon: renderIcon('albums', 'albums-outline'),
        }}
      />
      <Tabs.Screen
        name="dictionary"
        options={{
          title: VI_STRINGS.tabs.dictionary,
          tabBarIcon: renderIcon('book', 'book-outline'),
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: VI_STRINGS.tabs.settings,
          tabBarIcon: renderIcon('settings', 'settings-outline'),
        }}
      />
    </Tabs>
  );
}

const styles = StyleSheet.create({
  floatingBar: {
    position: 'absolute',
    bottom: 14,
    left: 16,
    right: 16,
    height: 68,
    borderRadius: 30,
    borderWidth: 1,
    paddingTop: 8,
    paddingBottom: 8,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.08,
    shadowRadius: 20,
    elevation: 8,
  },
  tabItem: {
    paddingVertical: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconWrapper: {
    width: 38,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 2,
  },
  tabLabel: {
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: -0.1,
  },
});
