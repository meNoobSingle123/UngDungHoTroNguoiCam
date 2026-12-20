import { NativeModules, Platform, UIManager } from 'react-native';
import {
  createNativeDriver,
  createNativeRecognizerEngine,
  isNativeCameraPreviewAvailable,
  isNativeRecognizerAvailable,
  subscribeSkeletonOverlay,
  type RecognizerSkeletonFrame,
} from '../../src/features/camera/nativeSignRecognizer.ts';
import { createCameraSentenceFlow } from '../../src/features/camera/cameraSentenceFlow.ts';
import { getWordDisplayText } from '@sign/sign-ui';
import labels from '../../recognizer-bundle/labels.json';
import meta from '../../recognizer-bundle/meta.json';
import type { RecognizerEvent } from '@sign/recognizer-contract';

describe('nativeSignRecognizer adapter & trained South-450 (310-dim) bundle', () => {
  test('bundled labels.json and meta.json pass 450-word pure-Southern VSL 310-dim contract', () => {
    expect(labels).toHaveLength(451);
    expect(labels[0]).toBe('none');
    expect(meta.version).toBe('3.0.0-south450-v1');
    expect(meta.preprocessVersion).toBe('vsl-hcm-310-v2');
    expect(meta.steps).toBe(30);
    expect(meta.features).toBe(310);
    const enabled = meta.words.filter((w) => w.enabled);
    expect(enabled).toHaveLength(343);
    expect(enabled.every((w) => w.valAcc >= 0.9)).toBe(true);
    // Every single word in the 450-word bundle must have a clean accented Vietnamese display label without raw parens
    const missingDisplay = labels
      .filter((w) => w !== 'none')
      .filter((w) => getWordDisplayText(w) === w && w.includes('_'));
    expect(missingDisplay).toEqual([]);
    const noisyParens = labels
      .filter((w) => w !== 'none')
      .filter((w) => /[()]/.test(getWordDisplayText(w)));
    expect(noisyParens).toEqual([]);
  });

  test('isNativeRecognizerAvailable is false without Android native module and true when present on Android', () => {
    expect(isNativeRecognizerAvailable({}, 'android')).toBe(false);
    expect(
      isNativeRecognizerAvailable(
        {
          HandTalkRecognizer: {
            startCameraAndModel: jest.fn(),
            stopCameraAndModel: jest.fn(),
          },
        },
        'ios'
      )
    ).toBe(false);
    expect(
      isNativeRecognizerAvailable(
        {
          HandTalkRecognizer: {
            startCameraAndModel: jest.fn(),
            stopCameraAndModel: jest.fn(),
          },
        },
        'android'
      )
    ).toBe(true);
  });

  test('createNativeRecognizerEngine wires MediaPipeLiteRtEngine events and cleans listeners on stop', async () => {
    const listeners: Record<string, ((payload: Record<string, unknown>) => void) | undefined> = {};
    const removeFns: jest.Mock[] = [];
    const nativeModule = {
      startCameraAndModel: jest.fn(async () => {}),
      stopCameraAndModel: jest.fn(async () => {}),
    };
    const eventSource = {
      addListener(eventType: string, cb: (payload: Record<string, unknown>) => void) {
        listeners[eventType] = cb;
        const remove = jest.fn(() => {
          if (listeners[eventType] === cb) {
            listeners[eventType] = undefined;
          }
        });
        removeFns.push(remove);
        return { remove };
      },
    };

    const engine = createNativeRecognizerEngine({
      nativeModule,
      eventSource,
      bundle: {
        labels,
        meta,
      },
    });

    expect(engine.info()).toEqual({
      engine: 'mediapipe-litert',
      modelVersion: meta.version,
      preprocessVersion: meta.preprocessVersion,
      enabledWords: meta.words.filter((w) => w.enabled).map((w) => w.id),
    });

    const events: RecognizerEvent[] = [];
    const unsub = engine.subscribe((evt) => events.push(evt));

    await engine.start({ facing: 'back' });
    expect(nativeModule.startCameraAndModel).toHaveBeenCalledWith('back', meta.windowMs);

    // Logits strongly favoring index 1 ("xin_chao", enabled) held >= 500ms
    const strongXinChaoLogits = Array.from({ length: labels.length }, (_, idx) => (idx === 1 ? 8.0 : -4.0));
    listeners.HandTalkRecognizerLogits?.({
      logits: strongXinChaoLogits,
      tMs: 1000,
      fps: 24,
      handPresent: true,
    });
    listeners.HandTalkRecognizerLogits?.({
      logits: strongXinChaoLogits,
      tMs: 1600,
      fps: 24,
      handPresent: true,
    });

    const locked = events.find((e) => e.type === 'locked');
    expect(locked).toEqual({
      type: 'locked',
      word: 'xin_chao',
      p: expect.any(Number),
      tMs: 1600,
    });

    // Also verify locking an extended Southern word ("dong_y", enabled at 100% valAcc) after cooldown
    const dongYIdx = labels.indexOf('dong_y');
    expect(dongYIdx).toBeGreaterThan(20);
    const strongDongYLogits = Array.from({ length: labels.length }, (_, idx) =>
      idx === dongYIdx ? 8.0 : -4.0
    );
    listeners.HandTalkRecognizerLogits?.({
      logits: strongDongYLogits,
      tMs: 2500,
      fps: 24,
      handPresent: true,
    });
    listeners.HandTalkRecognizerLogits?.({
      logits: strongDongYLogits,
      tMs: 3100,
      fps: 24,
      handPresent: true,
    });
    expect(events.some((e) => e.type === 'locked' && (e.word as string) === 'dong_y')).toBe(true);

    await engine.stop();
    expect(nativeModule.stopCameraAndModel).toHaveBeenCalledTimes(1);
    expect(removeFns.every((fn) => fn.mock.calls.length === 1)).toBe(true);
    unsub();
  });

  test('createNativeDriver propagates native error events cleanly', async () => {
    const listeners: Record<string, ((payload: Record<string, unknown>) => void) | undefined> = {};
    const onError = jest.fn();
    const driver = createNativeDriver(
      {
        startCameraAndModel: jest.fn(async () => {}),
        stopCameraAndModel: jest.fn(async () => {}),
      },
      {
        addListener(eventType, cb) {
          listeners[eventType] = cb;
          return { remove: jest.fn() };
        },
      }
    );

    await driver.startCameraAndModel({
      facing: 'front',
      meta,
      onFrameLogits: jest.fn(),
      onError,
    });

    listeners.HandTalkRecognizerError?.({ message: 'Camera unavailable' });
    expect(onError).toHaveBeenCalledWith('Camera unavailable');
    await driver.stop();
  });

  test('isNativeCameraPreviewAvailable checks Android ViewManager registration', () => {
    const prevOs = Platform.OS;
    const prevMod = NativeModules.HandTalkRecognizer;
    const prevGetCfg = UIManager.getViewManagerConfig;
    try {
      Platform.OS = 'android';
      NativeModules.HandTalkRecognizer = {
        startCameraAndModel: jest.fn(),
        stopCameraAndModel: jest.fn(),
      };
      (UIManager as { getViewManagerConfig: jest.Mock }).getViewManagerConfig = jest.fn(() => ({}));
      expect(isNativeCameraPreviewAvailable('android')).toBe(true);
      (UIManager as { getViewManagerConfig: jest.Mock }).getViewManagerConfig = jest.fn(() => null);
      expect(isNativeCameraPreviewAvailable('android')).toBe(false);
    } finally {
      Platform.OS = prevOs;
      NativeModules.HandTalkRecognizer = prevMod;
      (UIManager as { getViewManagerConfig: jest.Mock }).getViewManagerConfig = prevGetCfg;
    }
  });

  test('subscribeSkeletonOverlay forwards hand/pose coordinates and unsubscribes cleanly', () => {
    const listeners: Record<string, ((payload: Record<string, unknown>) => void) | undefined> = {};
    const remove = jest.fn();
    const received: RecognizerSkeletonFrame[] = [];
    const unsub = subscribeSkeletonOverlay(
      (frame) => received.push(frame),
      {
        startCameraAndModel: jest.fn(async () => {}),
        stopCameraAndModel: jest.fn(async () => {}),
      },
      {
        addListener(eventType, cb) {
          listeners[eventType] = cb;
          return { remove };
        },
      }
    );

    listeners.HandTalkRecognizerSkeleton?.({
      facing: 'front',
      imgWidth: 480,
      imgHeight: 640,
      meanLuma: 38.5,
      rotationOffsetDeg: 90,
      leftHand: Array(42).fill(0.5),
      rightHand: null,
      posePoints: Array(21).fill(0.4),
    });

    expect(received).toHaveLength(1);
    expect(received[0].meanLuma).toBe(38.5);
    expect(received[0].rotationOffsetDeg).toBe(90);
    expect(received[0].leftHand).toHaveLength(42);
    expect(received[0].rightHand).toBeNull();
    unsub();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  test('CameraSentenceFlow stopCapture exits capturing cleanly when 0 words locked', () => {
    const flow = createCameraSentenceFlow({ enabledWords: ['xin_chao'] });
    const capturing = flow.startCapture(100);
    expect(capturing.phase).toBe('capturing');
    const stopped = flow.stopCapture();
    expect(stopped.phase).toBe('idle');
    expect(stopped.composingWords).toEqual([]);
    expect(stopped.notice).toBeNull();
  });

  test('MediaPipeLiteRtEngine preserves active hold across brief 350ms hand-occlusion gap', async () => {
    const listeners: Record<string, ((payload: Record<string, unknown>) => void) | undefined> = {};
    const engine = createNativeRecognizerEngine({
      nativeModule: {
        startCameraAndModel: jest.fn(async () => {}),
        stopCameraAndModel: jest.fn(async () => {}),
      },
      eventSource: {
        addListener(eventType, cb) {
          listeners[eventType] = cb;
          return { remove: jest.fn() };
        },
      },
      bundle: { labels, meta },
    });

    const events: RecognizerEvent[] = [];
    const unsub = engine.subscribe((evt) => events.push(evt));
    await engine.start({ facing: 'front' });

    const uongIdx = labels.indexOf('uong');
    const strongUong = Array.from({ length: labels.length }, (_, idx) => (idx === uongIdx ? 8.0 : -4.0));
    listeners.HandTalkRecognizerLogits?.({
      logits: strongUong,
      tMs: 1000,
      fps: 12,
      handPresent: true,
    });
    // Hand briefly occluded near mouth for 350ms (< 650ms reset threshold)
    listeners.HandTalkRecognizerLogits?.({
      logits: strongUong,
      tMs: 1150,
      fps: 12,
      handPresent: false,
    });
    listeners.HandTalkRecognizerLogits?.({
      logits: strongUong,
      tMs: 1450,
      fps: 12,
      handPresent: false,
    });
    // Hand returns at t=1550 -> completes 500ms hold and locks uong!
    listeners.HandTalkRecognizerLogits?.({
      logits: strongUong,
      tMs: 1550,
      fps: 12,
      handPresent: true,
    });

    expect(events.some((e) => e.type === 'locked' && e.word === 'uong')).toBe(true);
    await engine.stop();
    unsub();
  });

  test('subscribeSkeletonOverlay parses decoupled FaceLandmarker expression & 24-point contour cleanly', () => {
    const listeners: Record<string, ((payload: Record<string, unknown>) => void) | undefined> = {};
    const received: RecognizerSkeletonFrame[] = [];
    const unsub = subscribeSkeletonOverlay(
      (frame) => received.push(frame),
      null,
      {
        addListener(eventType, cb) {
          listeners[eventType] = cb;
          return { remove: jest.fn() };
        },
      }
    );

    const mockContour = Array.from({ length: 48 }, (_, i) => (i % 2 === 0 ? 0.5 : 0.35));
    listeners.HandTalkRecognizerSkeleton?.({
      facing: 'front',
      imgWidth: 480,
      imgHeight: 640,
      meanLuma: 120,
      faceExpression: 'tense',
      faceConfidence: 0.72,
      faceIsQuestion: false,
      faceIsNegation: true,
      faceContour: mockContour,
    });

    expect(received).toHaveLength(1);
    expect(received[0]?.face).toEqual({
      expression: 'tense',
      confidence: 0.72,
      isQuestion: false,
      isNegation: true,
      faceContour: mockContour,
    });
    unsub();
  });
});
