import React, { useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useKeepAwake } from 'expo-keep-awake';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { hapticLight } from '../../src/core/haptics/hapticFeedback.ts';
import { VI_STRINGS } from '../../src/core/i18n/vi.ts';
import { useSystemStore } from '../../src/core/store/systemStatus.ts';
import { LargeTextModal } from '../../src/core/theme/LargeTextModal.tsx';
import { AppText, useAppTheme } from '../../src/core/theme/ThemeProvider.tsx';
import { TopBar } from '../../src/core/theme/TopBar.tsx';
import { speakVietnamese } from '../../src/core/tts/speechService.ts';
import { CameraModal } from '../../src/features/camera/CameraModal.tsx';
import {
  OtherSpeechSheet,
  TypeSpeechSheet,
} from '../../src/features/communicate/CommunicateSheets.tsx';
import { ConversationHistoryCard } from '../../src/features/communicate/ConversationHistoryCard.tsx';
import { NumberMoneySheet } from '../../src/features/communicate/NumberMoneySheet.tsx';
import { QuickRepliesBar } from '../../src/features/communicate/QuickRepliesBar.tsx';
import { SketchpadSheet } from '../../src/features/communicate/SketchpadSheet.tsx';

export default function CommunicateTab(): React.ReactElement {
  useKeepAwake();
  const theme = useAppTheme();
  const highContrast = theme.isHighContrast;

  const speechRate = useSystemStore((s) => s.speechRate);
  const addHistoryEntry = useSystemStore((s) => s.addHistoryEntry);
  const setStatusLight = useSystemStore((s) => s.setStatusLight);

  const [cameraOpen, setCameraOpen] = useState(false);
  const [typeSheetOpen, setTypeSheetOpen] = useState(false);
  const [otherSheetOpen, setOtherSheetOpen] = useState(false);
  const [introModalOpen, setIntroModalOpen] = useState(false);
  const [numberSheetOpen, setNumberSheetOpen] = useState(false);
  const [sketchSheetOpen, setSketchSheetOpen] = useState(false);

  const speakAndRecord = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      addHistoryEntry('me', trimmed);
      speakVietnamese(trimmed, {
        rate: speechRate,
        onError: () => setStatusLight('attention'),
      });
    },
    [addHistoryEntry, setStatusLight, speechRate]
  );

  const handleOtherSubmit = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (trimmed) {
        addHistoryEntry('other', trimmed);
      }
    },
    [addHistoryEntry]
  );

  return (
    <SafeAreaView
      edges={['top']}
      style={[styles.root, { backgroundColor: highContrast ? theme.colors.bg : '#F5F8FA' }]}
    >
      <TopBar title={VI_STRINGS.tabs.communicate} />

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {/* Khung Hội thoại Trực tiếp */}
        <ConversationHistoryCard />

        {/* Chọn cách giao tiếp */}
        <View style={styles.sectionWrapper}>
          <AppText
            variant="label"
            weight="600"
            color={theme.colors.textMuted}
            style={styles.sectionLabel}
          >
            Chọn cách nói
          </AppText>

          {/* Lựa chọn 1: Quay cử chỉ tay */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={VI_STRINGS.communicate.actions.mySign}
            testID="open-camera-btn"
            onPress={() => {
              hapticLight();
              setCameraOpen(true);
            }}
            style={({ pressed }) => [
              styles.heroCard,
              {
                minHeight: theme.dimensions.bigActionMinHeight,
                backgroundColor: theme.colors.primary,
                opacity: pressed ? 0.92 : 1,
              },
            ]}
          >
            <View style={styles.heroLeft}>
              <View style={styles.heroIconBadge}>
                <Ionicons name="hand-right" size={22} color={theme.colors.onPrimary} />
              </View>
              <View style={styles.heroTextCol}>
                <AppText variant="subhead" weight="700" color={theme.colors.onPrimary}>
                  {VI_STRINGS.communicate.actions.mySign}
                </AppText>
                <AppText
                  variant="caption"
                  weight="400"
                  color={highContrast ? theme.colors.onPrimary : 'rgba(255,255,255,0.88)'}
                >
                  {VI_STRINGS.communicate.actionSubtitles.mySign}
                </AppText>
              </View>
            </View>
            <View style={styles.heroChevronCircle}>
              <Ionicons name="chevron-forward" size={16} color={theme.colors.onPrimary} />
            </View>
          </Pressable>

          {/* Lựa chọn 2 & 3: Nhập phím & Người kia nói */}
          <View style={styles.twoActionRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={VI_STRINGS.communicate.actions.typeText}
              testID="open-type-sheet-btn"
              onPress={() => {
                hapticLight();
                setTypeSheetOpen(true);
              }}
              style={({ pressed }) => [
                styles.actionTile,
                {
                  minHeight: theme.dimensions.bigActionMinHeight,
                  backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
                  borderColor: highContrast ? theme.colors.border : 'rgba(226, 232, 240, 0.8)',
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
            >
              <View
                style={[
                  styles.tileIconCircle,
                  { backgroundColor: highContrast ? theme.colors.bg : '#EDF6FB' },
                ]}
              >
                <Ionicons name="keypad" size={20} color={theme.colors.primary} />
              </View>
              <AppText variant="subhead" weight="600" style={styles.centerText}>
                {VI_STRINGS.communicate.actions.typeText}
              </AppText>
              <AppText
                variant="caption"
                weight="400"
                color={theme.colors.textMuted}
                style={styles.centerText}
              >
                {VI_STRINGS.communicate.actionSubtitles.typeText}
              </AppText>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={VI_STRINGS.communicate.actions.otherSpeaks}
              testID="open-other-sheet-btn"
              onPress={() => {
                hapticLight();
                setOtherSheetOpen(true);
              }}
              style={({ pressed }) => [
                styles.actionTile,
                {
                  minHeight: theme.dimensions.bigActionMinHeight,
                  backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
                  borderColor: highContrast ? theme.colors.border : 'rgba(226, 232, 240, 0.8)',
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
            >
              <View
                style={[
                  styles.tileIconCircle,
                  { backgroundColor: highContrast ? theme.colors.bg : '#FEF3C7' },
                ]}
              >
                <Ionicons name="mic" size={22} color={theme.colors.warning} />
              </View>
              <AppText variant="subhead" weight="600" style={styles.centerText}>
                {VI_STRINGS.communicate.actions.otherSpeaks}
              </AppText>
              <AppText
                variant="caption"
                weight="400"
                color={theme.colors.textMuted}
                style={styles.centerText}
              >
                {VI_STRINGS.communicate.actionSubtitles.otherSpeaks}
              </AppText>
            </Pressable>
          </View>
        </View>

        {/* Hàng 3 tiện ích nhanh gọn (không kéo dài màn hình): Giới thiệu · Số & Tiền · Vẽ tay */}
        <View style={styles.quickToolsRow} testID="communicate-quick-tools-row">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={VI_STRINGS.communicate.introButton}
            testID="communicate-intro-btn"
            onPress={() => {
              hapticLight();
              speakAndRecord(VI_STRINGS.communicate.introSpeechText);
              setIntroModalOpen(true);
            }}
            style={({ pressed }) => [
              styles.quickToolChip,
              {
                minHeight: theme.dimensions.minTouchTarget,
                backgroundColor: highContrast ? theme.colors.surface : '#EDF6FB',
                borderColor: highContrast ? theme.colors.primary : '#BAE6FD',
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <Ionicons name="hand-left-outline" size={18} color={theme.colors.primary} />
            <AppText
              variant="caption"
              weight="700"
              color={highContrast ? theme.colors.text : theme.colors.primary}
              numberOfLines={1}
              adjustsFontSizeToFit
            >
              {VI_STRINGS.communicate.introShortLabel}
            </AppText>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={VI_STRINGS.numberPad.title}
            testID="open-number-sheet-btn"
            onPress={() => {
              hapticLight();
              setNumberSheetOpen(true);
            }}
            style={({ pressed }) => [
              styles.quickToolChip,
              {
                minHeight: theme.dimensions.minTouchTarget,
                backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
                borderColor: highContrast ? theme.colors.border : 'rgba(226, 232, 240, 0.9)',
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <Ionicons name="calculator-outline" size={18} color={theme.colors.primary} />
            <AppText
              variant="caption"
              weight="700"
              color={theme.colors.text}
              numberOfLines={1}
              adjustsFontSizeToFit
            >
              {VI_STRINGS.communicate.numberShortLabel}
            </AppText>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={VI_STRINGS.sketchpad.title}
            testID="open-sketch-sheet-btn"
            onPress={() => {
              hapticLight();
              setSketchSheetOpen(true);
            }}
            style={({ pressed }) => [
              styles.quickToolChip,
              {
                minHeight: theme.dimensions.minTouchTarget,
                backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
                borderColor: highContrast ? theme.colors.border : 'rgba(226, 232, 240, 0.9)',
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <Ionicons name="brush-outline" size={18} color={theme.colors.primary} />
            <AppText
              variant="caption"
              weight="700"
              color={theme.colors.text}
              numberOfLines={1}
              adjustsFontSizeToFit
            >
              {VI_STRINGS.communicate.sketchShortLabel}
            </AppText>
          </Pressable>
        </View>

        {/* Dải Phản hồi nhanh gọn bên dưới nút giao tiếp chính */}
        <QuickRepliesBar onSelectReply={speakAndRecord} />
      </ScrollView>

      {/* Camera nhận diện ký hiệu chỉ mount khi mở */}
      {cameraOpen ? (
        <CameraModal visible={cameraOpen} onClose={() => setCameraOpen(false)} />
      ) : null}

      {/* Sheet Gõ phím độc lập */}
      <TypeSpeechSheet
        visible={typeSheetOpen}
        onClose={() => setTypeSheetOpen(false)}
        onSubmit={speakAndRecord}
      />

      {/* Sheet Người đối diện nói độc lập */}
      <OtherSpeechSheet
        visible={otherSheetOpen}
        onClose={() => setOtherSheetOpen(false)}
        onSubmit={handleOtherSubmit}
      />

      {/* Màn hình chữ lớn 180° cho câu giới thiệu nhanh */}
      <LargeTextModal
        visible={introModalOpen}
        text={VI_STRINGS.communicate.introSpeechText}
        onClose={() => setIntroModalOpen(false)}
      />

      {/* Bàn phím Số & Giá tiền 180° */}
      <NumberMoneySheet
        visible={numberSheetOpen}
        onClose={() => setNumberSheetOpen(false)}
        onSubmitSpeech={(spoken, display) => {
          addHistoryEntry('me', display);
          speakVietnamese(spoken, {
            rate: speechRate,
            onError: () => setStatusLight('attention'),
          });
        }}
      />

      {/* Bảng vẽ tay nhanh 180° (Android Native Canvas) */}
      <SketchpadSheet
        visible={sketchSheetOpen}
        onClose={() => setSketchSheetOpen(false)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  scrollContent: {
    paddingHorizontal: 16,
    paddingTop: 6,
    paddingBottom: 124,
    gap: 10,
  },
  sectionWrapper: {
    gap: 8,
  },
  sectionLabel: {
    paddingHorizontal: 4,
    letterSpacing: 0.5,
  },
  heroCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 16,
    borderRadius: 20,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.12,
    shadowRadius: 10,
    elevation: 3,
  },
  heroLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    flex: 1,
  },
  heroIconBadge: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: 'rgba(255, 255, 255, 0.2)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroTextCol: {
    gap: 3,
    flex: 1,
  },
  heroChevronCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: 'rgba(255, 255, 255, 0.15)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  twoActionRow: {
    flexDirection: 'row',
    gap: 10,
  },
  actionTile: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 20,
    padding: 12,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.04,
    shadowRadius: 10,
    elevation: 2,
  },
  tileIconCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  centerText: {
    textAlign: 'center',
  },
  quickToolsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  quickToolChip: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 10,
    borderRadius: 16,
    borderWidth: 1,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.03,
    shadowRadius: 6,
    elevation: 1,
  },
});
