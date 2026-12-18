/**
 * 2단계 휴대폰 올리기(H2~H4) 자동 시험 — 휴대폰 저장소(가짜 IndexedDB) → 올리기 엔진 → 실제 서버 코드(가짜 S3·가짜 표).
 * 화면·와이파이·로그인은 Edge 시험(scripts/sync-check.mjs)에서 본다.
 */
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import { handle, type Deps } from '../server/src/app';
import { MemoryFiles, MemoryStore } from '../server/src/memory';
import * as db from '../src/lib/db';
import { StatusError } from '../src/lib/sync/http';
import { resetSyncDb, verifiedFiles } from '../src/lib/sync/localdb';
import { deleteFromPhoneOnly, projectSyncSummary, summaryLine, syncProject, type SyncClient } from '../src/lib/sync/uploader';
import type { ProjectView } from '../src/shared/sync-model';
import type { Photo, Pin, Sheet } from '../src/lib/types';

const CLIENT = 'test-client';
let store: MemoryStore;
let files: MemoryFiles;
let deps: Deps;
let calls: string[];

function fresh() {
  db.resetDbConnection();
  resetSyncDb();
  (globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
  store = new MemoryStore();
  files = new MemoryFiles('http://fake-s3', () => Date.now());
  deps = { store, files, now: () => Date.now(), clientId: CLIENT };
  calls = [];
}

async function call(routeKey: string, pid: string | undefined, body?: unknown) {
  calls.push(routeKey);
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

/** 끊김 흉내: putFile 이 n 번째부터 실패 */
function makeClient(opts: { failPutFrom?: number } = {}): SyncClient & { puts: number } {
  const c = {
    puts: 0,
    putField: (pid: string, body: unknown) => call('PUT /p/{pid}/field', pid, body),
    uploadUrl: (pid: string, f: unknown) => call('POST /p/{pid}/files/upload-url', pid, f),
    done: (pid: string, f: unknown) => call('POST /p/{pid}/files/done', pid, f),
    async putFile(url: string, headers: Record<string, string>, blob: Blob) {
      c.puts++;
      if (opts.failPutFrom !== undefined && c.puts >= opts.failPutFrom) throw new Error('network down');
      calls.push('PUT file');
      const r = await files.put(url, headers, new Uint8Array(await blob.arrayBuffer()));
      if (r.status !== 200) throw new StatusError(r.status, r.code);
    },
  };
  return c;
}

const rand = (n: number, seed: number) => {
  const b = new Uint8Array(n);
  for (let i = 0; i < n; i++) b[i] = (i * 31 + seed * 7) & 0xff;
  return b;
};

async function seed(photoCount: number) {
  const p = await db.createProject('한빛빌딩', '2026-12-09');
  const now = Date.now();
  const sheet: Sheet = { id: `sheet-${p.id.slice(0, 8)}`, projectId: p.id, name: '1층', order: 0, kind: 'plan', blob: new Blob([rand(500, 1)], { type: 'image/png' }), mime: 'image/png', width: 100, height: 80, createdAt: now, updatedAt: now };
  await db.putSheet(sheet);
  const pin: Pin = { id: `pin-${p.id.slice(0, 8)}`, projectId: p.id, sheetId: sheet.id, number: 1, x: 0.3, y: 0.4, location: '로비', memo: '균열', createdAt: now, updatedAt: now };
  await db.putPin(pin);
  const photos: Photo[] = [];
  for (let i = 0; i < photoCount; i++) {
    const blob = new Blob([rand(1000 + i, i + 10)], { type: 'image/jpeg' });
    const ph: Photo = { id: `photo-${String(i).padStart(4, '0')}-${p.id.slice(0, 4)}`, projectId: p.id, pinId: pin.id, blob, thumb: blob, mime: 'image/jpeg', origName: `IMG_${i}.jpg`, size: blob.size, takenAt: now + i, createdAt: now + i };
    await db.addPhoto(ph);
    photos.push(ph);
  }
  return { p, sheet, pin, photos };
}

async function serverView(pid: string): Promise<ProjectView> {
  return (await call('GET /p/{pid}', pid)).view;
}

/** 서버에 저장된 그 사진의 바이트(가장 최근 확인된 것) */
function serverBytes(pid: string, kind: string, id: string): Uint8Array | undefined {
  for (const [k, o] of files.objects) if (k.startsWith(`p/${pid}/${kind}/${id}/`)) return o.bytes;
  return undefined;
}

describe('휴대폰 올리기', () => {
  beforeEach(fresh);

  it('사진 30장 → 전부 올라가고 서버 사진이 원본과 바이트까지 같다. 다시 돌려도 네트워크를 안 쓴다', async () => {
    const { p, photos } = await seed(30);
    expect(summaryLine((await projectSyncSummary(p.id))!)).toBe('사진 30장 중 0장 올라감');
    const r = await syncProject(p.id, makeClient());
    expect(r).toMatchObject({ missing: 31, dropped: 0, left: 0, uploaded: 31 });
    for (const ph of photos) expect(serverBytes(p.id, 'photo', ph.id)).toEqual(new Uint8Array(await ph.blob.arrayBuffer()));
    const s = (await projectSyncSummary(p.id))!;
    expect(s.allUp).toBe(true);
    expect(summaryLine(s)).toBe('모두 올라갔어요');
    const v = await serverView(p.id);
    expect(v.counts).toMatchObject({ photos: 30, photosUp: 30 });
    calls = [];
    const again = await syncProject(p.id, makeClient());
    expect(again?.skipped).toBe(true);
    expect(calls).toEqual([]);
  });

  it('보내는 중 끊기면 남은 것부터 다시 올리고, 같은 사진이 두 번 생기지 않는다', async () => {
    const { p } = await seed(12);
    await expect(syncProject(p.id, makeClient({ failPutFrom: 6 }))).rejects.toThrow('network down');
    const mid = (await projectSyncSummary(p.id))!;
    expect(mid.allUp).toBe(false);
    expect(mid.photosUp).toBeGreaterThanOrEqual(3);
    expect(mid.photosUp).toBeLessThan(12);
    const before = files.objects.size;
    const c = makeClient();
    const r = await syncProject(p.id, c);
    // 이미 올라간 것은 다시 보내지 않는다
    expect(c.puts).toBe(13 - before);
    expect(r?.left).toBe(0);
    expect(files.objects.size).toBe(13);
    expect((await serverView(p.id)).counts.photosUp).toBe(12);
  });

  it('사진을 새로 찍으면 수가 바로 바뀐다', async () => {
    const { p, pin } = await seed(2);
    await syncProject(p.id, makeClient());
    const blob = new Blob([rand(777, 99)], { type: 'image/jpeg' });
    await db.addPhoto({ id: 'photo-new-0001', projectId: p.id, pinId: pin.id, blob, thumb: blob, mime: 'image/jpeg', origName: 'n.jpg', size: blob.size, takenAt: Date.now(), createdAt: Date.now() });
    expect(summaryLine((await projectSyncSummary(p.id))!)).toBe('사진 3장 중 2장 올라감');
  });

  it('도면 「그림 바꾸기」 뒤엔 새 도면이 올라가기 전까지 「모두 올라갔어요」가 안 뜬다', async () => {
    const { p, sheet } = await seed(1);
    await syncProject(p.id, makeClient());
    expect((await projectSyncSummary(p.id))!.allUp).toBe(true);
    const newPlan = rand(600, 2);
    await db.putSheet({ ...sheet, blob: new Blob([newPlan], { type: 'image/png' }), updatedAt: Date.now() + 5 });
    const s = (await projectSyncSummary(p.id))!;
    expect(s.allUp).toBe(false);
    expect(summaryLine(s)).toBe('사진 1장 중 1장 올라감 · 남은 파일 1개');
    await syncProject(p.id, makeClient());
    expect((await projectSyncSummary(p.id))!.allUp).toBe(true);
    const v = await serverView(p.id);
    expect(v.sheets[0].uploaded).toBe(true);
    // 서버의 지금 도면 = 새 그림(받기 주소로 받아 본다)
    const u = await call('POST /p/{pid}/files/urls', p.id, { files: [{ kind: 'sheet', id: sheet.id }] });
    expect((await files.get(u.urls[0].url)).object?.bytes).toEqual(newPlan);
  });

  it('도면 이름만 바꾸면(그림 같음) 다시 올리지 않는다', async () => {
    const { p } = await seed(1);
    await syncProject(p.id, makeClient());
    await db.renameSheet((await db.loadProjectData(p.id))!.sheets[0].id, '지상1층');
    const c = makeClient();
    await syncProject(p.id, c);
    expect(c.puts).toBe(0);
    expect((await projectSyncSummary(p.id))!.allUp).toBe(true);
    expect((await serverView(p.id)).sheets[0].name).toBe('지상1층');
  });

  it('메모만 고쳐도 「모두 올라갔어요」가 사라졌다가 기록을 보내면 다시 뜬다', async () => {
    const { p, pin } = await seed(1);
    await syncProject(p.id, makeClient());
    await db.updatePin(pin.id, { memo: '균열 0.3mm' });
    const s = (await projectSyncSummary(p.id))!;
    expect(s.allUp).toBe(false);
    expect(summaryLine(s)).toBe('사진 1장 중 1장 올라감 · 메모·위치가 아직 안 올라감');
    await syncProject(p.id, makeClient());
    expect((await projectSyncSummary(p.id))!.allUp).toBe(true);
    expect((await serverView(p.id)).pins[0].memo).toBe('균열 0.3mm');
  });

  it('작은 그림을 나중에 만들면 그것도 올린다', async () => {
    const { p, photos } = await seed(1);
    await syncProject(p.id, makeClient());
    await db.updatePhoto(photos[0].id, { thumb: new Blob([rand(50, 3)], { type: 'image/jpeg' }) });
    expect((await projectSyncSummary(p.id))!.allUp).toBe(false);
    await syncProject(p.id, makeClient());
    expect((await projectSyncSummary(p.id))!.allUp).toBe(true);
    expect(serverBytes(p.id, 'thumb', photos[0].id)?.length).toBe(50);
  });
});

describe('이 휴대폰에서만 지우기', () => {
  beforeEach(fresh);

  it('서버에서 파일 하나를 일부러 빼 두면 지워지지 않고, 그것을 다시 올린 뒤에는 지워진다', async () => {
    const { p, photos } = await seed(3);
    await syncProject(p.id, makeClient());
    expect((await projectSyncSummary(p.id))!.allUp).toBe(true);
    // 서버에서 사진 하나를 뺀다
    const key = [...files.objects.keys()].find((k) => k.includes(`/photo/${photos[1].id}/`))!;
    files.objects.delete(key);
    const r1 = await deleteFromPhoneOnly(p.id, makeClient());
    expect(r1).toEqual({ deleted: false, reason: 'missing', count: 1 });
    expect(await db.getProject(p.id)).toBeTruthy();
    // 휴대폰 기억에서도 빠져 「모두 올라갔어요」가 안 뜬다
    expect((await projectSyncSummary(p.id))!.allUp).toBe(false);
    await syncProject(p.id, makeClient());
    expect(serverBytes(p.id, 'photo', photos[1].id)).toEqual(new Uint8Array(await photos[1].blob.arrayBuffer()));
    const r2 = await deleteFromPhoneOnly(p.id, makeClient());
    expect(r2).toEqual({ deleted: true });
    expect(await db.getProject(p.id)).toBeUndefined();
    // 서버 자료는 그대로
    const v = await serverView(p.id);
    expect(v.counts).toMatchObject({ photos: 3, photosUp: 3 });
    expect(files.objects.size).toBe(4);
  });

  it('서버가 받지 못하는 파일(0바이트)이 있으면 「모두 올라갔어요」도 안 뜨고 지우지도 않는다', async () => {
    const { p, pin } = await seed(1);
    const empty = new Blob([], { type: 'image/jpeg' });
    await db.addPhoto({ id: 'photo-empty-001', projectId: p.id, pinId: pin.id, blob: empty, thumb: empty, mime: 'image/jpeg', origName: 'e.jpg', size: 0, takenAt: 1, createdAt: Date.now() });
    await syncProject(p.id, makeClient());
    const s = (await projectSyncSummary(p.id))!;
    expect(s.allUp).toBe(false);
    expect(summaryLine(s)).toBe('사진 2장 중 1장 올라감');
    expect(await deleteFromPhoneOnly(p.id, makeClient())).toEqual({ deleted: false, reason: 'left' });
    expect(await db.getProject(p.id)).toBeTruthy();
  });

  // ── 4단계 적대적 검토(2026-12-09)에서 고친 것 ──
  it('서버가 글자를 잘라 받으면 「기록 남음」으로 남고 지우지 않는다', async () => {
    const { p, pin } = await seed(2);
    await db.putPin({ ...pin, memo: '길'.repeat(20001), updatedAt: Date.now() + 1 });
    const r = (await syncProject(p.id, makeClient()))!;
    expect(r.dropped).toBe(1);
    const s = (await projectSyncSummary(p.id))!;
    expect(s.allUp).toBe(false);
    expect(summaryLine(s)).toBe('사진 2장 중 2장 올라감 · 메모·위치가 아직 안 올라감');
    expect(await deleteFromPhoneOnly(p.id, makeClient())).toEqual({ deleted: false, reason: 'left' });
    expect(await db.getProject(p.id)).toBeTruthy();
  });

  it('사진 한 장이 계속 안 올라가도 나머지는 올라간다', async () => {
    const { p, photos } = await seed(6);
    const c = makeClient();
    const bad = await photos[1].blob.arrayBuffer();
    const put = c.putFile.bind(c);
    c.putFile = async (url, headers, blob) => {
      const b = await blob.arrayBuffer();
      if (b.byteLength === bad.byteLength) throw new Error('이 사진만 계속 실패');
      return put(url, headers, blob);
    };
    await expect(syncProject(p.id, c)).rejects.toThrow('이 사진만 계속 실패');
    const s = (await projectSyncSummary(p.id))!;
    expect(s.photosUp).toBe(5);
    expect(serverBytes(p.id, 'photo', photos[5].id)).toBeTruthy();
  });

  it('지우기는 「그사이 바뀌지 않았는지」를 같은 거래 안에서 본다', async () => {
    const { p } = await seed(1);
    const cur = (await db.getProject(p.id))!;
    expect(await db.deleteProject(p.id, { ifUpdatedAt: cur.updatedAt - 1 })).toBe(false);
    expect(await db.getProject(p.id)).toBeTruthy();
    expect(await db.deleteProject(p.id, { ifUpdatedAt: cur.updatedAt })).toBe(true);
    expect(await db.getProject(p.id)).toBeUndefined();
  });

  it('서버에 물어보지 못하면 지우지 않는다', async () => {
    const { p } = await seed(1);
    await syncProject(p.id, makeClient());
    const down = { ...makeClient(), putField: async () => Promise.reject(new Error('offline')) };
    expect(await deleteFromPhoneOnly(p.id, down)).toEqual({ deleted: false, reason: 'offline' });
    expect(await db.getProject(p.id)).toBeTruthy();
  });

  it('지우면 그 점검의 「서버 확인」 기억도 같이 지운다', async () => {
    const { p } = await seed(1);
    await syncProject(p.id, makeClient());
    expect((await verifiedFiles('', p.id)).size).toBeGreaterThan(0);
    await deleteFromPhoneOnly(p.id, makeClient());
    expect((await verifiedFiles('', p.id)).size).toBe(0);
  });
});

describe('기존 코드 고침(§4-5)', () => {
  beforeEach(fresh);

  it('기록 저장과 점검 시각 올리기가 한 거래 — 사진 작은 그림만 바꿔도 점검 시각이 오른다', async () => {
    const { p, photos } = await seed(1);
    const before = (await db.getProject(p.id))!.updatedAt;
    await db.updatePhoto(photos[0].id, { takenAt: 123 });
    const after = (await db.getProject(p.id))!;
    expect(after.updatedAt).toBeGreaterThan(before);
    const ph = (await db.loadProjectData(p.id))!.photos[0];
    expect(ph.updatedAt).toBeGreaterThan(ph.createdAt - 1);
  });

  it('이름을 바꾸면 metaUpdatedAt 도 오르고, 기록만 고치면 metaUpdatedAt 은 그대로', async () => {
    const { p, pin } = await seed(0);
    const m0 = (await db.getProject(p.id))!.metaUpdatedAt!;
    await db.updatePin(pin.id, { memo: 'x' });
    expect((await db.getProject(p.id))!.metaUpdatedAt).toBe(m0);
    await db.updateProject(p.id, { name: '한빛빌딩 별관' });
    expect((await db.getProject(p.id))!.metaUpdatedAt).toBeGreaterThan(m0);
  });
});

describe('지난번 지적(2026-12-11)', () => {
  beforeEach(fresh);
  const prior = { id: 'prior-0001-aa', tags: ['3.2.2 오수처리시설'], text: '정화조 청소 기록 없음' };

  it('지난번 지적에서 시작한 기록은 서버에 그대로 가고, 칸을 모르는 예전 서버(priorOk 없음)면 「기록 남음」으로 남는다', async () => {
    const { p, pin } = await seed(1);
    const tag = (await import('../src/shared/sync-model')).SEUMTEO_ITEMS.find((i) => i.code === '3.2.2')!;
    const pr = { ...prior, tags: [`${tag.code} ${tag.name}`] };
    await db.putPin({ ...pin, prior: pr, updatedAt: Date.now() + 1 });
    const old = makeClient();
    old.putField = async (pid: string, body: unknown) => {
      const r = await call('PUT /p/{pid}/field', pid, body);
      delete r.priorOk;
      return r;
    };
    expect((await syncProject(p.id, old))!.dropped).toBe(1);
    expect((await projectSyncSummary(p.id))!.allUp).toBe(false);
    const r = (await syncProject(p.id, makeClient()))!;
    expect(r.dropped).toBe(0);
    const v = await serverView(p.id);
    expect(v.pins[0].prior).toEqual(pr);
    expect(v.photos[0].tags).toEqual(pr.tags);
  });

  it('받아 둔 지난번 지적은 올리기가 끝나도 지워지지 않는다(같은 상태 줄)', async () => {
    const { p } = await seed(1);
    const { setPrior, getState } = await import('../src/lib/sync/localdb');
    const { serverKey } = await import('../src/lib/sync/config');
    const list = { items: [prior], at: 5 };
    await setPrior(serverKey(), p.id, list, Date.now());
    await syncProject(p.id, makeClient());
    const st = await getState(serverKey(), p.id);
    expect(st?.prior).toEqual(list);
    expect(st?.fieldSyncedAt).toBeGreaterThan(0);
  });
});
