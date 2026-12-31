/**
 * 「PC로 보낼 파일」 — 점검 하나를 zip 하나로 내보내고, 다른 기기에서 다시 연다.
 *
 * 묶음 안 경로는 모두 영문·숫자(id)라 어떤 프로그램으로 옮겨도 이름이 깨지지 않는다.
 *   inspection.json   목록(점검·층·핀·사진·녹음 정보)
 *   sheets/<id>.png   도면
 *   photos/<id>.jpg   원본 사진
 *   thumbs/<id>.jpg   작은 그림
 *   audio/<id>.webm   녹음
 *   README.txt        안내
 */
import { getDb, emitChange } from './db';
import { isUnplaced, newFloorPin } from './floorPin';
import { extFromMime, projectFileStem } from './naming';
import { resolveNumberConflicts } from './numbering';
import { CHECK_METHODS, isNoPlan, type AudioNote, type CheckMethod, type ItemKind, type Photo, type Pin, type Project, type Sheet, type Tombstone } from './types';

const METHOD_VALUES = new Set<CheckMethod>(CHECK_METHODS.map((m) => m.value));

/** 값이 undefined 인 칸은 빼고(합칠 때 이 기기 값을 덮지 않게) */
function definedOnly<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/** 형식 2에서 생긴 것(도면 없는 곳·위치 낱말·확인 방법·사유·잰 값)을 하나라도 썼는지 */
function usesV2(sheets: Sheet[], pins: Pin[]): boolean {
  return sheets.some((s) => s.kind === 'noplan') || pins.some((p) => !!p.parts?.length || !!p.place || (!!p.method && p.method !== 'direct') || !!p.reason || !!p.measures?.length);
}

/** 쓴 칸에 맞는 가장 낮은 형식 — 아직 업데이트 안 한 휴대폰도 열 수 있게. 「지난번 지적」을 쓴 파일은 3(옛 앱이 그 칸을 조용히 버리지 않고 「새로 고치세요」로 멈추게) */
function packageVersion(sheets: Sheet[], pins: Pin[]): number {
  // 360 자리가 있으면 5: 옛 앱이 하자 핀으로 읽어 번호와 보고서에 섞지 않고 「새로 고치세요」로 멈추게
  if (pins.some(isPano)) return 5;
  // 「층 사진」 묶음이 있으면 4: 옛 앱이 이것을 번호 있는 핀으로 읽거나, 핀으로 옮긴 사진을 옛 자리에 두지 않고 「새로 고치세요」로 멈추게
  if (pins.some(isUnplaced)) return 4;
  if (pins.some((p) => !!p.prior)) return 3;
  return usesV2(sheets, pins) ? 2 : 1;
}
import { buildStoredZip, crc32OfBlob, readZip, type ZipEntryRef, type ZipInput } from './zip';
import { AUDIO_MIMES, IMAGE_MIMES, SHEET_MIMES, parsePinPrior } from '../shared/sync-model';
import { isPano } from './panoPin';

export const PACKAGE_FORMAT = 'theboda-inspection-package';
/** 2 = 위치 낱말·확인 방법·사유·잰 값, 도면 없는 곳(2026-12-09). 3 = 기록의 「지난번 지적」(2026-12-11). 4 = 「층 사진」 묶음(2026-12-16). 5 = 360 자리(2026-12-30). 예전 것도 그대로 읽는다. */
export const PACKAGE_VERSION = 5;

type Meta<T> = Omit<T, 'blob' | 'thumb'> & { file: string; thumbFile?: string };

export interface PackageManifest {
  format: typeof PACKAGE_FORMAT;
  version: number;
  exportedAt: number;
  project: Project;
  sheets: Meta<Sheet>[];
  pins: Pin[];
  photos: Meta<Photo>[];
  audios: Meta<AudioNote>[];
  tombstones: Tombstone[];
  /** 기기에서 읽지 못해 빠진 파일 */
  missing?: { kind: ItemKind; id: string }[];
}

const README = `이 파일은 「점검 기록」 앱의 현장 기록입니다.

- 압축을 풀지 말고, 앱 첫 화면의 「그 밖의 기능」 → 「점검 파일 열기」로 여세요.
- 사진·도면·녹음 원본이 모두 들어 있습니다.
- 보고서용 사진(층_핀번호_위치 이름)은 앱의 사무실 화면에서 내려받으세요.
`;

export function packageFileName(project: Project): string {
  return `점검기록_${projectFileStem(project.name, project.date)}.zip`;
}

export interface ExportResult {
  blob: Blob;
  fileName: string;
  /** 기기에서 읽지 못해 빠진 사진·녹음·도면 수 */
  skipped: number;
  counts: { sheets: number; pins: number; panos: number; photos: number; audios: number };
  /** 파일에 담은 점검의 updatedAt — 「보냄」 표시를 할 때 그 뒤에 고친 것을 「보냄」으로 덮지 않게(db.markExported) */
  snapshotAt: number;
}

/** 파일을 읽어 CRC를 구한다. 읽지 못하면 null(그 파일만 빼고 나머지는 내보낸다) */
async function tryCrc(blob: Blob): Promise<number | null> {
  try {
    return await crc32OfBlob(blob);
  } catch {
    return null;
  }
}

export async function exportProjectPackage(
  projectId: string,
  onProgress?: (done: number, total: number) => void,
): Promise<ExportResult> {
  const db = await getDb();
  // 점검과 기록을 한 거래에서 읽는다(읽는 사이 고친 것이 반만 들어가지 않게, snapshotAt 이 담은 내용과 맞게)
  const rtx = db.transaction(['projects', 'sheets', 'pins', 'photos', 'audios', 'tombstones'], 'readonly');
  const [project, sheets, pins, photos, audios, tombstones] = await Promise.all([
    rtx.objectStore('projects').get(projectId),
    rtx.objectStore('sheets').index('projectId').getAll(projectId),
    rtx.objectStore('pins').index('projectId').getAll(projectId),
    rtx.objectStore('photos').index('projectId').getAll(projectId),
    rtx.objectStore('audios').index('projectId').getAll(projectId),
    rtx.objectStore('tombstones').index('projectId').getAll(projectId),
  ]);
  await rtx.done;
  if (!project) throw new Error('점검을 찾을 수 없어요.');
  const total = sheets.length + photos.length * 2 + audios.length;
  let done = 0;
  const tick = () => onProgress?.(++done, total * 2);
  const files: ZipInput[] = [];
  const missing: { kind: ItemKind; id: string }[] = [];
  const modified = new Date();

  const sheetMeta: Meta<Sheet>[] = [];
  for (const { blob, ...rest } of sheets) {
    if (rest.kind === 'noplan') {
      // 도면 없는 곳 — 그림 파일 없음
      tick();
      sheetMeta.push({ ...rest, file: '' });
      continue;
    }
    const crc = await tryCrc(blob);
    tick();
    if (crc === null) {
      missing.push({ kind: 'sheet', id: rest.id });
      continue;
    }
    const file = `sheets/${rest.id}.${extFromMime(rest.mime)}`;
    files.push({ path: file, data: blob, modified, crc });
    sheetMeta.push({ ...rest, file });
  }
  const photoMeta: Meta<Photo>[] = [];
  for (const { blob, thumb, ...rest } of photos) {
    const crc = await tryCrc(blob);
    tick();
    if (crc === null) {
      missing.push({ kind: 'photo', id: rest.id });
      tick();
      continue;
    }
    const file = `photos/${rest.id}.${extFromMime(rest.mime, rest.origName)}`;
    files.push({ path: file, data: blob, modified: new Date(rest.takenAt || rest.createdAt), crc });
    // 작은 그림은 없어도 된다(가져올 때 원본으로 대신)
    const tcrc = thumb === blob ? crc : await tryCrc(thumb);
    tick();
    if (tcrc !== null && thumb.size !== blob.size) {
      const thumbFile = `thumbs/${rest.id}.jpg`;
      files.push({ path: thumbFile, data: thumb, modified, crc: tcrc });
      photoMeta.push({ ...rest, file, thumbFile });
    } else photoMeta.push({ ...rest, file });
  }
  const audioMeta: Meta<AudioNote>[] = [];
  for (const { blob, ...rest } of audios) {
    const crc = await tryCrc(blob);
    tick();
    if (crc === null) {
      missing.push({ kind: 'audio', id: rest.id });
      continue;
    }
    const file = `audio/${rest.id}.${extFromMime(rest.mime)}`;
    files.push({ path: file, data: blob, modified: new Date(rest.createdAt), crc });
    audioMeta.push({ ...rest, file });
  }
  const manifest: PackageManifest = {
    format: PACKAGE_FORMAT,
    // 새 칸을 하나도 안 썼으면 낮은 형식으로 — 아직 업데이트 안 한 휴대폰도 열 수 있게
    version: packageVersion(sheets, pins),
    exportedAt: Date.now(),
    project,
    sheets: sheetMeta,
    pins,
    photos: photoMeta,
    audios: audioMeta,
    tombstones,
    missing,
  };
  const head: ZipInput[] = [
    { path: 'inspection.json', data: new Blob([JSON.stringify(manifest)], { type: 'application/json' }), modified },
    { path: 'README.txt', data: new Blob([README], { type: 'text/plain' }), modified },
  ];
  const all = [...head, ...files];
  const blob = await buildStoredZip(all, (d) => onProgress?.(total + Math.round((d / all.length) * total), total * 2));
  return {
    blob,
    fileName: packageFileName(project),
    skipped: missing.length,
    counts: { sheets: sheetMeta.length, pins: pins.filter((p) => !isPano(p)).length, panos: pins.filter(isPano).length, photos: photoMeta.length, audios: audioMeta.length },
    snapshotAt: project.updatedAt,
  };
}

export class PackageError extends Error {}

export interface ImportResult {
  projectId: string;
  projectName: string;
  merged: boolean;
  added: { pins: number; panos: number; photos: number; audios: number; sheets: number };
  renumbered: number;
  deleted: number;
  /** 보낸 기기에서 읽지 못해 빠져 있던 파일 수 */
  missingInPackage: number;
}

// ── 들어온 내용 확인(조작되거나 깨진 파일 막기) ───────────────────────────
// 그림·소리 형식 목록은 서버와 같이 쓴다(src/shared/sync-model.ts)

const str = (v: unknown, max = 5000): string => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const baseMime = (m: unknown) => str(m, 100).split(';')[0].trim().toLowerCase();
const isId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v);
const isPath = (v: unknown): v is string => typeof v === 'string' && /^(sheets|photos|thumbs|audio)\/[A-Za-z0-9_-]{1,64}\.[a-z0-9]{1,5}$/.test(v);

function bad(what: string): never {
  throw new PackageError(`점검 기록 파일 안의 ${what} 정보가 올바르지 않아요. 휴대폰에서 파일을 다시 만들어 옮겨 주세요.`);
}

function normalize(m: PackageManifest): PackageManifest {
  if (!m || typeof m !== 'object' || !m.project || !isId(m.project.id)) bad('점검');
  const pid = m.project.id;
  const arr = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
  const project: Project = {
    id: pid,
    name: str(m.project.name, 200) || '이름 없는 점검',
    date: /^\d{4}-\d{2}-\d{2}$/.test(str(m.project.date)) ? m.project.date : new Date().toISOString().slice(0, 10),
    createdAt: num(m.project.createdAt, Date.now()),
    updatedAt: num(m.project.updatedAt, Date.now()),
    lastExportedAt: m.project.lastExportedAt === undefined ? undefined : num(m.project.lastExportedAt),
    metaUpdatedAt: m.project.metaUpdatedAt === undefined ? undefined : num(m.project.metaUpdatedAt),
  };
  const sheets = arr<Meta<Sheet>>(m.sheets).map((s) => {
    if (s?.kind === 'noplan') {
      if (!isId(s.id)) bad('도면');
      return { id: s.id, projectId: pid, name: str(s.name, 40) || '도면 없는 곳', order: num(s.order), kind: 'noplan' as const, file: '', mime: '', width: 0, height: 0, createdAt: num(s.createdAt), updatedAt: num(s.updatedAt) };
    }
    if (!isId(s?.id) || !isPath(s.file)) bad('도면');
    const mime = baseMime(s.mime);
    if (!SHEET_MIMES.has(mime)) bad('도면 그림 형식');
    return {
      id: s.id,
      projectId: pid,
      name: str(s.name, 40) || '도면',
      order: num(s.order),
      file: s.file,
      mime,
      width: Math.max(1, num(s.width, 1)),
      height: Math.max(1, num(s.height, 1)),
      createdAt: num(s.createdAt),
      updatedAt: num(s.updatedAt),
    };
  });
  const pins = arr<Pin>(m.pins).map((p) => {
    if (!isId(p?.id) || !isId(p.sheetId)) bad('핀');
    return {
      id: p.id,
      projectId: pid,
      sheetId: p.sheetId,
      number: Math.max(1, Math.round(num(p.number, 1))),
      x: clamp01(num(p.x, 0.5)),
      y: clamp01(num(p.y, 0.5)),
      location: str(p.location, 200),
      memo: str(p.memo, 5000),
      // 칸이 아예 없으면 undefined(합칠 때 이 기기 값 유지), 칸이 있으면 빈 값도 그대로(지운 것도 전해지게)
      parts: Array.isArray(p.parts) ? p.parts.filter((x) => typeof x === 'string').slice(0, 10).map((x) => str(x, 20)).filter(Boolean) : undefined,
      place: 'place' in p ? str(p.place, 20) : undefined,
      method: METHOD_VALUES.has(p.method as CheckMethod) ? (p.method as CheckMethod) : undefined,
      reason: 'reason' in p ? str(p.reason, 500) : undefined,
      measures: Array.isArray(p.measures)
        ? p.measures.slice(0, 30).map((x) => ({ name: str(x?.name, 30), value: str(x?.value, 30), unit: str(x?.unit, 10) }))
        : undefined,
      // 「지난번 지적」에서 시작한 기록(2026-12-11). 모양이 틀리면 빼고(기록은 그대로)
      prior: 'prior' in p ? parsePinPrior(p.prior)?.prior : undefined,
      createdAt: num(p.createdAt),
      updatedAt: num(p.updatedAt),
    };
  });
  const photos = arr<Meta<Photo>>(m.photos).map((p) => {
    if (!isId(p?.id) || !isId(p.pinId) || !isPath(p.file) || (p.thumbFile !== undefined && !isPath(p.thumbFile))) bad('사진');
    const mime = baseMime(p.mime);
    return {
      id: p.id,
      projectId: pid,
      pinId: p.pinId,
      file: p.file,
      thumbFile: p.thumbFile,
      // 그림이 아닌 형식(html·svg 등)은 받지 않는다
      mime: IMAGE_MIMES.has(mime) ? mime : 'application/octet-stream',
      origName: str(p.origName, 200),
      size: num(p.size),
      takenAt: num(p.takenAt),
      createdAt: num(p.createdAt),
      updatedAt: p.updatedAt === undefined ? undefined : num(p.updatedAt),
    };
  });
  const audios = arr<Meta<AudioNote>>(m.audios).map((a) => {
    if (!isId(a?.id) || !isId(a.pinId) || !isPath(a.file)) bad('녹음');
    const mime = baseMime(a.mime);
    return {
      id: a.id,
      projectId: pid,
      pinId: a.pinId,
      file: a.file,
      mime: AUDIO_MIMES.has(mime) ? mime : 'application/octet-stream',
      durationMs: Math.max(0, num(a.durationMs)),
      createdAt: num(a.createdAt),
    };
  });
  const kinds: ItemKind[] = ['sheet', 'pin', 'photo', 'audio'];
  const tombstones = arr<Tombstone>(m.tombstones)
    .filter((t) => isId(t?.id) && kinds.includes(t.kind) && t.projectId === pid)
    .map((t) => ({ id: t.id, projectId: pid, kind: t.kind, deletedAt: num(t.deletedAt) }));
  return { format: PACKAGE_FORMAT, version: m.version, exportedAt: num(m.exportedAt), project, sheets, pins, photos, audios, tombstones, missing: arr(m.missing) };
}

/** 압축을 풀었다가 폴더째 다시 묶은 경우에도 찾는다(가장 얕은 inspection.json) */
function findManifest(entries: Map<string, ZipEntryRef>): { entry: ZipEntryRef; prefix: string } | null {
  let best: { entry: ZipEntryRef; prefix: string } | null = null;
  for (const [path, entry] of entries) {
    if (path !== 'inspection.json' && !path.endsWith('/inspection.json')) continue;
    const prefix = path.slice(0, path.length - 'inspection.json'.length);
    if (!best || prefix.length < best.prefix.length) best = { entry, prefix };
  }
  return best;
}

/**
 * 점검 파일을 연다. 같은 점검이 이미 있으면 합친다:
 * - 점검·층·핀: 더 나중에 고친 쪽을 남긴다
 * - 사진·녹음: 없는 것만 더한다(원본은 바뀌지 않음). 이미 있는 사진은 더 늦게 고친 쪽의 자리(핀)만 받는다
 * - 핀이 지워졌어도 사진은 지우지 않는다 — 따로 지운 사진이 아니면 그 층의 「층 사진」으로(2026-12-16)
 * - 지운 기록: 지운 뒤에 이 기기에서 고친 적이 없을 때만 여기서도 지운다(고쳤으면 남기고, 지운 기록도 받지 않는다)
 * - 다른 기기에서 같은 층·같은 번호를 쓴 핀은 그 층 맨 뒤 번호로 옮긴다
 * - 쓰기 전에 모든 파일의 CRC를 확인한다(옮기다 깨진 파일을 원본으로 들이지 않게)
 */
export async function importProjectPackage(
  file: Blob,
  onProgress?: (done: number, total: number) => void,
  /** 이 기기에 없는 점검일 때 묻는다 — 열지 말아야 하면 그 까닭 */
  whyNot?: (projectId: string) => string | null,
): Promise<ImportResult> {
  let entries: Map<string, ZipEntryRef>;
  try {
    entries = await readZip(file);
  } catch (e) {
    throw new PackageError(e instanceof Error ? e.message : '파일을 읽을 수 없어요.');
  }
  const found = findManifest(entries);
  if (!found) throw new PackageError('점검 기록 파일이 아니에요. 「PC로 보낼 파일」로 만든 zip을 골라 주세요.');
  let raw: PackageManifest;
  try {
    raw = JSON.parse(await (await found.entry.blob()).text());
  } catch {
    throw new PackageError('점검 기록 목록이 손상됐어요. 파일을 다시 옮겨 주세요.');
  }
  if (raw?.format !== PACKAGE_FORMAT) throw new PackageError('점검 기록 파일이 아니에요.');
  if (num(raw.version) > PACKAGE_VERSION) throw new PackageError('더 새 버전의 앱에서 만든 파일이에요. 앱을 새로 고친 뒤 다시 열어 주세요.');
  const manifest = normalize(raw);
  if (whyNot && !(await (await getDb()).get('projects', manifest.project.id))) {
    const no = whyNot(manifest.project.id);
    if (no) throw new PackageError(no);
  }

  const need = (path: string) => {
    const e = entries.get(found.prefix + path);
    if (!e) throw new PackageError(`파일 안에 ${path} 가 없어요. 파일이 덜 옮겨졌을 수 있어요.`);
    return e;
  };
  const wanted: { path: string; mime: string }[] = [
    ...manifest.sheets.filter((s) => s.kind !== 'noplan').map((s) => ({ path: s.file, mime: s.mime })),
    ...manifest.photos.flatMap((p) => [{ path: p.file, mime: p.mime }, ...(p.thumbFile ? [{ path: p.thumbFile, mime: 'image/jpeg' }] : [])]),
    ...manifest.audios.map((a) => ({ path: a.file, mime: a.mime })),
  ];
  const total = wanted.length + manifest.sheets.length + manifest.photos.length + manifest.audios.length + 1;
  let done = 0;
  const step = () => onProgress?.(++done, total);

  // 1) 모든 파일이 있고 깨지지 않았는지 먼저 확인(반쯤 들어가는 일을 막는다)
  const blobs = new Map<string, Blob>();
  for (const w of wanted) {
    const e = need(w.path);
    const b = await e.blob(w.mime);
    if ((await crc32OfBlob(b)) !== e.crc)
      throw new PackageError(`파일이 옮기는 중에 깨졌어요(${w.path}). 휴대폰에서 파일을 다시 옮겨 주세요.`);
    blobs.set(w.path, b);
    step();
  }

  const db = await getDb();
  const projectId = manifest.project.id;
  const existingProject = await db.get('projects', projectId);
  const merged = !!existingProject;

  // 2) 지운 기록 — 핀·사진·녹음 먼저, 층은 마지막(층 위에 살아남은 핀이 있으면 층을 지우지 않음)
  const localTombs = new Set((await db.getAllFromIndex('tombstones', 'projectId', projectId)).map((t) => t.id));
  const applied = new Set<string>();
  let deleted = 0;
  const storeOf = (k: ItemKind) => (k === 'sheet' ? 'sheets' : k === 'pin' ? 'pins' : k === 'photo' ? 'photos' : 'audios');
  const order: ItemKind[] = ['photo', 'audio', 'pin', 'sheet'];
  /** 그 층의 「층 사진」 기록(없으면 만든다). 층이 없으면 undefined */
  const floorPinOf = async (sheetId: string): Promise<Pin | undefined> => {
    const sheet = await db.get('sheets', sheetId);
    if (!sheet || sheet.projectId !== projectId) return undefined;
    const pins = await db.getAllFromIndex('pins', 'sheetId', sheetId);
    const fresh = newFloorPin(sheet, pins, Date.now());
    const have = pins.find((p) => p.id === fresh.id);
    if (!have) await db.put('pins', fresh);
    return have ?? fresh;
  };
  /** 지운 핀이 있던 층 — 그 핀에 붙어 들어오는 사진을 「층 사진」으로 보내려고 */
  const sheetOfGonePin = new Map<string, string>();
  for (const kind of order) {
    for (const t of manifest.tombstones.filter((x) => x.kind === kind)) {
      const store = storeOf(kind);
      const cur = (await db.get(store, t.id)) as { projectId: string; updatedAt?: number; createdAt: number } | undefined;
      if (cur && cur.projectId !== projectId) continue; // 다른 점검의 기록은 건드리지 않는다
      if (cur && (cur.updatedAt ?? cur.createdAt) > t.deletedAt) continue; // 지운 뒤에 여기서 고침 → 남긴다
      // 「층 사진」 묶음의 지운 기록은 받지 않는다(새 앱은 남기지 않음 — lib/floorPin.ts)
      if (kind === 'pin' && isUnplaced(t)) continue;
      if (cur && kind === 'pin') {
        // 지운 사진은 위에서 이미 지워졌다. 남은 사진(이 기기에서 찍었거나 저쪽에서 자리를 옮긴 것)은 「층 사진」으로, 녹음은 함께 지운다
        const left = await db.getAllFromIndex('photos', 'pinId', t.id);
        const floor = left.length ? await floorPinOf((cur as unknown as Pin).sheetId) : undefined;
        for (const ph of left) if (floor) await db.put('photos', { ...ph, pinId: floor.id, updatedAt: Math.max(t.deletedAt, (ph.updatedAt ?? ph.createdAt) + 1) });
        if (left.length && !floor) continue; // 옮길 층이 없으면 핀을 남긴다(사진을 잃지 않게)
        sheetOfGonePin.set(t.id, (cur as unknown as Pin).sheetId);
        for (const k of await db.getAllKeysFromIndex('audios', 'pinId', t.id)) {
          await db.delete('audios', k);
          await db.put('tombstones', { id: k, projectId, kind: 'audio', deletedAt: t.deletedAt });
        }
      }
      if (cur && kind === 'sheet') {
        const survivors = (await db.getAllFromIndex('pins', 'sheetId', t.id)).filter((p) => !applied.has(p.id));
        const empty: Pin[] = [];
        for (const p of survivors) if (isUnplaced(p) && !(await db.countFromIndex('photos', 'pinId', p.id))) empty.push(p);
        if (survivors.length > empty.length) continue; // 이 층에 아직 핀이나 층 사진이 있으면 층을 남긴다
        for (const p of empty) await db.delete('pins', p.id);
      }
      if (cur) {
        await db.delete(store, t.id);
        deleted += 1;
      }
      await db.put('tombstones', t);
      applied.add(t.id);
    }
  }
  const isDeleted = (id: string) => localTombs.has(id) || applied.has(id);

  // 3) 층
  const added = { pins: 0, panos: 0, photos: 0, audios: 0, sheets: 0 };
  for (const s of manifest.sheets) {
    step();
    if (isDeleted(s.id)) continue;
    const cur = await db.get('sheets', s.id);
    if (cur && (cur.projectId !== projectId || cur.updatedAt >= s.updatedAt)) continue;
    const { file, ...meta } = s;
    if (cur && meta.kind === 'noplan' && !isNoPlan(cur)) {
      // 이 기기에서 「그림 넣기」를 한 곳인데 들어온 쪽은 아직 도면 없는 곳 → 이름·순서만 받고 그림은 지킨다
      await db.put('sheets', { ...cur, name: meta.name, order: meta.order, updatedAt: meta.updatedAt });
      continue;
    }
    await db.put('sheets', { ...meta, blob: meta.kind === 'noplan' ? new Blob([]) : blobs.get(file)! });
    if (!cur) added.sheets += 1;
  }

  // 4) 핀(번호 충돌 정리)
  const existingPins = await db.getAllFromIndex('pins', 'projectId', projectId);
  const existingById = new Map(existingPins.map((p) => [p.id, p]));
  const toWrite: Pin[] = [];
  for (const p of manifest.pins) {
    if (isDeleted(p.id) || isDeleted(p.sheetId)) continue;
    const cur = existingById.get(p.id) ?? (await db.get('pins', p.id));
    if (cur && (cur.projectId !== projectId || cur.updatedAt >= p.updatedAt)) continue;
    // 파일에 없는 칸(예: 옛 판 휴대폰 파일에는 위치 낱말·확인 방법·잰 값이 없음)은 이 기기 값을 지킨다
    toWrite.push(cur ? { ...cur, ...definedOnly(p) } : p);
  }
  const { pins: resolved, changed: renumbered } = resolveNumberConflicts(existingPins, toWrite);
  for (const p of resolved) {
    if (!existingById.has(p.id) && !isUnplaced(p)) added[isPano(p) ? 'panos' : 'pins'] += 1;
    await db.put('pins', p);
  }

  // 5) 사진·녹음(한 장씩 따로 저장 — 큰 묶음도 메모리를 적게 쓴다). 핀이 없는 사진은 들이지 않는다.
  const pinExists = async (id: string) => !!(await db.getKey('pins', id));
  const manifestPins = new Map(manifest.pins.map((p) => [p.id, p]));
  for (const incomingPhoto of manifest.photos) {
    step();
    if (isDeleted(incomingPhoto.id)) continue;
    let ph = incomingPhoto;
    if (!(await pinExists(ph.pinId))) {
      // 핀만 지워졌고 사진은 지우지 않았으면 그 층의 「층 사진」으로(층까지 지웠으면 들이지 않는다)
      const sheetId = sheetOfGonePin.get(ph.pinId) ?? manifestPins.get(ph.pinId)?.sheetId;
      const floor = isDeleted(ph.pinId) && sheetId && !isDeleted(sheetId) ? await floorPinOf(sheetId) : undefined;
      if (!floor) continue;
      ph = { ...ph, pinId: floor.id };
    }
    const have = await db.get('photos', ph.id);
    if (have) {
      // 원본은 그대로 두고, 저쪽이 더 늦게 고쳤으면 자리만 받는다
      const at = (x: { updatedAt?: number; createdAt: number }) => x.updatedAt ?? x.createdAt;
      if (have.projectId === projectId && have.pinId !== ph.pinId && at(ph) > at(have)) await db.put('photos', { ...have, pinId: ph.pinId, updatedAt: at(ph) });
      continue;
    }
    const { file, thumbFile, ...meta } = ph;
    const blob = blobs.get(file)!;
    const thumb = thumbFile ? blobs.get(thumbFile)! : blob;
    await db.put('photos', { ...meta, blob, thumb } as Photo);
    added.photos += 1;
  }
  for (const a of manifest.audios) {
    step();
    if (isDeleted(a.id) || isDeleted(a.pinId) || !(await pinExists(a.pinId))) continue;
    if (await db.getKey('audios', a.id)) continue;
    const { file, ...meta } = a;
    await db.put('audios', { ...meta, blob: blobs.get(file)! } as AudioNote);
    added.audios += 1;
  }

  // 6) 점검 정보(가져온 뒤 바뀐 것이 없으므로 '파일로 만든 뒤 바뀐 기록 없음' 상태로 둔다)
  // 단, 이 기기에 아직 파일로 만들지 않은 변경이 있었다면 그 표시는 그대로 남긴다.
  const incoming = manifest.project;
  const base = existingProject && existingProject.updatedAt >= incoming.updatedAt ? existingProject : incoming;
  // 이름·점검일은 그것을 고친 시각(metaUpdatedAt, 없으면 만든 때)으로 — 기록만 고친 기기의 옛 이름이 새 이름을 덮지 않게.
  // 시각이 같으면(둘 다 옛 판 점검) 예전 규칙(늦게 고친 쪽) 그대로.
  const metaAt = (p: Project) => p.metaUpdatedAt ?? p.createdAt;
  const metaFrom = existingProject && metaAt(existingProject) !== metaAt(incoming) ? (metaAt(existingProject) > metaAt(incoming) ? existingProject : incoming) : base;
  const metaTimes = [existingProject?.metaUpdatedAt, incoming.metaUpdatedAt].filter((v): v is number => v !== undefined);
  // 고친 시각은 꼭 올라가게 — 이 기기 시계가 뒤로 갔어도 서버 올리기가 「이미 올라감」으로 보고 가져온 기록을 안 보내는 일이 없게(2026-12-18 재검토)
  const now = Math.max(Date.now(), (existingProject?.updatedAt ?? -Infinity) + 1);
  const localPending = !!existingProject && existingProject.updatedAt > (existingProject.lastExportedAt ?? 0);
  await db.put('projects', {
    ...base,
    name: metaFrom.name,
    date: metaFrom.date,
    metaUpdatedAt: metaTimes.length ? Math.max(...metaTimes) : undefined,
    createdAt: existingProject?.createdAt ?? incoming.createdAt,
    updatedAt: now,
    lastExportedAt: localPending ? existingProject!.lastExportedAt : now,
    // 「서버에서 점검 받기」 표시는 이 기기 것 — 가져온 파일 쪽이 늦어도 지킨다(받은 층 고치기 막기)
    pulledAt: existingProject?.pulledAt,
  });
  step();
  emitChange(projectId);
  return { projectId, projectName: metaFrom.name, merged, added, renumbered, deleted, missingInPackage: manifest.missing?.length ?? 0 };
}
