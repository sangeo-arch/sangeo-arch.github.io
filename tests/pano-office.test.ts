/** 사무실에서 360 원본 넣기 · 자른 사진 넣기(2026-12-30). 실제 서버 코드(server/src/app.ts)를 가짜 표·가짜 S3 로 돌린다 */
import { beforeEach, describe, expect, it } from 'vitest';
import { handle, type Deps } from '../server/src/app';
import { MemoryFiles, MemoryStore } from '../server/src/memory';
import { isClean, leftBehind } from '../src/lib/officeMerge';
import { officeFloors, wireProjectOf } from '../src/lib/officePhotos';
import { sendItems, type OfficeClient } from '../src/lib/officeUpload';
import { cutFrom, cutName, importPanos, lastOffset, movePano, saveCut, type PanoJob } from '../src/lib/panoImport';
import { pairPanos } from '../src/lib/panoPair';
import { panoSpots, pressAgain, pressTimes, splitPanoView } from '../src/lib/panoPin';
import { sha256Hex } from '../src/lib/sync/files';
import { StatusError } from '../src/lib/sync/http';
import type { ProjectView, WirePin, WireProject, WireSheet } from '../src/shared/sync-model';

const CLIENT = 'test-client';
const T = new Date(2026, 11, 30, 10, 0, 0).getTime();
let files: MemoryFiles;
let deps: Deps;
let block: (url: string) => boolean;

async function call(routeKey: string, pid: string, body?: unknown) {
  const r = await handle({ routeKey, pathParameters: { pid }, body: body === undefined ? null : JSON.stringify(body), requestContext: { authorizer: { jwt: { claims: { token_use: 'access', client_id: CLIENT } } } } }, deps);
  const data = JSON.parse(r.body);
  if (r.statusCode >= 400) throw new StatusError(r.statusCode, data.error);
  return data;
}
const client = {
  putField: (pid: string, body: unknown) => call('PUT /p/{pid}/field', pid, body),
  hide: (pid: string, items: unknown) => call('PATCH /p/{pid}/hide', pid, { items }),
  uploadUrl: (pid: string, f: unknown) => call('POST /p/{pid}/files/upload-url', pid, f),
  done: (pid: string, f: unknown) => call('POST /p/{pid}/files/done', pid, f),
  async putFile(url: string, headers: Record<string, string>, blob: Blob) {
    if (block(decodeURIComponent(url))) throw new StatusError(403, 'denied');
    const r = await files.put(url, headers, new Uint8Array(await blob.arrayBuffer()));
    if (r.status !== 200) throw new StatusError(r.status, r.code ?? '');
  },
} as unknown as OfficeClient;
const raw = async (): Promise<ProjectView> => (await call('GET /p/{pid}', P.id)).view;
/** 앱이 받는 모양(api.get 과 같게) */
const getView = async () => splitPanoView(await raw());

const P: WireProject = { id: 'main-project-1', name: '한빛빌딩', date: '2026-12-30', createdAt: T, updatedAt: T, metaUpdatedAt: T };
const sheet = (id: string, name: string, order: number): WireSheet => ({ id, name, order, kind: 'noplan', mime: '', width: 0, height: 0, createdAt: T, updatedAt: T });
const spot = (id: string, number: number, sec: number, more: Partial<WirePin> = {}): WirePin => ({ id, sheetId: 'sheet-4f-0001', number, x: 0.3, y: 0.4, location: '', memo: '', createdAt: T + sec * 1000, updatedAt: T + sec * 1000, ...more });
const jpeg = (n: number) => new Blob([Uint8Array.from({ length: 500 + n }, (_, i) => (i * 31 + n * 17) & 255)], { type: 'image/jpeg' });
const job = (n: number, pinId: string, more: Partial<PanoJob> = {}): PanoJob => ({ key: `k${n}`, file: jpeg(n), name: `IMG_20261230_1000${String(n).padStart(2, '0')}_00_00${n}.jpg`, takenAt: T + n * 1000, pinId, ...more });
const dep = { client, sha256: sha256Hex, thumb: async (j: PanoJob) => new Blob([await j.file.slice(0, 50).arrayBuffer()], { type: 'image/jpeg' }), now: () => Date.now(), reread: getView };
const put = async (jobs: PanoJob[]) => {
  const v = await getView();
  return importPanos(P.id, wireProjectOf(v.project!), v, jobs, dep);
};

beforeEach(async () => {
  files = new MemoryFiles('http://fake-s3', () => Date.now());
  deps = { store: new MemoryStore(), files, now: () => Date.now(), clientId: CLIENT };
  block = () => false;
  await sendItems(P.id, P, { sheets: [sheet('sheet-3f-0001', '3층', 0), sheet('sheet-4f-0001', '4층', 1)], pins: [spot('pin-crack-01', 1, 0), spot('pano-aaaa0001', 1, 10), spot('pano-aaaa0002', 2, 60), spot('pano-aaaa0003', 3, 120, { sheetId: 'sheet-3f-0001' })], photos: [], audios: [] }, client);
});

describe('360 원본 넣기', () => {
  it('원본 그대로 고른 자리에 들어가고, 하자 핀·보고서 사진에는 섞이지 않는다', async () => {
    const r = await put([job(1, 'pano-aaaa0001'), job(2, 'pano-aaaa0002'), job(3, 'pano-aaaa0003'), job(4, 'pano-aaaa0001')]);
    expect(r).toMatchObject({ added: ['k1', 'k2', 'k3', 'k4'], failed: [], already: [], gone: [] });
    const v = await getView();
    expect(panoSpots(v).map((s) => [s.title, s.photos.length])).toEqual([['3층 360 자리 3', 1], ['4층 360 자리 1', 2], ['4층 360 자리 2', 1]]);
    expect(v.photos).toHaveLength(0);
    expect(v.counts.photos).toBe(0);
    expect(officeFloors(v).flatMap((f) => f.groups).map((g) => g.pin.id)).toEqual(['pin-crack-01']);
    const p = panoSpots(v)[1].photos[0];
    expect(p).toMatchObject({ uploaded: true, thumb: true, origName: job(1, '').name, size: job(1, '').file.size, takenAt: T + 1000 });
  });
  it('같은 사진을 다시 골라도 두 벌이 되지 않고, 다시 내보낸 파일도 이름으로 알아본다', async () => {
    await put([job(1, 'pano-aaaa0001')]);
    const again = await put([job(1, 'pano-aaaa0002'), { ...job(1, 'pano-aaaa0002'), key: 'reexport', file: jpeg(77) }]);
    expect(again).toMatchObject({ added: [], already: [{ key: 'k1', title: '4층 360 자리 1' }, { key: 'reexport', title: '4층 360 자리 1' }] });
    expect((await getView()).panos!.photos).toHaveLength(1);
  });
  it('올리지 못한 것은 기록을 만들지 않고, 다시 넣으면 이어진다', async () => {
    let n = 0;
    block = (u) => u.includes('/photo/') && n++ === 0;
    const r = await put([job(1, 'pano-aaaa0001'), job(2, 'pano-aaaa0002')]);
    expect(r.failed).toHaveLength(1);
    expect((await getView()).panos!.photos).toHaveLength(1);
    block = () => false;
    const rest = await put([job(1, 'pano-aaaa0001'), job(2, 'pano-aaaa0002')]);
    expect([rest.added.length, rest.already.length]).toEqual([1, 1]);
    expect((await getView()).panos!.photos.every((p) => p.uploaded)).toBe(true);
  });
  it('뺀 사진은 저절로 되살아나지 않고, 그사이 지운 자리에는 넣지 않는다', async () => {
    await put([job(1, 'pano-aaaa0001')]);
    const id = (await getView()).panos!.photos[0].id;
    await client.hide(P.id, [{ kind: 'photo', id, hidden: true }]);
    const v = await getView();
    expect(v.panos!.photos).toHaveLength(0);
    expect(v.trash?.photos.map((p) => p.id)).toEqual([id]);
    expect(await put([job(1, 'pano-aaaa0001'), job(2, 'pano-gone0001')])).toMatchObject({ added: [], inTrash: ['k1'], gone: ['k2'] });
  });
  it('올리는 사이에 휴대폰에서 지운 자리면 넣었다고 하지 않는다', async () => {
    const v = await getView();
    const late: typeof dep = { ...dep, reread: async () => {
      const now = Date.now() + 1000;
      await client.putField(P.id, { project: P, sheets: [], pins: [], photos: [], audios: [], tombstones: [{ id: 'pano-aaaa0001', kind: 'pin', deletedAt: now }], files: [] });
      return getView();
    } };
    const r = await importPanos(P.id, wireProjectOf(v.project!), v, [job(1, 'pano-aaaa0001'), job(2, 'pano-aaaa0002')], late);
    expect(r).toMatchObject({ added: ['k2'], gone: ['k1'], failed: [] });
  });
  it('지난번에 맞춘 시계를 다음 번에도 안다', async () => {
    expect(lastOffset(await getView())).toBe(0);
    // 카메라가 90초 빠르다: 이름은 10:01:35, 휴대폰 시계로는 10:00:05
    await put([job(5, 'pano-aaaa0001', { name: 'IMG_20261230_100135_00_005.jpg', takenAt: T + 5000 })]);
    expect(lastOffset(await getView())).toBe(90_000);
  });
  it('다른 자리로 옮긴다', async () => {
    await put([job(1, 'pano-aaaa0001')]);
    const v = await getView();
    await movePano(P.id, wireProjectOf(v.project!), v, v.panos!.photos[0].id, 'pano-aaaa0003', client, Date.now());
    expect(panoSpots(await getView()).map((s) => s.photos.length)).toEqual([1, 0, 0]);
  });
  it('남은 사진만 다시 고르면, 앞서 찬 자리에 저절로 들어가지 않는다', async () => {
    await put([job(12, 'pano-aaaa0001')]);
    const v = await getView();
    const had = v.panos!.photos.map((p) => ({ pinId: p.pinId, takenAt: p.takenAt }));
    expect(pairPanos([{ key: 'left', takenAt: T + 30_000 }], v.panos!.pins, 0, had)[0]).toMatchObject({ pinId: null, why: 'have', near: 'pano-aaaa0001' });
    // 그 뒤에 「다시 찍기」를 눌렀으면 새 사진은 들어간다
    const again = v.panos!.pins.map((p) => (p.id === 'pano-aaaa0001' ? { ...p, ...pressAgain(p, T + 200_000) } : p));
    expect(pairPanos([{ key: 'new', takenAt: T + 210_000 }], again, 0, had)[0]).toMatchObject({ pinId: 'pano-aaaa0001', why: 'ok' });
  });
  it('「다시 찍기」 누른 때가 서버를 지나와도 남아 있다', async () => {
    const p = spot('pano-aaaa0001', 1, 10);
    await sendItems(P.id, P, { sheets: [], pins: [{ ...p, ...pressAgain(p, T + 99_000), updatedAt: Date.now() }], photos: [], audios: [] }, client);
    expect(pressTimes((await getView()).panos!.pins.find((x) => x.id === p.id)!)).toEqual([T + 10_000, T + 99_000]);
  });
});

describe('자른 사진 넣기', () => {
  const cut = { jpeg: jpeg(5), thumb: jpeg(6), floor: { id: 'sheet-4f-0001', name: '4층' }, name: cutName('4층 360 자리 1'), takenAt: T };
  it('그 층의 「층 사진」으로 들어가 보고서 사진이 되고, 같은 칸을 또 넣지 않는다', async () => {
    const save = async () => {
      const v = await getView();
      return saveCut(P.id, wireProjectOf(v.project!), v, cut, dep);
    };
    expect(await save()).toBe('added');
    expect(await save()).toBe('already');
    const v = await getView();
    const f4 = officeFloors(v).find((f) => f.sheet.name === '4층')!;
    expect(f4.photos).toHaveLength(1);
    expect(f4.groups.find((g) => !g.placed)!.photos[0]).toMatchObject({ uploaded: true, takenAt: T });
    expect(cutFrom(f4.photos[0].origName)).toBe('4층 360 자리 1');
    expect(v.counts.photos).toBe(1);
  });
  it('올리지 못하면 기록을 만들지 않는다', async () => {
    block = () => true;
    const v = await getView();
    await expect(saveCut(P.id, wireProjectOf(v.project!), v, cut, dep)).rejects.toThrow('올리지 못했어요');
    expect((await getView()).photos).toHaveLength(0);
  });
});

it('옛 점검에 360 자리가 있으면 「모두 옮겨짐」이라 하지 않는다', async () => {
  const v = await getView();
  const none = { ...v, pins: [], panos: { pins: [], photos: [] } };
  expect(isClean(leftBehind(v, v))).toBe(false);
  expect(isClean(leftBehind(none, none))).toBe(true);
});
