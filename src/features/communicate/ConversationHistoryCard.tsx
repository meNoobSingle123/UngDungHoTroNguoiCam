import React, { useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  hapticLight,
  hapticWarning,
} from '../../core/haptics/hapticFeedback.ts';
import { VI_STRINGS } from '../../core/i18n/vi.ts';
import { findLatestBySpeaker, useSystemStore } from '../../core/store/systemStatus.ts';
import { LargeTextModal } from '../../core/theme/LargeTextModal.tsx';
import { AppText, useAppTheme } from '../../core/theme/ThemeProvider.tsx';
import { speakVietnamese, stopSpeaking } from '../../core/tts/speechService.ts';
import { ConversationHistoryModal } from './ConversationHistoryModal.tsx';

export function ConversationHistoryCard(): React.ReactElement {
  const theme = useAppTheme();
  const highContrast = theme.isHighContrast;

  const history = useSystemStore((s) => s.history);
  const speechRate = useSystemStore((s) => s.speechRate);
  const isFlipped180 = useSystemStore((s) => s.isFlipped180);
  const speakingText = useSystemStore((s) => s.speakingText);
  const toggleFlip180 = useSystemStore((s) => s.toggleFlip180);
  const clearHistory = useSystemStore((s) => s.clearHistory);

  const [enlargeTarget, setEnlargeTarget] = useState<{ text: string; speaker: 'me' | 'other' } | null>(null);
  const [historyModalOpen, setHistoryModalOpen] = useState(false);
  const dialogueScrollRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);

  const recentEntries = useMemo(() => history.slice(-6), [history]);
  const latestEntry = recentEntries.length > 0 ? recentEntries[recentEntries.length - 1] : null;
  const latestMe = useMemo(() => findLatestBySpeaker(history, 'me'), [history]);
  const targetToReplay = latestEntry?.text ?? latestMe?.text ?? null;
  const targetSpeaker: 'me' | 'other' = latestEntry?.speaker ?? 'me';
  const toolFontSize = Math.min(15, theme.fonts.caption);
  const toolTextStyle = {
    fontSize: toolFontSize,
    lineHeight: Math.round(toolFontSize * 1.3),
    flexShrink: 1,
  } as const;

  const handleClear = () => {
    hapticWarning();
    stopSpeaking();
    clearHistory();
  };

  return (
    <View
      testID="conversation-history-card"
      style={[
        styles.conversationCard,
        {
          backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
          borderColor: highContrast ? theme.colors.border : 'rgba(226, 232, 240, 0.7)',
        },
      ]}
    >
      {/* Header Hội thoại */}
      <View style={styles.cardHeaderRow}>
        <View style={styles.headerTitleLeft}>
          <Ionicons name="chatbubbles-outline" size={16} color={theme.colors.primary} />
          <AppText variant="label" weight="600" color={theme.colors.textMuted}>
            Hội thoại
          </AppText>
        </View>
        <View style={styles.headerRightGroup}>
          {isFlipped180 ? (
            <View
              style={[
                styles.flipBadge,
                {
                  backgroundColor: highContrast ? theme.colors.bg : '#EDF6FB',
                  borderColor: highContrast ? theme.colors.primary : 'transparent',
                  borderWidth: highContrast ? 1 : 0,
                },
              ]}
              testID="flip-180-badge"
            >
              <Ionicons name="sync" size={11} color={theme.colors.primary} />
              <AppText variant="caption" weight="600" color={theme.colors.primary}>
                180°
              </AppText>
            </View>
          ) : null}

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Xem toàn bộ lịch sử giao tiếp"
            testID="open-history-modal-btn"
            hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
            onPress={() => {
              hapticLight();
              setHistoryModalOpen(true);
            }}
            style={[
              styles.historyChipBtn,
              {
                backgroundColor: highContrast ? theme.colors.bg : '#F1F5F9',
                borderColor: highContrast ? theme.colors.border : '#E2E8F0',
              },
            ]}
          >
            <Ionicons name="time-outline" size={14} color={theme.colors.primary} />
            <AppText variant="caption" weight="700" color={theme.colors.primary}>
              {history.length > 0 ? `Lịch sử (${history.length})` : 'Lịch sử'}
            </AppText>
          </Pressable>
        </View>
      </View>

      {/* Nội dung tin nhắn (lật nguyên khối để người đối diện đọc đúng thứ tự từ trên xuống) */}
      <View
        testID="dialogue-body"
        style={[
          styles.dialogueBody,
          isFlipped180 ? { transform: [{ rotate: '180deg' }] } : undefined,
        ]}
      >
        {recentEntries.length === 0 ? (
          <View style={styles.emptyDialogue}>
            <View
              style={[
                styles.emptyIconCircle,
                { backgroundColor: highContrast ? theme.colors.surface : '#EDF6FB' },
              ]}
            >
              <Ionicons
                name="chatbubble-ellipses-outline"
                size={24}
                color={theme.colors.primary}
              />
            </View>
            <AppText
              variant="caption"
              weight="500"
              color={theme.colors.textMuted}
              style={styles.emptyText}
            >
              {VI_STRINGS.communicate.emptyHistory}
            </AppText>
          </View>
        ) : (
          <ScrollView
            ref={dialogueScrollRef}
            nestedScrollEnabled
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.dialogueScrollContent}
            onContentSizeChange={() => {
              dialogueScrollRef.current?.scrollToEnd({ animated: false });
            }}
          >
            {recentEntries.map((item, idx) => {
              const isNewest = idx === recentEntries.length - 1;
              const isMe = item.speaker === 'me';
              return (
                <View
                  key={item.id}
                  style={[
                    styles.bubbleRow,
                    isMe ? styles.bubbleRowMe : styles.bubbleRowOther,
                  ]}
                >
                  {/* Avatar Người đối diện (bên trái) */}
                  {!isMe ? (
                    <View
                      style={[
                        styles.avatarCircle,
                        {
                          backgroundColor: highContrast ? theme.colors.surface : '#FEF3C7',
                          borderColor: highContrast ? theme.colors.border : '#FDE68A',
                        },
                      ]}
                    >
                      <Ionicons
                        name="mic"
                        size={14}
                        color={highContrast ? theme.colors.warning : '#D97706'}
                      />
                    </View>
                  ) : null}

                  {/* Bong bóng tin nhắn tương tác (chạm là đọc lại) */}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Đọc lại câu: ${item.text}`}
                    testID={`history-bubble-${idx}`}
                    onPress={() => {
                      hapticLight();
                      speakVietnamese(item.text, { rate: speechRate });
                    }}
                    style={({ pressed }) => [
                      styles.bubble,
                      isMe ? styles.bubbleMe : styles.bubbleOther,
                      {
                        backgroundColor: isMe
                          ? highContrast
                            ? theme.colors.surface
                            : '#EDF6FB'
                          : highContrast
                            ? theme.colors.surface
                            : '#FFFBEB',
                        borderColor: isMe
                          ? highContrast
                            ? theme.colors.primary
                            : '#B8D9EC'
                          : highContrast
                            ? theme.colors.border
                            : '#FDE68A',
                        opacity: pressed ? 0.85 : 1,
                      },
                    ]}
                  >
                    <View style={styles.speakerTagRow}>
                      <View style={styles.speakerTag}>
                        <AppText
                          variant="caption"
                          weight="600"
                          numberOfLines={1}
                          ellipsizeMode="tail"
                          style={{ flexShrink: 1 }}
                          color={
                            isMe
                              ? theme.colors.primary
                              : highContrast
                                ? theme.colors.warning
                                : '#B45309'
                          }
                        >
                          {isMe ? 'Tôi' : 'Người kia'}
                        </AppText>
                        <Ionicons
                          name="volume-medium-outline"
                          size={13}
                          color={
                            isMe
                              ? theme.colors.primary
                              : highContrast
                                ? theme.colors.warning
                                : '#B45309'
                          }
                        />
                      </View>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`Phóng to câu: ${item.text}`}
                        testID={`history-bubble-expand-${idx}`}
                        hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                        onPress={() => {
                          hapticLight();
                          setEnlargeTarget({ text: item.text, speaker: item.speaker });
                        }}
                        style={({ pressed }) => [
                          styles.bubbleExpandBtn,
                          {
                            backgroundColor: highContrast
                              ? theme.colors.bg
                              : isMe
                                ? '#DCEEF8'
                                : '#FEF3C7',
                            opacity: pressed ? 0.7 : 1,
                          },
                        ]}
                      >
                        <Ionicons
                          name="expand-outline"
                          size={14}
                          color={
                            isMe
                              ? theme.colors.primary
                              : highContrast
                                ? theme.colors.warning
                                : '#B45309'
                          }
                        />
                      </Pressable>
                    </View>
                    <AppText
                      variant={isNewest ? 'subhead' : 'body'}
                      weight={isNewest ? '600' : '500'}
                      color={theme.colors.text}
                      numberOfLines={3}
                      ellipsizeMode="tail"
                    >
                      {item.text}
                    </AppText>
                    {item.text.length > 90 ? (
                      <AppText
                        variant="caption"
                        weight="600"
                        color={theme.colors.primary}
                        style={{ marginTop: 2 }}
                      >
                        Chạm "Phóng to" để xem trọn câu
                      </AppText>
                    ) : null}
                  </Pressable>

                  {/* Avatar Tôi (bên phải) */}
                  {isMe ? (
                    <View
                      style={[
                        styles.avatarCircle,
                        {
                          backgroundColor: highContrast ? theme.colors.surface : '#EDF6FB',
                          borderColor: highContrast ? theme.colors.border : '#B8D9EC',
                        },
                      ]}
                    >
                      <Ionicons
                        name="person"
                        size={14}
                        color={highContrast ? theme.colors.primary : '#0369A1'}
                      />
                    </View>
                  ) : null}
                </View>
              );
            })}
          </ScrollView>
        )}
      </View>

      {/* Chỉ báo Đang phát giọng đọc & Nút Dừng đọc cho người khiếm thính */}
      {speakingText ? (
        <View
          testID="speaking-status-bar"
          style={[
            styles.speakingBar,
            {
              backgroundColor: highContrast ? theme.colors.bg : '#EDF6FB',
              borderColor: highContrast ? theme.colors.primary : '#B8D9EC',
            },
          ]}
        >
          <Ionicons name="volume-high" size={18} color={theme.colors.primary} />
          <AppText variant="caption" weight="700" color={theme.colors.primary} numberOfLines={1} style={{ flex: 1 }}>
            Đang đọc: {speakingText}
          </AppText>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Dừng đọc"
            testID="stop-speaking-btn"
            onPress={() => {
              hapticWarning();
              stopSpeaking();
            }}
            style={[
              styles.stopSpeakBtn,
              { backgroundColor: theme.colors.danger },
            ]}
          >
            <Ionicons name="stop-circle" size={14} color={theme.colors.onDanger} />
            <AppText variant="caption" weight="700" color={theme.colors.onDanger}>
              Dừng đọc
            </AppText>
          </Pressable>
        </View>
      ) : null}

      {/* Thanh công cụ hội thoại: 1 hàng gọn cân đều 4 cột */}
      <View
        testID="dialogue-toolbar"
        style={[
          styles.dialogueToolbar,
          { borderTopColor: highContrast ? theme.colors.border : theme.colors.border },
        ]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={VI_STRINGS.communicate.flip180}
          testID="flip-180-btn"
          onPress={() => {
            hapticLight();
            toggleFlip180();
          }}
          style={({ pressed }) => [
            styles.toolPill,
            {
              backgroundColor: isFlipped180
                ? highContrast
                  ? theme.colors.bg
                  : '#EDF6FB'
                : theme.colors.surface,
              borderColor: isFlipped180 ? theme.colors.primary : theme.colors.border,
              borderRadius: theme.radii.subCard,
              opacity: pressed ? 0.8 : 1,
            },
          ]}
        >
          <Ionicons
            name="sync-outline"
            size={16}
            color={isFlipped180 ? theme.colors.primary : theme.colors.text}
          />
          <AppText
            variant="caption"
            weight="600"
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.7}
            style={toolTextStyle}
            color={isFlipped180 ? theme.colors.primary : theme.colors.text}
          >
            {VI_STRINGS.communicate.flip180}
          </AppText>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Phóng to chữ lớn"
          testID="enlarge-latest-btn"
          disabled={!targetToReplay}
          onPress={() => {
            if (!targetToReplay) return;
            hapticLight();
            setEnlargeTarget({ text: targetToReplay, speaker: targetSpeaker });
          }}
          style={({ pressed }) => [
            styles.toolPill,
            {
              backgroundColor: theme.colors.surface,
              borderColor: theme.colors.border,
              borderRadius: theme.radii.subCard,
              opacity: !targetToReplay ? 0.35 : pressed ? 0.8 : 1,
            },
          ]}
        >
          <Ionicons name="expand-outline" size={16} color={theme.colors.text} />
          <AppText
            variant="caption"
            weight="600"
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.7}
            style={toolTextStyle}
          >
            Phóng to
          </AppText>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={VI_STRINGS.communicate.clear}
          testID="clear-history-btn"
          disabled={recentEntries.length === 0}
          onPress={handleClear}
          style={({ pressed }) => [
            styles.toolPill,
            {
              backgroundColor: theme.colors.surface,
              borderColor: theme.colors.border,
              borderRadius: theme.radii.subCard,
              opacity: recentEntries.length === 0 ? 0.35 : pressed ? 0.8 : 1,
            },
          ]}
        >
          <Ionicons name="trash-outline" size={16} color={theme.colors.danger} />
          <AppText
            variant="caption"
            weight="600"
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.7}
            style={toolTextStyle}
            color={theme.colors.danger}
          >
            {VI_STRINGS.communicate.clear}
          </AppText>
        </Pressable>
      </View>

      <LargeTextModal
        visible={!!enlargeTarget}
        text={enlargeTarget?.text ?? ''}
        badgeLabel={enlargeTarget?.speaker === 'other' ? 'Người kia' : 'Tôi'}
        badgeBgColor={enlargeTarget?.speaker === 'other' ? '#FEF3C7' : '#EDF6FB'}
        badgeTextColor={enlargeTarget?.speaker === 'other' ? '#B45309' : theme.colors.primary}
        onClose={() => setEnlargeTarget(null)}
      />

      <ConversationHistoryModal
        visible={historyModalOpen}
        onClose={() => setHistoryModalOpen(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  conversationCard: {
    borderWidth: 1,
    borderRadius: 20,
    padding: 12,
    gap: 8,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.04,
    shadowRadius: 10,
    elevation: 2,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerTitleLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  headerRightGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  historyChipBtn: {
    minHeight: 34,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
  },
  flipBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  dialogueBody: {
    minHeight: 168,
    maxHeight: 236,
    justifyContent: 'center',
    paddingVertical: 4,
  },
  dialogueScrollContent: {
    gap: 10,
    paddingVertical: 4,
  },
  emptyDialogue: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    paddingHorizontal: 8,
    gap: 10,
  },
  emptyIconCircle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyText: {
    flex: 1,
  },
  bubbleRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
  },
  bubbleRowMe: {
    justifyContent: 'flex-end',
  },
  bubbleRowOther: {
    justifyContent: 'flex-start',
  },
  avatarCircle: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 2,
  },
  bubble: {
    minWidth: '52%',
    maxWidth: '82%',
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 3,
    borderWidth: 1,
  },
  bubbleMe: {
    borderBottomRightRadius: 4,
  },
  bubbleOther: {
    borderBottomLeftRadius: 4,
  },
  speakerTagRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 2,
  },
  speakerTag: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  bubbleExpandBtn: {
    flexShrink: 0,
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 14,
  },
  dialogueToolbar: {
    flexDirection: 'row',
    flexWrap: 'nowrap',
    alignItems: 'stretch',
    gap: 8,
    paddingTop: 8,
    borderTopWidth: 1,
  },
  speakingBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 12,
    borderWidth: 1,
  },
  stopSpeakBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 32,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  toolPill: {
    flex: 1,
    minWidth: 0,
    overflow: 'hidden',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    minHeight: 44,
    paddingHorizontal: 6,
    paddingVertical: 6,
    borderWidth: 1,
  },
});
