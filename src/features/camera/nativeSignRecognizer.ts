import React from 'react';
import {
  NativeEventEmitter,
  NativeModules,
  Platform,
  UIManager,
  requireNativeComponent,
  type EmitterSubscription,
  type ViewProps,
} from 'react-native';
import type { RecognizerEngine } from '@sign/recognizer-contract';
import {
  MediaPipeLiteRtEngine,
  type NativeMediaPipeLiteRtDriver,
  type RecognizerBundleMeta,
} from '@sign/recognizer-plugin';
import bundledLabels from '../../../recognizer-bundle/labels.json';
import bundledMeta from '../../../recognizer-bundle/meta.json';

export const NATIVE_MODULE_NAME = 'HandTalkRecognizer';
export const NATIVE_PREVIEW_VIEW_NAME = 'HandTalkCameraPreview';

export type FaceExpressionKind = 'neutral' | 'happy' | 'tense' | 'question' | 'surprised';

export interface FaceExpressionData {
  expression: FaceExpressionKind;
  confidence: number;
  isQuestion: boolean;
  isNegation: boolean;
  faceContour: readonly number[] | null;
}

export interface RecognizerSkeletonFrame {
  facing: 'front' | 'back';
  imgWidth: number;
  imgHeight: number;
  meanLuma: number;
  rotationOffsetDeg?: number;
  leftHand: readonly number[] | null;
  rightHand: readonly number[] | null;
  posePoints: readonly number[] | null;
  face?: FaceExpressionData | null;
}

export interface NativeHandTalkRecognizerModule {
  startCameraAndModel(facing: 'front' | 'back', windowMs: number): Promise<void>;
  stopCameraAndModel(): Promise<void>;
  resetInferenceWindow?(): void;
  warmUpModels?(): void;
  setCameraOrientationUnlocked?(unlocked: boolean): void;
  verifyGoldenSample?(framesIn: number[][]): Promise<number[]>;
  addListener?(eventName: string): void;
  removeListeners?(count: number): void;
}

export interface NativeCameraPreviewProps extends ViewProps {
  facing: 'front' | 'back';
  active: boolean;
}

export interface BundleAssetsInput {
  labels: readonly string[];
  meta: RecognizerBundleMeta;
}

export function getNativeRecognizerModule(
  modules: Record<string, unknown> = NativeModules as Record<string, unknown>,
  platformOs: string = Platform.OS
): NativeHandTalkRecognizerModule | null {
  if (platformOs !== 'android') {
    return null;
  }
  const candidate = modules?.[NATIVE_MODULE_NAME] as
    | Partial<NativeHandTalkRecognizerModule>
    | undefined;
  if (
    !candidate ||
    typeof candidate.startCameraAndModel !== 'function' ||
    typeof candidate.stopCameraAndModel !== 'function'
  ) {
    return null;
  }
  return candidate as NativeHandTalkRecognizerModule;
}

export function isNativeRecognizerAvailable(
  modules: Record<string, unknown> = NativeModules as Record<string, unknown>,
  platformOs: string = Platform.OS
): boolean {
  return getNativeRecognizerModule(modules, platformOs) !== null;
}

export function isNativeCameraPreviewAvailable(platformOs: string = Platform.OS): boolean {
  if (platformOs !== 'android') {
    return false;
  }
  if (!isNativeRecognizerAvailable(NativeModules as Record<string, unknown>, platformOs)) {
    return false;
  }
  return typeof UIManager?.getViewManagerConfig === 'function'
    ? Boolean(UIManager.getViewManagerConfig(NATIVE_PREVIEW_VIEW_NAME))
    : false;
}

let cachedNativePreview: React.ComponentType<NativeCameraPreviewProps> | null = null;

export function getNativeCameraPreviewComponent(): React.ComponentType<NativeCameraPreviewProps> | null {
  if (!isNativeCameraPreviewAvailable()) {
    return null;
  }
  if (!cachedNativePreview) {
    cachedNativePreview = requireNativeComponent<NativeCameraPreviewProps>(NATIVE_PREVIEW_VIEW_NAME);
  }
  return cachedNativePreview;
}

export interface EventSourceLike {
  addListener(
    eventType: string,
    listener: (payload: Record<string, unknown>) => void
  ): Pick<EmitterSubscription, 'remove'>;
}

export function setCameraOrientationUnlocked(unlocked: boolean): void {
  const mod = getNativeRecognizerModule();
  if (mod && typeof mod.setCameraOrientationUnlocked === 'function') {
    mod.setCameraOrientationUnlocked(unlocked);
  }
}

export function warmUpRecognizerModels(): void {
  const mod = getNativeRecognizerModule();
  if (mod && typeof mod.warmUpModels === 'function') {
    mod.warmUpModels();
  }
}

export function subscribeSkeletonOverlay(
  onFrame: (frame: RecognizerSkeletonFrame) => void,
  nativeModuleOverride?: NativeHandTalkRecognizerModule | null,
  eventSource?: EventSourceLike
): () => void {
  const mod = nativeModuleOverride === undefined ? getNativeRecognizerModule() : nativeModuleOverride;
  if (!mod && !eventSource) {
    return () => {};
  }
  const emitter =
    eventSource ??
    new NativeEventEmitter(
      mod as unknown as ConstructorParameters<typeof NativeEventEmitter>[0]
    );
  const sub = emitter.addListener('HandTalkRecognizerSkeleton', (rawPayload: unknown) => {
    const payload = (rawPayload ?? {}) as Record<string, unknown>;
    const rawExpr = payload.faceExpression;
    const validExpr: FaceExpressionKind =
      rawExpr === 'happy' ||
      rawExpr === 'tense' ||
      rawExpr === 'question' ||
      rawExpr === 'surprised'
        ? rawExpr
        : 'neutral';
    const hasFacePayload =
      typeof payload.faceExpression === 'string' || Array.isArray(payload.faceContour);

    onFrame({
      facing: payload.facing === 'back' ? 'back' : 'front',
      imgWidth: typeof payload.imgWidth === 'number' ? payload.imgWidth : 480,
      imgHeight: typeof payload.imgHeight === 'number' ? payload.imgHeight : 640,
      meanLuma: typeof payload.meanLuma === 'number' ? payload.meanLuma : 128,
      rotationOffsetDeg:
        typeof payload.rotationOffsetDeg === 'number' ? payload.rotationOffsetDeg : 0,
      leftHand: Array.isArray(payload.leftHand) ? (payload.leftHand as number[]) : null,
      rightHand: Array.isArray(payload.rightHand) ? (payload.rightHand as number[]) : null,
      posePoints: Array.isArray(payload.posePoints) ? (payload.posePoints as number[]) : null,
      face: hasFacePayload
        ? {
            expression: validExpr,
            confidence: typeof payload.faceConfidence === 'number' ? payload.faceConfidence : 0,
            isQuestion: Boolean(payload.faceIsQuestion),
            isNegation: Boolean(payload.faceIsNegation),
            faceContour: Array.isArray(payload.faceContour)
              ? (payload.faceContour as number[])
              : null,
          }
        : null,
    });
  });
  return () => {
    sub.remove();
  };
}

export function createNativeDriver(
  nativeModule: NativeHandTalkRecognizerModule,
  eventSource?: EventSourceLike
): NativeMediaPipeLiteRtDriver {
  const emitter =
    eventSource ??
    new NativeEventEmitter(
      nativeModule as unknown as ConstructorParameters<typeof NativeEventEmitter>[0]
    );
  let subs: Array<Pick<EmitterSubscription, 'remove'>> = [];
  let opQueue: Promise<void> = Promise.resolve();
  let runEpoch = 0;

  const clearSubscriptions = () => {
    for (const sub of subs) {
      sub.remove();
    }
    subs = [];
  };

  const enqueue = (task: () => Promise<void>): Promise<void> => {
    const next = opQueue.then(task, task);
    opQueue = next.catch(() => {});
    return next;
  };

  return {
    startCameraAndModel(opts) {
      const myEpoch = ++runEpoch;
      return enqueue(async () => {
        if (runEpoch !== myEpoch) {
          return;
        }
        clearSubscriptions();
        subs.push(
          emitter.addListener('HandTalkRecognizerLogits', (rawPayload: unknown) => {
            if (runEpoch !== myEpoch) return;
            const payload = (rawPayload ?? {}) as Record<string, unknown>;
            const logits = Array.isArray(payload.logits) ? (payload.logits as number[]) : [];
            const tMs = typeof payload.tMs === 'number' ? payload.tMs : Date.now();
            const fps = typeof payload.fps === 'number' ? payload.fps : 0;
            const handPresent = Boolean(payload.handPresent);
            opts.onFrameLogits(logits, tMs, fps, handPresent);
          })
        );
        subs.push(
          emitter.addListener('HandTalkRecognizerError', (rawPayload: unknown) => {
            if (runEpoch !== myEpoch) return;
            const payload = (rawPayload ?? {}) as Record<string, unknown>;
            const message =
              typeof payload.message === 'string' && payload.message.trim().length > 0
                ? payload.message
                : 'Lỗi bộ nhận diện offline.';
            opts.onError(message);
          })
        );

        try {
          await nativeModule.startCameraAndModel(opts.facing, opts.meta.windowMs);
        } catch (error) {
          if (runEpoch === myEpoch) {
            clearSubscriptions();
          }
          throw error;
        }
      });
    },
    stop() {
      const myEpoch = ++runEpoch;
      return enqueue(async () => {
        if (runEpoch !== myEpoch) {
          return;
        }
        clearSubscriptions();
        await nativeModule.stopCameraAndModel();
      });
    },
    resetInferenceWindow() {
      nativeModule.resetInferenceWindow?.();
    },
  };
}

export function createNativeRecognizerEngine(
  overrides?: {
    bundle?: BundleAssetsInput;
    nativeModule?: NativeHandTalkRecognizerModule;
    eventSource?: EventSourceLike;
  }
): RecognizerEngine {
  const mod = overrides?.nativeModule ?? getNativeRecognizerModule();
  if (!mod) {
    throw new Error('Native HandTalkRecognizer module is not available on this platform.');
  }
  const bundle: BundleAssetsInput = overrides?.bundle ?? {
    labels: bundledLabels as unknown as readonly string[],
    meta: bundledMeta as unknown as RecognizerBundleMeta,
  };
  const driver = createNativeDriver(mod, overrides?.eventSource);
  return new MediaPipeLiteRtEngine({
    labels: bundle.labels,
    meta: bundle.meta,
    driver,
  });
}
