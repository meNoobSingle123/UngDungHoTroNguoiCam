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

  // Time & seasons / holidays (158+ Southern VSL)
  bay_gio: 'time',
  hom_nay: 'time',
  ngay_mai: 'time',
  hom_qua: 'time',
  buoi_sang: 'time',
  buoi_trua: 'time',
  buoi_chieu: 'time',
  buoi_toi: 'time',
  ngay: 'time',
  chu_nhat: 'time',
  thoi_gian: 'time',
  binh_minh: 'time',
  mua_xuan: 'time',
  mua_he: 'time',
  mua_thu: 'time',
  mua_dong: 'time',
  mua_kho: 'time',
  trung_thu: 'time',
  ngay_nha_giao_viet_nam: 'time',
  ngay_quoc_te_phu_nu: 'time',
  ngay_quoc_te_lao_dong: 'time',
  thang_hai: 'time',
  thang_ba: 'time',
  thang_nam: 'time',
  thang_sau: 'time',
  thang_muoi: 'time',
  thang_muoi_mot: 'time',
  thang_muoi_hai: 'time',

  // Subjects / people / family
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
  di_2: 'subject',
  chu: 'subject',
  chau: 'subject',
  ong_ngoai: 'subject',
  vo: 'subject',
  ho_hang: 'subject',
  le_tan: 'subject',

  // Negations
  khong_can: 'negation',
  khong_cho: 'negation',
  khong: 'negation',
  chua: 'negation',

  // Modals / desires
  muon: 'modal',
  can: 'modal',
  thich: 'modal',
  ghet: 'modal',

  // Verbs / daily actions & sports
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
  lam_bai_tap: 'verb',
  nghe: 'verb',
  noi: 'verb',
  noi_chuyen: 'verb',
  xem: 'verb',
  giup_do: 'verb',
  tiep_tuc: 'verb',
  chu_y: 'verb',
  khoc: 'verb',
  chay: 'verb',
  hat: 'verb',
  choi_co: 'verb',
  phoi_do: 'verb',
  cam_trai: 'verb',
  da_cau: 'verb',
  nhay_day: 'verb',
  nhay_cao: 'verb',
  bao_cao: 'verb',

  // Physical, weather, quality & emotional states
  dau: 'state',
  met: 'state',
  doi: 'state',
  khat: 'state',
  vui: 'state',
  buon: 'state',
  lanh: 'state',
  nang_2: 'state',
  gio: 'state',
  nang: 'state',
  thom: 'state',
  hep: 'state',
  dep_nguoi: 'state',
  dep_vat: 'state',
  dai: 'state',
  ngan: 'state',
  ngot: 'state',
  giau: 'state',
  ngheo: 'state',
  cung: 'state',
  mem: 'state',
  tham_lam: 'state',
  hai_huoc: 'state',
  tham_an: 'state',
  hay_khen: 'state',
  yen_tinh: 'state',
  thong_minh: 'state',
  ngoan: 'state',
  tre: 'state',

  // Places & countries
  nha: 'place',
  benh_vien: 'place',
  truong_hoc: 'place',
  truong_dai_hoc: 'place',
  nha_hang: 'place',
  nha_tro: 'place',
  thanh_pho: 'place',
  ngan_hang: 'place',
  sieu_thi: 'place',
  quan_ca_phe: 'place',
  nha_sach: 'place',
  cong_vien: 'place',
  rap_chieu_phim: 'place',
  cong_ty: 'place',
  cho_2: 'place',
  viet_nam: 'place',
  nhat_ban: 'place',
  han_quoc: 'place',
  thai_lan: 'place',
  my: 'place',
  trung_quoc: 'place',

  // Objects, foods, home appliances & vehicles
  pho: 'object',
  bun: 'object',
  mi_goi: 'object',
  trung: 'object',
  keo: 'object',
  qua_man: 'object',
  nuoc: 'object',
  taxi: 'object',
  o_to: 'object',
  tau_hoa: 'object',
  xe_dap: 'object',
  mu_bao_hiem: 'object',
  dien_thoai: 'object',
  giuong: 'object',
  quat_dung: 'object',
  may_giat: 'object',
  cai_den: 'object',
  tivi: 'object',
  may_dieu_hoa: 'object',
  cua_so: 'object',
  goi_dau: 'object',
  noi_com_dien: 'object',
  cai_chao: 'object',
  tu_lanh: 'object',
  cai_cua: 'object',
  tuong: 'object',
  dong_ho_deo_tay: 'object',
  men: 'object',
  cai_ghe: 'object',
  chia_khoa: 'object',
  con_cho: 'object',
  but_chi: 'object',
  vo_2: 'object',
  laptop: 'object',
  thuoc_ke: 'object',
  sach: 'object',
  qua_dia_cau: 'object',
  may_tinh_cam_tay: 'object',
  bong_ro: 'object',
  bong_chuyen: 'object',
  nghe_nghiep: 'object',
  thoi_tiet: 'object',
  mau_nau: 'object',

  // Manner / modifiers
  nhanh: 'manner',
  xa: 'manner',
  cham: 'manner',
  cham_chap: 'manner',
  gan: 'manner',
};

const BI_STATES = new Set<string>(['dau', 'met', 'khat', 'lanh', 'tre']);
const CALLABLE_VEHICLES = new Set<string>(['taxi', 'o_to']);
const PROPER_NOUN_WORDS = new Set<string>([
  'viet_nam',
  'nhat_ban',
  'han_quoc',
  'thai_lan',
  'my',
  'trung_quoc',
  'truong_dai_hoc',
  'ngay_nha_giao_viet_nam',
  'ngay_quoc_te_phu_nu',
  'ngay_quoc_te_lao_dong',
  'trung_thu',
]);

function formatTokenLabel(word: string, displayOverrides?: Readonly<Record<string, string>>): string {
  const lbl = resolveLabel(word, displayOverrides);
  return PROPER_NOUN_WORDS.has(word) ? lbl : lowerFirst(lbl);
}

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

export interface NonManualMarkerInput {
  expression?: 'neutral' | 'happy' | 'tense' | 'question' | 'surprised';
  isQuestion?: boolean;
  isNegation?: boolean;
}

const NEGATABLE_VERBS_REGEX =
  /(^|\s)(muốn|cần|thích|ăn|uống|đi|đồng ý|bị đau|đau|bị mệt|mệt|có)(?=$|[\s,.?!])/iu;
const EXPLICIT_NEG_REGEX = /(^|\s)(không|chưa)(?=$|[\s,.?!])/iu;

/**
 * Apply decoupled Non-Manual Markers (MediaPipe FaceLandmarker blendshapes & 3D head shake)
 * onto a composed Vietnamese sentence without ever distorting ordinary manual words.
 */
export function applyNonManualModifiers(
  baseText: string,
  words: readonly string[],
  nmm?: NonManualMarkerInput | null
): string {
  if (!baseText || !nmm) return baseText;
  let text = baseText.trim();
  const hasExplicitNegation =
    words.includes('khong_can') ||
    words.includes('khong_cho') ||
    words.includes('tu_choi') ||
    EXPLICIT_NEG_REGEX.test(text);

  // 1. Head-shake negation ("Lắc đầu")
  if (nmm.isNegation && !hasExplicitNegation) {
    const match = NEGATABLE_VERBS_REGEX.exec(text);
    if (match && match.index !== undefined) {
      const lead = match[1] ?? '';
      const token = match[2] ?? '';
      const tokenStart = match.index + lead.length;
      const before = text.slice(0, tokenStart);
      const after = text.slice(tokenStart + token.length);
      if (tokenStart === 0) {
        text = `Không ${lowerFirst(token)}${after}`;
      } else {
        text = `${before}không ${lowerFirst(token)}${after}`;
      }
    }
  }

  // 2. Pain / emergency intensity when frowning ("Nhăn mặt / Căng thẳng")
  // Strictly scoped to pain/fatigue/help words so frowning while concentrating never alters normal signs.
  if (nmm.expression === 'tense' && !nmm.isQuestion) {
    const stripped = text.replace(/[.?!]+$/, '');
    if (words.includes('giup_do') && !/khẩn cấp/i.test(stripped)) {
      return `${stripped} khẩn cấp!`;
    }
    if (words.includes('dau') && !/rất nhiều/i.test(stripped)) {
      return `${stripped} rất nhiều!`;
    }
    if (words.includes('met') && !/rất mệt/i.test(stripped)) {
      return `${stripped.replace(/(^|\s)(bị mệt|mệt)(?=$|[\s,.?!])/iu, '$1rất mệt')}!`;
    }
  }

  // 3. Raised-eyebrow question ("Nhướng mày")
  if ((nmm.isQuestion || nmm.expression === 'question') && !text.endsWith('?')) {
    const stripped = text.replace(/[.!]+$/, '').trim();
    if (/^(xin chào|cảm ơn|xin lỗi)/i.test(stripped)) {
      return text;
    }
    if (/(^|\s)(không|chưa|được không|ở đâu|bao nhiêu)\s*$/iu.test(stripped)) {
      return `${stripped}?`;
    }
    return `${stripped} không?`;
  }

  return text;
}

/**
 * Deterministic offline Vietnamese Sign Language (VSL) -> Natural Vietnamese sentence composer.
 *
 * Tier 1: Exact vetted templates in `@sign/sentence-builder` (20 core words).
 * Tier 2: POS-aware VSL-to-Vietnamese SVO grammar reordering + natural particles
 *         (supports 45, 55, 158, 210, and 399 Southern VSL vocabularies seamlessly offline).
 * Tier 3: Decoupled Non-Manual Markers (Question / Head-shake Negation / Pain Intensity).
 */
export function composeVietnameseSentence(
  rawWords: readonly (WordId | string)[],
  displayOverrides?: Readonly<Record<string, string>>,
  nmm?: NonManualMarkerInput | null
): string | null {
  const words = dedupeConsecutive(rawWords);
  if (words.length === 0) return null;

  // Tier 1: Vetted deterministic templates for core sequences
  const templated = buildSentence(words as WordId[], 'none');
  if (templated) {
    return applyNonManualModifiers(templated.text, words, nmm);
  }

  // Single word -> clean capitalized phrase with natural particle when helpful
  if (words.length === 1) {
    const w = words[0];
    let single: string;
    if (w === 'met') single = 'Tôi bị mệt.';
    else if (w === 'dau') single = 'Tôi bị đau.';
    else if (w === 'kham_benh') single = 'Tôi muốn khám bệnh.';
    else {
      const lbl = resolveLabel(w, displayOverrides);
      single = /[.?!]$/.test(lbl) ? upperFirst(lbl) : `${upperFirst(lbl)}.`;
    }
    return applyNonManualModifiers(single, words, nmm);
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

  // Special case: when `tu_choi` or `dong_y` is used with a subject and no other predicate
  // (e.g. "Xin lỗi, tôi từ chối." / "Tôi đồng ý."), promote it to verb slot so it follows the subject.
  if (
    buckets.subject.length > 0 &&
    buckets.verb.length === 0 &&
    buckets.modal.length === 0 &&
    buckets.state.length === 0 &&
    buckets.response.some((r) => r === 'tu_choi' || r === 'dong_y')
  ) {
    const promoted = buckets.response.filter((r) => r === 'tu_choi' || r === 'dong_y');
    buckets.response = buckets.response.filter((r) => r !== 'tu_choi' && r !== 'dong_y');
    buckets.verb.push(...promoted);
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
    prefixParts.push(formatTokenLabel(g, displayOverrides));
  }
  for (const r of buckets.response) {
    prefixParts.push(formatTokenLabel(r, displayOverrides));
  }

  const bodyTokens: string[] = [];

  // 1. Time
  for (const t of buckets.time) {
    bodyTokens.push(formatTokenLabel(t, displayOverrides));
  }

  // 2. Subject
  if (buckets.subject.length > 0) {
    bodyTokens.push(buckets.subject.map((s) => formatTokenLabel(s, displayOverrides)).join(' và '));
  }

  // 3. State before action when both state and modal/verb exist (e.g. "Mẹ bị đau, cần bác sĩ")
  const hasStateAndAction =
    buckets.state.length > 0 &&
    (buckets.modal.length > 0 || buckets.verb.length > 0 || buckets.object.length > 0 || buckets.place.length > 0);

  if (hasStateAndAction) {
    const statePhrase = buckets.state
      .map((st) => {
        const lbl = formatTokenLabel(st, displayOverrides);
        return BI_STATES.has(st) ? `bị ${lbl}` : lbl;
      })
      .join(' và ');
    bodyTokens.push(`${statePhrase},`);
  }

  // 4. Negation
  for (const neg of buckets.negation) {
    bodyTokens.push(formatTokenLabel(neg, displayOverrides));
  }

  // 5. Modal (muốn / cần / thích / ghét)
  for (const m of buckets.modal) {
    bodyTokens.push(formatTokenLabel(m, displayOverrides));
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
      bodyTokens.push(nonDiVerbs.map((v) => formatTokenLabel(v, displayOverrides)).join(' và '));
    } else if (orderedVerbs.length === 1 && orderedVerbs[0] === 'di' && buckets.place.includes('nha')) {
      bodyTokens.push('về');
    } else {
      bodyTokens.push(orderedVerbs.map((v) => formatTokenLabel(v, displayOverrides)).join(' và '));
    }
  } else if (!hasStateAndAction && buckets.state.length > 0) {
    const statePhrase = buckets.state
      .map((st) => {
        const lbl = formatTokenLabel(st, displayOverrides);
        return BI_STATES.has(st) ? `bị ${lbl}` : lbl;
      })
      .join(' và ');
    bodyTokens.push(statePhrase);
  }

  // 7. Objects & unknown 210+ words
  const allObjects = [...buckets.object, ...unknownTail];
  if (allObjects.length > 0) {
    bodyTokens.push(allObjects.map((o) => formatTokenLabel(o, displayOverrides)).join(' và '));
  }

  // 8. Places
  if (buckets.place.length > 0) {
    const placeStr = buckets.place.map((p) => formatTokenLabel(p, displayOverrides)).join(' và ');
    const needsPrepositionO =
      buckets.verb.length > 0 &&
      !buckets.verb.every((v) => v === 'di') &&
      buckets.verb.some(
        (v) =>
          v === 'kham_benh' ||
          v === 'lam_viec' ||
          v === 'lam_bai_tap' ||
          v === 'an' ||
          v === 'uong' ||
          v === 'mua' ||
          v === 'ngu' ||
          v === 'nghi_ngoi' ||
          v === 'choi_co' ||
          v === 'cam_trai' ||
          v === 'hat' ||
          v === 'chay' ||
          v === 'noi_chuyen'
      );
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
    bodyTokens.push(formatTokenLabel(mn, displayOverrides));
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
  const baseSentence = /[.?!]$/.test(formatted) ? formatted : `${formatted}.`;
  return applyNonManualModifiers(baseSentence, words, nmm);
}
