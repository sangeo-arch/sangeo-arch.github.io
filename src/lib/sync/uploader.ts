/**
 * 저절로 올리기(H2) · 올라간 수(H3) · 이 휴대폰에서만 지우기(H4).
 * 조건: 서버 설정 있음 + 들어가 있음 + 모바일 데이터가 아님(안드로이드 크롬이 cellular 라고 알려 줄 때만 안 올림).
 * 순서: 현장 기록 보내기(200개씩) → 서버가 없다고 한 파일을 한 장씩(동시 2장): 해시 → upload-url → PUT → done
 *       → 서버 확인 뒤에야 「올라감」 → 기록 한 번 더 보내 서버 숫자 맞춤.
 * 따로 대기열은 없다: 남은 것 = 휴대폰의 실제 파일 중 확인 기록에 없는 것.
 */
import { FIELD_BATCH, type FieldRequest, type FieldResponse, type FileKind, type WireFile, type WireProject } from '../../shared/sync-model';
import { deleteProject, listProjects, listTombstones, loadProjectData, onDbChange } from '../db';
import type { ProjectData, Tombstone } from '../types';
import { api, putFile, type UploadTicket } from './api';
import { accessToken, isLoggedIn, onAuthChange } from './auth';
import { SYNC, serverKey } from './config';
import { getHashes, hashOf, isVerified, knownHash, localFiles, sendable, type LocalFile } from './files';
import { AuthError, NetError, StatusError } from './http';
import { forgetProject, getState, markVerified, setFieldSynced, unmarkVerified, verifiedFiles } from './localdb';
import { forgetPriorDocs, refreshPriorDocsIfAny } from './priorDocs';
import { refreshPrior } from './prior';

/** 서버와 말하는 부분(시험에서 바꿔 끼움) */
export interface SyncClient {
  putField(pid: string, body: FieldRequest): Promise<FieldResponse>;
  uploadUrl(pid: string, f: { kind: FileKind; id: string; sha256: string; size: number; mime: string }): Promise<UploadTicket>;
  done(pid: string, f: { kind: FileKind; id: string; sha256: string; size: number }): Promise<unknown>;
  putFile(url: string, headers: Record<string, string>, blob: Blob): Promise<void>;
}

export const httpClient: SyncClient = {
  putField: (pid, body) => api.putField(pid, body),
  uploadUrl: (pid, f) => api.uploadUrl(pid, f),
  done: (pid, f) => api.done(pid, f),
  putFile,
};

// ── 서버로 보낼 모양 ──────────────────────────────────────
function wireProject(d: ProjectData): WireProject {
  const p = d.project;
  return { id: p.id, name: p.name, date: p.date, createdAt: p.createdAt, updatedAt: p.updatedAt, metaUpdatedAt: p.metaUpdatedAt ?? p.createdAt };
}

type Part = Exclude<keyof FieldRequest, 'project' | 'verify'>;

function wireItems(d: ProjectData, tombs: Tombstone[], sheetSha: Map<string, string>, files: WireFile[]): [Part, unknown][] {
  const out: [Part, unknown][] = [];
  for (const s of d.sheets) {
    const kind = s.kind === 'noplan' ? 'noplan' : 'plan';
    const sha = sheetSha.get(s.id);
    // 그림을 읽지 못해 해시가 없는 도면 기록은 보내지 않는다(서버의 「지금 도면」을 지우지 않게) — 「기록 남음」으로 남음
    if (kind === 'plan' && !sha) continue;
    out.push(['sheets', { id: s.id, name: s.name, order: s.order, kind, mime: s.mime, width: s.width, height: s.height, ...(sha ? { sha256: sha } : {}), createdAt: s.createdAt, updatedAt: s.updatedAt }]);
  }
  for (const p of d.pins)
    out.push(['pins', { id: p.id, sheetId: p.sheetId, number: p.number, x: p.x, y: p.y, location: p.location, memo: p.memo, parts: p.parts, place: p.place, method: p.method, reason: p.reason, measures: p.measures, ...(p.prior ? { prior: p.prior } : {}), createdAt: p.createdAt, updatedAt: p.updatedAt }]);
  for (const p of d.photos) out.push(['photos', { id: p.id, pinId: p.pinId, mime: p.mime, origName: p.origName, size: p.blob.size, takenAt: p.takenAt, createdAt: p.createdAt, updatedAt: p.updatedAt ?? p.createdAt }]);
  for (const a of d.audios) out.push(['audios', { id: a.id, pinId: a.pinId, mime: a.mime, durationMs: a.durationMs, createdAt: a.createdAt }]);
  for (const t of tombs) out.push(['tombstones', { id: t.id, kind: t.kind, deletedAt: t.deletedAt }]);
  for (const f of files) out.push(['files', f]);
  return out;
}

function batches(project: WireProject, items: [Part, unknown][], verify: boolean): FieldRequest[] {
  const out: FieldRequest[] = [];
  for (let i = 0; i === 0 || i < items.length; i += FIELD_BATCH) {
    const req: FieldRequest = { project, sheets: [], pins: [], photos: [], audios: [], tombstones: [], files: [], ...(verify ? { verify: true } : {}) };
    for (const [k, v] of items.slice(i, i + FIELD_BATCH)) (req[k] as unknown[]).push(v);
    out.push(req);
  }
  return out;
}

const fkey = (f: { kind: FileKind; id: string }) => `${f.kind}|${f.id}`;

// ── 점검 하나 올리기 ──────────────────────────────────────
export interface SyncOptions {
  /** 「이 휴대폰에서만 지우기」 전: 서버가 파일을 실제로 다시 열어 본다(기억과 상관없이 모든 파일) */
  verify?: boolean;
  /** 파일을 올려도 되는가(와이파이가 끊기면 false) — 파일 한 장마다 묻는다 */
  canUpload?(): boolean;
  /** 실제로 파일을 올리기 시작할 때(화면 켜 두기) */
  onUploading?(): void;
  /** 파일 하나가 확인될 때마다 */
  onProgress?(): void;
}

export interface SyncResult {
  /** 시작할 때 읽은 점검 updatedAt(보낸 기록이 이 시각까지를 담는다) */
  startedAt: number;
  /** 서버가 없다고 한 파일 수(이번에 올리기 전) */
  missing: number;
  /** 서버가 받지 않았거나(모양 틀림) 잘라서 받은(글자 길이) 항목 수, 보내지 못한 도면 기록 수 — 0 이 아니면 「모두 올라갔어요」가 안 뜬다 */
  dropped: number;
  /** 휴대폰에 있지만 아직 확인 안 된 파일 수(이번에 올린 뒤) */
  left: number;
  /** 보낼 수 없는 파일(0바이트·상한 넘음) 수 */
  unsendable: number;
  uploaded: number;
  /** 네트워크를 쓰지 않음(이미 모두 올라가 있었음) */
  skipped: boolean;
}

export async function syncProject(pid: string, client: SyncClient, opts: SyncOptions = {}): Promise<SyncResult | null> {
  const d = await loadProjectData(pid);
  if (!d) return null;
  const startedAt = d.project.updatedAt;
  const server = serverKey();
  const memo = await getHashes(pid);
  const files = localFiles(d);
  // 도면은 기록(층)에 지금 그림의 해시를 같이 보낸다 → 먼저 구한다(몇 장 안 됨)
  const sheetSha = new Map<string, string>();
  for (const f of files) {
    if (f.kind !== 'sheet') continue;
    const sha = await hashOf(memo, pid, f);
    if (sha) sheetSha.set(f.id, sha);
  }
  let verified = await verifiedFiles(server, pid);
  const state = await getState(server, pid);
  const unsendable = files.filter((f) => !sendable(f)).length;
  const notVerified = () => files.filter((f) => !isVerified(verified, memo, pid, f));
  // 보낼 수 없는 파일 때문에 매번 기록 전체를 다시 보내지 않게, 건너뛰기 판단에서는 뺀다
  if (!opts.verify && (state?.fieldSyncedAt ?? -1) >= startedAt && notVerified().filter(sendable).length === 0)
    return { startedAt, missing: 0, dropped: 0, left: 0, unsendable, uploaded: 0, skipped: true };

  // 1) 현장 기록 + 파일 목록. 평소엔 이미 확인된 파일은 목록에서 뺀다(서버는 지우지 않으므로). 확인할 땐 전부.
  const toList = files.filter((f) => sendable(f) && (opts.verify || !isVerified(verified, memo, pid, f)));
  const wireFiles: WireFile[] = toList.map((f) => {
    const sha = f.kind === 'sheet' ? sheetSha.get(f.id) : knownHash(memo, pid, f);
    return { kind: f.kind, id: f.id, size: f.size, mime: f.mime, ...(sha ? { sha256: sha } : {}) };
  });
  const tombs = await listTombstones(pid);
  const project = wireProject(d);
  const missing = new Set<string>();
  let dropped = d.sheets.filter((s) => s.kind !== 'noplan' && !sheetSha.has(s.id)).length;
  for (const req of batches(project, wireItems(d, tombs, sheetSha, wireFiles), !!opts.verify)) {
    const r = await client.putField(pid, req);
    dropped += r.dropped + (r.altered ?? 0);
    // 「지난번 지적」 칸을 모르는 예전 서버는 그 칸을 조용히 버린다 → 받은 것으로 치지 않는다(서버를 새로 올린 뒤 다시 보냄)
    if (!r.priorOk) dropped += (req.pins as { prior?: unknown }[]).filter((p) => p.prior).length;
    for (const m of r.missing) missing.add(fkey(m));
  }
  // 서버가 가졌다고 한 파일은 기억, 없다고 한 파일은 기억에서 뺀다(서버에서 사라진 것도 다시 올리게)
  await markVerified(
    server,
    pid,
    toList.filter((f) => !missing.has(fkey(f))).map((f) => ({ kind: f.kind, id: f.id, size: f.size, sha256: f.kind === 'sheet' ? sheetSha.get(f.id) : knownHash(memo, pid, f) })),
  );
  await unmarkVerified(server, pid, toList.filter((f) => missing.has(fkey(f))));
  // 모양이 틀려 빠진 항목이 있으면 「서버가 받은 기록」을 올리지 않는다(못 지우는 쪽으로 안전하게)
  if (dropped === 0) await setFieldSynced(server, pid, startedAt);
  verified = await verifiedFiles(server, pid);

  // 2) 없는 파일을 한 장씩(동시 2장)
  const queue = toList.filter((f) => missing.has(fkey(f)));
  let uploaded = 0;
  if (queue.length) {
    let next = 0;
    let failure: unknown = null;
    // 한 장이 안 돼도 나머지는 계속 올린다. 로그인이 풀렸거나 연달아 3장 실패(연결 끊김 등)면 멈춘다
    let streak = 0;
    let stop = false;
    const worker = async () => {
      while (!stop && next < queue.length) {
        if (opts.canUpload && !opts.canUpload()) return;
        const f = queue[next++];
        try {
          if (await uploadOne(pid, f, memo, client, opts)) {
            uploaded++;
            opts.onProgress?.();
          }
          streak = 0;
        } catch (e) {
          failure ??= e;
          streak++;
          if (e instanceof AuthError || streak >= 3) stop = true;
        }
      }
    };
    await Promise.all([worker(), worker()]);
    // 올린 것이 있으면 서버의 숫자를 맞춘다(기록만 다시 — 파일 목록 없이)
    if (uploaded > 0) {
      try {
        await client.putField(pid, { project, sheets: [], pins: [], photos: [], audios: [], tombstones: [], files: [] });
      } catch (e) {
        failure ??= e;
      }
    }
    if (failure !== null) throw failure;
    verified = await verifiedFiles(server, pid);
  }
  return { startedAt, missing: missing.size, dropped, left: notVerified().length, unsendable, uploaded, skipped: false };
}

/** 파일 하나: 해시 → 주소 → PUT → 서버 확인 → 기억. 읽지 못하는 파일은 건너뛴다(「남음」에 남음) */
async function uploadOne(pid: string, f: LocalFile, memo: Awaited<ReturnType<typeof getHashes>>, client: SyncClient, opts: SyncOptions): Promise<boolean> {
  const sha256 = await hashOf(memo, pid, f);
  if (!sha256) return false;
  const t = await client.uploadUrl(pid, { kind: f.kind, id: f.id, sha256, size: f.size, mime: f.mime });
  if (!t.done) {
    if (!t.url || !t.headers) throw new StatusError(502, 'bad-ticket');
    opts.onUploading?.();
    await client.putFile(t.url, t.headers, f.blob);
    await client.done(pid, { kind: f.kind, id: f.id, sha256, size: f.size });
  }
  await markVerified(serverKey(), pid, [{ kind: f.kind, id: f.id, size: f.size, sha256 }]);
  return true;
}

// ── 올라간 수(H3) ────────────────────────────────────────
export interface SyncSummary {
  photos: number;
  photosUp: number;
  /** 확인 안 된 파일 수(사진 포함) */
  filesLeft: number;
  /** 서버가 받은 기록 ≥ 지금 점검 updatedAt */
  recordsUp: boolean;
  /** 「모두 올라갔어요」 */
  allUp: boolean;
}

export async function projectSyncSummary(pid: string): Promise<SyncSummary | null> {
  const d = await loadProjectData(pid);
  if (!d) return null;
  const server = serverKey();
  const [verified, memo, state] = await Promise.all([verifiedFiles(server, pid), getHashes(pid), getState(server, pid)]);
  const files = localFiles(d);
  const left = files.filter((f) => !isVerified(verified, memo, pid, f));
  const photos = files.filter((f) => f.kind === 'photo');
  const photosUp = photos.filter((f) => isVerified(verified, memo, pid, f)).length;
  const recordsUp = (state?.fieldSyncedAt ?? -1) >= d.project.updatedAt;
  return { photos: photos.length, photosUp, filesLeft: left.length, recordsUp, allUp: recordsUp && left.length === 0 };
}

/** 점검 줄에 보일 한 줄 */
export function summaryLine(s: SyncSummary): string {
  if (s.allUp) return '모두 올라갔어요';
  if (!s.photos) return s.filesLeft ? `아직 안 올라간 파일 ${s.filesLeft}개` : '메모·위치가 아직 안 올라감';
  const head = `사진 ${s.photos}장 중 ${s.photosUp}장 올라감`;
  if (s.photosUp < s.photos) return head;
  const others = s.filesLeft - (s.photos - s.photosUp);
  if (others > 0) return `${head} · 남은 파일 ${others}개`;
  // 「기록 남음」은 뜻을 알기 어려웠다(2026-12-19 60대 재검토)
  return `${head} · 메모·위치가 아직 안 올라감`;
}

// ── 이 휴대폰에서만 지우기(H4) ──────────────────────────────
export type PhoneDeleteResult =
  | { deleted: true }
  | { deleted: false; reason: 'missing'; count: number }
  | { deleted: false; reason: 'changed' | 'left' | 'offline' | 'logged-out' };

/**
 * 서버에 다시 물어(서버가 파일을 실제로 열어 봄) 빠진 파일이 0 일 때만 이 휴대폰에서 지운다. 서버 자료는 그대로.
 * 빠진 게 있으면 지우지 않고 그것부터 올린다(와이파이일 때).
 */
export async function deleteFromPhoneOnly(pid: string, client: SyncClient = httpClient): Promise<PhoneDeleteResult> {
  return exclusive(async () => {
    let r: SyncResult | null;
    try {
      r = await syncProject(pid, client, { verify: true, canUpload: () => canUpload(), onUploading: holdScreen });
    } catch (e) {
      if (e instanceof AuthError) return { deleted: false, reason: 'logged-out' };
      return { deleted: false, reason: 'offline' };
    } finally {
      releaseScreen();
      emitSoon();
    }
    if (!r) return { deleted: true };
    if (r.missing > 0) return { deleted: false, reason: 'missing', count: r.missing };
    if (r.dropped > 0 || r.unsendable > 0 || r.left > 0) return { deleted: false, reason: 'left' };
    // 확인하는 사이에 새 기록·사진이 생겼으면 지우지 않는다(확인과 지우기를 한 거래로 — 다른 탭에서 고쳐도)
    if (!(await deleteProject(pid, { ifUpdatedAt: r.startedAt }))) return { deleted: false, reason: 'changed' };
    await forgetProject(pid);
    await forgetPriorDocs(pid);
    return { deleted: true };
  });
}

// ── 엔진: 언제 올릴지 ────────────────────────────────────
interface NetInfo extends EventTarget {
  type?: string;
}
const conn = (): NetInfo | undefined => (typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { connection?: NetInfo }).connection);

export function canUpload(): boolean {
  if (!SYNC || !isLoggedIn()) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  // 모바일 데이터라고 알려 줄 때만 안 올린다(모르는 브라우저에서 영영 멈추지 않게)
  return conn()?.type !== 'cellular';
}

const RETRY_MS = [30_000, 120_000, 600_000];
let started = false;
let running = false;
let again = false;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let failures = 0;
/** 서버가 받지 않는 점검(API 4xx) — 그 점검이 바뀌거나 연결·화면이 바뀔 때까지 건너뛴다 */
const skipped = new Map<string, number>();
/** 최근에 실패한 점검 → 다음엔 맨 뒤로(파일 하나가 막혀도 다른 점검은 올라가게) */
const failedAt = new Map<string, number>();

// 엔진과 「이 휴대폰에서만 지우기」가 같이 돌지 않게
let chain: Promise<unknown> = Promise.resolve();
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const p = chain.then(fn, fn);
  chain = p.catch(() => {});
  return p;
}

// 화면 켜 두기 — 실제로 보내는 동안만
let wake: WakeLockSentinel | null = null;
function holdScreen() {
  if (typeof document === 'undefined' || document.visibilityState !== 'visible') return;
  if (wake && !wake.released) return;
  const wl = (navigator as Navigator & { wakeLock?: WakeLock }).wakeLock;
  wl?.request('screen').then(
    (s) => {
      wake = s;
      if (!running) releaseScreen();
    },
    () => {},
  );
}
function releaseScreen() {
  const w = wake;
  wake = null;
  w?.release().catch(() => {});
}

// 화면 갱신 알림(너무 자주 다시 그리지 않게 묶어서)
const listeners = new Set<() => void>();
export function onSyncChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
let emitTimer: ReturnType<typeof setTimeout> | undefined;
function emitSoon() {
  if (emitTimer) return;
  emitTimer = setTimeout(() => {
    emitTimer = undefined;
    listeners.forEach((f) => f());
  }, 700);
}

/** 앱을 열 때 한 번 부른다. 서버 설정이 없으면 아무것도 안 한다 */
export function startSync(): void {
  if (started || !SYNC || typeof window === 'undefined') return;
  started = true;
  window.addEventListener('online', () => kick(true));
  conn()?.addEventListener?.('change', () => kick(true));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') kick(true);
  });
  // 사진 저장 직후 등: 입력이 잠시 멈추면
  let t: ReturnType<typeof setTimeout> | undefined;
  onDbChange(() => {
    clearTimeout(t);
    t = setTimeout(() => kick(false), 1500);
  });
  onAuthChange((inn) => {
    emitSoon();
    if (inn) kick(true);
  });
  // 앱을 열 때 로그인이 살아 있는지 한 번 확인(데스크톱에서 「모든 기기 로그아웃」 했으면 「들어가기」가 바로 보이게).
  // 인터넷이 없으면 그냥 넘어간다(기록은 로그인 없이도 됨).
  if (isLoggedIn() && navigator.onLine !== false) accessToken().catch(() => {});
  kick(true);
}

/** 올리기를 시작한다. fresh = 연결·화면·로그인이 바뀜(기다리던 재시도를 앞당김) */
export function kick(fresh: boolean): void {
  if (fresh) {
    failures = 0;
    skipped.clear();
    clearTimeout(retryTimer);
    retryTimer = undefined;
  } else if (retryTimer) return;
  if (running) {
    again = true;
    return;
  }
  void runLoop();
}

async function runLoop() {
  running = true;
  try {
    do {
      again = false;
      if (!canUpload()) break;
      await exclusive(runAll);
      failures = 0;
    } while (again);
  } catch (e) {
    if (!(e instanceof AuthError)) {
      // 잠깐 오류: 30초 · 2분 · 10분 뒤 다시
      const ms = RETRY_MS[Math.min(failures, RETRY_MS.length - 1)];
      failures++;
      retryTimer = setTimeout(() => {
        retryTimer = undefined;
        kick(false);
      }, ms);
    }
  } finally {
    running = false;
    releaseScreen();
    emitSoon();
  }
}

async function runAll() {
  // 최근에 고친 점검부터. 방금 실패한 점검은 뒤로
  const ps = (await listProjects()).sort((a, b) => (failedAt.get(a.id) ?? 0) - (failedAt.get(b.id) ?? 0) || b.updatedAt - a.updatedAt);
  let firstError: unknown = null;
  for (const p of ps) {
    if (!canUpload()) break;
    if (skipped.get(p.id) === p.updatedAt) continue;
    try {
      await syncProject(p.id, httpClient, { canUpload, onUploading: holdScreen, onProgress: emitSoon });
      skipped.delete(p.id);
      failedAt.delete(p.id);
      // 사무실 화면에서 적은 지난번 지적도 받아 둔다(10분에 한 번까지, 오류는 무시). 기다리지 않는다 —
      // 느린 연결에서 다음 점검의 사진 올리기가 밀리지 않게(같은 점검은 동시에 두 번 묻지 않음, 2026-12-11 2차 검토)
      void refreshPrior(p.id, 10 * 60_000).then(() => refreshPriorDocsIfAny(p.id, 10 * 60_000));
    } catch (e) {
      if (e instanceof AuthError) throw e;
      // 이 점검만 서버가 받지 않음(모양 틀림 등) → 바뀔 때까지 건너뛰고 다른 점검은 계속
      if (e instanceof StatusError && e.status >= 400 && e.status < 500 && ![401, 408, 409, 429].includes(e.status)) {
        skipped.set(p.id, p.updatedAt);
        continue;
      }
      // 그 밖의 오류도 다른 점검은 계속 올리고, 끝나고 잠시 뒤 다시(인터넷이 끊겼으면 바로 멈춤)
      failedAt.set(p.id, Date.now());
      firstError ??= e;
      if (e instanceof NetError && typeof navigator !== 'undefined' && navigator.onLine === false) break;
    }
    emitSoon();
  }
  if (firstError !== null) throw firstError;
}

/** 시험용: 엔진 상태 */
export const _engine = { isRunning: () => running, hasRetry: () => !!retryTimer };
