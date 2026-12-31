/**
 * 360 사진과 도면 자리 짝 맞추기(2026-12-30). 현장에서는 **누르고 나서** 찍으므로, 사진은 찍은 때 바로 앞에 누른 자리의 것이다.
 * 틀린 자리에 넣으면 보고서의 위치가 틀린다 → 확실한 것만 저절로 짝짓고 나머지는 까닭과 함께 사람에게 여쭌다.
 */
import type { WirePin } from '../shared/sync-model';
import { goneTimes, pressTimes } from './panoPin';

/** 카메라 시각은 초까지만 적힌다 → 누른 때와 같은 초에 찍은 사진이 앞자리로 가지 않게 */
const GRACE_MS = 2000;
/** 누르고 이만큼 지나 찍은 사진은 다음 자리를 안 눌렀을 수 있다 */
export const LATE_MS = 5 * 60_000;
/** 한 사람이 찍지도 않고 다음 자리를 이보다 빨리 누르지는 않는다 → 두 휴대폰이 같이 눌렀거나 잘못 누른 것 */
export const CLOSE_MS = 20_000;

/**
 * ok 저절로 찾음 · extra 같은 자리에서 이어 찍음 · have 전에 넣은 사진이 있는 자리 · old 「다시 찍기」 전에 찍은 것 ·
 * gone 휴대폰에서 지운 자리에서 찍음 · early 첫 자리를 누르기 전 · late 누르고 한참 뒤 · close 아직 빈 두 자리를 거의 같이 누름 · notime 찍은 시각을 모름
 */
export type PairWhy = 'ok' | 'extra' | 'have' | 'old' | 'gone' | 'early' | 'late' | 'close' | 'notime';
export interface Shot {
  key: string;
  /** 카메라 시계로 찍은 때 */
  takenAt: number | null;
}
export interface Pair {
  key: string;
  /** 저절로 찾은 자리. 여쭐 것이면 null */
  pinId: string | null;
  why: PairWhy;
  /** 여쭐 때 먼저 보여 줄 자리(찍은 때 바로 앞에 누른 자리) */
  near: string | null;
}

type Spot = Pick<WirePin, 'id' | 'sheetId' | 'createdAt' | 'measures'>;

/** 전에 넣은 360 사진(찍은 때는 휴대폰 시계, 모르면 0) */
export interface Had {
  pinId: string;
  takenAt: number;
}

/** offsetMs = 카메라 시계 − 휴대폰 시계. had = 이미 넣은 사진(남은 몇 장만 다시 골라도 앞서 찬 자리에 저절로 들어가지 않게) */
export function pairPanos(shots: readonly Shot[], spots: readonly Spot[], offsetMs = 0, had: readonly Had[] = []): Pair[] {
  const presses = spots.flatMap((p) => pressTimes(p).map((at) => ({ id: p.id, at }))).sort((a, b) => a.at - b.at);
  const gone = goneTimes(spots);
  const out = new Map<string, Pair>();
  /** 누름마다 저절로 짝지은 사진 */
  const first = new Map<number, string>();
  const timed = shots.filter((s) => s.takenAt !== null).sort((a, b) => a.takenAt! - b.takenAt!);
  for (const s of shots) if (s.takenAt === null) out.set(s.key, { key: s.key, pinId: null, why: 'notime', near: null });
  let i = -1;
  for (const s of timed) {
    const at = s.takenAt! - offsetMs;
    while (i + 1 < presses.length && presses[i + 1].at <= at + GRACE_MS) i++;
    // 누르고 찍은 뒤 휴대폰에서 지운 자리 — 바로 앞에 누른 자리로 보내지 않고 여쭌다
    if (gone.some((g) => g.from <= at + GRACE_MS && at < g.to && (i < 0 || g.from > presses[i].at))) {
      out.set(s.key, { key: s.key, pinId: null, why: 'gone', near: null });
      continue;
    }
    if (i < 0) {
      out.set(s.key, { key: s.key, pinId: null, why: 'early', near: null });
      continue;
    }
    const near = presses[i].id;
    if (at - presses[i].at > LATE_MS) out.set(s.key, { key: s.key, pinId: null, why: 'late', near });
    // 이 자리를 다시 누르고 찍은 사진이 이미 들어 있으면, 이것은 마음에 안 들어 다시 찍기 전 사진이다(넣고 난 뒤 「골라 주세요」로 바뀌어 다시 묻지 않게)
    else if (presses.some((p, j) => j > i && p.id === near && had.some((h) => h.pinId === near && h.takenAt >= p.at - GRACE_MS))) out.set(s.key, { key: s.key, pinId: null, why: 'old', near });
    // 전에 넣은 사진보다 나중에 다시 누른 자리면 새로 찍은 것이다
    else if (had.some((h) => h.pinId === near && (!h.takenAt || h.takenAt >= presses[i].at - GRACE_MS))) out.set(s.key, { key: s.key, pinId: null, why: 'have', near });
    else if (i > 0 && presses[i - 1].id !== near && !first.has(i - 1) && !first.has(i) && presses[i].at - presses[i - 1].at < CLOSE_MS && !had.some((h) => h.pinId === presses[i - 1].id)) out.set(s.key, { key: s.key, pinId: null, why: 'close', near });
    else if (first.has(i)) out.set(s.key, { key: s.key, pinId: null, why: 'extra', near });
    else {
      first.set(i, s.key);
      out.set(s.key, { key: s.key, pinId: near, why: 'ok', near });
    }
  }
  // 「여기서 다시 찍기」로 또 찍은 자리는 마지막 것만 — 앞의 것은 마음에 안 들어 다시 찍은 것이다
  const last = new Map<string, number>();
  for (const n of first.keys()) last.set(presses[n].id, Math.max(last.get(presses[n].id) ?? -1, n));
  for (const [n, key] of first) if (last.get(presses[n].id) !== n) out.set(key, { key, pinId: null, why: 'old', near: presses[n].id });
  return shots.map((s) => out.get(s.key)!);
}

const good = (pairs: readonly Pair[]) => pairs.filter((p) => p.why === 'ok').length;

/**
 * 시각으로 맞춘 결과가 못 미더운가 → 「한 장만 자리를 알려 주세요」를 먼저 보인다.
 * 시계가 1분만 달라도 한 자리씩 밀려 **모두 그럴듯하게** 맞는다. 그때 꼭 남는 흔적이 「남는 사진」과 「빈 자리」가 함께 있는 것이다:
 * 카메라가 빠르면 앞쪽 자리가 비고 뒤쪽에 두 장이 오고, 느리면 첫 사진이 갈 곳이 없고 끝자리가 빈다.
 * 한 자리는 빼먹고 다른 자리에서 두 장 찍은 날에도 여쭙게 되지만(한 번 더 누르면 됨), 틀린 자리에 조용히 넣는 것보다 낫다.
 */
export function looksOff(pairs: readonly Pair[], spots: readonly Spot[], had: readonly Had[] = []): boolean {
  const timed = pairs.filter((p) => p.why !== 'notime' && p.why !== 'close' && p.why !== 'gone');
  if (!timed.length) return false;
  if (good(timed) + timed.filter((p) => p.why === 'old' || p.why === 'have').length < timed.length * 0.6) return true;
  const presses = spots.flatMap((p) => pressTimes(p).map((at) => ({ id: p.id, floor: p.sheetId, at }))).sort((a, b) => a.at - b.at);
  const filled = new Set([...pairs.map((p) => p.near), ...had.map((h) => h.pinId)]);
  const empty = (n: number) => n >= 0 && n < presses.length && !filled.has(presses[n].id);
  const spare = timed.filter((p) => p.why === 'extra' || p.why === 'early' || p.why === 'have');
  // 이번에 고른 사진이 놓인 구간(나머지 층은 아직 안 골랐을 수 있다)
  const mine = new Set(timed.map((p) => p.near));
  const at = presses.flatMap((x, n) => (mine.has(x.id) ? [n] : []));
  if (!at.length) return spare.length > 0;
  const from = at[0];
  const to = at.at(-1)!;
  // 사진을 일부만 고르면 남는 사진 없이 밀리기도 한다 → 같은 층의 바로 앞자리가 비었으면 여쭌다
  if (empty(from - 1) && presses[from - 1].floor === presses[from].floor) return true;
  const gap = presses.slice(from, to + 1).some((_, n) => empty(from + n));
  // 가운데도 비고 그 층의 다음 자리도 비었으면, 마지막 사진이 다음 층 첫 자리로 밀려 들어간 것일 수 있다
  if (gap && empty(to + 1) && presses[to + 1].floor === presses[to].floor) return true;
  if (!spare.length) return false;
  if (gap || empty(from - 1)) return true;
  // 끝자리 다음이 빈 것은 느린 시계의 흔적. 다른 층이면 아직 안 고른 층일 수 있어, 남는 사진이 가운데의 「두 장 찍음」뿐일 때는 넘어간다
  return empty(to + 1) && (presses[to + 1].floor === presses[to].floor || spare.some((p) => p.why !== 'extra' || p.near === presses[to].id));
}

/**
 * 사람이 「이 사진은 이 자리」라고 알려 준 한 장으로 시계 차이를 구한다.
 * 누르고 찍기까지 얼마나 걸렸는지는 모르므로 0초~`LATE_MS` 가운데 나머지 사진이 가장 많이 맞는 값을, 같으면 10초에 가까운 값을 쓴다.
 * 1분까지만 보면, 75초 걸려 찍은 사진으로 맞췄을 때 거의 모두 한 자리씩 밀린다(2026-12-31 재검토).
 */
export function offsetFromOne(shot: Shot, spot: Spot, shots: readonly Shot[], spots: readonly Spot[]): number | null {
  if (shot.takenAt === null) return null;
  let best: { offset: number; n: number; lag: number } | null = null;
  // 다시 누른 자리면 누름마다 해 보고 가장 잘 맞는 것
  for (const press of pressTimes(spot))
    for (let lag = 0; lag <= LATE_MS; lag += 2000) {
      const offset = shot.takenAt - lag - press;
      const pairs = pairPanos(shots, spots, offset);
      if (pairs.find((p) => p.key === shot.key)?.near !== spot.id) continue;
      const n = good(pairs);
      if (!best || n > best.n || (n === best.n && Math.abs(lag - 10_000) < Math.abs(best.lag - 10_000))) best = { offset, n, lag };
    }
  return best?.offset ?? null;
}

/** 「약 3분」「약 9시간」 — 1분이 안 되면 빈 글자(알릴 것 없음) */
export function clockGap(offsetMs: number): string {
  const min = Math.round(Math.abs(offsetMs) / 60_000);
  if (!min) return '';
  const h = Math.floor(min / 60);
  return `약 ${[h ? `${h}시간` : '', min % 60 ? `${min % 60}분` : ''].filter(Boolean).join(' ')}`;
}
