/** 카메라 안 층 바꾸기 — 바로 옆 층 하나를 단추로 내준다(2026-12-16). 화면과 무관한 순수 함수. */
import { floorSortKey } from './naming';

export type Direction = 'down' | 'up';
type FloorLike = { id: string; name: string };

/** 지하·지상·옥상처럼 위아래가 있는 층만, 아래에서 위로 */
const stack = <T extends FloorLike>(sheets: readonly T[]): T[] =>
  sheets
    .map((s, i) => [s, floorSortKey(s.name), i] as const)
    .filter(([, k]) => k < 2000)
    .sort((a, b) => a[1] - b[1] || a[2] - b[2])
    .map(([s]) => s);

/** 다음 층과 그 방향. 가던 쪽 끝이면 반대쪽. 위아래가 없는 곳(외부·청문)이거나 층이 하나면 null */
export function nextFloor<T extends FloorLike>(sheets: readonly T[], currentId: string, dir: Direction): { sheet: T; dir: Direction } | null {
  const list = stack(sheets);
  const i = list.findIndex((s) => s.id === currentId);
  if (i < 0 || list.length < 2) return null;
  const at = (d: Direction) => list[i + (d === 'up' ? 1 : -1)];
  if (at(dir)) return { sheet: at(dir), dir };
  const back: Direction = dir === 'up' ? 'down' : 'up';
  return { sheet: at(back), dir: back };
}

/** 이런 말이 있으면 층이 하나로 정해지지 않는다: 「지하 주차장 1층」「B1층」「지상 5층 건물」「1층을 제외한 전 층」 */
const VAGUE = /지하(?!\s*\d+\s*층)|[Bb]\s*\d|지상\s*\d|제외|(?:전|각|모든|전체)\s*층/;
/**
 * 층 숫자 바로 앞에 와도 되는 것: 글 맨 앞, 여는 괄호, 두 글자 이상 낱말 뒤의 빈칸(「복도 3층」).
 * 안 되는 것을 하나씩 적으면 새 나간다 — 붙여 넣은 글의 가운뎃점만 열 가지가 넘는다(「1․3층」), 「중2층」「총 5층」도 있다.
 */
const ALONE = /(?:^|[([{（「『〈<"'“‘]|[가-힣A-Za-z]{2,}[.,:]?\s+)\s*$/;
const EITHER = /(?:또는|혹은|이나|거나|이랑|하고)\s*$/;
/** 뒤에 붙으면 그 층이 아닌 것(「3층 이상」「5층 건물」「1층 외 나머지」) */
const BEYOND = /^\s*(?:[~∼〜～–—―]|이상|이하|미만|부터|까지|건물|규모|짜리|높이|외(?![가-힣]))/;
/**
 * 글에 적힌 층(「3층 방화문」 → 3층). 층이 하나로 뚜렷할 때만 — 둘 이상이거나(「1~3층」「2층·옥상」) 그 층이 없으면 null.
 * 「외부」「지하 주차장」은 어디인지 하나로 정해지지 않아 보지 않는다(틀린 층을 여는 것보다 사람이 고르는 편이 낫다).
 */
export function floorInText<T extends FloorLike>(text: string, sheets: readonly T[]): T | null {
  if (VAGUE.test(text)) return null;
  const names = new Set<string>();
  for (const m of text.matchAll(/(지하\s*)?(\d+)\s*층|옥상|옥탑/g)) {
    const before = text.slice(0, m.index);
    if (m[2] && (!ALONE.test(before) || EITHER.test(before))) return null;
    if (BEYOND.test(text.slice(m.index + m[0].length))) return null;
    names.add(m[2] ? `${m[1] ? '지하' : ''}${Number(m[2])}층` : m[0]);
  }
  if (names.size !== 1) return null;
  // 「1층」과 「1층 (2)」가 함께 있으면 어느 도면인지 모른다
  const hit = sheets.filter((s) => names.has(s.name.replace(/\s+/g, '').replace(/\(\d+\)$/, '')));
  return hit.length === 1 ? hit[0] : null;
}

/** 카메라를 새로 열 때의 방향 — 바로 앞에 찍은 다른 층에서 온 쪽(올라가며 찍는 분에게 늘 아래층을 내밀지 않게) */
export function directionSoFar(sheets: readonly FloorLike[], shots: readonly { sheetId: string; at: number }[], currentId: string): Direction {
  let last: { sheetId: string; at: number } | null = null;
  for (const s of shots) if (s.sheetId !== currentId && (!last || s.at > last.at)) last = s;
  return last ? directionAfter(sheets, last.sheetId, currentId, 'down') : 'down';
}

/** 층을 직접 골랐을 때 이어질 방향(비교할 수 없으면 지금 방향 그대로) */
export function directionAfter(sheets: readonly FloorLike[], fromId: string, toId: string, dir: Direction): Direction {
  const list = stack(sheets);
  const a = list.findIndex((s) => s.id === fromId);
  const b = list.findIndex((s) => s.id === toId);
  return a < 0 || b < 0 || a === b ? dir : b > a ? 'up' : 'down';
}
