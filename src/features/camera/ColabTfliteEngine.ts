import { DeviceEventEmitter, PermissionsAndroid, Platform } from 'react-native';
import type {
  RecognizerEngine,
  RecognizerEvent,
  RecognizerInfo,
  RecognizerState,
} from '@sign/recognizer-contract';
import {
  COLAB_ENABLED_WORDS,
  ColabPredictionDecoder,
  mapColabLabelToWordId,
  type ColabDecoderConfig,
} from './colabPredictionDecoder.ts';
import type { ColabModelMode } from './NativeSignCameraPreview.tsx';

export {
  COLAB_ENABLED_WORDS,
  COLAB_MODEL_LABELS,
  ColabPredictionDecoder,
  DEFAULT_COLAB_DECODER_CONFIG,
  mapColabLabelToWordId,
  type ColabDecoderConfig,
} from './colabPredictionDecoder.ts';

interface NativeSignEventPayload {
  type?: string;
  state?: string;
  message?: string;
  present?: boolean;
  fps?: number;
  label?: string;
  glosses?: string[];
  confidence?: number;
  secondConfidence?: number;
  tMs?: number;
  progress?: number;
  videoName?: string;
}

const NATIVE_EVENT_NAME = 'SignRecognizerEvent';

/**
 * Contract-compliant `RecognizerEngine` supporting both:
 * - `ctc_v3`: `VSL_Continuous_Sign_Language_Training.ipynb` (300-dim Pose+Hands -> 3,457 CTC classes)
 * - `isolated_20`: `sign_model.tflite` (30x128 Hands -> 20 Vietnamese signs)
 */
export class ColabTfliteEngine implements RecognizerEngine {
  private readonly listeners = new Set<(e: RecognizerEvent) => void>();
  private readonly progressListeners = new Set<
    (info: { progress: number; videoName: string }) => void
  >();
  private readonly decoder: ColabPredictionDecoder;
  private readonly mode: ColabModelMode;
  private nativeSub: { remove: () => void } | null = null;

  constructor(
    mode: ColabModelMode = 'ctc_v3',
    config: Partial<ColabDecoderConfig> = {}
  ) {
    this.mode = mode;
    this.decoder = new ColabPredictionDecoder(config);
  }

  public getMode(): ColabModelMode {
    return this.mode;
  }

  public async start(_opts: { facing: 'front' | 'back' }): Promise<void> {
    this.decoder.reset();
    this.emit({ type: 'state', state: 'starting' });

    if (Platform.OS === 'android') {
      try {
        const hasPerm = await PermissionsAndroid.check(
          PermissionsAndroid.PERMISSIONS.CAMERA
        );
        if (!hasPerm) {
          const result = await PermissionsAndroid.request(
            PermissionsAndroid.PERMISSIONS.CAMERA
          );
          if (result !== PermissionsAndroid.RESULTS.GRANTED) {
            this.emit({
              type: 'state',
              state: 'error',
              message: 'Cần cấp quyền Camera để nhận diện ký hiệu',
            });
            return;
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.emit({ type: 'state', state: 'error', message: msg });
        return;
      }
    }

    this.ensureNativeSubscription();
  }

  public async stop(): Promise<void> {
    this.nativeSub?.remove();
    this.nativeSub = null;
    this.decoder.reset();
    this.emit({ type: 'hand', present: false, fps: 0 });
    this.emit({ type: 'state', state: 'idle' });
  }

  public subscribe(listener: (e: RecognizerEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public subscribeVideoProgress(
    listener: (info: { progress: number; videoName: string }) => void
  ): () => void {
    this.ensureNativeSubscription();
    this.progressListeners.add(listener);
    return () => {
      this.progressListeners.delete(listener);
    };
  }

  /**
   * Emits recognized words from an analyzed `.mp4` video directly into UI sessions.
   */
  public injectVideoResult(words: readonly string[], confidence: number): void {
    const baseMs = Date.now();
    const valid = words.map((w) => w.trim()).filter(Boolean);
    if (valid.length === 0) {
      this.emit({ type: 'unclear', tMs: baseMs });
      return;
    }
    for (let i = 0; i < valid.length; i += 1) {
      this.emit({
        type: 'locked',
        word: mapColabLabelToWordId(valid[i]),
        p: confidence,
        tMs: baseMs + i,
      });
    }
  }

  public info(): RecognizerInfo {
    if (this.mode === 'ctc_v3') {
      return {
        engine: 'mediapipe-litert',
        modelVersion: 'colab-ctc-v3-continuous',
        preprocessVersion: 'trivis_ctc_300_v3',
        enabledWords: [...COLAB_ENABLED_WORDS],
      };
    }
    return {
      engine: 'mediapipe-litert',
      modelVersion: 'colab-sign-v4-tflite',
      preprocessVersion: 'hands_xy_screen_v1',
      enabledWords: [...COLAB_ENABLED_WORDS],
    };
  }

  private ensureNativeSubscription(): void {
    if (this.nativeSub) {
      return;
    }
    this.nativeSub = DeviceEventEmitter.addListener(
      NATIVE_EVENT_NAME,
      (payload: NativeSignEventPayload) => {
        this.handleNativeEvent(payload);
      }
    );
  }

  private handleNativeEvent(payload: NativeSignEventPayload): void {
    if (!payload || typeof payload.type !== 'string') {
      return;
    }

    if (payload.type === 'videoProgress') {
      const progress = typeof payload.progress === 'number' ? payload.progress : 0;
      const videoName = payload.videoName ?? 'video.mp4';
      for (const listener of [...this.progressListeners]) {
        listener({ progress, videoName });
      }
      return;
    }

    if (payload.type === 'state' && payload.state) {
      const nextState = payload.state as RecognizerState;
      this.emit(
        payload.message !== undefined
          ? { type: 'state', state: nextState, message: payload.message }
          : { type: 'state', state: nextState }
      );
      return;
    }

    if (payload.type === 'hand') {
      const present = Boolean(payload.present);
      const fps = typeof payload.fps === 'number' ? payload.fps : 0;
      this.emit({ type: 'hand', present, fps });
      if (!present) {
        this.decoder.reset();
      }
      return;
    }

    if (payload.type === 'ctcPrediction' && Array.isArray(payload.glosses)) {
      if (this.mode !== 'ctc_v3') return;
      const conf = typeof payload.confidence === 'number' ? payload.confidence : 0.5;
      const tMs = typeof payload.tMs === 'number' ? payload.tMs : Date.now();
      const events = this.decoder.stepCtcSequence(payload.glosses, conf, tMs);
      for (const evt of events) {
        this.emit(evt);
      }
      return;
    }

    if (payload.type === 'prediction' && typeof payload.label === 'string') {
      if (this.mode !== 'isolated_20') return;
      const conf = typeof payload.confidence === 'number' ? payload.confidence : 0;
      const second =
        typeof payload.secondConfidence === 'number' ? payload.secondConfidence : 0;
      const tMs = typeof payload.tMs === 'number' ? payload.tMs : Date.now();
      const events = this.decoder.step(payload.label, conf, second, tMs);
      for (const evt of events) {
        this.emit(evt);
      }
    }
  }

  private emit(event: RecognizerEvent): void {
    for (const listener of [...this.listeners]) {
      listener(event);
    }
  }
}
