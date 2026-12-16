/** 2026-12-16 2차 「바로 찍기」 저장 규칙 — 사진이 사라지지 않는지 (docs/설계-2차-빠른촬영.md) */
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import * as db from '../src/lib/db';
import { floorPinId, isPhoneFloorPin, isUnplaced } from '../src/lib/floorPin';
import { nextPinNumber, renumberSheet, resolveNumberConflicts } from '../src/lib/numbering';
import { floorPin } from '../src/lib/officePhotos';
import { exportProjectPackage, importProjectPackage } from '../src/lib/pkg';
import { buildCsv, buildReport } from '../src/lib/report';
import { readZip } from '../src/lib/zip';
import { computeView, isId, type ServerState, type WirePhoto, type WirePin, type WireTomb } from '../src/shared/sync-model';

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
const photo = (id: string, n = 1, at = Date.now()) => ({ id, blob: jpg(n), thumb: jpg(n), mime: 'image/jpeg', origName: `${id}.jpg`, size: 3, takenAt: at, createdAt: at });
const bytes = async (b: Blob) => [...new Uint8Array(await b.arrayBuffer())];

async function seed() {
  const p = await db.createProject('한빛빌딩', '2026-12-16');
  const now = Date.now();
  const sheets = ['8층', '지하1층'].map((name, i) => ({ id: db.newId(), projectId: p.id, name, order: i, blob: jpg(9), mime: 'image/jpeg', width: 10, height: 10, createdAt: now, updatedAt: now }));
  for (const s of sheets) await db.putSheet(s);
  return { pid: p.id, s8: sheets[0].id, b1: sheets[1].id };
}
const load = async (pid: string) => (await db.loadProjectData(pid))!;
const pinAt = async (pid: string, sheetId: string, number: number) => {
  const now = Date.now();
  const pin = { id: db.newId(), projectId: pid, sheetId, number, x: 0.2, y: 0.3, location: '', memo: '', createdAt: now, updatedAt: now };
  await db.putPin(pin);
  return pin;
};

beforeEach(() => {
  fresh();
});

describe('바로 찍기: 층 사진에 저장', () => {
  it('핀 없이 찍으면 그 층의 「층 사진」에 모이고 묶음은 하나만 생긴다', async () => {
    const { pid, s8, b1 } = await seed();
    // 한꺼번에 눌러도(거래가 겹쳐도) 묶음은 하나
    await Promise.all([db.addPhotoTo({ sheetId: s8 }, photo('ph-000001')), db.addPhotoTo({ sheetId: s8 }, photo('ph-000002')), db.addPhotoTo({ sheetId: b1 }, photo('ph-000003'))]);
    const d = await load(pid);
    expect(d.pins.map((p) => p.id).sort()).toEqual([floorPinId(s8), floorPinId(b1)].sort());
    expect(d.photos.filter((p) => p.pinId === floorPinId(s8)).length).toBe(2);
    const floor = d.pins.find((p) => p.sheetId === b1)!;
    expect(floor.place).toBe('지하');
    expect(isId(floor.id)).toBe(true);
    expect(floor.number).toBeGreaterThanOrEqual(1);
  });

  it('묶음 id 가 사무실 화면이 만드는 것과 같다(두 벌이 되지 않게)', async () => {
    const { s8 } = await seed();
    expect(floorPin({ pins: [] }, { id: s8, name: '8층' }, 1).id).toBe(floorPinId(s8));
  });

  it('저장할 때 점검 시각이 올라가 서버로 다시 보내진다', async () => {
    const { pid, s8 } = await seed();
    const before = (await db.getProject(pid))!.updatedAt;
    await db.addPhotoTo({ sheetId: s8 }, photo('ph-000001'));
    expect((await db.getProject(pid))!.updatedAt).toBeGreaterThan(before);
  });

  it('넣을 핀이 그사이 지워졌으면 층 사진으로, 층이 지워졌으면 저장하지 않고 실패로 알린다', async () => {
    const { pid, s8 } = await seed();
    const pin = await pinAt(pid, s8, 1);
    expect(await db.addPhotoTo({ sheetId: s8, pinId: pin.id }, photo('ph-000001'))).toBe(pin.id);
    await db.deletePin(pin.id);
    expect(await db.addPhotoTo({ sheetId: s8, pinId: pin.id }, photo('ph-000002'))).toBe(floorPinId(s8));
    await db.deleteSheet(s8);
    await expect(db.addPhotoTo({ sheetId: s8 }, photo('ph-000003'))).rejects.toThrow('층이 지워져');
    expect((await load(pid)).photos).toEqual([]);
  });
});

describe('통째로 숨기면 안 되는 묶음', () => {
  it('휴대폰이 계속 쓰는 묶음만. 사무실이 새로 만든 묶음이나 합치며 만든 기록은 아니다', () => {
    const sheetId = 'sh-000001';
    expect(isPhoneFloorPin({ id: floorPinId(sheetId), sheetId })).toBe(true);
    expect(isPhoneFloorPin({ id: floorPinId(sheetId, 2), sheetId })).toBe(false);
    expect(isPhoneFloorPin({ id: 'floor-pin-000009', sheetId })).toBe(false);
    expect(isPhoneFloorPin({ id: 'pin-000009', sheetId })).toBe(false);
  });
});

describe('이 사진에 핀', () => {
  it('그 한 장만 새 핀으로 가고, 번호는 층 사진 묶음을 세지 않는다', async () => {
    const { pid, s8 } = await seed();
    await pinAt(pid, s8, 2);
    await db.addPhotoTo({ sheetId: s8 }, photo('ph-000001', 1));
    await db.addPhotoTo({ sheetId: s8 }, photo('ph-000002', 2));
    const pin = (await db.pinPhoto('ph-000002', { x: 0.4, y: 0.6 }))!;
    expect(pin).toMatchObject({ number: 3, x: 0.4, y: 0.6, place: '8층', sheetId: s8 });
    const d = await load(pid);
    expect(d.photos.find((p) => p.id === 'ph-000001')!.pinId).toBe(floorPinId(s8));
    const moved = d.photos.find((p) => p.id === 'ph-000002')!;
    expect(moved.pinId).toBe(pin.id);
    expect(await bytes(moved.blob)).toEqual([0xff, 0xd8, 2]);
  });

  it('고친 시각은 꼭 늦어진다(휴대폰 시계가 뒤로 가도 옮긴 것이 이기게)', async () => {
    const { pid, s8 } = await seed();
    const future = Date.now() + 60_000;
    await db.addPhotoTo({ sheetId: s8 }, photo('ph-000001', 1, future));
    await db.pinPhoto('ph-000001', { x: 0.5, y: 0.5 });
    expect((await load(pid)).photos[0].updatedAt).toBe(future + 1);
  });

  it('없는 사진·이미 핀에 있는 사진은 빈 핀을 만들지 않는다', async () => {
    const { pid, s8 } = await seed();
    await db.addPhotoTo({ sheetId: s8 }, photo('ph-000001'));
    // 두 번 눌러도 핀 하나
    const [a, b] = await Promise.all([db.pinPhoto('ph-000001', { x: 0.1, y: 0.1 }), db.pinPhoto('ph-000001', { x: 0.2, y: 0.2 })]);
    expect([a, b].filter(Boolean).length).toBe(1);
    expect(await db.pinPhoto('ph-none-1', { x: 0.1, y: 0.1 })).toBeUndefined();
    expect((await load(pid)).pins.filter((p) => !isUnplaced(p)).length).toBe(1);
  });

  it('옮긴 뒤 늦게 만들어진 작은 그림이 자리를 되돌리지 않는다', async () => {
    const { pid, s8 } = await seed();
    await db.addPhotoTo({ sheetId: s8 }, photo('ph-000001'));
    const pin = (await db.pinPhoto('ph-000001', { x: 0.5, y: 0.5 }))!;
    await db.updatePhoto('ph-000001', { thumb: jpg(7) });
    expect((await load(pid)).photos[0].pinId).toBe(pin.id);
  });
});

describe('이 사진을 있던 핀에', () => {
  it('같은 층 핀에만 들어가고, 이미 핀에 있는 사진은 옮기지 않는다', async () => {
    const { pid, s8, b1 } = await seed();
    await db.addPhotoTo({ sheetId: s8 }, photo('ph-000001'));
    await db.addPhotoTo({ sheetId: s8 }, photo('ph-000002'));
    await db.addPhotoTo({ sheetId: b1 }, photo('ph-000003'));
    const pin = (await db.pinPhoto('ph-000001', { x: 0.5, y: 0.5 }))!;
    const before = (await load(pid)).photos.find((p) => p.id === 'ph-000002')!;
    expect((await db.putPhotoInPin('ph-000002', pin.id))?.id).toBe(pin.id);
    const after = (await load(pid)).photos.find((p) => p.id === 'ph-000002')!;
    expect(after.pinId).toBe(pin.id);
    expect(after.updatedAt!).toBeGreaterThan(before.updatedAt ?? before.createdAt);
    // 다른 층 사진 · 층 사진 묶음으로 · 이미 핀에 있는 사진 · 없는 핀
    expect(await db.putPhotoInPin('ph-000003', pin.id)).toBeUndefined();
    expect(await db.putPhotoInPin('ph-000002', floorPinId(s8))).toBeUndefined();
    expect(await db.putPhotoInPin('ph-000002', pin.id)).toBeUndefined();
    expect(await db.putPhotoInPin('ph-000001', 'pin-none-1')).toBeUndefined();
  });
  it('잇달아 고른 분류가 서로 덮지 않는다(고침을 함수로)', async () => {
    const { s8 } = await seed();
    await db.addPhotoTo({ sheetId: s8 }, photo('ph-000001'));
    const pin = (await db.pinPhoto('ph-000001', { x: 0.5, y: 0.5 }))!;
    await Promise.all(['가', '나', '다'].map((w) => db.updatePin(pin.id, (p) => ({ parts: [...(p.parts ?? []), w] }))));
    expect((await db.getPin(pin.id))!.parts).toEqual(['가', '나', '다']);
  });
});

describe('핀 지우기', () => {
  it('사진은 층 사진으로 돌아가고, 녹음만 지워진다', async () => {
    const { pid, s8 } = await seed();
    const pin = await pinAt(pid, s8, 1);
    await db.addPhotoTo({ sheetId: s8, pinId: pin.id }, photo('ph-000001', 5));
    await db.addAudio({ id: 'au-000001', projectId: pid, pinId: pin.id, blob: jpg(1), mime: 'audio/mp4', durationMs: 1, createdAt: Date.now() });
    await db.deletePin(pin.id);
    const d = await load(pid);
    expect(d.pins.map((p) => p.id)).toEqual([floorPinId(s8)]);
    expect(d.photos.map((p) => p.pinId)).toEqual([floorPinId(s8)]);
    expect(await bytes(d.photos[0].blob)).toEqual([0xff, 0xd8, 5]);
    expect((await db.listTombstones(pid)).map((t) => `${t.kind}:${t.id}`).sort()).toEqual(['audio:au-000001', `pin:${pin.id}`]);
  });

  it('사진 없는 핀을 지우면 빈 묶음을 만들지 않는다', async () => {
    const { pid, s8 } = await seed();
    const pin = await pinAt(pid, s8, 1);
    await db.deletePin(pin.id);
    expect((await load(pid)).pins).toEqual([]);
  });

  it('층 사진 묶음은 핀 지우기로 지워지지 않고, 층을 지워도 묶음의 지운 기록은 남지 않는다', async () => {
    const { pid, s8 } = await seed();
    await db.addPhotoTo({ sheetId: s8 }, photo('ph-000001'));
    await db.deletePin(floorPinId(s8));
    expect((await load(pid)).photos.length).toBe(1);
    await db.deleteSheet(s8);
    expect((await load(pid)).photos).toEqual([]);
    expect((await db.listTombstones(pid)).map((t) => t.kind).sort()).toEqual(['photo', 'sheet']);
  });
});

describe('휴대폰 두 대가 같은 층을 찍을 때(서버 화면)', () => {
  const state = (pins: WirePin[], photos: WirePhoto[], tombs: WireTomb[], s8: string): ServerState => ({
    project: undefined,
    sheets: [{ id: s8, name: '8층', order: 0, createdAt: 1, updatedAt: 1 }],
    pins,
    photos,
    audios: [],
    tombs,
    files: [],
    tags: [],
  }) as unknown as ServerState;

  it('한 대가 층을 지워도 다른 휴대폰이 찍은 층 사진은 보인다', async () => {
    const { pid, s8 } = await seed();
    await db.addPhotoTo({ sheetId: s8 }, photo('ph-a-0001'));
    const floor = (await load(pid)).pins[0];
    await db.deleteSheet(s8);
    const tombs = (await db.listTombstones(pid)).map(({ id, kind, deletedAt }) => ({ id, kind, deletedAt }));
    const wp = (id: string): WirePhoto => ({ id, pinId: floor.id, mime: 'image/jpeg', origName: '', size: 3, takenAt: 1, createdAt: 1, updatedAt: 1 });
    const { projectId: _p, ...wirePin } = floor;
    const v = computeView(state([wirePin as WirePin], [wp('ph-a-0001'), wp('ph-b-0001')], tombs, s8));
    expect(v.photos.map((p) => p.id)).toEqual(['ph-b-0001']);
    expect(v.sheets.map((s) => s.name)).toEqual(['8층']);
  });
});

describe('번호', () => {
  const pin = (id: string, number: number) => ({ id, projectId: 'p', sheetId: 's1', number, x: 0, y: 0, location: '', memo: '', createdAt: number, updatedAt: number });
  const floor = pin('floor-s1', 5);
  it('층 사진 묶음은 다음 번호·다시 매기기·번호 겹침에서 빠진다', () => {
    expect(nextPinNumber([pin('a', 1), floor], 's1')).toBe(2);
    expect(renumberSheet([floor, pin('a', 3)], 's1')).toEqual(new Map([['a', 1]]));
    const r = resolveNumberConflicts([floor, pin('a', 1)], [{ ...floor, number: 1 }, pin('b', 5)]);
    expect(r.changed).toBe(0);
    expect(r.pins.map((p) => [p.id, p.number])).toEqual(expect.arrayContaining([['floor-s1', 1], ['b', 5]]));
  });
});

describe('보고서 자료', () => {
  it('층 사진은 맨 뒤에 번호 없이, 파일 이름은 8층_001.jpg — 사진을 모두 핀으로 옮긴 묶음은 빠진다', async () => {
    const { pid, s8 } = await seed();
    await db.addPhotoTo({ sheetId: s8 }, photo('ph-000001', 1, 1000));
    await db.addPhotoTo({ sheetId: s8 }, photo('ph-000002', 1, 2000));
    await db.addPhotoTo({ sheetId: s8 }, photo('ph-000003', 1, 3000));
    await db.pinPhoto('ph-000002', { x: 0.5, y: 0.5 });
    const rows = buildReport(await load(pid))[0].rows;
    expect(rows.map((r) => [r.label ?? r.pin.number, r.photos.map((p) => p.fileName)])).toEqual([
      [1, ['8층_01_1.jpg']],
      ['', ['8층_001.jpg', '8층_002.jpg']],
    ]);
    const csv = await buildCsv(buildReport(await load(pid))).text();
    expect(csv.split('\r\n').length).toBe(4);
    for (const id of ['ph-000001', 'ph-000003']) await db.pinPhoto(id, { x: 0.5, y: 0.5 });
    expect(buildReport(await load(pid))[0].rows.map((r) => r.pin.number)).toEqual([1, 2, 3]);
  });

  it('점검 요약의 핀 수에 층 사진 묶음이 들어가지 않는다', async () => {
    const { pid, s8 } = await seed();
    await db.addPhotoTo({ sheetId: s8 }, photo('ph-000001'));
    expect(await db.summarizeProject(pid)).toMatchObject({ pins: 0, photos: 1 });
  });
});

describe('PC로 보내는 파일', () => {
  it('묶음이 있으면 판 4, 없으면 예전 판 그대로', async () => {
    const { pid, s8 } = await seed();
    const ver = async (b: Blob) => JSON.parse(await (await (await readZip(b)).get('inspection.json')!.blob()).text()).version;
    expect(await ver((await exportProjectPackage(pid)).blob)).toBe(1);
    await db.addPhotoTo({ sheetId: s8 }, photo('ph-000001'));
    expect(await ver((await exportProjectPackage(pid)).blob)).toBe(4);
  });

  it('핀으로 옮긴 것이 다시 가져온 PC에도 반영되고, 원본은 그대로', async () => {
    const PHONE = g.indexedDB;
    const { pid, s8 } = await seed();
    await db.addPhotoTo({ sheetId: s8 }, photo('ph-000001', 5));
    const first = await exportProjectPackage(pid);
    const PC = fresh();
    await importProjectPackage(first.blob);
    use(PHONE);
    const pin = (await db.pinPhoto('ph-000001', { x: 0.5, y: 0.5 }))!;
    const second = await exportProjectPackage(pid);
    use(PC);
    await importProjectPackage(second.blob);
    const ph = (await load(pid)).photos[0];
    expect(ph.pinId).toBe(pin.id);
    expect(await bytes(ph.blob)).toEqual([0xff, 0xd8, 5]);
    // 옛 파일을 다시 열어도 되돌아가지 않는다
    await importProjectPackage(first.blob);
    expect((await load(pid)).photos[0].pinId).toBe(pin.id);
  });

  it('휴대폰에서 핀을 지운 파일을 열면 PC가 그 핀에 넣은 사진도 층 사진으로 남는다', async () => {
    const PHONE = g.indexedDB;
    const { pid, s8 } = await seed();
    const pin = await pinAt(pid, s8, 1);
    await db.addPhotoTo({ sheetId: s8, pinId: pin.id }, photo('ph-phone1'));
    const first = await exportProjectPackage(pid);
    const PC = fresh();
    await importProjectPackage(first.blob);
    await db.addPhotoTo({ sheetId: s8, pinId: pin.id }, photo('ph-pc0001'));
    use(PHONE);
    await new Promise((r) => setTimeout(r, 5));
    await db.deletePin(pin.id);
    const second = await exportProjectPackage(pid);
    use(PC);
    await importProjectPackage(second.blob);
    const d = await load(pid);
    expect(d.pins.map((p) => p.id)).toEqual([floorPinId(s8)]);
    expect(d.photos.map((p) => [p.id, p.pinId]).sort()).toEqual([['ph-pc0001', floorPinId(s8)], ['ph-phone1', floorPinId(s8)]]);
  });

  it('PC에서 핀을 지운 뒤 휴대폰이 그 핀에 더 찍은 사진도 들어온다', async () => {
    const PHONE = g.indexedDB;
    const { pid, s8 } = await seed();
    const pin = await pinAt(pid, s8, 1);
    await db.addPhotoTo({ sheetId: s8, pinId: pin.id }, photo('ph-phone1'));
    const first = await exportProjectPackage(pid);
    const PC = fresh();
    await importProjectPackage(first.blob);
    await db.deletePin(pin.id);
    use(PHONE);
    await db.addPhotoTo({ sheetId: s8, pinId: pin.id }, photo('ph-phone2'));
    const second = await exportProjectPackage(pid);
    use(PC);
    await importProjectPackage(second.blob);
    expect((await load(pid)).photos.map((p) => p.id).sort()).toEqual(['ph-phone1', 'ph-phone2']);
  });

  it('층을 지운 파일을 열면 빈 층 사진 묶음 때문에 층이 남지 않는다', async () => {
    const PHONE = g.indexedDB;
    const { pid, s8 } = await seed();
    await db.addPhotoTo({ sheetId: s8 }, photo('ph-000001'));
    const first = await exportProjectPackage(pid);
    const PC = fresh();
    await importProjectPackage(first.blob);
    use(PHONE);
    await new Promise((r) => setTimeout(r, 5));
    await db.deleteSheet(s8);
    const second = await exportProjectPackage(pid);
    use(PC);
    await importProjectPackage(second.blob);
    const d = await load(pid);
    expect(d.sheets.map((s) => s.name)).toEqual(['지하1층']);
    expect(d.pins).toEqual([]);
    expect(d.photos).toEqual([]);
  });
});
