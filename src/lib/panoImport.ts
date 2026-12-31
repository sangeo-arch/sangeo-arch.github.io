/**
 * 360 원본 넣기 · 자른 사진 넣기(사무실 PC, 2026-12-30).
 * 휴대폰 사진 넣기(lib/officeImport.ts)와 같은 약속: 원본 그대로 · 사진 번호는 파일 내용으로 · 파일이 올라간 것만 기록.
 */
import type { ProjectView, WirePhoto, WireProject } from '../shared/sync-model';
import { floorPin, wirePhotoOf } from './officePhotos';
import { fkey, sendItems, uploadFiles, type OfficeClient, type UploadFile } from './officeUpload';
import { takenAtFromName } from './officeImport';
import { isCameraName } from './panoFile';
import { CUT_PHOTO, PANO_PHOTO, panoSpots } from './panoPin';
import { AuthError } from './sync/http';

export interface PanoJob {
  key: string;
  file: Blob;
  name: string;
  /** 찍은 때(휴대폰 시계로 맞춘 것). 모르면 0 */
  takenAt: number;
  pinId: string;
}
export interface PanoImportResult {
  added: string[];
  /** 이미 들어 있던 것(어느 자리에) */
  already: { key: string; title: string }[];
  /** 전에 뺀 사진 */
  inTrash: string[];
  /** 그사이 휴대폰에서 지운 자리 */
  gone: string[];
  failed: string[];
}
export interface PanoDeps {
  client: OfficeClient;
  sha256(b: Blob): Promise<string>;
  thumb(j: PanoJob): Promise<Blob | null>;
  now(): number;
  /** 다 넣은 뒤 점검을 다시 읽는다 — 올리는 몇 분 사이에 휴대폰에서 자리를 지웠으면 사진이 안 보이므로 */
  reread(): Promise<ProjectView>;
}

/** 이미 들어 있는 360 원본: 카메라가 붙인 이름은 한 대에서 겹치지 않는다 → 다시 내보내 내용이 조금 달라진 파일도 알아본다 */
export function knownPanos(view: Pick<ProjectView, 'sheets' | 'panos'>): { id: Map<string, string>; name: Map<string, string> } {
  const id = new Map<string, string>();
  const name = new Map<string, string>();
  for (const s of panoSpots(view))
    for (const p of s.photos) {
      if (!p.uploaded) continue;
      id.set(p.id, s.title);
      if (isCameraName(p.origName)) name.set(p.origName, s.title);
    }
  return { id, name };
}

/**
 * 지난번에 맞춘 시계 차이(카메라 − 휴대폰). 넣을 때 찍은 때를 휴대폰 시계로 고쳐 적으므로, 카메라가 붙인 이름의 시각과 견주면 나온다.
 * 이것을 쓰지 않으면 나머지 사진을 나중에 넣을 때 시계가 다시 어긋난 채로 한 자리씩 밀린다.
 */
export function lastOffset(view: Pick<ProjectView, 'panos'>): number {
  const list = (view.panos?.photos ?? []).filter((p) => p.takenAt && isCameraName(p.origName)).sort((a, b) => b.createdAt - a.createdAt);
  const camera = list.length ? takenAtFromName(list[0].origName) : null;
  return camera === null ? 0 : camera - list[0].takenAt;
}

/** 한 번에 이만큼씩 올리고 기록한다(한 장이 20MB 안팎) */
const CHUNK = 3;

/** view 는 방금 읽은 점검(api.get) */
export async function importPanos(pid: string, project: WireProject, view: ProjectView, jobs: readonly PanoJob[], deps: PanoDeps, onProgress?: (done: number, total: number) => void): Promise<PanoImportResult> {
  const res: PanoImportResult = { added: [], already: [], inTrash: [], gone: [], failed: [] };
  const known = knownPanos(view);
  const spots = new Map(panoSpots(view).map((s) => [s.pin.id, s.title]));
  const trashed = new Set((view.trash?.photos ?? []).map((p) => p.id));
  const idOf = new Map<string, string>();
  let done = 0;
  const step = () => onProgress?.(++done, jobs.length);
  for (let i = 0; i < jobs.length; i += CHUNK) {
    const ready: { j: PanoJob; id: string }[] = [];
    const files: UploadFile[] = [];
    try {
      for (const j of jobs.slice(i, i + CHUNK)) {
        const title = spots.get(j.pinId);
        if (!title) {
          res.gone.push(j.key);
          continue;
        }
        const sha = await deps.sha256(j.file).catch(() => null);
        if (!sha) {
          res.failed.push(j.key);
          continue;
        }
        const id = `${PANO_PHOTO}${sha.slice(0, 40)}`;
        const at = known.id.get(id) ?? known.name.get(j.name);
        if (at !== undefined) {
          res.already.push({ key: j.key, title: at });
          continue;
        }
        if (trashed.has(id)) {
          res.inTrash.push(j.key);
          continue;
        }
        known.id.set(id, title);
        files.push({ kind: 'photo', id, blob: j.file, mime: 'image/jpeg', sha256: sha });
        const t = await deps.thumb(j).catch(() => null);
        if (t?.size) files.push({ kind: 'thumb', id, blob: t, mime: 'image/jpeg', sha256: await deps.sha256(t) });
        ready.push({ j, id });
      }
      if (ready.length) {
        const ok = await uploadFiles(pid, project, files, deps.client);
        const good = ready.filter((r) => ok.has(fkey({ kind: 'photo', id: r.id })));
        for (const r of ready) if (!good.includes(r)) res.failed.push(r.j.key);
        if (good.length) {
          const now = deps.now();
          const photos = good.map(({ j, id }, n): WirePhoto => ({ id, pinId: j.pinId, mime: 'image/jpeg', origName: j.name, size: j.file.size, takenAt: j.takenAt, createdAt: now + n, updatedAt: now }));
          await sendItems(pid, project, { sheets: [], pins: [], photos, audios: [] }, deps.client);
          for (const r of good) idOf.set(r.j.key, r.id);
          res.added.push(...good.map((r) => r.j.key));
        }
      }
    } catch (e) {
      // 로그인이 풀리면 멈추고, 그 밖에는 이 몇 장만 못 넣은 것으로 적고 계속한다
      if (e instanceof AuthError) throw e;
      for (const r of ready) if (!res.added.includes(r.j.key) && !res.failed.includes(r.j.key)) res.failed.push(r.j.key);
    }
    for (let k = i; k < Math.min(jobs.length, i + CHUNK); k++) step();
  }
  const after = res.added.length ? await deps.reread().catch(() => null) : null;
  if (after) {
    const seen = new Set((after.panos?.photos ?? []).map((p) => p.id));
    const lost = res.added.filter((k) => !seen.has(idOf.get(k)!));
    res.added = res.added.filter((k) => !lost.includes(k));
    res.gone.push(...lost);
  }
  return res;
}

/** 360 에서 자른 사진을 그 층의 「층 사진」으로. 같은 칸을 다시 넣으면 already */
export async function saveCut(
  pid: string,
  project: WireProject,
  view: ProjectView,
  cut: { jpeg: Blob; thumb: Blob | null; floor: { id: string; name: string }; name: string; takenAt: number },
  deps: Pick<PanoDeps, 'client' | 'sha256' | 'now'>,
): Promise<'added' | 'already' | 'trash'> {
  const sha = await deps.sha256(cut.jpeg);
  const id = `${CUT_PHOTO}${sha.slice(0, 40)}`;
  if (view.photos.some((p) => p.id === id && p.uploaded)) return 'already';
  if ((view.trash?.photos ?? []).some((p) => p.id === id)) return 'trash';
  const files: UploadFile[] = [{ kind: 'photo', id, blob: cut.jpeg, mime: 'image/jpeg', sha256: sha }];
  if (cut.thumb?.size) files.push({ kind: 'thumb', id, blob: cut.thumb, mime: 'image/jpeg', sha256: await deps.sha256(cut.thumb) });
  const ok = await uploadFiles(pid, project, files, deps.client);
  if (!ok.has(fkey({ kind: 'photo', id }))) throw new Error('사진을 올리지 못했어요. 인터넷을 확인하고 다시 눌러 주세요.');
  const now = deps.now();
  const bucket = floorPin(view, cut.floor, now);
  await sendItems(
    pid,
    project,
    { sheets: [], pins: bucket.pin ? [bucket.pin] : [], photos: [{ id, pinId: bucket.id, mime: 'image/jpeg', origName: cut.name, size: cut.jpeg.size, takenAt: cut.takenAt, createdAt: now, updatedAt: now }], audios: [] },
    deps.client,
  );
  return 'added';
}

/** 360 원본을 다른 자리로(사진 기록의 자리만 바꾼다) */
export async function movePano(pid: string, project: WireProject, view: ProjectView, photoId: string, pinId: string, client: OfficeClient, now: number): Promise<void> {
  const p = view.panos?.photos.find((x) => x.id === photoId);
  if (!p || !view.panos!.pins.some((x) => x.id === pinId)) throw new Error('그 사진이나 자리가 그사이 없어졌어요. 화면을 다시 불러와 주세요.');
  await sendItems(pid, project, { sheets: [], pins: [], photos: [wirePhotoOf(p, { pinId, updatedAt: Math.max(now, p.updatedAt + 1) })], audios: [] }, client);
}

/** 자른 사진의 이름 「4층 360 자리 5에서 자름.jpg」 ↔ 화면에 보일 글 */
export const cutName = (title: string): string => `${title}에서 자름.jpg`;
export const cutFrom = (origName: string): string => origName.replace(/에서 자름\.jpg$/, '');
