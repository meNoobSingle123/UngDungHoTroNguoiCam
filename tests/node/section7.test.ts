import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { WORD_IDS, type WordId } from '@sign/recognizer-contract';
import {
  SENTENCE_TEMPLATES,
  buildSentence,
  type SentenceModifier,
} from '../../packages/sentence-builder/src/index.ts';
import { VI_STRINGS } from '../../src/core/i18n/vi.ts';
import { useSystemStore } from '../../src/core/store/systemStatus.ts';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function linearizeChannel(channel255: number): number {
  const s = channel255 / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex: string): number {
  const raw = hex.slice(1);
  const r = Number.parseInt(raw.slice(0, 2), 16);
  const g = Number.parseInt(raw.slice(2, 4), 16);
  const b = Number.parseInt(raw.slice(4, 6), 16);
  return (
    0.2126 * linearizeChannel(r) +
    0.7152 * linearizeChannel(g) +
    0.0722 * linearizeChannel(b)
  );
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function extractTokenMap(sectionText: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const match of sectionText.matchAll(/\b([A-Za-z]+)\s+(#[0-9A-Fa-f]{6})\b/g)) {
    map[match[1]] = match[2].toUpperCase();
  }
  return map;
}

describe('Section 7.1 DESIGN.md contrast ratios', () => {
  it('parses DESIGN.md color tokens and satisfies WCAG contrast thresholds', () => {
    const designMd = fs.readFileSync(path.join(ROOT_DIR, 'DESIGN.md'), 'utf8');

    const lightMatch = designMd.match(/Sáng:([\s\S]*?)Tương phản cao:/);
    const hcMatch = designMd.match(/Tương phản cao:([\s\S]*?)SOS \(cả hai chế độ\):/);
    const sosMatch = designMd.match(/SOS \(cả hai chế độ\):[^\n]*`(#D50000)`[^\n]*`(#FFFFFF)`/i);

    assert.ok(lightMatch, 'Missing Sáng token section in DESIGN.md');
    assert.ok(hcMatch, 'Missing Tương phản cao token section in DESIGN.md');
    assert.ok(sosMatch, 'Missing SOS color pair in DESIGN.md');

    const light = extractTokenMap(lightMatch[1]);
    const hc = extractTokenMap(hcMatch[1]);

    // Light mode >= 4.5:1
    for (const bg of [light.bg, light.surface]) {
      for (const fg of [light.text, light.textMuted, light.success, light.warning, light.danger]) {
        assert.ok(contrastRatio(fg, bg) >= 4.5, `Light pair ${fg}/${bg} below 4.5:1`);
      }
    }
    assert.ok(contrastRatio(light.primary, light.bg) >= 4.5);
    assert.ok(contrastRatio(light.onPrimary, light.primary) >= 4.5);
    assert.ok(contrastRatio(light.onDanger, light.danger) >= 4.5);

    // High contrast mode >= 7:1
    for (const bg of [hc.bg, hc.surface]) {
      for (const fg of [hc.text, hc.textMuted, hc.success, hc.warning, hc.danger]) {
        assert.ok(contrastRatio(fg, bg) >= 7, `High-contrast pair ${fg}/${bg} below 7:1`);
      }
    }
    assert.ok(contrastRatio(hc.onPrimary, hc.primary) >= 7);

    // SOS >= 4.5:1
    assert.ok(contrastRatio(sosMatch[2], sosMatch[1]) >= 4.5);
  });
});

describe('Section 7.3 sentence-templates & @sign/sentence-builder (U-08)', () => {
  it('SENTENCE_TEMPLATES matches docs/spec/sentence-templates.json and uses valid WordIds', () => {
    const jsonTemplates = JSON.parse(
      fs.readFileSync(path.join(ROOT_DIR, 'docs/spec/sentence-templates.json'), 'utf8')
    ) as Array<{ id: string; patterns: WordId[][]; out: string }>;

    const validWords = new Set<string>(WORD_IDS);
    assert.equal(SENTENCE_TEMPLATES.length, jsonTemplates.length);

    for (let i = 0; i < jsonTemplates.length; i += 1) {
      assert.equal(SENTENCE_TEMPLATES[i].id, jsonTemplates[i].id);
      assert.deepEqual(SENTENCE_TEMPLATES[i].patterns, jsonTemplates[i].patterns);
      assert.equal(SENTENCE_TEMPLATES[i].out, jsonTemplates[i].out);
      for (const pat of jsonTemplates[i].patterns) {
        for (const w of pat) {
          assert.ok(validWords.has(w), `Unknown WordId "${w}" in template ${jsonTemplates[i].id}`);
        }
      }
    }
  });

  it('passes all core & expanded 20-word combinable sentence test cases without duplicate patterns', () => {
    const cases: Array<{
      words: WordId[];
      modifier: SentenceModifier;
      expected: string | null;
    }> = [
      { words: ['toi', 'muon', 'an'], modifier: 'none', expected: 'Tôi muốn ăn.' },
      { words: ['toi', 'muon', 'an', 'pho'], modifier: 'none', expected: 'Tôi muốn ăn phở.' },
      { words: ['cho', 'toi', 'mua', 'pho'], modifier: 'none', expected: 'Cho tôi mua phở.' },
      { words: ['toi', 'mua', 'nuoc'], modifier: 'none', expected: 'Tôi muốn mua nước.' },
      { words: ['toi', 'nuoc', 'mua'], modifier: 'none', expected: 'Tôi muốn mua nước.' },
      { words: ['cho', 'toi', 'nuoc'], modifier: 'none', expected: 'Tôi muốn uống nước.' },
      { words: ['toi', 'khong_can', 'an'], modifier: 'none', expected: 'Tôi không cần ăn.' },
      { words: ['toi', 'di', 'benh_vien'], modifier: 'none', expected: 'Tôi cần đi bệnh viện.' },
      { words: ['toi', 'dau'], modifier: 'urgent', expected: 'Tôi đau nhiều lắm!' },
      {
        words: ['bac_si', 'giup_do'],
        modifier: 'question',
        expected: 'Xin hãy giúp tôi gọi bác sĩ?',
      },
      { words: ['toi', 'can', 'bac_si'], modifier: 'none', expected: 'Xin hãy giúp tôi gọi bác sĩ.' },
      { words: ['muon', 'toi', 'an'], modifier: 'none', expected: null },
      { words: [], modifier: 'none', expected: null },
    ];

    for (const c of cases) {
      const actual = buildSentence(c.words, c.modifier);
      assert.deepEqual(
        actual,
        c.expected === null ? null : { text: c.expected },
        `Failed for [${c.words.join(', ')}] (${c.modifier})`
      );
    }

    // Ensure every one of the 20 contract words participates in >= 1 template and no duplicate patterns exist
    const coveredWords = new Set<WordId>();
    const seenPatterns = new Set<string>();
    for (const tpl of SENTENCE_TEMPLATES) {
      for (const pat of tpl.patterns) {
        const key = pat.join('>');
        assert.ok(!seenPatterns.has(key), `Duplicate sentence pattern "${key}" in ${tpl.id}`);
        seenPatterns.add(key);
        for (const w of pat) {
          coveredWords.add(w);
        }
      }
    }
    for (const w of WORD_IDS) {
      assert.ok(coveredWords.has(w), `WordId "${w}" is not covered by any sentence template`);
    }
  });

  it('handles base question/urgent punctuation cleanly across remaining templates', () => {
    assert.deepEqual(buildSentence(['toi', 'dau'], 'none'), { text: 'Tôi bị đau.' });
    assert.deepEqual(buildSentence(['toi', 'dau'], 'question'), { text: 'Tôi bị đau?' });
    assert.deepEqual(buildSentence(['toi', 'di', 'benh_vien'], 'question'), {
      text: 'Tôi cần đi bệnh viện?',
    });
    assert.deepEqual(buildSentence(['toi', 'dau', 'benh_vien'], 'urgent'), {
      text: 'Tôi bị đau, xin đưa tôi đến bệnh viện!',
    });
    assert.deepEqual(buildSentence(['xin_chao'], 'none'), { text: 'Xin chào.' });
  });
});

describe('Honesty & Play Store compliance invariants (Rules 11, 12, 14, 15)', () => {
  it('enforces accountEnabled === false, guest offline mode, and guards mock auth actions', () => {
    // Reset store to default
    useSystemStore.setState({
      accountEnabled: false,
      userAccount: {
        isLoggedIn: false,
        provider: 'guest',
        syncStatus: 'offline',
      },
    });

    const state = useSystemStore.getState();
    assert.equal(state.accountEnabled, false, 'Play release #1 must have accountEnabled=false');
    assert.equal(state.userAccount.isLoggedIn, false);
    assert.equal(state.userAccount.provider, 'guest');
    assert.equal(state.userAccount.syncStatus, 'offline');

    // Attempting fake login when accountEnabled=false should be completely guarded
    state.loginUser('test@example.com');
    assert.equal(useSystemStore.getState().userAccount.isLoggedIn, false);

    state.loginWithGoogle();
    assert.equal(useSystemStore.getState().userAccount.isLoggedIn, false);

    state.loginWithEmail('test@example.com');
    assert.equal(useSystemStore.getState().userAccount.isLoggedIn, false);

    state.registerUser('test@example.com', 'Test User');
    assert.equal(useSystemStore.getState().userAccount.isLoggedIn, false);

    // applyPersistedSettings with loggedIn account must stay guest offline when accountEnabled=false
    state.applyPersistedSettings({
      userAccount: {
        isLoggedIn: true,
        email: 'leaked@example.com',
        provider: 'password',
        syncStatus: 'synced',
      },
    });
    assert.equal(useSystemStore.getState().userAccount.isLoggedIn, false);
    assert.equal(useSystemStore.getState().userAccount.provider, 'guest');
  });

  it('enforces dictionary honesty: removes unverified "chuẩn TP.HCM" claims and uses reference prototype', () => {
    // Dictionary strings
    assert.ok(
      !VI_STRINGS.dictionary.title.includes('chuẩn TP.HCM'),
      'Dictionary title must not claim unverified "chuẩn TP.HCM"'
    );
    assert.ok(
      VI_STRINGS.dictionary.title.includes('Nguyên mẫu tham chiếu'),
      'Dictionary title must state "Nguyên mẫu tham chiếu"'
    );
    assert.equal(
      VI_STRINGS.dictionary.sectionTitle,
      'NGUYÊN MẪU THAM CHIẾU',
      'Dictionary section title must state NGUYÊN MẪU THAM CHIẾU'
    );
    assert.ok(
      !VI_STRINGS.dictionary.handPoseFallback.includes('chuẩn TP.HCM'),
      'Hand pose fallback must not claim unverified "chuẩn TP.HCM"'
    );
    assert.equal(
      VI_STRINGS.dictionary.handPoseFallback,
      'Chưa có mô tả (đang đối chiếu Sổ nguồn).'
    );

    // Verify app/(tabs)/dictionary.tsx does not contain hardcoded "KÝ HIỆU TP.HCM"
    const dictCode = fs.readFileSync(path.join(ROOT_DIR, 'app/(tabs)/dictionary.tsx'), 'utf8');
    assert.ok(
      !dictCode.includes('KÝ HIỆU TP.HCM'),
      'app/(tabs)/dictionary.tsx must not hardcode "KÝ HIỆU TP.HCM"'
    );

    // Verify settings tab does not expose fake password storage
    const settingsCode = fs.readFileSync(path.join(ROOT_DIR, 'app/(tabs)/settings.tsx'), 'utf8');
    assert.ok(
      !settingsCode.includes('AsyncStorage.setItem("password"'),
      'Settings must never store password on disk'
    );
    assert.ok(
      !settingsCode.includes('sqlite.execAsync("INSERT INTO passwords"'),
      'Settings must never store password in SQLite'
    );
  });

  it('provides comprehensive dictionary details for all 20 words for sign learners', async () => {
    const { WORD_DETAILS_MAP } = await import('../../src/features/dictionary/dictionaryDetails.ts');

    // All 20 words must be present in WORD_DETAILS_MAP
    assert.equal(Object.keys(WORD_DETAILS_MAP).length, 20);
    for (const wordId of WORD_IDS) {
      const detail = WORD_DETAILS_MAP[wordId];
      assert.ok(detail, `Missing detail for word ${wordId}`);
      assert.equal(detail.id, wordId);
      assert.ok(detail.vi.length > 0, `Word ${wordId} has empty vi text`);
      assert.ok(detail.group.length > 0, `Word ${wordId} has empty group`);

      // 4 Core Sign Language Phonological Components
      assert.ok(detail.handshape.length > 10, `Word ${wordId} missing detailed handshape`);
      assert.ok(detail.location.length > 5, `Word ${wordId} missing detailed location`);
      assert.ok(detail.movement.length > 5, `Word ${wordId} missing detailed movement`);
      assert.ok(detail.facial.length > 5, `Word ${wordId} missing detailed facial marker`);

      // Practical example sentence and learner notes
      assert.ok(detail.exampleSentence.length > 5, `Word ${wordId} missing example sentence`);
      assert.ok(detail.notes.length > 5, `Word ${wordId} missing learner notes`);

      // Rule 12 honesty verification: must not claim unverified official status
      assert.ok(
        !detail.handshape.includes('chuẩn TP.HCM') &&
          !detail.notes.includes('chuẩn TP.HCM'),
        `Word ${wordId} must not contain unverified TP.HCM claim`
      );
    }

    // Verify UI strings for dictionary learning layout
    assert.ok(VI_STRINGS.dictionary.detailTitle.length > 0);
    assert.ok(VI_STRINGS.dictionary.backToList.length > 0);
    assert.ok(VI_STRINGS.dictionary.videoSectionTitle.length > 0);
    assert.ok(VI_STRINGS.dictionary.componentsTitle.length > 0);
    assert.ok(VI_STRINGS.dictionary.handshapeLabel.length > 0);
    assert.ok(VI_STRINGS.dictionary.locationLabel.length > 0);
    assert.ok(VI_STRINGS.dictionary.movementLabel.length > 0);
    assert.ok(VI_STRINGS.dictionary.facialLabel.length > 0);
    assert.ok(VI_STRINGS.dictionary.exampleTitle.length > 0);
    assert.ok(VI_STRINGS.dictionary.saveToCardsButton.length > 0);
    assert.ok(VI_STRINGS.dictionary.saveToCardsSuccess.length > 0);
  });

  it('cites verified QIPEDC South and common video codes for the aligned words', async () => {
    const { WORD_DETAILS_MAP } = await import('../../src/features/dictionary/dictionaryDetails.ts');
    const expectedCodes: Partial<Record<WordId, string>> = {
      xin_chao: 'W00489',
      xin_loi: 'W03990',
      muon: 'W02221N',
      giup_do: 'W01497N',
      di: 'W01190',
    };
    for (const [wid, code] of Object.entries(expectedCodes) as Array<[WordId, string]>) {
      assert.ok(
        WORD_DETAILS_MAP[wid].notes.includes(code),
        `Word ${wid} notes should cite verified QIPEDC code ${code}`
      );
    }
    for (const newWid of ['cho', 'khong_can', 'can', 'pho', 'benh_vien'] as const) {
      assert.ok(
        WORD_DETAILS_MAP[newWid].notes.includes('Nguyên mẫu tham chiếu'),
        `New word ${newWid} must honestly mark reference prototype status`
      );
    }
  });

  it('DICTIONARY_CATALOG covers all 55 Southern VSL words matching ml/config/vsl_south_55.json', async () => {
    const { DICTIONARY_CATALOG, DICTIONARY_GROUP_LABELS, getDictionaryWordDetail } = await import(
      '../../src/features/dictionary/dictionaryDetails.ts'
    );
    const cfg55 = JSON.parse(
      fs.readFileSync(path.join(ROOT_DIR, 'ml/config/vsl_south_55.json'), 'utf8')
    ) as { labels: string[] };
    const expectedIds = cfg55.labels.filter((w) => w !== 'none');

    assert.equal(DICTIONARY_CATALOG.length, 55);
    assert.deepEqual(
      DICTIONARY_CATALOG.map((w) => w.id),
      expectedIds
    );
    for (const entry of DICTIONARY_CATALOG) {
      assert.ok(DICTIONARY_GROUP_LABELS[entry.group], `Unknown group ${entry.group} for ${entry.id}`);
      assert.ok(entry.exampleSentence.trim().length > 0);
      assert.equal(getDictionaryWordDetail(entry.id)?.vi, entry.vi);
    }
  });
});



