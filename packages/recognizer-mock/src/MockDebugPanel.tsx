import React, { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { WordId } from '@sign/recognizer-contract';
import type { MockEngine } from './MockEngine';
import { createMockDebugController } from './debugController';

const WORD_VI_LABELS: Record<WordId, string> = {
  xin_chao: 'Xin chào',
  cam_on: 'Cảm ơn',
  xin_loi: 'Xin lỗi',
  toi: 'Tôi',
  cho: 'Cho',
  co: 'Có',
  khong_can: 'Không cần',
  muon: 'Muốn',
  an: 'Ăn',
  uong: 'Uống',
  nuoc: 'Nước',
  mua: 'Mua',
  can: 'Cần',
  pho: 'Phở',
  dau: 'Đau',
  bac_si: 'Bác sĩ',
  giup_do: 'Giúp đỡ',
  di: 'Đi',
  nha: 'Nhà',
  benh_vien: 'Bệnh viện',
};

export interface MockDebugPanelProps {
  engine: MockEngine;
}

/**
 * Dev-only debug panel allowing manual emission of candidate, locked, and unclear events.
 */
export function MockDebugPanel({ engine }: MockDebugPanelProps): React.ReactElement {
  const controller = useMemo(() => createMockDebugController(engine), [engine]);
  const [selectedWord, setSelectedWord] = useState<WordId>(controller.getSelectedWord());
  const [handPresent, setHandPresent] = useState<boolean>(engine.isHandPresent());

  const handleSelectWord = (word: WordId) => {
    controller.selectWord(word);
    setSelectedWord(word);
  };

  return (
    <View style={styles.container} testID="mock-debug-panel">
      <Text style={styles.title}>Mô phỏng nhận diện (chỉ bản DEV)</Text>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.wordRow}>
        {controller.availableWords.map((word) => {
          const active = word === selectedWord;
          return (
            <Pressable
              key={word}
              testID={`mock-word-${word}`}
              onPress={() => handleSelectWord(word)}
              style={[styles.wordChip, active && styles.wordChipActive]}
            >
              <Text style={[styles.wordChipText, active && styles.wordChipTextActive]}>
                {WORD_VI_LABELS[word] ?? word}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      <View style={styles.buttonRow}>
        <Pressable
          testID="mock-emit-candidate"
          onPress={() => controller.triggerCandidate()}
          style={[styles.actionBtn, styles.candidateBtn]}
        >
          <Text style={styles.actionText}>Gợi ý</Text>
        </Pressable>

        <Pressable
          testID="mock-emit-locked"
          onPress={() => controller.triggerLocked()}
          style={[styles.actionBtn, styles.lockedBtn]}
        >
          <Text style={styles.actionText}>Khóa từ</Text>
        </Pressable>

        <Pressable
          testID="mock-emit-unclear"
          onPress={() => controller.triggerUnclear()}
          style={[styles.actionBtn, styles.unclearBtn]}
        >
          <Text style={styles.actionText}>Chưa rõ</Text>
        </Pressable>

        <Pressable
          testID="mock-toggle-hand"
          onPress={() => setHandPresent(controller.toggleHand())}
          style={[styles.actionBtn, styles.handBtn]}
        >
          <Text style={styles.actionText}>Tay: {handPresent ? 'Có' : 'Không'}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: 'rgba(18, 18, 24, 0.94)',
    borderRadius: 12,
    padding: 10,
    gap: 8,
    borderWidth: 1,
    borderColor: '#F59E0B',
  },
  title: {
    color: '#FCD34D',
    fontSize: 12,
    fontWeight: '700',
  },
  wordRow: {
    flexDirection: 'row',
  },
  wordChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 16,
    backgroundColor: '#27272A',
    marginRight: 6,
  },
  wordChipActive: {
    backgroundColor: '#F59E0B',
  },
  wordChipText: {
    color: '#E4E4E7',
    fontSize: 12,
  },
  wordChipTextActive: {
    color: '#18181B',
    fontWeight: '700',
  },
  buttonRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  actionBtn: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
  },
  candidateBtn: {
    backgroundColor: '#2563EB',
  },
  lockedBtn: {
    backgroundColor: '#16A34A',
  },
  unclearBtn: {
    backgroundColor: '#DC2626',
  },
  handBtn: {
    backgroundColor: '#52525B',
  },
  actionText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '600',
  },
});
