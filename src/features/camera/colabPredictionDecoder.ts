import {
  WORD_IDS,
  type RecognizerEvent,
  type WordId,
} from '@sign/recognizer-contract';

/**
 * Exact 20 Vietnamese sign labels trained in the Colab `sign_model.tflite` bundle.
 */
export const COLAB_MODEL_LABELS = [
  'Ăn',
  'Bệnh viện',
  'Cứu',
  'Xin lỗi',
  'Ăn mừng',
  'An ủi',
  'Áp dụng',
  'Bạn thân',
  'Bộ y tế',
  'Con gấu',
  'Khẩu trang',
  'Lây bệnh',
  'Nghe',
  'Nghỉ ngơi',
  'Thức ăn',
  'Xuất viện',
  'Trường học',
  'Rau',
  'Chậm lại',
  'Cám dỗ',
] as const;

const COLAB_TO_CONTRACT_ID: Record<string, WordId> = {
  'Ăn': 'an',
  'ăn': 'an',
  'Xin lỗi': 'xin_loi',
  'xin lỗi': 'xin_loi',
  'tôi': 'toi',
  'bạn': 'ban',
  'có': 'co',
  'không': 'khong',
  'muốn': 'muon',
  'uống': 'uong',
  'nước': 'nuoc',
  'mua': 'mua',
  'bao nhiêu?': 'bao_nhieu',
  'tiền': 'tien',
  'đau': 'dau',
  'bác sĩ': 'bac_si',
  'giúp đỡ': 'giup_do',
  'đi': 'di',
  'nhà': 'nha',
  'đợi': 'doi',
  'xin chào': 'xin_chao',
  'cảm ơn': 'cam_on',
};

export function mapColabLabelToWordId(label: string): WordId {
  const normalized = label.trim();
  return COLAB_TO_CONTRACT_ID[normalized] ?? (normalized as WordId);
}

export const COLAB_ENABLED_WORDS: readonly WordId[] = Array.from(
  new Set<WordId>([
    ...WORD_IDS,
    ...COLAB_MODEL_LABELS.map((label) => mapColabLabelToWordId(label)),
  ])
);

export interface ColabDecoderConfig {
  threshold: number;
  margin: number;
  minHoldMs: number;
  cooldownMs: number;
  unclearMinProb: number;
  unclearHoldMs: number;
}

export const DEFAULT_COLAB_DECODER_CONFIG: ColabDecoderConfig = {
  threshold: 0.65,
  margin: 0.2,
  minHoldMs: 550,
  cooldownMs: 800,
  unclearMinProb: 0.3,
  unclearHoldMs: 900,
};

/**
 * Pure stability & cooldown state machine for Colab isolated (`sign_model.tflite`) and continuous (`CTC_V3`) predictions.
 */
export class ColabPredictionDecoder {
  private readonly cfg: ColabDecoderConfig;
  private holdWord: WordId | null = null;
  private holdStartMs = 0;
  private unclearStartMs: number | null = null;
  private cooldownUntilMs = -Infinity;
  private lastUnclearAtMs = -Infinity;
  private lastCtcSignature = '';
  private lastCtcLockMs = -Infinity;

  constructor(config: Partial<ColabDecoderConfig> = {}) {
    this.cfg = { ...DEFAULT_COLAB_DECODER_CONFIG, ...config };
  }

  public reset(): void {
    this.holdWord = null;
    this.holdStartMs = 0;
    this.unclearStartMs = null;
    this.cooldownUntilMs = -Infinity;
    this.lastUnclearAtMs = -Infinity;
    this.lastCtcSignature = '';
    this.lastCtcLockMs = -Infinity;
  }

  public step(
    label: string,
    confidence: number,
    secondConfidence: number,
    tMs: number
  ): RecognizerEvent[] {
    if (tMs < this.cooldownUntilMs) {
      this.holdWord = null;
      this.unclearStartMs = null;
      return [];
    }

    const word = mapColabLabelToWordId(label);
    const passesConfidence =
      confidence >= this.cfg.threshold &&
      confidence - secondConfidence >= this.cfg.margin;

    if (passesConfidence) {
      this.unclearStartMs = null;
      if (this.holdWord !== word) {
        this.holdWord = word;
        this.holdStartMs = tMs;
        return [{ type: 'candidate', word, p: confidence, p2: secondConfidence }];
      }

      if (tMs - this.holdStartMs >= this.cfg.minHoldMs) {
        this.holdWord = null;
        this.cooldownUntilMs = tMs + this.cfg.cooldownMs;
        return [{ type: 'locked', word, p: confidence, tMs }];
      }

      return [{ type: 'candidate', word, p: confidence, p2: secondConfidence }];
    }

    this.holdWord = null;
    if (confidence >= this.cfg.unclearMinProb) {
      if (this.unclearStartMs === null) {
        this.unclearStartMs = tMs;
        return [{ type: 'candidate', word, p: confidence, p2: secondConfidence }];
      }

      if (
        tMs - this.unclearStartMs >= this.cfg.unclearHoldMs &&
        tMs - this.lastUnclearAtMs >= this.cfg.cooldownMs
      ) {
        this.unclearStartMs = null;
        this.lastUnclearAtMs = tMs;
        return [{ type: 'unclear', tMs }];
      }

      return [{ type: 'candidate', word, p: confidence, p2: secondConfidence }];
    }

    this.unclearStartMs = null;
    return [];
  }

  /**
   * Decodes live sliding-window CTC gloss sequences (`VSL_Continuous_Sign_Language_Training.ipynb`).
   * Requires the same sequence to appear on consecutive windows before locking new tail tokens.
   */
  public stepCtcSequence(
    glosses: readonly string[],
    confidence: number,
    tMs: number
  ): RecognizerEvent[] {
    const cleaned = glosses.map((g) => g.trim()).filter(Boolean);
    if (cleaned.length === 0) {
      return [];
    }

    const latestWord = mapColabLabelToWordId(cleaned[cleaned.length - 1]);
    const sig = cleaned.join('|');

    if (sig !== this.lastCtcSignature) {
      this.lastCtcSignature = sig;
      return [{ type: 'candidate', word: latestWord, p: confidence, p2: 0 }];
    }

    if (tMs - this.lastCtcLockMs < 1400) {
      return [{ type: 'candidate', word: latestWord, p: confidence, p2: 0 }];
    }

    this.lastCtcLockMs = tMs;
    this.lastCtcSignature = `${sig}#locked`;
    return cleaned.map((g, idx) => ({
      type: 'locked' as const,
      word: mapColabLabelToWordId(g),
      p: confidence,
      tMs: tMs + idx,
    }));
  }
}
