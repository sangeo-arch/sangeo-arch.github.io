/** 2026-12-02 적대적 검토에서 나온 문제들 — 다시 생기지 않게 */
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import * as db from '../src/lib/db';
import { exportProjectPackage, importProjectPackage } from '../src/lib/pkg';
import { buildCsv, buildReport } from '../src/lib/report';
import { buildStoredZip, readZip } from '../src/lib/zip';
import type { Pin } from '../src/lib/types';

type G = { indexedDB: IDBFactory };
const g = globalThis as unknown as G;
const fresh = () => {
  db.resetDbConnection();
  g.indexedDB = new IDBFactory();
  return g.indexedDB;
};
const use = (f: IDBFactory) => {
  db.resetDbConnection();
  g.indexedDB = f;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function seed(name = '한빛빌딩') {
  const p = await db.createProject(name, '2026-12-02');
  const now = Date.now();
  await db.putSheet({ id: `s-${p.id.slice(0, 8)}`, projectId: p.id, name: '1층', order: 0, blob: new Blob([new Uint8Array([1])], { type: 'image/png' }), mime: 'image/png', width: 10, height: 10, createdAt: now, updatedAt: now });
  const pin: Pin = { id: `P-${p.id.slice(0, 8)}`, projectId: p.id, sheetId: `s-${p.id.slice(0, 8)}`, number: 1, x: 0.5, y: 0.5, location: 'loc', memo: 'm', createdAt: now, updatedAt: now };
  await db.putPin(pin);
  return { p, pin };
}

describe('검토 지적 고침', () => {
  beforeEach(() => {
    fresh();
  });

  it('지운 기록을 받았지만 이 기기에서 더 나중에 고친 핀은 남기고, 이후 다른 기기의 새 내용도 받는다', async () => {
    const A = g.indexedDB;
    const { p, pin } = await seed();
    const base = await exportProjectPackage(p.id);
    const B = fresh();
    await importProjectPackage(base.blob);
    const PC = fresh();
    await importProjectPackage(base.blob);

    use(A);
    await sleep(5);
    await db.deletePin(pin.id);
    const fromA = await exportProjectPackage(p.id);

    use(PC);
    await sleep(5);
    await db.updatePin(pin.id, { memo: 'PC에서 고침' });
    await importProjectPackage(fromA.blob);
    expect((await db.getPin(pin.id))?.memo).toBe('PC에서 고침');

    use(B);
    await sleep(5);
    await db.addPhoto({ id: 'ph-b', projectId: p.id, pinId: pin.id, blob: new Blob([new Uint8Array([7, 7])], { type: 'image/jpeg' }), thumb: new Blob([new Uint8Array([7])], { type: 'image/jpeg' }), mime: 'image/jpeg', origName: 'b.jpg', size: 2, takenAt: Date.now(), createdAt: Date.now() });
    await db.updatePin(pin.id, { memo: 'B에서 가장 나중에 고침' });
    const fromB = await exportProjectPackage(p.id);

    use(PC);
    const res = await importProjectPackage(fromB.blob);
    expect(res.added.photos).toBe(1);
    const d = (await db.loadProjectData(p.id))!;
    expect(d.pins.map((x) => x.memo)).toEqual(['B에서 가장 나중에 고침']);
    expect(d.photos.length).toBe(1);
  });

  it('위치·메모를 동시에 저장해도 둘 다 남는다', async () => {
    const { pin } = await seed();
    await Promise.all([db.updatePin(pin.id, { location: '새 위치' }), db.updatePin(pin.id, { memo: '새 메모' })]);
    const after = await db.getPin(pin.id);
    expect([after?.location, after?.memo]).toEqual(['새 위치', '새 메모']);
  });

  it('CSV: = + - @ 로 시작하는 글은 수식이 되지 않게', async () => {
    const { p, pin } = await seed();
    await db.updatePin(pin.id, { memo: '-누수 흔적', location: '=1+1' });
    const d = (await db.loadProjectData(p.id))!;
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(new Uint8Array(await buildCsv(buildReport(d)).arrayBuffer()));
    const row = text.split('\r\n')[1];
    expect(row).toContain(', =1+1,');
    expect(row).toContain(', -누수 흔적,');
  });

  it('압축을 풀었다가 폴더째 다시 묶은 파일도 연다', async () => {
    const { p } = await seed();
    const { blob } = await exportProjectPackage(p.id);
    const entries = await readZip(blob);
    const rezipped = await buildStoredZip(await Promise.all([...entries.values()].map(async (e) => ({ path: `점검기록 폴더/${e.path}`, data: await e.blob() }))));
    fresh();
    const res = await importProjectPackage(rezipped);
    expect(res.added.pins).toBe(1);
  });

  it('옮기다 깨진 파일은 들이지 않는다(CRC 확인)', async () => {
    const { p, pin } = await seed();
    await db.addPhoto({ id: 'ph1', projectId: p.id, pinId: pin.id, blob: new Blob([new Uint8Array(5000).fill(42)], { type: 'image/jpeg' }), thumb: new Blob([new Uint8Array([1])], { type: 'image/jpeg' }), mime: 'image/jpeg', origName: 'a.jpg', size: 5000, takenAt: 1, createdAt: 1 });
    const { blob } = await exportProjectPackage(p.id);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    // 사진 내용(42가 길게 이어진 곳) 한가운데 한 바이트를 바꾼다
    // (100바이트가 모두 42인지 본다 — 양 끝만 보면 파일에 적힌 시각이 우연히 42일 때 사진이 아닌 곳을 바꿔, 가끔 떨어졌다)
    const run = new Uint8Array(100).fill(42).join();
    let i = bytes.length - 1;
    for (let k = 0; k < bytes.length - 100; k++) if (bytes[k] === 42 && bytes.subarray(k, k + 100).join() === run) { i = k + 50; break; }
    bytes[i] = 43;
    fresh();
    await expect(importProjectPackage(new Blob([bytes]))).rejects.toThrow(/깨졌어요/);
    expect(await db.listProjects()).toEqual([]);
  });

  it('다른 점검의 기록을 지우는 지운 기록은 무시한다', async () => {
    const { p } = await seed('가');
    const other = await seed('나');
    const { blob } = await exportProjectPackage(p.id);
    // 파일 안 목록을 조작: 다른 점검의 핀 id 를 지운 기록으로 넣는다
    const entries = await readZip(blob);
    const manifest = JSON.parse(await (await entries.get('inspection.json')!.blob()).text());
    manifest.tombstones.push({ id: other.pin.id, projectId: p.id, kind: 'pin', deletedAt: Date.now() + 100000 });
    const files = await Promise.all(
      [...entries.values()].map(async (e) => ({ path: e.path, data: e.path === 'inspection.json' ? new Blob([JSON.stringify(manifest)]) : await e.blob() })),
    );
    await importProjectPackage(await buildStoredZip(files));
    expect(await db.getPin(other.pin.id)).toBeTruthy();
  });

  it('그림이 아닌 형식(html 등)으로 적힌 사진은 그 형식으로 들이지 않는다', async () => {
    const { p, pin } = await seed();
    await db.addPhoto({ id: 'ph-x', projectId: p.id, pinId: pin.id, blob: new Blob(['<script>alert(1)</script>'], { type: 'image/jpeg' }), thumb: new Blob([new Uint8Array([1])], { type: 'image/jpeg' }), mime: 'image/jpeg', origName: 'x.jpg', size: 25, takenAt: 1, createdAt: 1 });
    const { blob } = await exportProjectPackage(p.id);
    const entries = await readZip(blob);
    const manifest = JSON.parse(await (await entries.get('inspection.json')!.blob()).text());
    manifest.photos[0].mime = 'text/html';
    const files = await Promise.all(
      [...entries.values()].map(async (e) => ({ path: e.path, data: e.path === 'inspection.json' ? new Blob([JSON.stringify(manifest)]) : await e.blob() })),
    );
    fresh();
    await importProjectPackage(await buildStoredZip(files));
    const d = (await db.loadProjectData(p.id))!;
    expect(d.photos[0].mime).toBe('application/octet-stream');
  });
});
