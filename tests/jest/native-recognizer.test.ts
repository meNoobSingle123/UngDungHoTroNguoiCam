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
    expect(enabled).toHaveLength(313);
    expect(enabled.every((w) => w.valAcc >= 0.9)).toBe(true);
    // Low-support tail words (406..450, <= 5 test clips) stay experimental so they never steal core windows
    for (const tailId of ['an_mung', 'ban_khoan', 'be_mac', 'noi_xau', 'xuc_dong']) {
      expect(meta.words.find((w) => w.id === tailId)?.enabled).toBe(false);
    }
    for (const coreId of ['xin_chao', 'toi', 'muon', 'an', 'pho', 'dau', 'can', 'bac_si', 'cam_on', 'giup_do']) {
      expect(meta.words.find((w) => w.id === coreId)?.enabled).toBe(true);
    }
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

  test('rapid stop() -> start() never drops new logits subscription or reverts engine to idle', async () => {
    let activeLogitsCb: ((payload: Record<string, unknown>) => void) | null = null;
    let resolvePendingStop!: () => void;
    const stopPromise = new Promise<void>((res) => {
      resolvePendingStop = res;
    });
    const nativeModule = {
      startCameraAndModel: jest.fn(async () => {}),
      stopCameraAndModel: jest.fn(() => stopPromise),
    };
    const engine = createNativeRecognizerEngine({
      bundle: { labels, meta },
      nativeModule,
      eventSource: {
        addListener(eventType, cb) {
          if (eventType === 'HandTalkRecognizerLogits') {
            activeLogitsCb = cb;
          }
          return {
            remove: () => {
              if (eventType === 'HandTalkRecognizerLogits' && activeLogitsCb === cb) {
                activeLogitsCb = null;
              }
            },
          };
        },
      },
    });

    const events: RecognizerEvent[] = [];
    const unsub = engine.subscribe((e) => events.push(e));
    await engine.start({ facing: 'front' });

    // Trigger stop() (slow native stop) and immediately start() again before stop() resolves
    const pStop = engine.stop();
    const pRestart = engine.start({ facing: 'front' });
    resolvePendingStop();
    await Promise.all([pStop, pRestart]);

    const strongXinChao = Array(labels.length).fill(-6);
    strongXinChao[labels.indexOf('xin_chao')] = 8;
    expect(activeLogitsCb).not.toBeNull();
    activeLogitsCb?.({ logits: strongXinChao, tMs: 1000, fps: 18, handPresent: true });
    activeLogitsCb?.({ logits: strongXinChao, tMs: 1550, fps: 18, handPresent: true });

    expect(events.some((e) => e.type === 'locked' && e.word === 'xin_chao')).toBe(true);
    const states = events.filter((e) => e.type === 'state').map((e) => e.state);
    expect(states[states.length - 1]).toBe('running');
    unsub();
  });

  test('reduceRecognizerEvent clears stale unclear notice on idle/starting and pauseOnHandDown never auto-cuts while hands stay raised', () => {
    const { reduceRecognizerEvent, createInitialSessionSnapshot } = require('@sign/sign-ui');
    let snap = createInitialSessionSnapshot(false);
    snap = reduceRecognizerEvent(snap, { type: 'unclear' });
    expect(snap.statusNotice).toBeTruthy();
    snap = reduceRecognizerEvent(snap, { type: 'state', state: 'idle' });
    expect(snap.statusNotice).toBeNull();
    expect(snap.candidate).toBeNull();

    const flow = createCameraSentenceFlow({ enabledWords: ['xin_chao', 'toi', 'dau'] });
    flow.startCapture(1000);
    flow.handleEvent({ type: 'hand', present: true, fps: 20 }, 1100);
    flow.handleEvent({ type: 'locked', word: 'xin_chao', p: 0.95, tMs: 1600 }, 1600);

    // Even 6 seconds later, while hands remain visible in frame, pauseOnHandDown must NOT auto-finish word #1
    const stillCapturing = flow.tick(7600, {
      pauseOnHandDown: true,
      handDownFinishMs: 2800,
      autoFinishModifier: 'none',
    });
    expect(stillCapturing.phase).toBe('capturing');

    // Only after lowering both hands for >= 2800ms does it open the completed-words review sheet
    flow.handleEvent({ type: 'hand', present: false, fps: 0 }, 8000);
    expect(
      flow.tick(10700, { pauseOnHandDown: true, handDownFinishMs: 2800, autoFinishModifier: 'none' }).phase
    ).toBe('capturing');
    expect(
      flow.tick(10800, { pauseOnHandDown: true, handDownFinishMs: 2800, autoFinishModifier: 'none' }).phase
    ).toBe('reviewing');

    // Manual finishCapture(..., true) waits patiently without surprise 2s auto-speak
    const manualFlow = createCameraSentenceFlow({ enabledWords: ['toi', 'muon', 'an'] });
    manualFlow.startCapture(1000);
    manualFlow.handleEvent({ type: 'locked', word: 'toi', p: 0.95, tMs: 1500 }, 1500);
    // Consecutive duplicate locked word is deduplicated automatically (no spam chips)
    const afterDup = manualFlow.handleEvent({ type: 'locked', word: 'toi', p: 0.94, tMs: 2500 }, 2500);
    expect(afterDup.composingWords).toHaveLength(1);
    manualFlow.handleEvent({ type: 'locked', word: 'muon', p: 0.91, tMs: 3200 }, 3200);
    const afterNext = manualFlow.handleEvent({ type: 'locked', word: 'an', p: 0.92, tMs: 3900 }, 3900);
    expect(afterNext.composingWords).toHaveLength(3);
    const manualReview = manualFlow.finishCapture('none', 4200, true);
    expect(manualReview.phase).toBe('reviewing');
    expect(manualReview.reviewDeadlineMs).toBeNull();
    expect(manualFlow.tick(9000).phase).toBe('reviewing');
  });

  test('MediaPipeLiteRtEngine resets native inference window after every lock for clean multi-word chaining', async () => {
    const listeners: Record<string, ((payload: Record<string, unknown>) => void) | undefined> = {};
    const resetInferenceWindow = jest.fn();
    const engine = createNativeRecognizerEngine({
      bundle: { labels, meta },
      nativeModule: {
        startCameraAndModel: jest.fn(async () => {}),
        stopCameraAndModel: jest.fn(async () => {}),
        resetInferenceWindow,
      },
      eventSource: {
        addListener(eventType, cb) {
          listeners[eventType] = cb;
          return { remove: jest.fn() };
        },
      },
    });

    const lockedWords: string[] = [];
    const unsub = engine.subscribe((e) => {
      if (e.type === 'locked') lockedWords.push(e.word);
    });
    await engine.start({ facing: 'front' });

    const logitsForWord = (word: string): number[] => {
      const idx = labels.indexOf(word);
      expect(idx).toBeGreaterThan(0);
      return Array.from({ length: labels.length }, (_, i) => (i === idx ? 8.0 : -4.0));
    };

    // Word 1: toi locks -> must trigger native resetInferenceWindow once
    listeners.HandTalkRecognizerLogits?.({ logits: logitsForWord('toi'), tMs: 1000, fps: 12, handPresent: true });
    listeners.HandTalkRecognizerLogits?.({ logits: logitsForWord('toi'), tMs: 1550, fps: 12, handPresent: true });
    expect(lockedWords).toEqual(['toi']);
    expect(resetInferenceWindow).toHaveBeenCalledTimes(1);

    // Word 2: pho locks after cooldown -> must trigger native resetInferenceWindow a second time
    listeners.HandTalkRecognizerLogits?.({ logits: logitsForWord('pho'), tMs: 2400, fps: 12, handPresent: true });
    listeners.HandTalkRecognizerLogits?.({ logits: logitsForWord('pho'), tMs: 2950, fps: 12, handPresent: true });
    expect(lockedWords).toEqual(['toi', 'pho']);
    expect(resetInferenceWindow).toHaveBeenCalledTimes(2);

    await engine.stop();
    unsub();
  });

  test('WordLockDecoder 451-class high-dominance rule accepts clear high-margin signs (0.61/0.15) while blocking ties, high-none, and disabled words', () => {
    const { WordLockDecoder } = require('@sign/recognizer-plugin');
    const enabledWords = meta.words.filter((w) => w.enabled).map((w) => w.id);
    const decoder = new WordLockDecoder({
      threshold: meta.threshold,
      margin: meta.margin,
      minHoldMs: meta.minHoldMs,
      cooldownMs: meta.cooldownMs,
      labels,
      enabledWords,
    });

    const make451Probs = (w1: string, p1: number, w2: string, p2: number, pNone: number): number[] => {
      const probs = new Array<number>(labels.length).fill(0);
      const i1 = labels.indexOf(w1);
      const i2 = labels.indexOf(w2);
      probs[0] = pNone;
      probs[i1] = p1;
      probs[i2] = p2;
      const rem = Math.max(0, 1 - p1 - p2 - pNone);
      // Spread residual tail across remaining classes like label-smoothed 451-class softmax
      const tailVal = rem / (labels.length - 3);
      for (let i = 1; i < labels.length; i += 1) {
        if (i !== i1 && i !== i2) probs[i] = tailVal;
      }
      return probs;
    };

    // 1. Enabled sign with p1=0.55, p2=0.20 (margin=0.35 >= 0.26), pNone=0.02 -> locks cleanly
    let evts = decoder.stepProbabilities(make451Probs('muon', 0.55, 'hien', 0.2, 0.02), 1000);
    expect(evts[0]?.type).toBe('candidate');
    evts = decoder.stepProbabilities(make451Probs('muon', 0.55, 'hien', 0.2, 0.02), 1550);
    expect(evts[0]?.type).toBe('locked');

    // 2. Ambiguous tie (p1=0.56, p2=0.33 -> margin 0.23 < 0.26) -> never locks (emits unclear)
    evts = decoder.stepProbabilities(make451Probs('an', 0.56, 'uong', 0.33, 0.01), 2400);
    expect(evts[0]?.type).toBe('candidate');
    evts = decoder.stepProbabilities(make451Probs('an', 0.56, 'uong', 0.33, 0.01), 2950);
    expect(evts[0]?.type).toBe('unclear');

    // 3. Noisy none (p1=0.60, p2=0.12, pNone=0.16 > 0.10) -> never locks
    evts = decoder.stepProbabilities(make451Probs('pho', 0.60, 'bun', 0.12, 0.16), 3800);
    expect(evts[0]?.type).toBe('candidate');
    evts = decoder.stepProbabilities(make451Probs('pho', 0.60, 'bun', 0.12, 0.16), 4350);
    expect(evts[0]?.type).toBe('unclear');

    // 4. Disabled word ("thich") even with high dominance -> never locks
    evts = decoder.stepProbabilities(make451Probs('thich', 0.64, 'muon', 0.12, 0.005), 5200);
    expect(evts[0]?.type).toBe('candidate');
    evts = decoder.stepProbabilities(make451Probs('thich', 0.64, 'muon', 0.12, 0.005), 5750);
    expect(evts[0]?.type).toBe('unclear');

    // 5. Default 420ms holdGraceMs preserves active hold across a 390ms motion-blur dip to none
    evts = decoder.stepProbabilities(make451Probs('toi', 0.85, 'muon', 0.05, 0.01), 7000);
    expect(evts[0]?.type).toBe('candidate');
    const noneProbs = new Array<number>(labels.length).fill(0);
    noneProbs[0] = 1;
    evts = decoder.stepProbabilities(noneProbs, 7390);
    expect(evts[0]?.type).toBe('candidate');
    evts = decoder.stepProbabilities(make451Probs('toi', 0.72, 'muon', 0.08, 0.02), 7550);
    expect(evts[0]?.type).toBe('locked');

    // 6. Low-support disabled tail logits (>=406: an_mung, ban_khoan) cannot steal softmax from xin_chao or muon,
    //    while `none` still wins when the hand is resting and well-trained disabled `thich` (idx 41) stays intact.
    const makeLogits = (overrides: Record<string, number>): number[] => {
      const arr = new Array<number>(labels.length).fill(-4);
      for (const [w, v] of Object.entries(overrides)) {
        arr[labels.indexOf(w)] = v;
      }
      return arr;
    };
    const xinChaoStolenByBanKhoan = makeLogits({ xin_chao: 6.5, ban_khoan: 7.0, none: 2.0 });
    evts = decoder.stepLogits(xinChaoStolenByBanKhoan, 9000);
    expect(evts[0]?.type).toBe('candidate');
    evts = decoder.stepLogits(xinChaoStolenByBanKhoan, 9550);
    expect(evts[0]).toEqual(expect.objectContaining({ type: 'locked', word: 'xin_chao' }));

    // Resting hand where an_mung (tail) fired 9.0 and none=5.5 (muon=-4) -> must stay none, never falsely lock muon!
    const idleAnMung = makeLogits({ an_mung: 9.0, none: 5.5 });
    evts = decoder.stepLogits(idleAnMung, 10500);
    expect(evts).toEqual([]);

    // Well-trained disabled word `thich` (idx 41 < 406) stays in softmax and never locks `muon`
    const realThich = makeLogits({ thich: 8.5, muon: 5.0, none: 1.0 });
    evts = decoder.stepLogits(realThich, 11500);
    expect(evts[0]).toEqual(expect.objectContaining({ type: 'candidate', word: 'thich' }));
    evts = decoder.stepLogits(realThich, 12100);
    expect(evts[0]?.type).toBe('unclear');
  });

  test('CameraSentenceFlow clears stale unclear warning on active enabled candidate and auto-expires after 2.2s', () => {
    const flow = createCameraSentenceFlow({ enabledWords: ['xin_chao', 'pho'] });
    flow.startCapture(1000);
    flow.handleEvent({ type: 'hand', present: true, fps: 12 }, 1100);
    const withUnclear = flow.handleEvent({ type: 'unclear', tMs: 1500 }, 1500);
    expect(withUnclear.notice).toBeTruthy();

    // Active enabled candidate immediately clears the stale unclear warning
    const afterCand = flow.handleEvent({ type: 'candidate', word: 'pho', p: 0.72, p2: 0.1 }, 1700);
    expect(afterCand.notice).toBeNull();

    // Stale unclear warning also auto-expires after 2.2s without getting stuck
    flow.handleEvent({ type: 'unclear', tMs: 3000 }, 3000);
    expect(flow.tick(4500).notice).toBeTruthy();
    expect(flow.tick(5300).notice).toBeNull();
  });

  test('SignRecognizerRuntime Kotlin source keeps active-hand resting-belly filter, 950ms fast window, >=406 tail suppression, native Canvas overlay, async face NMM, and warmUpModels', () => {
    const fs = require('fs');
    const path = require('path');
    const kt = fs.readFileSync(
      path.join(__dirname, '../../android/app/src/main/java/com/nguoicam/app/recognizer/SignRecognizerRuntime.kt'),
      'utf8'
    );
    const canvasKt = fs.readFileSync(
      path.join(__dirname, '../../android/app/src/main/java/com/nguoicam/app/recognizer/SkeletonOverlayView.kt'),
      'utf8'
    );
    expect(kt).toContain('maybeDropIdleBellyHand');
    expect(kt).toContain('longArrayOf(950L, 1700L, 2500L, 3300L)');
    expect(kt).toContain('POST_LOCK_TAIL_DISCARD_MS = 220L');
    expect(kt).toContain('LOW_SUPPORT_TAIL_START_IDX = 406');
    expect(kt).toContain('maskLowSupportTailLogits');
    expect(kt).toContain('faceExecutor');
    expect(kt).toContain('faceBusy');
    expect(kt).toContain('RN_META_EMIT_INTERVAL_MS');
    expect(kt).toContain('fun warmUpModels');
    expect(canvasKt).toContain('class SkeletonOverlayView');
    expect(canvasKt).toContain('postInvalidateOnAnimation');
  });

  test('warmUpRecognizerModels invokes native warmUpModels safely and vslSentenceComposer orders subject + tu_choi/dong_y naturally', () => {
    const { warmUpRecognizerModels } = require('../../src/features/camera/nativeSignRecognizer.ts');
    const { composeVietnameseSentence } = require('../../src/features/camera/vslSentenceComposer.ts');

    const prevOs = Platform.OS;
    const prevMod = NativeModules.HandTalkRecognizer;
    try {
      const warmUpModels = jest.fn();
      Platform.OS = 'android';
      NativeModules.HandTalkRecognizer = {
        startCameraAndModel: jest.fn(),
        stopCameraAndModel: jest.fn(),
        warmUpModels,
      };
      warmUpRecognizerModels();
      expect(warmUpModels).toHaveBeenCalledTimes(1);
    } finally {
      Platform.OS = prevOs;
      NativeModules.HandTalkRecognizer = prevMod;
    }

    expect(composeVietnameseSentence(['xin_loi', 'toi', 'tu_choi'])).toBe('Xin lỗi, tôi từ chối.');
    expect(composeVietnameseSentence(['toi', 'tu_choi'])).toBe('Tôi từ chối.');
    expect(composeVietnameseSentence(['toi', 'dong_y'])).toBe('Tôi đồng ý.');
    expect(composeVietnameseSentence(['dong_y', 'toi', 'di', 'nha'])).toBe('Đồng ý, tôi về nhà.');
  });

  test('SketchpadView native Android Canvas is implemented and registered in SignRecognizerPackage', () => {
    const fs = require('fs');
    const path = require('path');
    const sketchKt = fs.readFileSync(
      path.join(__dirname, '../../android/app/src/main/java/com/nguoicam/app/recognizer/SketchpadView.kt'),
      'utf8'
    );
    const pkgKt = fs.readFileSync(
      path.join(__dirname, '../../android/app/src/main/java/com/nguoicam/app/recognizer/SignRecognizerPackage.kt'),
      'utf8'
    );
    expect(sketchKt).toContain('class SketchpadView');
    expect(sketchKt).toContain('HandTalkSketchpadView');
    expect(sketchKt).toContain('quadTo');
    expect(pkgKt).toContain('SketchpadViewManager()');
  });
});
