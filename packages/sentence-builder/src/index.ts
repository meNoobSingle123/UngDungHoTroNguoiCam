import type { WordId } from '@sign/recognizer-contract';

export type SentenceModifier = 'none' | 'question' | 'urgent';

export interface SentenceTemplate {
  readonly id: string;
  readonly patterns: ReadonlyArray<ReadonlyArray<WordId>>;
  readonly out: string;
  readonly urgentOut?: string;
}

export interface BuiltSentence {
  text: string;
}

export const SENTENCE_TEMPLATES: readonly SentenceTemplate[] = [
  { id: 't1', patterns: [['toi', 'muon', 'an'], ['toi', 'an']], out: 'Tôi muốn ăn.' },
  { id: 't2', patterns: [['toi', 'khong_can', 'an'], ['khong_can', 'an']], out: 'Tôi không cần ăn.' },
  {
    id: 't3',
    patterns: [
      ['toi', 'muon', 'an', 'pho'],
      ['toi', 'an', 'pho'],
      ['toi', 'pho', 'an'],
      ['cho', 'toi', 'pho'],
    ],
    out: 'Tôi muốn ăn phở.',
  },
  {
    id: 't4',
    patterns: [
      ['toi', 'nuoc', 'mua'],
      ['toi', 'mua', 'nuoc'],
      ['cho', 'toi', 'mua', 'nuoc'],
      ['mua', 'nuoc'],
    ],
    out: 'Tôi muốn mua nước.',
  },
  {
    id: 't5',
    patterns: [
      ['toi', 'nuoc', 'muon', 'uong'],
      ['toi', 'muon', 'uong', 'nuoc'],
      ['toi', 'uong', 'nuoc'],
      ['toi', 'can', 'nuoc'],
      ['cho', 'toi', 'nuoc'],
    ],
    out: 'Tôi muốn uống nước.',
  },
  {
    id: 't6',
    patterns: [
      ['toi', 'mua', 'pho'],
      ['toi', 'pho', 'mua'],
      ['cho', 'toi', 'mua', 'pho'],
      ['mua', 'pho'],
    ],
    out: 'Cho tôi mua phở.',
  },
  {
    id: 't7',
    patterns: [
      ['toi', 'khong_can', 'nuoc'],
      ['khong_can', 'nuoc'],
      ['toi', 'khong_can', 'uong'],
    ],
    out: 'Tôi không cần nước.',
  },
  { id: 't8', patterns: [['toi', 'khong_can', 'mua'], ['khong_can', 'mua']], out: 'Tôi không cần mua.' },
  {
    id: 't9',
    patterns: [
      ['toi', 'khong_can', 'giup_do'],
      ['khong_can', 'giup_do'],
    ],
    out: 'Tôi không cần giúp đỡ, cảm ơn.',
  },
  {
    id: 't10',
    patterns: [['toi', 'dau']],
    out: 'Tôi bị đau.',
    urgentOut: 'Tôi đau nhiều lắm!',
  },
  {
    id: 't11',
    patterns: [
      ['bac_si', 'giup_do'],
      ['giup_do', 'bac_si'],
      ['toi', 'can', 'bac_si'],
      ['can', 'bac_si'],
      ['toi', 'muon', 'bac_si'],
    ],
    out: 'Xin hãy giúp tôi gọi bác sĩ.',
  },
  {
    id: 't12',
    patterns: [
      ['toi', 'dau', 'bac_si'],
      ['toi', 'dau', 'giup_do'],
      ['dau', 'giup_do'],
    ],
    out: 'Tôi bị đau, xin hãy giúp tôi gọi bác sĩ.',
  },
  {
    id: 't13',
    patterns: [
      ['toi', 'di', 'benh_vien'],
      ['toi', 'muon', 'di', 'benh_vien'],
      ['toi', 'can', 'di', 'benh_vien'],
      ['di', 'benh_vien'],
      ['cho', 'toi', 'di', 'benh_vien'],
    ],
    out: 'Tôi cần đi bệnh viện.',
  },
  {
    id: 't14',
    patterns: [
      ['toi', 'dau', 'benh_vien'],
      ['dau', 'benh_vien'],
      ['giup_do', 'benh_vien'],
      ['toi', 'can', 'benh_vien'],
    ],
    out: 'Tôi bị đau, xin đưa tôi đến bệnh viện.',
  },
  {
    id: 't15',
    patterns: [
      ['toi', 'nha', 'di'],
      ['toi', 'di', 'nha'],
      ['toi', 'muon', 'di', 'nha'],
      ['cho', 'toi', 'di', 'nha'],
      ['di', 'nha'],
    ],
    out: 'Tôi muốn về nhà.',
  },
  {
    id: 't16',
    patterns: [
      ['toi', 'can', 'giup_do'],
      ['can', 'giup_do'],
      ['giup_do', 'toi'],
      ['toi', 'giup_do'],
    ],
    out: 'Tôi cần giúp đỡ.',
  },
  { id: 't17', patterns: [['toi', 'co', 'nuoc'], ['co', 'nuoc']], out: 'Tôi có nước.' },
  { id: 't18', patterns: [['toi', 'co', 'nha'], ['co', 'nha']], out: 'Tôi có nhà.' },
  { id: 't19', patterns: [['toi', 'muon', 'mua'], ['muon', 'mua']], out: 'Tôi muốn mua.' },
  { id: 't20', patterns: [['xin_chao']], out: 'Xin chào.' },
  { id: 't21', patterns: [['cam_on']], out: 'Cảm ơn.' },
  { id: 't22', patterns: [['xin_loi']], out: 'Xin lỗi.' },
  { id: 't23', patterns: [['co']], out: 'Có.' },
  { id: 't24', patterns: [['khong_can'], ['khong_can', 'cam_on']], out: 'Không cần đâu, cảm ơn.' },
  { id: 't25', patterns: [['giup_do']], out: 'Xin hãy giúp tôi!' },
  {
    id: 't26',
    patterns: [
      ['xin_chao', 'toi', 'can', 'giup_do'],
      ['xin_chao', 'giup_do'],
    ],
    out: 'Xin chào, tôi cần giúp đỡ.',
  },
];

function matchesPattern(
  words: readonly WordId[],
  pattern: readonly WordId[]
): boolean {
  if (words.length !== pattern.length) {
    return false;
  }
  for (let i = 0; i < words.length; i += 1) {
    if (words[i] !== pattern[i]) {
      return false;
    }
  }
  return true;
}

function applyModifier(
  template: SentenceTemplate,
  modifier: SentenceModifier
): string {
  if (modifier === 'none') {
    return template.out;
  }
  if (modifier === 'urgent' && template.urgentOut) {
    return template.urgentOut;
  }
  const baseWithoutPunctuation = template.out.replace(/[.?!]+$/, '');
  return modifier === 'question'
    ? `${baseWithoutPunctuation}?`
    : `${baseWithoutPunctuation}!`;
}

/**
 * Pure deterministic sentence builder matching locked WordId sequences against
 * vetted templates. Returns null when no template matches (never guesses).
 */
export function buildSentence(
  words: readonly WordId[],
  modifier: SentenceModifier = 'none'
): BuiltSentence | null {
  if (words.length === 0) {
    return null;
  }

  for (const template of SENTENCE_TEMPLATES) {
    if (template.patterns.some((pattern) => matchesPattern(words, pattern))) {
      return { text: applyModifier(template, modifier) };
    }
  }

  return null;
}

