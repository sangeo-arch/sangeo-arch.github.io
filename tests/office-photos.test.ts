/**
 * 사무실 화면 「층별로 보기」(2026-12-15): 파일 이름 · 받기 · 층 옮기기 · 휴대폰 사진 넣기 · 점검 합치기.
 * 실제 서버 코드(server/src/app.ts)를 가짜 표·가짜 S3 로 돌린다 — 사진이 빠지거나 두 벌이 되지 않는지가 핵심.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { handle, type Deps } from '../server/src/app';
import { MemoryFiles, MemoryStore } from '../server/src/memory';
import { buildExport, pinListCsv, planExport, reportSheets } from '../src/lib/officeExport';
import { bundlePhotos, dropPhoto, importPhotoId, importPhotos, joinBundle, photoMime, splitBundle, takenAtFromName, type ImportDeps, type PickedPhoto } from '../src/lib/officeImport';
import { earlierChoice, guessFloor, isClean, leftBehind, mergeSources, planMerge, runMerge, type FloorChoice } from '../src/lib/officeMerge';
import { LOST_SHEET, findFloor, floorPin, floorPinId, newFloor, notMoved, officeFloors, photoPlaces, planMove, planMoveBack, wireProjectOf } from '../src/lib/officePhotos';
import { downloadFiles, sendItems, uploadFiles, type OfficeClient, type UploadFile } from '../src/lib/officeUpload';
import { sha256Hex } from '../src/lib/sync/files';
import { NetError, StatusError } from '../src/lib/sync/http';
import { readZip } from '../src/lib/zip';
import { SEUMTEO_ITEMS, tagOf, type ProjectView, type WirePhoto, type WirePin, type WireProject, type WireSheet } from '../src/shared/sync-model';

const CLIENT = 'test-client';
const T0 = new Date(2026, 11, 15, 9, 0, 0).getTime();
const tag = (code: string) => tagOf(SEUMTEO_ITEMS.find((i) => i.code === code)!);

let files: MemoryFiles;
let deps: Deps;

async function call(routeKey: string, pid: string | undefined, body?: unknown) {
  const r = await handle(
    {
      routeKey,
      pathParameters: pid ? { pid } : {},
      body: body === undefined ? null : JSON.stringify(body),
      requestContext: { authorizer: { jwt: { claims: { token_use: 'access', client_id: CLIENT } } } },
    },
    deps,
  );
  const data = JSON.parse(r.body);
  if (r.statusCode >= 400) throw new StatusError(r.statusCode, data.error);
  return data;
}
const getView = async (pid: string): Promise<ProjectView> => (await call('GET /p/{pid}', pid)).view;

interface Trouble {
  /** 이 파일은 늘 못 올린다 */
  putFail?: (url: string) => boolean;
  /** 이 파일은 늘 못 받는다 */
  getFail?: (url: string) => boolean;
  /** 이 파일은 반만 온다(끊김) */
  cut?: (url: string) => boolean;
  /** PUT /field 를 이만큼 받은 뒤로는 끊긴다 */
  fieldsLeft?: number;
}
function client(t: Trouble = {}): OfficeClient & { puts: number } {
  const c = {
    puts: 0,
    putField: async (pid: string, body: unknown) => {
      if (t.fieldsLeft !== undefined && t.fieldsLeft-- <= 0) throw new StatusError(400, 'cut');
      return call('PUT /p/{pid}/field', pid, body);
    },
    tags: (pid: string, body: unknown) => call('PATCH /p/{pid}/tags', pid, body),
    hide: (pid: string, items: unknown) => call('PATCH /p/{pid}/hide', pid, { items }),
    uploadUrl: (pid: string, f: unknown) => call('POST /p/{pid}/files/upload-url', pid, f),
    done: (pid: string, f: unknown) => call('POST /p/{pid}/files/done', pid, f),
    urls: (pid: string, list: unknown) => call('POST /p/{pid}/files/urls', pid, { files: list }),
    async putFile(url: string, headers: Record<string, string>, blob: Blob) {
      if (t.putFail?.(decodeURIComponent(url))) throw new StatusError(403, 'denied');
      c.puts++;
      const r = await files.put(url, headers, new Uint8Array(await blob.arrayBuffer()));
      if (r.status !== 200) throw new StatusError(r.status, r.code ?? '');
    },
    async fetchFile(url: string) {
      if (t.getFail?.(decodeURIComponent(url))) throw new StatusError(404, 'gone');
      const r = await files.get(url);
      if (!r.object) throw new StatusError(r.status, '');
      const b = r.object.bytes;
      const half = t.cut?.(decodeURIComponent(url)) ? b.slice(0, b.length >> 1) : b;
      return new Blob([half as Uint8Array<ArrayBuffer>], { type: r.object.contentType });
    },
  };
  return c as OfficeClient & { puts: number };
}

const bytes = (n: number, seed: number) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed * 17 + (i >> 8)) & 0xff);
const project = (id: string, name = '한빛빌딩'): WireProject => ({ id, name, date: '2026-12-15', createdAt: T0, updatedAt: T0, metaUpdatedAt: T0 });
const sheet = (id: string, name: string, order: number, kind: 'plan' | 'noplan' = 'plan'): WireSheet => ({
  id,
  name,
  order,
  kind,
  mime: kind === 'plan' ? 'image/png' : '',
  width: 100,
  height: 80,
  createdAt: T0,
  updatedAt: T0,
});
const pin = (id: string, sheetId: string, number: number, more: Partial<WirePin> = {}): WirePin => ({
  id,
  sheetId,
  number,
  x: 0.3,
  y: 0.4,
  location: '',
  memo: '',
  createdAt: T0 + number,
  updatedAt: T0 + number,
  ...more,
});
interface SeedPhoto {
  id: string;
  pinId: string;
  up?: boolean;
  takenAt?: number;
}
let seq = 0;
async function seed(p: WireProject, sheets: WireSheet[], pins: WirePin[], photos: SeedPhoto[], audios: { id: string; pinId: string }[] = []) {
  const c = client();
  const up: UploadFile[] = [];
  const wire: WirePhoto[] = [];
  for (const s of sheets.filter((x) => x.kind === 'plan')) {
    const blob = new Blob([bytes(300, ++seq)], { type: 'image/png' });
    s.sha256 = await sha256Hex(blob);
    up.push({ kind: 'sheet', id: s.id, blob, mime: 'image/png', sha256: s.sha256 });
  }
  for (const [i, ph] of photos.entries()) {
    const blob = new Blob([bytes(900 + i, ++seq)], { type: 'image/jpeg' });
    const thumb = new Blob([bytes(90 + i, ++seq)], { type: 'image/jpeg' });
    const at = ph.takenAt ?? T0 + i * 1000;
    wire.push({ id: ph.id, pinId: ph.pinId, mime: 'image/jpeg', origName: `IMG_${i}.jpg`, size: blob.size, takenAt: at, createdAt: at, updatedAt: at });
    if (ph.up === false) continue;
    up.push({ kind: 'photo', id: ph.id, blob, mime: 'image/jpeg', sha256: await sha256Hex(blob) });
    up.push({ kind: 'thumb', id: ph.id, blob: thumb, mime: 'image/jpeg', sha256: await sha256Hex(thumb) });
  }
  for (const a of audios) {
    const blob = new Blob([bytes(500, ++seq)], { type: 'audio/mp4' });
    up.push({ kind: 'audio', id: a.id, blob, mime: 'audio/mp4', sha256: await sha256Hex(blob) });
  }
  await sendItems(p.id, p, { sheets, pins, photos: wire, audios: audios.map((a) => ({ ...a, mime: 'audio/mp4', durationMs: 1000, createdAt: T0 })) }, c);
  const ok = await uploadFiles(p.id, p, up, c);
  expect(ok.size).toBe(up.length);
}

const MAIN = project('main-project-1');
async function seedMain() {
  await seed(
    MAIN,
    [sheet('sheet-b2-0001', '지하2층', 0), sheet('sheet-08-0001', '8층', 1), sheet('sheet-out-001', '외부', 2, 'noplan')],
    [
      pin('pin-b2-00003', 'sheet-b2-0001', 3, { location: '방화문', memo: '닫히지 않음', prior: { id: 'prior-item-01', text: '방화문 불량', tags: [tag('3.5.4')] } as WirePin['prior'] }),
      pin('pin-08-00001', 'sheet-08-0001', 1, { location: '복도' }),
      pin('pin-08-00002', 'sheet-08-0001', 1, { location: '창호', createdAt: T0 + 50 }),
      pin('pin-out-0001', 'sheet-out-001', 1, { location: '정면' }),
    ],
    [
      { id: 'photo-b2-0001', pinId: 'pin-b2-00003' },
      { id: 'photo-b2-0002', pinId: 'pin-b2-00003' },
      { id: 'photo-08-0001', pinId: 'pin-08-00001' },
      { id: 'photo-08-0002', pinId: 'pin-08-00002' },
      { id: 'photo-out-001', pinId: 'pin-out-0001' },
    ],
    [{ id: 'audio-b2-0001', pinId: 'pin-b2-00003' }],
  );
}

beforeEach(() => {
  files = new MemoryFiles('http://fake-s3', () => Date.now());
  deps = { store: new MemoryStore(), files, now: () => Date.now(), clientId: CLIENT };
  seq = 0;
});

describe('층별 묶음과 파일 이름', () => {
  it('같은 층에 1번 핀이 둘이면 1 · 1-2, 이름은 층_핀번호_위치_순서', async () => {
    await seedMain();
    const v = await getView(MAIN.id);
    const f8 = officeFloors(v).find((f) => f.sheet.name === '8층')!;
    expect(f8.groups.map((g) => g.label)).toEqual(['1', '1-2']);
    const names = photoPlaces(v);
    expect(names.get('photo-b2-0002')!.name).toBe('지하2층_핀3_방화문_2.jpg');
    expect(names.get('photo-08-0002')!.name).toBe('8층_핀1-2_창호_1.jpg');
    expect(names.get('photo-out-001')!.name).toBe('외부_기록1_정면_1.jpg');
    expect(new Set([...names.values()].map((n) => n.name)).size).toBe(5);
  });
  it('앞 사진을 휴지통에 넣어도 뒤 사진 이름은 그대로', async () => {
    await seedMain();
    await call('PATCH /p/{pid}/hide', MAIN.id, { items: [{ kind: 'photo', id: 'photo-b2-0001', hidden: true }] });
    const v = await getView(MAIN.id);
    expect(v.photos.some((p) => p.id === 'photo-b2-0001')).toBe(false);
    expect(photoPlaces(v).get('photo-b2-0002')!.name).toBe('지하2층_핀3_방화문_2.jpg');
  });
  it('층 기록이 서버에 없는 사진도 화면과 「전체 받기」에 나오고, 다른 층으로 옮길 수 있다', async () => {
    await seedMain();
    await seed(MAIN, [], [pin('pin-gone-0001', 'sheet-gone-01', 1, { location: '계단' })], [{ id: 'photo-gone-01', pinId: 'pin-gone-0001' }]);
    const v = await getView(MAIN.id);
    const floors = officeFloors(v);
    expect(floors.flatMap((f) => f.photos)).toHaveLength(v.photos.length);
    expect(floors.at(-1)).toMatchObject({ sheet: { id: LOST_SHEET, name: '층 정보 없는 사진', kind: 'noplan' } });
    expect(planExport(v, { kind: 'all' }).photos).toBe(v.photos.length);
    const plan = planMove(v, new Set(['photo-gone-01']), v.sheets.find((s) => s.name === '8층')!, Date.now());
    await sendItems(MAIN.id, MAIN, plan, client());
    expect(
      officeFloors(await getView(MAIN.id))
        .find((f) => f.sheet.name === '8층')!
        .photos.map((p) => p.id),
    ).toContain('photo-gone-01');
  });
  it('층 이름은 빈칸 차이를 같은 층으로 본다', () => {
    const list = [{ name: '지하2층' }, { name: '8층' }];
    expect(findFloor(list, ' 지하 2층')).toBe(list[0]);
    expect(findFloor(list, '18층')).toBeUndefined();
    expect(findFloor(list, '  ')).toBeUndefined();
  });
});

describe('다른 층으로 옮기기', () => {
  it('사진만 옮기고 핀·메모는 남는다. 따라온 항목은 사진에 붙여 남기고, 되돌리면 처음과 같다', async () => {
    await seedMain();
    const c = client();
    const v0 = await getView(MAIN.id);
    const to = v0.sheets.find((s) => s.name === '8층')!;
    const plan = planMove(v0, new Set(['photo-b2-0001', 'photo-08-0001']), to, Date.now());
    expect(plan.photos).toHaveLength(1);
    expect(plan.same).toBe(1);
    expect(plan.tags).toEqual([{ photoId: 'photo-b2-0001', tag: tag('3.5.4') }]);
    await sendItems(MAIN.id, wireProjectOf(v0.project!), plan, c);
    const v1 = await getView(MAIN.id);
    expect(notMoved(v1, plan)).toEqual([]);
    expect(v1.pins.find((p) => p.id === 'pin-b2-00003')!.memo).toBe('닫히지 않음');
    expect(v1.photos).toHaveLength(5);
    const f8 = officeFloors(v1).find((f) => f.sheet.name === '8층')!;
    expect(f8.groups.at(-1)).toMatchObject({ title: '층 사진', label: '', placed: false });
    expect(photoPlaces(v1).get('photo-b2-0001')!.name).toBe('8층_001.jpg');
    // 점검 이름·점검일은 그대로
    expect(v1.project).toMatchObject({ name: '한빛빌딩', date: '2026-12-15', metaUpdatedAt: T0 });

    await sendItems(MAIN.id, wireProjectOf(v1.project!), planMoveBack(v1, plan, Date.now()), c);
    const v2 = await getView(MAIN.id);
    expect(v2.photos.find((p) => p.id === 'photo-b2-0001')!.pinId).toBe('pin-b2-00003');
  });
  it('이 PC 시계가 느려도 옮긴 것이 이긴다', async () => {
    await seedMain();
    const v0 = await getView(MAIN.id);
    const plan = planMove(v0, new Set(['photo-b2-0002']), v0.sheets.find((s) => s.name === '8층')!, T0 - 86_400_000);
    await sendItems(MAIN.id, wireProjectOf(v0.project!), plan, client());
    expect(notMoved(await getView(MAIN.id), plan)).toEqual([]);
  });
  it('되돌아간 사진은 다시 읽을 때 잡힌다(휴대폰이 더 늦은 시각으로 다시 올린 경우)', async () => {
    await seedMain();
    const v0 = await getView(MAIN.id);
    const plan = planMove(v0, new Set(['photo-b2-0001', 'photo-b2-0002']), v0.sheets.find((s) => s.name === '8층')!, Date.now());
    await sendItems(MAIN.id, wireProjectOf(v0.project!), plan, client());
    const p = v0.photos.find((x) => x.id === 'photo-b2-0001')!;
    const { uploaded: _u, thumb: _t, tags: _g, ...wire } = p;
    await sendItems(MAIN.id, MAIN, { sheets: [], pins: [], audios: [], photos: [{ ...wire, updatedAt: Date.now() + 240_000 }] }, client());
    expect(notMoved(await getView(MAIN.id), plan)).toEqual(['photo-b2-0001']);
  });
  it('목록에 없는 층을 만들며 옮긴다', async () => {
    await seedMain();
    const v0 = await getView(MAIN.id);
    const nf = newFloor('sheet-new-0001', ' 옥탑  1층 ', v0.sheets, Date.now());
    const plan = planMove(v0, new Set(['photo-08-0001']), nf, Date.now());
    await sendItems(MAIN.id, wireProjectOf(v0.project!), plan, client());
    const v1 = await getView(MAIN.id);
    expect(
      officeFloors(v1)
        .find((f) => f.sheet.name === '옥탑 1층')!
        .photos.map((p) => p.id),
    ).toEqual(['photo-08-0001']);
  });
  it('「층 사진」 기록이 휴지통에 있으면 새 기록을 쓴다(옮긴 사진이 안 보이게 되지 않게)', async () => {
    await seedMain();
    const v = await getView(MAIN.id);
    const s = v.sheets[0];
    const trash = { pins: [{ ...pin(floorPinId(s.id), s.id, 9), hiddenAt: 1, photos: 0, newPhotos: 0, changedAfter: false }], photos: [] };
    expect(floorPin({ pins: v.pins, trash }, s, 1).id).toBe(floorPinId(s.id, 2));
  });
});

describe('휴대폰 카메라 사진 넣기', () => {
  const picked = (i: number, takenAt: number | null, name = `사진${i}.jpg`): PickedPhoto => ({
    key: `k${i}`,
    file: new Blob([bytes(400 + i, 100 + i)], { type: 'image/jpeg' }),
    name,
    mime: 'image/jpeg',
    takenAt,
  });
  const ideps = (c: OfficeClient): ImportDeps => ({
    client: c,
    sha256: sha256Hex,
    thumb: async (p) => new Blob([bytes(40, p.file.size)], { type: 'image/jpeg' }),
    now: () => Date.now(),
  });

  it('사진 형식: 동영상은 거르고 HEIC 는 이름으로도 알아본다', () => {
    expect(photoMime({ type: 'image/jpeg', name: 'a' })).toBe('image/jpeg');
    expect(photoMime({ type: '', name: 'IMG_1.HEIC' })).toBe('image/heic');
    expect(photoMime({ type: 'video/mp4', name: 'a.mp4' })).toBeNull();
    expect(photoMime({ type: 'application/pdf', name: 'a.jpg' })).toBeNull();
  });
  it('이름에서 찍은 시각: 카메라 이름만 믿는다', () => {
    const at = new Date(2026, 11, 15, 14, 30, 25).getTime();
    expect(takenAtFromName('20261215_143025.jpg')).toBe(at);
    expect(takenAtFromName('IMG_20261215_143025.jpg')).toBe(at);
    expect(takenAtFromName('KakaoTalk_20261215_143025123.jpg')).toBeNull();
    expect(takenAtFromName('PXL_20261215_053025123.jpg')).toBeNull();
    expect(takenAtFromName('20261332_143025.jpg')).toBeNull();
  });
  it('쉰 자리에서 나누고, 시각 모르는 것은 따로. 나누기·합치기·빼기', () => {
    const m = 60_000;
    const b = bundlePhotos([picked(3, T0 + 30 * m), picked(1, T0), picked(2, T0 + m), picked(4, null)]);
    expect(b.map((x) => x.photos.map((p) => p.key))).toEqual([['k1', 'k2'], ['k3'], ['k4']]);
    const s = splitBundle(b, 'k1', 'k2');
    expect(s.map((x) => x.photos.length)).toEqual([1, 1, 1, 1]);
    expect(joinBundle(s, 'k2').map((x) => x.photos.length)).toEqual([2, 1, 1]);
    expect(dropPhoto(b, 'k3')).toHaveLength(2);
  });
  it('45장을 두 층에 넣고, 다시 넣으면 한 장도 늘지 않는다. 원본은 바이트까지 같다', async () => {
    await seedMain();
    const v0 = await getView(MAIN.id);
    const list = Array.from({ length: 45 }, (_, i) => picked(i, T0 + 3_600_000 + i * 1000));
    const jobs = [
      { photos: list.slice(0, 30), floor: v0.sheets[0] },
      { photos: list.slice(30), floor: v0.sheets[1] },
    ];
    const r = await importPhotos(MAIN.id, wireProjectOf(v0.project!), v0, jobs, ideps(client()));
    expect(r).toEqual({ added: 45, already: [], inTrash: [], failed: [] });
    const v1 = await getView(MAIN.id);
    expect(v1.photos).toHaveLength(50);
    expect(v1.photos.every((p) => p.uploaded)).toBe(true);
    const id = importPhotoId(await sha256Hex(list[7].file));
    const got = await downloadFiles(MAIN.id, [{ kind: 'photo', id, size: list[7].file.size }], client());
    expect(new Uint8Array(await got.blobs.get(`photo|${id}`)!.arrayBuffer())).toEqual(new Uint8Array(await list[7].file.arrayBuffer()));

    const c = client();
    const again = await importPhotos(MAIN.id, wireProjectOf(v1.project!), v1, jobs, ideps(c));
    expect(again.added).toBe(0);
    expect(again.already).toHaveLength(45);
    expect(c.puts).toBe(0);
    expect((await getView(MAIN.id)).photos).toHaveLength(50);
  });
  it('올리지 못한 사진은 빈 기록을 남기지 않고, 다시 넣으면 그것만 들어간다', async () => {
    await seedMain();
    const v0 = await getView(MAIN.id);
    const list = Array.from({ length: 6 }, (_, i) => picked(i, T0 + 3_600_000 + i * 1000));
    const bad = importPhotoId(await sha256Hex(list[2].file));
    const jobs = [{ photos: list, floor: v0.sheets[0] }];
    const r = await importPhotos(MAIN.id, wireProjectOf(v0.project!), v0, jobs, ideps(client({ putFail: (u) => u.includes(`/photo/${bad}/`) })));
    expect(r.added).toBe(5);
    expect(r.failed).toEqual([list[2]]);
    const v1 = await getView(MAIN.id);
    expect(v1.photos.some((p) => p.id === bad)).toBe(false);
    expect(v1.photos.every((p) => p.uploaded)).toBe(true);
    const r2 = await importPhotos(MAIN.id, wireProjectOf(v1.project!), v1, jobs, ideps(client()));
    expect(r2).toMatchObject({ added: 1, failed: [] });
    expect((await getView(MAIN.id)).photos).toHaveLength(11);
  });
  it('서버에 기록만 있고 파일이 안 올라온 사진은 「이미 있음」으로 건너뛰지 않는다', async () => {
    await seedMain();
    const file = picked(1, T0 + 3_600_000);
    await sendItems(MAIN.id, MAIN, { sheets: [], pins: [], audios: [], photos: [{ id: 'photo-wait-01', pinId: 'pin-08-00001', mime: 'image/jpeg', size: file.file.size, takenAt: file.takenAt!, createdAt: T0, updatedAt: T0 } as WirePhoto] }, client());
    const v0 = await getView(MAIN.id);
    expect(v0.photos.find((p) => p.id === 'photo-wait-01')!.uploaded).toBe(false);
    const r = await importPhotos(MAIN.id, wireProjectOf(v0.project!), v0, [{ photos: [file], floor: v0.sheets[0] }], ideps(client()));
    expect(r).toMatchObject({ added: 1, already: [], failed: [] });
    expect((await getView(MAIN.id)).photos.filter((p) => p.uploaded && p.takenAt === file.takenAt)).toHaveLength(1);
  });
  it('서버가 「지금 바쁨」(429)이면 다시 하고, 받지 않은 파일이 있으면 「올라감」으로 세지 않고 멈춘다', async () => {
    await seedMain();
    const blob = new Blob([bytes(300, 77)], { type: 'image/jpeg' });
    const one: UploadFile[] = [{ kind: 'photo', id: 'photo-busy-01', blob, mime: 'image/jpeg', sha256: await sha256Hex(blob) }];
    const c = client();
    let busy = 1;
    const put = c.putFile;
    c.putFile = async (...a) => {
      if (busy-- > 0) throw new StatusError(429, 'busy');
      return put(...a);
    };
    expect([...(await uploadFiles(MAIN.id, MAIN, one, c))]).toEqual(['photo|photo-busy-01']);
    const d = client();
    const field = d.putField;
    d.putField = async (...a) => ({ ...(await field(...a)), dropped: 1, missing: [] });
    await expect(uploadFiles(MAIN.id, MAIN, one, d)).rejects.toThrow('서버가 받지 않은 파일');
  });
  it('시각을 모르는 사진은 찍은 시각을 지어내지 않고, 고른 순서를 지킨다', async () => {
    await seedMain();
    const v0 = await getView(MAIN.id);
    const list = [picked(1, null, 'a1.jpg'), picked(2, null, 'a2.jpg'), picked(3, null, 'a10.jpg')];
    await importPhotos(MAIN.id, wireProjectOf(v0.project!), v0, [{ photos: list, floor: v0.sheets[1] }], ideps(client()));
    const mine = (await getView(MAIN.id)).photos.filter((p) => p.id.startsWith('pc-'));
    expect(mine.map((p) => p.origName)).toEqual(['a1.jpg', 'a2.jpg', 'a10.jpg']);
    expect(mine.every((p) => p.takenAt === 0)).toBe(true);
  });
});

describe('점검 합치기', () => {
  const OLD = project('old-project-01', '한빛빌딩 2');
  async function seedOld() {
    await seed(
      OLD,
      [sheet('sheet-old-001', '옥탑층', 0), sheet('sheet-old-002', '8 층', 1)],
      [pin('pin-old-00001', 'sheet-old-001', 1, { location: '누수', memo: '천장 얼룩' }), pin('pin-old-00002', 'sheet-old-001', 2), pin('pin-old-00003', 'sheet-old-001', 3)],
      [
        { id: 'photo-old-001', pinId: 'pin-old-00001' },
        { id: 'photo-old-002', pinId: 'pin-old-00001' },
        { id: 'photo-old-003', pinId: 'pin-old-00002' },
      ],
      [{ id: 'audio-old-001', pinId: 'pin-old-00001' }],
    );
    await call('PATCH /p/{pid}/tags', OLD.id, { add: [{ photoId: 'photo-old-001', tag: tag('3.5.4') }], remove: [] });
  }
  const choose = (into: ProjectView, keepPins: boolean) => new Map<string, FloorChoice>([['sheet-old-001', { to: into.sheets.find((s) => s.name === '8층')!, keepPins }]]);

  it('층 이름이 달라도 고른 층으로 모두 옮겨지고, 번호가 겹치면 뒤 번호로. 다시 해도 그대로', async () => {
    await seedMain();
    await seedOld();
    const from = await getView(OLD.id);
    const into = await getView(MAIN.id);
    expect(mergeSources(from)).toMatchObject([{ photos: 3, audios: 1, notUploaded: 0, sheet: { name: '옥탑층' } }]);
    expect(guessFloor(from.sheets[1], into)?.name).toBe('8층');
    expect(leftBehind(from, into)).toEqual({ photos: 3, audios: 1, records: 1, trashed: 0, unseen: 0, tags: 0, panos: 0 });

    const plan = planMerge(from, into, choose(into, true), Date.now());
    expect(plan).toMatchObject({ already: 0, inTrash: 0, notUploaded: 0, skipped: 0 });
    // 8층에는 이미 1번이 있다 → 옛 1번은 맨 뒤 3번, 옛 2번은 그대로
    expect(plan.pins.map((p) => [p.id, p.number]).sort()).toEqual([
      ['pin-old-00001', 3],
      ['pin-old-00002', 2],
    ]);
    expect(await runMerge(OLD.id, into, plan, client(), sha256Hex)).toEqual({ copied: 4, failed: 0 });
    const v1 = await getView(MAIN.id);
    expect(v1.photos.find((p) => p.id === 'photo-old-001')!.tags).toEqual([tag('3.5.4')]);
    expect(isClean(leftBehind(from, v1))).toBe(true);
    const f8 = officeFloors(v1).find((f) => f.sheet.name === '8층')!;
    expect(new Set(f8.groups.map((g) => g.label)).size).toBe(f8.groups.length);
    expect(f8.photos).toHaveLength(5);
    expect(v1.pins.some((p) => p.id === 'pin-old-00003')).toBe(false);
    // 원본은 바이트까지 같다
    const want = [{ kind: 'photo' as const, id: 'photo-old-002' }];
    const a = await downloadFiles(OLD.id, want, client());
    const b = await downloadFiles(MAIN.id, want, client());
    expect(new Uint8Array(await b.blobs.get('photo|photo-old-002')!.arrayBuffer())).toEqual(new Uint8Array(await a.blobs.get('photo|photo-old-002')!.arrayBuffer()));
    // 다시 해도 새로 보낼 것이 없다
    expect(earlierChoice(from, v1, 'sheet-old-001')).toEqual({ sheetId: 'sheet-08-0001', keepPins: true });
    expect(planMerge(from, v1, choose(v1, true), Date.now())).toMatchObject({ photos: [], audios: [], pins: [], hides: [], tags: { add: [], remove: [] }, moves: { photos: [], audios: [] }, already: 3 });
    // 옛 점검은 건드리지 않았다
    expect((await getView(OLD.id)).photos).toHaveLength(3);
  });
  it('도면이 다르면 핀 자리 없이: 글 있는 기록은 글과 함께, 글 없는 사진은 「층 사진」으로', async () => {
    await seedMain();
    await seedOld();
    const from = await getView(OLD.id);
    const into = await getView(MAIN.id);
    const plan = planMerge(from, into, choose(into, false), Date.now());
    expect(plan.pins.every((p) => p.id.startsWith('floor-'))).toBe(true);
    await runMerge(OLD.id, into, plan, client(), sha256Hex);
    const v1 = await getView(MAIN.id);
    const loose = officeFloors(v1)
      .find((f) => f.sheet.name === '8층')!
      .groups.filter((g) => !g.placed);
    expect(loose.map((g) => g.title).sort()).toEqual(['층 사진', '핀 자리 모름 · 누수'].sort());
    expect(loose.find((g) => g.pin.memo)!.pin.memo).toBe('천장 얼룩');
    expect(isClean(leftBehind(from, v1))).toBe(true);
    expect(planMerge(from, v1, choose(v1, false), Date.now())).toMatchObject({ photos: [], pins: [], hides: [], moves: { photos: [], audios: [] } });
  });
  it('한 장이라도 못 옮기면 「남은 것」에 잡히고, 다시 하면 이어진다', async () => {
    await seedMain();
    await seedOld();
    const from = await getView(OLD.id);
    const into = await getView(MAIN.id);
    const plan = planMerge(from, into, choose(into, true), Date.now());
    const r = await runMerge(OLD.id, into, plan, client({ putFail: (u) => u.includes('/photo/photo-old-002/') }), sha256Hex);
    expect(r).toEqual({ copied: 3, failed: 1 });
    const v1 = await getView(MAIN.id);
    expect(leftBehind(from, v1).photos).toBe(1);
    const p2 = planMerge(from, v1, choose(v1, true), Date.now());
    expect(p2.photos.map((p) => p.id)).toEqual(['photo-old-002']);
    expect(await runMerge(OLD.id, v1, p2, client(), sha256Hex)).toEqual({ copied: 1, failed: 0 });
    expect(isClean(leftBehind(from, await getView(MAIN.id)))).toBe(true);
  });
  it('아직 휴대폰에만 있는 사진과 고르지 않은 층은 「남은 것」으로 센다', async () => {
    await seedMain();
    await seed(
      OLD,
      [sheet('sheet-old-001', '옥탑층', 0)],
      [pin('pin-old-00001', 'sheet-old-001', 1)],
      [
        { id: 'photo-old-001', pinId: 'pin-old-00001' },
        { id: 'photo-old-002', pinId: 'pin-old-00001', up: false },
      ],
    );
    const from = await getView(OLD.id);
    const into = await getView(MAIN.id);
    const plan = planMerge(from, into, choose(into, true), Date.now());
    expect(plan).toMatchObject({ notUploaded: 1 });
    await runMerge(OLD.id, into, plan, client(), sha256Hex);
    expect(leftBehind(from, await getView(MAIN.id)).photos).toBe(1);
    expect(planMerge(from, into, new Map(), Date.now())).toMatchObject({ skipped: 2, photos: [] });
  });

  const merge = async (choice: (v: ProjectView) => Map<string, FloorChoice>, t: Trouble = {}) => {
    const from = await getView(OLD.id);
    const into = await getView(MAIN.id);
    const plan = planMerge(from, into, choice(into), Date.now());
    const r = await runMerge(OLD.id, into, plan, client(t), sha256Hex);
    // 실제 서버 요청은 1/1000초 안에 잇따르지 않는다(숨기기와 되살리기가 같은 시각이면 숨김이 이김)
    await new Promise((ok) => setTimeout(ok, 4));
    return { plan, r, from: await getView(OLD.id), into: await getView(MAIN.id) };
  };
  const onFloor = (v: ProjectView, name: string) => officeFloors(v).find((f) => f.sheet.name === name)!;
  const to = (name: string, keepPins: boolean) => (v: ProjectView) => new Map<string, FloorChoice>([['sheet-old-001', { to: v.sheets.find((s) => s.name === name)!, keepPins }]]);

  it('가져온 뒤 휴대폰에서 메모를 쓰거나 고치면 「남은 것」에 잡히고, 다시 가져오면 메모가 들어온다', async () => {
    await seedMain();
    await seedOld();
    for (const keep of [true, false]) {
      await merge(to('8층', keep));
      const memo = keep ? '균열 0.3mm 보수 필요' : '균열 0.5mm 로 커짐';
      const full = { memo, parts: ['벽'], place: '지상', reason: '', measures: [{ name: '균열폭', value: '0.3', unit: 'mm' }] } as Partial<WirePin>;
      // 글이 없던 핀에 새로 쓴 메모, 글이 있던 핀에 고친 메모
      await sendItems(OLD.id, OLD, { sheets: [], photos: [], audios: [], pins: [pin('pin-old-00002', 'sheet-old-001', 2, { ...full, updatedAt: Date.now() }), pin('pin-old-00001', 'sheet-old-001', 1, { location: '누수', ...full, updatedAt: Date.now() })] }, client());
      expect(leftBehind(await getView(OLD.id), await getView(MAIN.id))).toMatchObject({ photos: 0, records: 2 });
      const again = await merge(to('8층', keep));
      expect(isClean(leftBehind(again.from, again.into))).toBe(true);
      const f8 = onFloor(again.into, '8층');
      expect(f8.groups.filter((g) => g.pin.memo === memo)).toHaveLength(2);
      // 사진은 그 메모가 적힌 기록에 붙어 있다
      expect(f8.groups.find((g) => g.photos.some((p) => p.id === 'photo-old-003'))!.pin.memo).toBe(memo);
      expect(f8.photos).toHaveLength(5);
    }
  });
  it('옛 점검에서 메모를 지워도 가져온 메모는 남는다', async () => {
    await seedMain();
    await seedOld();
    await merge(to('8층', true));
    await sendItems(OLD.id, OLD, { sheets: [], photos: [], audios: [], pins: [pin('pin-old-00001', 'sheet-old-001', 1, { updatedAt: Date.now() })] }, client());
    const again = await merge(to('8층', true));
    expect(isClean(leftBehind(again.from, again.into))).toBe(true);
    expect(again.into.pins.find((p) => p.id === 'pin-old-00001')!.memo).toBe('천장 얼룩');
  });
  it('가져오다 끊겨도 들어온 사진에는 항목이 붙어 있고, 남길 점검에서 뗀 항목은 다시 가져와도 되살아나지 않는다', async () => {
    await seedMain();
    const many = Array.from({ length: 30 }, (_, i) => `photo-many-${String(i).padStart(3, '0')}`);
    await seed(OLD, [sheet('sheet-old-001', '옥탑층', 0)], [pin('pin-old-00001', 'sheet-old-001', 1)], many.map((id) => ({ id, pinId: 'pin-old-00001' })));
    await call('PATCH /p/{pid}/tags', OLD.id, { add: many.map((photoId) => ({ photoId, tag: tag('3.5.4') })), remove: [] });
    // 기록 → 파일 알림 → 사진 20장 → (끊김)
    await expect(merge(to('8층', true), { fieldsLeft: 3 })).rejects.toThrow();
    const half = (await getView(MAIN.id)).photos.filter((p) => p.id.startsWith('photo-many'));
    expect(half).toHaveLength(20);
    expect(half.every((p) => p.tags.includes(tag('3.5.4')))).toBe(true);
    await call('PATCH /p/{pid}/tags', MAIN.id, { add: [{ photoId: many[1], tag: tag('3.2.2') }], remove: [{ photoId: many[0], tag: tag('3.5.4') }] });
    expect(leftBehind(await getView(OLD.id), await getView(MAIN.id))).toMatchObject({ photos: 10, tags: 1 });
    const again = await merge(to('8층', true));
    expect(isClean(leftBehind(again.from, again.into))).toBe(true);
    expect(again.into.photos.filter((p) => many.includes(p.id) && p.tags.includes(tag('3.5.4')))).toHaveLength(29);
    expect(again.into.photos.find((p) => p.id === many[0])!.tags).toEqual([]);
    // 남길 점검에서 따로 붙인 항목은 건드리지 않는다
    expect(again.into.photos.find((p) => p.id === many[1])!.tags).toContain(tag('3.2.2'));
  });
  it('층을 잘못 골랐으면 다시 골라 가져온다: 앞서 가져온 사진·메모·녹음도 따라가고, 손으로 옮긴 사진은 그대로', async () => {
    await seedMain();
    await seedOld();
    for (const keep of [true, false]) {
      const first = await merge(to('지하2층', keep));
      expect(onFloor(first.into, '지하2층').photos).toHaveLength(5);
      // 한 장은 사람이 「외부」로 옮겨 둠
      const mv = planMove(first.into, new Set(['photo-old-002']), first.into.sheets.find((s) => s.name === '외부')!, Date.now());
      await sendItems(MAIN.id, wireProjectOf(first.into.project!), mv, client());
      const again = await merge(to('8층', keep));
      expect(earlierChoice(again.from, again.into, 'sheet-old-001')).toEqual({ sheetId: 'sheet-08-0001', keepPins: keep });
      expect(onFloor(again.into, '지하2층').photos.map((p) => p.id)).toEqual(['photo-b2-0001', 'photo-b2-0002']);
      const f8 = onFloor(again.into, '8층');
      expect(f8.photos.map((p) => p.id).filter((id) => id.startsWith('photo-old')).sort()).toEqual(['photo-old-001', 'photo-old-003']);
      expect(f8.groups.find((g) => g.pin.memo === '천장 얼룩')!.audios.map((a) => a.id)).toEqual(['audio-old-001']);
      expect(onFloor(again.into, '외부').photos.map((p) => p.id)).toContain('photo-old-002');
      expect(new Set(f8.groups.filter((g) => g.placed).map((g) => g.label)).size).toBe(f8.groups.filter((g) => g.placed).length);
      expect(isClean(leftBehind(again.from, again.into))).toBe(true);
      // 처음으로(다음 바퀴에서 자리를 뺀 채로 다시)
      await sendItems(MAIN.id, wireProjectOf(again.into.project!), planMoveBack(again.into, { from: new Map([['photo-old-002', f8.groups.find((g) => g.pin.memo === '천장 얼룩')!.pin.id]]), photos: mv.photos }, Date.now()), client());
    }
  });
  it('「핀 자리」를 바꿔 골라도 사진·메모·녹음이 한 벌만 남는다(그대로 → 자리 빼고 → 다시 그대로)', async () => {
    await seedMain();
    await seedOld();
    await merge(to('8층', true));
    for (const keep of [false, true, false]) {
      const x = await merge(to('8층', keep));
      const f8 = onFloor(x.into, '8층');
      const memo = f8.groups.filter((g) => g.pin.memo === '천장 얼룩');
      expect(memo).toHaveLength(1);
      expect(memo[0]).toMatchObject({ placed: keep, audios: [{ id: 'audio-old-001' }] });
      expect(memo[0].photos.map((p) => p.id)).toEqual(['photo-old-001', 'photo-old-002']);
      expect(f8.groups.some((g) => g.pin.id === 'pin-old-00002')).toBe(keep);
      expect(f8.photos).toHaveLength(5);
      expect(isClean(leftBehind(x.from, x.into))).toBe(true);
      expect(planMerge(x.from, x.into, to('8층', keep)(x.into), Date.now())).toMatchObject({ pins: [], photos: [], hides: [], moves: { photos: [], audios: [] } });
    }
  });
  it('남길 점검에서 지운 기록·사진은 되살리지 않고, 휴지통에 있다고 알린다', async () => {
    await seedMain();
    await seedOld();
    await merge(to('8층', true));
    await client().hide(MAIN.id, [{ kind: 'pin', id: 'pin-old-00001', hidden: true }, { kind: 'photo', id: 'photo-old-003', hidden: true }]);
    const again = await merge(to('8층', true));
    expect(again.into.pins.some((p) => p.id === 'pin-old-00001')).toBe(false);
    expect(leftBehind(again.from, again.into)).toMatchObject({ photos: 3, records: 1, trashed: 4 });
  });
  // ── 2026-12-15 두 번째 검토에서 나온 경우 ──
  const ids = (v: ProjectView, floor: string) =>
    onFloor(v, floor)
      .photos.map((p) => p.id)
      .filter((id) => id.startsWith('photo-old'))
      .sort();
  const audioFloor = (v: ProjectView, id: string) => v.sheets.find((x) => x.id === v.pins.find((p) => p.id === v.audios.find((a) => a.id === id)!.pinId)!.sheetId)!.name;
  const handMove = async (photos: string[], floor: string) => {
    const v = await getView(MAIN.id);
    await sendItems(MAIN.id, wireProjectOf(v.project!), planMove(v, new Set(photos), v.sheets.find((x) => x.name === floor)!, Date.now()), client());
  };
  const oldPins = (...pins: WirePin[]) => sendItems(OLD.id, OLD, { sheets: [], photos: [], audios: [], pins }, client());
  const seedPlain = (n: number, text: Partial<WirePin> = {}, audio = false) =>
    seed(OLD, [sheet('sheet-old-001', '옥탑층', 0)], [pin('pin-old-00001', 'sheet-old-001', 1, text)], Array.from({ length: n }, (_, i) => ({ id: `photo-old-${String(i + 1).padStart(3, '0')}`, pinId: 'pin-old-00001' })), audio ? [{ id: 'audio-old-001', pinId: 'pin-old-00001' }] : []);

  it('옛 점검에서 지운 기록에 그 뒤 새 사진이 올라왔으면 깨끗하다고 하지 않는다. 되살려 보고 다시 지우면 풀린다', async () => {
    await seedMain();
    await seedOld();
    await client().hide(OLD.id, [{ kind: 'pin', id: 'pin-old-00002', hidden: true }]);
    await new Promise((ok) => setTimeout(ok, 4));
    const x = await merge(to('8층', true));
    expect(isClean(leftBehind(x.from, x.into))).toBe(true);
    await seed(OLD, [], [], [{ id: 'photo-old-009', pinId: 'pin-old-00002' }]);
    const y = await merge(to('8층', true));
    expect(leftBehind(y.from, y.into)).toMatchObject({ photos: 0, unseen: 1 });
    expect(isClean(leftBehind(y.from, y.into))).toBe(false);
    await client().hide(OLD.id, [{ kind: 'pin', id: 'pin-old-00002', hidden: false }]);
    await new Promise((ok) => setTimeout(ok, 4));
    expect(leftBehind(await getView(OLD.id), await getView(MAIN.id))).toMatchObject({ photos: 2, unseen: 0 });
    await client().hide(OLD.id, [{ kind: 'pin', id: 'pin-old-00002', hidden: true }]);
    expect(isClean(leftBehind(await getView(OLD.id), await getView(MAIN.id)))).toBe(true);
  });
  it('녹음만 있는 층도 층을 바꿔 고르면 녹음이 따라간다(같은 핀 사진을 먼저 손으로 옮겼어도)', async () => {
    for (const photos of [0, 1]) {
      deps = { ...deps, store: new MemoryStore() };
      await seedMain();
      await seedPlain(photos, {}, true);
      await merge(to('지하2층', false));
      if (photos) await handMove(['photo-old-001'], '8층');
      expect(earlierChoice(await getView(OLD.id), await getView(MAIN.id), 'sheet-old-001')).toEqual({ sheetId: 'sheet-b2-0001', keepPins: false });
      const x = await merge(to('8층', false));
      expect(audioFloor(x.into, 'audio-old-001')).toBe('8층');
      expect(isClean(leftBehind(x.from, x.into))).toBe(true);
    }
  });
  it('손으로 옮긴 사진이 더 많아도 앞서 고른 층을 바르게 기억하고, 손으로 옮긴 사진은 그대로 둔다', async () => {
    await seedMain();
    await seedPlain(3);
    await merge(to('8층', false));
    await handMove(['photo-old-001', 'photo-old-002'], '외부');
    await seed(OLD, [], [], [{ id: 'photo-old-004', pinId: 'pin-old-00001' }]);
    expect(earlierChoice(await getView(OLD.id), await getView(MAIN.id), 'sheet-old-001')!.sheetId).toBe('sheet-08-0001');
    // 그사이 메모도 썼다 → 손대지 않은 사진은 메모가 적힌 기록으로
    await oldPins(pin('pin-old-00001', 'sheet-old-001', 1, { memo: '균열', updatedAt: Date.now() }));
    const x = await merge(to('8층', false));
    expect(ids(x.into, '8층')).toEqual(['photo-old-003', 'photo-old-004']);
    expect(ids(x.into, '외부')).toEqual(['photo-old-001', 'photo-old-002']);
    expect(x.plan.stayed).toBe(2);
    expect(
      onFloor(x.into, '8층')
        .groups.find((g) => g.pin.memo === '균열')!
        .photos.map((p) => p.id)
        .sort(),
    ).toEqual(['photo-old-003', 'photo-old-004']);
    expect(isClean(leftBehind(x.from, x.into))).toBe(true);
  });
  it('층을 바꿔 옮기다 끊겨도 다시 하면 나머지가 마저 옮겨진다', async () => {
    await seedMain();
    await seedPlain(230);
    await merge(to('지하2층', false));
    await expect(merge(to('8층', false), { fieldsLeft: 1 })).rejects.toThrow();
    expect(ids(await getView(MAIN.id), '지하2층').length).toBeGreaterThan(0);
    const x = await merge(to('8층', false));
    expect(ids(x.into, '8층')).toHaveLength(230);
    expect(ids(x.into, '지하2층')).toEqual([]);
    expect(isClean(leftBehind(x.from, x.into))).toBe(true);
  }, 30_000);
  it('합치기가 비운 기록을 사람이 되살렸어도 앞서 고른 층을 바르게 기억하고, 메모가 두 층에 남지 않는다', async () => {
    await seedMain();
    await seedPlain(2, { memo: '균열' });
    await merge(to('지하2층', true));
    await merge(to('8층', false));
    await client().hide(MAIN.id, [{ kind: 'pin', id: 'pin-old-00001', hidden: false }]);
    await new Promise((ok) => setTimeout(ok, 4));
    const v = await getView(MAIN.id);
    expect(v.pins.filter((p) => p.memo === '균열')).toHaveLength(2);
    expect(earlierChoice(await getView(OLD.id), v, 'sheet-old-001')).toEqual({ sheetId: 'sheet-08-0001', keepPins: false });
    const x = await merge(to('8층', false));
    expect(x.into.pins.filter((p) => p.memo === '균열')).toHaveLength(1);
    expect(ids(x.into, '8층')).toHaveLength(2);
  });
  it('위치 낱말: 사람이 고른 것(계단실)은 지키고, 층에서 저절로 들어간 것은 새 층의 것으로 바꾼다', async () => {
    for (const keep of [true, false]) {
      deps = { ...deps, store: new MemoryStore() };
      await seedMain();
      await seed(
        OLD,
        [sheet('sheet-old-001', '7층', 0)],
        [pin('pin-old-00001', 'sheet-old-001', 1, { place: '계단실' }), pin('pin-old-00002', 'sheet-old-001', 2, { place: '7층' })],
        [
          { id: 'photo-old-001', pinId: 'pin-old-00001' },
          { id: 'photo-old-002', pinId: 'pin-old-00002' },
        ],
      );
      const placeOf = (v: ProjectView, id: string) => v.pins.find((p) => p.id === v.photos.find((x) => x.id === id)!.pinId)!.place;
      const x = await merge(to('8층', keep));
      expect([placeOf(x.into, 'photo-old-001'), placeOf(x.into, 'photo-old-002')]).toEqual(['계단실', '8층']);
      expect(isClean(leftBehind(x.from, x.into))).toBe(true);
      // 가져온 뒤 휴대폰에서 위치를 새로 고르면 남은 것에 잡히고 다시 가져오면 들어온다
      await oldPins(pin('pin-old-00002', 'sheet-old-001', 2, { place: '화장실', updatedAt: Date.now() }));
      const before = leftBehind(await getView(OLD.id), x.into);
      expect(before.records).toBe(1);
      const y = await merge(to('8층', keep));
      expect(placeOf(y.into, 'photo-old-002')).toBe('화장실');
      expect(isClean(leftBehind(y.from, y.into))).toBe(true);
    }
  });
  it('남길 점검에서 사진을 옮긴 뒤 지운 기록은 다시 가져와도 되살아나지 않는다', async () => {
    await seedMain();
    await seedPlain(3, { memo: '잘못 찍음' });
    await merge(to('8층', true));
    await handMove(['photo-old-001'], '외부');
    await client().hide(MAIN.id, [{ kind: 'pin', id: 'pin-old-00001', hidden: true }]);
    await new Promise((ok) => setTimeout(ok, 4));
    for (const keep of [true, false]) {
      const x = await merge(to('8층', keep));
      expect(x.into.pins.some((p) => p.memo === '잘못 찍음')).toBe(false);
      expect(ids(x.into, '외부')).toEqual(['photo-old-001']);
      expect(leftBehind(x.from, x.into)).toMatchObject({ photos: 2, records: 1, trashed: 3 });
    }
  });
  it('사진이 든 채로 지운 기록은, 같은 메모의 다른 기록이 보이더라도 되살리지 않는다', async () => {
    await seedMain();
    await seedPlain(2, { memo: '균열' });
    await merge(to('8층', true));
    const v = (await merge(to('8층', false))).into;
    const loose = v.photos.find((p) => p.id === 'photo-old-001')!.pinId;
    await client().hide(MAIN.id, [{ kind: 'pin', id: 'pin-old-00001', hidden: false }, { kind: 'pin', id: loose, hidden: true }]);
    await new Promise((ok) => setTimeout(ok, 4));
    const x = await merge(to('8층', false));
    expect(x.into.pins.some((p) => p.id === loose)).toBe(false);
    expect(leftBehind(x.from, x.into)).toMatchObject({ photos: 2, trashed: 2 });
  });
  it('「층 사진」째로 지운 사진은 휴지통에 있다고 알린다', async () => {
    await seedMain();
    await seedPlain(2);
    const first = await merge(to('8층', false));
    const loose = first.into.photos.find((p) => p.id === 'photo-old-001')!.pinId;
    await client().hide(MAIN.id, [{ kind: 'pin', id: loose, hidden: true }]);
    await new Promise((ok) => setTimeout(ok, 4));
    const x = await merge(to('8층', false));
    expect(leftBehind(x.from, x.into)).toMatchObject({ photos: 2, trashed: 2 });
  });
  it('층 기록이 없는 옛 점검의 사진도 가져올 수 있다', async () => {
    await seedMain();
    await seed(OLD, [], [pin('pin-old-00001', 'sheet-gone-01', 1)], [{ id: 'photo-old-001', pinId: 'pin-old-00001' }]);
    const from = await getView(OLD.id);
    expect(mergeSources(from)).toMatchObject([{ photos: 1, sheet: { id: LOST_SHEET } }]);
    const x = await merge((v) => new Map([[LOST_SHEET, { to: v.sheets.find((s) => s.name === '8층')!, keepPins: false }]]));
    expect(isClean(leftBehind(x.from, x.into))).toBe(true);
    expect(onFloor(x.into, '8층').photos.map((p) => p.id)).toContain('photo-old-001');
  });
});

describe('받기', () => {
  it('전체·층·고른 것·한 장의 이름이 같고, 묶음 안 사진 수와 크기가 맞다', async () => {
    await seedMain();
    await call('PATCH /p/{pid}/tags', MAIN.id, { add: [{ photoId: 'photo-08-0001', tag: tag('3.5.4') }], remove: [] });
    const v = await getView(MAIN.id);
    const all = planExport(v, { kind: 'all' });
    expect(all.photos).toBe(5);
    expect(all.notUploaded).toEqual([]);
    const paths = all.files.map((f) => f.path);
    expect(paths).toContain('사진/지하2층/지하2층_핀3_방화문_2.jpg');
    expect(paths).toContain('녹음/지하2층/지하2층_핀3_방화문_녹음1.m4a');
    expect(paths.filter((p) => p.startsWith('보고서항목별/3.5.4 '))).toHaveLength(3);
    expect(all.plans.map((p) => p.path)).toEqual(['평면도/지하2층_핀평면도.png', '평면도/8층_핀평면도.png']);
    expect(planExport(v, { kind: 'floor', sheetId: 'sheet-b2-0001' }).files.map((f) => f.path)).toContain('지하2층_핀3_방화문_2.jpg');
    const one = planExport(v, { kind: 'photos', ids: new Set(['photo-b2-0002']) });
    expect(one.fileName).toBe('지하2층_핀3_방화문_2.jpg');
    const r1 = await buildExport(MAIN.id, v, one, client());
    expect(r1.blob.size).toBe(v.photos.find((p) => p.id === 'photo-b2-0002')!.size);

    const r2 = await buildExport(MAIN.id, v, planExport(v, { kind: 'photos', ids: new Set(['photo-b2-0002', 'photo-out-001']) }), client());
    expect([...(await readZip(r2.blob)).keys()].sort()).toEqual(['외부_기록1_정면_1.jpg', '지하2층_핀3_방화문_2.jpg'].sort());
    expect(r2).toMatchObject({ photos: 2, failed: [], notUploaded: [] });
  });
  it('이 층 받기에도 그 층의 점검표·핀 목록·사진대지가 들어간다(1GB 넘는 점검은 전체 받기가 막히므로)', async () => {
    await seedMain();
    const v = await getView(MAIN.id);
    const plan = planExport(v, { kind: 'floor', sheetId: 'sheet-b2-0001' });
    expect(plan).toMatchObject({ documents: true, docSheetId: 'sheet-b2-0001' });
    expect(planExport(v, { kind: 'photos', ids: new Set(['photo-b2-0002', 'photo-out-001']) }).documents).toBe(false);
    const r = await buildExport(MAIN.id, v, plan, client());
    const zip = await readZip(r.blob);
    const names = [...zip.keys()];
    const csv = names.find((n) => n.startsWith('점검표_') && n.endsWith('_지하2층.csv'));
    expect(csv).toBeTruthy();
    // 다른 층 기록은 넣지 않는다(그 층 사진은 받지 않았으므로)
    const text = await (await zip.get(csv!)!.blob()).text();
    expect(text).toContain('지하2층');
    expect(text).not.toContain('8층');
    // 사진대지는 만들어 넣거나, 못 만들면 「빠진 것」에 이름이 남는다(빈손으로 조용히 끝나지 않음)
    const hwpx = names.some((n) => n.startsWith('사진대지_') && n.endsWith('_지하2층.hwpx'));
    expect(hwpx || r.failed.includes('사진대지(한글 파일)')).toBe(true);
    expect(names.some((n) => n.startsWith('보고서항목별/'))).toBe(false);
  }, 20_000);
  it('못 받은 사진·덜 받은 사진·안 올라온 사진은 빼고, 빠진 이름을 묶음과 화면에 남긴다', async () => {
    await seedMain();
    await seed(MAIN, [], [], [{ id: 'photo-wait-01', pinId: 'pin-08-00001', up: false, takenAt: T0 + 99_000 }]);
    const v = await getView(MAIN.id);
    const plan = planExport(v, { kind: 'photos', ids: new Set(v.photos.map((p) => p.id)) });
    const r = await buildExport(MAIN.id, v, plan, client({ getFail: (u) => u.includes('/photo/photo-out-001/'), cut: (u) => u.includes('/photo/photo-b2-0001/') }));
    expect(r.photos).toBe(3);
    expect(r.failed.sort()).toEqual(['외부_기록1_정면_1.jpg', '지하2층_핀3_방화문_1.jpg'].sort());
    expect(r.notUploaded).toEqual(['8층_핀1_복도_2.jpg']);
    expect([...(await readZip(r.blob)).keys()]).toContain('빠진 사진.txt');
  }, 15_000);
  it('항목이 여럿 붙은 사진을 못 받아도 한 장으로 센다', async () => {
    await seedMain();
    await call('PATCH /p/{pid}/tags', MAIN.id, { add: ['3.5.4', '3.2.2'].map((t) => ({ photoId: 'photo-08-0001', tag: tag(t) })), remove: [] });
    const v = await getView(MAIN.id);
    const plan = planExport(v, { kind: 'all' });
    expect(plan.files.filter((f) => f.id === 'photo-08-0001').length).toBeGreaterThan(1);
    const r = await buildExport(MAIN.id, v, plan, client({ getFail: (u) => u.includes('/photo/photo-08-0001/') }));
    expect(r.failed.filter((n) => n.includes('복도'))).toHaveLength(1);
  }, 20_000);
  it('모두 못 받으면 빈 묶음을 주지 않고 알린다', async () => {
    await seedMain();
    const v = await getView(MAIN.id);
    const plan = planExport(v, { kind: 'photos', ids: new Set(v.photos.map((p) => p.id)) });
    await expect(buildExport(MAIN.id, v, plan, client({ getFail: () => true }))).rejects.toThrow('사진을 받지 못했어요');
  }, 15_000);
  it('핀 찍은 것 목록에는 도면에 찍은 곳만, 「층 사진」은 넣지 않는다', async () => {
    await seedMain();
    const v0 = await getView(MAIN.id);
    await sendItems(MAIN.id, wireProjectOf(v0.project!), planMove(v0, new Set(['photo-08-0002']), v0.sheets[0], Date.now()), client());
    const v = await getView(MAIN.id);
    const text = await pinListCsv(v, reportSheets(v, new Map()))!.text();
    expect(text).toContain('핀 1-2');
    expect(text).toContain('닫히지 않음');
    expect(text).not.toContain('층 사진');
  });
  it('인터넷이 잠깐 끊겨도 세 번까지 다시 받는다', async () => {
    await seedMain();
    let n = 0;
    const c = client();
    const flaky: OfficeClient = { ...c, fetchFile: (u, s) => (n++ < 2 ? Promise.reject(new NetError('끊김')) : c.fetchFile(u, s)) };
    const r = await downloadFiles(MAIN.id, [{ kind: 'photo', id: 'photo-b2-0001' }], flaky);
    expect(r.missing).toEqual([]);
    expect(n).toBe(3);
  }, 15_000);
});
