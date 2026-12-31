import { isUnplaced, maxPinNumber } from './floorPin';
import { isPano } from './panoPin';
import type { Pin } from './types';

/** 하자 핀 번호를 쓰지 않는 기록: 「층 사진」 묶음, 360 자리(번호를 따로 센다) */
const offCount = (p: { id: string }) => isUnplaced(p) || isPano(p);

/**
 * 이 층의 다음 핀 번호(남아 있는 가장 큰 번호 + 1).
 * 중간 번호를 지우면 그 번호는 비어 있고, 맨 끝 번호를 지우면 그 번호를 다시 쓴다(빈 번호가 안 생김).
 * 「층 사진」 묶음은 번호가 없는 것으로 본다(lib/floorPin.ts) — 아래 함수들도 같다. 360 자리(lib/panoPin.ts)도 건드리지 않는다.
 */
export function nextPinNumber(pins: readonly Pin[], sheetId: string): number {
  return maxPinNumber(pins, sheetId) + 1;
}

/** 번호 다시 매기기: 지금 번호 순서대로 1, 2, 3… 바뀌는 핀만 돌려준다. */
export function renumberSheet(pins: Pin[], sheetId: string): Map<string, number> {
  const onSheet = pins
    .filter((p) => p.sheetId === sheetId && !offCount(p))
    .sort((a, b) => a.number - b.number || a.createdAt - b.createdAt);
  const changes = new Map<string, number>();
  onSheet.forEach((p, i) => {
    if (p.number !== i + 1) changes.set(p.id, i + 1);
  });
  return changes;
}

/**
 * 다른 기기에서 가져온 핀이 이미 있는 핀과 같은 층·같은 번호를 쓰면
 * 가져온 핀의 번호를 그 층 맨 뒤로 옮긴다. (같은 핀(id)끼리는 충돌이 아님)
 */
type Numbered = Pick<Pin, 'id' | 'sheetId' | 'number' | 'createdAt'>;
export function resolveNumberConflicts<T extends Numbered>(existing: readonly Numbered[], incoming: readonly T[]): { pins: T[]; changed: number } {
  const incomingIds = new Set(incoming.map((p) => p.id));
  const taken = new Map<string, Set<number>>();
  const maxBySheet = new Map<string, number>();
  const note = (p: Numbered) => {
    if (!taken.has(p.sheetId)) taken.set(p.sheetId, new Set());
    taken.get(p.sheetId)!.add(p.number);
    maxBySheet.set(p.sheetId, Math.max(maxBySheet.get(p.sheetId) ?? 0, p.number));
  };
  // 가져오는 쪽에 같은 id가 있으면 그 핀은 덮어쓰이므로, 남는 기존 핀만 자리를 차지한다.
  for (const p of existing) if (!incomingIds.has(p.id) && !offCount(p)) note(p);
  for (const p of incoming) if (!offCount(p)) maxBySheet.set(p.sheetId, Math.max(maxBySheet.get(p.sheetId) ?? 0, p.number));

  let changed = 0;
  const out: T[] = [];
  for (const p of [...incoming].sort((a, b) => a.number - b.number || a.createdAt - b.createdAt)) {
    if (offCount(p)) {
      out.push(p);
      continue;
    }
    const set = taken.get(p.sheetId);
    if (set && set.has(p.number)) {
      const next = (maxBySheet.get(p.sheetId) ?? 0) + 1;
      maxBySheet.set(p.sheetId, next);
      const moved = { ...p, number: next };
      note(moved);
      out.push(moved);
      changed += 1;
    } else {
      note(p);
      out.push(p);
    }
  }
  return { pins: out, changed };
}
