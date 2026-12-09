/**
 * 기기 안 저장소(IndexedDB). 서버 없이 이 브라우저 안에만 저장한다.
 * 저장할 때마다 점검(project)의 updatedAt 을 올려 "파일로 내보내지 않은 변경"을 알 수 있게 한다.
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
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

async function touch(projectId: string, at = Date.now()): Promise<void> {
  const db = await getDb();
  const p = await db.get('projects', projectId);
  if (p) await db.put('projects', { ...p, updatedAt: Math.max(at, p.updatedAt + 1) });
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
  const p: Project = { id: newId(), name: name.trim(), date, createdAt: now, updatedAt: now };
  await (await getDb()).put('projects', p);
  emitChange(p.id);
  return p;
}

export async function updateProject(id: string, patch: Partial<Pick<Project, 'name' | 'date'>>): Promise<void> {
  const db = await getDb();
  const p = await db.get('projects', id);
  if (!p) return;
  await db.put('projects', { ...p, ...patch, updatedAt: Date.now() });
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
export async function deleteProject(id: string): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(['projects', 'sheets', 'pins', 'photos', 'audios', 'tombstones'], 'readwrite');
  for (const store of ['sheets', 'pins', 'photos', 'audios', 'tombstones'] as const) {
    const keys = await tx.objectStore(store).index('projectId').getAllKeys(id);
    for (const k of keys) await tx.objectStore(store).delete(k);
  }
  await tx.objectStore('projects').delete(id);
  await tx.done;
  emitChange(id);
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
  await (await getDb()).put('sheets', sheet);
  await touch(sheet.projectId, sheet.updatedAt);
  emitChange(sheet.projectId);
}

export async function renameSheet(id: string, name: string): Promise<void> {
  const db = await getDb();
  const s = await db.get('sheets', id);
  if (!s) return;
  await putSheet({ ...s, name: name.trim() || s.name, updatedAt: Date.now() });
}

export async function reorderSheets(projectId: string, orderedIds: string[]): Promise<void> {
  const db = await getDb();
  const now = Date.now();
  const tx = db.transaction('sheets', 'readwrite');
  for (let i = 0; i < orderedIds.length; i++) {
    const s = await tx.store.get(orderedIds[i]);
    if (s && s.order !== i) await tx.store.put({ ...s, order: i, updatedAt: now });
  }
  await tx.done;
  await touch(projectId, now);
  emitChange(projectId);
}

async function addTombstone(projectId: string, kind: ItemKind, id: string, at: number): Promise<void> {
  await (await getDb()).put('tombstones', { id, projectId, kind, deletedAt: at });
}

/** 도면과 그 위의 핀·사진·녹음을 지운다. */
export async function deleteSheet(id: string): Promise<void> {
  const db = await getDb();
  const s = await db.get('sheets', id);
  if (!s) return;
  const now = Date.now();
  const pins = await db.getAllFromIndex('pins', 'sheetId', id);
  for (const p of pins) await deletePinInternal(p, now);
  await db.delete('sheets', id);
  await addTombstone(s.projectId, 'sheet', id, now);
  await touch(s.projectId, now);
  emitChange(s.projectId);
}

// ── 핀 ───────────────────────────────────────────────
export async function putPin(pin: Pin): Promise<void> {
  await (await getDb()).put('pins', pin);
  await touch(pin.projectId, pin.updatedAt);
  emitChange(pin.projectId);
}

export async function getPin(id: string): Promise<Pin | undefined> {
  return (await getDb()).get('pins', id);
}

export async function updatePin(id: string, patch: Partial<Pick<Pin, 'location' | 'memo' | 'x' | 'y' | 'number' | 'place' | 'method' | 'reason' | 'measures'>>): Promise<Pin | undefined> {
  const db = await getDb();
  // 읽기와 쓰기를 한 거래 안에서 — 위치·메모가 동시에 저장돼도 서로 덮지 않게
  const tx = db.transaction('pins', 'readwrite');
  const p = await tx.store.get(id);
  if (!p) {
    await tx.done;
    return undefined;
  }
  const next = { ...p, ...patch, updatedAt: Math.max(Date.now(), p.updatedAt + 1) };
  await tx.store.put(next);
  await tx.done;
  await touch(next.projectId, next.updatedAt);
  emitChange(next.projectId);
  return next;
}

/** 사진의 작은 그림·촬영 시각만 나중에 바꾼다(원본은 그대로) */
export async function updatePhoto(id: string, patch: Partial<Pick<Photo, 'thumb' | 'takenAt'>>): Promise<void> {
  const db = await getDb();
  const tx = db.transaction('photos', 'readwrite');
  const ph = await tx.store.get(id);
  if (ph) await tx.store.put({ ...ph, ...patch });
  await tx.done;
  if (ph) emitChange(ph.projectId);
}

async function deletePinInternal(pin: Pin, at: number): Promise<void> {
  const db = await getDb();
  const photos = await db.getAllKeysFromIndex('photos', 'pinId', pin.id);
  for (const k of photos) {
    await db.delete('photos', k);
    await addTombstone(pin.projectId, 'photo', k, at);
  }
  const audios = await db.getAllKeysFromIndex('audios', 'pinId', pin.id);
  for (const k of audios) {
    await db.delete('audios', k);
    await addTombstone(pin.projectId, 'audio', k, at);
  }
  await db.delete('pins', pin.id);
  await addTombstone(pin.projectId, 'pin', pin.id, at);
}

export async function deletePin(id: string): Promise<void> {
  const db = await getDb();
  const p = await db.get('pins', id);
  if (!p) return;
  const now = Date.now();
  await deletePinInternal(p, now);
  await touch(p.projectId, now);
  emitChange(p.projectId);
}

export async function applyNumbers(projectId: string, changes: Map<string, number>): Promise<void> {
  const db = await getDb();
  const now = Date.now();
  const tx = db.transaction('pins', 'readwrite');
  for (const [id, number] of changes) {
    const p = await tx.store.get(id);
    if (p) await tx.store.put({ ...p, number, updatedAt: Math.max(now, p.updatedAt + 1) });
  }
  await tx.done;
  await touch(projectId, now);
  emitChange(projectId);
}

// ── 사진·녹음 ─────────────────────────────────────────
export async function addPhoto(photo: Photo): Promise<void> {
  await (await getDb()).put('photos', photo);
  await touch(photo.projectId, photo.createdAt);
  emitChange(photo.projectId);
}

export async function deletePhoto(id: string): Promise<void> {
  const db = await getDb();
  const ph = await db.get('photos', id);
  if (!ph) return;
  const now = Date.now();
  await db.delete('photos', id);
  await addTombstone(ph.projectId, 'photo', id, now);
  await touch(ph.projectId, now);
  emitChange(ph.projectId);
}

export async function addAudio(a: AudioNote): Promise<void> {
  await (await getDb()).put('audios', a);
  await touch(a.projectId, a.createdAt);
  emitChange(a.projectId);
}

export async function deleteAudio(id: string): Promise<void> {
  const db = await getDb();
  const a = await db.get('audios', id);
  if (!a) return;
  const now = Date.now();
  await db.delete('audios', id);
  await addTombstone(a.projectId, 'audio', id, now);
  await touch(a.projectId, now);
  emitChange(a.projectId);
}

export async function listTombstones(projectId: string): Promise<Tombstone[]> {
  return (await getDb()).getAllFromIndex('tombstones', 'projectId', projectId);
}
