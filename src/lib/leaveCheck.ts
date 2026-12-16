/**
 * 나가기 전 확인(2026-12-16): 사진 없는 층, 사진 없는 지난번 지적, 보고서에 꼭 필요한 열 가지.
 * 앱은 여쭙기만 한다 — 「없다」고 단정하거나 양호·불량을 정하지 않는다. 답은 이 휴대폰에만 둔다.
 */
import { isUnplaced } from './floorPin';
import type { PriorItem } from '../shared/sync-model';

export const LEAVE_ITEMS = [
  { id: 'water', name: '물 2리터 받는 시간' },
  { id: 'tank', name: '저수조·급수펌프' },
  { id: 'power', name: '전기실·발전기' },
  { id: 'lift', name: '승강기' },
  { id: 'rod', name: '피뢰침·안테나' },
  { id: 'roof', name: '옥상 문·난간' },
  { id: 'path', name: '복도·계단·출입구' },
  { id: 'door', name: '계단 방화문' },
  { id: 'basement', name: '지하 피난통로' },
  { id: 'yard', name: '외부 바닥·담장' },
] as const;

/** done = 찍었어요, none = 이 건물에 없음 */
export type LeaveAnswer = 'done' | 'none';
export interface LeaveState {
  answers: Record<string, LeaveAnswer>;
  /** 「다 확인했어요」를 누른 때 — 그 뒤로는 저절로 뜨지 않는다 */
  doneAt?: number;
}

const keyOf = (pid: string) => `leave-check:${pid}`;
export function loadLeave(pid: string): LeaveState {
  try {
    const v = JSON.parse(localStorage.getItem(keyOf(pid)) ?? 'null') as LeaveState | null;
    if (v && typeof v.answers === 'object' && v.answers) return { answers: { ...v.answers }, ...(typeof v.doneAt === 'number' ? { doneAt: v.doneAt } : {}) };
  } catch {
    /* 못 읽으면 처음부터 */
  }
  return { answers: {} };
}
export function saveLeave(pid: string, s: LeaveState): void {
  try {
    localStorage.setItem(keyOf(pid), JSON.stringify(s));
  } catch {
    /* 저장 못 해도 나가기는 된다 */
  }
}
/** 점검을 이 휴대폰에서 지울 때 함께 */
export function clearLeave(pid: string): void {
  try {
    localStorage.removeItem(keyOf(pid));
  } catch {
    /* 무시 */
  }
}

interface Counted {
  pins: readonly { id: string; sheetId: string; prior?: { id: string } }[];
  photos: readonly { id: string; pinId: string }[];
}
/** 층마다 사진이 있는지, 지난번 지적마다 사진이 있는지 — 이 휴대폰 자료와 서버 자료를 합쳐 센다 */
export function leaveGaps<S extends { id: string; name: string }>(
  sheets: readonly S[],
  prior: readonly PriorItem[],
  sources: readonly Counted[],
): { emptyFloors: S[]; emptyPrior: PriorItem[] } {
  const floors = new Set<string>();
  const done = new Set<string>();
  for (const src of sources) {
    const withPhoto = new Set(src.photos.map((p) => p.pinId));
    for (const pin of src.pins) {
      if (!withPhoto.has(pin.id)) continue;
      floors.add(pin.sheetId);
      if (pin.prior && !isUnplaced(pin)) done.add(pin.prior.id);
    }
  }
  return { emptyFloors: sheets.filter((s) => !floors.has(s.id)), emptyPrior: prior.filter((it) => !done.has(it.id)) };
}
