import React, { useMemo, useState } from 'react';
import {
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { hapticLight, hapticWarning } from '../../core/haptics/hapticFeedback.ts';
import { useSystemStore, type ConversationEntry } from '../../core/store/systemStatus.ts';
import { LargeTextModal } from '../../core/theme/LargeTextModal.tsx';
import { AppText, useAppTheme } from '../../core/theme/ThemeProvider.tsx';
import { speakVietnamese, stopSpeaking } from '../../core/tts/speechService.ts';

export interface ConversationHistoryModalProps {
  visible: boolean;
  onClose: () => void;
}

type SpeakerFilter = 'all' | 'me' | 'other';

function formatTimeLabel(tMs: number): string {
  const d = new Date(tMs);
  if (Number.isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const now = new Date();
  const isToday =
    d.getDate() === now.getDate() &&
    d.getMonth() === now.getMonth() &&
    d.getFullYear() === now.getFullYear();
  return isToday ? `${hh}:${mm}` : `${hh}:${mm} · ${dd}/${mo}`;
}

/**
 * Full offline conversation history viewer: search, filter by speaker,
 * tap any message to speak aloud, enlarge to 180° Cardzilla view, or delete.
 */
export function ConversationHistoryModal({
  visible,
  onClose,
}: ConversationHistoryModalProps): React.ReactElement | null {
  const theme = useAppTheme();
  const highContrast = theme.isHighContrast;

  const history = useSystemStore((s) => s.history);
  const speechRate = useSystemStore((s) => s.speechRate);
  const speakingText = useSystemStore((s) => s.speakingText);
  const removeHistoryEntry = useSystemStore((s) => s.removeHistoryEntry);
  const clearHistory = useSystemStore((s) => s.clearHistory);

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<SpeakerFilter>('all');
  const [enlargeItem, setEnlargeItem] = useState<ConversationEntry | null>(null);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...history]
      .reverse()
      .filter((entry) => {
        if (filter !== 'all' && entry.speaker !== filter) return false;
        if (q && !entry.text.toLowerCase().includes(q)) return false;
        return true;
      });
  }, [history, filter, query]);

  if (!visible) return null;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView
        testID="conversation-history-modal"
        edges={['top', 'bottom']}
        style={[
          styles.root,
          { backgroundColor: highContrast ? theme.colors.bg : '#F5F8FA' },
        ]}
      >
        <View
          style={[
            styles.header,
            {
              backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
              borderBottomColor: theme.colors.border,
            },
          ]}
        >
          <View style={styles.headerTitleCol}>
            <AppText variant="title" weight="700" color={theme.colors.text}>
              Lịch sử giao tiếp
            </AppText>
            <AppText variant="caption" color={theme.colors.textMuted}>
              Lưu riêng trên máy ({history.length} câu)
            </AppText>
          </View>

          <View style={styles.headerRight}>
            {history.length > 0 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Xóa toàn bộ lịch sử giao tiếp"
                testID="history-modal-clear-all-btn"
                onPress={() => {
                  hapticWarning();
                  stopSpeaking();
                  clearHistory();
                }}
                style={[
                  styles.clearAllBtn,
                  {
                    borderColor: theme.colors.danger,
                    backgroundColor: highContrast ? theme.colors.bg : '#FEF2F2',
                  },
                ]}
              >
                <Ionicons name="trash-outline" size={16} color={theme.colors.danger} />
                <AppText variant="caption" weight="700" color={theme.colors.danger}>
                  Xóa hết
                </AppText>
              </Pressable>
            ) : null}

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Đóng lịch sử giao tiếp"
              testID="history-modal-close-btn"
              onPress={() => {
                hapticLight();
                onClose();
              }}
              style={[
                styles.closeBtn,
                {
                  backgroundColor: highContrast ? theme.colors.bg : '#F1F5F9',
                  borderColor: highContrast ? theme.colors.border : 'transparent',
                  borderWidth: highContrast ? 1 : 0,
                },
              ]}
            >
              <Ionicons name="close" size={22} color={theme.colors.text} />
            </Pressable>
          </View>
        </View>

        <View style={styles.controlsWrap}>
          <View
            style={[
              styles.searchBar,
              {
                backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
                borderColor: theme.colors.border,
              },
            ]}
          >
            <Ionicons name="search-outline" size={18} color={theme.colors.textMuted} />
            <TextInput
              allowFontScaling={false}
              testID="history-search-input"
              value={query}
              onChangeText={setQuery}
              placeholder="Tìm lại câu đã nói..."
              placeholderTextColor={theme.colors.textMuted}
              style={[
                styles.searchInput,
                { fontSize: theme.fonts.label, color: theme.colors.text },
              ]}
            />
            {query.length > 0 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Xóa từ khóa tìm kiếm"
                onPress={() => setQuery('')}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <Ionicons name="close-circle" size={18} color={theme.colors.textMuted} />
              </Pressable>
            ) : null}
          </View>

          <View style={styles.filterRow}>
            {(
              [
                { id: 'all', label: 'Tất cả' },
                { id: 'me', label: 'Tôi nói' },
                { id: 'other', label: 'Người đối diện' },
              ] as const
            ).map((opt) => {
              const active = filter === opt.id;
              return (
                <Pressable
                  key={opt.id}
                  accessibilityRole="button"
                  accessibilityLabel={`Lọc ${opt.label}`}
                  testID={`history-filter-${opt.id}`}
                  onPress={() => {
                    hapticLight();
                    setFilter(opt.id);
                  }}
                  style={[
                    styles.filterChip,
                    {
                      backgroundColor: active
                        ? theme.colors.primary
                        : highContrast
                          ? theme.colors.surface
                          : '#FFFFFF',
                      borderColor: active ? theme.colors.primary : theme.colors.border,
                    },
                  ]}
                >
                  <AppText
                    variant="caption"
                    weight="700"
                    color={active ? theme.colors.onPrimary : theme.colors.text}
                  >
                    {opt.label}
                  </AppText>
                </Pressable>
              );
            })}
          </View>
        </View>

        <FlatList
          data={filteredItems}
          keyExtractor={(item) => item.id}
          removeClippedSubviews={false}
          contentContainerStyle={styles.listContent}
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Ionicons name="time-outline" size={36} color={theme.colors.textMuted} />
              <AppText variant="body" weight="600" color={theme.colors.text} style={styles.centerText}>
                {history.length === 0
                  ? 'Chưa có lịch sử giao tiếp'
                  : 'Không tìm thấy câu phù hợp'}
              </AppText>
              <AppText variant="caption" color={theme.colors.textMuted} style={styles.centerText}>
                Các câu bạn ra ký hiệu, gõ phím, chạm thẻ hoặc người đối diện trả lời sẽ tự lưu tại đây.
              </AppText>
            </View>
          }
          renderItem={({ item }) => {
            const isMe = item.speaker === 'me';
            const isSpeaking = speakingText === item.text.trim() && item.text.trim().length > 0;
            return (
              <View
                testID={`history-modal-item-${item.id}`}
                style={[
                  styles.entryCard,
                  {
                    backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
                    borderColor: isSpeaking ? theme.colors.danger : theme.colors.border,
                  },
                ]}
              >
                <View style={styles.entryTopRow}>
                  <View
                    style={[
                      styles.speakerBadge,
                      {
                        backgroundColor: isMe
                          ? highContrast
                            ? theme.colors.bg
                            : '#EDF6FB'
                          : highContrast
                            ? theme.colors.bg
                            : '#FEF3C7',
                      },
                    ]}
                  >
                    <AppText
                      variant="caption"
                      weight="700"
                      color={isMe ? theme.colors.primary : highContrast ? theme.colors.warning : '#92400E'}
                    >
                      {isMe ? 'Tôi' : 'Người đối diện'}
                    </AppText>
                  </View>
                  <AppText variant="caption" color={theme.colors.textMuted}>
                    {formatTimeLabel(item.tMs)}
                  </AppText>
                </View>

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Đọc lại: ${item.text}`}
                  onPress={() => {
                    hapticLight();
                    if (isSpeaking) {
                      stopSpeaking();
                    } else {
                      speakVietnamese(item.text, { rate: speechRate });
                    }
                  }}
                >
                  <AppText variant="subhead" weight="600" color={theme.colors.text}>
                    {item.text}
                  </AppText>
                </Pressable>

                <View style={[styles.entryActions, { borderTopColor: theme.colors.border }]}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={isSpeaking ? 'Dừng đọc' : 'Đọc câu này'}
                    onPress={() => {
                      hapticLight();
                      if (isSpeaking) {
                        stopSpeaking();
                      } else {
                        speakVietnamese(item.text, { rate: speechRate });
                      }
                    }}
                    style={styles.entryActionBtn}
                  >
                    <Ionicons
                      name={isSpeaking ? 'stop-circle' : 'volume-high-outline'}
                      size={16}
                      color={isSpeaking ? theme.colors.danger : theme.colors.primary}
                    />
                    <AppText
                      variant="caption"
                      weight="600"
                      color={isSpeaking ? theme.colors.danger : theme.colors.primary}
                    >
                      {isSpeaking ? 'Dừng' : 'Đọc'}
                    </AppText>
                  </Pressable>

                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Phóng to chữ lớn"
                    onPress={() => {
                      hapticLight();
                      setEnlargeItem(item);
                    }}
                    style={styles.entryActionBtn}
                  >
                    <Ionicons name="expand-outline" size={16} color={theme.colors.text} />
                    <AppText variant="caption" weight="600" color={theme.colors.text}>
                      Chữ lớn
                    </AppText>
                  </Pressable>

                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Xóa câu này khỏi lịch sử"
                    onPress={() => {
                      hapticWarning();
                      removeHistoryEntry(item.id);
                    }}
                    style={styles.entryActionBtn}
                  >
                    <Ionicons name="trash-outline" size={16} color={theme.colors.danger} />
                    <AppText variant="caption" weight="600" color={theme.colors.danger}>
                      Xóa
                    </AppText>
                  </Pressable>
                </View>
              </View>
            );
          }}
        />

        <LargeTextModal
          visible={!!enlargeItem}
          text={enlargeItem?.text ?? ''}
          badgeLabel={enlargeItem?.speaker === 'other' ? 'Người đối diện' : 'Tôi'}
          badgeBgColor={enlargeItem?.speaker === 'other' ? '#FEF3C7' : '#EDF6FB'}
          badgeTextColor={enlargeItem?.speaker === 'other' ? '#B45309' : theme.colors.primary}
          onClose={() => setEnlargeItem(null)}
        />
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    gap: 10,
  },
  headerTitleCol: {
    flex: 1,
    gap: 2,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  clearAllBtn: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  closeBtn: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  controlsWrap: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 8,
    gap: 10,
  },
  searchBar: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    borderRadius: 14,
    borderWidth: 1,
  },
  searchInput: {
    flex: 1,
    paddingVertical: 10,
  },
  filterRow: {
    flexDirection: 'row',
    gap: 8,
  },
  filterChip: {
    minHeight: 40,
    paddingHorizontal: 14,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  listContent: {
    paddingHorizontal: 16,
    paddingBottom: 28,
    gap: 10,
  },
  emptyBox: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 56,
    paddingHorizontal: 24,
    gap: 8,
  },
  centerText: {
    textAlign: 'center',
  },
  entryCard: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 14,
    gap: 10,
  },
  entryTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  speakerBadge: {
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 8,
  },
  entryActions: {
    flexDirection: 'row',
    alignItems: 'center',
    borderTopWidth: 1,
    paddingTop: 8,
    gap: 8,
  },
  entryActionBtn: {
    flex: 1,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    borderRadius: 10,
  },
});
