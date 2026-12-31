/**
 * 2026-12-21 사장님 「세팅되어 있는 점검 집 리스트가 바로」「집 등록은 대시보드에서만」:
 * 휴대폰 첫 화면의 집 목록 · 사무실 「집 등록하기」(실제 서버 코드로) · 나중에 더한 도면을 휴대폰이 받기.
 */
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handle, type Deps } from '../server/src/app';
import { MemoryFiles, MemoryStore } from '../server/src/memory';
import type { ProjectListItem, ProjectView, WireProject } from '../src/shared/sync-model';

const net = vi.hoisted(() => ({ api: {} as Record<string, unknown>, fetchFile: null as unknown, loggedIn: true }));
vi.mock('../src/lib/sync/config', async (orig) => ({ ...(await orig<object>()), SYNC: { name: 'test' }, serverKey: () => 'test-server' }));
vi.mock('../src/lib/sync/auth', async (orig) => ({ ...(await orig<object>()), isLoggedIn: () => net.loggedIn }));
vi.mock('../src/lib/sync/api', async (orig) => ({ ...(await orig<object>()), api: net.api, fetchFile: (u: string) => (net.fetchFile as (u: string) => Promise<Blob>)(u) }));
vi.mock('../src/lib/images', async (orig) => ({ ...(await orig<object>()), imageSize: async () => ({ width: 100, height: 80 }) }));
vi.mock('../src/lib/sync/prior', async (orig) => ({ ...(await orig<object>()), refreshPrior: async () => {} }));
vi.mock('../src/lib/sync/priorDocs', async (orig) => ({ ...(await orig<object>()), refreshPriorDocsIfAny: async () => {} }));

import * as db from '../src/lib/db';
import { joinHouses, searchHouses } from '../src/lib/houses';
import { wireProjectOf } from '../src/lib/officePhotos';
import { addPlace, addPlans, canRemoveFloor, isOfficeFloor, newOfficeFloorId, registerProject, removeFloor, renameFloor, renameProject, type NewPlan } from '../src/lib/officeRegister';
import type { OfficeClient } from '../src/lib/officeUpload';
import { nameItems, type PlanItem } from '../src/lib/planFiles';
import { sha256Hex } from '../src/lib/sync/files';
import { StatusError } from '../src/lib/sync/http';
import { setFieldSynced } from '../src/lib/sync/localdb';
import { pullProject, refreshFloors } from '../src/lib/sync/pull';
import type { Project } from '../src/lib/types';

const CLIENT = 'test-client';
let files: MemoryFiles;
let deps: Deps;
async function call(routeKey: string, pid: string | undefined, body?: unknown) {
  const r = await handle(
    { routeKey, pathParameters: pid ? { pid } : {}, body: body === undefined ? null : JSON.stringify(body), requestContext: { authorizer: { jwt: { claims: { token_use: 'access', client_id: CLIENT } } } } },
    deps,
  );
  const data = JSON.parse(r.body);
  if (r.statusCode >= 400) throw new StatusError(r.statusCode, data.error);
  return data;
}
const getView = async (pid: string): Promise<ProjectView> => (await call('GET /p/{pid}', pid)).view;
/** putFail: 이 이름의 파일은 못 올린다 */
function client(putFail?: (n: number) => boolean): OfficeClient {
  let n = 0;
  return {
    putField: (pid: string, body: unknown) => call('PUT /p/{pid}/field', pid, body),
    uploadUrl: (pid: string, f: unknown) => call('POST /p/{pid}/files/upload-url', pid, f),
    done: (pid: string, f: unknown) => call('POST /p/{pid}/files/done', pid, f),
    async putFile(url: string, headers: Record<string, string>, blob: Blob) {
      if (putFail?.(n++)) throw new StatusError(403, 'denied');
      const r = await files.put(url, headers, new Uint8Array(await blob.arrayBuffer()));
      if (r.status !== 200) throw new StatusError(r.status, r.code ?? '');
    },
  } as unknown as OfficeClient;
}
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const plan = (name: string, seed: number): NewPlan => ({ id: newOfficeFloorId(), name, blob: new Blob([new Uint8Array([...PNG, ...Array.from({ length: 200 }, (_, i) => (i * 7 + seed) & 0xff)])], { type: 'image/png' }), mime: 'image/png', width: 100, height: 80 });
const names = (v: ProjectView) => v.sheets.map((s) => s.name);
const sheetsNow = async () => (await getView(PID)).sheets;
const wire = async (pid: string): Promise<WireProject> => wireProjectOf((await getView(pid)).project!);

// 층 받기는 집마다 마지막으로 물은 때를 기억한다 → 시험마다 다른 집
let PID = '';
let houseNo = 0;
const NOW = Date.now() - 60_000;

beforeEach(() => {
  PID = `house-${String(++houseNo).padStart(4, '0')}`;
  files = new MemoryFiles('http://fake-s3', () => Date.now());
  deps = { store: new MemoryStore(), files, now: () => Date.now(), clientId: CLIENT };
});

describe('휴대폰 첫 화면의 집 목록', () => {
  const local = (id: string, name: string, date: string, more: Partial<Project> = {}) => ({ project: { id, name, date, createdAt: 1, updatedAt: 1, ...more } as Project });
  const srv = (id: string, name: string, date: string, more: Partial<ProjectListItem> = {}) => ({ id, name, date, updatedAt: 1, ...more }) as ProjectListItem;

  it('이 휴대폰에 있는 집과 서버의 집을 한 줄로, 점검일이 늦은 것부터', () => {
    const list = joinHouses([local('a', '한빛빌딩', '2026-12-10')], [srv('a', '한빛빌딩', '2026-12-10', { address: '서울특별시 중구 세종대로 1' }), srv('b', '푸른상가', '2026-12-20'), srv('c', '옛집', '2026-01-02')]);
    expect(list.map((h) => [h.id, !!h.local, h.address])).toEqual([
      ['b', false, ''],
      ['a', true, '서울특별시 중구 세종대로 1'],
      ['c', false, ''],
    ]);
  });
  it('납품을 마친 집은 빼되, 이 휴대폰에 남아 있으면 보인다', () => {
    const done = { stage: 'delivered' as const };
    expect(joinHouses([local('a', '한빛빌딩', '2026-12-10')], [srv('a', '한빛빌딩', '2026-12-10', done), srv('b', '푸른상가', '2026-12-20', done)]).map((h) => h.id)).toEqual(['a']);
  });
  it('사무실에서 받은 집은 사무실이 고친 이름으로, 휴대폰에서 만든 집은 휴대폰 이름으로', () => {
    const list = joinHouses([local('a', '옛이름', '2026-12-10', { pulledAt: 5 }), local('b', '내이름', '2026-12-09')], [srv('a', '새이름', '2026-12-11'), srv('b', '서버이름', '2026-12-09')]);
    expect(list.map((h) => h.name)).toEqual(['새이름', '내이름']);
  });
  it('이름·주소로 찾기 — 띄어쓰기와 상관없이, 빈칸이면 모두', () => {
    const list = [
      { name: '한빛 빌딩', address: '서울특별시 중구 세종대로 1' },
      { name: '푸른상가', address: '' },
    ];
    expect(searchHouses(list, '한빛빌').map((h) => h.name)).toEqual(['한빛 빌딩']);
    expect(searchHouses(list, '중구 세종').map((h) => h.name)).toEqual(['한빛 빌딩']);
    // 화면에 줄여 보이는 대로(「서울 중구 …」) 적어도 나온다
    expect(searchHouses(list, '서울 중구').map((h) => h.name)).toEqual(['한빛 빌딩']);
    expect(searchHouses(list, '서울특별시 중구').map((h) => h.name)).toEqual(['한빛 빌딩']);
    expect(searchHouses(list, ' ')).toHaveLength(2);
    expect(searchHouses(list, '없는집')).toEqual([]);
  });
});

describe('사무실 「집 등록하기」', () => {
  it('등록하면 서버 목록에 나오고, 같은 번호로 다시 보내도 한 채', async () => {
    await registerProject({ id: PID, name: ' 한빛빌딩 ', date: '2026-12-22' }, client(), NOW);
    await registerProject({ id: PID, name: '한빛빌딩', date: '2026-12-22' }, client(), NOW);
    const { projects } = await call('GET /p', undefined);
    expect(projects.map((p: ProjectListItem) => [p.id, p.name, p.date])).toEqual([[PID, '한빛빌딩', '2026-12-22']]);
  });
  it('이름·점검일 고치기 — 건물 정보는 그대로 남는다', async () => {
    await registerProject({ id: PID, name: '한빛빌딩', date: '2026-12-22' }, client(), NOW);
    await call('PATCH /p/{pid}/building', PID, { building: { roadAddress: '서울특별시 중구 세종대로 1' } });
    await renameProject(await wire(PID), { name: '한빛타워', date: '2026-12-23' }, client(), NOW + 10);
    const v = await getView(PID);
    expect([v.project!.name, v.project!.date, v.project!.building?.roadAddress]).toEqual(['한빛타워', '2026-12-23', '서울특별시 중구 세종대로 1']);
  });
  it('도면을 넣으면 층 순서대로, 나중에 넣은 도면도 제자리로', async () => {
    const p = await registerProject({ id: PID, name: '한빛빌딩', date: '2026-12-22' }, client(), NOW);
    expect(await addPlans(p, async () => [], [plan('1층', 1), plan('3층', 2)], client(), () => NOW + 1)).toEqual({ added: 2, failed: [] });
    expect(await addPlans(p, sheetsNow, [plan('지하1층', 3), plan('2층', 4)], client(), () => NOW + 2)).toEqual({ added: 2, failed: [] });
    const v = await getView(PID);
    expect(names(v)).toEqual(['지하1층', '1층', '2층', '3층']);
    // 순서만 고친 층의 도면이 사라지지 않는다
    expect(v.sheets.every((s) => s.kind === 'plan' && s.uploaded && isOfficeFloor(s.id))).toBe(true);
  });
  it('답만 끊겨 이름을 고쳐 다시 보내면 한 채, 고친 이름', async () => {
    await registerProject({ id: PID, name: '힌빛빌딩', date: '2026-12-22' }, client(), NOW);
    await registerProject({ id: PID, name: '한빛빌딩', date: '2026-12-22' }, client(), NOW + 1);
    expect((await call('GET /p', undefined)).projects.map((p: ProjectListItem) => p.name)).toEqual(['한빛빌딩']);
  });
  it('도면을 읽고 올리는 사이 다른 PC 가 고친 층 이름을 되돌리지 않는다', async () => {
    const p = await registerProject({ id: PID, name: '한빛빌딩', date: '2026-12-22' }, client(), NOW);
    await addPlans(p, async () => [], [plan('1층', 1), plan('2층', 2)], client(), () => NOW + 1);
    const before = await sheetsNow();
    let t = NOW + 10;
    // 지하1층을 올리는 동안(파일 하나가 끝난 때) 다른 PC 가 2층을 3층으로
    let renamed: Promise<void> | null = null;
    const slow = client();
    const put = slow.putFile.bind(slow);
    slow.putFile = async (...a: Parameters<typeof put>) => {
      await put(...a);
      renamed ??= renameFloor(p, before, before[1].id, '3층', client(), NOW + 50, false);
      await renamed;
      t = NOW + 100;
    };
    await addPlans(p, sheetsNow, [plan('지하1층', 3)], slow, () => t);
    expect(names(await getView(PID))).toEqual(['지하1층', '1층', '3층']);
  });
  it('사람이 정한 순서가 있으면 새 도면은 맨 뒤에', async () => {
    const p = await registerProject({ id: PID, name: '한빛빌딩', date: '2026-12-22' }, client(), NOW);
    await addPlans(p, async () => [], [plan('2층', 1)], client(), () => NOW + 1);
    const first = (await getView(PID)).sheets;
    await addPlans(p, async () => [...first, { id: 'x', name: '1층', order: 5 }], [plan('지하1층', 2)], client(), () => NOW + 2);
    expect(names(await getView(PID))).toEqual(['2층', '지하1층']);
  });
  it('올리지 못한 도면은 층을 만들지 않고 이름으로 알린다', async () => {
    const p = await registerProject({ id: PID, name: '한빛빌딩', date: '2026-12-22' }, client(), NOW);
    const r = await addPlans(p, async () => [], [plan('1층', 1), plan('2층', 2)], client((n) => n === 0), () => NOW + 1);
    expect(r.added).toBe(1);
    expect(r.failed).toHaveLength(1);
    const v = await getView(PID);
    expect(v.sheets).toHaveLength(1);
    expect(v.sheets[0].uploaded).toBe(true);
    // 그림이 아닌 것·빈 파일은 올리지도 않는다
    expect(await addPlans(p, sheetsNow, [{ ...plan('3층', 3), mime: 'image/tiff' }, { ...plan('4층', 4), blob: new Blob([]) }], client(), () => NOW + 2)).toEqual({ added: 0, failed: ['3층', '4층'] });
  });
  it('도면 없는 곳 더하기 — 같은 이름이면 「외부 2」', async () => {
    const p = await registerProject({ id: PID, name: '한빛빌딩', date: '2026-12-22' }, client(), NOW);
    expect(await addPlace(p, [], '외부', client(), NOW + 1)).toBe('외부');
    expect(await addPlace(p, (await getView(PID)).sheets, '외부', client(), NOW + 2)).toBe('외부 2');
    expect((await getView(PID)).sheets.map((s) => [s.name, s.kind])).toEqual([
      ['외부', 'noplan'],
      ['외부 2', 'noplan'],
    ]);
  });
  it('층 이름을 고치면 도면은 그대로, 순서는 이름에 맞게', async () => {
    const p = await registerProject({ id: PID, name: '한빛빌딩', date: '2026-12-22' }, client(), NOW);
    await addPlans(p, async () => [], [plan('1층', 1), plan('2층', 2), plan('도면', 3)], client(), () => NOW + 1);
    const before = (await getView(PID)).sheets;
    const wrong = before.find((s) => s.name === '도면')!;
    await renameFloor(p, before, wrong.id, '지하1층', client(), NOW + 2, false);
    const v = await getView(PID);
    expect(names(v)).toEqual(['지하1층', '1층', '2층']);
    expect(v.sheets.every((s) => s.kind === 'plan' && s.uploaded)).toBe(true);
    await renameFloor(p, v.sheets, v.sheets[0].id, '10층', client(), NOW + 3, true);
    expect(names(await getView(PID))).toEqual(['10층', '1층', '2층']);
  });
  it('빈 층은 빠지고, 그사이 휴대폰 사진이 온 층은 다시 보인다', async () => {
    const p = await registerProject({ id: PID, name: '한빛빌딩', date: '2026-12-22' }, client(), NOW);
    await addPlans(p, async () => [], [plan('1층', 1), plan('2층', 2)], client(), () => NOW + 1);
    const [f1, f2] = (await getView(PID)).sheets;
    await removeFloor(p, f1.id, client(), NOW + 2);
    await removeFloor(p, f2.id, client(), NOW + 2);
    expect(names(await getView(PID))).toEqual([]);
    const at = NOW + 1;
    await client().putField(PID, { project: p, sheets: [], pins: [{ id: 'pin-0001', sheetId: f2.id, number: 1, x: 0.5, y: 0.5, location: '복도', memo: '', createdAt: at, updatedAt: at }], photos: [], audios: [], tombstones: [], files: [] });
    expect(names(await getView(PID))).toEqual(['2층']);
  });
  it('뺄 수 있는 층은 사무실에서 넣고 휴대폰 기록이 한 번도 안 온 층만 — 비었어도 「층 사진」 묶음이 있으면 안 됨', async () => {
    const p = await registerProject({ id: PID, name: '한빛빌딩', date: '2026-12-22' }, client(), NOW);
    await addPlans(p, async () => [], [plan('1층', 1), plan('2층', 2), plan('3층', 3)], client(), () => NOW + 1);
    const [f1, f2, f3] = await sheetsNow();
    const at = NOW + 2;
    const pin = (id: string, sheetId: string) => ({ id, sheetId, number: 1, x: 0.5, y: 0.5, location: '', memo: '', createdAt: at, updatedAt: at });
    // 1층: 사진 없는 빈 묶음 · 2층: 사무실이 휴지통에 넣은 핀
    await client().putField(PID, {
      project: p,
      sheets: [{ id: 'phone-floor-1', name: '옆 건물', order: 7, kind: 'noplan', mime: '', width: 0, height: 0, createdAt: at, updatedAt: at }],
      pins: [pin(`floor-${f1.id}`, f1.id), pin('pin-0002', f2.id)],
      photos: [],
      audios: [],
      tombstones: [],
      files: [],
    });
    await call('PATCH /p/{pid}/hide', PID, { items: [{ kind: 'pin', id: 'pin-0002', hidden: true }] });
    const v = await getView(PID);
    expect(v.pins.map((x) => x.id)).toEqual([`floor-${f1.id}`]);
    expect([f1, f2, f3].map((f) => canRemoveFloor(v, f.id))).toEqual([false, false, true]);
    expect(canRemoveFloor(v, 'phone-floor-1')).toBe(false);
    // 360 자리만 있는 층도 빼면 안 된다(그 자리와 360 사진이 함께 안 보이게 된다)
    expect(canRemoveFloor({ ...v, panos: { pins: [pin('pano-0001', f3.id)], photos: [] } }, f3.id)).toBe(false);
  });
  it('이미 있는 층 이름과 겹치면 「1층 (2)」로 — 층 순서로 늘어놓는다', () => {
    const it0 = (name: string, floor?: string): PlanItem => ({ id: name, name, floor, blob: new Blob([]), mime: 'image/png', width: 1, height: 1 });
    const out = nameItems([it0('b', '2층'), it0('a', '1층'), it0('c', '지하1층')], ['1층']).map((x) => x.name);
    expect(out).toEqual(['지하1층', '1층 (2)', '2층']);
  });
});

describe('휴대폰: 받은 뒤 사무실이 더 넣은 도면', () => {
  let house: WireProject;
  beforeEach(async () => {
    db.resetDbConnection();
    (globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
    net.loggedIn = true;
    Object.assign(net.api, {
      get: (pid: string) => call('GET /p/{pid}', pid),
      urls: (pid: string, list: unknown) => call('POST /p/{pid}/files/urls', pid, { files: list }),
    });
    net.fetchFile = async (url: string) => {
      const r = await files.get(url);
      if (!r.object) throw new StatusError(r.status, '');
      return new Blob([r.object.bytes as Uint8Array<ArrayBuffer>], { type: r.object.contentType });
    };
    house = await registerProject({ id: PID, name: '한빛빌딩', date: '2026-12-22' }, client(), NOW);
  });
  const local = async () => (await db.loadProjectData(PID))!.sheets.sort((a, b) => a.order - b.order);

  it('도면이 아직 없는 집도 받고, 나중에 넣은 도면이 바이트까지 그대로 들어온다', async () => {
    expect(await pullProject(PID)).toMatchObject({ sheets: 0, plans: 0 });
    const p1 = plan('1층', 1);
    await addPlans(house, async () => [], [p1], client(), () => NOW + 1);
    await addPlace(house, (await getView(PID)).sheets, '외부', client(), NOW + 2);
    expect(await refreshFloors(PID, 0)).toBe(2);
    const got = await local();
    expect(got.map((s) => [s.name, s.kind])).toEqual([
      ['1층', 'plan'],
      ['외부', 'noplan'],
    ]);
    expect(await sha256Hex(got[0].blob)).toBe(await sha256Hex(p1.blob));
    // 받은 층은 휴대폰에서 잠긴다(만든 때 ≤ 받은 때)
    const pr = (await db.getProject(PID))!;
    expect(got.every((s) => s.createdAt <= pr.pulledAt!)).toBe(true);
    expect(await refreshFloors(PID, 0)).toBe(0);
  });
  it('사무실이 고친 층 이름·순서·집 이름이 따라오고, 이 휴대폰이 더한 층·핀은 그대로', async () => {
    await addPlans(house, async () => [], [plan('1층', 1), plan('2층', 2)], client(), () => NOW + 1);
    await pullProject(PID);
    const later = Date.now() + 1000;
    await db.putSheet({ id: 'phone-roof-1', projectId: PID, name: '옥상', order: 9, kind: 'noplan', blob: new Blob([]), mime: '', width: 0, height: 0, createdAt: later, updatedAt: later });
    const [f1] = await local();
    await db.putPin({ id: 'pin-0001', projectId: PID, sheetId: f1.id, number: 1, x: 0.2, y: 0.3, location: '복도', memo: '', createdAt: NOW + 5, updatedAt: NOW + 5 });
    const sv = (await getView(PID)).sheets;
    await renameFloor(house, sv, f1.id, '지하1층', client(), Date.now(), false);
    await renameProject(await wire(PID), { name: '한빛타워', date: '2026-12-23' }, client(), Date.now());
    expect(await refreshFloors(PID, 0)).toBe(0);
    const after = await local();
    expect(after.map((s) => s.name)).toEqual(['지하1층', '2층', '옥상']);
    expect(after.find((s) => s.id === f1.id)!.updatedAt).toBe(f1.updatedAt);
    expect(after.find((s) => s.id === f1.id)!.blob.size).toBe(f1.blob.size);
    expect(after.some((s) => s.id === 'phone-roof-1')).toBe(true);
    expect((await db.getProject(PID))!.name).toBe('한빛타워');
    expect((await db.loadProjectData(PID))!.pins.map((x) => x.sheetId)).toEqual([f1.id]);
  });
  it('휴대폰에서 만든 집(예전 방식): 새 도면은 들어오되 이름은 이 휴대폰 것, 지운 층은 되살리지 않음', async () => {
    await addPlans(house, async () => [], [plan('1층', 1)], client(), () => NOW + 1);
    await db.putSheet({ id: 'phone-floor-2', projectId: PID, name: '내 층', order: 5, kind: 'noplan', blob: new Blob([]), mime: '', width: 0, height: 0, createdAt: NOW, updatedAt: NOW });
    const d = await db.getDb();
    await d.put('projects', { id: PID, name: '내 이름', date: '2026-12-22', createdAt: NOW, updatedAt: NOW + 1, metaUpdatedAt: Date.now() + 9000 });
    // 아직 서버에 한 번도 안 올라간 집은 묻지 않는다
    expect(await refreshFloors(PID, 0)).toBe(0);
    // 한 번은 올라갔지만 그 뒤 고친 것(NOW + 1)은 아직
    await setFieldSynced('test-server', PID, NOW);
    await client().putField(PID, { project: house, sheets: [{ id: 'phone-floor-2', name: '서버 이름', order: 0, kind: 'noplan', mime: '', width: 0, height: 0, createdAt: NOW, updatedAt: NOW + 50 }], pins: [], photos: [], audios: [], tombstones: [], files: [] });
    expect(await refreshFloors(PID, 0)).toBe(1);
    expect((await local()).map((s) => s.name)).toEqual(['1층', '내 층']);
    expect((await db.getProject(PID))!.name).toBe('내 이름');
    await db.deleteSheet((await local())[0].id);
    expect(await refreshFloors(PID, 0)).toBe(0);
    expect((await local()).map((s) => s.name)).toEqual(['내 층']);
  });
  it('휴대폰에서 만든 집도 기록이 모두 올라가 있으면 사무실이 고친 층 이름을 따라간다 — 안 올라간 것이 있으면 그대로', async () => {
    const at = NOW + 1;
    const floor = { id: 'phone-floor-3', name: '일층', order: 0, kind: 'noplan' as const, mime: '', width: 0, height: 0, createdAt: at, updatedAt: at };
    await db.putSheet({ ...floor, projectId: PID, blob: new Blob([]) });
    await (await db.getDb()).put('projects', { id: PID, name: '한빛빌딩', date: '2026-12-22', createdAt: NOW, updatedAt: at, metaUpdatedAt: NOW });
    await client().putField(PID, { project: house, sheets: [floor], pins: [], photos: [], audios: [], tombstones: [], files: [] });
    await renameFloor(house, await sheetsNow(), floor.id, '1층', client(), at + 5, true);
    // 이 휴대폰에 아직 안 올라간 변경이 있으면(올라간 때 < 고친 때) 이름을 건드리지 않는다
    await setFieldSynced('test-server', PID, at - 1);
    await refreshFloors(PID, 0);
    expect((await local())[0].name).toBe('일층');
    await setFieldSynced('test-server', PID, at);
    await refreshFloors(PID, 0);
    expect((await local())[0]).toMatchObject({ name: '1층', updatedAt: at });
  });
  it('사무실이 뺀 층은 휴대폰에서 지우지 않는다', async () => {
    await addPlans(house, async () => [], [plan('1층', 1), plan('2층', 2)], client(), () => NOW + 1);
    await pullProject(PID);
    await removeFloor(house, (await getView(PID)).sheets[0].id, client(), Date.now());
    expect(await refreshFloors(PID, 0)).toBe(0);
    expect((await local()).map((s) => s.name)).toEqual(['1층', '2층']);
  });
  it('도면 하나라도 못 받으면 아무것도 쓰지 않고, 다음에 다시 받는다', async () => {
    await pullProject(PID);
    await addPlans(house, async () => [], [plan('1층', 1), plan('2층', 2)], client(), () => NOW + 1);
    const ok = net.fetchFile as (u: string) => Promise<Blob>;
    let n = 0;
    net.fetchFile = async (u: string) => {
      if (n++ === 1) throw new StatusError(500, 'cut');
      return ok(u);
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await refreshFloors(PID, 60_000)).toBe(0);
    warn.mockRestore();
    expect(await local()).toEqual([]);
    net.fetchFile = ok;
    // 실패한 것은 「방금 물었음」으로 치지 않는다
    expect(await refreshFloors(PID, 60_000)).toBe(2);
  });
  it('다른 휴대폰이 현장에서 더한 층은 섞지 않고, 로그아웃이면 묻지 않는다', async () => {
    await pullProject(PID);
    const at = NOW + 3;
    await client().putField(PID, { project: house, sheets: [{ id: 'phone-floor-1', name: '옆 건물', order: 7, kind: 'noplan', mime: '', width: 0, height: 0, createdAt: at, updatedAt: at }], pins: [], photos: [], audios: [], tombstones: [], files: [] });
    expect(await refreshFloors(PID, 0)).toBe(0);
    expect(await local()).toEqual([]);
    await addPlace(house, [], '외부', client(), NOW + 4);
    net.loggedIn = false;
    expect(await refreshFloors(PID, 0)).toBe(0);
    net.loggedIn = true;
    expect(await refreshFloors(PID, 0)).toBe(1);
  });
});
