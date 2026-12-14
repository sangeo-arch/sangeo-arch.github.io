/**
 * 휴대폰: 사무실에서 올린 「지난 점검」 자료(제목 「지난 점검 <번호> …」, `lib/priorDocs.ts`)를 받아 둔다(2026-12-14).
 * - 현장 화면을 열 때 서버 점검(GET /p/{pid})에서 그 자료의 쪽 그림만 골라 받고, 해시를 확인해 이 기기 Cache Storage 에 둔다
 *   → 지하·인터넷 없는 곳에서도 「지난번 지적」에서 지난 사진이 보인다.
 * - 점검 기록 DB(IndexedDB)는 건드리지 않는다(판 올림 없이 따로 둠). 「이 휴대폰에서만 지우기」 때 같이 지운다.
 * - 오류는 밖으로 내지 않는다(받아 둔 것은 그대로) — 현장 화면·사진 올리기를 막지 않게.
 */
import { isId } from '../../shared/sync-model';
import { priorDocCode } from '../priorDocs';
import { api, fetchFile } from './api';
import { fileTimeoutMs } from './http';
import { isLoggedIn } from './auth';
import { localPrior } from './prior';
import { SYNC, serverKey } from './config';
import { sha256Hex } from './files';

export interface PriorDocPage {
  id: string;
  sha256: string;
  mime: string;
  width: number;
  height: number;
  size: number;
}
export interface PriorDoc {
  id: string;
  title: string;
  code: string;
  pages: PriorDocPage[];
}
interface Manifest {
  server: string;
  /** 서버에 마지막으로 물어본 때(이 기기 시각). 받다 만 쪽이 있으면 0 — 다음에 다시 */
  checkedAt: number;
  /** 받다 만 뒤 이때까지는 다시 받지 않는다(느린 연결에서 같은 그림을 계속 다시 받지 않게) */
  retryAfter?: number;
  docs: PriorDoc[];
}

const CACHE = 'theboda-prior-docs-v1';
const PAGE_MAX_BYTES = 30 * 1024 * 1024;
const TOTAL_MAX_BYTES = 200 * 1024 * 1024;
const PAGE_MIMES = new Set(['image/jpeg', 'image/png']);
/** 받다 만 뒤 다시 받기까지(현장 화면·목록을 여닫을 때마다 다시 받지 않게) */
const RETRY_MS = 60_000;

const base = (pid: string) => `${location.origin}/__prior-docs/${encodeURIComponent(pid)}/`;
const manifestKey = (pid: string) => `${base(pid)}manifest.json`;
const pageKey = (pid: string, pageId: string, sha: string) => `${base(pid)}page/${encodeURIComponent(pageId)}-${sha.slice(0, 16)}`;

const canCache = () => typeof caches !== 'undefined' && typeof location !== 'undefined';

const listeners = new Set<() => void>();
export function onPriorDocsChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

async function readManifest(pid: string): Promise<Manifest | null> {
  if (!canCache()) return null;
  try {
    const c = await caches.open(CACHE);
    const r = await c.match(manifestKey(pid));
    if (!r) return null;
    const m = (await r.json()) as Manifest;
    return m && Array.isArray(m.docs) && m.server === serverKey() ? m : null;
  } catch {
    return null;
  }
}

/** 이 기기에 받아 둔 지난 점검 자료(쪽 그림이 다 있는 것만 — 없으면 빈 목록) */
export async function localPriorDocs(pid: string): Promise<PriorDoc[]> {
  if (!SYNC) return [];
  return (await readManifest(pid))?.docs ?? [];
}

/** 받아 둔 쪽 그림(없으면 null) */
export async function priorPageBlob(pid: string, page: PriorDocPage): Promise<Blob | null> {
  if (!canCache()) return null;
  try {
    const r = await (await caches.open(CACHE)).match(pageKey(pid, page.id, page.sha256));
    if (!r) return null;
    const b = await r.blob();
    return b.type === page.mime ? b : new Blob([b], { type: page.mime });
  } catch {
    return null;
  }
}

/** 지운 점검 — 받던 중이면 더 쓰지 않는다 */
const forgotten = new Set<string>();

/**
 * 점검을 이 휴대폰에서 지울 때. 받는 중이어도 기다리지 않는다(느린 연결에서 지우기가 몇 분 멈추지 않게, 2차 검토) —
 * 받던 것은 더 쓰지 않고, 끝나면 한 번 더 지운다.
 */
export async function forgetPriorDocs(pid: string): Promise<void> {
  if (!canCache()) return;
  forgotten.add(pid);
  const running = inflight.get(pid);
  if (running) void running.then(() => wipe(pid));
  await wipe(pid);
}

async function wipe(pid: string): Promise<void> {
  try {
    const c = await caches.open(CACHE);
    const pre = base(pid);
    for (const req of await c.keys()) if (req.url.startsWith(pre)) await c.delete(req);
  } catch {
    // 지우지 못해도 점검 지우기는 이어 간다
  }
}

const inflight = new Map<string, Promise<void>>();

/** 지난번 지적이 있는 점검만 받는다(올리기 엔진·서버에서 받기 — 현장 화면을 아직 안 열어도 Wi-Fi 에서 미리) */
export async function refreshPriorDocsIfAny(pid: string, maxAgeMs: number): Promise<void> {
  try {
    if ((await localPrior(pid))?.items.length) await refreshPriorDocs(pid, maxAgeMs);
  } catch {
    // 받아 둔 것은 그대로
  }
}

/**
 * 서버에 물어 받아 둔다. 마지막으로 물은 지 maxAgeMs 안이면 묻지 않는다.
 * 그림은 새로 생긴·바뀐 쪽만 받는다(이미 받은 쪽은 해시로 알아봄). 사무실에서 지운(휴지통) 자료는 이 기기에서도 뺀다.
 */
export function refreshPriorDocs(pid: string, maxAgeMs: number): Promise<void> {
  if (!SYNC || !canCache() || !isId(pid) || !isLoggedIn() || (typeof navigator !== 'undefined' && navigator.onLine === false)) return Promise.resolve();
  const running = inflight.get(pid);
  if (running) return running;
  forgotten.delete(pid);
  const gone = () => {
    if (forgotten.has(pid)) throw new Error('forgotten');
  };
  const p = (async () => {
    const server = serverKey();
    const old = await readManifest(pid);
    const now = Date.now();
    if (old && old.checkedAt && now - old.checkedAt < maxAgeMs && now >= old.checkedAt) return;
    if (old && maxAgeMs > 0 && old.retryAfter && now < old.retryAfter && old.retryAfter - now <= RETRY_MS) return;
    const { view } = await api.get(pid);
    const docs: PriorDoc[] = [];
    for (const d of Array.isArray(view?.docs) ? view.docs : []) {
      const code = d && typeof d.title === 'string' ? priorDocCode(d.title) : null;
      if (!code || !isId(d.id) || !Array.isArray(d.pages)) continue;
      const pages = d.pages
        .filter((pg) => pg && pg.uploaded && isId(pg.id) && PAGE_MIMES.has(pg.mime) && typeof pg.sha256 === 'string' && pg.size > 0 && pg.size <= PAGE_MAX_BYTES)
        .map((pg) => ({ id: pg.id, sha256: pg.sha256, mime: pg.mime, width: pg.width, height: pg.height, size: pg.size }));
      if (pages.length) docs.push({ id: d.id, title: d.title, code, pages });
    }
    const c = await caches.open(CACHE);
    const have = async (pg: PriorDocPage) => !!(await c.match(pageKey(pid, pg.id, pg.sha256)));
    const missing: PriorDocPage[] = [];
    for (const d of docs) for (const pg of d.pages) if (!(await have(pg))) missing.push(pg);
    let total = 0;
    let incomplete = false;
    for (let i = 0; i < missing.length; i += 100) {
      const chunk = missing.slice(i, i + 100);
      const { urls } = await api.urls(
        pid,
        chunk.map((pg) => ({ kind: 'page' as const, id: pg.id })),
      );
      const urlOf = new Map((Array.isArray(urls) ? urls : []).filter((u) => u && u.kind === 'page').map((u) => [u.id, u.url]));
      for (const pg of chunk) {
        const url = urlOf.get(pg.id);
        if (!url || total > TOTAL_MAX_BYTES) {
          incomplete = true;
          continue;
        }
        try {
          const raw = await fetchFile(url, fileTimeoutMs(pg.size));
          if ((await sha256Hex(raw)) !== pg.sha256) {
            incomplete = true;
            continue;
          }
          total += raw.size;
          gone();
          await c.put(pageKey(pid, pg.id, pg.sha256), new Response(raw, { headers: { 'content-type': pg.mime } }));
        } catch (e) {
          if (forgotten.has(pid)) throw e;
          incomplete = true;
        }
      }
    }
    // 쪽 그림이 이 기기에 다 있는 자료만 보여 준다
    const ready: PriorDoc[] = [];
    for (const d of docs) {
      let all = true;
      for (const pg of d.pages) if (!(await have(pg))) all = false;
      if (all) ready.push(d);
    }
    // 받다 말았으면(약한 신호) 지우지 않는다: 전에 보이던 자료 중 같은 번호의 새 자료를 아직 다 못 받은 것은 그대로 보인다
    // (사무실에서 바꿔 올린 자료를 지하에서 못 받아 아무것도 안 보이는 일이 없게). 다 받은 다음 번에 정리한다.
    let shown = ready;
    if (incomplete && old) {
      const ids = new Set(ready.map((d) => d.id));
      const codes = new Set(ready.map((d) => d.code));
      shown = [...ready, ...old.docs.filter((d) => !ids.has(d.id) && !codes.has(d.code))];
    }
    const next: Manifest = { server, checkedAt: incomplete ? 0 : now, ...(incomplete ? { retryAfter: now + RETRY_MS } : {}), docs: shown };
    gone();
    await c.put(manifestKey(pid), new Response(JSON.stringify(next), { headers: { 'content-type': 'application/json' } }));
    if (!incomplete) {
      // 더는 없는 쪽 그림은 지운다(사무실에서 지운 자료)
      const keep = new Set(ready.flatMap((d) => d.pages.map((pg) => pageKey(pid, pg.id, pg.sha256))));
      const pre = `${base(pid)}page/`;
      for (const req of await c.keys()) if (req.url.startsWith(pre) && !keep.has(req.url)) await c.delete(req);
    }
    if (JSON.stringify(shown) !== JSON.stringify(old?.docs ?? [])) listeners.forEach((f) => f());
  })()
    .catch(() => {})
    .finally(() => inflight.delete(pid));
  inflight.set(pid, p);
  return p;
}
