import type { WordId } from '@sign/recognizer-contract';
import { buildSentence } from '@sign/sentence-builder';
import { getWordDisplayText } from '@sign/sign-ui';

type PosRole =
  | 'greeting_start'
  | 'greeting_end'
  | 'response'
  | 'time'
  | 'subject'
  | 'negation'
  | 'modal'
  | 'verb'
  | 'state'
  | 'place'
  | 'object'
  | 'manner';

const WORD_ROLE_MAP: Record<string, PosRole> = {
  // Greetings & polite markers
  xin_chao: 'greeting_start',
  xin_loi: 'greeting_start',
  cam_on: 'greeting_end',

  // Direct responses
  co: 'response',
  dong_y: 'response',
  tu_choi: 'response',
  dung: 'response',
  sai: 'response',

  // Time markers
  bay_gio: 'time',
  hom_nay: 'time',
  ngay_mai: 'time',
  hom_qua: 'time',
  buoi_sang: 'time',
  buoi_trua: 'time',
  buoi_chieu: 'time',
  buoi_toi: 'time',

  // Subjects / people
  toi: 'subject',
  me: 'subject',
  bo: 'subject',
  anh: 'subject',
  chi: 'subject',
  em: 'subject',
  co_chu: 'subject',
  bac_si: 'subject',
  ban: 'subject',
  gia_dinh: 'subject',

  // Negations
  khong_can: 'negation',
  khong: 'negation',
  chua: 'negation',

  // Modals / desires
  muon: 'modal',
  can: 'modal',
  thich: 'modal',
  ghet: 'modal',

  // Core verbs / actions
  an: 'verb',
  uong: 'verb',
  mua: 'verb',
  di: 'verb',
  cho: 'verb',
  kham_benh: 'verb',
  nghi_ngoi: 'verb',
  ngu: 'verb',
  thuc_day: 'verb',
  rua_tay: 'verb',
  lam_viec: 'verb',
  nghe: 'verb',
  noi: 'verb',
  noi_chuyen: 'verb',
  xem: 'verb',
  giup_do: 'verb',
  tiep_tuc: 'verb',
  chu_y: 'verb',
  khoc: 'verb',

  // Physical / emotional states
  dau: 'state',
  met: 'state',
  doi: 'state',
  khat: 'state',
  vui: 'state',
  buon: 'state',

  // Places
  nha: 'place',
  benh_vien: 'place',
  truong_hoc: 'place',
  nha_hang: 'place',
  nha_tro: 'place',

  // Objects / vehicles
  pho: 'object',
  nuoc: 'object',
  taxi: 'object',
  o_to: 'object',
  dien_thoai: 'object',

  // Manner / modifiers
  nhanh: 'manner',
  xa: 'manner',
  cham: 'manner',
  gan: 'manner',
};

const BI_STATES = new Set<string>(['dau', 'met', 'doi', 'khat']);
const CALLABLE_VEHICLES = new Set<string>(['taxi', 'o_to']);

function lowerFirst(text: string): string {
  if (!text) return text;
  return text.charAt(0).toLowerCase() + text.slice(1);
}

function upperFirst(text: string): string {
  if (!text) return text;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function resolveLabel(word: string, displayOverrides?: Readonly<Record<string, string>>): string {
  const custom = displayOverrides?.[word];
  if (custom && custom.trim()) return custom.trim();
  return getWordDisplayText(word as WordId);
}

function dedupeConsecutive(words: readonly string[]): string[] {
  const out: string[] = [];
  for (const w of words) {
    if (!w) continue;
    if (out.length === 0 || out[out.length - 1] !== w) {
      out.push(w);
    }
  }
  return out;
}

/**
 * Deterministic offline Vietnamese Sign Language (VSL) -> Natural Vietnamese sentence composer.
 *
 * Tier 1: Exact vetted templates in `@sign/sentence-builder` (20 core words).
 * Tier 2: POS-aware VSL-to-Vietnamese SVO grammar reordering + natural particles
 *         (supports 45, 55, and 210+ Southern VSL vocabularies seamlessly offline).
 */
export function composeVietnameseSentence(
  rawWords: readonly (WordId | string)[],
  displayOverrides?: Readonly<Record<string, string>>
): string | null {
  const words = dedupeConsecutive(rawWords);
  if (words.length === 0) return null;

  // Tier 1: Vetted deterministic templates for core sequences
  const templated = buildSentence(words as WordId[], 'none');
  if (templated) {
    return templated.text;
  }

  // Single word -> clean capitalized phrase with natural particle when helpful
  if (words.length === 1) {
    const w = words[0];
    if (w === 'met') return 'Tôi bị mệt.';
    if (w === 'dau') return 'Tôi bị đau.';
    if (w === 'kham_benh') return 'Tôi muốn khám bệnh.';
    const lbl = resolveLabel(w, displayOverrides);
    return /[.?!]$/.test(lbl) ? upperFirst(lbl) : `${upperFirst(lbl)}.`;
  }

  // Bucket words by grammatical role while preserving user order inside each role
  const buckets: Record<PosRole, string[]> = {
    greeting_start: [],
    greeting_end: [],
    response: [],
    time: [],
    subject: [],
    negation: [],
    modal: [],
    verb: [],
    state: [],
    place: [],
    object: [],
    manner: [],
  };
  const unknownTail: string[] = [];

  for (const w of words) {
    const role = WORD_ROLE_MAP[w];
    if (role) {
      buckets[role].push(w);
    } else {
      unknownTail.push(w);
    }
  }

  // Special case: if `bac_si` appears after `can`/`muon`/`dau`/`giup_do` and `toi` (or another subject) is already present,
  // treat `bac_si` as the object of the sentence ("Mẹ bị đau, cần bác sĩ" / "Tôi cần bác sĩ") rather than a second subject.
  if (buckets.subject.length >= 2 && buckets.subject.includes('bac_si')) {
    buckets.subject = buckets.subject.filter((s) => s !== 'bac_si');
    buckets.object.unshift('bac_si');
  } else if (
    buckets.subject.length === 1 &&
    buckets.subject[0] === 'bac_si' &&
    (buckets.modal.length > 0 || buckets.state.length > 0 || buckets.verb.includes('giup_do'))
  ) {
    buckets.subject = [];
    buckets.object.unshift('bac_si');
  }

  const prefixParts: string[] = [];
  for (const g of buckets.greeting_start) {
    prefixParts.push(lowerFirst(resolveLabel(g, displayOverrides)));
  }
  for (const r of buckets.response) {
    prefixParts.push(lowerFirst(resolveLabel(r, displayOverrides)));
  }

  const bodyTokens: string[] = [];

  // 1. Time
  for (const t of buckets.time) {
    bodyTokens.push(lowerFirst(resolveLabel(t, displayOverrides)));
  }

  // 2. Subject
  if (buckets.subject.length > 0) {
    bodyTokens.push(buckets.subject.map((s) => lowerFirst(resolveLabel(s, displayOverrides))).join(' và '));
  }

  // 3. State before action when both state and modal/verb exist (e.g. "Mẹ bị đau, cần bác sĩ")
  const hasStateAndAction =
    buckets.state.length > 0 &&
    (buckets.modal.length > 0 || buckets.verb.length > 0 || buckets.object.length > 0 || buckets.place.length > 0);

  if (hasStateAndAction) {
    const statePhrase = buckets.state
      .map((st) => {
        const lbl = lowerFirst(resolveLabel(st, displayOverrides));
        return BI_STATES.has(st) ? `bị ${lbl}` : lbl;
      })
      .join(' và ');
    bodyTokens.push(`${statePhrase},`);
  }

  // 4. Negation
  for (const neg of buckets.negation) {
    bodyTokens.push(lowerFirst(resolveLabel(neg, displayOverrides)));
  }

  // 5. Modal (muốn / cần / thích / ghét)
  for (const m of buckets.modal) {
    bodyTokens.push(lowerFirst(resolveLabel(m, displayOverrides)));
  }

  // 6. Verbs (natural joining for 2 verbs like "nghỉ ngơi và ngủ")
  const hasExplicitDi = buckets.verb.includes('di');
  const hasKhamBenh = buckets.verb.includes('kham_benh');
  const hasOnlyVehicleObject =
    buckets.verb.length === 0 &&
    buckets.object.some((o) => CALLABLE_VEHICLES.has(o)) &&
    (buckets.modal.includes('can') || buckets.modal.includes('muon'));

  if (hasOnlyVehicleObject) {
    bodyTokens.push('gọi');
  } else if (buckets.verb.length > 0) {
    // Place `di` naturally before `kham_benh` if both are absent/present
    const orderedVerbs = [...buckets.verb];
    if (!hasExplicitDi && hasKhamBenh && buckets.place.length > 0 && buckets.modal.length === 0) {
      orderedVerbs.unshift('di');
    }
    const nonDiVerbs = orderedVerbs.filter((v) => v !== 'di');
    if (orderedVerbs.includes('di') && nonDiVerbs.length > 0) {
      bodyTokens.push('đi');
      bodyTokens.push(nonDiVerbs.map((v) => lowerFirst(resolveLabel(v, displayOverrides))).join(' và '));
    } else if (orderedVerbs.length === 1 && orderedVerbs[0] === 'di' && buckets.place.includes('nha')) {
      bodyTokens.push('về');
    } else {
      bodyTokens.push(orderedVerbs.map((v) => lowerFirst(resolveLabel(v, displayOverrides))).join(' và '));
    }
  } else if (!hasStateAndAction && buckets.state.length > 0) {
    const statePhrase = buckets.state
      .map((st) => {
        const lbl = lowerFirst(resolveLabel(st, displayOverrides));
        return BI_STATES.has(st) ? `bị ${lbl}` : lbl;
      })
      .join(' và ');
    bodyTokens.push(statePhrase);
  }

  // 7. Objects & unknown 210+ words
  const allObjects = [...buckets.object, ...unknownTail];
  if (allObjects.length > 0) {
    bodyTokens.push(allObjects.map((o) => lowerFirst(resolveLabel(o, displayOverrides))).join(' và '));
  }

  // 8. Places
  if (buckets.place.length > 0) {
    const placeStr = buckets.place.map((p) => lowerFirst(resolveLabel(p, displayOverrides))).join(' và ');
    const needsPrepositionO =
      buckets.verb.length > 0 &&
      !buckets.verb.every((v) => v === 'di') &&
      buckets.verb.some((v) => v === 'kham_benh' || v === 'lam_viec' || v === 'an' || v === 'ngu' || v === 'nghi_ngoi');
    if (needsPrepositionO) {
      bodyTokens.push(`ở ${placeStr}`);
    } else if (buckets.verb.length === 0 && buckets.modal.length > 0) {
      bodyTokens.push(`đi ${placeStr}`);
    } else {
      bodyTokens.push(placeStr);
    }
  }

  // 9. Manner / modifiers
  for (const mn of buckets.manner) {
    bodyTokens.push(lowerFirst(resolveLabel(mn, displayOverrides)));
  }

  const segments: string[] = [];
  if (prefixParts.length > 0) {
    segments.push(prefixParts.join(', '));
  }
  const body = bodyTokens.join(' ').replace(/\s+,/g, ',').replace(/\s+/g, ' ').trim();
  if (body) {
    segments.push(body);
  }
  if (buckets.greeting_end.length > 0) {
    segments.push(buckets.greeting_end.map((g) => lowerFirst(resolveLabel(g, displayOverrides))).join(', '));
  }

  const combined = segments.join(', ').replace(/\s+/g, ' ').trim();
  if (!combined) return null;
  const formatted = upperFirst(combined);
  return /[.?!]$/.test(formatted) ? formatted : `${formatted}.`;
}
