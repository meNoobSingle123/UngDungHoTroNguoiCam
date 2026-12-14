import React, { useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useCardsStore } from '../../core/db/cardsStorage.ts';
import { hapticLight } from '../../core/haptics/hapticFeedback.ts';
import { VI_STRINGS } from '../../core/i18n/vi.ts';
import { AppText, useAppTheme } from '../../core/theme/ThemeProvider.tsx';

interface QuickRepliesBarProps {
  onSelectReply: (text: string) => void;
}

export function QuickRepliesBar({ onSelectReply }: QuickRepliesBarProps): React.ReactElement {
  const theme = useAppTheme();
  const highContrast = theme.isHighContrast;
  const pinnedCards = useCardsStore((s) => s.pinnedCards);

  const quickReplies = useMemo(
    () => [...VI_STRINGS.communicate.quickReplies, ...pinnedCards.map((c) => c.content)],
    [pinnedCards]
  );

  return (
    <View style={styles.sectionWrapper} testID="quick-replies-bar">
      <AppText
        variant="caption"
        weight="600"
        color={theme.colors.textMuted}
        style={styles.sectionLabel}
      >
        PHẢN HỒI NHANH
      </AppText>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.quickChipsScroll}
      >
        {quickReplies.map((phrase, idx) => (
          <Pressable
            key={`${phrase}-${idx}`}
            accessibilityRole="button"
            accessibilityLabel={phrase}
            testID={`quick-reply-chip-${idx}`}
            onPress={() => {
              hapticLight();
              onSelectReply(phrase);
            }}
            style={({ pressed }) => [
              styles.quickPill,
              {
                minHeight: theme.dimensions.quickReplyMinHeight,
                backgroundColor: highContrast ? theme.colors.surface : theme.colors.bg,
                borderColor: theme.colors.border,
                borderRadius: theme.radii.chip,
                opacity: pressed ? 0.82 : 1,
              },
            ]}
          >
            <AppText variant="label" weight="600" color={theme.colors.text}>
              {phrase}
            </AppText>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  sectionWrapper: {
    gap: 6,
  },
  sectionLabel: {
    paddingHorizontal: 4,
    letterSpacing: 0.5,
  },
  quickChipsScroll: {
    gap: 8,
    paddingVertical: 2,
  },
  quickPill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderWidth: 1,
  },
});
