/** 2026-12-09 현장 기록 다듬기: 위치 낱말·확인 방법·잰 값·도면 없는 곳·촬영 시각(EXIF)·파일 형식 2 */
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import * as db from '../src/lib/db';
import { parseExifTakenAt } from '../src/lib/exif';
import { exportProjectPackage, importProjectPackage } from '../src/lib/pkg';
import { defaultPlace, placeWords, recordText } from '../src/lib/record';
import { buildCsv, buildReport } from '../src/lib/report';
import { buildStoredZip, readZip } from '../src/lib/zip';

type G = { indexedDB: IDBFactory };
const g = globalThis as unknown as G;
const fresh = () => {
  db.resetDbConnection();
  g.indexedDB = new IDBFactory();
};

/** 최소 JPEG: SOI + APP1(Exif, TIFF) + EOI */
function jpegWithExif(dateTime: string, offset: string | null, le = true): Uint8Array {
  const tiff: number[] = [];
  const w16 = (v: number) => (le ? tiff.push(v & 0xff, v >> 8) : tiff.push(v >> 8, v & 0xff));
  const w32 = (v: number) => (le ? tiff.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, v >>> 24) : tiff.push(v >>> 24, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff));
  tiff.push(...(le ? [0x49, 0x49] : [0x4d, 0x4d]));
  w16(42);
  w32(8); // IFD0
  // IFD0: 항목 1개(0x8769 → Exif IFD)
  w16(1);
  const exifIfdAt = 8 + 2 + 12 + 4;
  w16(0x8769), w16(4), w32(1), w32(exifIfdAt);
  w32(0);
  // Exif IFD
  const entries = offset ? 2 : 1;
  w16(entries);
  const dataAt = exifIfdAt + 2 + entries * 12 + 4;
  const dt = [...dateTime].map((c) => c.charCodeAt(0)).concat([0]);
  w16(0x9003), w16(2), w32(dt.length), w32(dataAt);
  const off = offset ? [...offset].map((c) => c.charCodeAt(0)).concat([0]) : [];
  if (offset) w16(0x9011), w16(2), w32(off.length), w32(dataAt + dt.length);
  w32(0);
  tiff.push(...dt, ...off);
  const app1 = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  const len = app1.length + 2;
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe1, len >> 8, len & 0xff, ...app1, 0xff, 0xd9]);
}

describe('촬영 시각(EXIF)', () => {
  it('시각대가 있으면 그대로(한국 +09:00)', () => {
    expect(parseExifTakenAt(jpegWithExif('2026:12:09 14:30:05', '+09:00'))).toBe(Date.UTC(2026, 11, 9, 5, 30, 5));
  });
  it('시각대가 없으면 이 기기 시각대로, 빅엔디언도', () => {
    expect(parseExifTakenAt(jpegWithExif('2026:12:09 14:30:05', null, false))).toBe(new Date(2026, 11, 9, 14, 30, 5).getTime());
  });
  it('말이 안 되는 시각은 버린다(99시·2월 31일·먼 미래)', () => {
    expect(parseExifTakenAt(jpegWithExif('2026:02:31 10:00:00', null))).toBeNull();
    expect(parseExifTakenAt(jpegWithExif('2026:03:01 99:99:99', null))).toBeNull();
    expect(parseExifTakenAt(jpegWithExif('9999:01:01 00:00:00', null))).toBeNull();
  });
  it('JPEG가 아니거나 EXIF가 없으면 null', () => {
    expect(parseExifTakenAt(new Uint8Array([1, 2, 3, 4]))).toBeNull();
    expect(parseExifTakenAt(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2]))).toBeNull();
  });
});

describe('기록 글', () => {
  it('위치 낱말 8개, 층 칸은 지금 층', () => {
    expect(placeWords('5층')).toEqual(['지하', '지상', '5층', '옥상', '외부', '내부', '계단실', '기타/개별']);
    // 지상 층이 아니면 「층」 칸은 없고, 목록에 없는 지금 값은 덧붙여 보인다
    expect(placeWords('외부')).toEqual(['지하', '지상', '옥상', '외부', '내부', '계단실', '기타/개별']);
    expect(placeWords('6층', '5층').at(-1)).toBe('5층');
    expect(placeWords('1층 2쪽')[2]).toBe('1층');
    expect([defaultPlace('지하2층'), defaultPlace('3층'), defaultPlace('1층 2쪽'), defaultPlace('옥상'), defaultPlace('세대 내부')]).toEqual(['지하', '3층', '1층', '옥상', '']);
  });
  it('메모 + 잰 값 + 확인 방법 + 위치 낱말', () => {
    expect(
      recordText({ memo: '담장 균열', measures: [{ name: '균열폭', value: '11', unit: 'mm' }, { name: '높이', value: '', unit: 'm' }], method: 'distant', reason: '', place: '외부' }),
    ).toBe('담장 균열\n균열폭: 11mm\n[멀리서 확인]\n(위치: 외부)');
    expect(recordText({ memo: '', method: 'unseen', reason: '세대 내부 출입 불가' })).toBe('[직접 못 봄] 사유: 세대 내부 출입 불가');
    expect(recordText({ memo: '양호', method: 'direct' })).toBe('양호');
  });
});

describe('파일 형식 2', () => {
  beforeEach(fresh);

  it('도면 없는 곳과 새 칸이 다른 기기로 그대로 간다', async () => {
    const p = await db.createProject('한빛빌딩', '2026-12-09');
    const now = Date.now();
    await db.putSheet({ id: 'out', projectId: p.id, name: '외부', order: 0, kind: 'noplan', blob: new Blob([]), mime: '', width: 0, height: 0, createdAt: now, updatedAt: now });
    await db.putPin({
      id: 'r1', projectId: p.id, sheetId: 'out', number: 1, x: 0.5, y: 0.5, location: '담장', memo: '균열',
      place: '외부', method: 'owner', reason: '방문 뒤 받음', measures: [{ name: '균열폭', value: '11', unit: 'mm' }], createdAt: now, updatedAt: now,
    });
    await db.addPhoto({ id: 'ph', projectId: p.id, pinId: 'r1', blob: new Blob([new Uint8Array([1, 2])], { type: 'image/jpeg' }), thumb: new Blob([new Uint8Array([1])], { type: 'image/jpeg' }), mime: 'image/jpeg', origName: 'a.jpg', size: 2, takenAt: 1, createdAt: 1 });
    const { blob } = await exportProjectPackage(p.id);
    const entries = await readZip(blob);
    expect([...entries.keys()].some((k) => k.startsWith('sheets/'))).toBe(false); // 도면 없는 곳은 그림 파일 없음
    fresh();
    await importProjectPackage(blob);
    const d = (await db.loadProjectData(p.id))!;
    expect(d.sheets[0]).toMatchObject({ kind: 'noplan', name: '외부', width: 0 });
    expect(d.pins[0]).toMatchObject({ place: '외부', method: 'owner', reason: '방문 뒤 받음', measures: [{ name: '균열폭', value: '11', unit: 'mm' }] });
    // 보고서: 도면 없는 곳은 평면도 위치(%) 칸이 비고, 새 칸이 들어감
    const csv = new TextDecoder('utf-8', { ignoreBOM: true }).decode(new Uint8Array(await buildCsv(buildReport(d)).arrayBuffer()));
    const [head, row] = csv.split('\r\n');
    expect(head).toContain('위치 낱말,확인 방법,사유,잰 값');
    expect(row).toContain('외부,소유자 제공,방문 뒤 받음,균열폭: 11mm');
  });

  it('예전 판(형식 1) 파일도 열린다 — 새 칸은 비어 있음', async () => {
    const p = await db.createProject('한빛빌딩', '2026-12-02');
    const now = Date.now();
    await db.putSheet({ id: 's1', projectId: p.id, name: '1층', order: 0, blob: new Blob([new Uint8Array([1])], { type: 'image/png' }), mime: 'image/png', width: 10, height: 10, createdAt: now, updatedAt: now });
    await db.putPin({ id: 'a', projectId: p.id, sheetId: 's1', number: 1, x: 0.2, y: 0.3, location: '계단', memo: 'm', createdAt: now, updatedAt: now });
    const { blob } = await exportProjectPackage(p.id);
    const entries = await readZip(blob);
    const manifest = JSON.parse(await (await entries.get('inspection.json')!.blob()).text());
    manifest.version = 1;
    for (const pin of manifest.pins) for (const k of ['place', 'method', 'reason', 'measures']) delete pin[k];
    for (const sh of manifest.sheets) delete sh.kind;
    const files = await Promise.all([...entries.values()].map(async (e) => ({ path: e.path, data: e.path === 'inspection.json' ? new Blob([JSON.stringify(manifest)]) : await e.blob() })));
    fresh();
    const res = await importProjectPackage(await buildStoredZip(files));
    expect(res.added.pins).toBe(1);
    const d = (await db.loadProjectData(p.id))!;
    expect(d.pins[0].method).toBeUndefined();
    expect(d.sheets[0].kind).toBeUndefined();
  });

  it('더 새 판(형식 3) 파일은 열지 않고 알려 준다', async () => {
    const p = await db.createProject('한빛빌딩', '2026-12-09');
    const { blob } = await exportProjectPackage(p.id);
    const entries = await readZip(blob);
    const manifest = JSON.parse(await (await entries.get('inspection.json')!.blob()).text());
    manifest.version = 3;
    const files = await Promise.all([...entries.values()].map(async (e) => ({ path: e.path, data: e.path === 'inspection.json' ? new Blob([JSON.stringify(manifest)]) : await e.blob() })));
    fresh();
    await expect(importProjectPackage(await buildStoredZip(files))).rejects.toThrow(/더 새 버전/);
  });

  it('옛 판 휴대폰 파일(형식 1)을 가져와도 PC에서 채운 새 칸은 남는다', async () => {
    const p = await db.createProject('한빛빌딩', '2026-12-09');
    const t0 = Date.now() - 100000;
    await db.putSheet({ id: 's1', projectId: p.id, name: '1층', order: 0, blob: new Blob([new Uint8Array([1])], { type: 'image/png' }), mime: 'image/png', width: 10, height: 10, createdAt: t0, updatedAt: t0 });
    await db.putPin({ id: 'a', projectId: p.id, sheetId: 's1', number: 1, x: 0.2, y: 0.3, location: '계단', memo: 'm', createdAt: t0, updatedAt: t0 });
    await db.updatePin('a', { place: '1층', method: 'unseen', reason: '출입 불가', measures: [{ name: '균열폭', value: '0.3', unit: 'mm' }] });
    const { blob } = await exportProjectPackage(p.id);
    const entries = await readZip(blob);
    const m = JSON.parse(await (await entries.get('inspection.json')!.blob()).text());
    m.version = 1;
    for (const pin of m.pins) {
      for (const k of ['place', 'method', 'reason', 'measures']) delete pin[k];
      pin.memo = '휴대폰에서 고침';
      pin.updatedAt = Date.now() + 5000;
    }
    const files = await Promise.all([...entries.values()].map(async (e) => ({ path: e.path, data: e.path === 'inspection.json' ? new Blob([JSON.stringify(m)]) : await e.blob() })));
    await importProjectPackage(await buildStoredZip(files));
    const pin = (await db.getPin('a'))!;
    expect(pin).toMatchObject({ memo: '휴대폰에서 고침', place: '1층', method: 'unseen', reason: '출입 불가', measures: [{ name: '균열폭', value: '0.3', unit: 'mm' }] });
  });

  it('PC에서 그림을 넣은 곳은 휴대폰의 「도면 없는 곳」 파일을 받아도 그림이 남는다', async () => {
    const p = await db.createProject('한빛빌딩', '2026-12-09');
    const t0 = Date.now() - 100000;
    await db.putSheet({ id: 'roof', projectId: p.id, name: '옥상', order: 0, kind: 'noplan', blob: new Blob([]), mime: '', width: 0, height: 0, createdAt: t0, updatedAt: t0 });
    const phoneFile = await exportProjectPackage(p.id);
    // PC: 그림 넣기
    await db.putSheet({ id: 'roof', projectId: p.id, name: '옥상', order: 0, kind: 'plan', blob: new Blob([new Uint8Array([9, 9])], { type: 'image/png' }), mime: 'image/png', width: 20, height: 10, createdAt: t0, updatedAt: t0 + 1000 });
    // 휴대폰: 이름을 나중에 바꿈(더 새 시각)
    const entries = await readZip(phoneFile.blob);
    const m = JSON.parse(await (await entries.get('inspection.json')!.blob()).text());
    m.sheets[0].name = '옥상층';
    m.sheets[0].updatedAt = Date.now() + 5000;
    const files = await Promise.all([...entries.values()].map(async (e) => ({ path: e.path, data: e.path === 'inspection.json' ? new Blob([JSON.stringify(m)]) : await e.blob() })));
    await importProjectPackage(await buildStoredZip(files));
    const d = (await db.loadProjectData(p.id))!;
    expect(d.sheets[0]).toMatchObject({ name: '옥상층', kind: 'plan', width: 20, mime: 'image/png' });
    expect(d.sheets[0].blob.size).toBe(2);
  });

  it('새 칸을 안 쓴 점검은 형식 1로 내보낸다(옛 판 휴대폰도 열게)', async () => {
    const p = await db.createProject('한빛빌딩', '2026-12-09');
    const now = Date.now();
    await db.putSheet({ id: 's1', projectId: p.id, name: '1층', order: 0, blob: new Blob([new Uint8Array([1])], { type: 'image/png' }), mime: 'image/png', width: 10, height: 10, createdAt: now, updatedAt: now });
    const v1 = JSON.parse(await (await (await readZip((await exportProjectPackage(p.id)).blob)).get('inspection.json')!.blob()).text());
    expect(v1.version).toBe(1);
    await db.putPin({ id: 'a', projectId: p.id, sheetId: 's1', number: 1, x: 0.2, y: 0.3, location: '', memo: '', place: '1층', createdAt: now, updatedAt: now });
    const v2 = JSON.parse(await (await (await readZip((await exportProjectPackage(p.id)).blob)).get('inspection.json')!.blob()).text());
    expect(v2.version).toBe(2);
  });

  it('확인 방법이 「직접 확인」이면 엑셀 사유 칸은 비운다', async () => {
    const p = await db.createProject('한빛빌딩', '2026-12-09');
    const now = Date.now();
    await db.putSheet({ id: 's1', projectId: p.id, name: '1층', order: 0, blob: new Blob([new Uint8Array([1])], { type: 'image/png' }), mime: 'image/png', width: 10, height: 10, createdAt: now, updatedAt: now });
    await db.putPin({ id: 'a', projectId: p.id, sheetId: 's1', number: 1, x: 0.2, y: 0.3, location: '', memo: '', method: 'direct', reason: '옛 사유', createdAt: now, updatedAt: now });
    const d = (await db.loadProjectData(p.id))!;
    const row = new TextDecoder('utf-8', { ignoreBOM: true }).decode(new Uint8Array(await buildCsv(buildReport(d)).arrayBuffer())).split('\r\n')[1];
    expect(row).not.toContain('옛 사유');
  });
});
