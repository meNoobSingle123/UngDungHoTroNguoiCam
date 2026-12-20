"""Unit tests for the HandTalk VSL-HCM ML preprocessing and dataset pipeline."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

import numpy as np

from ml.src.bundle import build_bundle_meta, export_recognizer_bundle
from ml.src.dataset import (
    augment_sequence_262,
    group_kfold_splits,
    mirror_sequence_262,
    signer_independent_split,
    synthesize_hard_none_samples,
)
from ml.src.features import FEATURE_DIM, WINDOW_STEPS, build_sequence_30x262
from ml.src.model import (
    SUPPORTED_BACKBONES,
    compute_masked_active_logits,
    evaluate_decoder_operating_point,
    fit_temperature_scaling,
    softmax_logits,
)
from ml.src.primary_signer import DetectedHand, PrimarySignerTracker


REPO_ROOT = Path(__file__).resolve().parents[2]


def _make_pose(
    center_x: float = 0.50,
    center_y: float = 0.45,
    shoulder_w: float = 0.24,
    wrist_l: tuple[float, float] = (0.62, 0.55),
    wrist_r: tuple[float, float] = (0.38, 0.55),
    vis: float = 0.95,
) -> np.ndarray:
    pose = np.zeros((33, 4), dtype=np.float32)
    pose[:, 3] = vis
    pose[0, :3] = [center_x, center_y - shoulder_w * 0.58, 0.0]
    pose[9, :3] = [center_x + shoulder_w * 0.08, center_y - shoulder_w * 0.42, 0.0]
    pose[10, :3] = [center_x - shoulder_w * 0.08, center_y - shoulder_w * 0.42, 0.0]
    pose[11, :3] = [center_x + shoulder_w * 0.5, center_y, 0.0]
    pose[12, :3] = [center_x - shoulder_w * 0.5, center_y, 0.0]
    pose[13, :3] = [center_x + shoulder_w * 0.6, center_y + shoulder_w * 0.50, 0.0]
    pose[14, :3] = [center_x - shoulder_w * 0.6, center_y + shoulder_w * 0.50, 0.0]
    pose[15, :3] = [wrist_l[0], wrist_l[1], 0.0]
    pose[16, :3] = [wrist_r[0], wrist_r[1], 0.0]
    pose[23, :3] = [center_x + shoulder_w * 0.4, center_y + shoulder_w * 1.45, 0.0]
    pose[24, :3] = [center_x - shoulder_w * 0.4, center_y + shoulder_w * 1.45, 0.0]
    return pose


def _make_hand(wrist_xy: tuple[float, float], spread: float = 0.05, z_step: float = 0.01) -> np.ndarray:
    pts = np.zeros((21, 3), dtype=np.float32)
    pts[0] = [wrist_xy[0], wrist_xy[1], 0.0]
    for idx in range(1, 21):
        pts[idx] = [
            wrist_xy[0] + ((idx % 5) - 2) * spread * 0.25,
            wrist_xy[1] - (idx // 5 + 1) * spread * 0.25,
            -z_step * (idx % 3),
        ]
    return pts


class MlPipelineTests(unittest.TestCase):
    def test_config_matches_spec_word_ids(self) -> None:
        words_spec = json.loads((REPO_ROOT / "docs/spec/words.json").read_text(encoding="utf-8"))
        labels_spec = json.loads(
            (REPO_ROOT / "docs/spec/recognizer-bundle/labels.json").read_text(encoding="utf-8")
        )
        cfg = json.loads((REPO_ROOT / "ml/config/vsl_hcm_v1.json").read_text(encoding="utf-8"))

        self.assertEqual(cfg["dialect"], "HCM")
        self.assertEqual(cfg["steps"], WINDOW_STEPS)
        self.assertEqual(cfg["features"], FEATURE_DIM)
        self.assertEqual(cfg["labels"], ["none", *[w["id"] for w in words_spec]])
        self.assertEqual(cfg["labels"], labels_spec)

    def test_primary_signer_locks_center_and_rejects_bystander_hands(self) -> None:
        tracker = PrimarySignerTracker()
        primary_pose = _make_pose(center_x=0.50, center_y=0.45, shoulder_w=0.26, wrist_l=(0.64, 0.56), wrist_r=(0.36, 0.56))
        bystander_pose = _make_pose(center_x=0.14, center_y=0.48, shoulder_w=0.18, wrist_l=(0.18, 0.55), wrist_r=(0.08, 0.55))

        hands = [
            DetectedHand(landmarks=_make_hand((0.18, 0.55)), handedness="left", score=0.99),
            DetectedHand(landmarks=_make_hand((0.08, 0.55)), handedness="right", score=0.98),
            DetectedHand(landmarks=_make_hand((0.63, 0.55)), handedness="left", score=0.90),
            DetectedHand(landmarks=_make_hand((0.37, 0.55)), handedness="right", score=0.89),
        ]

        sel = tracker.process_frame([bystander_pose, primary_pose], hands)
        self.assertTrue(sel.has_primary_pose)
        self.assertTrue(sel.has_left_hand)
        self.assertTrue(sel.has_right_hand)
        # Must pick primary wrists (~0.63 and ~0.37), NOT bystander wrists (0.18 and 0.08)
        self.assertAlmostEqual(float(sel.left_hand[0, 0]), 0.63, places=3)
        self.assertAlmostEqual(float(sel.right_hand[0, 0]), 0.37, places=3)

        # Even if bystander walks closer at edge with only bystander hands present,
        # tracker drops foreign hands instead of attaching them to the central signer.
        sel_edge_only = tracker.process_frame(
            [bystander_pose, primary_pose],
            [DetectedHand(landmarks=_make_hand((0.18, 0.55)), handedness="left", score=0.99)],
        )
        self.assertTrue(sel_edge_only.has_primary_pose)
        self.assertFalse(sel_edge_only.has_left_hand)
        self.assertFalse(sel_edge_only.has_right_hand)

    def test_262_features_invariant_to_shift_and_scale(self) -> None:
        t1 = PrimarySignerTracker()
        t2 = PrimarySignerTracker()

        sels_a = []
        sels_b = []
        for step in range(20):
            dx = step * 0.002
            dy = -step * 0.003
            p_a = _make_pose(center_x=0.48, center_y=0.45, shoulder_w=0.20, wrist_l=(0.58 + dx, 0.52 + dy), wrist_r=(0.38, 0.52))
            h_a = [
                DetectedHand(_make_hand((0.58 + dx, 0.52 + dy), spread=0.04), "left", 0.95),
                DetectedHand(_make_hand((0.38, 0.52), spread=0.04), "right", 0.95),
            ]
            sels_a.append(t1.process_frame([p_a], h_a))

            # Shifted right and scaled 1.4x (closer to camera)
            scale = 1.4
            p_b = _make_pose(
                center_x=0.60,
                center_y=0.50,
                shoulder_w=0.20 * scale,
                wrist_l=(0.60 + (0.10 + dx) * scale, 0.50 + (0.07 + dy) * scale),
                wrist_r=(0.60 - 0.10 * scale, 0.50 + 0.07 * scale),
            )
            h_b = [
                DetectedHand(_make_hand((0.60 + (0.10 + dx) * scale, 0.50 + (0.07 + dy) * scale), spread=0.04 * scale, z_step=0.01 * scale), "left", 0.95),
                DetectedHand(_make_hand((0.60 - 0.10 * scale, 0.50 + 0.07 * scale), spread=0.04 * scale, z_step=0.01 * scale), "right", 0.95),
            ]
            sels_b.append(t2.process_frame([p_b], h_b))

        seq_a = build_sequence_30x262(sels_a)
        seq_b = build_sequence_30x262(sels_b)
        self.assertEqual(seq_a.shape, (30, 262))
        self.assertTrue(np.isfinite(seq_a).all())
        # Static coords + velocities + distances stay nearly identical after normalization
        np.testing.assert_allclose(seq_a[:, :258], seq_b[:, :258], atol=1e-4)

    def test_signer_independent_split_and_augmentation(self) -> None:
        signers = [f"s{i // 4:02d}" for i in range(48)]  # 12 unique signers x 4 clips
        labels = [i % 4 for i in range(48)]
        tr, va, te = signer_independent_split(signers, labels, seed=42)

        tr_s = {signers[i] for i in tr}
        va_s = {signers[i] for i in va}
        te_s = {signers[i] for i in te}
        self.assertTrue(tr_s.isdisjoint(va_s))
        self.assertTrue(tr_s.isdisjoint(te_s))
        self.assertTrue(va_s.isdisjoint(te_s))
        self.assertEqual(len(tr) + len(va) + len(te), len(signers))

        tracker = PrimarySignerTracker()
        sels = [
            tracker.process_frame(
                [_make_pose()],
                [DetectedHand(_make_hand((0.62, 0.55)), "left", 0.95)],
            )
            for _ in range(15)
        ]
        base = build_sequence_30x262(sels)
        mirrored = mirror_sequence_262(base)
        self.assertEqual(mirrored[0, 258], 0.0)
        self.assertEqual(mirrored[0, 259], 1.0)

        rng = np.random.default_rng(7)
        aug = augment_sequence_262(base, rng)
        self.assertEqual(aug.shape, (30, 262))
        self.assertTrue(np.isfinite(aug).all())

    def test_ownership_competition_drops_hand_near_bystander_wrist(self) -> None:
        tracker = PrimarySignerTracker()
        primary_pose = _make_pose(center_x=0.50, shoulder_w=0.26, wrist_l=(0.64, 0.56), wrist_r=(0.36, 0.56))
        # Bystander steps close to the right edge of primary signer's ROI
        bystander_pose = _make_pose(center_x=0.22, shoulder_w=0.22, wrist_l=(0.30, 0.56), wrist_r=(0.14, 0.56))
        # Hand at (0.31, 0.56) is within 0.55*0.26=0.143 of primary right wrist (0.05),
        # yet much closer to bystander's left wrist (0.01). Ownership check must reject it.
        foreign_hand = DetectedHand(_make_hand((0.31, 0.56)), handedness="left", score=0.96)
        sel = tracker.process_frame([bystander_pose, primary_pose], [foreign_hand])
        self.assertTrue(sel.has_primary_pose)
        self.assertFalse(sel.has_left_hand)
        self.assertFalse(sel.has_right_hand)

    def test_temperature_scaling_and_bundle_passes_repo_validator(self) -> None:
        cfg = json.loads((REPO_ROOT / "ml/config/vsl_hcm_v1.json").read_text(encoding="utf-8"))
        labels = list(cfg["labels"])
        word_ids = [w for w in labels if w != "none"]

        rng = np.random.default_rng(123)
        # Overconfident synthetic logits on stage1 (11 active classes)
        val_logits = np.full((30, len(labels)), -4.0, dtype=np.float32)
        val_labels = np.array([i % 11 for i in range(30)], dtype=np.int64)
        for row_idx, lbl in enumerate(val_labels):
            val_logits[row_idx, lbl] = 6.0
        masked = compute_masked_active_logits(val_logits, list(range(11)))
        temp = fit_temperature_scaling(masked, val_labels)
        self.assertGreaterEqual(temp, 0.6)
        probs = softmax_logits(masked, temperature=temp)
        np.testing.assert_allclose(probs.sum(axis=-1), 1.0, atol=1e-5)

        op = evaluate_decoder_operating_point(probs, val_labels, none_index=0, threshold=0.80, margin=0.20)
        self.assertGreaterEqual(op["acceptedWordPrecision"], 0.99)
        self.assertEqual(op["noneFalsePositiveRate"], 0.0)
        self.assertEqual(
            set(SUPPORTED_BACKBONES),
            {"conformer", "mstcn_transformer", "part_fusion_net", "tcn_bigru", "bigru_only", "tcn_only"},
        )

        # Verify false-positive tracking when a `none` sample has overconfident wrong logit
        bad_probs = np.zeros((2, len(labels)), dtype=np.float32)
        bad_probs[0, 1] = 0.92
        bad_probs[0, 0] = 0.08
        bad_probs[1, 0] = 0.95
        bad_probs[1, 1] = 0.05
        op_bad = evaluate_decoder_operating_point(bad_probs, np.array([0, 0]), none_index=0, threshold=0.80, margin=0.20)
        self.assertAlmostEqual(op_bad["noneFalsePositiveRate"], 0.5, places=4)

        # Verify reporting helpers inside 03_train_and_eval.py (per-word, lighting, signers, confusions)
        spec = importlib.util.spec_from_file_location(
            "train_and_eval", REPO_ROOT / "ml/scripts/03_train_and_eval.py"
        )
        assert spec is not None and spec.loader is not None
        train_mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(train_mod)

        y_true = np.array([0, 1, 1, 2, 2, 2], dtype=np.int64)
        y_pred = np.array([0, 1, 2, 2, 2, 1], dtype=np.int64)
        probs_mock = np.full((6, 21), 0.01, dtype=np.float32)
        probs_mock[np.arange(6), y_pred] = 0.85
        per_word = train_mod._compute_per_word_table(
            y_true, y_pred, probs_mock, labels, [0, 1, 2], target_acc=0.90
        )
        self.assertEqual(per_word[0]["word"], "none")
        self.assertAlmostEqual(per_word[0]["accuracy"], 1.0)
        luma = np.array([50.0, 60.0, 120.0, 130.0, 190.0, 200.0], dtype=np.float32)
        l_stats = train_mod._compute_lighting_breakdown(y_true, y_pred, luma)
        self.assertEqual(l_stats["dark (<70)"]["count"], 2)
        self.assertEqual(l_stats["normal (70-170)"]["count"], 2)
        self.assertEqual(l_stats["bright (>170)"]["count"], 2)
        s_stats = train_mod._compute_signer_breakdown(
            y_true, y_pred, np.array(["s1", "s1", "s2", "s2", "s3", "s3"])
        )
        self.assertEqual(len(s_stats), 3)
        cm = np.array([[1, 0, 0], [0, 1, 1], [0, 1, 2]])
        top_c = train_mod._top_confusions(cm, ["none", "xin_chao", "cam_on"])
        self.assertEqual(len(top_c), 2)

        mis = train_mod._collect_misclassified_clips(
            y_true=y_true,
            y_pred=y_pred,
            probs=probs_mock,
            labels=labels,
            test_signers=np.array(["s1", "s1", "s2", "s2", "s3", "s3"]),
            clip_ids=np.array([f"c{i}.mp4" for i in range(6)]),
            brightness=luma,
            hand_rates=np.ones(6, dtype=np.float32),
            durations=np.full(6, 1.5, dtype=np.float32),
        )
        self.assertEqual(len(mis), 2)
        self.assertEqual({m["clipId"] for m in mis}, {"c2.mp4", "c5.mp4"})

        per_word_acc = {w: (0.94 if w in cfg["stages"]["stage1"] else 0.0) for w in word_ids}
        meta = build_bundle_meta(
            version=cfg["bundleVersion"],
            preprocess_version=cfg["preprocessVersion"],
            word_ids=word_ids,
            per_word_val_acc=per_word_acc,
            active_words=[w for w in cfg["stages"]["stage1"] if w != "none"],
            target_enabled_val_acc=0.90,
        )
        enabled_words = [w["id"] for w in meta["words"] if w["enabled"]]
        self.assertEqual(len(enabled_words), 10)

        with tempfile.TemporaryDirectory() as tmpdir:
            bundle_dir = Path(tmpdir) / "recognizer-bundle"
            export_recognizer_bundle(
                out_bundle_dir=bundle_dir,
                tflite_bytes=b"TFL3-MOCK-HEADER-FOR-SCHEMA-TEST",
                labels=labels,
                meta=meta,
                golden_frames=rng.normal(0.0, 0.2, size=(22, 30, 262)).astype(np.float32),
                golden_logits=masked[:22],
            )
            if (REPO_ROOT / "node_modules/typescript").is_dir() and (REPO_ROOT / "scripts/node-ts-register.mjs").is_file():
                proc = subprocess.run(
                    ["node", str(REPO_ROOT / "scripts/validate-recognizer-bundle.mjs"), str(bundle_dir)],
                    capture_output=True,
                    text=True,
                    check=False,
                )
                self.assertEqual(proc.returncode, 0, msg=proc.stdout + proc.stderr)
                self.assertIn("Bundle validation PASSED", proc.stdout)
            else:
                self.assertTrue((bundle_dir / "model.tflite").is_file())
                self.assertTrue((bundle_dir / "labels.json").is_file())
                self.assertTrue((bundle_dir / "meta.json").is_file())
                self.assertGreaterEqual(len(list((bundle_dir / "golden").iterdir())), 20)

    def test_front_closeup_missing_hips_matches_back_cam_and_group_kfold(self) -> None:
        t_full = PrimarySignerTracker()
        t_front = PrimarySignerTracker()
        sels_full, sels_front = [], []
        for step in range(15):
            dx = step * 0.003
            p_full = _make_pose(center_x=0.5, shoulder_w=0.22, wrist_l=(0.60 + dx, 0.52), wrist_r=(0.40, 0.52))
            p_front = p_full.copy()
            # Simulate close-up front camera where hips (23, 24) fall outside frame & have garbage coords
            p_front[23] = [0.95, 1.45, 0.2, 0.0]
            p_front[24] = [0.05, 1.45, 0.2, 0.0]
            hands = [DetectedHand(_make_hand((0.60 + dx, 0.52)), "left", 0.94)]
            sels_full.append(t_full.process_frame([p_full], hands))
            sels_front.append(t_front.process_frame([p_front], hands))

        seq_full = build_sequence_30x262(sels_full)
        seq_front = build_sequence_30x262(sels_front)
        # Missing hips zeroed cleanly at indices 153..158 (last 2 of 11 upper pose joints)
        self.assertTrue(np.all(seq_front[:, 153:159] == 0.0))
        # Hands + upper pose (excluding hips) + velocities + distances must match identically
        np.testing.assert_allclose(seq_full[:, :153], seq_front[:, :153], atol=1e-4)
        np.testing.assert_allclose(seq_full[:, 159:], seq_front[:, 159:], atol=1e-4)

        signers = [f"s{i // 4:02d}" for i in range(60)]  # 15 signers
        labels = [i % 5 for i in range(60)]
        folds = group_kfold_splits(signers, labels, n_folds=5, seed=42)
        self.assertEqual(len(folds), 5)
        seen_test_signers = set()
        for tr, va, te in folds:
            tr_s, va_s, te_s = {signers[i] for i in tr}, {signers[i] for i in va}, {signers[i] for i in te}
            self.assertTrue(tr_s.isdisjoint(va_s))
            self.assertTrue(tr_s.isdisjoint(te_s))
            self.assertTrue(va_s.isdisjoint(te_s))
            seen_test_signers.update(te_s)
        self.assertEqual(len(seen_test_signers), 15)

    def test_sliding_window_video_reads_full_multi_sign_sequence_and_sha256_dedupe(self) -> None:
        spec_pv = importlib.util.spec_from_file_location(
            "predict_video", REPO_ROOT / "ml/scripts/05_predict_video.py"
        )
        assert spec_pv is not None and spec_pv.loader is not None
        pv_mod = importlib.util.module_from_spec(spec_pv)
        spec_pv.loader.exec_module(pv_mod)

        labels = json.loads((REPO_ROOT / "ml/config/vsl_hcm_v1.json").read_text(encoding="utf-8"))["labels"]

        def prob_vec(word: str, conf: float) -> np.ndarray:
            v = np.full(len(labels), (1.0 - conf) / (len(labels) - 1), dtype=np.float32)
            v[labels.index(word)] = conf
            return v

        # Timeline: none -> brief 1-frame spike -> xin_chao (600ms) -> none -> toi (600ms) -> none -> an (600ms)
        stream = [
            (0, prob_vec("none", 0.90)),
            (200, prob_vec("cam_on", 0.88)),   # brief transient < 500ms must be ignored
            (400, prob_vec("none", 0.90)),
            (600, prob_vec("xin_chao", 0.92)),
            (900, prob_vec("xin_chao", 0.93)),
            (1200, prob_vec("xin_chao", 0.94)),  # locks xin_chao
            (1500, prob_vec("none", 0.91)),
            (2100, prob_vec("toi", 0.90)),
            (2400, prob_vec("toi", 0.91)),
            (2700, prob_vec("toi", 0.92)),      # locks toi
            (3000, prob_vec("none", 0.93)),
            (3600, prob_vec("an", 0.91)),
            (3900, prob_vec("an", 0.92)),
            (4200, prob_vec("an", 0.93)),       # locks an
        ]
        res = pv_mod.decode_sliding_window_probs([p for _, p in stream], [t for t, _ in stream], labels)
        self.assertEqual(res["lockedWords"], ["xin_chao", "toi", "an"])

        spec_ex = importlib.util.spec_from_file_location(
            "extract_videos", REPO_ROOT / "ml/scripts/02_extract_videos.py"
        )
        assert spec_ex is not None and spec_ex.loader is not None
        ex_mod = importlib.util.module_from_spec(spec_ex)
        spec_ex.loader.exec_module(ex_mod)
        with tempfile.TemporaryDirectory() as td:
            f1 = Path(td) / "a.mp4"
            f2 = Path(td) / "b.mp4"
            f1.write_bytes(b"same-video-bytes")
            f2.write_bytes(b"same-video-bytes")
            self.assertEqual(ex_mod.file_sha256(f1), ex_mod.file_sha256(f2))

    def test_hand_dropout_augmentation_and_training_upgrade_contract(self) -> None:
        tracker = PrimarySignerTracker()
        sels = []
        for step in range(15):
            dx = step * 0.004
            pose = _make_pose(center_x=0.5, shoulder_w=0.24, wrist_l=(0.62 + dx, 0.54), wrist_r=(0.38, 0.54))
            hands = [DetectedHand(_make_hand((0.62 + dx, 0.54)), "left", 0.95)]
            sels.append(tracker.process_frame([pose], hands))

        seq = build_sequence_30x262(sels)
        orig_hand_frames = int(np.sum(seq[:, 258] > 0.5))
        self.assertEqual(orig_hand_frames, WINDOW_STEPS)

        rng = np.random.default_rng(123)
        aug = augment_sequence_262(seq, rng, allow_mirror=False, hand_drop_prob=1.0)
        self.assertEqual(aug.shape, (WINDOW_STEPS, FEATURE_DIM))
        self.assertTrue(np.all(np.isfinite(aug)))

        dropped = np.where((aug[:, 258] < 0.5) & (aug[:, 259] < 0.5))[0]
        self.assertGreaterEqual(len(dropped), 1)
        self.assertLessEqual(len(dropped), 2)
        for dt in dropped:
            self.assertTrue(np.all(aug[dt, 0:126] == 0.0))
            self.assertTrue(np.all(aug[dt, 249:258] == 0.0))
            self.assertEqual(float(aug[dt, 260]), 1.0)

        train_src = (REPO_ROOT / "ml/scripts/03_train_and_eval.py").read_text(encoding="utf-8")
        self.assertIn("label_smoothing=0.05", train_src)
        self.assertIn("sample_weight=sample_weight", train_src)
        model_src = (REPO_ROOT / "ml/src/model.py").read_text(encoding="utf-8")
        self.assertIn("SpatialDropout1D", model_src)
        self.assertIn("regularizers.l2", model_src)

    def test_vsl_v2_collector_filters_15_words_excludes_northern_giup_and_preserves_splits(self) -> None:
        import importlib.util
        import json
        import tempfile
        import unicodedata
        import numpy as np

        script_path = Path(__file__).resolve().parents[1] / "scripts/02_extract_videos.py"
        spec = importlib.util.spec_from_file_location("extract_videos_mod", script_path)
        assert spec is not None and spec.loader is not None
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)

        self.assertEqual(len(mod.VSL_V2_GLOSS_TO_WORD), 20)
        self.assertEqual(mod.VSL_V2_GLOSS_TO_WORD["Giúp đỡ"], "giup_do")
        self.assertEqual(mod.VSL_V2_GLOSS_TO_WORD["Phở"], "pho")
        self.assertEqual(mod.VSL_V2_GLOSS_TO_WORD["Bệnh viện"], "benh_vien")
        self.assertEqual(mod.VSL_V2_GLOSS_TO_WORD["Không cần"], "khong_can")
        self.assertEqual(mod.VSL_V2_GLOSS_TO_WORD["Cho"], "cho")
        self.assertEqual(mod.VSL_V2_GLOSS_TO_WORD["Cần"], "can")
        self.assertNotIn("Giúp", mod.VSL_V2_GLOSS_TO_WORD)

        white_frame = np.full((16, 16, 3), 255, dtype=np.uint8)
        textured = np.arange(16 * 16 * 3, dtype=np.uint8).reshape(16, 16, 3)
        self.assertTrue(mod.is_solid_flash_frame(white_frame))
        self.assertFalse(mod.is_solid_flash_frame(textured))

        cfg = json.loads((Path(__file__).resolve().parents[1] / "config/vsl_hcm_v1.json").read_text(encoding="utf-8"))
        label_to_idx = {w: i for i, w in enumerate(cfg["labels"])}

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "frame_splited"
            samples = [
                root / "train" / "Chào" / "01.mp4",
                root / "train" / unicodedata.normalize("NFD", "Giúp đỡ") / "02.mp4",
                root / "train" / "Giúp" / "03.mp4",
                root / "train" / "Ngủ" / "04.mp4",
                root / "test" / "Cảm ơn" / "05.mp4",
                root / "test" / "Giúp" / "06.mp4",
                root / "test" / "Cười" / "07.mp4",
            ]
            for fp in samples:
                fp.parent.mkdir(parents=True, exist_ok=True)
                fp.write_bytes(b"fake-mp4")

            jobs = mod.collect_vsl_v2_jobs(root, label_to_idx=label_to_idx, oov_none_limit=10)
            by_name = {vp.name: (sid, wid, hint) for sid, wid, vp, _, hint in jobs}

            self.assertEqual(by_name["01.mp4"], ("vsl2_train", "xin_chao", "vsl2_train"))
            self.assertEqual(by_name["02.mp4"], ("vsl2_train", "giup_do", "vsl2_train"))
            self.assertEqual(by_name["04.mp4"], ("vsl2_train", "none", "vsl2_train"))
            self.assertEqual(by_name["05.mp4"], ("vsl2_test", "cam_on", "vsl2_test"))
            self.assertEqual(by_name["07.mp4"], ("vsl2_test", "none", "vsl2_test"))
            self.assertNotIn("03.mp4", by_name)
            self.assertNotIn("06.mp4", by_name)

    def test_prepare_dataset_splits_keeps_vsl2_test_locked_and_masks_missing_classes(self) -> None:
        import importlib.util
        import json
        import numpy as np

        script_path = Path(__file__).resolve().parents[1] / "scripts/03_train_and_eval.py"
        spec = importlib.util.spec_from_file_location("train_eval_mod", script_path)
        assert spec is not None and spec.loader is not None
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)

        cfg = json.loads((Path(__file__).resolve().parents[1] / "config/vsl_hcm_v1.json").read_text(encoding="utf-8"))
        labels = list(cfg["labels"])
        active_idx = [labels.index(w) for w in cfg["stages"]["stage2"]]
        # Simulate a partial dataset missing 2 words to verify graceful masking & solo raw merge
        missing_words = {"cho", "benh_vien"}
        present_idx = [i for i in active_idx if labels[i] not in missing_words]

        signers_list = []
        y_list = []
        hints_list = []
        for idx in present_idx:
            for _ in range(5):
                signers_list.append("vsl2_train")
                y_list.append(idx)
                hints_list.append("vsl2_train")
            for _ in range(2):
                signers_list.append("vsl2_test")
                y_list.append(idx)
                hints_list.append("vsl2_test")

        signers = np.asarray(signers_list, dtype=str)
        y = np.asarray(y_list, dtype=np.int64)
        hints = np.asarray(hints_list, dtype=str)

        # Case A: Pure vsl-v2 (16 trained classes, 5 missing masked cleanly, vsl2_test locked)
        tr, va, te, trained_idx, meta = mod.prepare_dataset_splits_and_active_classes(
            signers=signers,
            y=y,
            active_idx=active_idx,
            splits_cfg=cfg["collectionPlan"]["splits"],
            seed=42,
            split_hints=hints,
        )
        expected_vsl2_test = set(np.flatnonzero(hints == "vsl2_test").tolist())
        self.assertEqual(set(te.tolist()), expected_vsl2_test)
        self.assertTrue(set(tr.tolist()).isdisjoint(expected_vsl2_test))
        self.assertTrue(set(va.tolist()).isdisjoint(expected_vsl2_test))
        self.assertEqual(trained_idx, present_idx)
        self.assertFalse(meta["groupKFoldEligible"])

        # Case B: Merge 1 solo self-recorded signer with missing word `cho` -> Train-only, no leakage
        cho_idx = labels.index("cho")
        s_solo = np.concatenate([signers, np.array(["signer_01", "signer_01"], dtype=str)])
        y_solo = np.concatenate([y, np.array([cho_idx, cho_idx], dtype=np.int64)])
        h_solo = np.concatenate([hints, np.array(["", ""], dtype=str)])
        tr_b, va_b, te_b, trained_b, meta_b = mod.prepare_dataset_splits_and_active_classes(
            signers=s_solo,
            y=y_solo,
            active_idx=active_idx,
            splits_cfg=cfg["collectionPlan"]["splits"],
            seed=42,
            split_hints=h_solo,
        )
        raw_solo_idx = {len(signers), len(signers) + 1}
        self.assertTrue(raw_solo_idx.issubset(set(tr_b.tolist())))
        self.assertTrue(raw_solo_idx.isdisjoint(set(va_b.tolist())))
        self.assertTrue(raw_solo_idx.isdisjoint(set(te_b.tolist())))
        self.assertEqual(meta_b["rawClipsInTrainOnly"], 2)
        self.assertIn(cho_idx, trained_b)

        # Case C: Merge >= 3 self-recorded signers -> raw signers split signer-independently + vsl2_test locked
        extra_s = np.array(["signer_01", "signer_02", "signer_03", "signer_04"], dtype=str)
        extra_y = np.full(4, cho_idx, dtype=np.int64)
        extra_h = np.full(4, "", dtype=str)
        tr_c, va_c, te_c, trained_c, meta_c = mod.prepare_dataset_splits_and_active_classes(
            signers=np.concatenate([signers, extra_s]),
            y=np.concatenate([y, extra_y]),
            active_idx=active_idx,
            splits_cfg=cfg["collectionPlan"]["splits"],
            seed=42,
            split_hints=np.concatenate([hints, extra_h]),
        )
        self.assertEqual(meta_c["rawClipsInTrainOnly"], 0)
        self.assertTrue(expected_vsl2_test.issubset(set(te_c.tolist())))
        raw_tr_s = set(np.concatenate([signers, extra_s])[tr_c][np.isin(tr_c, range(len(signers), len(signers) + 4))].tolist())
        raw_te_s = set(np.concatenate([signers, extra_s])[te_c][np.isin(te_c, range(len(signers), len(signers) + 4))].tolist())
        self.assertTrue(raw_tr_s.isdisjoint(raw_te_s))
        self.assertIn(cho_idx, trained_c)

    def test_kaggle_notebook_uses_shallow_lookup_and_guards_skipped_kfold(self) -> None:
        import json

        nb_path = Path(__file__).resolve().parents[1] / "notebooks/HandTalk_VSL_HCM_Kaggle_Train.ipynb"
        nb = json.loads(nb_path.read_text(encoding="utf-8"))
        sources = "\n".join("".join(c.get("source", [])) for c in nb.get("cells", []))

        self.assertNotIn("Path('/kaggle/input').glob('**/", sources)
        self.assertIn("_find_input_repo_dirs", sources)
        self.assertIn("_find_vsl2_frame_splited", sources)
        self.assertIn("processed/processed/frame_splited", sources)
        self.assertIn("_find_dir_shallow", sources)
        self.assertIn("'raw'", sources)
        self.assertIn("cv.get('folds')", sources)
        self.assertIn("STAGE = 'stage2'", sources)
        self.assertIn("mediapipe>=0.10.14,<0.10.36", sources)
        self.assertIn("ai_edge_litert", sources)
        self.assertIn("Dong bo ma nguon moi nhat tu:", sources)
        self.assertIn("_node_major_version", sources)
        self.assertIn("/kaggle/working", sources)

    def test_litert_interpreter_fallback_and_mediapipe_py313_guards(self) -> None:
        import sys
        import types
        from unittest import mock
        from ml.src.model import create_tflite_interpreter

        class _FakeInterp:
            def __init__(self, model_path: str) -> None:
                self.model_path = model_path
                self.allocated = False

            def allocate_tensors(self) -> None:
                self.allocated = True

        fake_litert = types.ModuleType("ai_edge_litert")
        fake_litert_interp_mod = types.ModuleType("ai_edge_litert.interpreter")
        fake_litert_interp_mod.Interpreter = _FakeInterp  # type: ignore[attr-defined]
        fake_litert.interpreter = fake_litert_interp_mod  # type: ignore[attr-defined]

        with mock.patch.dict(
            sys.modules,
            {"ai_edge_litert": fake_litert, "ai_edge_litert.interpreter": fake_litert_interp_mod},
        ):
            inst = create_tflite_interpreter("dummy.tflite")
            self.assertEqual(inst.model_path, "dummy.tflite")
            self.assertTrue(inst.allocated)

        fake_tf = types.ModuleType("tensorflow")
        fake_tf.lite = types.SimpleNamespace(Interpreter=_FakeInterp)  # type: ignore[attr-defined]
        with mock.patch.dict(
            sys.modules,
            {"ai_edge_litert": None, "ai_edge_litert.interpreter": None, "tensorflow": fake_tf},
        ):
            inst_tf = create_tflite_interpreter("dummy_tf.tflite")
            self.assertEqual(inst_tf.model_path, "dummy_tf.tflite")
            self.assertTrue(inst_tf.allocated)

        req_txt = (Path(__file__).resolve().parents[1] / "requirements.txt").read_text(encoding="utf-8")
        self.assertIn("mediapipe>=0.10.14,<0.10.36", req_txt)
        extract_src = (Path(__file__).resolve().parents[1] / "scripts/02_extract_videos.py").read_text(encoding="utf-8")
        predict_src = (Path(__file__).resolve().parents[1] / "scripts/05_predict_video.py").read_text(encoding="utf-8")
        self.assertIn('getattr(lm, "visibility", None) is None', extract_src)
        self.assertIn('getattr(lm, "visibility", None) is None', predict_src)

    def test_stateless_tflite_weight_folding_and_gru_no_seed_generator(self) -> None:
        from unittest import mock
        import numpy as np
        import ml.src.model as model_mod

        rng = np.random.default_rng(7)
        w_orig = rng.normal(0.0, 0.5, size=(4, 6)).astype(np.float32)
        b_orig = rng.normal(0.0, 0.2, size=(6,)).astype(np.float32)
        gru_w = [rng.normal(0.0, 0.1, size=(4, 4)).astype(np.float32)]

        class _FakeLayer:
            def __init__(self, name: str, weights: list[np.ndarray]) -> None:
                self.name = name
                self.weights = list(weights)

            def get_weights(self) -> list[np.ndarray]:
                return [w.copy() for w in self.weights]

            def set_weights(self, new_w: list[np.ndarray]) -> None:
                self.weights = [np.asarray(w, dtype=np.float32).copy() for w in new_w]

        class _FakeModel:
            def __init__(self, layers_list: list[_FakeLayer], name: str = "handtalk_vsl_hcm_tcn_bigru") -> None:
                self.layers = layers_list
                self.name = name
                self.output_shape = (None, 6)

            def get_layer(self, layer_name: str) -> _FakeLayer:
                return next(l for l in self.layers if l.name == layer_name)

        src_model = _FakeModel(
            [
                _FakeLayer("tcn_conv_1a", []),
                _FakeLayer("temporal_bigru", gru_w),
                _FakeLayer("logits", [w_orig, b_orig]),
            ]
        )
        dst_model = _FakeModel(
            [
                _FakeLayer("tcn_conv_1a", []),
                _FakeLayer("temporal_bigru", [np.zeros((4, 4), dtype=np.float32)]),
                _FakeLayer("logits", [np.zeros_like(w_orig), np.zeros_like(b_orig)]),
            ]
        )

        with mock.patch.object(model_mod, "build_vsl_temporal_model", return_value=dst_model) as build_spy:
            inf_m = model_mod.build_stateless_calibrated_inference_model(
                src_model,
                temperature=2.0,
                active_class_indices=[0, 2, 5],
            )
            build_spy.assert_called_once()
            self.assertEqual(build_spy.call_args.kwargs["dropout_rate"], 0.0)
            self.assertEqual(build_spy.call_args.kwargs["batch_size"], 1)

        np.testing.assert_allclose(inf_m.get_layer("temporal_bigru").get_weights()[0], gru_w[0], atol=1e-6)
        w_cal, b_cal = inf_m.get_layer("logits").get_weights()
        hidden = rng.normal(0.0, 1.0, size=(3, 4)).astype(np.float32)
        expected_raw = hidden @ w_orig + b_orig
        expected_cal = expected_raw / 2.0
        for inactive_idx in (1, 3, 4):
            expected_cal[:, inactive_idx] -= 1e4
        actual_cal = hidden @ w_cal + b_cal
        np.testing.assert_allclose(actual_cal, expected_cal, atol=1e-4)

        model_src = (Path(__file__).resolve().parents[1] / "src/model.py").read_text(encoding="utf-8")
        self.assertIn("dropout=0.0, recurrent_dropout=0.0", model_src)
        self.assertIn("build_stateless_calibrated_inference_model", model_src)
        self.assertIn("quantize: bool = False", model_src)
        self.assertIn("strict_builtins: bool = True", model_src)
        self.assertIn("def _mobile_mhsa_1d(", model_src)
        self.assertNotIn("layers.MultiHeadAttention(", model_src)
        extract_src = (Path(__file__).resolve().parents[1] / "scripts/02_extract_videos.py").read_text(encoding="utf-8")
        self.assertIn("sample_stride", extract_src)
        nb_src = (Path(__file__).resolve().parents[1] / "notebooks/HandTalk_VSL_HCM_Kaggle_Train.ipynb").read_text(encoding="utf-8")
        self.assertIn("TFLite", nb_src)
        self.assertIn("strict_builtins=True", nb_src)
        self.assertIn("FORCE_REEXTRACT", nb_src)

        spec_cw = importlib.util.spec_from_file_location(
            "train_and_eval_cw", REPO_ROOT / "ml/scripts/03_train_and_eval.py"
        )
        assert spec_cw is not None and spec_cw.loader is not None
        tmod_cw = importlib.util.module_from_spec(spec_cw)
        spec_cw.loader.exec_module(tmod_cw)
        y_imb = np.array([0] * 200 + [1] * 20 + [2] * 100, dtype=np.int64)
        cw = tmod_cw._compute_balanced_class_weights(y_imb, num_classes=5, active_idx=[0, 1, 2], none_idx=0)
        self.assertGreaterEqual(cw[0], 1.25)
        self.assertLessEqual(cw[1], 3.0)
        self.assertEqual(cw[3], 0.0)

    def test_linear_resampling_preserves_smooth_velocity_and_hard_none_report(self) -> None:
        # Simulate 10 FPS mobile camera moving hand smoothly upward over 10 frames
        tracker = PrimarySignerTracker()
        sels = []
        for k in range(10):
            dy = k * 0.01
            p = _make_pose(center_x=0.50, center_y=0.45, shoulder_w=0.26, wrist_l=(0.64, 0.56 - dy), wrist_r=(0.36, 0.56))
            h = [
                DetectedHand(_make_hand((0.63, 0.56 - dy)), "left", 0.95),
                DetectedHand(_make_hand((0.37, 0.56)), "right", 0.95),
            ]
            sels.append(tracker.process_frame([p], h))

        seq = build_sequence_30x262(sels, target_steps=30)
        # Every single temporal step t=1..29 must carry smooth non-zero left-hand y velocity (index 160),
        # eliminating the 67%-zero quantization bug of nearest-neighbor resampling.
        vel_ly = seq[1:, 160]
        self.assertTrue(np.all(vel_ly < -1e-4), msg=f"Expected smooth negative velocity, got {vel_ly[:10]}")
        np.testing.assert_allclose(vel_ly, vel_ly[0], atol=1e-4)

        # Missing hand on frame 5 must never be interpolated toward (0,0,0)
        sels_drop = list(sels)
        p5 = _make_pose(center_x=0.50, center_y=0.45, shoulder_w=0.26, wrist_l=(0.64, 0.51), wrist_r=(0.36, 0.56))
        sels_drop[5] = tracker.process_frame([p5], [DetectedHand(_make_hand((0.37, 0.56)), "right", 0.95)])
        seq_drop = build_sequence_30x262(sels_drop, target_steps=30)
        # Wherever has_l==1, normalized left wrist x should stay near +0.50 (never pulled halfway toward 0)
        lh_present_steps = seq_drop[:, 258] > 0.5
        self.assertTrue(np.all(seq_drop[lh_present_steps, 0] > 0.35))

        # Synthesized hard-negative `none` samples must be finite and labeled 0
        X_base = np.stack([seq, seq], axis=0)
        y_base = np.array([1, 2], dtype=np.int64)
        X_neg, y_neg = synthesize_hard_none_samples(X_base, y_base, none_index=0, target_count=12, seed=7)
        self.assertEqual(X_neg.shape, (12, 30, 262))
        self.assertTrue(np.all(y_neg == 0))
        self.assertTrue(np.isfinite(X_neg).all())

        # Verify model comparison markdown & csv export
        spec = importlib.util.spec_from_file_location(
            "train_and_eval_cmp", REPO_ROOT / "ml/scripts/03_train_and_eval.py"
        )
        assert spec is not None and spec.loader is not None
        tmod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(tmod)
        with tempfile.TemporaryDirectory() as tmpdir:
            md_path = tmod._write_model_comparison_report(
                leaderboard_summary=[
                    {
                        "backbone": "conformer",
                        "params": 480000,
                        "epochsTrained": 65,
                        "bestValAcc": 0.95,
                        "testAcc": 0.94,
                        "testMacroF1": 0.935,
                        "tfliteKB": 850.0,
                        "latencyMs": {"p50Ms": 1.1, "p95Ms": 1.4},
                        "trainSeconds": 180.0,
                        "compositeScore": 0.93,
                        "operatingPoint": {
                            "acceptedWordPrecision": 0.99,
                            "wordAcceptRate": 0.92,
                            "noneFalsePositiveRate": 0.05,
                            "expectedCalibrationError": 0.015,
                        },
                    },
                    {
                        "backbone": "tcn_only",
                        "params": 357000,
                        "epochsTrained": 40,
                        "bestValAcc": 0.91,
                        "testAcc": 0.85,
                        "testMacroF1": 0.86,
                        "tfliteKB": 390.0,
                        "latencyMs": {"p50Ms": 0.3, "p95Ms": 0.35},
                        "trainSeconds": 50.0,
                        "compositeScore": 0.84,
                        "operatingPoint": {
                            "acceptedWordPrecision": 0.96,
                            "wordAcceptRate": 0.88,
                            "noneFalsePositiveRate": 0.20,
                            "expectedCalibrationError": 0.05,
                        },
                    },
                ],
                out_dir=Path(tmpdir),
                stage="stage2",
                split_mode="vsl2_manifest",
            )
            txt = md_path.read_text(encoding="utf-8")
            self.assertIn("`conformer` **(CHỌN)**", txt)
            self.assertIn("`tcn_only`", txt)
            self.assertTrue((Path(tmpdir) / "model_comparison.csv").is_file())

    def test_tflite_parity_guard_allows_sub_1e3_tie_and_rejects_real_drift(self) -> None:
        spec = importlib.util.spec_from_file_location(
            "export_bundle_mod", REPO_ROOT / "ml/scripts/04_export_bundle.py"
        )
        assert spec is not None and spec.loader is not None
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)

        # 100 samples: 99 identical + 1 borderline float32 tie (margin 2e-5) -> must pass
        k_logits = np.zeros((100, 21), dtype=np.float32)
        k_logits[:, 1] = 3.0
        k_logits[0, 1] = 1.00001
        k_logits[0, 2] = 0.99999
        t_logits = k_logits.copy()
        t_logits[0, 1] = 0.99998
        t_logits[0, 2] = 1.00002

        parity, max_diff, non_tie = mod.verify_tflite_vs_keras_parity(k_logits, t_logits)
        self.assertAlmostEqual(parity, 0.99, places=4)
        self.assertLess(max_diff, 1e-3)
        self.assertEqual(non_tie, 0)

        # Real drift on a confident sample (margin 3.0) -> must fail hard
        bad_t = k_logits.copy()
        bad_t[5, 3] = 5.0
        with self.assertRaises(SystemExit):
            mod.verify_tflite_vs_keras_parity(k_logits, bad_t)

        # Verify GPU session cleanup & Android-ready notebook guards
        train_src = (REPO_ROOT / "ml/scripts/03_train_and_eval.py").read_text(encoding="utf-8")
        self.assertIn("tf.keras.backend.clear_session()", train_src)
        self.assertIn('with tf.device("/CPU:0"):', train_src)
        nb_src = (REPO_ROOT / "ml/notebooks/HandTalk_VSL_HCM_Kaggle_Train.ipynb").read_text(encoding="utf-8")
        self.assertIn("_natural_ver_key", nb_src)
        self.assertIn("[ANDROID-READY VERIFIED]", nb_src)
        self.assertNotIn("golden.json", nb_src)
        self.assertIn("frames_in.npz", nb_src)

    def test_resting_hand_dropout_supports_one_handed_signs_without_corrupting_two_handed_signs(self) -> None:
        from ml.src.dataset import augment_sequence_262

        # 1-handed sign (right hand moves up to mouth y: 1.4 -> -0.4; left hand rests low at y=1.35)
        one_hand_seq = np.zeros((30, 262), dtype=np.float32)
        one_hand_seq[:, 258] = 1.0
        one_hand_seq[:, 259] = 1.0
        one_hand_seq[:, 260] = 1.0
        one_hand_seq[:, 261] = 0.95
        one_hand_seq[:, 0] = 0.65
        one_hand_seq[:, 1] = 1.35
        one_hand_seq[:, 63] = -0.35
        one_hand_seq[:, 64] = np.linspace(1.4, -0.4, 30, dtype=np.float32)

        aug_1h = augment_sequence_262(
            one_hand_seq,
            np.random.default_rng(7),
            allow_mirror=False,
            hand_drop_prob=0.0,
            resting_hand_drop_prob=1.0,
        )
        self.assertEqual(float(np.sum(aug_1h[:, 258])), 0.0)
        self.assertEqual(float(np.sum(aug_1h[:, 259])), 30.0)

        # 2-handed active sign (both hands move strongly around chest y=0.2) -> must keep BOTH hands
        two_hand_seq = one_hand_seq.copy()
        two_hand_seq[:, 0] = np.linspace(0.6, 0.1, 30, dtype=np.float32)
        two_hand_seq[:, 1] = np.linspace(0.5, 0.0, 30, dtype=np.float32)
        aug_2h = augment_sequence_262(
            two_hand_seq,
            np.random.default_rng(7),
            allow_mirror=False,
            hand_drop_prob=0.0,
            resting_hand_drop_prob=1.0,
        )
        self.assertEqual(float(np.sum(aug_2h[:, 258])), 30.0)
        self.assertEqual(float(np.sum(aug_2h[:, 259])), 30.0)

    def test_south55_config_dialect_filter_vsl400_zip_stream_and_constrained_model_ranking(self) -> None:
        import zipfile

        cfg55 = json.loads((REPO_ROOT / "ml/config/vsl_south_55.json").read_text(encoding="utf-8"))
        cfg20 = json.loads((REPO_ROOT / "ml/config/vsl_hcm_v1.json").read_text(encoding="utf-8"))

        # 1. Exact 55 Southern words + none = 56, preserving first 21 indices verbatim
        self.assertEqual(cfg55["dialect"], "SOUTH_VSL")
        self.assertEqual(len(cfg55["labels"]), 56)
        self.assertEqual(cfg55["labels"][:21], cfg20["labels"])
        self.assertEqual(len(set(cfg55["labels"])), 56)
        self.assertEqual(len(cfg55["glossMap"]), 55)
        self.assertIn("Giúp", cfg55["excludedNorthernGlosses"])
        self.assertNotIn("Giúp", cfg55["glossMap"])

        # 2. Dialect filter excludes Northern `Giúp` and maps new Southern words cleanly
        spec_ext = importlib.util.spec_from_file_location("extract_south55", REPO_ROOT / "ml/scripts/02_extract_videos.py")
        assert spec_ext and spec_ext.loader
        ext_mod = importlib.util.module_from_spec(spec_ext)
        spec_ext.loader.exec_module(ext_mod)

        label_to_idx = {w: i for i, w in enumerate(cfg55["labels"])}
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "frame_splited"
            for split, gloss, fname in [
                ("train", "Đồng ý", "001.mp4"),
                ("train", "Trường học", "002.mp4"),
                ("train", "Giúp", "003.mp4"),
                ("train", "Máy giặt", "004.mp4"),
                ("test", "Đồng ý", "005.mp4"),
            ]:
                p = root / split / gloss / fname
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_bytes(b"fake-video-bytes")

            audit: dict = {}
            jobs = ext_mod.collect_vsl_v2_jobs(
                root,
                label_to_idx=label_to_idx,
                oov_none_limit=10,
                gloss_map=cfg55["glossMap"],
                excluded_northern=cfg55["excludedNorthernGlosses"],
                dialect_audit=audit,
            )
            wids = [j[1] for j in jobs]
            self.assertIn("dong_y", wids)
            self.assertIn("truong_hoc", wids)
            self.assertIn("none", wids)
            self.assertEqual(audit["excludedNorthernGlossesFound"], ["Giúp"])
            self.assertFalse(any("Giúp" in j[3] for j in jobs))

            # 3. Streaming VSL400 Drive Part_1.zip selects ONLY matching Southern target words
            zip_path = Path(tmp) / "Part_1.zip"
            with zipfile.ZipFile(zip_path, "w") as zf:
                zf.writestr(
                    "left_view.json",
                    json.dumps(
                        [
                            {"video": "00010.mp4", "gloss": "Đồng ý", "signer_id": "S01"},
                            {"video": "00011.mp4", "gloss": "Giúp", "signer_id": "S01"},
                        ]
                    ),
                )
                zf.writestr("left_view/00010.mp4", b"left-clip")
                zf.writestr("left_view/00011.mp4", b"north-clip")
            streamed = ext_mod.collect_vsl400_zip_entries(
                zip_path,
                label_to_idx=label_to_idx,
                gloss_map=cfg55["glossMap"],
                allowed_views=("left_view", "right_view"),
            )
            self.assertEqual(len(streamed), 1)
            self.assertEqual(streamed[0][1], "dong_y")
            self.assertEqual(streamed[0][4], "vsl2_train")

        # 4. Constrained model ranking: model failing hard latency or false-alarm gate MUST lose to passing model
        spec_tr = importlib.util.spec_from_file_location("train_south55", REPO_ROOT / "ml/scripts/03_train_and_eval.py")
        assert spec_tr and spec_tr.loader
        tr_mod = importlib.util.module_from_spec(spec_tr)
        spec_tr.loader.exec_module(tr_mod)

        fast_clean = {
            "backbone": "conformer",
            "testAcc": 0.935,
            "testMacroF1": 0.938,
            "worstWordAcc": 0.88,
            "stressTestAcc": 0.90,
            "tfliteKB": 2300.0,
            "latencyMs": {"p50Ms": 0.72, "p95Ms": 1.15},
            "operatingPoint": {
                "acceptedWordPrecision": 0.985,
                "wordAcceptRate": 0.95,
                "noneFalsePositiveRate": 0.05,
                "expectedCalibrationError": 0.032,
            },
        }
        slow_noisy = {
            "backbone": "heavy_slow",
            "testAcc": 0.945,
            "testMacroF1": 0.945,
            "worstWordAcc": 0.90,
            "stressTestAcc": 0.91,
            "tfliteKB": 2400.0,
            "latencyMs": {"p50Ms": 6.5, "p95Ms": 19.2},
            "operatingPoint": {
                "acceptedWordPrecision": 0.98,
                "wordAcceptRate": 0.96,
                "noneFalsePositiveRate": 0.16,
                "expectedCalibrationError": 0.04,
            },
        }
        for item in (fast_clean, slow_noisy):
            item["constraints"] = tr_mod.evaluate_model_constraints(item, cfg55["deploymentGates"])
            item["scoreBreakdown"] = tr_mod.compute_multifactor_score(item, cfg55["deploymentGates"])
            item["compositeScore"] = item["scoreBreakdown"]["totalScore"]

        self.assertTrue(fast_clean["constraints"]["allPassed"])
        self.assertFalse(slow_noisy["constraints"]["allPassed"])
        self.assertIn("latencyP95", slow_noisy["constraints"]["failedGates"])
        self.assertIn("noneFalsePositive", slow_noisy["constraints"]["failedGates"])

        ranked = tr_mod.rank_model_candidates([slow_noisy, fast_clean])
        self.assertEqual(ranked[0]["backbone"], "conformer")

    def test_south45_high_accuracy_profile_and_balanced_none_class_weights(self) -> None:
        import importlib.util

        cfg20 = json.loads((REPO_ROOT / "ml/config/vsl_hcm_v1.json").read_text(encoding="utf-8"))
        cfg45 = json.loads((REPO_ROOT / "ml/config/vsl_south_45.json").read_text(encoding="utf-8"))

        self.assertEqual(cfg45["dialect"], "SOUTH_VSL")
        self.assertEqual(len(cfg45["labels"]), 46)
        self.assertEqual(cfg45["labels"][:21], cfg20["labels"])
        self.assertEqual(len(cfg45["glossMap"]), 45)
        self.assertIn("primarySigner", cfg45)
        self.assertIn("minValidHandFrames", cfg45["primarySigner"])
        self.assertIn("deploymentGates", cfg45)
        self.assertNotIn("Giúp", cfg45["glossMap"])
        for weak in ("chi", "co_chu", "chu_y", "anh", "xem"):
            self.assertNotIn(weak, cfg45["labels"])

        spec_tr = importlib.util.spec_from_file_location("train_south45", REPO_ROOT / "ml/scripts/03_train_and_eval.py")
        assert spec_tr and spec_tr.loader
        tr_mod = importlib.util.module_from_spec(spec_tr)
        spec_tr.loader.exec_module(tr_mod)

        # Simulate 1,200 `none` clips, 65 clips for normal signs, and 18 clips for rare `xin_chao`
        y_sim = np.concatenate([
            np.zeros(1200, dtype=np.int64),
            np.full(18, 1, dtype=np.int64),
            np.full(65, 2, dtype=np.int64),
            np.full(70, 3, dtype=np.int64),
        ])
        weights = tr_mod._compute_balanced_class_weights(
            y_train=y_sim,
            num_classes=46,
            active_idx=[0, 1, 2, 3],
            none_idx=0,
            none_weight=1.55,
        )
        # `none` must keep strong weight (1.55) instead of being crushed below normal signs (~1.0)
        self.assertGreaterEqual(weights[0], 1.55)
        self.assertLessEqual(weights[2], 1.15)
        # Rare sign (`xin_chao`, 18 clips) still gets boosted above normal sign (65 clips)
        self.assertGreater(weights[1], weights[2])

    def test_310_hand_geometry_auto210_config_and_individual_300dpi_charts_without_ai_wording(self) -> None:
        from ml.src.features import FEATURE_DIM_310, expand_sequence_262_to_310
        from ml.src.model import ALL_BACKBONES

        self.assertIn("squeezeformer", ALL_BACKBONES)

        # 1. Verify 262 -> 310 expansion & augmentation preserve finite bounded hand geometry
        tracker = PrimarySignerTracker()
        sels = [
            tracker.process_frame(
                [_make_pose()],
                [
                    DetectedHand(_make_hand((0.62, 0.55)), "left", 0.96),
                    DetectedHand(_make_hand((0.38, 0.55)), "right", 0.95),
                ],
            )
            for _ in range(15)
        ]
        seq262 = build_sequence_30x262(sels)
        seq310 = expand_sequence_262_to_310(seq262)
        self.assertEqual(seq310.shape, (WINDOW_STEPS, FEATURE_DIM_310))
        self.assertTrue(np.isfinite(seq310).all())
        np.testing.assert_allclose(seq310[:, :262], seq262, atol=1e-6)
        self.assertTrue(np.all(seq310[:, 262:] >= -1.0001) and np.all(seq310[:, 262:] <= 1.0001))
        # Left & right palm normals must be unit-length (~1.0)
        lh_n = np.linalg.norm(seq310[0, 283:286])
        rh_n = np.linalg.norm(seq310[0, 307:310])
        self.assertAlmostEqual(float(lh_n), 1.0, places=3)
        self.assertAlmostEqual(float(rh_n), 1.0, places=3)

        aug310 = augment_sequence_262(seq310, np.random.default_rng(11), allow_mirror=True)
        self.assertEqual(aug310.shape, (WINDOW_STEPS, FEATURE_DIM_310))
        self.assertTrue(np.isfinite(aug310).all())

        X_neg310, y_neg310 = synthesize_hard_none_samples(
            np.stack([seq310, seq310], axis=0),
            np.array([1, 2], dtype=np.int64),
            none_index=0,
            target_count=8,
            seed=9,
        )
        self.assertEqual(X_neg310.shape, (8, WINDOW_STEPS, FEATURE_DIM_310))
        self.assertTrue(np.all(y_neg310 == 0))

        # 2. Verify auto-210 Southern config builder keeps 45 core words + excludes Northern `Giúp`
        spec_ext = importlib.util.spec_from_file_location("extract_auto210", REPO_ROOT / "ml/scripts/02_extract_videos.py")
        assert spec_ext and spec_ext.loader
        ext_mod = importlib.util.module_from_spec(spec_ext)
        spec_ext.loader.exec_module(ext_mod)

        cfg45 = json.loads((REPO_ROOT / "ml/config/vsl_south_45.json").read_text(encoding="utf-8"))
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "frame_splited"
            # Add Northern `Giúp` + 25 extra Southern glosses
            for gloss in ["Giúp"] + [f"Từ miền Nam {i:02d}" for i in range(25)]:
                for split, cnt in (("train", 4), ("test", 2)):
                    for k in range(cnt):
                        p = root / split / gloss / f"{k:03d}.mp4"
                        p.parent.mkdir(parents=True, exist_ok=True)
                        p.write_bytes(b"mp4-stub")

            auto_cfg, disp_map = ext_mod.build_auto_south_config(
                base_cfg=cfg45,
                vsl_v2_dir=root,
                target_words=60,
                feature_dim=FEATURE_DIM_310,
            )
            self.assertEqual(len(auto_cfg["labels"]), 61)  # none + 60 words
            self.assertEqual(auto_cfg["labels"][:46], cfg45["labels"])
            self.assertEqual(auto_cfg["features"], FEATURE_DIM_310)
            self.assertEqual(auto_cfg["preprocessVersion"], "vsl-hcm-310-v2")
            self.assertNotIn("Giúp", auto_cfg["glossMap"])
            self.assertIn("primarySigner", auto_cfg)
            self.assertIn("stage_auto", auto_cfg["stages"])
            self.assertEqual(len(disp_map), 60)

            # 3. Verify 310-dim bundle passes repo bundleValidator
            word_ids = [w for w in auto_cfg["labels"] if w != "none"]
            meta310 = build_bundle_meta(
                version=auto_cfg["bundleVersion"],
                preprocess_version=auto_cfg["preprocessVersion"],
                word_ids=word_ids,
                per_word_val_acc={w: 0.94 for w in word_ids},
                active_words=word_ids,
                features=FEATURE_DIM_310,
            )
            self.assertEqual(meta310["features"], FEATURE_DIM_310)
            bdir = Path(tmp) / "bundle310"
            rng = np.random.default_rng(5)
            export_recognizer_bundle(
                out_bundle_dir=bdir,
                tflite_bytes=b"TFL3-MOCK-310",
                labels=auto_cfg["labels"],
                meta=meta310,
                golden_frames=rng.normal(0.0, 0.2, size=(22, 30, FEATURE_DIM_310)).astype(np.float32),
                golden_logits=rng.normal(0.0, 1.0, size=(22, len(auto_cfg["labels"]))).astype(np.float32),
            )
            if (REPO_ROOT / "node_modules/typescript").is_dir() and (REPO_ROOT / "scripts/node-ts-register.mjs").is_file():
                proc = subprocess.run(
                    ["node", str(REPO_ROOT / "scripts/validate-recognizer-bundle.mjs"), str(bdir)],
                    capture_output=True,
                    text=True,
                    check=False,
                )
                self.assertEqual(proc.returncode, 0, msg=proc.stdout + proc.stderr)
            else:
                self.assertTrue((bdir / "model.tflite").is_file())
                self.assertEqual(json.loads((bdir / "meta.json").read_text(encoding="utf-8"))["features"], FEATURE_DIM_310)
                self.assertGreaterEqual(len(list((bdir / "golden").iterdir())), 20)

            # 4. Verify separate 300-DPI presentation charts export cleanly and report has ZERO "AI" word
            spec_tr = importlib.util.spec_from_file_location("train_charts", REPO_ROOT / "ml/scripts/03_train_and_eval.py")
            assert spec_tr and spec_tr.loader
            tr_mod = importlib.util.module_from_spec(spec_tr)
            spec_tr.loader.exec_module(tr_mod)

            sample_lb = [
                {
                    "backbone": "squeezeformer",
                    "params": 720000,
                    "epochsTrained": 72,
                    "bestValAcc": 0.96,
                    "testAcc": 0.952,
                    "testMacroF1": 0.956,
                    "worstWordAcc": 0.85,
                    "enabledWordsCount": 190,
                    "trainedWordsCount": 210,
                    "stressTestAcc": 0.931,
                    "tfliteKB": 2950.0,
                    "latencyMs": {"p50Ms": 1.25, "p95Ms": 1.85},
                    "trainSeconds": 320.0,
                    "compositeScore": 0.938,
                    "constraints": {"allPassed": True, "passedCount": 6, "totalGates": 6, "failedGates": []},
                    "scoreBreakdown": {
                        "accuracyBalance": 0.285,
                        "practicalThreshold": 0.238,
                        "safetyCalibration": 0.188,
                        "speedEfficiency": 0.134,
                        "robustness": 0.093,
                    },
                    "operatingPoint": {
                        "acceptedWordPrecision": 0.991,
                        "wordAcceptRate": 0.925,
                        "noneFalsePositiveRate": 0.055,
                        "expectedCalibrationError": 0.018,
                    },
                },
                {
                    "backbone": "conformer",
                    "params": 580000,
                    "epochsTrained": 70,
                    "bestValAcc": 0.95,
                    "testAcc": 0.941,
                    "testMacroF1": 0.944,
                    "worstWordAcc": 0.82,
                    "enabledWordsCount": 182,
                    "trainedWordsCount": 210,
                    "stressTestAcc": 0.918,
                    "tfliteKB": 2380.0,
                    "latencyMs": {"p50Ms": 0.95, "p95Ms": 1.40},
                    "trainSeconds": 280.0,
                    "compositeScore": 0.924,
                    "constraints": {"allPassed": True, "passedCount": 6, "totalGates": 6, "failedGates": []},
                    "scoreBreakdown": {
                        "accuracyBalance": 0.278,
                        "practicalThreshold": 0.232,
                        "safetyCalibration": 0.184,
                        "speedEfficiency": 0.138,
                        "robustness": 0.092,
                    },
                    "operatingPoint": {
                        "acceptedWordPrecision": 0.986,
                        "wordAcceptRate": 0.912,
                        "noneFalsePositiveRate": 0.068,
                        "expectedCalibrationError": 0.022,
                    },
                },
            ]
            charts_out = Path(tmp) / "charts"
            saved_charts = tr_mod.export_individual_presentation_charts(
                charts_dir=charts_out,
                leaderboard_summary=sample_lb,
                selected_backbone="squeezeformer",
                stage_label="210 từ ký hiệu Miền Nam (310 đặc trưng)",
                history={"loss": [2.0, 0.8, 0.3], "val_loss": [2.1, 0.9, 0.4], "accuracy": [0.3, 0.8, 0.95], "val_accuracy": [0.25, 0.78, 0.93]},
                per_word_rows=[{"word": f"tu_{i:03d}", "accuracy": 0.75 + (i % 25) * 0.01, "support": 12} for i in range(70)],
                y_true=np.array([0, 1, 2, 1, 2, 0], dtype=np.int64),
                probs=np.eye(3, dtype=np.float32)[[0, 1, 2, 1, 2, 0]] * 0.9 + 0.03,
                lighting_stats={"dark (<70)": {"count": 12, "accuracy": 0.91}, "normal (70-170)": {"count": 48, "accuracy": 0.95}},
                ece_value=0.018,
            )
            self.assertEqual(len(saved_charts), 8)
            for chart_p in saved_charts:
                self.assertTrue(chart_p.is_file() and chart_p.stat().st_size > 15_000, msg=f"Chart too small: {chart_p}")
            md_p = tr_mod._write_model_comparison_report(sample_lb, Path(tmp), "stage_auto", "vsl2_manifest")
            md_txt = md_p.read_text(encoding="utf-8")
            self.assertNotRegex(md_txt, r"\bAI\b")

    def test_filter_clean_npz_prunes_ambiguous_non_core_words_and_preserves_splits(self) -> None:
        spec_flt = importlib.util.spec_from_file_location("filter_clean_npz", REPO_ROOT / "ml/scripts/filter_clean_npz.py")
        assert spec_flt and spec_flt.loader
        flt_mod = importlib.util.module_from_spec(spec_flt)
        spec_flt.loader.exec_module(flt_mod)

        cfg20 = json.loads((REPO_ROOT / "ml/config/vsl_hcm_v1.json").read_text(encoding="utf-8"))
        # Build synthetic 24-label dataset: none + 20 core + 2 ambiguous (do, con_heo) + 1 clean (sieu_thi)
        labels = list(cfg20["labels"]) + ["do", "con_heo", "sieu_thi"]
        cfg = json.loads(json.dumps(cfg20))
        cfg["labels"] = labels
        cfg["features"] = 310
        cfg["preprocessVersion"] = "vsl-hcm-310-v2"
        cfg["glossMap"] = {**cfg.get("glossMap", {}), "Dơ": "do", "Con heo": "con_heo", "Siêu thị": "sieu_thi"}

        with tempfile.TemporaryDirectory() as tmp:
            td = Path(tmp)
            in_npz = td / "in.npz"
            in_cfg = td / "in.json"
            in_dl = td / "in_dl.json"
            out_npz = td / "out.npz"
            out_cfg = td / "out.json"
            out_dl = td / "out_dl.json"

            y = np.array([0, 1, 20, 21, 22, 23, 0, 23], dtype=np.int64)
            X = np.zeros((len(y), 30, 310), dtype=np.float32)
            hints = np.array(["vsl2_train"] * 6 + ["vsl2_test"] * 2)
            np.savez_compressed(in_npz, X=X, y=y, signer_ids=hints, split_hints=hints, labels=np.asarray(labels))
            in_cfg.write_text(json.dumps(cfg, ensure_ascii=False), encoding="utf-8")
            in_dl.write_text(json.dumps({"xin_chao": "Chào", "do": "Dơ", "con_heo": "Con heo", "sieu_thi": "Siêu thị"}, ensure_ascii=False), encoding="utf-8")

            summary = flt_mod.filter_npz_to_clean_words(
                in_npz=in_npz,
                in_cfg=in_cfg,
                out_npz=out_npz,
                out_cfg=out_cfg,
                in_display_labels=in_dl,
                out_display_labels=out_dl,
            )
            self.assertEqual(summary["droppedWords"], 2)
            self.assertEqual(summary["newWords"], 21)
            self.assertEqual(summary["keptClips"], 6)
            self.assertEqual(summary["noneClips"], 2)

            new_cfg = json.loads(out_cfg.read_text(encoding="utf-8"))
            self.assertEqual(new_cfg["labels"][:21], cfg20["labels"])
            self.assertIn("sieu_thi", new_cfg["labels"])
            self.assertNotIn("do", new_cfg["labels"])
            self.assertNotIn("con_heo", new_cfg["labels"])
            self.assertIn("stage_final", new_cfg["stages"])
            new_dl = json.loads(out_dl.read_text(encoding="utf-8"))
            self.assertIn("sieu_thi", new_dl)
            self.assertNotIn("do", new_dl)

            out_data = np.load(out_npz, allow_pickle=False)
            self.assertEqual(out_data["X"].shape, (6, 30, 310))
            self.assertEqual(int(out_data["y"][-1]), new_cfg["labels"].index("sieu_thi"))
            self.assertEqual(str(out_data["split_hints"][-1]), "vsl2_test")

    def test_full_southern_vocab_zero_oov_none_synthesis_guard(self) -> None:
        train_src = (REPO_ROOT / "ml/scripts/03_train_and_eval.py").read_text(encoding="utf-8")
        # Ensure zero-OOV full-450 mode synthesizes split-isolated Val/Test `none` samples cleanly
        self.assertIn('int(np.sum(y_val == none_idx)) < 20', train_src)
        self.assertIn('int(np.sum(y_test == none_idx)) < 20', train_src)
        self.assertIn('"synth_none_test"', train_src)
        # Ensure large vocabularies (>800 MB) stream batches with on-the-fly Mixup (zero multi-GB X_fit copy)
        self.assertIn("class _WeightedBatchSequence", train_src)
        self.assertIn("use_streaming_seq = int(X_train.nbytes) > 800_000_000", train_src)
        self.assertIn("set_memory_growth", train_src)

    def test_full450_oom_guards_inplace_augment_dashboard_and_notebook_isolation(self) -> None:
        spec = importlib.util.spec_from_file_location("train_eval_oom", REPO_ROOT / "ml/scripts/03_train_and_eval.py")
        assert spec is not None and spec.loader is not None
        train_mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(train_mod)
        rng = np.random.default_rng(7)
        x_base = rng.normal(0.0, 0.2, size=(6, 30, 310)).astype(np.float32)
        x_base[:, :, 258:262] = 1.0
        y_base = np.array([1, 2, 3, 4, 5, 6], dtype=np.int64)
        x_aug, y_aug = train_mod._expand_train_with_augment(x_base, y_base, augment_factor=2, seed=42)
        self.assertEqual(x_aug.shape, (18, 30, 310))
        self.assertEqual(y_aug.shape, (18,))
        self.assertTrue(np.allclose(x_aug[:6], x_base))
        self.assertTrue(np.isfinite(x_aug).all())

        # Verify 451-class dashboard PNG renders quickly without hanging on 451x451 text annotations
        n_cls = 451
        cm = np.eye(n_cls, dtype=np.int64) * 5
        active_labels = ["none"] + [f"tu_{i}" for i in range(1, n_cls)]
        per_word_rows = [{"word": w, "accuracy": 0.92} for w in active_labels[1:]]
        y_true = np.arange(n_cls, dtype=np.int64)
        probs = np.full((n_cls, n_cls), 1e-4, dtype=np.float32)
        probs[np.arange(n_cls), np.arange(n_cls)] = 0.95
        with tempfile.TemporaryDirectory() as td:
            out_png = Path(td) / "dashboard_451.png"
            train_mod._save_dashboard_png(
                out_path=out_png,
                history={"loss": [2.0, 0.5], "val_loss": [2.1, 0.6], "accuracy": [0.4, 0.9], "val_accuracy": [0.35, 0.88]},
                cm=cm,
                active_labels=active_labels,
                per_word_rows=per_word_rows,
                y_true=y_true,
                probs=probs,
                lighting_stats={"normal (70-170)": {"count": 451, "accuracy": 0.91}},
                target_acc=0.90,
                title="451-class smoke test",
            )
            self.assertTrue(out_png.is_file() and out_png.stat().st_size > 10_000)

        # Verify Step-2 GPU notebook isolates TF smoke test in CPU-only subprocess (zero leaked GPU VRAM)
        nb = json.loads((REPO_ROOT / "ml/notebooks/02_HandTalk_Full399_HuanLuyen_GPU.ipynb").read_text(encoding="utf-8"))
        cell1_src = "".join(nb["cells"][1]["source"])
        cell2_src = "".join(nb["cells"][2]["source"])
        self.assertIn("CUDA_VISIBLE_DEVICES", cell1_src)
        self.assertIn("use_streaming_seq", cell1_src)
        self.assertIn("TF_FORCE_GPU_ALLOW_GROWTH", cell2_src)
        # Validate Python syntax of every code cell in Step-2 notebook
        for idx_c, cell in enumerate(nb["cells"]):
            if cell.get("cell_type") != "code":
                continue
            code = "\n".join(ln for ln in "".join(cell["source"]).splitlines() if not ln.lstrip().startswith("!"))
            compile(code, f"02_full399_cell_{idx_c}.py", "exec")


if __name__ == "__main__":
    unittest.main()
