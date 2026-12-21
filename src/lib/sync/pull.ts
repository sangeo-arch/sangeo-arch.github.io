/**
 * 휴대폰: 서버(사무실)에 있는 점검을 이 기기로 받기 — 2026-12-14 사장님 「여기서(사무실 화면) 업로드 하면 휴대폰은 점검이랑 촬영만」.
 * 받는 것: 점검 이름·점검일, 층(도면 그림·도면 없는 곳), 지난번 지적. **다른 기기의 기록·사진은 받지 않는다**(그 기기가 올린 것은 사무실 화면에서 합쳐 보임).
 * 이렇게 받은 점검은 같은 점검 번호라, 이 휴대폰에서 찍은 사진이 그 점검으로 모인다(zip 「점검 파일 열기」와 같은 결과).
 * - 도면은 서버가 확인한 원본을 받아, 그림으로 열리는지 보고 해시를 구한 뒤 **모두 받았을 때만 한 번에** 쓴다(반쯤 들어가지 않게).
 * - 받은 도면은 이 기기의 「서버가 확인한 파일」로 적어 둔다 → 다시 올리지 않는다.
 * - 층의 고친 시각은 점검을 만든 때로 둔다 → 이 휴대폰이 층 기록을 다시 보내도 서버(사무실) 쪽 이름·순서·그림이 이긴다.
 * - 받은 층은 이 기기에서 이름·순서·그림·지우기를 막는다(`Project.pulledAt`, SheetManager). 층 기록을 고치면 그 시각이 도면 시각이 되어
 *   사무실이 그사이 바꾼 도면을 옛 그림으로 되돌리기 때문(2026-12-14 검토 — `storedSheetOf` 가 plan.at = 층 updatedAt).
 * - 집 등록은 사무실 화면에서만 한다(2026-12-21) → 받은 뒤 사무실이 더 넣은 층·고친 이름은 `refreshFloors` 가 현장 화면을 열 때 들여온다.
 */
import { SHEET_MIMES, isId, type ProjectListItem, type ViewSheet } from '../../shared/sync-model';
import { emitChange, getDb } from '../db';
import { imageSize } from '../images';
import { isOfficeFloor } from '../officeRegister';
import type { Project, Sheet } from '../types';
import { api, fetchFile } from './api';
import { isLoggedIn } from './auth';
import { SYNC, serverKey } from './config';
import { hashKey, sha256Hex } from './files';
import { getState, markVerified, putHash } from './localdb';
import { refreshPrior } from './prior';
import { refreshPriorDocsIfAny } from './priorDocs';

/** 받을 수 없는 까닭(화면에 그대로 보여 줄 쉬운 말) */
export class PullError extends Error {}

/** 서버에 있는 점검 모두(휴대폰 첫 화면의 집 목록) */
export async function serverProjects(): Promise<ProjectListItem[]> {
  const { projects } = await api.list();
  return (Array.isArray(projects) ? projects : []).filter((p) => p && isId(p.id)).map((p) => ({ ...p, name: String(p.name ?? '') || '(이름 없음)', date: String(p.date ?? '') }));
}

/** 파일 앞 몇 바이트로 도면 그림 종류를 안다(저장소가 알려 준 종류보다 이것을 먼저 믿는다) */
export function sniffSheetMime(head: Uint8Array): string | null {
  if (head.length >= 8 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) return 'image/png';
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  if (head.length >= 12 && String.fromCharCode(...head.slice(0, 4)) === 'RIFF' && String.fromCharCode(...head.slice(8, 12)) === 'WEBP') return 'image/webp';
  return null;
}

export interface PullResult {
  projectId: string;
  name: string;
  /** 받은 층 수(도면 없는 곳 포함) */
  sheets: number;
  /** 그중 도면 그림이 있는 층 */
  plans: number;
}

/** 서버에서 받은 층을 이 기기 층으로(도면 없는 곳은 그림 없이) */
export function toLocalSheet(pid: string, s: Pick<ViewSheet, 'id' | 'name' | 'order' | 'kind'>, at: number, plan?: { blob: Blob; mime: string; width: number; height: number }): Sheet {
  const name = String(s.name ?? '').trim() || '층';
  const order = Number.isFinite(s.order) ? s.order : 0;
  if (!plan) return { id: s.id, projectId: pid, name, order, kind: 'noplan', blob: new Blob([]), mime: '', width: 0, height: 0, createdAt: at, updatedAt: at };
  return { id: s.id, projectId: pid, name, order, kind: 'plan', blob: plan.blob, mime: plan.mime, width: plan.width, height: plan.height, createdAt: at, updatedAt: at };
}

interface GotPlan {
  blob: Blob;
  mime: string;
  width: number;
  height: number;
  sha256: string;
}
/** 도면 그림을 모두 받아 확인한다(그림으로 열리는지·크기·해시). 하나라도 안 되면 오류 */
async function fetchPlans(pid: string, plans: readonly ViewSheet[], onProgress?: (done: number, total: number) => void): Promise<Map<string, GotPlan>> {
  const got = new Map<string, GotPlan>();
  if (!plans.length) return got;
  const urlOf = new Map<string, string | null>();
  const { urls } = await api.urls(
    pid,
    plans.map((s) => ({ kind: 'sheet' as const, id: s.id })),
  );
  for (const u of Array.isArray(urls) ? urls : []) if (u && u.kind === 'sheet') urlOf.set(u.id, u.url);
  onProgress?.(0, plans.length);
  for (const s of plans) {
    const url = urlOf.get(s.id);
    if (!url) throw new PullError(`「${s.name}」 도면을 서버에서 받을 수 없어요. 잠시 뒤 다시 받아 주세요.`);
    const raw = await fetchFile(url);
    const mime = sniffSheetMime(new Uint8Array(await raw.slice(0, 16).arrayBuffer())) ?? (SHEET_MIMES.has(raw.type) ? raw.type : null);
    if (!mime) throw new PullError(`「${s.name}」 도면이 그림 파일이 아니에요.`);
    const blob = raw.type === mime ? raw : new Blob([raw], { type: mime });
    let size: { width: number; height: number };
    try {
      size = await imageSize(blob);
    } catch {
      throw new PullError(`「${s.name}」 도면 그림을 열 수 없어요.`);
    }
    if (!(size.width > 0 && size.height > 0)) throw new PullError(`「${s.name}」 도면 그림을 열 수 없어요.`);
    got.set(s.id, { blob, mime, ...size, sha256: await sha256Hex(blob) });
    onProgress?.(got.size, plans.length);
  }
  return got;
}

/** 받은 도면은 서버가 이미 확인한 파일 — 다시 올리지 않게 적어 둔다(실패해도 올리기 엔진이 서버에 물어 같은 결과) */
async function rememberPlans(pid: string, got: ReadonlyMap<string, GotPlan>, stampAt: number): Promise<void> {
  try {
    const server = serverKey();
    for (const [id, g] of got) await putHash({ key: hashKey(pid, { kind: 'sheet', id }), pid, stamp: `${g.blob.size}@${stampAt}`, sha256: g.sha256 });
    await markVerified(
      server,
      pid,
      [...got].map(([id, g]) => ({ kind: 'sheet' as const, id, size: g.blob.size, sha256: g.sha256 })),
    );
  } catch {
    /* 올리기 엔진이 서버에 물어 확인한다 */
  }
}

/**
 * 점검 하나를 받는다. 이미 이 기기에 있으면 받지 않는다(이 기기 기록을 건드리지 않게).
 * onProgress(받은 도면 수, 전체 도면 수)
 */
export async function pullProject(pid: string, onProgress?: (done: number, total: number) => void): Promise<PullResult> {
  if (!SYNC) throw new PullError('서버 설정이 없는 앱이에요.');
  if (!isId(pid)) throw new PullError('점검 번호가 올바르지 않아요.');
  if ((await getDb().then((db) => db.get('projects', pid))) !== undefined) throw new PullError('이미 이 기기에 있는 점검이에요. 처음 화면 목록에서 열어 주세요.');

  const { view } = await api.get(pid);
  const sp = view?.project;
  if (!sp || sp.id !== pid) throw new PullError('서버에서 이 점검을 찾지 못했어요.');
  const sheets = (Array.isArray(view.sheets) ? view.sheets : []).filter((s) => s && isId(s.id) && (s.kind === 'plan' || s.kind === 'noplan'));
  // 도면을 아직 안 넣은 집도 받는다 — 현장에서 막히지 않게. 사무실이 나중에 넣은 도면은 refreshFloors 가 들여온다
  const plans = sheets.filter((s) => s.kind === 'plan');
  const notUp = plans.filter((s) => !s.uploaded);
  if (notUp.length)
    throw new PullError(`도면 ${notUp.length}장이 아직 서버에 다 올라가지 않았어요. 도면을 넣은 기기에서 「모두 올라갔어요」가 뜬 뒤 다시 받아 주세요.`);

  // 1) 도면을 모두 받아 확인한다(하나라도 안 되면 아무것도 쓰지 않음)
  const got = await fetchPlans(pid, plans, onProgress);

  // 2) 한 번에 쓴다
  const now = Date.now();
  // 서버 값 그대로(휴대폰 시계로 자르지 않음 — 서버 점검의 만든 때를 바꾸지 않게)
  const createdAt = Number.isFinite(sp.createdAt) && sp.createdAt > 0 ? sp.createdAt : now;
  const project: Project = {
    id: pid,
    name: String(sp.name ?? '').trim() || '이름 없는 점검',
    date: /^\d{4}-\d{2}-\d{2}$/.test(String(sp.date)) ? sp.date : new Date(createdAt).toISOString().slice(0, 10),
    createdAt,
    updatedAt: Number.isFinite(sp.updatedAt) && sp.updatedAt > 0 ? sp.updatedAt : createdAt,
    metaUpdatedAt: Number.isFinite(sp.metaUpdatedAt) && sp.metaUpdatedAt > 0 ? sp.metaUpdatedAt : createdAt,
    // 받은 층(만든 때 ≤ 이 값)은 이 기기에서 고치지 못하게(SheetManager)
    pulledAt: Math.max(now, createdAt),
  };
  const db = await getDb();
  const tx = db.transaction(['projects', 'sheets'], 'readwrite');
  if ((await tx.objectStore('projects').get(pid)) !== undefined) {
    tx.abort();
    await tx.done.catch(() => {});
    throw new PullError('이미 이 기기에 있는 점검이에요. 처음 화면 목록에서 열어 주세요.');
  }
  await tx.objectStore('projects').put(project);
  for (const s of sheets) await tx.objectStore('sheets').put(toLocalSheet(pid, s, createdAt, got.get(s.id)));
  await tx.done;

  await rememberPlans(pid, got, createdAt);
  emitChange(pid);
  // 지난번 지적(글 몇 줄) — 기다리지 않는다
  void refreshPrior(pid, 0).then(() => refreshPriorDocsIfAny(pid, 0));
  return { projectId: pid, name: project.name, sheets: sheets.length, plans: plans.length };
}

/** 마지막으로 물은 때(이 앱이 열려 있는 동안만) */
const floorsAskedAt = new Map<string, number>();
const floorsRunning = new Map<string, Promise<number>>();

/**
 * 이 휴대폰에 있는 집에 그 뒤 사무실이 더 넣은 층·고친 이름을 들여온다. 새로 들어온 층 수를 돌려준다.
 * - 새 층은 사무실 화면에서 넣은 것(`o-`)만 — 다른 휴대폰이 현장에서 더한 「외부」 같은 곳은 섞지 않는다.
 * - 도면을 모두 받아 확인한 뒤 한 거래로 쓴다. 이 휴대폰의 핀·사진과 이 휴대폰이 더한 층은 건드리지 않는다.
 * - 이름·순서는 받은 층(휴대폰에서 잠긴 층)은 늘, 이 휴대폰이 만든 층은 이 휴대폰의 기록이 모두 올라간 뒤에만 따라 고친다
 *   (아직 안 올라간 이 휴대폰의 이름을 덮지 않게 · 옛 이름을 나중에 다시 보내 사무실 이름을 되돌리지 않게).
 *   고친 시각은 그대로 둔다 → 이 휴대폰이 층 기록을 다시 보내도 사무실 쪽이 이긴다.
 * - 사무실이 뺀 층은 휴대폰에서 지우지 않는다(그 층에서 찍는 중일 수 있다).
 * 오류는 밖으로 내지 않는다(인터넷이 없으면 그대로 쓴다).
 */
export function refreshFloors(pid: string, maxAgeMs: number): Promise<number> {
  if (!SYNC || !isLoggedIn() || (typeof navigator !== 'undefined' && navigator.onLine === false)) return Promise.resolve(0);
  const running = floorsRunning.get(pid);
  if (running) return running;
  if (Date.now() - (floorsAskedAt.get(pid) ?? 0) < maxAgeMs) return Promise.resolve(0);
  const job = pullNewFloors(pid)
    .then((n) => {
      floorsAskedAt.set(pid, Date.now());
      return n;
    })
    .catch((e) => {
      console.warn('층 새로 받기', e);
      return 0;
    })
    .finally(() => floorsRunning.delete(pid));
  floorsRunning.set(pid, job);
  return job;
}

async function pullNewFloors(pid: string): Promise<number> {
  const db = await getDb();
  const mine = await db.get('projects', pid);
  if (!mine) return 0;
  // 이 휴대폰에서 만든 집은 서버에 한 번이라도 올라간 뒤에만 묻는다
  const syncedAt = (await getState(serverKey(), pid))?.fieldSyncedAt ?? -1;
  if (!mine.pulledAt && syncedAt <= 0) return 0;
  const { view } = await api.get(pid);
  const sp = view?.project;
  if (!sp || sp.id !== pid) return 0;
  const sheets = (Array.isArray(view.sheets) ? view.sheets : []).filter((s) => s && isId(s.id) && (s.kind === 'plan' || s.kind === 'noplan'));
  const have = new Set((await db.getAllFromIndex('sheets', 'projectId', pid)).map((s) => s.id));
  const fresh = sheets.filter((s) => isOfficeFloor(s.id) && !have.has(s.id) && s.uploaded);
  const got = await fetchPlans(
    pid,
    fresh.filter((s) => s.kind === 'plan'),
  );

  const tx = db.transaction(['projects', 'sheets', 'tombstones'], 'readwrite');
  const store = tx.objectStore('sheets');
  const project = await tx.objectStore('projects').get(pid);
  // 받는 사이에 이 점검을 지웠으면 아무것도 쓰지 않는다
  if (!project) {
    await tx.done;
    return 0;
  }
  let added = 0;
  let changed = false;
  for (const s of fresh) {
    // 그사이 들어왔거나 이 휴대폰에서 지운 층은 넣지 않는다
    if ((await store.get(s.id)) !== undefined || (await tx.objectStore('tombstones').get(s.id)) !== undefined) continue;
    await store.put(toLocalSheet(pid, s, project.createdAt, got.get(s.id)));
    added++;
  }
  // 이 휴대폰의 기록이 묻기 전에 모두 올라가 있었고 그 뒤로도 안 바뀌었나
  const allSent = syncedAt >= mine.updatedAt && project.updatedAt === mine.updatedAt;
  for (const s of sheets) {
    const cur = await store.get(s.id);
    const name = String(s.name ?? '').trim();
    if (!cur || cur.projectId !== pid || !name) continue;
    const locked = !!project.pulledAt && cur.createdAt <= project.pulledAt;
    if (!locked && !allSent) continue;
    const order = Number.isFinite(s.order) ? s.order : cur.order;
    if (cur.name === name && cur.order === order) continue;
    await store.put({ ...cur, name, order });
    changed = true;
  }
  const at = Number.isFinite(sp.metaUpdatedAt) ? sp.metaUpdatedAt : 0;
  if (at > (project.metaUpdatedAt ?? project.createdAt) && String(sp.name ?? '').trim()) {
    await tx.objectStore('projects').put({ ...project, name: sp.name.trim(), date: /^\d{4}-\d{2}-\d{2}$/.test(String(sp.date)) ? sp.date : project.date, metaUpdatedAt: at });
    changed = true;
  }
  await tx.done;
  if (got.size) await rememberPlans(pid, got, project.createdAt);
  if (added || changed) emitChange(pid);
  return added;
}
