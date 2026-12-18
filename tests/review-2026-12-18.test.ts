/** 2026-12-18 재검토에서 고친 것 — 사진이 사라지거나 지운 것이 되살아나거나 「보냄」이 틀리지 않는지 */
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import * as db from '../src/lib/db';
import { exportProjectPackage, importProjectPackage } from '../src/lib/pkg';
import { savePhotoFiles, savePhotoFilesKeep } from '../src/lib/savePhotos';

const g = globalThis as unknown as { indexedDB: IDBFactory };
const fresh = () => {
  db.resetDbConnection();
  return (g.indexedDB = new IDBFactory());
};
const use = (f: IDBFactory) => {
  db.resetDbConnection();
  g.indexedDB = f;
};
const jpg = (n: number) => new Blob([new Uint8Array([0xff, 0xd8, n])], { type: 'image/jpeg' });
const file = (name: string, n = 1) => new File([jpg(n)], name, { type: 'image/jpeg', lastModified: 1_000 });

async function seed() {
  const p = await db.createProject('한빛빌딩', '2026-12-18');
  const now = Date.now();
  const sheet = { id: db.newId(), projectId: p.id, name: '1층', order: 0, blob: jpg(9), mime: 'image/jpeg', width: 10, height: 10, createdAt: now, updatedAt: now };
  await db.putSheet(sheet);
  return { pid: p.id, sid: sheet.id };
}
const load = async (pid: string) => (await db.loadProjectData(pid))!;
const tombOf = async (pid: string, id: string) => (await db.listTombstones(pid)).find((t) => t.id === id)!;

beforeEach(() => {
  fresh();
});

describe('저장하지 못한 사진을 버리지 않는다', () => {
  it('층이 지워져 저장하지 못하면 사진을 번호·갈 곳과 함께 돌려준다(사진 아닌 파일은 뺌)', async () => {
    const { pid, sid } = await seed();
    await db.deleteSheet(sid);
    const r = await savePhotoFilesKeep([file('a.jpg'), new File(['x'], 'memo.txt', { type: 'text/plain' }), file('b.jpg', 2)], { sheetId: sid });
    expect(r.saved).toBe(0);
    expect(r.unsaved.map((u) => u.file.name)).toEqual(['a.jpg', 'b.jpg']);
    expect(r.unsaved.every((u) => u.id && u.to.sheetId === sid)).toBe(true);
    expect(String((r.error as Error).message)).toContain('층이 지워져');
    expect((await load(pid)).photos).toHaveLength(0);
    // 앱 안 카메라가 쓰는 쪽은 예전처럼 오류를 던진다
    await expect(savePhotoFiles([file('c.jpg')], { sheetId: sid })).rejects.toThrow('층이 지워져');
  });

  it('다시 저장은 같은 번호라 두 번 눌러도 한 장', async () => {
    const { pid, sid } = await seed();
    const ids = ['photo-keep-0001'];
    await savePhotoFilesKeep([file('a.jpg')], { sheetId: sid }, ids);
    await savePhotoFilesKeep([file('a.jpg')], { sheetId: sid }, ids);
    expect((await load(pid)).photos.map((p) => p.id)).toEqual(ids);
  });
});

describe('지운 기록의 시각은 그 기록보다 늦다(시계가 늦은 휴대폰에서 지워도 되살아나지 않게)', () => {
  const ahead = () => Date.now() + 10 * 60_000;

  it('사진·녹음·핀·층', async () => {
    const { pid, sid } = await seed();
    const at = ahead();
    const pin = { id: db.newId(), projectId: pid, sheetId: sid, number: 1, x: 0.5, y: 0.5, location: '', memo: '', createdAt: at, updatedAt: at };
    await db.putPin(pin);
    await db.addPhotoTo({ sheetId: sid, pinId: pin.id }, { id: 'photo-late-0001', blob: jpg(1), thumb: jpg(1), mime: 'image/jpeg', origName: 'a.jpg', size: 3, takenAt: at, createdAt: at, updatedAt: at + 5 });
    await db.addAudio({ id: 'audio-late-0001', projectId: pid, pinId: pin.id, blob: new Blob([new Uint8Array(4)], { type: 'audio/webm' }), mime: 'audio/webm', durationMs: 1000, createdAt: at + 7 });

    await db.deletePhoto('photo-late-0001');
    expect((await tombOf(pid, 'photo-late-0001')).deletedAt).toBeGreaterThan(at + 5);
    await db.deleteAudio('audio-late-0001');
    expect((await tombOf(pid, 'audio-late-0001')).deletedAt).toBeGreaterThan(at + 7);
    await db.deletePin(pin.id);
    expect((await tombOf(pid, pin.id)).deletedAt).toBeGreaterThan(at);

    const sheetAt = ahead() + 60_000;
    const s2 = { id: db.newId(), projectId: pid, name: '2층', order: 1, blob: jpg(8), mime: 'image/jpeg', width: 10, height: 10, createdAt: sheetAt, updatedAt: sheetAt };
    await db.putSheet(s2);
    await db.addPhotoTo({ sheetId: s2.id }, { id: 'photo-late-0002', blob: jpg(2), thumb: jpg(2), mime: 'image/jpeg', origName: 'b.jpg', size: 3, takenAt: sheetAt, createdAt: sheetAt, updatedAt: sheetAt + 3 });
    await db.deleteSheet(s2.id);
    expect((await tombOf(pid, s2.id)).deletedAt).toBeGreaterThan(sheetAt);
    expect((await tombOf(pid, 'photo-late-0002')).deletedAt).toBeGreaterThan(sheetAt + 3);
  });

  it('시계가 맞으면 예전처럼 「지금」', async () => {
    const { pid, sid } = await seed();
    await db.addPhotoTo({ sheetId: sid }, { id: 'photo-now-00001', blob: jpg(1), thumb: jpg(1), mime: 'image/jpeg', origName: 'a.jpg', size: 3, takenAt: 1, createdAt: 1 });
    const before = Date.now();
    await db.deletePhoto('photo-now-00001');
    const t = (await tombOf(pid, 'photo-now-00001')).deletedAt;
    expect(t).toBeGreaterThanOrEqual(before);
    expect(t).toBeLessThanOrEqual(Date.now());
  });
});

describe('「PC로 보낼 파일」 보냄 표시', () => {
  it('파일을 만든 뒤 고친 것이 있으면 「보내지 않은 변경」이 남는다', async () => {
    const { pid, sid } = await seed();
    await db.addPhotoTo({ sheetId: sid }, { id: 'photo-exp-00001', blob: jpg(1), thumb: jpg(1), mime: 'image/jpeg', origName: 'a.jpg', size: 3, takenAt: 1, createdAt: Date.now() });
    const made = await exportProjectPackage(pid);
    expect(made.snapshotAt).toBe((await db.getProject(pid))!.updatedAt);
    // 파일을 만든 뒤(공유 창을 보는 사이) 사진을 한 장 더 찍음
    await db.addPhotoTo({ sheetId: sid }, { id: 'photo-exp-00002', blob: jpg(2), thumb: jpg(2), mime: 'image/jpeg', origName: 'b.jpg', size: 3, takenAt: 2, createdAt: Date.now() + 1 });
    await db.markExported(pid, made.snapshotAt);
    const p = (await db.getProject(pid))!;
    expect(p.updatedAt).toBeGreaterThan(p.lastExportedAt!);

    // 바뀐 것이 없으면 「보냄」
    const again = await exportProjectPackage(pid);
    await db.markExported(pid, again.snapshotAt);
    const q = (await db.getProject(pid))!;
    expect(q.lastExportedAt!).toBeGreaterThanOrEqual(q.updatedAt);
  });
});

describe('점검 파일을 열 때 고친 시각은 꼭 올라간다', () => {
  it('이 기기 시계가 뒤로 갔어도(점검 시각이 미래) 가져온 뒤 시각이 더 늦다 → 서버 올리기가 다시 보낸다', async () => {
    const a = fresh();
    const { pid, sid } = await seed();
    await db.addPhotoTo({ sheetId: sid }, { id: 'photo-imp-00001', blob: jpg(1), thumb: jpg(1), mime: 'image/jpeg', origName: 'a.jpg', size: 3, takenAt: 1, createdAt: Date.now() });
    const zip = (await exportProjectPackage(pid)).blob;

    fresh();
    await importProjectPackage(zip);
    // 이 기기에서 시계가 빠를 때 고친 기록 → 점검 시각이 미래
    const future = Date.now() + 60 * 60_000;
    const pin = { id: db.newId(), projectId: pid, sheetId: sid, number: 1, x: 0.5, y: 0.5, location: '', memo: '', createdAt: future, updatedAt: future };
    await db.putPin(pin);
    const before = (await db.getProject(pid))!.updatedAt;
    expect(before).toBeGreaterThanOrEqual(future);
    await importProjectPackage(zip);
    expect((await db.getProject(pid))!.updatedAt).toBeGreaterThan(before);
    use(a);
  });
});
