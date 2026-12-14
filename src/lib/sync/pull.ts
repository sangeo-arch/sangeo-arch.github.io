/**
 * 휴대폰: 서버(사무실)에 있는 점검을 이 기기로 받기 — 2026-12-14 사장님 「여기서(사무실 화면) 업로드 하면 휴대폰은 점검이랑 촬영만」.
 * 받는 것: 점검 이름·점검일, 층(도면 그림·도면 없는 곳), 지난번 지적. **다른 기기의 기록·사진은 받지 않는다**(그 기기가 올린 것은 사무실 화면에서 합쳐 보임).
 * 이렇게 받은 점검은 같은 점검 번호라, 이 휴대폰에서 찍은 사진이 그 점검으로 모인다(zip 「점검 파일 열기」와 같은 결과).
 * - 도면은 서버가 확인한 원본을 받아, 그림으로 열리는지 보고 해시를 구한 뒤 **모두 받았을 때만 한 번에** 쓴다(반쯤 들어가지 않게).
 * - 받은 도면은 이 기기의 「서버가 확인한 파일」로 적어 둔다 → 다시 올리지 않는다.
 * - 층의 고친 시각은 점검을 만든 때로 둔다 → 이 휴대폰이 층 기록을 다시 보내도 서버(사무실) 쪽 이름·순서·그림이 이긴다.
 * - 받은 층은 이 기기에서 이름·순서·그림·지우기를 막는다(`Project.pulledAt`, SheetManager). 층 기록을 고치면 그 시각이 도면 시각이 되어
 *   사무실이 그사이 바꾼 도면을 옛 그림으로 되돌리기 때문(2026-12-14 검토 — `storedSheetOf` 가 plan.at = 층 updatedAt).
 */
import { SHEET_MIMES, isId, type ProjectListItem, type ViewSheet } from '../../shared/sync-model';
import { emitChange, getDb, listProjects } from '../db';
import { imageSize } from '../images';
import type { Project, Sheet } from '../types';
import { api, fetchFile } from './api';
import { SYNC, serverKey } from './config';
import { hashKey, sha256Hex } from './files';
import { markVerified, putHash } from './localdb';
import { refreshPrior } from './prior';
import { refreshPriorDocsIfAny } from './priorDocs';

/** 받을 수 없는 까닭(화면에 그대로 보여 줄 쉬운 말) */
export class PullError extends Error {}

/** 서버에 있고 이 기기에는 없는 점검(점검일 늦은 것부터). 납품 완료한 점검은 뺀다(지난 고객 자료가 잘못 들어오지 않게) */
export async function serverProjectsToPull(): Promise<ProjectListItem[]> {
  const { projects } = await api.list();
  const here = new Set((await listProjects()).map((p) => p.id));
  return (Array.isArray(projects) ? projects : [])
    .filter((p) => p && isId(p.id) && !here.has(p.id) && p.stage !== 'delivered')
    .sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(a.name).localeCompare(String(b.name)));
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
  if (sheets.length === 0) throw new PullError('이 점검에는 아직 층(도면)이 없어요. 사무실에서 도면을 먼저 넣어 주세요.');
  const plans = sheets.filter((s) => s.kind === 'plan');
  const notUp = plans.filter((s) => !s.uploaded);
  if (notUp.length)
    throw new PullError(`도면 ${notUp.length}장이 아직 서버에 다 올라가지 않았어요. 도면을 넣은 기기에서 「모두 올라갔어요」가 뜬 뒤 다시 받아 주세요.`);

  // 1) 도면을 모두 받아 확인한다(하나라도 안 되면 아무것도 쓰지 않음)
  const urlOf = new Map<string, string | null>();
  if (plans.length) {
    const { urls } = await api.urls(
      pid,
      plans.map((s) => ({ kind: 'sheet' as const, id: s.id })),
    );
    for (const u of Array.isArray(urls) ? urls : []) if (u && u.kind === 'sheet') urlOf.set(u.id, u.url);
  }
  const got = new Map<string, { blob: Blob; mime: string; width: number; height: number; sha256: string }>();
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

  // 3) 받은 도면은 서버가 이미 확인한 파일 — 다시 올리지 않게 적어 둔다(실패해도 올리기 엔진이 서버에 물어 같은 결과)
  try {
    const server = serverKey();
    for (const [id, g] of got) await putHash({ key: hashKey(pid, { kind: 'sheet', id }), pid, stamp: `${g.blob.size}@${createdAt}`, sha256: g.sha256 });
    await markVerified(
      server,
      pid,
      [...got].map(([id, g]) => ({ kind: 'sheet' as const, id, size: g.blob.size, sha256: g.sha256 })),
    );
  } catch {
    /* 올리기 엔진이 서버에 물어 확인한다 */
  }
  emitChange(pid);
  // 지난번 지적(글 몇 줄) — 기다리지 않는다
  void refreshPrior(pid, 0).then(() => refreshPriorDocsIfAny(pid, 0));
  return { projectId: pid, name: project.name, sheets: sheets.length, plans: plans.length };
}
