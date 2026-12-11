/**
 * 휴대폰: 사무실 화면에서 적은 「지난번 지적」 받기(2026-12-11).
 * 서버(GET /p/{pid}/prior)에서 목록 글만 받아 이 기기 「서버 기록」 저장소(inspection-sync)에 둔다 → 지하·인터넷 없는 곳에서도 보인다.
 * 글 몇 줄이라 모바일 데이터에서도 받는다(사진 올리기만 와이파이). 서버가 예전 판(경로 없음)·로그인 안 함이면 조용히 넘어간다.
 */
import { sanitizePrior, type PriorList } from '../../shared/sync-model';
import { api } from './api';
import { isLoggedIn } from './auth';
import { SYNC, serverKey } from './config';
import { StatusError } from './http';
import { getState, markPriorChecked, setPrior } from './localdb';

const listeners = new Set<() => void>();
export function onPriorChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** 이 기기에 받아 둔 지난번 지적(없으면 null) */
export async function localPrior(pid: string): Promise<PriorList | null> {
  if (!SYNC) return null;
  const st = await getState(serverKey(), pid);
  return st?.prior ?? null;
}

/** 같은 점검을 동시에 두 번 묻지 않게 */
const inflight = new Map<string, Promise<void>>();

/**
 * 서버에 물어 받아 둔다. 마지막으로 물은 지 maxAgeMs 안이면 묻지 않는다.
 * 오류는 밖으로 내지 않는다(받아 둔 목록은 그대로) — 사진 올리기·현장 화면을 막지 않게.
 */
export function refreshPrior(pid: string, maxAgeMs: number): Promise<void> {
  if (!SYNC || !isLoggedIn() || (typeof navigator !== 'undefined' && navigator.onLine === false)) return Promise.resolve();
  const running = inflight.get(pid);
  if (running) return running;
  const p = (async () => {
    const server = serverKey();
    const st = await getState(server, pid);
    const now = Date.now();
    if (st?.priorCheckedAt && now - st.priorCheckedAt < maxAgeMs && now >= st.priorCheckedAt) return;
    try {
      const r = await api.prior(pid);
      const next = sanitizePrior(r?.prior);
      // 서버가 「목록 없음」(null)이라고 했을 때만 지운다. 알아볼 수 없는 답이면 받아 둔 목록을 지킨다
      if (!next && r?.prior !== null) {
        await markPriorChecked(server, pid, now);
        return;
      }
      await setPrior(server, pid, next, now);
      if (JSON.stringify(next) !== JSON.stringify(st?.prior ?? null)) listeners.forEach((f) => f());
    } catch (e) {
      // 예전 서버(경로 없음) — 받아 둔 목록은 그대로, 너무 자주 묻지 않게 물은 때만 적음
      if (e instanceof StatusError && e.status === 404) await markPriorChecked(server, pid, now);
    }
  })()
    .catch(() => {})
    .finally(() => inflight.delete(pid));
  inflight.set(pid, p);
  return p;
}
