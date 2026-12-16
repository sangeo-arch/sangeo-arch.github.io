/**
 * 「서버가 확인한 파일」 기록 — 현장 기록 저장소(theboda-inspection)와 따로 둔다(그쪽 판 번호를 올리지 않게).
 * 화면 숫자와 「이미 올린 파일 건너뛰기」 용일 뿐이다. 휴대폰에서 지우기 전에는 언제나 서버에 다시 묻는다.
 * 서버 주소마다 따로(dev 서버에 올린 것을 prod 에 올렸다고 보지 않게), 점검 지울 때 같이 지운다.
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { FileKind, PriorList } from '../../shared/sync-model';
import { clearLeave } from '../leaveCheck';

export interface VerifiedFile {
  /** `${server}|${pid}|${kind}|${id}` */
  key: string;
  /** `${server}|${pid}` */
  sp: string;
  kind: FileKind;
  id: string;
  size: number;
  /** 알면(올리면서 확인한 것) */
  sha256?: string;
  at: number;
}

/** 파일 해시 기억(원본은 안 바뀌므로 한 번만 계산. 도면은 updatedAt 마다) — 서버와 상관없음 */
export interface HashMemo {
  /** `${pid}|${kind}|${id}` */
  key: string;
  pid: string;
  /** 같은 파일인지 판단: 크기(+ 도면은 updatedAt) */
  stamp: string;
  sha256: string;
}

export interface SyncState {
  /** `${server}|${pid}` */
  key: string;
  /** 서버가 받은 기록 = 이 점검 updatedAt 까지(모두 성공한 보내기 기준) */
  fieldSyncedAt: number;
  /** 사무실 화면에서 적은 「지난번 지적」(서버에서 받아 둔 것 — 인터넷 없는 곳에서도 보이게, 2026-12-11) */
  prior?: PriorList | null;
  /** 지난번 지적을 마지막으로 서버에 물어본 때(이 기기 시각) */
  priorCheckedAt?: number;
}

interface SyncDB extends DBSchema {
  verified: { key: string; value: VerifiedFile; indexes: { sp: string } };
  hashes: { key: string; value: HashMemo; indexes: { pid: string } };
  state: { key: string; value: SyncState };
}

export const SYNC_DB_NAME = 'inspection-sync';
let dbp: Promise<IDBPDatabase<SyncDB>> | null = null;

function db(): Promise<IDBPDatabase<SyncDB>> {
  dbp ??= openDB<SyncDB>(SYNC_DB_NAME, 1, {
    upgrade(d, old) {
      if (old >= 1) return;
      d.createObjectStore('verified', { keyPath: 'key' }).createIndex('sp', 'sp');
      d.createObjectStore('hashes', { keyPath: 'key' }).createIndex('pid', 'pid');
      d.createObjectStore('state', { keyPath: 'key' });
    },
    blocking() {
      dbp?.then((x) => x.close());
      dbp = null;
    },
    terminated() {
      dbp = null;
    },
  });
  const p = dbp;
  p.catch(() => {
    if (dbp === p) dbp = null;
  });
  return p;
}

/** 시험에서 새로 열 때 */
export function resetSyncDb(): void {
  dbp?.then((x) => x.close());
  dbp = null;
}

const sp = (server: string, pid: string) => `${server}|${pid}`;
const vkey = (server: string, pid: string, kind: FileKind, id: string) => `${server}|${pid}|${kind}|${id}`;

export async function verifiedFiles(server: string, pid: string): Promise<Map<string, VerifiedFile>> {
  const all = await (await db()).getAllFromIndex('verified', 'sp', sp(server, pid));
  return new Map(all.map((v) => [`${v.kind}|${v.id}`, v]));
}

export async function markVerified(server: string, pid: string, files: { kind: FileKind; id: string; size: number; sha256?: string }[]): Promise<void> {
  if (!files.length) return;
  const tx = (await db()).transaction('verified', 'readwrite');
  const at = Date.now();
  for (const f of files) await tx.store.put({ key: vkey(server, pid, f.kind, f.id), sp: sp(server, pid), kind: f.kind, id: f.id, size: f.size, ...(f.sha256 ? { sha256: f.sha256 } : {}), at });
  await tx.done;
}

export async function unmarkVerified(server: string, pid: string, files: { kind: FileKind; id: string }[]): Promise<void> {
  if (!files.length) return;
  const tx = (await db()).transaction('verified', 'readwrite');
  for (const f of files) await tx.store.delete(vkey(server, pid, f.kind, f.id));
  await tx.done;
}

export async function getHashes(pid: string): Promise<Map<string, HashMemo>> {
  const all = await (await db()).getAllFromIndex('hashes', 'pid', pid);
  return new Map(all.map((h) => [h.key, h]));
}

export async function putHash(h: HashMemo): Promise<void> {
  await (await db()).put('hashes', h);
}

export async function getState(server: string, pid: string): Promise<SyncState | undefined> {
  return (await db()).get('state', sp(server, pid));
}

/** 서버가 받은 기록 값은 커지기만 한다 */
export async function setFieldSynced(server: string, pid: string, at: number): Promise<void> {
  const tx = (await db()).transaction('state', 'readwrite');
  const key = sp(server, pid);
  const cur = await tx.store.get(key);
  // 다른 칸(지난번 지적)은 그대로 두고 이 값만 바꾼다
  if (!cur || cur.fieldSyncedAt < at) await tx.store.put({ ...cur, key, fieldSyncedAt: at });
  await tx.done;
}

/** 서버에서 받은 지난번 지적을 둔다(null = 서버에 목록 없음 → 지움). 서버에 올린 기록 값은 그대로 */
export async function setPrior(server: string, pid: string, prior: PriorList | null, checkedAt: number): Promise<void> {
  const tx = (await db()).transaction('state', 'readwrite');
  const key = sp(server, pid);
  const cur = await tx.store.get(key);
  await tx.store.put({ fieldSyncedAt: -1, ...cur, key, prior, priorCheckedAt: checkedAt });
  await tx.done;
}

/** 물어본 때만 적는다(서버가 예전 판이라 경로가 없을 때 — 받아 둔 목록은 그대로) */
export async function markPriorChecked(server: string, pid: string, checkedAt: number): Promise<void> {
  const tx = (await db()).transaction('state', 'readwrite');
  const key = sp(server, pid);
  const cur = await tx.store.get(key);
  await tx.store.put({ fieldSyncedAt: -1, ...cur, key, priorCheckedAt: checkedAt });
  await tx.done;
}

/** 점검을 이 휴대폰에서 지울 때 — 모든 서버 주소의 기록을 같이 지운다 */
export async function forgetProject(pid: string): Promise<void> {
  clearLeave(pid);
  const d = await db();
  const tx = d.transaction(['verified', 'hashes', 'state'], 'readwrite');
  for await (const c of tx.objectStore('verified').iterate()) if (c.value.sp.endsWith(`|${pid}`)) await c.delete();
  for (const k of await tx.objectStore('hashes').index('pid').getAllKeys(pid)) await tx.objectStore('hashes').delete(k);
  for await (const c of tx.objectStore('state').iterate()) if (c.value.key.endsWith(`|${pid}`)) await c.delete();
  await tx.done;
}
