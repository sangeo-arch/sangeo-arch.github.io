/**
 * 현장 분류 8가지(2026-12-16 사장님 「8가지 그대로」) — 핀에 하나만 고르고, 안 골라도 된다.
 * 서버가 모르는 칸은 버려지므로 있는 칸에 넣는다: 분류 이름과 이어지는 낱말은 `parts`(분류가 맨 앞), 고르는 값은 `measures`.
 * 화면과 무관한 순수 함수만. 앱은 세움터 항목을 **제안만** 하고 양호~불량은 정하지 않는다(docs/설계-2차-빠른촬영.md).
 */
import { TEXT_MAX } from '../shared/sync-model';
import type { Measure, Pin } from './types';

/** 하나만 고르는 값. 한 번 더 누르면 빠진다 */
export interface ClassChoice {
  /** 잰 값 이름(「더 적기」의 잰 값과 같은 칸) */
  name: string;
  /** 화면에 보일 제목 */
  label: string;
  options: string[];
}
export interface FieldClass {
  name: string;
  /** 이어지는 낱말(여러 개 고를 수 있음) */
  details: string[];
  detailLabel?: string;
  choices?: ClassChoice[];
  /** 몇 개인지 적는 칸 */
  count?: boolean;
  /** 낱말만으로 뜻이 통해 글에서 분류 이름을 뺀다(「방화문」) */
  self?: boolean;
  /** 세움터 항목 번호 */
  codes: string[];
  /** 낱말을 골랐으면 그 낱말의 항목만 제안한다(항목이 많은 분류) */
  byDetail?: Record<string, string[]>;
}

const range = (head: string, from: number, to: number): string[] => Array.from({ length: to - from + 1 }, (_, i) => `${head}.${from + i}`);

export const FIELD_CLASSES: readonly FieldClass[] = [
  {
    name: '균열·누수',
    detailLabel: '어디에',
    details: ['보', '기둥', '벽', '천정', '바닥', '계단', '배관', '겉마감'],
    choices: [
      { name: '균열폭', label: '균열 폭', options: ['0.3mm 미만', '0.3~0.5mm', '0.5mm 이상'] },
      { name: '누수', label: '누수', options: ['자국만', '지금 샘'] },
    ],
    codes: ['3.4.3', '3.4.5', '3.4.7'],
  },
  { name: '증축·변경', detailLabel: '어떻게', details: ['옆으로 늘림', '위로 늘림', '벽·기둥 헐음', '쓰임만 바뀜'], self: true, codes: ['3.1.6', '3.1.7', '3.1.9', '3.1.10', '3.1.11', '3.4.8'] },
  { name: '피난·적치물', detailLabel: '어디에', details: ['복도', '계단', '출구', '옥상', '지하'], count: true, codes: ['3.5.1', '3.5.2', '3.5.3', '3.5.10'] },
  { name: '방화문·관통부', detailLabel: '무엇이', details: ['방화문', '계단 방화문', '관통부'], self: true, count: true, codes: ['3.5.4', '3.5.7'] },
  {
    name: '조경·대지·외부',
    detailLabel: '무엇이',
    details: ['조경', '적치물', '담장', '배수'],
    self: true,
    codes: [...range('3.1', 1, 5), '3.1.8', ...range('3.1', 12, 17), '3.4.1', '3.4.2', '3.4.4'],
    byDetail: { 조경: ['3.1.1', '3.1.2', '3.1.14'], 적치물: ['3.1.3', '3.1.4', '3.1.8'], 담장: ['3.1.5', '3.4.1', '3.4.2'], 배수: ['3.4.4'] },
  },
  { name: '창호·단열·마감', details: [], codes: ['3.3.1', '3.5.5', '3.5.8', '3.5.9'] },
  {
    name: '설비',
    detailLabel: '무엇이',
    details: ['급수', '배수', '냉난방', '환기', '배연창', '전기', '승강기', '피뢰침·안테나'],
    codes: [...range('3.2', 1, 9), '3.5.6'],
    byDetail: { 급수: ['3.2.1'], 배수: ['3.2.2'], 냉난방: ['3.2.3', '3.2.4'], 환기: ['3.2.5'], 배연창: ['3.5.6'], 전기: ['3.2.8'], 승강기: ['3.2.9'], '피뢰침·안테나': ['3.2.6', '3.2.7'] },
  },
  { name: '그 밖', details: [], codes: [] },
];
/** 현장에서 고르지 않는 항목(서류·청문으로 확인) */
export const DOC_CODES = ['3.3.2', '3.4.6', '3.4.9'] as const;

const BY_NAME = new Map(FIELD_CLASSES.map((c) => [c.name, c]));
export const COUNT = '개수';

/** 이 기록의 분류(없으면 null). 예전 부위 「설비」는 분류 「설비」와 같은 것으로 본다 */
export function classOf(p: Pick<Pin, 'parts'>): FieldClass | null {
  for (const w of p.parts ?? []) {
    const c = BY_NAME.get(w);
    if (c) return c;
  }
  return null;
}

type ClassFields = Pick<Pin, 'parts' | 'measures'>;
const filled = (ms: Measure[] | undefined): Measure[] => ms ?? [];

/** 분류 고르기(같은 것을 다시 누르면 빠짐). 앞 분류에만 있던 낱말·값은 함께 빠지고, 사람이 따로 적은 값은 남는다 */
export function pickClass(p: ClassFields, name: string | null): ClassFields {
  const was = classOf(p);
  const next = name && name !== was?.name ? (BY_NAME.get(name) ?? null) : null;
  const keep = (p.parts ?? []).filter((w) => w !== was?.name && (!was?.details.includes(w) || !!next?.details.includes(w)));
  const measures = filled(p.measures).filter((m) => {
    const c = was?.choices?.find((x) => x.name === m.name);
    // 단추로 고른 값만 뺀다(직접 적은 「균열폭 0.4mm」는 남김)
    if (c && c.options.includes(m.value)) return !!next?.choices?.some((x) => x.name === m.name);
    if (was?.count && m.name === COUNT) return !!next?.count;
    return true;
  });
  return { parts: next ? [next.name, ...keep] : keep, measures };
}

/** 이어지는 낱말 켜고 끄기(여러 개). 순서는 늘 화면 순서대로 */
export function toggleDetail(p: ClassFields, word: string): string[] {
  const c = classOf(p);
  const cur = p.parts ?? [];
  // 서버는 10개까지만 받는다(넘으면 잘리고 휴대폰에 「기록 남음」으로 남음)
  if (!cur.includes(word) && cur.length >= TEXT_MAX.parts) return cur;
  const next = cur.includes(word) ? cur.filter((w) => w !== word) : [...cur, word];
  const rank = (w: string) => (w === c?.name ? -1 : (c?.details.indexOf(w) ?? -1) >= 0 ? c!.details.indexOf(w) : 99);
  return next.map((w, i) => [w, i] as const).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([w]) => w);
}

export const measureValue = (p: Pick<Pin, 'measures'>, name: string): string => filled(p.measures).find((m) => m.name === name)?.value ?? '';

/** 이름이 같은 값은 하나만 둔다. 빈 값이면 그 칸을 뺀다 */
export function setMeasure(p: Pick<Pin, 'measures'>, name: string, value: string, unit = ''): Measure[] {
  const ms = filled(p.measures);
  const i = ms.findIndex((m) => m.name === name);
  if (!value) return ms.filter((_, j) => j !== i);
  const m = { name, value, unit };
  return i < 0 ? [...ms, m] : ms.map((x, j) => (j === i ? m : x));
}

/**
 * 화면·표·사진 설명에 쓸 부위 글. 「벽 균열·누수」처럼 낱말이 앞, 분류가 뒤. 낱말만으로 통하는 분류는 낱말만(「계단 방화문」).
 */
export function partsText(parts: readonly string[] | undefined): string {
  const words = (parts ?? []).filter(Boolean);
  const c = classOf({ parts: words });
  // 분류의 낱말이 하나도 없으면(예전 부위 「천정·설비」) 예전처럼
  if (!c || !words.some((w) => c.details.includes(w))) return words.join('·');
  const rest = words.filter((w) => w !== c.name);
  return c.self ? rest.join('·') : `${rest.join('·')} ${c.name}`;
}

/** 분류와 자리로 세움터 항목 번호를 제안한다(제안만 — 사무실에서 「맞아요」를 눌러야 붙는다) */
export function suggestCodes(p: Pick<Pin, 'parts' | 'place'>, floorName: string): string[] {
  const c = classOf(p);
  if (!c) return [];
  const has = (w: string) => !!p.parts?.includes(w);
  const basement = /^지하/.test(floorName.trim()) || p.place === '지하';
  const outside = /외부/.test(floorName) || p.place === '외부';
  if (c.name === '증축·변경' && has('쓰임만 바뀜') && !c.details.some((w) => w !== '쓰임만 바뀜' && has(w))) return ['3.4.8'];
  const narrowed = c.details.filter(has).flatMap((w) => c.byDetail?.[w] ?? []);
  const codes = new Set(narrowed.length ? narrowed : c.codes);
  const add = (...xs: string[]) => xs.forEach((x) => codes.add(x));
  if (c.name === '방화문·관통부') {
    if (has('계단 방화문')) add('3.5.1');
    if (basement) add('3.5.10');
  }
  if (c.name === '피난·적치물' && outside) add('3.1.3', '3.1.4', '3.1.8');
  if (c.name === '균열·누수') {
    if (has('배관')) add('3.2.1', '3.2.2');
    if (outside) add('3.4.1', '3.4.2');
  }
  const key = (code: string) => code.split('.').map(Number);
  return [...codes].sort((a, b) => key(a)[1] - key(b)[1] || key(a)[2] - key(b)[2]);
}
