/**
 * 사무실 화면 점검 목록 거르기(2026-12-09 사장님: 진단 건물이 100개 넘을 때 대비) — docs/설계-서버·대시보드.md §10.
 * 진행 상태(사무실에서 누름) + 저절로 나뉘는 연도·월(점검일)·지역(건축물대장 주소의 시·구)·건물 용도(주용도).
 * 거르기 값은 주소(#/d?stage=…&year=…)에 남겨 점검을 열었다 돌아와도 그대로.
 */
import { STAGES, isStage, stageOf, type ProjectListItem, type Stage } from '../shared/sync-model';

export const NO_ADDRESS = '주소 없음';
export const NO_USE = '용도 없음';
export const NO_DATE = '날짜 없음';

/** 시·도 줄임말·옛 이름 → 건축물대장에 적히는 이름(같은 곳이 둘로 갈리지 않게) */
const SIDO: Record<string, string> = {
  서울: '서울특별시',
  서울시: '서울특별시',
  부산: '부산광역시',
  부산시: '부산광역시',
  대구: '대구광역시',
  대구시: '대구광역시',
  인천: '인천광역시',
  인천시: '인천광역시',
  광주: '광주광역시',
  광주시: '광주광역시',
  대전: '대전광역시',
  대전시: '대전광역시',
  울산: '울산광역시',
  울산시: '울산광역시',
  세종: '세종특별자치시',
  세종시: '세종특별자치시',
  경기: '경기도',
  강원: '강원특별자치도',
  강원도: '강원특별자치도',
  충북: '충청북도',
  충남: '충청남도',
  전북: '전북특별자치도',
  전라북도: '전북특별자치도',
  전남: '전라남도',
  경북: '경상북도',
  경남: '경상남도',
  제주: '제주특별자치도',
  제주도: '제주특별자치도',
};

/**
 * 주소 → 지역(시·도 + 시·군·구), 예: 「서울특별시 중구 세종대로 110」 → 「서울특별시 중구」,
 * 「경기도 성남시 분당구 …」 → 「경기도 성남시」, 「세종특별자치시 한누리대로 …」 → 「세종특별자치시」. 없으면 「주소 없음」.
 */
export function regionOf(address: string | undefined): string {
  // 앞의 우편번호·괄호(예: 「(04524) 서울…」, 「[04524]」, 옛 6자리 「100-101 서울…」)는 뺀다
  const t = (address ?? '')
    .normalize('NFC')
    .replace(/^[\s(\[]*(\d{5}|\d{3}-\d{3})[)\]]?\s*/, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!t.length) return NO_ADDRESS;
  const sido = SIDO[t[0]] ?? t[0];
  if (sido === '세종특별자치시') return sido;
  const second = t[1];
  return second && /(시|군|구)$/.test(second) ? `${sido} ${second}` : sido;
}

/** 점검일(YYYY-MM-DD) → 연도 「2026」, 없으면 「날짜 없음」 */
export const yearOf = (date: string): string => (/^\d{4}-\d{2}-\d{2}$/.test(date) ? date.slice(0, 4) : NO_DATE);
/** 점검일 → 월 「03」, 없으면 빈 글자 */
export const monthOf = (date: string): string => (/^\d{4}-\d{2}-\d{2}$/.test(date) ? date.slice(5, 7) : '');
/** 주용도(빈칸 정리), 없으면 「용도 없음」 */
export const useOf = (p: Pick<ProjectListItem, 'use'>): string => (p.use ?? '').replace(/\s+/g, ' ').trim() || NO_USE;

export interface DashFilter {
  /** 건물 이름·주소로 찾기 */
  q: string;
  stage: Stage | '';
  year: string;
  month: string;
  region: string;
  use: string;
}
export type FacetKey = 'stage' | 'year' | 'month' | 'region' | 'use';
export const EMPTY_FILTER: DashFilter = { q: '', stage: '', year: '', month: '', region: '', use: '' };

/** 건물 정보 칸(주용도 등)이 200자까지라 같은 길이까지 받는다(BUILDING_TEXT_MAX) */
const clip = (v: string | null) => (v ?? '').trim().slice(0, 200);

/** 주소의 ?뒤 → 거르기 값(모르는 값은 버림) */
export function parseFilter(params: URLSearchParams): DashFilter {
  const stage = clip(params.get('stage'));
  const year = clip(params.get('year'));
  const month = clip(params.get('month'));
  return {
    q: clip(params.get('q')),
    stage: isStage(stage) ? stage : '',
    year,
    // 월 칸은 연도를 고른 뒤에만 보이므로, 연도 없는 월은 버린다(안 보이는 거르기가 남지 않게)
    month: /^\d{4}$/.test(year) && /^(0[1-9]|1[0-2])$/.test(month) ? month : '',
    region: clip(params.get('region')),
    use: clip(params.get('use')),
  };
}

/** 거르기 값 → 주소의 ?뒤(빈 값은 빼고 늘 같은 순서) */
export function filterQuery(f: DashFilter): string {
  const p = new URLSearchParams();
  for (const k of ['stage', 'year', 'month', 'region', 'use', 'q'] as const) if (f[k]) p.set(k, f[k]);
  return p.toString();
}

export const isFiltered = (f: DashFilter): boolean => !!(f.q || f.stage || f.year || f.month || f.region || f.use);

export const norm = (s: string) => s.normalize('NFC').replace(/\s+/g, '').toLowerCase();

const SHORT: [RegExp, string][] = [
  [/^서울특별시/, '서울'],
  [/^(부산|대구|인천|광주|대전|울산)광역시/, '$1'],
  [/^세종특별자치시/, '세종'],
  [/^(경기|제주|강원)(특별자치)?도/, '$1'],
];
/** 휴대폰 한 줄에 들어가게 시·도 이름만 줄인다(「서울특별시 중구 …」 → 「서울 중구 …」) */
export function shortAddress(address: string): string {
  const a = address.trim();
  for (const [re, to] of SHORT) if (re.test(a)) return a.replace(re, to);
  return a;
}

/** 화면에 보일 주소 — 「예시대로 123」의 번호만 다음 줄로 떨어지지 않게 붙인다(2026-12-31) */
export const keepNumber = (address: string): string => address.replace(/ (?=\d[\d-]*$)/, '\u00a0');

/** 찾을 때 견주는 글 — 화면에는 「서울 중구 …」로 줄여 보이므로 보이는 대로 적어도, 원래 주소대로 적어도 나오게 */
export const findText = (name: string, address: string): string => norm(`${name} ${address}|${name} ${shortAddress(address)}`);

const valueOf = (p: ProjectListItem, k: FacetKey): string =>
  k === 'stage' ? stageOf(p.stage) : k === 'year' ? yearOf(p.date) : k === 'month' ? monthOf(p.date) : k === 'region' ? regionOf(p.address) : useOf(p);

/**
 * 이 점검이 거르기에 맞는지(skip = 그 칸은 안 봄 — 칸마다 건수를 셀 때).
 * 연도를 바꾸면 월이 풀리므로 연도 칸을 셀 때는 월도 안 본다(「2025년 (1건)」이라 해 놓고 골랐더니 3건이 되지 않게).
 */
export function matches(p: ProjectListItem, f: DashFilter, skip?: FacetKey): boolean {
  if (f.q && !findText(p.name, p.address ?? '').includes(norm(f.q))) return false;
  for (const k of ['stage', 'year', 'month', 'region', 'use'] as const) {
    if (k === skip || (skip === 'year' && k === 'month')) continue;
    if (f[k] && valueOf(p, k) !== f[k]) return false;
  }
  return true;
}

/** 거른 목록(점검일 최근 순, 같은 날이면 최근에 고친 순) */
export function applyFilter(list: readonly ProjectListItem[], f: DashFilter): ProjectListItem[] {
  return list.filter((p) => matches(p, f)).sort((a, b) => b.date.localeCompare(a.date) || b.updatedAt - a.updatedAt);
}

export interface FacetOption {
  value: string;
  label: string;
  count: number;
}

const ko = (a: string, b: string) => a.localeCompare(b, 'ko');

/**
 * 한 칸(예: 지역)의 고를 값과 건수 — 다른 칸의 거르기는 적용하고 이 칸만 뺀 건수(고르면 몇 건이 되는지).
 * 지금 고른 값은 0건이어도 보인다(풀 수 있게). 「주소 없음」 같은 값은 맨 뒤.
 */
export function facet(list: readonly ProjectListItem[], f: DashFilter, key: FacetKey): FacetOption[] {
  const counts = new Map<string, number>();
  for (const p of list) {
    if (!matches(p, f, key)) continue;
    const v = valueOf(p, key);
    if (key === 'month' && !v) continue;
    counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  if (key === 'stage') return STAGES.map((s) => ({ value: s.key, label: s.label, count: counts.get(s.key) ?? 0 }));
  if (f[key] && !counts.has(f[key])) counts.set(f[key], 0);
  const last = new Set([NO_ADDRESS, NO_USE, NO_DATE]);
  const order =
    key === 'year' || key === 'month'
      ? (a: string, b: string) => Number(last.has(a)) - Number(last.has(b)) || (key === 'year' ? b.localeCompare(a) : a.localeCompare(b))
      : (a: string, b: string) => Number(last.has(a)) - Number(last.has(b)) || ko(a, b);
  return [...counts.keys()].sort(order).map((value) => ({
    value,
    label: key === 'year' && value !== NO_DATE ? `${value}년` : key === 'month' ? `${Number(value)}월` : value,
    count: counts.get(value)!,
  }));
}

/** 목록의 거르기 값 — 점검 화면의 「‹ 점검 목록」이 같은 거르기로 돌아가게 이 탭(sessionStorage)에 기억 */
const LIST_QUERY = 'dash-list-query';
export function rememberListQuery(qs: string): void {
  try {
    sessionStorage.setItem(LIST_QUERY, qs);
  } catch {
    /* 저장 못 해도 주소에는 남음 */
  }
}
/** 돌아갈 목록 주소(#/d 또는 #/d?stage=…) */
export function listPath(): string {
  let q = '';
  try {
    q = sessionStorage.getItem(LIST_QUERY) ?? '';
  } catch {
    q = '';
  }
  return q ? `/d?${q}` : '/d';
}

/** 이 칸만 뺀 나머지 거르기에 맞는 건수(상태 단추의 「전체」 건수) */
export const countWithout = (list: readonly ProjectListItem[], f: DashFilter, key: FacetKey): number => list.filter((p) => matches(p, f, key)).length;
