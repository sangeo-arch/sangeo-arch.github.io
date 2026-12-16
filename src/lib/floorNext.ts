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

/** 층을 직접 골랐을 때 이어질 방향(비교할 수 없으면 지금 방향 그대로) */
export function directionAfter(sheets: readonly FloorLike[], fromId: string, toId: string, dir: Direction): Direction {
  const list = stack(sheets);
  const a = list.findIndex((s) => s.id === fromId);
  const b = list.findIndex((s) => s.id === toId);
  return a < 0 || b < 0 || a === b ? dir : b > a ? 'up' : 'down';
}
