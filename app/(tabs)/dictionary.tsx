import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import recognizerMeta from '../../recognizer-bundle/meta.json';
import { VI_STRINGS } from '../../src/core/i18n/vi.ts';
import { AppText, useAppTheme } from '../../src/core/theme/ThemeProvider.tsx';
import { TopBar } from '../../src/core/theme/TopBar.tsx';
import {
  DICTIONARY_CATALOG,
  DICTIONARY_GROUP_LABELS,
  type DictionaryCatalogEntry,
} from '../../src/features/dictionary/dictionaryDetails.ts';
import { PracticeChallengeModal } from '../../src/features/dictionary/PracticeChallengeModal.tsx';
import { getAvailableDictionaryVideoIds } from '../../src/features/dictionary/SignVideoPlayer.tsx';

const ENABLED_WORD_SET = new Set<string>(
  (recognizerMeta.words ?? []).filter((w) => w.enabled).map((w) => w.id)
);

const CAMERA_READY_DICT_WORDS = DICTIONARY_CATALOG.filter((w) =>
  ENABLED_WORD_SET.has(w.id)
);
const CAMERA_READY_DICT_COUNT = CAMERA_READY_DICT_WORDS.length;

const GROUP_LABELS = DICTIONARY_GROUP_LABELS;

export default function DictionaryTab(): React.ReactElement {
  const theme = useAppTheme();
  const highContrast = theme.isHighContrast;

  const [query, setQuery] = useState('');
  const [selectedGroup, setSelectedGroup] = useState<string | undefined>(undefined);
  const [onlyWithVideo, setOnlyWithVideo] = useState(false);
  const [onlyCameraReady, setOnlyCameraReady] = useState(false);
  const [challengeOpen, setChallengeOpen] = useState(false);
  const [videoIds, setVideoIds] = useState<Set<string>>(() => new Set());
  const lastNavAtRef = useRef(0);

  useEffect(() => {
    let mounted = true;
    void getAvailableDictionaryVideoIds().then((set) => {
      if (mounted) {
        setVideoIds(set);
      }
    });
    return () => {
      mounted = false;
    };
  }, []);

  const filteredWords = useMemo(() => {
    const q = query.trim().toLowerCase();
    return DICTIONARY_CATALOG.filter((w) => {
      if (selectedGroup && w.group !== selectedGroup) return false;
      if (onlyWithVideo && !videoIds.has(w.id)) return false;
      if (onlyCameraReady && !ENABLED_WORD_SET.has(w.id)) return false;
      if (!q) return true;
      return (
        w.vi.toLowerCase().includes(q) ||
        w.id.toLowerCase().includes(q) ||
        (GROUP_LABELS[w.group] || '').toLowerCase().includes(q)
      );
    });
  }, [onlyCameraReady, onlyWithVideo, query, selectedGroup, videoIds]);

  const openWordDetail = useCallback((item: DictionaryCatalogEntry) => {
    const now = Date.now();
    if (now - lastNavAtRef.current < 450) {
      return;
    }
    lastNavAtRef.current = now;
    router.push({
      pathname: '/word-detail',
      params: { wordId: item.id },
    });
  }, []);

  const renderWordItem = useCallback(
    ({ item }: { item: DictionaryCatalogEntry }) => {
      const isEnabled = ENABLED_WORD_SET.has(item.id);
      const hasVideo = videoIds.has(item.id);
      const statusText = isEnabled
        ? 'Tập Camera'
        : item.isCoreContractWord
          ? 'Thử nghiệm'
          : 'Xem học';
      const statusBg = isEnabled
        ? highContrast
          ? theme.colors.bg
          : '#DCFCE7'
        : item.isCoreContractWord
          ? highContrast
            ? theme.colors.bg
            : '#FEF3C7'
          : highContrast
            ? theme.colors.bg
            : '#F1F5F9';
      const statusColor = isEnabled
        ? highContrast
          ? theme.colors.success
          : '#166534'
        : item.isCoreContractWord
          ? highContrast
            ? theme.colors.warning
            : '#92400E'
          : theme.colors.textMuted;

      return (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${item.vi}, ${GROUP_LABELS[item.group] || item.group}`}
          testID={`dict-word-${item.id}`}
          onPress={() => openWordDetail(item)}
          style={({ pressed }) => [
            styles.wordTile,
            {
              backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
              borderColor: highContrast ? theme.colors.border : 'rgba(226, 232, 240, 0.85)',
              opacity: pressed ? 0.88 : 1,
              transform: [{ scale: pressed ? 0.985 : 1 }],
            },
          ]}
        >
          <View style={styles.wordTileLeft}>
            <View
              style={[
                styles.wordIconBadge,
                { backgroundColor: highContrast ? theme.colors.bg : '#EDF6FB' },
              ]}
            >
              <Ionicons
                name={hasVideo ? 'play-circle-outline' : 'hand-left-outline'}
                size={21}
                color={theme.colors.primary}
              />
            </View>
            <View style={styles.wordTitleCol}>
              <AppText variant="subhead" weight="700" color={theme.colors.text}>
                {item.vi}
              </AppText>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5, alignItems: 'center' }}>
                <View
                  style={[
                    styles.groupBadge,
                    { backgroundColor: highContrast ? theme.colors.bg : '#F1F5F9' },
                  ]}
                >
                  <AppText variant="caption" weight="500" color={theme.colors.textMuted}>
                    {GROUP_LABELS[item.group] || item.group}
                  </AppText>
                </View>
                <View
                  testID={`dict-status-${item.id}`}
                  style={[styles.groupBadge, { backgroundColor: statusBg }]}
                >
                  <AppText variant="caption" weight="600" color={statusColor}>
                    {statusText}
                  </AppText>
                </View>
                {hasVideo ? (
                  <View
                    style={[
                      styles.groupBadge,
                      {
                        backgroundColor: highContrast ? theme.colors.bg : '#F0FDF4',
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 3,
                      },
                    ]}
                  >
                    <Ionicons name="videocam" size={11} color={highContrast ? theme.colors.primary : '#15803D'} />
                    <AppText
                      variant="caption"
                      weight="600"
                      color={highContrast ? theme.colors.primary : '#15803D'}
                    >
                      Video
                    </AppText>
                  </View>
                ) : null}
              </View>
            </View>
          </View>

          <View style={styles.tileRightAction}>
            <Ionicons name="chevron-forward" size={18} color={theme.colors.textMuted} />
          </View>
        </Pressable>
      );
    },
    [highContrast, openWordDetail, theme, videoIds]
  );

  return (
    <SafeAreaView edges={['top']} style={[styles.root, { backgroundColor: highContrast ? theme.colors.bg : '#F5F8FA' }]}>
      <TopBar title={VI_STRINGS.tabs.dictionary} />

      <View style={styles.body}>
        {/* Ô tìm kiếm từ vựng */}
        <View
          style={[
            styles.searchBox,
            {
              backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
              borderColor: highContrast ? theme.colors.border : '#E2E8F0',
            },
          ]}
        >
          <Ionicons name="search" size={18} color={theme.colors.textMuted} />
          <TextInput
            allowFontScaling={false}
            value={query}
            onChangeText={setQuery}
            placeholder={VI_STRINGS.dictionary.searchPlaceholder}
            placeholderTextColor={theme.colors.textMuted}
            style={[styles.searchInput, { color: theme.colors.text, fontSize: theme.fonts.subhead }]}
            returnKeyType="search"
          />
          {query.length > 0 && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Xóa tìm kiếm"
              onPress={() => setQuery('')}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              style={styles.clearBtn}
            >
              <Ionicons name="close-circle" size={18} color={theme.colors.textMuted} />
            </Pressable>
          )}
        </View>

        {/* Bộ lọc theo nhóm từ */}
        <View style={styles.filterWrapper}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.filterScroll}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={VI_STRINGS.cards.allFilter}
              testID="dict-group-all"
              onPress={() => {
                setSelectedGroup(undefined);
                setOnlyWithVideo(false);
                setOnlyCameraReady(false);
              }}
              style={[
                styles.filterPill,
                {
                  backgroundColor:
                    !selectedGroup && !onlyWithVideo && !onlyCameraReady
                      ? theme.colors.primary
                      : highContrast
                        ? theme.colors.surface
                        : '#FFFFFF',
                  borderColor:
                    !selectedGroup && !onlyWithVideo && !onlyCameraReady
                      ? theme.colors.primary
                      : highContrast
                        ? theme.colors.border
                        : '#E2E8F0',
                },
              ]}
            >
              <AppText
                variant="caption"
                weight="600"
                color={
                  !selectedGroup && !onlyWithVideo && !onlyCameraReady
                    ? theme.colors.onPrimary
                    : theme.colors.text
                }
              >
                {VI_STRINGS.cards.allFilter}
              </AppText>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Lọc từ có video hướng dẫn"
              testID="dict-filter-video"
              onPress={() => setOnlyWithVideo((prev) => !prev)}
              style={[
                styles.filterPill,
                {
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 5,
                  backgroundColor: onlyWithVideo
                    ? highContrast
                      ? theme.colors.primary
                      : '#15803D'
                    : highContrast
                      ? theme.colors.surface
                      : '#FFFFFF',
                  borderColor: onlyWithVideo
                    ? highContrast
                      ? theme.colors.primary
                      : '#15803D'
                    : highContrast
                      ? theme.colors.border
                      : '#E2E8F0',
                },
              ]}
            >
              <Ionicons
                name="videocam"
                size={13}
                color={
                  onlyWithVideo
                    ? theme.colors.onPrimary
                    : highContrast
                      ? theme.colors.primary
                      : '#15803D'
                }
              />
              <AppText
                variant="caption"
                weight="600"
                color={onlyWithVideo ? theme.colors.onPrimary : theme.colors.text}
              >
                {videoIds.size > 0 ? `Có video (${videoIds.size})` : 'Có video'}
              </AppText>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Lọc từ tập thử được với Camera"
              testID="dict-filter-camera"
              onPress={() => setOnlyCameraReady((prev) => !prev)}
              style={[
                styles.filterPill,
                {
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 5,
                  backgroundColor: onlyCameraReady
                    ? theme.colors.primary
                    : highContrast
                      ? theme.colors.surface
                      : '#FFFFFF',
                  borderColor: onlyCameraReady
                    ? theme.colors.primary
                    : highContrast
                      ? theme.colors.border
                      : '#E2E8F0',
                },
              ]}
            >
              <Ionicons
                name="camera"
                size={13}
                color={onlyCameraReady ? theme.colors.onPrimary : theme.colors.primary}
              />
              <AppText
                variant="caption"
                weight="600"
                color={onlyCameraReady ? theme.colors.onPrimary : theme.colors.text}
              >
                {`Tập Camera (${CAMERA_READY_DICT_COUNT})`}
              </AppText>
            </Pressable>

            {Object.entries(GROUP_LABELS).map(([key, label]) => {
              const active = selectedGroup === key;
              return (
                <Pressable
                  key={key}
                  accessibilityRole="button"
                  accessibilityLabel={label}
                  testID={`dict-group-${key}`}
                  onPress={() => setSelectedGroup(active ? undefined : key)}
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
                          : '#E2E8F0',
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
          </ScrollView>
        </View>

        {/* Thẻ Luyện tập 5 từ với Camera gọn 1 hàng, tối ưu không gian danh sách */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={VI_STRINGS.dictionary.challengeBannerTitle}
          testID="dict-practice-challenge-btn"
          onPress={() => setChallengeOpen(true)}
          style={({ pressed }) => [
            styles.challengeBanner,
            {
              backgroundColor: highContrast ? theme.colors.surface : '#EDF6FB',
              borderColor: highContrast ? theme.colors.primary : '#BAE6FD',
              opacity: pressed ? 0.88 : 1,
            },
          ]}
        >
          <View
            style={[
              styles.challengeIconCircle,
              { backgroundColor: highContrast ? theme.colors.bg : '#FFFFFF' },
            ]}
          >
            <Ionicons name="sparkles-outline" size={20} color={theme.colors.primary} />
          </View>
          <View style={{ flex: 1, gap: 1 }}>
            <AppText variant="label" weight="700" color={theme.colors.text} numberOfLines={1}>
              {VI_STRINGS.dictionary.challengeBannerTitle}
            </AppText>
            <AppText variant="caption" color={theme.colors.textMuted} numberOfLines={1}>
              {VI_STRINGS.dictionary.challengeBannerSub}
            </AppText>
          </View>
          <View style={[styles.challengeCtaPill, { backgroundColor: theme.colors.primary }]}>
            <AppText variant="caption" weight="700" color={theme.colors.onPrimary}>
              {VI_STRINGS.dictionary.challengeStartBtn}
            </AppText>
          </View>
        </Pressable>

        {/* Số lượng từ vựng hiển thị */}
        <View style={styles.summaryRow}>
          <AppText variant="caption" weight="600" color={theme.colors.textMuted}>
            {VI_STRINGS.dictionary.sectionTitle} ({filteredWords.length} TỪ)
          </AppText>
        </View>

        {/* Danh sách từ vựng mượt mà */}
        <FlatList
          testID="dictionary-flatlist"
          data={filteredWords}
          keyExtractor={(item) => item.id}
          showsVerticalScrollIndicator={false}
          initialNumToRender={12}
          maxToRenderPerBatch={10}
          windowSize={7}
          removeClippedSubviews={false}
          contentContainerStyle={styles.listContent}
          renderItem={renderWordItem}
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Ionicons name="search-outline" size={32} color={theme.colors.textMuted} />
              <AppText variant="body" color={theme.colors.textMuted}>
                Không tìm thấy ký hiệu phù hợp
              </AppText>
            </View>
          }
        />
      </View>

      {challengeOpen ? (
        <PracticeChallengeModal
          visible={challengeOpen}
          cameraReadyWords={CAMERA_READY_DICT_WORDS}
          onClose={() => setChallengeOpen(false)}
        />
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
    gap: 12,
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 14,
    height: 48,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.03,
    shadowRadius: 6,
    elevation: 2,
  },
  searchInput: {
    flex: 1,
    fontSize: 15,
    paddingVertical: 0,
  },
  clearBtn: {
    minWidth: 48,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  summaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
    paddingTop: 4,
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
  listContent: {
    paddingBottom: 112,
    gap: 10,
  },
  emptyBox: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 48,
    gap: 8,
  },
  wordTile: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderRadius: 20,
    borderWidth: 1,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.03,
    shadowRadius: 8,
    elevation: 2,
  },
  wordTileLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flex: 1,
  },
  wordIconBadge: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
  },
  wordTitleCol: {
    gap: 4,
    flex: 1,
  },
  groupBadge: {
    alignSelf: 'flex-start',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  challengeBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 16,
    borderWidth: 1,
  },
  challengeIconCircle: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  challengeCtaPill: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
  },
  tileRightAction: {
    paddingLeft: 8,
  },
});
