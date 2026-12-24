import React, { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  FlatList,
  Keyboard,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaInsetsContext, SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useCardsStore } from '../../src/core/db/cardsStorage.ts';
import {
  hapticLight,
  hapticSuccess,
  hapticWarning,
} from '../../src/core/haptics/hapticFeedback.ts';
import { VI_STRINGS } from '../../src/core/i18n/vi.ts';
import { useSystemStore } from '../../src/core/store/systemStatus.ts';
import { LargeTextModal } from '../../src/core/theme/LargeTextModal.tsx';
import { LoadingBanner, SkeletonCard } from '../../src/core/theme/LoadingState.tsx';
import { AppText, useAppTheme } from '../../src/core/theme/ThemeProvider.tsx';
import { TopBar } from '../../src/core/theme/TopBar.tsx';
import { speakVietnamese, stopSpeaking } from '../../src/core/tts/speechService.ts';
import type { CardFilterScope } from '../../src/features/cards/cardStore.ts';

export default function CardsTab(): React.ReactElement {
  const theme = useAppTheme();
  const highContrast = theme.isHighContrast;
  const insets = useContext(SafeAreaInsetsContext);
  const fontLevel = useSystemStore((s) => s.fontLevel);
  const speechRate = useSystemStore((s) => s.speechRate);
  const speakingText = useSystemStore((s) => s.speakingText);
  const addHistoryEntry = useSystemStore((s) => s.addHistoryEntry);
  const stackUndoActions = fontLevel === 'large' || fontLevel === 'max';
  const snackbarBottom = Math.max(12, (insets?.bottom ?? 0) + 8) + 78;

  const revision = useCardsStore((s) => s.revision);
  const lastError = useCardsStore((s) => s.lastError);
  const undoUntil = useCardsStore((s) => s.undoAvailableUntilMs);
  const undoInfo = useCardsStore((s) => s.undoInfo);
  const isHydrating = useCardsStore((s) => s.isHydrating);
  const isSyncing = useCardsStore((s) => s.isSyncing);
  const listCards = useCardsStore((s) => s.listCards);
  const createCard = useCardsStore((s) => s.createCard);
  const editCard = useCardsStore((s) => s.editCard);
  const deleteCard = useCardsStore((s) => s.deleteCard);
  const deleteCards = useCardsStore((s) => s.deleteCards);
  const undoDelete = useCardsStore((s) => s.undoDelete);
  const dismissUndo = useCardsStore((s) => s.dismissUndo);
  const togglePin = useCardsStore((s) => s.togglePin);
  const clearError = useCardsStore((s) => s.clearError);

  const [scope, setScope] = useState<CardFilterScope>('mine');
  const [selectedTopic, setSelectedTopic] = useState<string | undefined>(undefined);
  const [query, setQuery] = useState('');

  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftContent, setDraftContent] = useState('');
  const [draftTopic, setDraftTopic] = useState<string>('');
  const [customTopic, setCustomTopic] = useState<string>('');
  const [draftPinned, setDraftPinned] = useState(false);
  const [keyboardHeight, setKeyboardHeight] = useState(0);

  const [presentingCardId, setPresentingCardId] = useState<string | null>(null);

  useEffect(() => {
    const showSub = Keyboard.addListener('keyboardDidShow', (e) => {
      setKeyboardHeight(e.endCoordinates?.height ?? 0);
    });
    const hideSub = Keyboard.addListener('keyboardDidHide', () => {
      setKeyboardHeight(0);
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  // Auto-hide the floating Undo toast after the 6-second window expires if user does not tap.
  useEffect(() => {
    if (!undoUntil) return;
    const remainingMs = Math.max(0, undoUntil - Date.now());
    const timer = setTimeout(() => {
      dismissUndo();
    }, remainingMs);
    const maybeTimer = timer as unknown as { unref?: () => void };
    maybeTimer.unref?.();
    return () => {
      clearTimeout(timer);
    };
  }, [undoUntil, dismissUndo]);

  const allVisibleCards = useMemo(() => listCards({ scope: 'all' }), [listCards, revision]);
  const presentingCard = useMemo(
    () => (presentingCardId ? allVisibleCards.find((c) => c.id === presentingCardId) ?? null : null),
    [allVisibleCards, presentingCardId]
  );

  const allFilterTopics = useMemo(() => {
    const base: string[] = [...VI_STRINGS.cards.topics];
    for (const c of allVisibleCards) {
      if (c.topic && !base.includes(c.topic)) {
        base.push(c.topic);
      }
    }
    return base;
  }, [allVisibleCards]);

  const visibleCards = useMemo(() => {
    const raw = listCards({ scope, topic: selectedTopic, query });
    return [...raw].sort((a, b) => {
      if (a.isDefault !== b.isDefault) return a.isDefault ? 1 : -1;
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  }, [listCards, scope, selectedTopic, query, revision]);

  const selectablePersonalIds = useMemo(
    () => visibleCards.filter((c) => !c.isDefault).map((c) => c.id),
    [visibleCards]
  );
  const showUndo = undoUntil !== null && undoInfo !== null && Date.now() <= undoUntil;

  const toggleSelectId = useCallback((id: string) => {
    hapticLight();
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }, []);

  const exitSelectMode = useCallback(() => {
    setSelectMode(false);
    setSelectedIds([]);
  }, []);

  const handleBatchDelete = () => {
    if (selectedIds.length === 0) return;
    hapticWarning();
    deleteCards(selectedIds);
    exitSelectMode();
  };

  const closeEditor = () => {
    Keyboard.dismiss();
    setEditorOpen(false);
  };

  const openCreate = () => {
    hapticLight();
    clearError();
    setEditingId(null);
    setDraftContent('');
    setDraftTopic(selectedTopic ?? '');
    setCustomTopic('');
    setDraftPinned(false);
    setEditorOpen(true);
  };

  const openEdit = (id: string, content: string, topic?: string) => {
    hapticLight();
    clearError();
    setEditingId(id);
    setDraftContent(content);
    const presetList: readonly string[] = VI_STRINGS.cards.topics;
    if (topic && !presetList.includes(topic)) {
      setDraftTopic('__custom__');
      setCustomTopic(topic);
    } else {
      setDraftTopic(topic ?? '');
      setCustomTopic('');
    }
    setDraftPinned(false);
    setEditorOpen(true);
  };

  const resolvedTopic =
    draftTopic === '__custom__'
      ? customTopic.trim() || undefined
      : draftTopic.trim() || undefined;

  const handleSave = () => {
    const trimmed = draftContent.trim();
    if (!trimmed) return;
    Keyboard.dismiss();
    hapticSuccess();
    if (editingId) {
      editCard(editingId, { content: trimmed, topic: resolvedTopic });
    } else {
      createCard({ content: trimmed, topic: resolvedTopic, pinned: draftPinned });
    }
    setEditorOpen(false);
  };

  const getTopicColor = (topic?: string) => {
    if (highContrast) return { bg: theme.colors.surface, text: theme.colors.text };
    switch (topic) {
      case 'Khẩn cấp':
        return { bg: '#FEE2E2', text: '#991B1B' };
      case 'Y tế':
        return { bg: '#FFEDD5', text: '#9A3412' };
      case 'Ăn uống':
        return { bg: '#DCFCE7', text: '#166534' };
      case 'Mua bán':
        return { bg: '#F3E8FF', text: '#6B21A8' };
      case 'Đi lại':
      case 'Di chuyển':
        return { bg: '#E0E7FF', text: '#3730A3' };
      case 'Chào hỏi':
        return { bg: '#DCEEF8', text: '#075985' };
      case 'Công việc':
        return { bg: '#CCFBF1', text: '#075985' };
      default:
        return { bg: '#F1F5F9', text: '#334155' };
    }
  };

  const renderCardItem = useCallback(
    ({ item }: { item: (typeof visibleCards)[number] }) => {
      const topicColors = getTopicColor(item.topic);
      const isCardSpeaking = speakingText === item.content.trim() && item.content.trim().length > 0;
      const isSelected = selectMode && !item.isDefault && selectedIds.includes(item.id);
      return (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={item.content}
          testID={`card-item-${item.id}`}
          onPress={() => {
            if (selectMode) {
              if (!item.isDefault) {
                toggleSelectId(item.id);
              }
              return;
            }
            hapticLight();
            addHistoryEntry('me', item.content);
            setPresentingCardId(item.id);
          }}
          style={({ pressed }) => [
            styles.cardTile,
            {
              backgroundColor: isSelected
                ? highContrast
                  ? theme.colors.surface
                  : '#EDF6FB'
                : highContrast
                  ? theme.colors.surface
                  : '#FFFFFF',
              borderColor: isSelected
                ? theme.colors.primary
                : isCardSpeaking
                  ? theme.colors.danger
                  : item.pinned
                    ? theme.colors.primary
                    : highContrast
                      ? theme.colors.border
                      : 'rgba(226, 232, 240, 0.7)',
              borderWidth: isSelected ? 2 : 1,
              opacity: pressed ? 0.92 : 1,
            },
          ]}
        >
          <View style={styles.cardHeaderRow}>
            <View style={styles.cardHeaderLeft}>
              {selectMode && !item.isDefault ? (
                <Ionicons
                  name={isSelected ? 'checkbox' : 'square-outline'}
                  size={22}
                  color={isSelected ? theme.colors.primary : theme.colors.textMuted}
                  testID={`card-select-box-${item.id}`}
                />
              ) : null}
              {item.topic ? (
                <View
                  style={[
                    styles.topicBadge,
                    {
                      backgroundColor: topicColors.bg,
                    },
                  ]}
                >
                  <AppText variant="caption" weight="600" color={topicColors.text}>
                    {item.topic}
                  </AppText>
                </View>
              ) : null}
              {item.isDefault ? (
                <AppText variant="caption" color={theme.colors.textMuted}>
                  · {VI_STRINGS.cards.defaultTag}
                </AppText>
              ) : null}
              {isCardSpeaking ? (
                <AppText variant="caption" weight="700" color={theme.colors.danger} testID={`card-speaking-tag-${item.id}`}>
                  · Đang đọc
                </AppText>
              ) : null}
            </View>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={isCardSpeaking ? 'Dừng đọc' : VI_STRINGS.cards.previewSpeak}
              testID={`card-speak-btn-${item.id}`}
              onPress={(e) => {
                e.stopPropagation();
                hapticLight();
                if (isCardSpeaking) {
                  stopSpeaking();
                } else {
                  addHistoryEntry('me', item.content);
                  speakVietnamese(item.content, { rate: speechRate });
                }
              }}
              style={[
                styles.speakIconCircle,
                {
                  backgroundColor: isCardSpeaking
                    ? theme.colors.danger
                    : highContrast
                      ? theme.colors.bg
                      : '#EDF6FB',
                },
              ]}
            >
              <Ionicons
                name={isCardSpeaking ? 'stop' : 'volume-medium'}
                size={16}
                color={isCardSpeaking ? theme.colors.onDanger : theme.colors.primary}
              />
            </Pressable>
          </View>

          <AppText variant="subhead" weight="600" style={styles.cardContentText}>
            {item.content}
          </AppText>

          <View style={[styles.cardActionsRow, { borderTopColor: highContrast ? theme.colors.border : '#F1F5F9' }]}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                item.pinned ? VI_STRINGS.cards.unpinButton : VI_STRINGS.cards.pinButton
              }
              testID={`card-pin-btn-${item.id}`}
              onPress={(e) => {
                e.stopPropagation();
                hapticLight();
                togglePin(item.id);
              }}
              style={[
                styles.actionPill,
                {
                  minHeight: 48,
                  borderColor: item.pinned ? theme.colors.primary : 'transparent',
                  backgroundColor: item.pinned
                    ? highContrast
                      ? theme.colors.surface
                      : '#EDF6FB'
                    : highContrast
                      ? theme.colors.surface
                      : '#F5F8FA',
                },
              ]}
            >
              <Ionicons
                name={item.pinned ? 'bookmark' : 'bookmark-outline'}
                size={14}
                color={item.pinned ? theme.colors.primary : theme.colors.textMuted}
              />
              <AppText
                variant="caption"
                weight="600"
                color={item.pinned ? theme.colors.primary : theme.colors.textMuted}
              >
                {item.pinned ? VI_STRINGS.cards.unpinButton : VI_STRINGS.cards.pinButton}
              </AppText>
            </Pressable>

            {!item.isDefault ? (
              <>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={VI_STRINGS.cards.editButton}
                  onPress={(e) => {
                    e.stopPropagation();
                    hapticLight();
                    openEdit(item.id, item.content, item.topic);
                  }}
                  style={[
                    styles.actionPill,
                    {
                      minHeight: 48,
                      backgroundColor: highContrast ? theme.colors.surface : '#F5F8FA',
                      borderColor: 'transparent',
                    },
                  ]}
                >
                  <Ionicons name="create-outline" size={14} color={theme.colors.textMuted} />
                  <AppText variant="caption" weight="600" color={theme.colors.textMuted}>
                    {VI_STRINGS.cards.editButton}
                  </AppText>
                </Pressable>

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={VI_STRINGS.cards.deleteButton}
                  onPress={(e) => {
                    e.stopPropagation();
                    hapticWarning();
                    deleteCard(item.id);
                  }}
                  style={[
                    styles.actionPill,
                    {
                      minHeight: 48,
                      backgroundColor: highContrast ? theme.colors.surface : '#F5F8FA',
                      borderColor: 'transparent',
                    },
                  ]}
                >
                  <Ionicons name="trash-outline" size={14} color={theme.colors.danger} />
                  <AppText variant="caption" weight="600" color={theme.colors.danger}>
                    {VI_STRINGS.cards.deleteButton}
                  </AppText>
                </Pressable>
              </>
            ) : null}
          </View>
        </Pressable>
      );
    },
    [highContrast, theme, speechRate, speakingText, selectMode, selectedIds, toggleSelectId, addHistoryEntry, togglePin, openEdit, deleteCard]
  );

  return (
    <SafeAreaView edges={['top']} style={[styles.root, { backgroundColor: highContrast ? theme.colors.bg : '#F5F8FA' }]}>
      <TopBar title={VI_STRINGS.tabs.cards} />

      <View style={styles.body}>
        {/* Thanh tìm kiếm phong cách Soft-UI */}
        <View
          style={[
            styles.searchBar,
            {
              backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
              borderColor: highContrast ? theme.colors.border : 'rgba(226, 232, 240, 0.8)',
            },
          ]}
        >
          <Ionicons name="search-outline" size={18} color={theme.colors.textMuted} />
          <TextInput
            allowFontScaling={false}
            value={query}
            onChangeText={setQuery}
            placeholder={VI_STRINGS.cards.searchPlaceholder}
            placeholderTextColor={theme.colors.textMuted}
            style={[
              styles.searchInput,
              {
                fontSize: theme.fonts.label,
                color: theme.colors.text,
              },
            ]}
          />
          {query.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Xóa tìm kiếm"
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              onPress={() => setQuery('')}
            >
              <Ionicons name="close-circle" size={16} color={theme.colors.textMuted} />
            </Pressable>
          ) : null}
        </View>

        {/* Hàng bộ lọc danh mục capsule */}
        <View style={styles.filterWrapper}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.filterScroll}
          >
            {(['mine', 'all'] as const).map((s) => {
              const active = scope === s && !selectedTopic;
              const label =
                s === 'mine' ? VI_STRINGS.cards.mineFilter : 'Tất cả & Mẫu';
              return (
                <Pressable
                  key={s}
                  accessibilityRole="button"
                  accessibilityLabel={label}
                  testID={`card-scope-${s}`}
                  onPress={() => {
                    exitSelectMode();
                    setScope(s);
                    setSelectedTopic(undefined);
                  }}
                  style={[
                    styles.filterPill,
                    {
                      backgroundColor: active
                        ? theme.colors.primary
                        : highContrast
                          ? theme.colors.surface
                          : '#FFFFFF',
                      borderColor: active
                        ? theme.colors.primary
                        : highContrast
                          ? theme.colors.border
                          : 'rgba(226, 232, 240, 0.8)',
                    },
                  ]}
                >
                  <AppText
                    variant="caption"
                    weight="600"
                    color={active ? theme.colors.onPrimary : theme.colors.text}
                  >
                    {label}
                  </AppText>
                </Pressable>
              );
            })}

            {allFilterTopics.map((topic) => {
              const active = selectedTopic === topic;
              return (
                <Pressable
                  key={topic}
                  accessibilityRole="button"
                  accessibilityLabel={topic}
                  onPress={() => setSelectedTopic(active ? undefined : topic)}
                  style={[
                    styles.filterPill,
                    {
                      backgroundColor: active
                        ? theme.colors.primary
                        : highContrast
                          ? theme.colors.surface
                          : '#FFFFFF',
                      borderColor: active
                        ? theme.colors.primary
                        : highContrast
                          ? theme.colors.border
                          : 'rgba(226, 232, 240, 0.8)',
                    },
                  ]}
                >
                  <AppText
                    variant="caption"
                    weight="600"
                    color={active ? theme.colors.onPrimary : theme.colors.text}
                  >
                    {topic}
                  </AppText>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>

        {lastError ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={lastError}
            onPress={clearError}
            style={styles.errorBanner}
          >
            <Ionicons name="alert-circle-outline" size={16} color={theme.colors.danger} />
            <AppText variant="caption" weight="600" color={theme.colors.danger}>
              {lastError}
            </AppText>
          </Pressable>
        ) : null}

        {/* Nút Tạo thẻ mới */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={VI_STRINGS.cards.createButton}
          onPress={openCreate}
          style={({ pressed }) => [
            styles.createBtn,
            {
              backgroundColor: theme.colors.primary,
              opacity: pressed ? 0.9 : 1,
            },
          ]}
        >
          <Ionicons name="add" size={20} color={theme.colors.onPrimary} />
          <AppText variant="subhead" weight="600" color={theme.colors.onPrimary}>
            {VI_STRINGS.cards.createButton}
          </AppText>
        </Pressable>

        {/* Tiêu đề danh sách thẻ + nút Chọn nhiều để xóa đồng thời */}
        <View style={styles.listHeaderRow}>
          <AppText variant="label" weight="600" color={theme.colors.textMuted}>
            Thẻ của bạn ({visibleCards.length})
          </AppText>
          {selectablePersonalIds.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={selectMode ? 'Thoát chọn nhiều' : 'Chọn nhiều thẻ để xóa'}
              testID="cards-multi-select-btn"
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              onPress={() => {
                hapticLight();
                if (selectMode) {
                  exitSelectMode();
                } else {
                  setSelectMode(true);
                  setSelectedIds([]);
                }
              }}
              style={styles.multiSelectToggle}
            >
              <Ionicons
                name={selectMode ? 'close-circle-outline' : 'checkbox-outline'}
                size={15}
                color={theme.colors.primary}
              />
              <AppText variant="caption" weight="700" color={theme.colors.primary}>
                {selectMode ? 'Xong' : 'Chọn nhiều'}
              </AppText>
            </Pressable>
          ) : (
            <AppText variant="caption" color={theme.colors.textMuted} style={{ fontSize: 11 }}>
              Chạm thẻ để xem & chỉnh
            </AppText>
          )}
        </View>

        {selectMode ? (
          <View
            testID="cards-batch-action-bar"
            style={[
              styles.batchBar,
              {
                backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
                borderColor: theme.colors.primary,
              },
            ]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Chọn tất cả thẻ của tôi"
              testID="cards-select-all-btn"
              onPress={() => {
                hapticLight();
                setSelectedIds(
                  selectedIds.length === selectablePersonalIds.length
                    ? []
                    : [...selectablePersonalIds]
                );
              }}
              style={styles.batchSecondaryBtn}
            >
              <AppText variant="caption" weight="700" color={theme.colors.primary}>
                {selectedIds.length === selectablePersonalIds.length ? 'Bỏ chọn hết' : 'Chọn tất cả'}
              </AppText>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Xóa ${selectedIds.length} thẻ đã chọn`}
              testID="cards-batch-delete-btn"
              disabled={selectedIds.length === 0}
              onPress={handleBatchDelete}
              style={[
                styles.batchDeleteBtn,
                {
                  backgroundColor: theme.colors.danger,
                  opacity: selectedIds.length > 0 ? 1 : 0.4,
                },
              ]}
            >
              <Ionicons name="trash-outline" size={16} color={theme.colors.onDanger} />
              <AppText variant="caption" weight="700" color={theme.colors.onDanger}>
                Xóa ({selectedIds.length})
              </AppText>
            </Pressable>
          </View>
        ) : null}

        {/* Chỉ báo khi đang nạp SQLite hoặc đồng bộ cloud */}
        {isHydrating ? (
          <LoadingBanner
            testID="cards-hydrating-banner"
            label="Đang tải bộ thẻ từ bộ nhớ máy..."
          />
        ) : isSyncing ? (
          <LoadingBanner
            testID="cards-syncing-banner"
            label="Đang đồng bộ thẻ qua tài khoản Google..."
          />
        ) : null}

        {/* Danh sách thẻ giao tiếp Soft Card Tiles */}
        {isHydrating ? (
          <View style={styles.listContent} testID="cards-skeleton-list">
            <SkeletonCard lines={2} />
            <SkeletonCard lines={3} />
            <SkeletonCard lines={2} />
          </View>
        ) : (
          <FlatList
            testID="cards-flatlist"
            data={visibleCards}
            keyExtractor={(item) => item.id}
            showsVerticalScrollIndicator={false}
            initialNumToRender={10}
            maxToRenderPerBatch={8}
            windowSize={7}
            removeClippedSubviews={false}
            ListEmptyComponent={
              <View style={styles.emptyContainer}>
                <View
                  style={[
                    styles.emptyIconCircle,
                    { backgroundColor: highContrast ? theme.colors.surface : '#EDF6FB' },
                  ]}
                >
                  <Ionicons name="albums-outline" size={32} color={theme.colors.textMuted} />
                </View>
                <AppText variant="caption" weight="500" color={theme.colors.textMuted}>
                  {VI_STRINGS.cards.emptyState}
                </AppText>
              </View>
            }
            contentContainerStyle={styles.listContent}
            renderItem={renderCardItem}
          />
        )}
      </View>

      {/* Màn hình Tạo / Sửa thẻ toàn màn hình (Header Đóng + Lưu cố định trên cùng, không bao giờ bị bàn phím che) */}
      {editorOpen && (
        <Modal
          visible={editorOpen}
          animationType="slide"
          onRequestClose={closeEditor}
        >
          <SafeAreaView
            testID="card-editor-modal"
            edges={['top', 'bottom']}
            style={[
              styles.editorScreenRoot,
              { backgroundColor: highContrast ? theme.colors.bg : '#F5F8FA' },
            ]}
          >
            {/* Thanh công cụ cố định trên cùng */}
            <View
              style={[
                styles.editorTopBar,
                {
                  backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
                  borderBottomColor: theme.colors.border,
                },
              ]}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={VI_STRINGS.communicate.closeButton}
                testID="card-editor-close-btn"
                onPress={closeEditor}
                style={[
                  styles.editorHeaderCloseBtn,
                  {
                    backgroundColor: highContrast ? theme.colors.bg : '#F1F5F9',
                    borderColor: highContrast ? theme.colors.border : 'transparent',
                    borderWidth: highContrast ? 1 : 0,
                  },
                ]}
              >
                <Ionicons name="close" size={22} color={theme.colors.text} />
              </Pressable>

              <AppText variant="subhead" weight="700" color={theme.colors.text} style={{ flex: 1, textAlign: 'center' }}>
                {editingId ? VI_STRINGS.cards.editButton : VI_STRINGS.cards.createButton}
              </AppText>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel={VI_STRINGS.cards.saveButton}
                testID="card-editor-save-btn"
                disabled={!draftContent.trim()}
                onPress={handleSave}
                style={[
                  styles.editorHeaderSaveBtn,
                  {
                    backgroundColor: theme.colors.primary,
                    opacity: draftContent.trim() ? 1 : 0.4,
                  },
                ]}
              >
                <AppText variant="label" weight="700" color={theme.colors.onPrimary}>
                  Lưu
                </AppText>
              </Pressable>
            </View>

            <ScrollView
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="on-drag"
              showsVerticalScrollIndicator={false}
              contentContainerStyle={[
                styles.editorScrollContent,
                { paddingBottom: Math.max(32, keyboardHeight + 28) },
              ]}
            >
              {/* Ô nhập nội dung câu nói + nút Ẩn bàn phím + đếm ký tự */}
              <View style={styles.editorSection}>
                <View style={styles.editorLabelRow}>
                  <AppText variant="label" weight="600" color={theme.colors.textMuted}>
                    Nội dung câu nói ({draftContent.length}/140)
                  </AppText>
                  <View style={styles.editorQuickTools}>
                    {draftContent.length > 0 ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Xóa chữ đang nhập"
                        onPress={() => {
                          hapticLight();
                          setDraftContent('');
                        }}
                        style={styles.editorMiniToolBtn}
                      >
                        <AppText variant="caption" weight="600" color={theme.colors.danger}>
                          Xóa chữ
                        </AppText>
                      </Pressable>
                    ) : null}
                    {keyboardHeight > 0 ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Ẩn bàn phím"
                        testID="card-editor-hide-keyboard-btn"
                        onPress={() => Keyboard.dismiss()}
                        style={[
                          styles.editorMiniToolBtn,
                          {
                            backgroundColor: highContrast ? theme.colors.surface : '#EDF6FB',
                            borderColor: theme.colors.primary,
                            borderWidth: 1,
                          },
                        ]}
                      >
                        <Ionicons name="chevron-down" size={14} color={theme.colors.primary} />
                        <AppText variant="caption" weight="700" color={theme.colors.primary}>
                          Ẩn phím
                        </AppText>
                      </Pressable>
                    ) : null}
                  </View>
                </View>

                <TextInput
                  allowFontScaling={false}
                  autoFocus
                  testID="card-editor-content-input"
                  maxLength={140}
                  multiline
                  value={draftContent}
                  onChangeText={setDraftContent}
                  placeholder={VI_STRINGS.cards.contentPlaceholder}
                  placeholderTextColor={theme.colors.textMuted}
                  style={[
                    styles.editorInput,
                    {
                      fontSize: theme.fonts.body,
                      color: theme.colors.text,
                      backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
                      borderColor: theme.colors.border,
                      borderRadius: 16,
                    },
                  ]}
                />
              </View>

              {/* Chọn chủ đề linh hoạt: Không chọn / Chủ đề có sẵn / Tự nhập chủ đề riêng */}
              <View style={styles.editorSection}>
                <AppText variant="label" weight="600" color={theme.colors.textMuted}>
                  Chủ đề (tùy chọn)
                </AppText>

                <View style={styles.topicSelectRow}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Không gắn chủ đề"
                    testID="card-topic-none"
                    onPress={() => {
                      hapticLight();
                      setDraftTopic('');
                    }}
                    style={[
                      styles.filterPill,
                      {
                        backgroundColor: draftTopic === '' ? theme.colors.primary : highContrast ? theme.colors.surface : '#FFFFFF',
                        borderColor: draftTopic === '' ? theme.colors.primary : theme.colors.border,
                      },
                    ]}
                  >
                    <AppText
                      variant="caption"
                      weight="600"
                      color={draftTopic === '' ? theme.colors.onPrimary : theme.colors.text}
                    >
                      Không chọn
                    </AppText>
                  </Pressable>

                  {VI_STRINGS.cards.topics.map((topic) => {
                    const active = draftTopic === topic;
                    return (
                      <Pressable
                        key={topic}
                        accessibilityRole="button"
                        accessibilityLabel={topic}
                        onPress={() => {
                          hapticLight();
                          setDraftTopic(topic);
                        }}
                        style={[
                          styles.filterPill,
                          {
                            backgroundColor: active ? theme.colors.primary : highContrast ? theme.colors.surface : '#FFFFFF',
                            borderColor: active ? theme.colors.primary : theme.colors.border,
                          },
                        ]}
                      >
                        <AppText
                          variant="caption"
                          weight="600"
                          color={active ? theme.colors.onPrimary : theme.colors.text}
                        >
                          {topic}
                        </AppText>
                      </Pressable>
                    );
                  })}

                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Tự nhập chủ đề riêng"
                    testID="card-topic-custom-btn"
                    onPress={() => {
                      hapticLight();
                      setDraftTopic('__custom__');
                    }}
                    style={[
                      styles.filterPill,
                      {
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 4,
                        backgroundColor: draftTopic === '__custom__' ? theme.colors.primary : highContrast ? theme.colors.surface : '#FFFFFF',
                        borderColor: draftTopic === '__custom__' ? theme.colors.primary : theme.colors.primary,
                      },
                    ]}
                  >
                    <Ionicons
                      name="create-outline"
                      size={14}
                      color={draftTopic === '__custom__' ? theme.colors.onPrimary : theme.colors.primary}
                    />
                    <AppText
                      variant="caption"
                      weight="700"
                      color={draftTopic === '__custom__' ? theme.colors.onPrimary : theme.colors.primary}
                    >
                      Tự nhập...
                    </AppText>
                  </Pressable>
                </View>

                {draftTopic === '__custom__' ? (
                  <TextInput
                    allowFontScaling={false}
                    testID="card-custom-topic-input"
                    maxLength={28}
                    value={customTopic}
                    onChangeText={setCustomTopic}
                    placeholder="Nhập tên chủ đề của bạn (VD: Trường học, Bạn bè...)"
                    placeholderTextColor={theme.colors.textMuted}
                    style={[
                      styles.customTopicInput,
                      {
                        fontSize: theme.fonts.label,
                        color: theme.colors.text,
                        backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
                        borderColor: theme.colors.primary,
                      },
                    ]}
                  />
                ) : null}
              </View>

              {!editingId ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Ghim thẻ này lên Phản hồi nhanh ở màn Giao tiếp"
                  testID="card-editor-pin-toggle"
                  onPress={() => {
                    hapticLight();
                    setDraftPinned((prev) => !prev);
                  }}
                  style={[
                    styles.pinToggleRow,
                    {
                      backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
                      borderColor: draftPinned ? theme.colors.primary : theme.colors.border,
                    },
                  ]}
                >
                  <Ionicons
                    name={draftPinned ? 'bookmark' : 'bookmark-outline'}
                    size={20}
                    color={draftPinned ? theme.colors.primary : theme.colors.textMuted}
                  />
                  <AppText variant="label" weight="600" color={theme.colors.text} style={{ flex: 1 }}>
                    Ghim lên mục Nói nhanh
                  </AppText>
                  <Ionicons
                    name={draftPinned ? 'checkbox' : 'square-outline'}
                    size={22}
                    color={draftPinned ? theme.colors.primary : theme.colors.textMuted}
                  />
                </Pressable>
              ) : null}

              <Pressable
                accessibilityRole="button"
                accessibilityLabel={VI_STRINGS.cards.previewSpeak}
                disabled={!draftContent.trim()}
                onPress={() => {
                  if (!draftContent.trim()) return;
                  hapticLight();
                  speakVietnamese(draftContent, { rate: speechRate });
                }}
                style={[
                  styles.previewBtn,
                  {
                    borderColor: theme.colors.border,
                    borderRadius: 16,
                    backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
                    opacity: draftContent.trim() ? 1 : 0.45,
                  },
                ]}
              >
                <Ionicons name="volume-high" size={18} color={theme.colors.primary} />
                <AppText variant="subhead" weight="600" color={theme.colors.primary}>
                  {VI_STRINGS.cards.previewSpeak}
                </AppText>
              </Pressable>
            </ScrollView>
          </SafeAreaView>
        </Modal>
      )}

      {/* Modal Trình Chiếu & Quản Lý Chi Tiết Thẻ Toàn Màn Hình */}
      <LargeTextModal
        visible={!!presentingCard}
        text={presentingCard?.content ?? ''}
        badgeLabel={presentingCard?.topic}
        badgeBgColor={presentingCard ? getTopicColor(presentingCard.topic).bg : undefined}
        badgeTextColor={presentingCard ? getTopicColor(presentingCard.topic).text : undefined}
        isPinned={presentingCard?.pinned}
        onTogglePin={
          presentingCard
            ? () => {
                togglePin(presentingCard.id);
              }
            : undefined
        }
        onEdit={
          presentingCard && !presentingCard.isDefault
            ? () => {
                const target = presentingCard;
                setPresentingCardId(null);
                openEdit(target.id, target.content, target.topic);
              }
            : undefined
        }
        onCopyToMine={
          presentingCard && presentingCard.isDefault
            ? () => {
                const target = presentingCard;
                setPresentingCardId(null);
                createCard({ content: target.content, topic: target.topic });
                setScope('mine');
                setSelectedTopic(undefined);
              }
            : undefined
        }
        onDelete={
          presentingCard && !presentingCard.isDefault
            ? () => {
                const targetId = presentingCard.id;
                setPresentingCardId(null);
                hapticWarning();
                deleteCard(targetId);
              }
            : undefined
        }
        onClose={() => setPresentingCardId(null)}
      />

      {/* Thông báo Hoàn tác nổi dưới đáy (tự ẩn sau 6 giây nếu không bấm; hiển thị đủ chữ ở mọi cỡ chữ) */}
      {showUndo && undoInfo ? (
        <View
          testID="cards-undo-snackbar"
          style={[
            styles.floatingUndoToast,
            {
              bottom: snackbarBottom,
              flexDirection: stackUndoActions ? 'column' : 'row',
              alignItems: stackUndoActions ? 'stretch' : 'center',
              backgroundColor: highContrast ? theme.colors.surface : '#0F172A',
              borderColor: highContrast ? theme.colors.primary : 'rgba(255,255,255,0.14)',
            },
          ]}
        >
          <View style={styles.undoTextColumn}>
            <AppText
              testID="cards-undo-title"
              variant="label"
              weight="700"
              color={highContrast ? theme.colors.text : '#FFFFFF'}
            >
              {undoInfo.remainingBatches > 1
                ? undoInfo.latestBatchCount > 1
                  ? `Vừa xóa ${undoInfo.latestBatchCount} thẻ`
                  : 'Vừa xóa 1 thẻ'
                : undoInfo.latestBatchCount > 1
                  ? `Đã xóa ${undoInfo.latestBatchCount} thẻ`
                  : 'Đã xóa 1 thẻ'}
            </AppText>
            {undoInfo.remainingBatches > 1 ? (
              <AppText
                testID="cards-undo-subtitle"
                variant="caption"
                weight="500"
                color={highContrast ? theme.colors.textMuted : '#CBD5E1'}
              >
                {`Tổng ${undoInfo.totalPendingCards} thẻ chờ hoàn tác`}
              </AppText>
            ) : null}
          </View>

          <View
            style={[
              styles.undoActionsRow,
              stackUndoActions && styles.undoActionsRowStacked,
            ]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={VI_STRINGS.cards.deletedUndo}
              testID="cards-undo-btn"
              onPress={() => {
                hapticSuccess();
                undoDelete();
              }}
              style={[
                styles.undoActionBtn,
                stackUndoActions && { flex: 1, justifyContent: 'center' },
                {
                  backgroundColor: highContrast ? theme.colors.primary : '#3B82F6',
                },
              ]}
            >
              <Ionicons
                name="arrow-undo"
                size={15}
                color={highContrast ? theme.colors.onPrimary : '#FFFFFF'}
              />
              <AppText
                variant="caption"
                weight="700"
                color={highContrast ? theme.colors.onPrimary : '#FFFFFF'}
              >
                Hoàn tác
              </AppText>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Ẩn thông báo hoàn tác"
              testID="cards-undo-dismiss-btn"
              hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
              onPress={() => {
                hapticLight();
                dismissUndo();
              }}
              style={styles.undoCloseIconBtn}
            >
              <Ionicons name="close" size={18} color={highContrast ? theme.colors.text : '#CBD5E1'} />
            </Pressable>
          </View>
        </View>
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  body: {
    flex: 1,
    paddingHorizontal: 16,
    paddingTop: 8,
    gap: 10,
  },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 18,
    paddingHorizontal: 14,
    minHeight: 48,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 8,
    elevation: 2,
  },
  searchInput: {
    flex: 1,
    paddingVertical: 8,
  },
  filterWrapper: {
    marginVertical: 2,
  },
  filterScroll: {
    gap: 8,
    alignItems: 'center',
  },
  filterPill: {
    minHeight: 48,
    justifyContent: 'center',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    padding: 8,
  },
  createBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    height: 48,
    borderRadius: 18,
    shadowColor: '#0369A1',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2,
    shadowRadius: 10,
    elevation: 4,
  },
  listHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
    paddingTop: 2,
  },
  listContent: {
    gap: 10,
    paddingBottom: 112,
  },
  emptyContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 40,
    gap: 8,
  },
  emptyIconCircle: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: '#EDF6FB',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardTile: {
    borderWidth: 1,
    borderRadius: 20,
    padding: 16,
    gap: 10,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.04,
    shadowRadius: 12,
    elevation: 2,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  cardHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  topicBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  speakIconCircle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardContentText: {
    lineHeight: 24,
    letterSpacing: -0.2,
  },
  cardActionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    paddingTop: 10,
    borderTopWidth: 1,
  },
  actionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 48,
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  editorScreenRoot: {
    flex: 1,
  },
  editorTopBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    gap: 10,
  },
  editorHeaderCloseBtn: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  editorHeaderSaveBtn: {
    minWidth: 72,
    minHeight: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 18,
  },
  editorScrollContent: {
    paddingHorizontal: 16,
    paddingTop: 16,
    gap: 18,
  },
  editorSection: {
    gap: 8,
  },
  editorLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  editorQuickTools: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  editorMiniToolBtn: {
    minHeight: 34,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    borderRadius: 999,
  },
  customTopicInput: {
    minHeight: 48,
    borderWidth: 1.5,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  pinToggleRow: {
    minHeight: 54,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    borderRadius: 16,
    borderWidth: 1,
  },
  multiSelectToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 4,
    paddingHorizontal: 8,
  },
  batchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 16,
    borderWidth: 1.5,
    gap: 10,
  },
  batchSecondaryBtn: {
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: 10,
  },
  batchDeleteBtn: {
    minHeight: 42,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    borderRadius: 12,
  },
  floatingUndoToast: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 92,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 12,
    paddingLeft: 16,
    paddingRight: 10,
    borderRadius: 16,
    borderWidth: 1,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.25,
    shadowRadius: 14,
    elevation: 14,
  },
  undoTextColumn: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  undoActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 0,
    gap: 4,
  },
  undoActionsRowStacked: {
    justifyContent: 'space-between',
    marginTop: 2,
  },
  undoActionBtn: {
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    borderRadius: 10,
  },
  undoCloseIconBtn: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  editorInput: {
    borderWidth: 1,
    padding: 14,
    minHeight: 100,
    textAlignVertical: 'top',
  },
  topicSelectRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  previewBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    height: 46,
    borderWidth: 1,
  },
});
