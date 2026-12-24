import {
  WORD_IDS,
  type RecognizerEvent,
  type WordId,
} from '@sign/recognizer-contract';

export interface WordLockConfig {
  threshold: number;
  margin: number;
  minHoldMs: number;
  cooldownMs: number;
  /** Class labels aligned with model output logits: ["none", ...wordIds]. Defaults to core 21 labels. */
  labels?: readonly string[];
  enabledWords?: readonly WordId[];
  /** Minimum non-none probability to consider a user attempt active before emitting unclear. */
  unclearAttemptMinProb?: number;
  /** Tolerates brief detection/confidence flickers (ms) while actively holding a candidate sign. */
  holdGraceMs?: number;
}

export const DEFAULT_WORD_LOCK_CONFIG: WordLockConfig = {
  threshold: 0.8,
  margin: 0.2,
  minHoldMs: 500,
  cooldownMs: 700,
  unclearAttemptMinProb: 0.25,
  holdGraceMs: 420,
};

export function argmax(values: readonly number[]): number {
  if (values.length === 0) {
    throw new Error('Cannot compute argmax of an empty vector.');
  }
  let bestIdx = 0;
  let bestVal = values[0];
  for (let i = 1; i < values.length; i += 1) {
    if (values[i] > bestVal) {
      bestVal = values[i];
      bestIdx = i;
    }
  }
  return bestIdx;
}

export function softmax(logits: readonly number[]): number[] {
  if (logits.length === 0) {
    throw new Error('Cannot compute softmax of an empty vector.');
  }
  let maxLogit = logits[0];
  for (let i = 1; i < logits.length; i += 1) {
    if (logits[i] > maxLogit) {
      maxLogit = logits[i];
    }
  }
  const exps = logits.map((v) => Math.exp(v - maxLogit));
  const sum = exps.reduce((acc, v) => acc + v, 0);
  return exps.map((v) => v / sum);
}

/**
 * Engine-side stability & locking state machine:
 * - Holds the same top word >= minHoldMs (default 500ms)
 * - Requires top probability >= threshold (default 0.8) and (p1 - p2) >= margin (default 0.2)
 * - Enforces cooldownMs (default 700ms) after each lock
 * - Emits `unclear` when an active gesture attempt fails confidence checks over minHoldMs
 */
export class WordLockDecoder {
  private readonly config: Required<Omit<WordLockConfig, 'enabledWords' | 'labels'>>;
  private readonly labels: readonly string[];
  private readonly enabledSet: Set<string>;

  private holdWord: WordId | null = null;
  private holdStartMs = 0;
  private holdLastStrongMs = 0;
  private holdLastP = 0;
  private holdLastP2 = 0;
  private attemptStartMs: number | null = null;
  private cooldownUntilMs = -Infinity;
  private lastUnclearAtMs = -Infinity;
  /** Last locked word; blocks duplicate re-locks while holding same gesture until hand drops, returns to none, or changes word. */
  private lastLockedWord: WordId | null = null;

  constructor(config: Partial<WordLockConfig> = {}) {
    this.config = {
      threshold: config.threshold ?? DEFAULT_WORD_LOCK_CONFIG.threshold,
      margin: config.margin ?? DEFAULT_WORD_LOCK_CONFIG.margin,
      minHoldMs: config.minHoldMs ?? DEFAULT_WORD_LOCK_CONFIG.minHoldMs,
      cooldownMs: config.cooldownMs ?? DEFAULT_WORD_LOCK_CONFIG.cooldownMs,
      unclearAttemptMinProb:
        config.unclearAttemptMinProb ?? DEFAULT_WORD_LOCK_CONFIG.unclearAttemptMinProb!,
      holdGraceMs: config.holdGraceMs ?? DEFAULT_WORD_LOCK_CONFIG.holdGraceMs!,
    };
    this.labels = config.labels && config.labels.length >= 2 ? [...config.labels] : ['none', ...WORD_IDS];
    this.enabledSet = new Set<string>(config.enabledWords ?? this.labels.slice(1));
  }

  public hasActiveHold(): boolean {
    return this.holdWord !== null;
  }

  public reset(): void {
    this.holdWord = null;
    this.holdStartMs = 0;
    this.holdLastStrongMs = 0;
    this.holdLastP = 0;
    this.holdLastP2 = 0;
    this.attemptStartMs = null;
    this.cooldownUntilMs = -Infinity;
    this.lastUnclearAtMs = -Infinity;
    this.lastLockedWord = null;
  }

  private clearHold(): void {
    this.holdWord = null;
    this.holdStartMs = 0;
    this.holdLastStrongMs = 0;
    this.holdLastP = 0;
    this.holdLastP2 = 0;
  }

  private isHoldInGrace(tMs: number): boolean {
    return this.holdWord !== null && tMs - this.holdLastStrongMs < this.config.holdGraceMs;
  }

  /**
   * Process probabilities aligned with labels.json: ["none", ...wordIds].
   */
  public stepProbabilities(probs: readonly number[], tMs: number): RecognizerEvent[] {
    if (probs.length !== this.labels.length) {
      throw new Error(
        `Expected ${this.labels.length} probabilities (aligned with labels.json), got ${probs.length}.`
      );
    }

    if (tMs < this.cooldownUntilMs) {
      this.clearHold();
      this.attemptStartMs = null;
      return [];
    }

    const overallBestIdx = argmax(probs);
    if (overallBestIdx === 0) {
      if (this.isHoldInGrace(tMs)) {
        return [{ type: 'candidate', word: this.holdWord!, p: this.holdLastP, p2: this.holdLastP2 }];
      }
      this.clearHold();
      this.attemptStartMs = null;
      this.lastLockedWord = null;
      return [];
    }

    // Find top-1 and top-2 among the 20 sign classes (indices 1..20).
    let bestWordIdx = 1;
    let p1 = -Infinity;
    let p2 = -Infinity;

    for (let i = 1; i < probs.length; i += 1) {
      const p = probs[i];
      if (p > p1) {
        p2 = p1;
        p1 = p;
        bestWordIdx = i;
      } else if (p > p2) {
        p2 = p;
      }
    }

    const bestWord = this.labels[bestWordIdx] as WordId;
    if (bestWord === this.lastLockedWord) {
      if (this.isHoldInGrace(tMs)) {
        return [{ type: 'candidate', word: this.holdWord!, p: this.holdLastP, p2: this.holdLastP2 }];
      }
      this.clearHold();
      this.attemptStartMs = null;
      return [];
    }

    const isEnabled = this.enabledSet.has(bestWord);
    const standardPass =
      p1 >= this.config.threshold && p1 - p2 >= this.config.margin;
    // In large-vocabulary (50+ class) softmax trained with label smoothing/Mixup, genuine signs
    // can peak in 0.54-0.66 on real home cameras while clearly dominating #2 (>= 0.26 margin) and `none` (<= 0.10).
    const highDominancePass =
      this.labels.length > 50 &&
      p1 >= Math.max(0.54, this.config.threshold - 0.13) &&
      p1 - p2 >= Math.max(0.26, this.config.margin * 1.625) &&
      probs[0] <= 0.1;
    const passesConfidenceShape = standardPass || highDominancePass;
    const passesEntry = isEnabled && passesConfidenceShape;

    // Lower hysteresis thresholds keep an active hold steady across dynamic motion arcs & angle dips.
    const maintainThreshold = Math.min(
      this.config.threshold,
      Math.max(0.52, this.config.threshold - 0.28)
    );
    const maintainMargin = Math.min(
      this.config.margin,
      Math.max(0.08, this.config.margin * 0.5)
    );
    const passesMaintain =
      isEnabled &&
      p1 >= maintainThreshold &&
      p1 - p2 >= maintainMargin;

    if (this.holdWord !== null) {
      if (bestWord === this.holdWord && passesMaintain) {
        this.attemptStartMs = null;
        this.holdLastStrongMs = tMs;
        this.holdLastP = Math.max(p1, this.holdLastP * 0.5 + p1 * 0.5);
        this.holdLastP2 = p2;
        if (tMs - this.holdStartMs >= this.config.minHoldMs) {
          this.clearHold();
          this.lastLockedWord = bestWord;
          this.cooldownUntilMs = tMs + this.config.cooldownMs;
          return [{ type: 'locked', word: bestWord, p: p1, tMs }];
        }
        return [{ type: 'candidate', word: bestWord, p: this.holdLastP, p2 }];
      }

      if (bestWord !== this.holdWord && passesConfidenceShape) {
        if (isEnabled) {
          this.attemptStartMs = null;
          this.holdWord = bestWord;
          this.holdStartMs = tMs;
          this.holdLastStrongMs = tMs;
          this.holdLastP = p1;
          this.holdLastP2 = p2;
          return [{ type: 'candidate', word: bestWord, p: p1, p2 }];
        }
        // Clear switching to a strong disabled sign starts its own unclear tracking immediately.
        this.clearHold();
      } else if (this.isHoldInGrace(tMs)) {
        return [{ type: 'candidate', word: this.holdWord, p: this.holdLastP, p2: this.holdLastP2 }];
      } else {
        this.clearHold();
      }
    }

    if (passesEntry) {
      this.attemptStartMs = null;
      this.holdWord = bestWord;
      this.holdStartMs = tMs;
      this.holdLastStrongMs = tMs;
      this.holdLastP = p1;
      this.holdLastP2 = p2;
      return [{ type: 'candidate', word: bestWord, p: p1, p2 }];
    }

    // Gesture is non-none, but below confidence/margin or disabled -> track unclear attempt.
    if (p1 >= this.config.unclearAttemptMinProb) {
      if (this.attemptStartMs === null) {
        this.attemptStartMs = tMs;
        return [{ type: 'candidate', word: bestWord, p: p1, p2 }];
      }

      if (
        tMs - this.attemptStartMs >= this.config.minHoldMs &&
        tMs - this.lastUnclearAtMs >= this.config.cooldownMs
      ) {
        this.attemptStartMs = null;
        this.lastUnclearAtMs = tMs;
        return [{ type: 'unclear', tMs }];
      }

      return [{ type: 'candidate', word: bestWord, p: p1, p2 }];
    }

    this.attemptStartMs = null;
    return [];
  }

  public stepLogits(logits: readonly number[], tMs: number): RecognizerEvent[] {
    // On the 451-class bundle, exclude under-sampled disabled tail heads (>= 406, <= 5 test clips)
    // from softmax competition while preserving `none` and all well-trained classes (1..405).
    if (logits.length > 406 && this.labels.length === logits.length) {
      const masked = logits.slice();
      for (let i = 406; i < masked.length; i += 1) {
        if (!this.enabledSet.has(this.labels[i])) {
          masked[i] = -30;
        }
      }
      return this.stepProbabilities(softmax(masked), tMs);
    }
    return this.stepProbabilities(softmax(logits), tMs);
  }
}

