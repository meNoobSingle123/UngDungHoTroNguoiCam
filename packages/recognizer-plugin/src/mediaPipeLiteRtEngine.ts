import type {
  RecognizerEngine,
  RecognizerEvent,
  RecognizerInfo,
  RecognizerState,
  WordId,
} from '@sign/recognizer-contract';
import {
  extractEnabledWords,
  validateBundleMetadata,
  type RecognizerBundleMeta,
} from './bundleValidator.ts';
import { WordLockDecoder } from './wordLockDecoder.ts';

export interface NativeMediaPipeLiteRtDriver {
  startCameraAndModel(opts: {
    facing: 'front' | 'back';
    meta: RecognizerBundleMeta;
    onFrameLogits: (logits: readonly number[], tMs: number, fps: number, handPresent: boolean) => void;
    onError: (message: string) => void;
  }): Promise<void>;
  stop(): Promise<void>;
  /** Clears rolling native inference window after a word locks so the next chained sign starts cleanly. */
  resetInferenceWindow?: () => void;
}

export interface MediaPipeLiteRtEngineConfig {
  labels: readonly string[];
  meta: RecognizerBundleMeta;
  driver: NativeMediaPipeLiteRtDriver;
}

/**
 * Contract-compliant RecognizerEngine adapter for the real MediaPipe + LiteRT native driver.
 * Replacing `recognizer-bundle/` only swaps the bundle data loaded into this engine.
 */
export class MediaPipeLiteRtEngine implements RecognizerEngine {
  private readonly listeners = new Set<(e: RecognizerEvent) => void>();
  private readonly meta: RecognizerBundleMeta;
  private readonly enabledWords: WordId[];
  private readonly driver: NativeMediaPipeLiteRtDriver;
  private readonly decoder: WordLockDecoder;
  private state: RecognizerState = 'idle';
  private handMissingSinceMs: number | null = null;
  private lifecycleEpoch = 0;

  constructor(config: MediaPipeLiteRtEngineConfig) {
    const check = validateBundleMetadata(config.labels, config.meta);
    if (!check.valid) {
      throw new Error(`Invalid recognizer-bundle: ${check.errors.join('; ')}`);
    }

    this.meta = config.meta;
    this.enabledWords = extractEnabledWords(config.meta);
    this.driver = config.driver;
    this.decoder = new WordLockDecoder({
      threshold: config.meta.threshold,
      margin: config.meta.margin,
      minHoldMs: config.meta.minHoldMs,
      cooldownMs: config.meta.cooldownMs,
      labels: config.labels,
      enabledWords: this.enabledWords,
    });
  }

  public async start(opts: { facing: 'front' | 'back' }): Promise<void> {
    const myEpoch = ++this.lifecycleEpoch;
    this.decoder.reset();
    this.handMissingSinceMs = null;
    this.emitState('starting');
    try {
      await this.driver.startCameraAndModel({
        facing: opts.facing,
        meta: this.meta,
        onFrameLogits: (logits, tMs, fps, handPresent) => {
          if (this.lifecycleEpoch !== myEpoch) {
            return;
          }
          this.dispatch({ type: 'hand', present: handPresent, fps });
          if (!handPresent) {
            const resetAfterMs = this.decoder.hasActiveHold() ? 650 : 280;
            if (this.handMissingSinceMs === null) {
              this.handMissingSinceMs = tMs;
            } else if (tMs - this.handMissingSinceMs >= resetAfterMs) {
              this.decoder.reset();
            }
            return;
          }
          this.handMissingSinceMs = null;
          const events = this.decoder.stepLogits(logits, tMs);
          for (const evt of events) {
            if (evt.type === 'locked') {
              this.driver.resetInferenceWindow?.();
            }
            this.dispatch(evt);
          }
        },
        onError: (message) => {
          if (this.lifecycleEpoch !== myEpoch) {
            return;
          }
          this.emitState('error', message);
        },
      });
      if (this.lifecycleEpoch === myEpoch && this.state !== 'error') {
        this.emitState('running');
      }
    } catch (error) {
      if (this.lifecycleEpoch === myEpoch) {
        const msg = error instanceof Error ? error.message : String(error);
        this.emitState('error', msg);
      }
      throw error;
    }
  }

  public async stop(): Promise<void> {
    const myEpoch = ++this.lifecycleEpoch;
    await this.driver.stop();
    if (this.lifecycleEpoch !== myEpoch) {
      return;
    }
    this.handMissingSinceMs = null;
    this.decoder.reset();
    this.dispatch({ type: 'hand', present: false, fps: 0 });
    this.emitState('idle');
  }

  public subscribe(listener: (e: RecognizerEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public info(): RecognizerInfo {
    return {
      engine: 'mediapipe-litert',
      modelVersion: this.meta.version,
      preprocessVersion: this.meta.preprocessVersion,
      enabledWords: [...this.enabledWords],
    };
  }

  private emitState(nextState: RecognizerState, message?: string): void {
    this.state = nextState;
    this.dispatch(
      message !== undefined
        ? { type: 'state', state: nextState, message }
        : { type: 'state', state: nextState }
    );
  }

  private dispatch(event: RecognizerEvent): void {
    for (const listener of [...this.listeners]) {
      listener(event);
    }
  }
}

