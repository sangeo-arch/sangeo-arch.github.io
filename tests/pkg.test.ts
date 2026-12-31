import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import { floorPinId, isUnplaced } from '../src/lib/floorPin';
import * as db from '../src/lib/db';
import { exportProjectPackage, importProjectPackage } from '../src/lib/pkg';
import type { Pin } from '../src/lib/types';

type G = { indexedDB: IDBFactory };
const g = globalThis as unknown as G;

async function freshDb() {
  db.resetDbConnection();
  g.indexedDB = new IDBFactory();
}

function useDb(factory: IDBFactory) {
  db.resetDbConnection();
  g.indexedDB = factory;
}

async function seed() {
  const p = await db.createProject('한빛빌딩 본관', '2026-12-02');
  const now = Date.now();
  const sheet = {
    id: db.newId(), projectId: p.id, name: '1층', order: 0,
    blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }), mime: 'image/png',
    width: 100, height: 50, createdAt: now, updatedAt: now,
  };
  await db.putSheet(sheet);
  const pin: Pin = {
    id: db.newId(), projectId: p.id, sheetId: sheet.id, number: 1, x: 0.25, y: 0.75,
    location: '남자 화장실 천장', memo: '얼룩\n누수 의심', createdAt: now, updatedAt: now,
  };
  await db.putPin(pin);
  const photoBytes = new Uint8Array(200_000).map((_, i) => i & 0xff);
  await db.addPhoto({
    id: db.newId(), projectId: p.id, pinId: pin.id,
    blob: new Blob([photoBytes], { type: 'image/jpeg' }), thumb: new Blob([new Uint8Array([9])], { type: 'image/jpeg' }),
    mime: 'image/jpeg', origName: 'IMG_0001.jpg', size: photoBytes.length, takenAt: now, createdAt: now,
  });
  await db.addAudio({
    id: db.newId(), projectId: p.id, pinId: pin.id, blob: new Blob([new Uint8Array([5, 5, 5])], { type: 'audio/webm' }),
    mime: 'audio/webm', durationMs: 3000, createdAt: now,
  });
  return { p, sheet, pin, photoBytes };
}

describe('PC로 보낼 파일', () => {
  beforeEach(freshDb);

  it('내보내고 다른 기기(빈 저장소)에서 그대로 연다', async () => {
    const { p, pin, photoBytes } = await seed();
    const { blob, fileName } = await exportProjectPackage(p.id);
    expect(fileName).toBe('점검기록_한빛빌딩본관_2026-12-02.zip');

    await freshDb();
    const res = await importProjectPackage(blob);
    expect(res.merged).toBe(false);
    expect(res.added).toEqual({ pins: 1, panos: 0, photos: 1, audios: 1, sheets: 1 });
    const data = (await db.loadProjectData(p.id))!;
    expect(data.project.name).toBe('한빛빌딩 본관');
    expect(data.pins[0]).toMatchObject({ id: pin.id, number: 1, x: 0.25, y: 0.75, location: '남자 화장실 천장', memo: '얼룩\n누수 의심' });
    const back = new Uint8Array(await data.photos[0].blob.arrayBuffer());
    expect(back).toEqual(photoBytes);
    expect(data.audios[0].durationMs).toBe(3000);
    expect(data.project.updatedAt).toBeLessThanOrEqual(data.project.lastExportedAt!);
  });

  it('같은 파일을 두 번 열어도 늘어나지 않는다', async () => {
    const { p } = await seed();
    const { blob } = await exportProjectPackage(p.id);
    await freshDb();
    await importProjectPackage(blob);
    const again = await importProjectPackage(blob);
    expect(again.merged).toBe(true);
    expect(again.added).toEqual({ pins: 0, panos: 0, photos: 0, audios: 0, sheets: 0 });
    const data = (await db.loadProjectData(p.id))!;
    expect(data.pins.length).toBe(1);
    expect(data.photos.length).toBe(1);
  });

  it('휴대폰에서 지운 핀은 PC에서도 지워지고(사진은 층 사진으로 남음, 2026-12-16), 새 핀은 더해진다', async () => {
    const { p, sheet, pin } = await seed();
    const first = await exportProjectPackage(p.id);
    const phoneDb = g.indexedDB;
    await freshDb();
    await importProjectPackage(first.blob);
    const pcDb = g.indexedDB;

    useDb(phoneDb);
    await new Promise((r) => setTimeout(r, 5));
    await db.deletePin(pin.id);
    const now = Date.now();
    await db.putPin({ ...pin, id: db.newId(), number: 2, location: '계단', createdAt: now, updatedAt: now });
    await db.putPin({ ...pin, id: db.newId(), number: 3, location: '복도', createdAt: now + 1, updatedAt: now + 1 });
    const second = await exportProjectPackage(p.id);

    useDb(pcDb);
    const res = await importProjectPackage(second.blob);
    expect(res.deleted).toBeGreaterThanOrEqual(1);
    const data = (await db.loadProjectData(p.id))!;
    expect(data.pins.filter((x) => !isUnplaced(x)).map((x) => x.location).sort()).toEqual(['계단', '복도']);
    expect(data.photos.length).toBeGreaterThan(0);
    expect(data.photos.every((x) => x.pinId === floorPinId(sheet.id))).toBe(true);
    expect(data.sheets[0].id).toBe(sheet.id);
  });

  it('두 휴대폰이 같은 번호를 쓰면 가져온 쪽을 뒤 번호로 옮긴다', async () => {
    const { p, pin } = await seed();
    const base = await exportProjectPackage(p.id);
    const phoneA = g.indexedDB;
    await freshDb();
    await importProjectPackage(base.blob);
    const now = Date.now() + 10;
    await db.putPin({ ...pin, id: 'pin-b', number: 2, location: 'B의 핀', createdAt: now, updatedAt: now });
    const fromB = await exportProjectPackage(p.id);

    useDb(phoneA);
    await db.putPin({ ...pin, id: 'pin-a', number: 2, location: 'A의 핀', createdAt: now, updatedAt: now });
    const res = await importProjectPackage(fromB.blob);
    expect(res.renumbered).toBe(1);
    const data = (await db.loadProjectData(p.id))!;
    expect(data.pins.map((x) => `${x.number}:${x.location}`)).toEqual(['1:남자 화장실 천장', '2:A의 핀', '3:B의 핀']);
  });

  it('점검 파일이 아니면 알기 쉬운 오류', async () => {
    await expect(importProjectPackage(new Blob(['nope']))).rejects.toThrow(/zip 파일이 아니/);
  });
});
