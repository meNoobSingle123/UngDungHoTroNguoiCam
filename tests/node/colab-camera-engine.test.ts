import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { getWordDisplayText } from '@sign/sign-ui';
import {
  COLAB_ENABLED_WORDS,
  COLAB_MODEL_LABELS,
  ColabPredictionDecoder,
  mapColabLabelToWordId,
} from '../../src/features/camera/colabPredictionDecoder.ts';
import {
  REVIEW_DELAY_MS,
  createCameraSentenceFlow,
} from '../../src/features/camera/cameraSentenceFlow.ts';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ASSETS_DIR = path.join(ROOT_DIR, 'android/app/src/main/assets/vsl_model');

describe('Colab CTC V3 & 20-word TFLite assets and decoder integration', () => {
  it('bundles CTC V3 binary weights, vocab, Pose/Hand landmarkers, 20-word TFLite, and sample videos', () => {
    const ctcWeightsPath = path.join(ASSETS_DIR, 'ctc_v3_weights.bin');
    const ctcVocabPath = path.join(ASSETS_DIR, 'ctc_v3_vocab.json');
    const poseTaskPath = path.join(ASSETS_DIR, 'pose_landmarker_lite.task');
    const mpTaskPath = path.join(ASSETS_DIR, 'hand_landmarker.task');
    const modelPath = path.join(ASSETS_DIR, 'sign_model.tflite');
    const labelsPath = path.join(ASSETS_DIR, 'labels.json');
    const prepPath = path.join(ASSETS_DIR, 'preprocessing.json');

    assert.ok(fs.existsSync(ctcWeightsPath));
    assert.equal(fs.statSync(ctcWeightsPath).size, 3_674_644);
    const header = fs.readFileSync(ctcWeightsPath).subarray(0, 16);
    assert.equal(header.subarray(0, 5).toString('ascii'), 'CTCV3');
    assert.equal(header.readUInt32LE(8), 3457);
    assert.equal(header.readUInt32LE(12), 128);

    const ctcVocab = JSON.parse(fs.readFileSync(ctcVocabPath, 'utf8')) as string[];
    assert.equal(ctcVocab.length, 3457);
    assert.equal(ctcVocab[0], '');

    assert.ok(fs.existsSync(poseTaskPath) && fs.statSync(poseTaskPath).size > 1_000_000);
    assert.ok(fs.existsSync(mpTaskPath) && fs.statSync(mpTaskPath).size > 1_000_000);
    assert.ok(fs.existsSync(modelPath) && fs.statSync(modelPath).size > 50_000);

    for (const mp4 of ['sign_benh_vien.mp4', 'sign_cuu.mp4', 'sign_an.mp4', 'sign_xin_loi.mp4']) {
      const vp = path.join(ASSETS_DIR, mp4);
      assert.ok(fs.existsSync(vp) && fs.statSync(vp).size > 15_000, `Missing sample video ${mp4}`);
    }

    const labels = JSON.parse(fs.readFileSync(labelsPath, 'utf8')) as string[];
    const prep = JSON.parse(fs.readFileSync(prepPath, 'utf8')) as {
      num_frames: number;
      feature_size: number;
      feature_version: string;
      selected_labels: string[];
    };

    assert.deepEqual(labels, [...COLAB_MODEL_LABELS]);
    assert.equal(prep.num_frames, 30);
    assert.equal(prep.feature_size, 128);
    assert.equal(prep.feature_version, 'hands_xy_screen_v1');
  });

  it('decodes both isolated 20-word gestures and continuous CTC V3 gloss sequences', () => {
    assert.equal(mapColabLabelToWordId('Ăn'), 'an');
    assert.equal(mapColabLabelToWordId('Xin lỗi'), 'xin_loi');
    assert.equal(mapColabLabelToWordId('tôi'), 'toi');
    assert.equal(getWordDisplayText(mapColabLabelToWordId('Bệnh viện')), 'Bệnh viện');

    const decoder = new ColabPredictionDecoder();

    // Isolated 20-word step
    let evts = decoder.step('Bệnh viện', 0.88, 0.05, 100);
    assert.equal(evts[0]?.type, 'candidate');
    evts = decoder.step('Bệnh viện', 0.91, 0.04, 660);
    assert.equal(evts[0]?.type, 'locked');

    // Continuous CTC V3 sequence step: candidate on first window, locks on matching second window
    evts = decoder.stepCtcSequence(['tôi', 'của bạn', 'có không?'], 0.78, 2000);
    assert.equal(evts.length, 1);
    assert.equal(evts[0]?.type, 'candidate');

    evts = decoder.stepCtcSequence(['tôi', 'của bạn', 'có không?'], 0.81, 2600);
    assert.equal(evts.length, 3);
    assert.ok(evts.every((e) => e.type === 'locked'));
  });

  it('accepts arbitrary CTC V3 glosses when acceptAllLockedWords is enabled and speaks via TTS', () => {
    const spoken: string[] = [];
    const flow = createCameraSentenceFlow({
      enabledWords: COLAB_ENABLED_WORDS,
      acceptAllLockedWords: true,
      onSpeak: (text) => spoken.push(text),
      fallbackJoinWords: (words, modifier) => {
        if (words.length === 0) return null;
        const base = words.map((w) => getWordDisplayText(w)).join(' ').replace(/[.?!]+$/, '');
        return modifier === 'urgent' ? `${base}!` : modifier === 'question' ? `${base}?` : `${base}.`;
      },
    });

    flow.startCapture(0);
    flow.handleEvent(
      { type: 'locked', word: mapColabLabelToWordId('bạn'), p: 0.85, tMs: 500 },
      500
    );
    flow.handleEvent(
      { type: 'locked', word: mapColabLabelToWordId('của bạn'), p: 0.84, tMs: 501 },
      501
    );
    flow.handleEvent(
      { type: 'locked', word: mapColabLabelToWordId('có không?'), p: 0.86, tMs: 502 },
      502
    );

    const rev = flow.finishCapture('question', 1200);
    assert.equal(rev.phase, 'reviewing');
    assert.equal(rev.pendingSentence, 'Bạn của bạn có không?');

    flow.tick(1200 + REVIEW_DELAY_MS);
    assert.deepEqual(spoken, ['Bạn của bạn có không?']);
  });
});
