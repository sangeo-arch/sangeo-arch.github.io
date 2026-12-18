/**
 * 서버 고침(2026-12-19, 재검토 12-18 의 서버 쪽 남은 것) — 실제 서버 코드(server/src/app.ts)를 가짜 표·가짜 S3 와 정한 시계로 돌린다.
 *  1. 시계가 빠른 휴대폰이 같은 기록을 다시 보내도 시각이 늘지 않는다 → 사무실에서 옮긴 사진이 되돌아가지 않는다.
 *     휴대폰이 정말 나중에 고친 것은 이긴다.
 *  2. 「층 사진」 묶음(floor-)의 지운 기록은 서버가 받지도 쓰지도 않는다.
 *  3. 서버 입력 검사 보강(한 점검의 줄 수, 없는 사진·기록에 붙이기).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { handle, type Deps } from '../server/src/app';
import { MemoryFiles, MemoryStore } from '../server/src/memory';
import { notMoved, planMove, wireProjectOf } from '../src/lib/officePhotos';
import { sendItems, type OfficeClient } from '../src/lib/officeUpload';
import { StatusError } from '../src/lib/sync/http';
import { FUTURE_SKEW_MS, ROWS_MAX, ROWS_READ_MAX, SEUMTEO_ITEMS, tagOf, type ProjectView, type WireAudio, type WirePhoto, type WirePin, type WireProject, type WireSheet } from '../src/shared/sync-model';

// 실제 표(server/src/aws.ts)는 AWS 부품(server/node_modules)이 있어야 읽힌다. GitHub 빌드는 앱 부품만 설치하므로
// 거기서는 그 확인 하나만 건너뛴다(노트북에서는 돈다). 부품이 없는 것 말고 다른 오류는 그대로 낸다.
// 경로를 글자 변수로 두어 앱 타입 검사(tsc)가 aws.ts 를 따라가지 않게 한다(GitHub 빌드의 타입 검사에도 부품이 없다).
// aws.ts 자체의 타입은 서버 타입 검사(server/tsconfig.json)가 본다.
const AWS_STORE = '../server/src/aws';
type DynamoLike = new (doc: never, table: string) => { query(pk: string): Promise<unknown[]> };
const aws = (await import(/* @vite-ignore */ AWS_STORE).catch((e: unknown) => {
  if (String((e as { code?: string })?.code) === 'ERR_MODULE_NOT_FOUND' || /Cannot find (package|module) '@aws-sdk\//.test(String(e))) return null;
  throw e;
})) as { DynamoStore: DynamoLike } | null;

const CLIENT = 'test-client';
const PID = 'proj-fix-0001';
const T0 = new Date(2026, 11, 19, 9, 0, 0).getTime();
const MIN = 60_000;
/** 시계가 하루 빠른 휴대폰 */
const AHEAD = 24 * 3600_000;
const tag = (code: string) => tagOf(SEUMTEO_ITEMS.find((i) => i.code === code)!);

let clock = T0;
let store: MemoryStore;
let deps: Deps;

beforeEach(() => {
  clock = T0;
  store = new MemoryStore();
  deps = { store, files: new MemoryFiles('http://fake-s3', () => clock), now: () => clock, clientId: CLIENT };
});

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
const view = async (pid = PID): Promise<ProjectView> => (await call('GET /p/{pid}', pid)).view;
const office: OfficeClient = {
  putField: (pid, body) => call('PUT /p/{pid}/field', pid, body),
  tags: (pid, body) => call('PATCH /p/{pid}/tags', pid, body),
  hide: (pid, items) => call('PATCH /p/{pid}/hide', pid, { items }),
  uploadUrl: () => Promise.reject(new Error('안 씀')),
  done: () => Promise.reject(new Error('안 씀')),
  urls: () => Promise.reject(new Error('안 씀')),
  putFile: () => Promise.reject(new Error('안 씀')),
  fetchFile: () => Promise.reject(new Error('안 씀')),
};
const row = (sk: string, pid = PID) => store.dump().find((i) => i.PK === `P#${pid}` && i.SK === sk);
const rowD = <T>(sk: string): T => JSON.parse(row(sk)!.d!) as T;

// ── 휴대폰 한 대(시계가 at 만큼 빠름)의 기록 ─────────────────
function phone(ahead: number) {
  const t = (serverTime: number) => serverTime + ahead;
  const project: WireProject = { id: PID, name: '한빛빌딩', date: '2026-12-19', createdAt: t(T0 - 10 * MIN), updatedAt: t(T0 - MIN), metaUpdatedAt: t(T0 - 10 * MIN) };
  const sheets: WireSheet[] = [
    { id: 'sheet-1f-0001', name: '1층', order: 0, kind: 'noplan', mime: '', width: 0, height: 0, createdAt: t(T0 - 9 * MIN), updatedAt: t(T0 - 9 * MIN) },
    { id: 'sheet-2f-0001', name: '2층', order: 1, kind: 'noplan', mime: '', width: 0, height: 0, createdAt: t(T0 - 9 * MIN), updatedAt: t(T0 - 9 * MIN) },
  ];
  const pins: WirePin[] = [{ id: 'pin-1f-000001', sheetId: 'sheet-1f-0001', number: 1, x: 0.3, y: 0.4, location: '복도', memo: '균열', createdAt: t(T0 - 5 * MIN), updatedAt: t(T0 - 5 * MIN) }];
  const photos: WirePhoto[] = [
    { id: 'photo-1f-0001', pinId: 'pin-1f-000001', mime: 'image/jpeg', origName: 'a.jpg', size: 10, takenAt: t(T0 - 4 * MIN), createdAt: t(T0 - 4 * MIN), updatedAt: t(T0 - 4 * MIN) },
    { id: 'photo-1f-0002', pinId: 'pin-1f-000001', mime: 'image/jpeg', origName: 'b.jpg', size: 10, takenAt: t(T0 - 3 * MIN), createdAt: t(T0 - 3 * MIN), updatedAt: t(T0 - 3 * MIN) },
  ];
  const audios: WireAudio[] = [{ id: 'audio-1f-0001', pinId: 'pin-1f-000001', mime: 'audio/mp4', durationMs: 3000, createdAt: t(T0 - 2 * MIN) }];
  const tombstones: { id: string; kind: string; deletedAt: number }[] = [{ id: 'pin-gone-0001', kind: 'pin', deletedAt: t(T0 - 2 * MIN) }];
  return {
    t,
    project,
    sheets,
    pins,
    photos,
    audios,
    tombstones,
    /** 이 휴대폰이 가진 것을 모두 다시 보낸다(올리기 엔진처럼) */
    send: () => call('PUT /p/{pid}/field', PID, { project, sheets, pins, photos, audios, tombstones }),
  };
}

/** 사무실이 사진을 2층으로 옮긴다(실제 사무실 코드) */
async function officeMove(ids: string[]) {
  const v0 = await view();
  const plan = planMove(v0, new Set(ids), v0.sheets.find((s) => s.name === '2층')!, clock);
  await sendItems(PID, wireProjectOf(v0.project!), plan, office);
  expect(notMoved(await view(), plan)).toEqual([]);
  return plan;
}

describe('1. 시계가 빠른 휴대폰이 다시 보내도 사무실에서 옮긴 사진이 되돌아가지 않는다', () => {
  it('하루 빠른 휴대폰: 옮긴 뒤 20분·3시간·하루 뒤에 다시 보내도 옮긴 자리 그대로', async () => {
    const ph = phone(AHEAD);
    await ph.send();
    clock = T0 + 10 * MIN;
    const plan = await officeMove(['photo-1f-0001']);
    for (const dt of [20 * MIN, 3 * 3600_000, 26 * 3600_000]) {
      clock = T0 + dt;
      await ph.send();
      expect(notMoved(await view(), plan)).toEqual([]);
    }
    // 옮기지 않은 사진은 원래 핀 그대로
    expect((await view()).photos.find((p) => p.id === 'photo-1f-0002')!.pinId).toBe('pin-1f-000001');
  });

  it('6분 빠른 휴대폰(5분을 조금 넘음)도 같다', async () => {
    const ph = phone(6 * MIN);
    // 방금 찍은 사진(휴대폰 시계로 서버 + 6분 → 서버가 자름)
    ph.photos.forEach((p, i) => (ph.photos[i] = { ...p, takenAt: ph.t(T0), createdAt: ph.t(T0), updatedAt: ph.t(T0) }));
    await ph.send();
    clock = T0 + MIN;
    const plan = await officeMove(['photo-1f-0001', 'photo-1f-0002']);
    clock = T0 + 3 * MIN;
    await ph.send();
    expect(notMoved(await view(), plan)).toEqual([]);
  });

  it('휴대폰이 정말 나중에 고친 것(다른 핀에 넣기·메모 고침)은 이긴다', async () => {
    const ph = phone(AHEAD);
    await ph.send();
    clock = T0 + 10 * MIN;
    await officeMove(['photo-1f-0001']);
    // 30분 뒤 휴대폰에서 이 사진을 새 핀에 넣고 원래 핀 메모를 고침(휴대폰 시계로 그때)
    clock = T0 + 30 * MIN;
    const newPin: WirePin = { ...ph.pins[0], id: 'pin-1f-000002', number: 2, memo: '누수', createdAt: ph.t(clock), updatedAt: ph.t(clock) };
    ph.pins.push(newPin);
    ph.pins[0] = { ...ph.pins[0], memo: '균열 0.3mm', updatedAt: ph.t(clock) };
    ph.photos[0] = { ...ph.photos[0], pinId: newPin.id, updatedAt: ph.t(clock) };
    await ph.send();
    const v = await view();
    expect(v.photos.find((p) => p.id === 'photo-1f-0001')!.pinId).toBe('pin-1f-000002');
    expect(v.pins.find((p) => p.id === 'pin-1f-000001')!.memo).toBe('균열 0.3mm');
    // 그 뒤 다시 보내도 그대로(이번 판도 처음 받은 때로 기억)
    clock = T0 + 5 * 3600_000;
    await ph.send();
    expect((await view()).photos.find((p) => p.id === 'photo-1f-0001')!.pinId).toBe('pin-1f-000002');
  });

  it('같은 것을 다시 보내면 표가 안 바뀐다 — 시각이 늘지 않고, 휴지통의 「지운 뒤 새로 올라옴」도 안 뜬다', async () => {
    const ph = phone(AHEAD);
    await ph.send();
    const before = store.dump().map((i) => [i.SK, i.d] as const);
    // 사무실이 기록을 휴지통으로
    clock = T0 + 10 * MIN;
    await call('PATCH /p/{pid}/hide', PID, { items: [{ kind: 'pin', id: 'pin-1f-000001', hidden: true }] });
    const writes = store.writes;
    for (const dt of [20 * MIN, 2 * 3600_000]) {
      clock = T0 + dt;
      const r = await ph.send();
      expect(r.dropped + r.altered).toBe(0);
    }
    expect(store.writes).toBe(writes);
    const v = await view();
    expect(v.trash!.pins).toHaveLength(1);
    expect(v.trash!.pins[0]).toMatchObject({ photos: 2, newPhotos: 0, changedAfter: false });
    // 사진·기록·층·지운 기록·점검의 시각은 처음 받은 그대로(찍은 시각 순서도 그대로)
    const after = new Map(store.dump().map((i) => [i.SK, i.d]));
    for (const [sk, d] of before) if (!sk.startsWith('H#')) expect(after.get(sk)).toBe(d);
    expect(rowD<WirePhoto>('F#photo#photo-1f-0001').takenAt).toBe(T0 + FUTURE_SKEW_MS);
  });

  it('바른 시계의 휴대폰은 예전과 같다(기억 칸을 쓰지 않음)', async () => {
    const ph = phone(0);
    await ph.send();
    clock = T0 + 10 * MIN;
    await ph.send();
    expect(store.dump().some((i) => i.fut !== undefined)).toBe(false);
    expect(rowD<WirePhoto>('F#photo#photo-1f-0001').updatedAt).toBe(T0 - 4 * MIN);
    // 4분 빠른 휴대폰(5분 안)도 자르지 않는다
    const p4 = phone(4 * MIN);
    p4.pins[0] = { ...p4.pins[0], memo: '4분 빠름', updatedAt: p4.t(clock) };
    await p4.send();
    expect(rowD<WirePin>('R#pin-1f-000001').updatedAt).toBe(clock + 4 * MIN);
    expect(store.dump().some((i) => i.fut !== undefined)).toBe(false);
  });

  it('예전 판(다른 기기가 zip 으로 받아 둔 것)이 늦게 와도 새 판을 이기지 못한다', async () => {
    const ph = phone(AHEAD);
    await ph.send();
    const old = { ...ph.pins[0] };
    clock = T0 + 30 * MIN;
    ph.pins[0] = { ...ph.pins[0], memo: '새 메모', updatedAt: ph.t(clock) };
    await ph.send();
    clock = T0 + 2 * 3600_000;
    await call('PUT /p/{pid}/field', PID, { project: ph.project, pins: [old] });
    expect((await view()).pins.find((p) => p.id === 'pin-1f-000001')!.memo).toBe('새 메모');
  });

  it('서버가 한 번도 못 본 예전 판이 새 판보다 늦게 와도 이기지 못한다(같은 빠른 시계)', async () => {
    const ph = phone(AHEAD);
    // 휴대폰이 인터넷 없이 고친 예전 판(v1) — zip 으로 PC 에 옮겨 둠
    const v1pin = { ...ph.pins[0], memo: '예전 판', updatedAt: ph.t(T0 + 2 * MIN) };
    const v1photo = { ...ph.photos[0], updatedAt: ph.t(T0 + 2 * MIN) };
    // 그 뒤 휴대폰이 다시 고친 새 판(v2: 사진을 새 핀으로)을 12분에 처음 보냄
    clock = T0 + 12 * MIN;
    const newPin: WirePin = { ...ph.pins[0], id: 'pin-1f-000002', number: 2, memo: '새 핀', createdAt: ph.t(T0 + 8 * MIN), updatedAt: ph.t(T0 + 8 * MIN) };
    ph.pins.push(newPin);
    ph.pins[0] = { ...ph.pins[0], memo: '새 판', updatedAt: ph.t(T0 + 8 * MIN) };
    ph.photos[0] = { ...ph.photos[0], pinId: newPin.id, updatedAt: ph.t(T0 + 8 * MIN) };
    await ph.send();
    // 한 시간 뒤 PC 가 zip 의 예전 판을 올림
    clock = T0 + 60 * MIN;
    await call('PUT /p/{pid}/field', PID, { project: ph.project, sheets: ph.sheets, pins: [v1pin], photos: [v1photo] });
    let v = await view();
    expect(v.pins.find((p) => p.id === 'pin-1f-000001')!.memo).toBe('새 판');
    expect(v.photos.find((p) => p.id === 'photo-1f-0001')!.pinId).toBe('pin-1f-000002');
    // 휴대폰이 다시 보내도·예전 판이 또 와도 그대로
    clock = T0 + 70 * MIN;
    await ph.send();
    await call('PUT /p/{pid}/field', PID, { project: ph.project, pins: [v1pin], photos: [v1photo] });
    v = await view();
    expect(v.pins.find((p) => p.id === 'pin-1f-000001')!.memo).toBe('새 판');
    expect(v.photos.find((p) => p.id === 'photo-1f-0001')!.pinId).toBe('pin-1f-000002');
  });

  it('기억은 기록마다 몇 개까지만 — 기억에서 빠진 옛 판이 다시 와도 이기지 못한다', async () => {
    const ph = phone(AHEAD);
    const first = { ...ph.pins[0], memo: '메모 0', updatedAt: ph.t(T0) };
    for (let k = 0; k < 20; k++) {
      clock = T0 + k * MIN;
      ph.pins[0] = { ...ph.pins[0], memo: `메모 ${k}`, updatedAt: ph.t(clock) };
      await ph.send();
    }
    const fut = row('R#pin-1f-000001')!.fut as string[];
    expect(fut.length).toBeGreaterThan(0);
    expect(fut.length).toBeLessThanOrEqual(8);
    expect((await view()).pins[0].memo).toBe('메모 19');
    clock = T0 + 3 * 3600_000;
    await call('PUT /p/{pid}/field', PID, { project: ph.project, pins: [first] });
    expect((await view()).pins[0].memo).toBe('메모 19');
  });

  it('이 판 전에 받아 둔 줄(기억 없음): 한 번은 되돌아갈 수 있고, 다시 옮기면 그 뒤로는 그대로', async () => {
    const ph = phone(AHEAD);
    await ph.send();
    // 배포 전 서버가 쓴 줄처럼 기억 칸을 지움
    for (const it of store.dump()) if (it.fut) store.poke(it.PK, it.SK, { fut: undefined });
    clock = T0 + 10 * MIN;
    await officeMove(['photo-1f-0001']);
    clock = T0 + 20 * MIN;
    await ph.send();
    // 알려진 한계: 기억이 없던 판은 처음 받은 때를 모른다 → 이번 한 번은 휴대폰 판이 이김(사무실 화면의 「옮겼어요」 칸이 센다)
    expect((await view()).photos.find((p) => p.id === 'photo-1f-0001')!.pinId).toBe('pin-1f-000001');
    clock = T0 + 30 * MIN;
    const plan = await officeMove(['photo-1f-0001']);
    for (const dt of [40 * MIN, 30 * 3600_000]) {
      clock = T0 + dt;
      await ph.send();
      expect(notMoved(await view(), plan)).toEqual([]);
    }
  });
});

describe('2. 「층 사진」 묶음의 지운 기록은 받지 않는다', () => {
  const FLOOR = 'floor-sheet-1f-0001';
  async function twoPhones() {
    const a = phone(0);
    const bucket: WirePin = { id: FLOOR, sheetId: 'sheet-1f-0001', number: 2, x: 0.5, y: 0.5, location: '', memo: '', createdAt: T0 - MIN, updatedAt: T0 - MIN };
    a.pins.push(bucket);
    a.photos.push({ id: 'photo-a-00001', pinId: FLOOR, mime: 'image/jpeg', origName: 'c.jpg', size: 10, takenAt: T0 - MIN, createdAt: T0 - MIN, updatedAt: T0 - MIN });
    await a.send();
    // 다른 휴대폰이 같은 층 묶음에 찍은 사진
    await call('PUT /p/{pid}/field', PID, {
      project: a.project,
      sheets: a.sheets,
      pins: [{ ...bucket, createdAt: T0 - 30_000, updatedAt: T0 - 30_000 }],
      photos: [{ id: 'photo-b-00001', pinId: FLOOR, mime: 'image/jpeg', origName: 'd.jpg', size: 10, takenAt: T0 - 20_000, createdAt: T0 - 20_000, updatedAt: T0 - 20_000 }],
    });
    return a;
  }

  it('옛 판·zip 에서 온 묶음 지운 기록: 받지 않고(줄도 안 생김) 두 휴대폰 사진이 그대로 보인다', async () => {
    const a = await twoPhones();
    clock = T0 + MIN;
    const r = await call('PUT /p/{pid}/field', PID, { project: a.project, tombstones: [{ id: FLOOR, kind: 'pin', deletedAt: T0 + MIN }] });
    expect(r.dropped).toBe(0);
    expect(row(`T#${FLOOR}`)).toBeUndefined();
    const v = await view();
    expect(v.pins.some((p) => p.id === FLOOR)).toBe(true);
    expect(v.photos.filter((p) => p.pinId === FLOOR).map((p) => p.id).sort()).toEqual(['photo-a-00001', 'photo-b-00001']);
  });

  it('이미 표에 있던 묶음 지운 기록도 보일 때 무시한다', async () => {
    await twoPhones();
    await store.update(`P#${PID}`, `T#${FLOOR}`, { set: { d: JSON.stringify({ id: FLOOR, kind: 'pin', deletedAt: T0 + 3600_000 }) } });
    const v = await view();
    expect(v.photos.filter((p) => p.pinId === FLOOR)).toHaveLength(2);
    expect(v.sheets.map((s) => s.id)).toContain('sheet-1f-0001');
  });

  it('보통 핀의 지운 기록은 그대로 받는다', async () => {
    const a = await twoPhones();
    clock = T0 + MIN;
    await call('PUT /p/{pid}/field', PID, { project: a.project, tombstones: [{ id: 'pin-1f-000001', kind: 'pin', deletedAt: T0 + MIN }] });
    expect((await view()).pins.some((p) => p.id === 'pin-1f-000001')).toBe(false);
  });
});

describe('3. 서버 입력 검사 보강', () => {
  it('항목은 서버에 있는 사진·쪽에만 붙는다(없는 id 는 줄을 만들지 않음). 파일만 먼저 올라온 사진에는 붙는다(합치기 순서)', async () => {
    await phone(0).send();
    await expect(call('PATCH /p/{pid}/tags', PID, { add: [{ photoId: 'no-such-photo1', tag: tag('3.2.2') }] })).rejects.toMatchObject({ status: 400 });
    await expect(call('PATCH /p/{pid}/tags', PID, { remove: [{ photoId: 'no-such-photo2', tag: tag('3.2.2') }] })).rejects.toMatchObject({ status: 400 });
    expect(store.dump().some((i) => i.SK.startsWith('E#F#no-such'))).toBe(false);
    await call('PATCH /p/{pid}/tags', PID, { add: [{ photoId: 'photo-1f-0001', tag: tag('3.2.2') }] });
    // 합치기: 파일을 먼저 알리고(기록 없음) 항목을 붙인 뒤 기록을 보낸다
    await call('PUT /p/{pid}/field', PID, { project: phone(0).project, files: [{ kind: 'photo', id: 'photo-merge-01', size: 10, mime: 'image/jpeg' }] });
    await call('PATCH /p/{pid}/tags', PID, { add: [{ photoId: 'photo-merge-01', tag: tag('3.2.2') }] });
    expect((await view()).photos.find((p) => p.id === 'photo-1f-0001')!.tags).toEqual([tag('3.2.2')]);
  });

  it('휴지통으로 옮기기는 서버에 있는 기록·사진·자료에만', async () => {
    await phone(0).send();
    for (const kind of ['pin', 'photo', 'doc'])
      await expect(call('PATCH /p/{pid}/hide', PID, { items: [{ kind, id: 'no-such-thing1', hidden: true }] })).rejects.toMatchObject({ status: 400 });
    expect(store.dump().some((i) => i.SK.startsWith('H#'))).toBe(false);
    await call('PATCH /p/{pid}/hide', PID, { items: [{ kind: 'photo', id: 'photo-1f-0001', hidden: true }] });
    expect((await view()).trash!.photos.map((p) => p.id)).toEqual(['photo-1f-0001']);
  });

  it('한 점검의 줄이 상한에 닿으면 새 줄은 받지 않고(409), 있던 기록 고치기는 된다', async () => {
    const ph = phone(0);
    await ph.send();
    const have = store.dump().length;
    for (let k = have; k < ROWS_MAX; k++) await store.update(`P#${PID}`, `X#${String(k).padStart(6, '0')}`, { set: { d: '{}' } });
    const extra: WirePhoto = { ...ph.photos[0], id: 'photo-over-001' };
    await expect(call('PUT /p/{pid}/field', PID, { project: ph.project, photos: [extra] })).rejects.toMatchObject({ status: 409, code: 'too-many-rows' });
    await expect(call('PUT /p/{pid}/field', PID, { project: ph.project, files: [{ kind: 'thumb', id: 'photo-over-002', size: 5, mime: 'image/jpeg' }] })).rejects.toMatchObject({ status: 409 });
    expect(row('F#photo#photo-over-001')).toBeUndefined();
    clock = T0 + MIN;
    await call('PUT /p/{pid}/field', PID, { project: ph.project, pins: [{ ...ph.pins[0], memo: '고침', updatedAt: T0 + MIN }] });
    expect((await view()).pins[0].memo).toBe('고침');
    // 항목 붙이기·휴지통·건축물대장 알리기도 새 줄은 막힘
    await expect(call('PATCH /p/{pid}/tags', PID, { add: [{ photoId: 'photo-1f-0002', tag: tag('3.2.2') }] })).rejects.toMatchObject({ status: 409 });
    await expect(call('PATCH /p/{pid}/hide', PID, { items: [{ kind: 'photo', id: 'photo-1f-0002', hidden: true }] })).rejects.toMatchObject({ status: 409 });
    await expect(
      call('PATCH /p/{pid}/building', PID, { building: { address: '서울' }, ledger: { id: 'ledger-0000001', sha256: 'a'.repeat(64), size: 10, mime: 'application/pdf', name: 'x.pdf' } }),
    ).rejects.toMatchObject({ status: 409 });
    await call('PATCH /p/{pid}/building', PID, { building: { address: '서울' } });
  });

  it.skipIf(!aws)('실제 표(AWS)에서 한 점검을 읽을 때 상한을 넘으면 조용히 자르지 않고 오류', async () => {
    const DynamoStore = aws!.DynamoStore;
    const page = (n: number, from: number) => Array.from({ length: n }, (_, i) => ({ PK: 'P#x', SK: `X#${from + i}` }));
    const fakeDoc = (total: number, per: number) => {
      let sent = 0;
      return {
        send: async () => {
          const n = Math.min(per, total - sent);
          const items = page(n, sent);
          sent += n;
          return { Items: items, LastEvaluatedKey: sent < total ? { PK: 'P#x', SK: `X#${sent}` } : undefined };
        },
      };
    };
    const ok = new DynamoStore(fakeDoc(25_000, 7_000) as never, 'tbl');
    expect(await ok.query('P#x')).toHaveLength(25_000);
    const big = new DynamoStore(fakeDoc(ROWS_READ_MAX + 1, 9_000) as never, 'tbl');
    await expect(big.query('P#x')).rejects.toThrow();
  });

  it('가짜 표(가짜 서버·시험)도 읽기 상한을 넘으면 오류', async () => {
    const mem = new MemoryStore();
    for (let k = 0; k <= ROWS_READ_MAX; k++) await mem.update('P#x', `X#${k}`, { set: { d: '{}' } });
    await expect(mem.query('P#x')).rejects.toThrow();
  });

  it('동시에 온 요청이 상한을 조금 넘겨도 점검은 그대로 열린다', async () => {
    const ph = phone(0);
    await ph.send();
    for (let k = store.dump().length; k < ROWS_MAX - 200; k++) await store.update(`P#${PID}`, `X#${String(k).padStart(6, '0')}`, { set: { d: '{}' } });
    const burst = Array.from({ length: 8 }, (_, b) =>
      call('PUT /p/{pid}/field', PID, {
        project: ph.project,
        photos: Array.from({ length: 200 }, (_, i) => ({ ...ph.photos[0], id: `photo-b${b}-${String(i).padStart(5, '0')}` })),
      }).then(
        () => 'ok',
        (e: StatusError) => e.code,
      ),
    );
    const got = await Promise.all(burst);
    expect(got.every((x) => x === 'ok' || x === 'too-many-rows')).toBe(true);
    expect((await view()).project).not.toBeNull();
    // 넘긴 뒤에는 새 줄을 받지 않는다
    expect(store.dump().length).toBeGreaterThan(ROWS_MAX);
    await expect(call('PUT /p/{pid}/field', PID, { project: ph.project, photos: [{ ...ph.photos[0], id: 'photo-after-001' }] })).rejects.toMatchObject({ status: 409 });
  });
});
