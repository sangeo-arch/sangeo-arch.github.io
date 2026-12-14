/**
 * 기기 안 저장소(IndexedDB). 서버 없이 이 브라우저 안에만 저장한다.
 * 저장할 때마다 점검(project)의 updatedAt 을 올려 "파일로 내보내지 않은 변경"을 알 수 있게 한다.
 */
import { openDB, type DBSchema, type IDBPDatabase, type IDBPTransaction } from 'idb';
import type { AudioNote, ItemKind, Photo, Pin, Project, ProjectData, Sheet, Tombstone } from './types';

interface InspectDB extends DBSchema {
  projects: { key: string; value: Project };
  sheets: { key: string; value: Sheet; indexes: { projectId: string } };
  pins: { key: string; value: Pin; indexes: { projectId: string; sheetId: string } };
  photos: { key: string; value: Photo; indexes: { projectId: string; pinId: string } };
  audios: { key: string; value: AudioNote; indexes: { projectId: string; pinId: string } };
  tombstones: { key: string; value: Tombstone; indexes: { projectId: string } };
}

export const DB_NAME = 'theboda-inspection';
let dbPromise: Promise<IDBPDatabase<InspectDB>> | null = null;

export function getDb(): Promise<IDBPDatabase<InspectDB>> {
  dbPromise ??= openDB<InspectDB>(DB_NAME, 1, {
    upgrade(db, oldVersion) {
      // 저장소 모양을 바꿀 땐 판 번호를 올리고 `if (oldVersion < 2) { … }` 를 아래에 더한다.
      if (oldVersion >= 1) return;
      db.createObjectStore('projects', { keyPath: 'id' });
      const sheets = db.createObjectStore('sheets', { keyPath: 'id' });
      sheets.createIndex('projectId', 'projectId');
      const pins = db.createObjectStore('pins', { keyPath: 'id' });
      pins.createIndex('projectId', 'projectId');
      pins.createIndex('sheetId', 'sheetId');
      const photos = db.createObjectStore('photos', { keyPath: 'id' });
      photos.createIndex('projectId', 'projectId');
      photos.createIndex('pinId', 'pinId');
      const audios = db.createObjectStore('audios', { keyPath: 'id' });
      audios.createIndex('projectId', 'projectId');
      audios.createIndex('pinId', 'pinId');
      const tomb = db.createObjectStore('tombstones', { keyPath: 'id' });
      tomb.createIndex('projectId', 'projectId');
    },
    blocking() {
      // 다른 탭에서 새 버전을 열려고 하면 이 연결을 닫아 준다.
      dbPromise?.then((d) => d.close());
      dbPromise = null;
    },
    terminated() {
      // 아이폰 등에서 브라우저가 연결을 끊으면 다음 저장 때 다시 연다.
      dbPromise = null;
    },
  });
  const p = dbPromise;
  // 여는 데 실패하면 다음번에 다시 시도할 수 있게 비워 둔다
  p.catch(() => {
    if (dbPromise === p) dbPromise = null;
  });
  return p;
}

/** 테스트에서 DB를 새로 열 때 */
export function resetDbConnection(): void {
  dbPromise?.then((d) => d.close());
  dbPromise = null;
}

// ── 바뀜 알림 ────────────────────────────────────────────
type Listener = (projectId: string | null) => void;
const listeners = new Set<Listener>();
export function onDbChange(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
export function emitChange(projectId: string | null): void {
  for (const fn of listeners) fn(projectId);
}

export function newId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

type StoreName = 'projects' | 'sheets' | 'pins' | 'photos' | 'audios' | 'tombstones';
type WriteTx = IDBPTransaction<InspectDB, StoreName[], 'readwrite'>;

/** 여러 저장소를 한 거래로 쓴다(점검 시각 올리기까지 같이 — 기록만 저장되고 시각은 안 올라가는 일이 없게) */
async function writeTx<T>(stores: StoreName[], fn: (tx: WriteTx) => Promise<T>): Promise<T> {
  const db = await getDb();
  const tx = db.transaction(Array.from(new Set<StoreName>([...stores, 'projects'])), 'readwrite');
  const out = await fn(tx);
  await tx.done;
  return out;
}

/** 거래 안에서 점검 updatedAt 올리기 — 「서버가 받은 기록」·「PC로 보낼 파일」 판단의 기준 */
async function touchIn(tx: WriteTx, projectId: string, at = Date.now()): Promise<void> {
  const ps = tx.objectStore('projects');
  const p = await ps.get(projectId);
  if (p) await ps.put({ ...p, updatedAt: Math.max(at, p.updatedAt + 1) });
}

// ── 점검 ──────────────────────────────────────────────
export async function listProjects(): Promise<Project[]> {
  const db = await getDb();
  const all = await db.getAll('projects');
  return all.sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
}

export async function getProject(id: string): Promise<Project | undefined> {
  return (await getDb()).get('projects', id);
}

export async function createProject(name: string, date: string): Promise<Project> {
  const now = Date.now();
  const p: Project = { id: newId(), name: name.trim(), date, createdAt: now, updatedAt: now, metaUpdatedAt: now };
  await (await getDb()).put('projects', p);
  emitChange(p.id);
  return p;
}

export async function updateProject(id: string, patch: Partial<Pick<Project, 'name' | 'date'>>): Promise<void> {
  const db = await getDb();
  const tx = db.transaction('projects', 'readwrite');
  const p = await tx.store.get(id);
  if (!p) {
    await tx.done;
    return;
  }
  const now = Date.now();
  // 이름·점검일은 따로 metaUpdatedAt 으로(기록 하나만 고쳐도 updatedAt 은 올라가 옛 이름이 새 이름을 덮는 일 방지)
  await tx.store.put({ ...p, ...patch, updatedAt: Math.max(now, p.updatedAt + 1), metaUpdatedAt: Math.max(now, (p.metaUpdatedAt ?? 0) + 1) });
  await tx.done;
  emitChange(id);
}

export async function markExported(id: string): Promise<void> {
  const db = await getDb();
  const p = await db.get('projects', id);
  if (!p) return;
  await db.put('projects', { ...p, lastExportedAt: Math.max(Date.now(), p.updatedAt) });
  emitChange(id);
}

/** 점검 하나와 그 안의 모든 기록을 이 기기에서 지운다. */
/** 점검 지우기. ifUpdatedAt 을 주면 같은 거래 안에서 점검 updatedAt 이 그 값일 때만 지운다(아니면 false) */
export async function deleteProject(id: string, opts: { ifUpdatedAt?: number } = {}): Promise<boolean> {
  const db = await getDb();
  const tx = db.transaction(['projects', 'sheets', 'pins', 'photos', 'audios', 'tombstones'], 'readwrite');
  if (opts.ifUpdatedAt !== undefined) {
    const cur = await tx.objectStore('projects').get(id);
    if (!cur || cur.updatedAt !== opts.ifUpdatedAt) {
      tx.abort();
      await tx.done.catch(() => {});
      return false;
    }
  }
  for (const store of ['sheets', 'pins', 'photos', 'audios', 'tombstones'] as const) {
    const keys = await tx.objectStore(store).index('projectId').getAllKeys(id);
    for (const k of keys) await tx.objectStore(store).delete(k);
  }
  await tx.objectStore('projects').delete(id);
  await tx.done;
  emitChange(id);
  return true;
}

export async function loadProjectData(id: string): Promise<ProjectData | null> {
  const db = await getDb();
  const project = await db.get('projects', id);
  if (!project) return null;
  const [sheets, pins, photos, audios] = await Promise.all([
    db.getAllFromIndex('sheets', 'projectId', id),
    db.getAllFromIndex('pins', 'projectId', id),
    db.getAllFromIndex('photos', 'projectId', id),
    db.getAllFromIndex('audios', 'projectId', id),
  ]);
  sheets.sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);
  pins.sort((a, b) => a.number - b.number);
  photos.sort((a, b) => a.createdAt - b.createdAt);
  audios.sort((a, b) => a.createdAt - b.createdAt);
  return { project, sheets, pins, photos, audios };
}

export interface ProjectSummary {
  sheets: number;
  pins: number;
  photos: number;
  audios: number;
  bytes: number;
}

export async function summarizeProject(id: string): Promise<ProjectSummary> {
  const db = await getDb();
  const [sheets, pins, photos, audios] = await Promise.all([
    db.getAllFromIndex('sheets', 'projectId', id),
    db.countFromIndex('pins', 'projectId', id),
    db.getAllFromIndex('photos', 'projectId', id),
    db.getAllFromIndex('audios', 'projectId', id),
  ]);
  const bytes =
    sheets.reduce((s, x) => s + x.blob.size, 0) +
    photos.reduce((s, x) => s + x.blob.size + x.thumb.size, 0) +
    audios.reduce((s, x) => s + x.blob.size, 0);
  return { sheets: sheets.length, pins, photos: photos.length, audios: audios.length, bytes };
}

// ── 도면 ──────────────────────────────────────────────
export async function putSheet(sheet: Sheet): Promise<void> {
  await writeTx(['sheets'], async (tx) => {
    await tx.objectStore('sheets').put(sheet);
    await touchIn(tx, sheet.projectId, sheet.updatedAt);
  });
  emitChange(sheet.projectId);
}

export async function renameSheet(id: string, name: string): Promise<void> {
  const db = await getDb();
  const s = await db.get('sheets', id);
  if (!s) return;
  // 휴대폰 시계가 뒤로 맞춰져도 고친 것이 이기게(서버는 늦은 쪽을 고름)
  await putSheet({ ...s, name: name.trim() || s.name, updatedAt: Math.max(Date.now(), s.updatedAt + 1) });
}

export async function reorderSheets(projectId: string, orderedIds: string[]): Promise<void> {
  const now = Date.now();
  await writeTx(['sheets'], async (tx) => {
    const store = tx.objectStore('sheets');
    for (let i = 0; i < orderedIds.length; i++) {
      const s = await store.get(orderedIds[i]);
      if (s && s.order !== i) await store.put({ ...s, order: i, updatedAt: Math.max(now, s.updatedAt + 1) });
    }
    await touchIn(tx, projectId, now);
  });
  emitChange(projectId);
}

async function addTombstoneIn(tx: WriteTx, projectId: string, kind: ItemKind, id: string, at: number): Promise<void> {
  await tx.objectStore('tombstones').put({ id, projectId, kind, deletedAt: at });
}

const ALL_STORES: StoreName[] = ['sheets', 'pins', 'photos', 'audios', 'tombstones'];

/** 도면과 그 위의 핀·사진·녹음을 지운다. */
export async function deleteSheet(id: string): Promise<void> {
  const projectId = await writeTx(ALL_STORES, async (tx) => {
    const s = await tx.objectStore('sheets').get(id);
    if (!s) return null;
    const now = Date.now();
    const pins = await tx.objectStore('pins').index('sheetId').getAll(id);
    for (const p of pins) await deletePinIn(tx, p, now);
    await tx.objectStore('sheets').delete(id);
    await addTombstoneIn(tx, s.projectId, 'sheet', id, now);
    await touchIn(tx, s.projectId, now);
    return s.projectId;
  });
  if (projectId) emitChange(projectId);
}

// ── 핀 ───────────────────────────────────────────────
export async function putPin(pin: Pin): Promise<void> {
  await writeTx(['pins'], async (tx) => {
    await tx.objectStore('pins').put(pin);
    await touchIn(tx, pin.projectId, pin.updatedAt);
  });
  emitChange(pin.projectId);
}

/** 한 핀의 사진·녹음 수(기기에 저장된 것) */
export async function countPinFiles(pinId: string): Promise<{ photos: number; audios: number }> {
  const d = await getDb();
  const [photos, audios] = await Promise.all([d.countFromIndex('photos', 'pinId', pinId), d.countFromIndex('audios', 'pinId', pinId)]);
  return { photos, audios };
}

export async function getPin(id: string): Promise<Pin | undefined> {
  return (await getDb()).get('pins', id);
}

export async function updatePin(id: string, patch: Partial<Pick<Pin, 'location' | 'memo' | 'x' | 'y' | 'number' | 'parts' | 'place' | 'method' | 'reason' | 'measures'>>): Promise<Pin | undefined> {
  // 읽기와 쓰기를 한 거래 안에서 — 위치·메모가 동시에 저장돼도 서로 덮지 않게(점검 시각도 같은 거래)
  const next = await writeTx(['pins'], async (tx) => {
    const store = tx.objectStore('pins');
    const p = await store.get(id);
    if (!p) return undefined;
    const n = { ...p, ...patch, updatedAt: Math.max(Date.now(), p.updatedAt + 1) };
    await store.put(n);
    await touchIn(tx, n.projectId, n.updatedAt);
    return n;
  });
  if (next) emitChange(next.projectId);
  return next;
}

/** 사진의 작은 그림·촬영 시각만 나중에 바꾼다(원본은 그대로). 바뀐 촬영 시각도 서버로 가게 점검 시각을 올린다 */
export async function updatePhoto(id: string, patch: Partial<Pick<Photo, 'thumb' | 'takenAt'>>): Promise<void> {
  const ph = await writeTx(['photos'], async (tx) => {
    const store = tx.objectStore('photos');
    const cur = await store.get(id);
    if (!cur) return undefined;
    const now = Date.now();
    await store.put({ ...cur, ...patch, updatedAt: Math.max(now, (cur.updatedAt ?? cur.createdAt) + 1) });
    await touchIn(tx, cur.projectId, now);
    return cur;
  });
  if (ph) emitChange(ph.projectId);
}

async function deletePinIn(tx: WriteTx, pin: Pin, at: number): Promise<void> {
  const photos = await tx.objectStore('photos').index('pinId').getAllKeys(pin.id);
  for (const k of photos) {
    await tx.objectStore('photos').delete(k);
    await addTombstoneIn(tx, pin.projectId, 'photo', k, at);
  }
  const audios = await tx.objectStore('audios').index('pinId').getAllKeys(pin.id);
  for (const k of audios) {
    await tx.objectStore('audios').delete(k);
    await addTombstoneIn(tx, pin.projectId, 'audio', k, at);
  }
  await tx.objectStore('pins').delete(pin.id);
  await addTombstoneIn(tx, pin.projectId, 'pin', pin.id, at);
}

export async function deletePin(id: string): Promise<void> {
  const projectId = await writeTx(ALL_STORES, async (tx) => {
    const p = await tx.objectStore('pins').get(id);
    if (!p) return null;
    const now = Date.now();
    await deletePinIn(tx, p, now);
    await touchIn(tx, p.projectId, now);
    return p.projectId;
  });
  if (projectId) emitChange(projectId);
}

export async function applyNumbers(projectId: string, changes: Map<string, number>): Promise<void> {
  const now = Date.now();
  await writeTx(['pins'], async (tx) => {
    const store = tx.objectStore('pins');
    for (const [id, number] of changes) {
      const p = await store.get(id);
      if (p) await store.put({ ...p, number, updatedAt: Math.max(now, p.updatedAt + 1) });
    }
    await touchIn(tx, projectId, now);
  });
  emitChange(projectId);
}

// ── 사진·녹음 ─────────────────────────────────────────
export async function addPhoto(photo: Photo): Promise<void> {
  await writeTx(['photos'], async (tx) => {
    await tx.objectStore('photos').put(photo);
    await touchIn(tx, photo.projectId, photo.createdAt);
  });
  emitChange(photo.projectId);
}

export async function deletePhoto(id: string): Promise<void> {
  const projectId = await writeTx(['photos', 'tombstones'], async (tx) => {
    const ph = await tx.objectStore('photos').get(id);
    if (!ph) return null;
    const now = Date.now();
    await tx.objectStore('photos').delete(id);
    await addTombstoneIn(tx, ph.projectId, 'photo', id, now);
    await touchIn(tx, ph.projectId, now);
    return ph.projectId;
  });
  if (projectId) emitChange(projectId);
}

export async function addAudio(a: AudioNote): Promise<void> {
  await writeTx(['audios'], async (tx) => {
    await tx.objectStore('audios').put(a);
    await touchIn(tx, a.projectId, a.createdAt);
  });
  emitChange(a.projectId);
}

export async function deleteAudio(id: string): Promise<void> {
  const projectId = await writeTx(['audios', 'tombstones'], async (tx) => {
    const a = await tx.objectStore('audios').get(id);
    if (!a) return null;
    const now = Date.now();
    await tx.objectStore('audios').delete(id);
    await addTombstoneIn(tx, a.projectId, 'audio', id, now);
    await touchIn(tx, a.projectId, now);
    return a.projectId;
  });
  if (projectId) emitChange(projectId);
}

export async function listTombstones(projectId: string): Promise<Tombstone[]> {
  return (await getDb()).getAllFromIndex('tombstones', 'projectId', projectId);
}
