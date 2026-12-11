/**
 * 1단계 서버 자동 시험(가짜 S3·가짜 표) — docs/설계-서버·대시보드.md §6 1단계 확인 항목:
 * 같은 사진 두 번 → 1개, 도착 순서를 바꿔도 같은 결과, 지운 기록 뒤 옛 고침 숨김, 미래 시각 자름,
 * 옛 이름이 새 이름 안 덮음, 지운 id·모르는 형식 받음, ID 토큰·큰 파일 거절.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { handle, type Deps } from '../src/app';
import { MemoryFiles, MemoryStore } from '../src/memory';
import { FUTURE_SKEW_MS, hexToBase64, mergeProject, SEUMTEO_ITEMS, tagOf, type FieldRequest, type ProjectView } from '../../src/shared/sync-model';

const CLIENT = 'test-client-id';
const ACCESS = { token_use: 'access', client_id: CLIENT };
const PID = 'proj-0001-aaaa';
const SHEET = 'sheet-0001-aaaa';
const T0 = 1_800_000_000_000;

let clock = T0;
let store: MemoryStore;
let files: MemoryFiles;
let deps: Deps;

function fresh() {
  clock = T0;
  store = new MemoryStore();
  files = new MemoryFiles('http://fake-s3', () => clock);
  deps = { store, files, now: () => clock, clientId: CLIENT };
}

async function call(routeKey: string, pid?: string, body?: unknown, claims: Record<string, unknown> = ACCESS) {
  const res = await handle(
    { routeKey, pathParameters: pid ? { pid } : {}, body: body === undefined ? null : JSON.stringify(body), requestContext: { authorizer: { jwt: { claims } } } },
    deps,
  );
  return { status: res.statusCode, body: JSON.parse(res.body), headers: res.headers };
}

const bytes = (s: string) => new TextEncoder().encode(s);
async function shaHex(b: Uint8Array): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b as Uint8Array<ArrayBuffer>)), (x) => x.toString(16).padStart(2, '0')).join('');
}

const project = (o: Partial<FieldRequest['project']> = {}) => ({ id: PID, name: '한빛빌딩', date: '2026-12-09', createdAt: T0 - 1000, updatedAt: T0 - 1000, metaUpdatedAt: T0 - 1000, ...o });
const sheet = (o: Record<string, unknown> = {}) => ({ id: SHEET, name: '1층', order: 0, kind: 'noplan', mime: '', width: 0, height: 0, createdAt: T0 - 900, updatedAt: T0 - 900, ...o });
const pin = (id: string, o: Record<string, unknown> = {}) => ({ id, sheetId: SHEET, number: 1, x: 0.5, y: 0.5, location: '로비', memo: '', createdAt: T0 - 800, updatedAt: T0 - 800, ...o });
const photo = (id: string, pinId: string, o: Record<string, unknown> = {}) => ({ id, pinId, mime: 'image/jpeg', origName: 'a.jpg', size: 10, takenAt: T0 - 700, createdAt: T0 - 700, updatedAt: T0 - 700, ...o });

async function field(body: Record<string, unknown>) {
  return call('PUT /p/{pid}/field', PID, { project: project(), ...body });
}

async function view(): Promise<ProjectView> {
  const r = await call('GET /p/{pid}', PID);
  expect(r.status).toBe(200);
  return r.body.view;
}

/** 휴대폰처럼: upload-url → (필요하면) PUT → done */
async function upload(kind: string, id: string, data: Uint8Array, mime = 'image/jpeg') {
  const sha256 = await shaHex(data);
  const u = await call('POST /p/{pid}/files/upload-url', PID, { kind, id, sha256, size: data.length, mime });
  if (u.status !== 200) return { step: 'upload-url', ...u };
  if (u.body.done) return { step: 'already', ...u };
  const put = await files.put(u.body.url, u.body.headers, data);
  if (put.status !== 200) return { step: 'put', status: put.status, body: put };
  const d = await call('POST /p/{pid}/files/done', PID, { kind, id, sha256, size: data.length });
  return { step: 'done', ...d };
}

describe('서버 1단계', () => {
  beforeEach(fresh);

  it('같은 사진을 두 번 올려도 1개만 남고, 같은 현장 기록을 다시 보내도 표가 안 바뀐다', async () => {
    const data = bytes('사진 원본 바이트');
    const body = { sheets: [sheet()], pins: [pin('pin-0001-aaaa')], photos: [photo('photo-0001-aaaa', 'pin-0001-aaaa', { size: data.length })], files: [{ kind: 'photo', id: 'photo-0001-aaaa', size: data.length, mime: 'image/jpeg' }] };
    const r1 = await field(body);
    expect(r1.status).toBe(200);
    expect(r1.body.missing).toEqual([{ kind: 'photo', id: 'photo-0001-aaaa' }]);
    expect((await upload('photo', 'photo-0001-aaaa', data)).body).toEqual({ verified: true });
    const again = await upload('photo', 'photo-0001-aaaa', data);
    expect(again.step).toBe('already');
    expect(files.objects.size).toBe(1);
    const r2 = await field(body); // 올라간 수를 맞춘다(META 한 번 씀)
    expect(r2.body.missing).toEqual([]);
    const writes = store.writes;
    await field(body);
    // 기록·파일 알림·수가 같으면 다시 쓰지 않는다
    expect(store.writes).toBe(writes);
    const v = await view();
    expect(v.photos).toHaveLength(1);
    expect(v.counts).toMatchObject({ photos: 1, photosUp: 1 });
  });

  it('도착 순서를 바꿔도 같은 결과', async () => {
    const reqs: Record<string, unknown>[] = [
      { project: project({ name: '옛 이름', metaUpdatedAt: T0 - 1000, updatedAt: T0 - 500 }), sheets: [sheet()], pins: [pin('pin-a-000001', { memo: 'v1', updatedAt: T0 - 600 })] },
      { project: project({ name: '새 이름', metaUpdatedAt: T0 - 400, updatedAt: T0 - 400 }), pins: [pin('pin-a-000001', { memo: 'v2', updatedAt: T0 - 300 }), pin('pin-b-000001', { number: 2, updatedAt: T0 - 300 })] },
      { sheets: [sheet({ name: '1층 고침', kind: 'plan', mime: 'image/png', width: 100, height: 50, sha256: 'a'.repeat(64), updatedAt: T0 - 200 })], tombstones: [{ id: 'pin-b-000001', kind: 'pin', deletedAt: T0 - 250 }] },
      { pins: [pin('pin-c-000001', { number: 3, memo: '같은 시각 ㄱ', updatedAt: T0 - 100 })], photos: [photo('photo-c-00001', 'pin-c-000001')] },
      { pins: [pin('pin-c-000001', { number: 3, memo: '같은 시각 ㄴ', updatedAt: T0 - 100 })], tombstones: [{ id: 'photo-zz-0001', kind: 'photo', deletedAt: T0 }] },
      { project: project({ name: '옛 이름', metaUpdatedAt: T0 - 1000, updatedAt: T0 - 50 }), sheets: [sheet({ name: '1층', updatedAt: T0 - 900 })] },
    ];
    const orders = [
      [0, 1, 2, 3, 4, 5],
      [5, 4, 3, 2, 1, 0],
      [3, 0, 5, 1, 4, 2],
      [2, 5, 1, 3, 0, 4],
    ];
    const results: string[] = [];
    for (const order of orders) {
      fresh();
      for (const i of order) expect((await call('PUT /p/{pid}/field', PID, { project: project(), ...reqs[i] })).status).toBe(200);
      // 같은 것을 한 번 더 보내도 같아야 한다
      for (const i of order.slice(0, 2)) await call('PUT /p/{pid}/field', PID, { project: project(), ...reqs[i] });
      results.push(JSON.stringify(await view()));
    }
    expect(new Set(results).size).toBe(1);
    const v = JSON.parse(results[0]) as ProjectView;
    expect(v.project?.name).toBe('새 이름');
    expect(v.pins.map((p) => [p.id, p.memo])).toEqual([
      ['pin-a-000001', 'v2'],
      ['pin-c-000001', '같은 시각 ㄴ'],
    ]);
    // 도면 있는 층으로 바뀐 것은 옛 「도면 없는 곳」 기록이 늦게 와도 되돌아가지 않는다
    expect(v.sheets).toEqual([{ id: SHEET, name: '1층 고침', order: 0, kind: 'plan', uploaded: false }]);
  });

  it('지운 기록 뒤의 옛 고침은 숨기고, 지운 뒤에 고친 것은 보인다', async () => {
    await field({ sheets: [sheet()], pins: [pin('pin-x-000001', { updatedAt: T0 - 500 }), pin('pin-y-000001', { number: 2, updatedAt: T0 - 500 })], photos: [photo('photo-x-00001', 'pin-x-000001')] });
    await field({ tombstones: [{ id: 'pin-x-000001', kind: 'pin', deletedAt: T0 - 400 }, { id: 'pin-y-000001', kind: 'pin', deletedAt: T0 - 400 }] });
    // 늦게 도착한 옛 고침(지우기 전 시각) → 계속 숨김
    await field({ pins: [pin('pin-x-000001', { memo: '옛 고침', updatedAt: T0 - 450 })] });
    // 다른 기기에서 지운 뒤에 고침 → 보임
    await field({ pins: [pin('pin-y-000001', { number: 2, memo: '지운 뒤 고침', updatedAt: T0 - 300 })] });
    let v = await view();
    expect(v.pins.map((p) => p.id)).toEqual(['pin-y-000001']);
    expect(v.photos).toEqual([]); // 숨긴 기록의 사진도 숨김
    // 층: 지운 기록이 있어도 보이는 기록이 있으면 남는다
    await field({ tombstones: [{ id: SHEET, kind: 'sheet', deletedAt: T0 - 200 }] });
    v = await view();
    expect(v.sheets.map((s) => s.id)).toEqual([SHEET]);
    await field({ tombstones: [{ id: 'pin-y-000001', kind: 'pin', deletedAt: T0 - 100 }] });
    v = await view();
    expect(v.sheets).toEqual([]);
    expect(v.pins).toEqual([]);
  });

  it('미래 시각은 서버 시각 + 5분까지로 잘라, 틀린 시계가 영영 이기지 못한다', async () => {
    await field({ sheets: [sheet()], pins: [pin('pin-f-000001', { memo: '시계가 하루 빠른 휴대폰', updatedAt: T0 + 24 * 3600_000 })] });
    const stored = JSON.parse(store.dump().find((i) => i.SK === 'R#pin-f-000001')!.d!);
    expect(stored.updatedAt).toBe(T0 + FUTURE_SKEW_MS);
    clock = T0 + 10 * 60_000;
    await field({ pins: [pin('pin-f-000001', { memo: '10분 뒤 바른 시계', updatedAt: clock })] });
    expect((await view()).pins[0].memo).toBe('10분 뒤 바른 시계');
  });

  it('옛 이름이 새 이름을 덮지 않는다(점검 updatedAt 이 더 늦어도)', async () => {
    for (const order of [
      [0, 1],
      [1, 0],
    ]) {
      fresh();
      const reqs = [
        { project: project({ name: '새 이름', metaUpdatedAt: T0 - 100, updatedAt: T0 - 100 }) },
        // 이름을 고치기 전 휴대폰이 기록만 고쳐 점검 updatedAt 은 더 늦음
        { project: project({ name: '옛 이름', date: '2026-12-01', metaUpdatedAt: T0 - 900, updatedAt: T0 - 10 }) },
      ];
      for (const i of order) await call('PUT /p/{pid}/field', PID, reqs[i]);
      const v = await view();
      expect(v.project).toMatchObject({ name: '새 이름', date: '2026-12-09', updatedAt: T0 - 10 });
      const list = await call('GET /p');
      expect(list.body.projects).toEqual([expect.objectContaining({ id: PID, name: '새 이름', date: '2026-12-09' })]);
    }
  });

  it('지운 id·모르는 파일 형식도 받고, 올리면 「남음」이 줄어든다', async () => {
    const data = bytes('알 수 없는 형식의 그림');
    await field({
      sheets: [sheet()],
      pins: [pin('pin-u-000001')],
      photos: [photo('photo-u-00001', 'pin-u-000001', { mime: 'image/x-weird', size: data.length })],
      tombstones: [{ id: 'photo-gone-001', kind: 'photo', deletedAt: T0 - 10 }],
      files: [
        { kind: 'photo', id: 'photo-u-00001', size: data.length, mime: 'image/x-weird' },
        { kind: 'photo', id: 'photo-gone-001', size: data.length, mime: 'image/jpeg' },
      ],
    });
    const u = await call('POST /p/{pid}/files/upload-url', PID, { kind: 'photo', id: 'photo-u-00001', sha256: await shaHex(data), size: data.length, mime: 'image/x-weird' });
    expect(u.status).toBe(200);
    expect(u.body.headers['content-type']).toBe('application/octet-stream');
    expect((await upload('photo', 'photo-u-00001', data, 'image/x-weird')).body).toEqual({ verified: true });
    // 이미 지운 사진의 파일도 받는다(휴대폰의 「N장 남음」이 영영 안 줄어드는 일 방지)
    expect((await upload('photo', 'photo-gone-001', data, 'image/jpeg')).body).toEqual({ verified: true });
    const r = await field({ files: [{ kind: 'photo', id: 'photo-u-00001', size: data.length, mime: 'image/x-weird' }, { kind: 'photo', id: 'photo-gone-001', size: data.length, mime: 'image/jpeg' }] });
    expect(r.body.missing).toEqual([]);
    const v = await view();
    expect(v.photos).toEqual([expect.objectContaining({ id: 'photo-u-00001', mime: 'application/octet-stream', uploaded: true })]);
    expect(v.counts).toMatchObject({ photos: 1, photosUp: 1 });
  });

  it('ID 토큰·다른 앱 토큰·큰 파일은 거절한다', async () => {
    expect((await call('GET /p', undefined, undefined, { token_use: 'id', aud: CLIENT, client_id: CLIENT })).status).toBe(403);
    expect((await call('GET /p', undefined, undefined, { token_use: 'access', client_id: 'other-app' })).status).toBe(403);
    expect((await call('GET /p', undefined, undefined, {})).status).toBe(403);
    const sha256 = 'b'.repeat(64);
    expect((await call('POST /p/{pid}/files/upload-url', PID, { kind: 'photo', id: 'photo-big-001', sha256, size: 50 * 1024 * 1024 + 1, mime: 'image/jpeg' })).status).toBe(413);
    expect((await call('POST /p/{pid}/files/upload-url', PID, { kind: 'sheet', id: 'sheet-big-001', sha256, size: 100 * 1024 * 1024 + 1, mime: 'image/png' })).status).toBe(413);
    // 도면 100MB 까지는 된다(알린 뒤)
    await field({ files: [{ kind: 'sheet', id: 'sheet-big-001', size: 100 * 1024 * 1024, mime: 'image/png', sha256 }, { kind: 'photo', id: 'photo-big-001', size: 60 * 1024 * 1024, mime: 'image/jpeg' }] });
    expect((await call('POST /p/{pid}/files/upload-url', PID, { kind: 'sheet', id: 'sheet-big-001', sha256, size: 100 * 1024 * 1024, mime: 'image/png' })).status).toBe(200);
    // 상한을 넘는 파일은 알려도 받지 않으므로 올리기 주소도 없다
    expect((await call('POST /p/{pid}/files/upload-url', PID, { kind: 'photo', id: 'photo-big-001', sha256, size: 50 * 1024 * 1024, mime: 'image/jpeg' })).status).toBe(409);
    // 잘못된 점검 id
    expect((await call('GET /p/{pid}', 'x', undefined)).status).toBe(400);
  });

  it('알리지 않은 파일은 올리기 주소를 주지 않고, 내용이 다르면 S3 가 거절해 확인되지 않는다', async () => {
    const data = bytes('원본');
    const sha256 = await shaHex(data);
    expect((await call('POST /p/{pid}/files/upload-url', PID, { kind: 'photo', id: 'photo-n-00001', sha256, size: data.length, mime: 'image/jpeg' })).body).toEqual({ error: 'undeclared' });
    await field({ files: [{ kind: 'photo', id: 'photo-n-00001', size: data.length, mime: 'image/jpeg' }] });
    const u = await call('POST /p/{pid}/files/upload-url', PID, { kind: 'photo', id: 'photo-n-00001', sha256, size: data.length, mime: 'image/jpeg' });
    const evil = bytes('다른');
    expect(evil.length).toBe(data.length);
    expect((await files.put(u.body.url, u.body.headers, evil)).code).toBe('BadDigest');
    expect((await files.put(u.body.url, { ...u.body.headers, 'content-type': 'text/html' }, data)).code).toBe('SignatureDoesNotMatch');
    const d = await call('POST /p/{pid}/files/done', PID, { kind: 'photo', id: 'photo-n-00001', sha256, size: data.length });
    expect(d).toMatchObject({ status: 409, body: { error: 'absent' } });
    // 15분이 지난 주소는 못 쓴다
    clock += 16 * 60_000;
    expect((await files.put(u.body.url, u.body.headers, data)).status).toBe(403);
  });

  it('「이 휴대폰에서만 지우기」 확인: 서버에서 빠진 파일은 다시 열어 보고 「없음」으로 돌려준다', async () => {
    const a = bytes('사진 A');
    const b = bytes('사진 B');
    const list = [
      { kind: 'photo', id: 'photo-a-00001', size: a.length, mime: 'image/jpeg', sha256: await shaHex(a) },
      { kind: 'photo', id: 'photo-b-00001', size: b.length, mime: 'image/jpeg', sha256: await shaHex(b) },
    ];
    await field({ files: list });
    await upload('photo', 'photo-a-00001', a);
    await upload('photo', 'photo-b-00001', b);
    expect((await field({ files: list, verify: true })).body.missing).toEqual([]);
    files.objects.delete(`p/${PID}/photo/photo-b-00001/${list[1].sha256}`);
    // 확인 없이 물으면 표만 보고 「있음」
    expect((await field({ files: list })).body.missing).toEqual([]);
    // 지우기 전 확인은 S3 를 다시 열어 봄 → 빠진 것을 알려 주고 확인 기록도 지운다
    expect((await field({ files: list, verify: true })).body.missing).toEqual([{ kind: 'photo', id: 'photo-b-00001' }]);
    expect((await field({ files: list })).body.missing).toEqual([{ kind: 'photo', id: 'photo-b-00001' }]);
    expect((await upload('photo', 'photo-b-00001', b)).body).toEqual({ verified: true });
    expect((await field({ files: list, verify: true })).body.missing).toEqual([]);
  });

  it('도면은 그림을 바꾸면 새 해시가 올라가야 「올라감」', async () => {
    const v1 = bytes('도면 그림 1');
    const v2 = bytes('도면 그림 2!');
    const s1 = { kind: 'plan', mime: 'image/png', width: 10, height: 10, sha256: await shaHex(v1), updatedAt: T0 - 500 };
    await field({ sheets: [sheet(s1)], files: [{ kind: 'sheet', id: SHEET, size: v1.length, mime: 'image/png', sha256: s1.sha256 }] });
    await upload('sheet', SHEET, v1, 'image/png');
    expect((await view()).sheets[0].uploaded).toBe(true);
    const s2 = { ...s1, sha256: await shaHex(v2), updatedAt: T0 - 100 };
    const r = await field({ sheets: [sheet(s2)], files: [{ kind: 'sheet', id: SHEET, size: v2.length, mime: 'image/png', sha256: s2.sha256 }] });
    expect(r.body.missing).toEqual([{ kind: 'sheet', id: SHEET }]);
    expect((await view()).sheets[0].uploaded).toBe(false);
    await upload('sheet', SHEET, v2, 'image/png');
    expect((await view()).sheets[0].uploaded).toBe(true);
  });

  it('두 PC 가 같은 사진에 다른 항목을 동시에 붙여도 둘 다 남고, 빼기도 된다', async () => {
    const [t1, t2] = [tagOf(SEUMTEO_ITEMS[0]), tagOf(SEUMTEO_ITEMS[20])];
    await field({ sheets: [sheet()], pins: [pin('pin-t-000001')], photos: [photo('photo-t-00001', 'pin-t-000001')] });
    const [r1, r2] = await Promise.all([
      call('PATCH /p/{pid}/tags', PID, { add: [{ photoId: 'photo-t-00001', tag: t1 }] }),
      call('PATCH /p/{pid}/tags', PID, { add: [{ photoId: 'photo-t-00001', tag: t2 }] }),
    ]);
    expect([r1.status, r2.status]).toEqual([200, 200]);
    expect((await view()).photos[0].tags).toEqual([t1, t2]);
    await call('PATCH /p/{pid}/tags', PID, { remove: [{ photoId: 'photo-t-00001', tag: t1 }] });
    expect((await view()).photos[0].tags).toEqual([t2]);
    expect((await call('PATCH /p/{pid}/tags', PID, { add: [{ photoId: 'photo-t-00001', tag: '9.9.9 없는 항목' }] })).status).toBe(400);
    expect(SEUMTEO_ITEMS).toHaveLength(47);
  });

  it('받기 주소: 확인된 파일만, 200개까지, 받으면 원본과 바이트까지 같다', async () => {
    const data = bytes('받을 원본');
    await field({ sheets: [sheet()], pins: [pin('pin-g-000001')], photos: [photo('photo-g-00001', 'pin-g-000001', { size: data.length })], files: [{ kind: 'photo', id: 'photo-g-00001', size: data.length, mime: 'image/jpeg' }] });
    let r = await call('POST /p/{pid}/files/urls', PID, { files: [{ kind: 'photo', id: 'photo-g-00001' }, { kind: 'thumb', id: 'photo-g-00001' }] });
    expect(r.body.urls.map((u: { url: string | null }) => u.url)).toEqual([null, null]);
    await upload('photo', 'photo-g-00001', data);
    r = await call('POST /p/{pid}/files/urls', PID, { files: [{ kind: 'photo', id: 'photo-g-00001' }] });
    expect(r.headers['cache-control']).toBe('no-store');
    const got = await files.get(r.body.urls[0].url);
    expect(got.status).toBe(200);
    expect(Array.from(got.object!.bytes)).toEqual(Array.from(data));
    const many = Array.from({ length: 201 }, () => ({ kind: 'photo', id: 'photo-g-00001' }));
    expect((await call('POST /p/{pid}/files/urls', PID, { files: many })).status).toBe(400);
  });

  it('모양이 틀린 항목 하나는 빼고 나머지는 받는다, 점검 id 가 다르면 전체 거절', async () => {
    const r = await field({ sheets: [sheet()], pins: [pin('pin-ok-00001'), { id: 'x', sheetId: SHEET }, 'nope'] });
    expect(r.body.dropped).toBe(2);
    expect((await view()).pins.map((p) => p.id)).toEqual(['pin-ok-00001']);
    expect((await call('PUT /p/{pid}/field', PID, { project: project({ id: 'other-project-1' }) })).status).toBe(400);
    const tooMany = Array.from({ length: 251 }, (_, i) => pin(`pin-many-${String(i).padStart(4, '0')}`));
    expect((await field({ pins: tooMany })).status).toBe(400);
  });

  // ── 4단계 적대적 검토(2026-12-09)에서 고친 것 ──
  it('글자가 길어 잘렸으면 altered 로 알리고, 점검일은 검사한 10자만 저장한다', async () => {
    const r = await field({
      project: project({ date: '2026-12-09' + 'x'.repeat(50) }),
      sheets: [sheet({ name: '층'.repeat(250) })],
      pins: [pin('pin-long-0001', { memo: '메'.repeat(20001), place: '지'.repeat(60) }), pin('pin-ok-00002')],
    });
    expect(r.status).toBe(200);
    expect(r.body.dropped).toBe(0);
    expect(r.body.altered).toBe(4);
    const v = await view();
    expect(v.project?.date).toBe('');
    expect(v.sheets[0].name).toHaveLength(200);
    const ok = await field({ sheets: [sheet()], pins: [pin('pin-ok-00002', { memo: '보통 메모' })] });
    expect(ok.body.altered).toBe(0);
  });

  it('같은 시각이면 해시 없는 도면 기록이 해시를 지우지 못하고, 지우기 전 확인은 층 기록의 그림과 같아야 한다', async () => {
    const v1 = bytes('도면 그림 1');
    const sha = await shaHex(v1);
    const withSha = { kind: 'plan', mime: 'image/png', width: 10, height: 10, sha256: sha, updatedAt: T0 - 500 };
    const noSha = { kind: 'plan', mime: 'image/png', width: 10, height: 10, updatedAt: T0 - 500 };
    const file = { kind: 'sheet', id: SHEET, size: v1.length, mime: 'image/png', sha256: sha };
    await field({ sheets: [sheet(withSha)], files: [file] });
    await upload('sheet', SHEET, v1, 'image/png');
    await field({ sheets: [sheet(noSha)] });
    expect((await view()).sheets[0].uploaded).toBe(true);
    expect((await field({ files: [file], verify: true })).body.missing).toEqual([]);
    // 더 늦은 해시 없는 기록이 들어오면(그림을 못 읽은 휴대폰) 확인은 「없음」 → 지우기 막힘
    await field({ sheets: [sheet({ ...noSha, updatedAt: T0 - 100 })] });
    expect((await field({ files: [file], verify: true })).body.missing).toEqual([{ kind: 'sheet', id: SHEET }]);
  });

  it('한 번 확인된 사진 자리에는 다른 내용을 받지 않고, 알린 판 수에는 상한이 있다', async () => {
    const a = bytes('진짜 사진');
    const fake = bytes('바꿔치기 사진!');
    await field({ files: [{ kind: 'photo', id: 'photo-x-00001', size: a.length, mime: 'image/jpeg' }] });
    expect((await upload('photo', 'photo-x-00001', a)).body).toEqual({ verified: true });
    await field({ files: [{ kind: 'photo', id: 'photo-x-00001', size: fake.length, mime: 'image/jpeg' }] });
    const r = await upload('photo', 'photo-x-00001', fake);
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('conflict');
    const many = Array.from({ length: 30 }, (_, i) => ({ kind: 'thumb', id: 'photo-x-00001', size: 100 + i, mime: 'image/jpeg' }));
    for (let i = 0; i < many.length; i += 10) await field({ files: many.slice(i, i + 10) });
    const it = (await store.query(`P#${PID}`)).find((x) => x.SK === 'F#thumb#photo-x-00001');
    expect(it?.dec?.length).toBe(20);
  });

  it('PUT 은 됐는데 확인이 끊겼으면, 다시 물을 때 올리지 않고 바로 확인한다(같은 판이 쌓이지 않게)', async () => {
    const a = bytes('끊긴 사진');
    const sha256 = await shaHex(a);
    await field({ files: [{ kind: 'photo', id: 'photo-y-00001', size: a.length, mime: 'image/jpeg' }] });
    const u = await call('POST /p/{pid}/files/upload-url', PID, { kind: 'photo', id: 'photo-y-00001', sha256, size: a.length, mime: 'image/jpeg' });
    expect((await files.put(u.body.url, u.body.headers, a)).status).toBe(200);
    const again = await call('POST /p/{pid}/files/upload-url', PID, { kind: 'photo', id: 'photo-y-00001', sha256, size: a.length, mime: 'image/jpeg' });
    expect(again.body).toEqual({ done: true });
    expect((await field({ files: [{ kind: 'photo', id: 'photo-y-00001', size: a.length, mime: 'image/jpeg' }] })).body.missing).toEqual([]);
  });

  it('16진수 해시를 S3 base64 로 바르게 바꾼다', () => {
    const hex = '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08';
    const bin = String.fromCharCode(...hex.match(/../g)!.map((h) => parseInt(h, 16)));
    expect(hexToBase64(hex)).toBe(btoa(bin));
  });
});

describe('사무실 화면: 건물 정보·건축물대장·휴지통 (2026-12-09)', () => {
  beforeEach(fresh);
  const LEDGER = 'ledger-0001-aaaa';

  it('건물 정보는 휴대폰 기록이 다시 와도 지워지지 않고, 목록에 주소가 나온다', async () => {
    await field({ sheets: [sheet()] });
    const b = { roadAddress: ' 서울특별시 중구 예시로 1 ', approvalDate: '1996.07.26', floors: '지하 1층, 지상 5층', bogus: 'x', name: 3 };
    expect((await call('PATCH /p/{pid}/building', PID, { building: b })).status).toBe(200);
    clock += 1000;
    await field({ sheets: [sheet()], project: project({ updatedAt: clock, metaUpdatedAt: clock, name: '새 이름' }) });
    const v = await view();
    expect(v.project?.name).toBe('새 이름');
    expect(v.project?.building).toEqual({ roadAddress: '서울특별시 중구 예시로 1', approvalDate: '1996.07.26', floors: '지하 1층, 지상 5층' });
    const list = (await call('GET /p')).body.projects;
    expect(list[0]).toMatchObject({ id: PID, address: '서울특별시 중구 예시로 1' });
    // 다시 고치면 통째로 바뀐다(빈 칸 = 지움)
    await call('PATCH /p/{pid}/building', PID, { building: { address: '예시동1가 1' } });
    expect((await view()).project?.building).toEqual({ address: '예시동1가 1' });
    expect((await call('GET /p')).body.projects[0].address).toBe('예시동1가 1');
    // 없는 점검은 404, building 이 빠진 요청은 거절(건물 정보를 통째로 지우지 않게)
    expect((await call('PATCH /p/{pid}/building', 'proj-none-0001', { building: {} })).status).toBe(404);
    expect((await call('PATCH /p/{pid}/building', PID, {})).status).toBe(400);
    expect((await call('PATCH /p/{pid}/building', PID, { building: ['x'] })).status).toBe(400);
    expect((await view()).project?.building).toEqual({ address: '예시동1가 1' });
  });

  it('건축물대장 파일: 알린 뒤에만 올라가고, 받기 주소는 지금 건축물대장만, 같은 id 에 다른 내용은 거절', async () => {
    await field({ sheets: [sheet()] });
    const data = bytes('%PDF-1.4 건축물대장');
    const sha256 = await shaHex(data);
    // 알리기 전에는 올리기 주소를 주지 않는다
    expect((await upload('ledger', LEDGER, data, 'application/pdf')).status).toBe(409);
    const meta = { id: LEDGER, name: '건축물대장.pdf', mime: 'application/pdf', size: data.length, sha256 };
    expect((await call('PATCH /p/{pid}/building', PID, { building: { roadAddress: '예시로 1' }, ledger: meta })).status).toBe(200);
    let v = await view();
    // 다 올라가기 전에는 「올라가는 중」으로만 둔다
    expect(v.project?.ledger).toBeUndefined();
    expect(v.project?.ledgerNext).toMatchObject({ id: LEDGER, name: '건축물대장.pdf', mime: 'application/pdf', size: data.length });
    expect(v.ledgerUploaded).toBe(false);
    expect(v.ledgerPending).toBe(true);
    expect((await upload('ledger', LEDGER, data, 'application/pdf')).body).toEqual({ verified: true });
    v = await view();
    expect(v.project?.ledger).toMatchObject({ id: LEDGER, sha256 });
    expect(v.project?.ledgerNext).toBeUndefined();
    expect(v.ledgerUploaded).toBe(true);
    expect(v.ledgerPending).toBe(false);
    const r = await call('POST /p/{pid}/files/urls', PID, {
      files: [
        { kind: 'ledger', id: LEDGER },
        { kind: 'ledger', id: 'ledger-other-01' },
      ],
    });
    expect(r.body.urls[0].url).toBeTruthy();
    expect(r.body.urls[1].url).toBeNull();
    // 건물 정보만 고쳐도 파일은 그대로
    await call('PATCH /p/{pid}/building', PID, { building: { roadAddress: '예시로 2' } });
    expect((await view()).project?.ledger?.id).toBe(LEDGER);
    // 확인된 id 에 다른 내용을 알리면 거절
    const other = bytes('다른 파일');
    expect((await call('PATCH /p/{pid}/building', PID, { building: {}, ledger: { ...meta, size: other.length, sha256: await shaHex(other) } })).status).toBe(
      409,
    );
    // 새 파일로 바꾸다 끊겨도 예전 건축물대장은 그대로 받을 수 있다
    clock += 10;
    const data2 = bytes('%PDF-1.4 새 건축물대장');
    const meta2 = { id: 'ledger-0003-aaaa', name: '새.pdf', mime: 'application/pdf', size: data2.length, sha256: await shaHex(data2) };
    await call('PATCH /p/{pid}/building', PID, { building: { roadAddress: '예시로 3' }, ledger: meta2 });
    v = await view();
    expect(v.project?.ledger?.id).toBe(LEDGER);
    expect(v.ledgerUploaded).toBe(true);
    expect(v.ledgerPending).toBe(true);
    expect((await call('POST /p/{pid}/files/urls', PID, { files: [{ kind: 'ledger', id: LEDGER }] })).body.urls[0].url).toBeTruthy();
    // 휴대폰 기록이 와도 올라가는 중인 표시는 남는다
    clock += 10;
    await field({ sheets: [sheet()] });
    expect((await view()).project?.ledgerNext?.id).toBe('ledger-0003-aaaa');
    expect((await upload('ledger', 'ledger-0003-aaaa', data2, 'application/pdf')).body).toEqual({ verified: true });
    v = await view();
    expect(v.project?.ledger?.id).toBe('ledger-0003-aaaa');
    expect(v.ledgerPending).toBe(false);
    expect((await call('POST /p/{pid}/files/urls', PID, { files: [{ kind: 'ledger', id: LEDGER }] })).body.urls[0].url).toBeNull();
    // PDF·그림이 아닌 형식은 octet-stream 으로
    await call('PATCH /p/{pid}/building', PID, {
      building: {},
      ledger: { id: 'ledger-0002-aaaa', name: 'a.exe', mime: 'application/x-msdownload', size: 5, sha256: await shaHex(bytes('abcde')) },
    });
    expect((await view()).project?.ledgerNext?.mime).toBe('application/octet-stream');
  });

  it('휴대폰(현장 기록)으로는 건축물대장 파일을 알릴 수 없다', async () => {
    const r = await field({ sheets: [sheet()], files: [{ kind: 'ledger', id: 'ledger-phone-001', size: 10, mime: 'application/pdf', sha256: 'a'.repeat(64) }] });
    expect(r.status).toBe(200);
    expect(r.body.dropped).toBe(1);
    expect((await call('POST /p/{pid}/files/upload-url', PID, { kind: 'ledger', id: 'ledger-phone-001', sha256: 'a'.repeat(64), size: 10 })).status).not.toBe(200);
  });

  it('점검 휴지통: 목록·열기에서 숨고, 휴지통에 기한 없이 보이며 되살릴 수 있다. 휴대폰 기록이 와도 숨긴 채로(휴지통에 「새 기록」 표시)', async () => {
    await field({ sheets: [sheet()] });
    expect((await call('PATCH /p/{pid}/trash', PID, { trashed: 'yes' })).status).toBe(400);
    expect((await call('PATCH /p/{pid}/trash', PID, { trashed: true })).status).toBe(200);
    expect((await call('GET /p')).body.projects).toEqual([]);
    expect((await call('GET /p/{pid}', PID)).status).toBe(404);
    expect((await call('GET /trash')).body.projects).toMatchObject([{ id: PID, trashedAt: clock }]);
    expect((await call('GET /trash')).body.projects[0].changedAfterTrash).toBeUndefined();
    clock += 1000;
    // 휴대폰 시각은 지운 때보다 이르지만(지하에서 찍고 늦게 올림) 서버가 받은 때로 판단한다
    await field({ sheets: [sheet()], pins: [pin('pin-tr-00001')] });
    expect((await call('GET /p')).body.projects).toEqual([]);
    expect((await call('GET /trash')).body.projects[0].changedAfterTrash).toBe(true);
    // 되살리기
    expect((await call('PATCH /p/{pid}/trash', PID, { trashed: false })).status).toBe(200);
    expect((await call('GET /p')).body.projects).toHaveLength(1);
    expect((await call('GET /trash')).body.projects).toEqual([]);
    expect((await view()).pins).toHaveLength(1);
    // 오래 지나도 휴지통에 있고 되살릴 수 있다(서버는 지우지 않으므로)
    await call('PATCH /p/{pid}/trash', PID, { trashed: true });
    clock += 400 * 24 * 60 * 60 * 1000;
    // 같은 기록을 다시 보내기만 하면(바뀐 것 없음) 「새 기록」이 아니다
    await field({ sheets: [sheet()], pins: [pin('pin-tr-00001')] });
    expect((await call('GET /trash')).body.projects).toHaveLength(1);
    expect((await call('GET /trash')).body.projects[0].changedAfterTrash).toBeUndefined();
    expect((await call('PATCH /p/{pid}/trash', PID, { trashed: false })).status).toBe(200);
    // 두 번 눌러도 오류 아님(목록이 늦게 바뀌는 경우)
    expect((await call('PATCH /p/{pid}/trash', PID, { trashed: false })).status).toBe(200);
    expect((await call('GET /p')).body.projects).toHaveLength(1);
    expect((await call('PATCH /p/{pid}/trash', 'proj-none-0001', { trashed: true })).status).toBe(404);
  });

  it('기록·사진 휴지통: 보기·수에서 빠지고 휴지통에 나오며, 되살리면 돌아온다. 휴대폰이 그 기록을 고쳐 보내도 숨긴 채로', async () => {
    const data = bytes('사진');
    const ph = (id: string) => photo(id, 'pin-h-000001', { size: data.length });
    await field({
      sheets: [sheet()],
      pins: [pin('pin-h-000001'), pin('pin-h-000002', { number: 2 })],
      photos: [ph('photo-h-00001'), ph('photo-h-00002'), photo('photo-h-00003', 'pin-h-000002')],
    });
    expect((await call('PATCH /p/{pid}/hide', PID, { items: [{ kind: 'photo', id: 'photo-h-00001', hidden: true }] })).status).toBe(200);
    let v = await view();
    expect(v.photos.map((p) => p.id)).toEqual(['photo-h-00002', 'photo-h-00003']);
    expect(v.counts.photos).toBe(2);
    expect(v.trash?.photos.map((p) => p.id)).toEqual(['photo-h-00001']);
    expect((await call('GET /p')).body.projects[0].photos).toBe(2);
    // 기록 하나를 숨기면 그 안 사진도 안 보이고, 휴지통에는 기록이 사진 수와 함께
    clock += 10;
    await call('PATCH /p/{pid}/hide', PID, { items: [{ kind: 'pin', id: 'pin-h-000002', hidden: true }] });
    v = await view();
    expect(v.pins.map((p) => p.id)).toEqual(['pin-h-000001']);
    expect(v.photos.map((p) => p.id)).toEqual(['photo-h-00002']);
    expect(v.trash?.pins).toMatchObject([{ id: 'pin-h-000002', photos: 1, newPhotos: 0, changedAfter: false }]);
    // 사진 종류로 기록 id 를 숨겨도 기록은 숨지 않는다(종류마다 따로)
    await call('PATCH /p/{pid}/hide', PID, { items: [{ kind: 'photo', id: 'pin-h-000001', hidden: true }] });
    expect((await view()).pins.map((p) => p.id)).toEqual(['pin-h-000001']);
    // 지운 기록에 휴대폰이 새 사진을 올리면 휴지통에 「새 사진」 수가 보인다 — 찍은 시각(휴대폰)이 지운 때보다 일러도 서버가 받은 때로
    clock += 10;
    await field({ sheets: [sheet()], photos: [photo('photo-h-00004', 'pin-h-000002')] });
    expect((await view()).trash?.pins).toMatchObject([{ id: 'pin-h-000002', photos: 2, newPhotos: 1, changedAfter: false }]);
    // 휴대폰이 그 기록을 고쳐 보내도 숨긴 채로(휴지통에 「바뀜」 표시)
    clock += 10;
    await field({ sheets: [sheet()], pins: [pin('pin-h-000002', { number: 2, memo: '고침', updatedAt: T0 - 10 })] });
    expect((await view()).pins.map((p) => p.id)).toEqual(['pin-h-000001']);
    expect((await view()).trash?.pins).toMatchObject([{ id: 'pin-h-000002', changedAfter: true }]);
    // 되살리기
    clock += 10;
    await call('PATCH /p/{pid}/hide', PID, {
      items: [
        { kind: 'pin', id: 'pin-h-000002', hidden: false },
        { kind: 'photo', id: 'photo-h-00001', hidden: false },
      ],
    });
    v = await view();
    expect(v.pins).toHaveLength(2);
    expect(v.photos).toHaveLength(4);
    expect(v.trash).toEqual({ pins: [], photos: [], docs: [] });
    // 틀린 요청
    expect((await call('PATCH /p/{pid}/hide', PID, { items: [] })).status).toBe(400);
    expect((await call('PATCH /p/{pid}/hide', PID, { items: [{ kind: 'sheet', id: SHEET, hidden: true }] })).status).toBe(400);
    expect(
      (
        await call('PATCH /p/{pid}/hide', PID, {
          items: Array.from({ length: 201 }, (_, i) => ({ kind: 'photo', id: `photo-many-${String(i).padStart(3, '0')}`, hidden: true })),
        })
      ).status,
    ).toBe(400);
  });
});

describe('사무실 화면: 진행 상태·목록 거르기 칸 (2026-12-09)', () => {
  beforeEach(fresh);
  const listed = async () => (await call('GET /p')).body.projects as { id: string; stage: string; use?: string; address?: string }[];

  it('진행 상태를 바꾸면 보기·목록에 나오고, 칸이 없던 점검은 「점검 중」', async () => {
    await field({ sheets: [sheet()] });
    expect((await view()).project?.stage).toBeUndefined();
    expect((await listed())[0]).toMatchObject({ id: PID, stage: 'inspect' });
    expect((await listed())[0].use).toBeUndefined();
    clock += 1000;
    expect((await call('PATCH /p/{pid}/stage', PID, { stage: 'report' })).body).toEqual({ ok: true, stage: 'report' });
    let v = await view();
    expect(v.project).toMatchObject({ stage: 'report', stageAt: clock });
    expect((await listed())[0].stage).toBe('report');
    clock += 1000;
    await call('PATCH /p/{pid}/stage', PID, { stage: 'delivered' });
    expect((await listed())[0].stage).toBe('delivered');
    // 같은 상태를 두 번 눌러도 ok, 표는 안 바뀐다
    const w = store.writes;
    expect((await call('PATCH /p/{pid}/stage', PID, { stage: 'delivered' })).status).toBe(200);
    expect(store.writes).toBe(w);
    // 「점검 중」으로 되돌리기도 된다
    clock += 1000;
    await call('PATCH /p/{pid}/stage', PID, { stage: 'inspect' });
    v = await view();
    expect(v.project?.stage).toBe('inspect');
    expect((await listed())[0].stage).toBe('inspect');
  });

  it('휴대폰 현장 기록이 다시 와도(이름을 고쳐도) 진행 상태는 남는다 — 도착 순서와 상관없이', async () => {
    await field({ sheets: [sheet()] });
    clock += 1000;
    await call('PATCH /p/{pid}/stage', PID, { stage: 'report' });
    clock += 1000;
    await field({ sheets: [sheet()], project: project({ updatedAt: clock, metaUpdatedAt: clock, name: '새 이름' }) });
    const v = await view();
    expect(v.project).toMatchObject({ name: '새 이름', stage: 'report' });
    expect((await listed())[0]).toMatchObject({ stage: 'report' });
    // 휴대폰이 stage 칸을 몰래 보내도 받지 않는다(휴대폰은 바꾸지 않음)
    clock += 1000;
    await field({ sheets: [sheet()], project: { ...project({ updatedAt: clock, metaUpdatedAt: clock, name: '새 이름' }), stage: 'delivered', stageAt: clock + 10_000 } });
    expect((await view()).project?.stage).toBe('report');
    // 건물 정보를 고쳐도 남고, 진행 상태를 바꿔도 건물 정보가 남는다
    clock += 1000;
    await call('PATCH /p/{pid}/building', PID, { building: { roadAddress: '서울특별시 중구 예시로 1', mainUse: '업무시설' } });
    clock += 1000;
    await call('PATCH /p/{pid}/stage', PID, { stage: 'delivered' });
    expect((await view()).project).toMatchObject({ stage: 'delivered', building: { roadAddress: '서울특별시 중구 예시로 1', mainUse: '업무시설' } });
  });

  it('목록에 주용도(use)가 나오고, 건물 정보에서 지우면 목록에서도 빠진다', async () => {
    await field({ sheets: [sheet()] });
    await call('PATCH /p/{pid}/building', PID, { building: { roadAddress: '부산광역시 해운대구 예시로 2', mainUse: ' 제2종근린생활시설 ' } });
    expect((await listed())[0]).toMatchObject({ address: '부산광역시 해운대구 예시로 2', use: '제2종근린생활시설', stage: 'inspect' });
    clock += 1000;
    await call('PATCH /p/{pid}/building', PID, { building: { roadAddress: '부산광역시 해운대구 예시로 2' } });
    expect((await listed())[0].use).toBeUndefined();
  });

  it('분류 칸이 없던 예전 목록 줄도 기록(d)에서 진행 상태·주용도를 읽는다', async () => {
    await field({ sheets: [sheet()] });
    await call('PATCH /p/{pid}/building', PID, { building: { mainUse: '업무시설' } });
    await call('PATCH /p/{pid}/stage', PID, { stage: 'report' });
    // 이 기능 전에 쓴 줄처럼 stage·use 칸을 없앤다
    const meta = store.dump().find((i) => i.PK === `P#${PID}` && i.SK === 'META')!;
    store.poke(meta.PK, meta.SK, { stage: undefined, use: undefined });
    expect((await listed())[0]).toMatchObject({ stage: 'report', use: '업무시설' });
  });

  it('틀린 값은 400, 없는 점검·휴지통 점검은 404', async () => {
    await field({ sheets: [sheet()] });
    for (const bad of [{}, { stage: '' }, { stage: '점검 중' }, { stage: 'done' }, { stage: 1 }, { stage: null }]) {
      expect((await call('PATCH /p/{pid}/stage', PID, bad)).status).toBe(400);
    }
    expect((await call('PATCH /p/{pid}/stage', PID, ['report'])).status).toBe(400);
    expect((await view()).project?.stage).toBeUndefined();
    expect((await call('PATCH /p/{pid}/stage', 'proj-none-0001', { stage: 'report' })).status).toBe(404);
    await call('PATCH /p/{pid}/trash', PID, { trashed: true });
    expect((await call('PATCH /p/{pid}/stage', PID, { stage: 'report' })).status).toBe(404);
    // 휴지통 목록에도 진행 상태 칸이 있다
    expect((await call('GET /trash')).body.projects[0]).toMatchObject({ id: PID, stage: 'inspect' });
  });

  it('두 PC 가 거의 동시에 바꾸면 서버 시각이 늦은 쪽이 이긴다(합치는 순서와 상관없이)', async () => {
    const base = { ...project(), building: { mainUse: '업무시설' }, buildingAt: T0 };
    const early = { ...base, stage: 'delivered' as const, stageAt: T0 + 1 };
    const late = { ...base, stage: 'report' as const, stageAt: T0 + 2 };
    const phone = project({ updatedAt: T0 + 5, metaUpdatedAt: T0 + 5, name: '새 이름' });
    for (const order of [
      [early, late, phone],
      [late, early, phone],
      [phone, early, late],
      [late, phone, early],
    ]) {
      const m = order.reduce<ReturnType<typeof mergeProject> | undefined>((acc, x) => mergeProject(acc, x), undefined)!;
      expect(m).toMatchObject({ stage: 'report', stageAt: T0 + 2, name: '새 이름', building: { mainUse: '업무시설' } });
    }
    // 실제 요청 둘이 겹쳐도 표가 깨지지 않고, 보기·목록이 같은 값
    await field({ sheets: [sheet()] });
    await Promise.all([call('PATCH /p/{pid}/stage', PID, { stage: 'report' }), call('PATCH /p/{pid}/stage', PID, { stage: 'delivered' })]);
    const v = await view();
    expect(['report', 'delivered']).toContain(v.project?.stage);
    expect((await listed())[0].stage).toBe(v.project?.stage);
  });
});

describe('사무실 화면: 올린 자료·지난번 지적·받을 서류 (2026-12-11)', () => {
  beforeEach(fresh);
  const PIN = 'pin-p-000001';
  const PHOTO = 'photo-p-00001';
  const seed = (pinExtra: Record<string, unknown> = {}) => field({ sheets: [sheet()], pins: [pin(PIN, pinExtra)], photos: [photo(PHOTO, PIN)] });
  const [T1, T2] = [tagOf(SEUMTEO_ITEMS.find((i) => i.code === '3.2.2')!), tagOf(SEUMTEO_ITEMS.find((i) => i.code === '3.2.9')!)];

  async function docBody(id: string, pages: { id: string; data: Uint8Array }[], file?: Uint8Array, o: Record<string, unknown> = {}) {
    return {
      id,
      title: '정화조 청소 영수증',
      method: 'document',
      ...(file ? { file: { name: '영수증.pdf', mime: 'application/pdf', size: file.length, sha256: await shaHex(file) } } : {}),
      pages: await Promise.all(pages.map(async (p) => ({ id: p.id, mime: 'image/jpeg', size: p.data.length, sha256: await shaHex(p.data), width: 100, height: 140 }))),
      ...o,
    };
  }
  const docCall = (doc: unknown, declare = false) => call('PATCH /p/{pid}/docs', PID, declare ? { doc, declare: true } : { doc });

  /** 알리기 → 올리기 → 만들기 */
  async function makeDoc(id: string, pages: { id: string; data: Uint8Array }[], file?: Uint8Array, o: Record<string, unknown> = {}) {
    const doc = await docBody(id, pages, file, o);
    expect((await docCall(doc, true)).status).toBe(200);
    if (file) expect((await upload('doc', id, file, 'application/pdf')).body).toEqual({ verified: true });
    for (const p of pages) expect((await upload('page', p.id, p.data)).body).toEqual({ verified: true });
    const r = await docCall(doc);
    expect(r.status).toBe(200);
    return doc;
  }

  it('자료는 파일을 알리고 다 올린 뒤에만 생긴다(다 안 올렸으면 409 not-uploaded), 다시 보내도 하나, 현장 사진 수에는 안 들어간다', async () => {
    await seed();
    const pdf = bytes('%PDF 원본');
    const pg = bytes('쪽1 jpg');
    const doc = await docBody('doc-0001-aaaa', [{ id: 'page-0001-aaaa', data: pg }], pdf);
    // 알리기 전에는 올리기 주소를 주지 않는다
    expect((await upload('page', 'page-0001-aaaa', pg)).status).toBe(409);
    expect((await docCall(doc, true)).status).toBe(200);
    expect((await view()).docs).toEqual([]);
    let r = await docCall(doc);
    expect([r.status, r.body.error]).toEqual([409, 'not-uploaded']);
    await upload('page', 'page-0001-aaaa', pg);
    r = await docCall(doc);
    expect([r.status, r.body.error]).toEqual([409, 'not-uploaded']); // 원본 PDF 가 아직
    await upload('doc', 'doc-0001-aaaa', pdf, 'application/pdf');
    expect((await docCall(doc)).status).toBe(200);
    expect((await docCall(doc)).status).toBe(200);
    expect((await docCall(doc, true)).status).toBe(200);
    const v = await view();
    expect(v.docs).toHaveLength(1);
    expect(v.docs![0]).toMatchObject({ title: '정화조 청소 영수증', method: 'document', fileUp: true });
    expect(v.docs![0].pages[0]).toMatchObject({ id: 'page-0001-aaaa', uploaded: true, thumbUp: false, tags: [] });
    expect(v.counts.photos).toBe(1);
    // 받기 주소: 쪽·원본
    const u = await call('POST /p/{pid}/files/urls', PID, { files: [{ kind: 'page', id: 'page-0001-aaaa' }, { kind: 'doc', id: 'doc-0001-aaaa' }] });
    expect(u.body.urls.every((x: { url: string | null }) => !!x.url)).toBe(true);
  });

  it('쪽에 항목을 붙이면 세움터 항목처럼 보이고, 자료를 휴지통에 넣었다 되살릴 수 있다', async () => {
    await seed();
    await makeDoc('doc-0002-aaaa', [{ id: 'page-0002-aaaa', data: bytes('a') }, { id: 'page-0003-aaaa', data: bytes('b') }]);
    await call('PATCH /p/{pid}/tags', PID, { add: [{ photoId: 'page-0002-aaaa', tag: T1 }] });
    let v = await view();
    expect(v.docs![0].pages.map((p) => p.tags)).toEqual([[T1], []]);
    expect((await call('PATCH /p/{pid}/hide', PID, { items: [{ kind: 'doc', id: 'doc-0002-aaaa', hidden: true }] })).status).toBe(200);
    v = await view();
    expect(v.docs).toEqual([]);
    expect(v.trash!.docs!.map((d) => d.id)).toEqual(['doc-0002-aaaa']);
    clock += 1000;
    await call('PATCH /p/{pid}/hide', PID, { items: [{ kind: 'doc', id: 'doc-0002-aaaa', hidden: false }] });
    v = await view();
    expect(v.docs!.map((d) => d.id)).toEqual(['doc-0002-aaaa']);
    expect(v.docs![0].pages[0].tags).toEqual([T1]);
  });

  it('이미 있는 자료는 제목·종류만 바뀌고 쪽 목록은 고정(409 pages-fixed)', async () => {
    await seed();
    const doc = await makeDoc('doc-0004-aaaa', [{ id: 'page-0004-aaaa', data: bytes('c') }]);
    expect((await docCall({ id: 'doc-0004-aaaa', title: '  승강기 \n 합격증 ', method: 'owner' })).status).toBe(200);
    expect((await view()).docs![0]).toMatchObject({ title: '승강기 합격증', method: 'owner' });
    const other = await docBody('doc-0004-aaaa', [{ id: 'page-0099-aaaa', data: bytes('z') }]);
    expect((await docCall(other)).body.error).toBe('pages-fixed');
    expect((await docCall({ ...doc, method: 'nope' })).status).toBe(400);
  });

  it('쪽 id 가 현장 사진·다른 자료와 겹치면 409 id, 쪽 합계 300쪽 넘으면 409 too-many, 휴대폰은 자료 파일을 알릴 수 없다', async () => {
    await seed();
    expect((await docCall(await docBody('doc-0005-aaaa', [{ id: PHOTO, data: bytes('d') }]), true)).body.error).toBe('id');
    await makeDoc('doc-0006-aaaa', [{ id: 'page-0006-aaaa', data: bytes('e') }]);
    expect((await docCall(await docBody('doc-0007-aaaa', [{ id: 'page-0006-aaaa', data: bytes('e') }]), true)).body.error).toBe('id');
    expect((await docCall(await docBody(PID, [{ id: 'page-0008-aaaa', data: bytes('f') }]), true)).body.error).toBe('id');
    // 알리기만 하고 끝나지 않은 쪽(창을 닫는 등)은 하루 안의 것만 310줄까지: 30쪽 10번 = 300 → 11번째 거절
    const big = async (k: number) => {
      const pages = Array.from({ length: 30 }, (_, i) => ({ id: `pg-${k}-${String(i).padStart(4, '0')}`, data: bytes(`p${k}-${i}`) }));
      return docCall(await docBody(`doc-big-${String(k).padStart(4, '0')}`, pages), true);
    };
    for (let k = 0; k < 11; k++) {
      const r = await big(k);
      expect([k, r.status, r.body.error]).toEqual(k < 10 ? [k, 200, undefined] : [k, 409, 'too-many-loose']);
    }
    // 하루가 지나면 버려진 것으로 보고 세지 않는다(그 사이 같은 자료로 다시 알려도 시각은 그대로)
    clock += 25 * 3600_000;
    expect((await big(10)).status).toBe(200);
    // 휴대폰 현장 기록으로는 doc·page 를 알릴 수 없다(빠진 항목으로 셈)
    const r = await field({ files: [{ kind: 'page', id: 'page-0100-aaaa', size: 5, mime: 'image/jpeg' }, { kind: 'doc', id: 'doc-0100-aaaa', size: 5, mime: 'application/pdf' }] });
    expect(r.body.dropped).toBe(2);
  });

  it('자료가 된 쪽 합계는 300쪽까지 — 휴지통 자료는 빼고 세고(지우면 다시 올림), 휴지통까지 모두는 600쪽까지', async () => {
    await seed();
    const full = async (k: number) => {
      const pages = Array.from({ length: 30 }, (_, i) => ({ id: `pc-${k}-${String(i).padStart(4, '0')}`, data: bytes(`c${k}-${i}`) }));
      await makeDoc(`doc-ful-${String(k).padStart(4, '0')}`, pages);
    };
    const trash = (ks: number[]) => call('PATCH /p/{pid}/hide', PID, { items: ks.map((k) => ({ kind: 'doc', id: `doc-ful-${String(k).padStart(4, '0')}`, hidden: true })) });
    for (let k = 0; k < 10; k++) await full(k);
    expect((await view()).docs).toHaveLength(10);
    let r = await docCall(await docBody('doc-ful-last', [{ id: 'pc-last-0001', data: bytes('last') }]), true);
    expect([r.status, r.body.error]).toEqual([409, 'too-many']);
    // 하나를 휴지통으로 → 다시 올릴 수 있다(안내 글 「지운 뒤 다시」가 맞게)
    clock += 1000;
    expect((await trash([0])).status).toBe(200);
    r = await docCall(await docBody('doc-ful-last', [{ id: 'pc-last-0001', data: bytes('last') }]), true);
    expect(r.status).toBe(200);
    // 휴지통까지 모두 600쪽: 나머지도 지우고 10개(300쪽) 더 → 모두 600쪽 → 보이는 것은 0쪽이어도 더는 안 됨
    clock += 1000;
    await trash([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    for (let k = 10; k < 20; k++) await full(k);
    clock += 1000;
    await trash([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
    expect((await view()).docs).toHaveLength(0);
    r = await docCall(await docBody('doc-ful-more', [{ id: 'pc-more-0001', data: bytes('more') }]), true);
    expect([r.status, r.body.error]).toEqual([409, 'too-many-all']);
  });

  it('멈춘 올리기는 원본 PDF 줄도 센다(쪽 id 를 돌려 써도 늘지 않게), 오래된 것까지는 1,500줄까지', async () => {
    await seed();
    const pdf = (k: number) => bytes(`%PDF ${k}`);
    // 30쪽 + 원본 = 31줄씩: 10번이면 310줄(상한) → 원본 없는 1쪽짜리도 거절(원본 줄을 안 세면 301줄이라 통과했을 것)
    for (let k = 0; k < 10; k++) {
      const pages = Array.from({ length: 30 }, (_, i) => ({ id: `pf-${k}-${String(i).padStart(4, '0')}`, data: bytes(`f${k}-${i}`) }));
      expect((await docCall(await docBody(`doc-pf-${String(k).padStart(4, '0')}`, pages, pdf(k)), true)).status).toBe(200);
    }
    let r = await docCall(await docBody('doc-pf-one1', [{ id: 'pf-one-0001', data: bytes('one') }]), true);
    expect([r.status, r.body.error]).toEqual([409, 'too-many-loose']);
    // 같은 쪽 id 를 돌려 쓰며 새 자료 id 로 원본만 늘리기 — 원본 줄이 쌓여 결국 막힌다
    const reuse = Array.from({ length: 30 }, (_, i) => ({ id: `pf-0-${String(i).padStart(4, '0')}`, data: bytes(`f0-${i}`) }));
    r = await docCall(await docBody('doc-pf-reus', reuse, pdf(99)), true);
    expect([r.status, r.body.error]).toEqual([409, 'too-many-loose']);
    // 하루씩 지나며 쌓아도 모두 합쳐 1,500줄을 넘으면 거절(줄 수가 끝없이 늘지 않게)
    let k = 10;
    let last: { status: number; body: { error?: string } } | null = null;
    for (let day = 0; day < 6 && !(last && last.status === 409); day++) {
      clock += 25 * 3600_000;
      for (let j = 0; j < 9; j++, k++) {
        const pages = Array.from({ length: 30 }, (_, i) => ({ id: `pf-${k}-${String(i).padStart(4, '0')}`, data: bytes(`f${k}-${i}`) }));
        last = await docCall(await docBody(`doc-pf-${String(k).padStart(4, '0')}`, pages, pdf(k)), true);
        if (last.status === 409) break;
      }
    }
    expect([last?.status, last?.body.error]).toEqual([409, 'too-many-all']);
  });

  it('지난번 지적: 저장·읽기(휴대폰용 GET), base 가 다르면 409 stale, 틀린 항목은 400, 휴지통 점검은 「목록 없음」', async () => {
    await seed();
    expect((await call('GET /p/{pid}/prior', PID)).body).toEqual({ prior: null });
    expect((await view()).prior).toBeNull();
    const items = [
      { id: 'prior-0001-aa', tags: [T2, T1], text: '  정화조 청소 기록\n없음 ' },
      { id: 'prior-0002-aa', tags: [], text: '' }, // 빈 줄은 빠짐
    ];
    let r = await call('PUT /p/{pid}/prior', PID, { items, base: 0 });
    expect(r.status).toBe(200);
    const at = r.body.at;
    const got = (await call('GET /p/{pid}/prior', PID)).body.prior;
    expect(got).toEqual({ items: [{ id: 'prior-0001-aa', tags: [T1, T2], text: '정화조 청소 기록 없음' }], at });
    expect((await view()).prior).toEqual(got);
    // 다른 PC 가 옛 base 로 저장 → 409
    r = await call('PUT /p/{pid}/prior', PID, { items: [], base: 0 });
    expect([r.status, r.body.error]).toEqual([409, 'stale']);
    expect((await call('PUT /p/{pid}/prior', PID, { items: [{ id: 'prior-0003-aa', tags: ['9.9.9 없는 항목'], text: 'x' }], base: at })).status).toBe(400);
    expect((await call('PUT /p/{pid}/prior', PID, { items: [{ id: 'prior-0003-aa', tags: [T1, T1, T1, T1, T1, T1], text: 'x' }], base: at })).status).toBe(400);
    expect((await call('PUT /p/{pid}/prior', PID, { items: [] })).status).toBe(400);
    expect((await call('PUT /p/{pid}/prior', PID, { items: Array.from({ length: 101 }, (_, i) => ({ id: `prior-${String(i).padStart(6, '0')}`, tags: [], text: 'x' })), base: at })).status).toBe(400);
    const long = 'ㄱ'.repeat(500);
    r = await call('PUT /p/{pid}/prior', PID, { items: [{ id: 'prior-0004-aa', tags: [], text: long }], base: at });
    expect(r.status).toBe(200);
    expect((await call('GET /p/{pid}/prior', PID)).body.prior.items[0].text).toHaveLength(200);
    expect(r.body.at).toBeGreaterThan(at);
    await call('PATCH /p/{pid}/trash', PID, { trashed: true });
    expect((await call('GET /p/{pid}/prior', PID)).body).toEqual({ prior: null });
    expect((await call('PUT /p/{pid}/prior', PID, { items: [], base: r.body.at })).status).toBe(404);
  });

  it('받을 서류 확인표: 저장하면 보기에 나오고, 겹치면 409, 틀린 날짜는 비운다', async () => {
    await seed();
    expect((await view()).check).toBeNull();
    const items = [
      { id: 'check-elevator', name: '승강기 검사', got: true, date: '2026-12-11' },
      { id: 'check-septic00', name: '정화조 청소', got: false, date: '12/11' },
    ];
    const r = await call('PUT /p/{pid}/check', PID, { items, base: 0 });
    expect(r.status).toBe(200);
    expect((await view()).check).toEqual({ items: [items[0], { ...items[1], date: '' }], at: r.body.at });
    expect((await call('PUT /p/{pid}/check', PID, { items, base: 0 })).status).toBe(409);
    expect((await call('PUT /p/{pid}/check', PID, { items: [items[0], items[0]], base: r.body.at })).status).toBe(400);
  });

  it('지난번 지적에서 시작한 기록: 사진에 그 항목이 따라오고, 빼면 그 사진에서만 빠지며, 다시 붙이면 돌아온다', async () => {
    await seed({ prior: { id: 'prior-0001-aa', tags: [T1], text: '정화조 청소 기록 없음' } });
    await field({ photos: [photo('photo-p-00002', PIN, { takenAt: T0 - 600 })] });
    let v = await view();
    expect(v.pins[0].prior).toEqual({ id: 'prior-0001-aa', tags: [T1], text: '정화조 청소 기록 없음' });
    expect(v.photos.map((p) => p.tags)).toEqual([[T1], [T1]]);
    await call('PATCH /p/{pid}/tags', PID, { remove: [{ photoId: PHOTO, tag: T1 }] });
    v = await view();
    expect(v.photos.map((p) => [p.id, p.tags])).toEqual([
      [PHOTO, []],
      ['photo-p-00002', [T1]],
    ]);
    await call('PATCH /p/{pid}/tags', PID, { add: [{ photoId: PHOTO, tag: T1 }] });
    expect((await view()).photos.map((p) => p.tags)).toEqual([[T1], [T1]]);
    // 모양이 틀린 prior 는 받지 않고 altered 로 알린다(나머지 기록은 받음)
    const r = await field({ pins: [pin('pin-p-000002', { prior: { id: 'x', tags: [T1], text: 'a' } })] });
    expect(r.body.altered).toBe(1);
    expect((await view()).pins.find((p) => p.id === 'pin-p-000002')!.prior).toBeUndefined();
  });

  it('prior 를 모르는 옛 판 기록이 같은 시각으로 와도 prior 는 남는다(도착 순서 무관), 서버는 priorOk 를 알린다', async () => {
    const prior = { id: 'prior-0001-aa', tags: [T1], text: '정화조' };
    for (const order of [0, 1]) {
      fresh();
      const withPrior = { sheets: [sheet()], pins: [pin(PIN, { prior })] };
      const without = { sheets: [sheet()], pins: [pin(PIN)] };
      const first = await field(order ? without : withPrior);
      expect(first.body.priorOk).toBe(true);
      await field(order ? withPrior : without);
      expect((await view()).pins[0].prior).toEqual(prior);
    }
  });
});
