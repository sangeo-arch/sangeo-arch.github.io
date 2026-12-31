/** 360 자리 · 짝 맞추기 · 자르기 계산(2026-12-30). 하자 핀·보고서 사진과 섞이지 않는지, 틀린 자리에 넣지 않는지가 핵심 */
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import * as db from '../src/lib/db';
import { newFloorPin } from '../src/lib/floorPin';
import { nextPinNumber, renumberSheet, resolveNumberConflicts } from '../src/lib/numbering';
import { withLost } from '../src/lib/officePhotos';
import { checkPanoFile, is360, jpegSize, panoTakenAt } from '../src/lib/panoFile';
import { LATE_MS, clockGap, looksOff, offsetFromOne, pairPanos, type Shot } from '../src/lib/panoPair';
import { goneTimes, shareGone, isPano, newPanoPin, noteGone, panoSpots, pressAgain, pressTimes, splitPanoView, splitPanos } from '../src/lib/panoPin';
import { bearing, clearest, cutSize, flatten, frameHfov, mapper, needed, northOf, planDirection } from '../src/lib/panoView';
import { exportProjectPackage, importProjectPackage } from '../src/lib/pkg';
import type { Pin } from '../src/lib/types';
import type { ProjectView, ViewPhoto } from '../src/shared/sync-model';

const T = new Date(2026, 11, 30, 10, 0, 0).getTime();
const S = 1000;
const sheet = { id: 'sheet-0001', projectId: 'project-01', name: '4층' };
const pin = (id: string, number: number, extra: Partial<Pin> = {}): Pin => ({ id, projectId: 'project-01', sheetId: sheet.id, number, x: 0.5, y: 0.5, location: '', memo: '', createdAt: T, updatedAt: T, ...extra });

describe('360 자리는 하자 핀과 섞이지 않는다', () => {
  const pins = [pin('crack-001', 1), pin('pano-aaaa', 1), pin('pano-bbbb', 7)];
  it('하자 핀 번호는 360 자리 번호를 건너뛰지 않고, 360 자리도 따로 센다', () => {
    expect(nextPinNumber(pins, sheet.id)).toBe(2);
    expect(newFloorPin(sheet, pins, T).number).toBe(2);
    expect(newPanoPin('cccc0000', sheet, pins.filter(isPano), 0.1, 0.2, T)).toMatchObject({ id: 'pano-cccc0000', number: 8, x: 0.1, y: 0.2 });
    expect(newPanoPin('cccc0000', sheet, [], 0, 0, T).number).toBe(1);
  });
  it('번호 다시 매기기·번호 충돌 정리가 360 자리를 건드리지 않는다', () => {
    expect([...renumberSheet([pin('crack-002', 3), pin('pano-bbbb', 1)], sheet.id)]).toEqual([['crack-002', 1]]);
    const r = resolveNumberConflicts([pin('crack-001', 1), pin('pano-aaaa', 2)], [pin('pano-dddd', 1), pin('crack-009', 2)]);
    expect(r.changed).toBe(0);
    expect(r.pins.map((p) => [p.id, p.number])).toEqual(expect.arrayContaining([['pano-dddd', 1], ['crack-009', 2]]));
  });
  it('휴대폰 화면이 받는 자료에서는 pins 에 없고 panos 에만 있다', () => {
    const d = splitPanos({ project: { id: 'project-01', name: '한빛빌딩', date: '2026-12-30', createdAt: T, updatedAt: T }, sheets: [], pins, photos: [], audios: [] });
    expect(d.pins.map((p) => p.id)).toEqual(['crack-001']);
    expect(d.panos!.map((p) => p.id)).toEqual(['pano-aaaa', 'pano-bbbb']);
  });
});

const photo = (id: string, pinId: string, uploaded = true): ViewPhoto => ({ id, pinId, mime: 'image/jpeg', origName: 'a.jpg', size: 10, takenAt: T, createdAt: T, updatedAt: T, uploaded, thumb: true, tags: [] }) as unknown as ViewPhoto;
const view = (extra: Partial<ProjectView> = {}) =>
  ({
    project: null,
    sheets: [{ id: 's3', name: '3층', order: 0, kind: 'plan' }, { id: 's4', name: '4층', order: 1, kind: 'plan' }],
    pins: [pin('crack-001', 1, { sheetId: 's4' }), pin('pano-b', 1, { sheetId: 's4' }), pin('pano-a', 1, { sheetId: 's4', createdAt: T - 1 }), pin('pano-c', 2, { sheetId: 's3' })],
    photos: [photo('photo-1', 'crack-001'), photo('p360-1', 'pano-a'), photo('p360-2', 'pano-c', false)],
    audios: [],
    counts: { photos: 3, photosUp: 2 },
    ...extra,
  }) as unknown as ProjectView;

describe('사무실이 받는 점검', () => {
  it('360 자리와 360 원본은 보통 핀·사진·사진 수에서 빠지고 panos 에 있다', () => {
    const v = splitPanoView(view());
    expect(v.pins.map((p) => p.id)).toEqual(['crack-001']);
    expect(v.photos.map((p) => p.id)).toEqual(['photo-1']);
    expect(v.counts).toMatchObject({ photos: 1, photosUp: 1 });
    expect(v.panos!.pins).toHaveLength(3);
    expect(v.panos!.photos).toHaveLength(2);
  });
  it('층 순서로 늘어놓고, 두 휴대폰이 같은 번호를 쓰면 뒤엣것에 -2', () => {
    expect(panoSpots(splitPanoView(view())).map((s) => s.title)).toEqual(['3층 360 자리 2', '4층 360 자리 1', '4층 360 자리 1-2']);
  });
  it('층이 서버에 없는 360 자리도 잃지 않는다', () => {
    const v = withLost(splitPanoView(view({ pins: [pin('pano-x', 1, { sheetId: 'gone' })], photos: [] })));
    expect(panoSpots(v)[0].title).toBe('층 정보 없는 사진 360 자리 1');
  });
  it('옛 화면에서 보통 핀으로 옮긴 360 원본도 보고서 사진이 되지 않는다', () => {
    const v = splitPanoView(view({ photos: [photo('photo-1', 'crack-001'), photo('p360-1', 'crack-001'), photo('cut-1', 'crack-001')], counts: { photos: 3, photosUp: 3 } } as Partial<ProjectView>));
    expect(v.photos.map((p) => p.id)).toEqual(['photo-1', 'cut-1']);
    expect(v.panos!.photos.map((p) => p.id)).toEqual(['p360-1']);
    expect(v.counts).toMatchObject({ photos: 2, photosUp: 2 });
    // 자리를 모르니 「이미 들어 있어요」로 막지 않는다 → 같은 사진을 다시 골라 넣을 수 있다
    expect(panoSpots(v).flatMap((s) => s.photos)).toEqual([]);
  });
  it('360 이 없는 점검은 그대로', () => {
    const v = view({ pins: [pin('crack-001', 1)], photos: [photo('photo-1', 'crack-001')] });
    expect(splitPanoView(v)).toMatchObject({ pins: v.pins, photos: v.photos, counts: v.counts, panos: { pins: [], photos: [] } });
  });
});

describe('찍은 시각으로 자리 찾기', () => {
  // 간격이 고르지 않은 실제 같은 촬영: 누르고 8~20초 뒤에 찍음
  const gaps = [0, 45, 100, 190, 230, 300, 420, 455, 520, 610];
  const lags = [12, 9, 20, 11, 8, 15, 10, 9, 18, 12];
  const spots = gaps.map((g, i) => pin(`pano-${i}`, i + 1, { createdAt: T + g * S }));
  const shots = (shift = 0): Shot[] => gaps.map((g, i) => ({ key: `k${i}`, takenAt: T + (g + lags[i]) * S + shift }));
  const where = (list: ReturnType<typeof pairPanos>) => list.map((p) => p.pinId);

  it('누른 뒤 찍은 사진은 그 자리로', () => {
    expect(where(pairPanos(shots(), spots))).toEqual(spots.map((p) => p.id));
  });
  it('초가 잘려 누른 때보다 조금 일러 보여도 앞자리로 가지 않는다', () => {
    expect(pairPanos([{ key: 'k', takenAt: T + 44_000 }], spots.slice(0, 2))[0].pinId).toBe('pano-1');
  });
  it('자리를 안 누르고 또 찍은 사진은 넣지 않고 여쭌다', () => {
    const r = pairPanos([...shots(), { key: 'more', takenAt: T + (190 + 25) * S }], spots);
    expect(r.at(-1)).toMatchObject({ pinId: null, why: 'extra', near: 'pano-3' });
    expect(where(r).slice(0, 10)).toEqual(spots.map((p) => p.id));
  });
  it('첫 자리보다 이른 것·한참 지난 것·시각을 모르는 것은 여쭌다', () => {
    const r = pairPanos([{ key: 'a', takenAt: T - 60_000 }, { key: 'b', takenAt: T + 610 * S + LATE_MS + 1000 }, { key: 'c', takenAt: null }], spots);
    expect(r.map((p) => [p.pinId, p.why])).toEqual([[null, 'early'], [null, 'late'], [null, 'notime']]);
  });
  it('「다시 찍기」로 또 찍으면 나중 것을 쓴다', () => {
    const again = { ...spots[1], ...pressAgain(spots[1], T + 700 * S) };
    expect(pressTimes(again)).toEqual([T + 45 * S, T + 700 * S]);
    const r = pairPanos([...shots(), { key: 'new', takenAt: T + 712 * S }], [spots[0], again, ...spots.slice(2)]);
    expect(r[1]).toMatchObject({ pinId: null, why: 'old', near: 'pano-1' });
    expect(r.at(-1)).toMatchObject({ pinId: 'pano-1', why: 'ok' });
  });
  it('다시 찍은 것을 넣고 나도 앞의 것은 다시 묻지 않는다', () => {
    const again = { ...spots[1], ...pressAgain(spots[1], T + 700 * S) };
    const all = [spots[0], again, ...spots.slice(2)];
    const before = shots()[1];
    expect(pairPanos([before], all, 0, [{ pinId: 'pano-1', takenAt: T + 712 * S }])[0]).toMatchObject({ pinId: null, why: 'old', near: 'pano-1' });
    // 넣은 것이 다시 누르기 전 사진이면 지금처럼 여쭌다
    expect(pairPanos([before], all, 0, [{ pinId: 'pano-1', takenAt: before.takenAt! + 3000 }])[0]).toMatchObject({ pinId: null, why: 'have', near: 'pano-1' });
  });
  it('휴대폰에서 지운 자리에서 찍은 사진은 바로 앞자리로 보내지 않고 여쭌다', () => {
    const [a, b, c] = spots;
    // b 를 누르고 찍은 뒤 200초에 지움 → 남은 자리에 적힌다
    const kept = { ...a, ...noteGone(a, b, T + 200 * S) };
    const at = (sec: number) => pairPanos([{ key: 'k', takenAt: T + sec * S }], [kept, c])[0];
    expect(at(54)).toMatchObject({ pinId: null, why: 'gone' });
    // 지운 뒤에 찍은 것과 그 앞·뒤 자리에서 찍은 것은 그대로
    expect(at(12)).toMatchObject({ pinId: 'pano-0', why: 'ok' });
    expect(at(120)).toMatchObject({ pinId: 'pano-2', why: 'ok' });
    const early = { ...a, ...noteGone(a, b, T + 50 * S) };
    expect(pairPanos([{ key: 'k', takenAt: T + 60 * S }], [early])[0]).toMatchObject({ pinId: 'pano-0', why: 'ok' });
    // 적어 둔 자리까지 지워도, 다시 눌러도 이어진다
    const next = { ...c, ...noteGone(c, kept, T + 300 * S) };
    expect(goneTimes([next])).toHaveLength(2);
    expect(goneTimes([{ ...next, ...pressAgain(next, T + 400 * S) }])).toHaveLength(2);
    expect(pressTimes(next)).toEqual([c.createdAt]);
  });
  it('층을 통째로 지워도 그 층에서 찍은 사진은 다른 층 자리로 가지 않는다', () => {
    const [a] = spots;
    // 남은 자리 하나, 지운 층의 자리 열둘. 그 사이에 남은 자리를 한 번 다시 눌렀다
    const gone = Array.from({ length: 12 }, (_, i) => ({ ...a, id: `pano-g${i}`, createdAt: a.createdAt + (i + 1) * 40 * S }));
    const again = a.createdAt + 262 * S;
    const rest = [{ ...a, ...pressAgain(a, again) }];
    const notes = shareGone(rest, gone, a.createdAt + 900 * S);
    expect(notes.map((x) => x.id)).toEqual([a.id]);
    const kept = [{ ...rest[0], ...notes[0].note(rest[0]) }];
    expect(goneTimes(kept)).toHaveLength(2);
    const at = (t: number) => pairPanos([{ key: 'k', takenAt: t }], kept)[0];
    for (const g of gone) expect(at(g.createdAt + 8 * S)).toMatchObject({ pinId: null, why: 'gone' });
    expect(at(a.createdAt + 5 * S)).toMatchObject({ pinId: a.id, why: 'ok' });
    expect(at(again + 5 * S)).toMatchObject({ pinId: a.id, why: 'ok' });
    // 남은 자리가 여럿이면 나눠 적는다
    const two = [rest[0], { ...a, id: 'pano-z', createdAt: a.createdAt - 100 * S }];
    expect(shareGone(two, gone, a.createdAt + 900 * S).map((x) => x.id)).toEqual([a.id, 'pano-z']);
    expect(shareGone([], gone, T)).toEqual([]);
  });
  it('「다시 찍기」만 누르고 안 찍었으면 앞의 것을 그대로 쓴다', () => {
    const again = { ...spots[1], ...pressAgain(spots[1], T + 700 * S) };
    expect(pairPanos(shots(), [spots[0], again, ...spots.slice(2)])[1]).toMatchObject({ pinId: 'pano-1', why: 'ok' });
  });
  it.each([9 * 3600_000, -9 * 3600_000, 25 * 60_000, -7 * 60_000])('카메라 시계가 %d ms 다르면 어긋난 것을 알고, 한 장만 알려 주면 모두 맞는다', (shift) => {
    const list = shots(shift);
    expect(looksOff(pairPanos(list, spots), spots)).toBe(true);
    for (const i of [0, 4, 9]) {
      const offset = offsetFromOne(list[i], spots[i], list, spots)!;
      expect(where(pairPanos(list, spots, offset))).toEqual(spots.map((p) => p.id));
    }
  });
  it.each([-15_000, -25_000, 30_000, 45_000])('시계가 %d ms 만 달라 한 자리씩 밀려도 알아본다', (shift) => {
    const list = shots(shift);
    expect(where(pairPanos(list, spots))).not.toEqual(spots.map((p) => p.id));
    expect(looksOff(pairPanos(list, spots), spots)).toBe(true);
    expect(where(pairPanos(list, spots, offsetFromOne(list[3], spots[3], list, spots)!))).toEqual(spots.map((p) => p.id));
  });
  // 2026-12-31 재검토: 1분까지만 보던 때는 75초 걸린 사진으로 맞추면 거의 모두 한 자리씩 밀렸다
  const wide = [0, 80, 210, 330, 430, 560, 650, 790, 880, 1000].map((g, i) => pin(`pano-${i}`, i + 1, { createdAt: T + g * S }));
  const slowShots = (n: number, lag: number, shift: number): Shot[] => wide.map((p, i) => ({ key: `k${i}`, takenAt: p.createdAt + (i === n ? lag : lags[i]) * S + shift }));
  it.each([70, 75, 95, 110])('누르고 %d초 지나 찍은 사진으로 맞춰도 모두 맞는다', (lag) => {
    const list = slowShots(4, lag, 9 * 3600_000);
    expect(where(pairPanos(list, wide, offsetFromOne(list[4], wide[4], list, wide)!))).toEqual(wide.map((p) => p.id));
  });
  it('한 칸 옆자리로 잘못 알려 주면 맞춘 뒤에도 어긋난 것을 안다', () => {
    const list = slowShots(4, 12, 9 * 3600_000);
    for (const [shot, spot] of [[4, 5], [4, 3], [8, 7]]) {
      const r = pairPanos(list, wide, offsetFromOne(list[shot], wide[spot], list, wide)!);
      expect(where(r)).not.toEqual(wide.map((p) => p.id));
      expect(looksOff(r, wide)).toBe(true);
    }
  });
  // 간격이 고르면 1분 빠른 시계에서 거의 모든 사진이 한 자리씩 밀리면서도 그럴듯하게 맞는다(2026-12-30 검토에서 찾음)
  it.each([-45_000, 45_000, 60_000, 150_000])('자리 간격이 고를 때 시계가 %d ms 달라도 알아본다', (shift) => {
    const even = Array.from({ length: 12 }, (_, i) => pin(`pano-${i}`, i + 1, { createdAt: T + i * 55 * S, sheetId: i < 6 ? 'f1' : 'f2' }));
    const list: Shot[] = even.map((p, i) => ({ key: `k${i}`, takenAt: p.createdAt + 12 * S + shift }));
    expect(looksOff(pairPanos(list, even), even)).toBe(true);
    // 한 층씩 나눠 골라도
    expect(looksOff(pairPanos(list.slice(0, 6), even), even)).toBe(true);
    expect(looksOff(pairPanos(list.slice(6), even), even)).toBe(true);
    // 제대로 맞은 시계면 한 층만 골라도 여쭙지 않는다
    const right: Shot[] = even.map((p, i) => ({ key: `k${i}`, takenAt: p.createdAt + 12 * S }));
    expect(looksOff(pairPanos(right.slice(0, 6), even), even)).toBe(false);
    expect(looksOff(pairPanos(right.slice(6), even), even)).toBe(false);
  });
  it('두 휴대폰이 거의 같이 누른 두 자리는 저절로 넣지 않고 여쭌다', () => {
    const two = [pin('pano-a', 1, { createdAt: T }), pin('pano-b', 2, { createdAt: T + 5 * S }), pin('pano-c', 3, { createdAt: T + 90 * S })];
    const r = pairPanos([{ key: 'k1', takenAt: T + 15 * S }, { key: 'k2', takenAt: T + 25 * S }, { key: 'k3', takenAt: T + 100 * S }], two);
    expect(r.map((p) => [p.pinId, p.why])).toEqual([[null, 'close'], [null, 'close'], ['pano-c', 'ok']]);
  });
  it('제대로 맞은 것·한 자리를 빼먹거나 더 찍은 것을 시계 탓으로 돌리지 않는다', () => {
    expect(looksOff(pairPanos(shots(), spots), spots)).toBe(false);
    expect(looksOff([], spots)).toBe(false);
    expect(looksOff(pairPanos(shots().slice(0, 9), spots), spots)).toBe(false);
    expect(looksOff(pairPanos([...shots(), { key: 'more', takenAt: T + 330 * S }], spots), spots)).toBe(false);
  });
  it('시계 차이 말', () => {
    expect(clockGap(20_000)).toBe('');
    expect(clockGap(-9 * 3600_000)).toBe('약 9시간');
    expect(clockGap(65 * 60_000)).toBe('약 1시간 5분');
  });
});

describe('360 파일 알아보기', () => {
  const jpeg = (w: number, h: number, before = 0) =>
    new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe1, (before + 2) >> 8, (before + 2) & 255, ...new Array(before).fill(7), 0xff, 0xc4, 0, 4, 1, 1, 0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0])], { type: 'image/jpeg' });
  it('앞에 큰 덧붙임이 있어도 크기를 읽는다', async () => {
    expect(await jpegSize(jpeg(15520, 7760, 60_000))).toEqual({ width: 15520, height: 7760 });
    expect(await jpegSize(new Blob(['not a jpeg']))).toBeNull();
    expect(await jpegSize(new Blob([]))).toBeNull();
  });
  it('360 이 아닌 것은 까닭을 알려 준다', async () => {
    expect(is360({ width: 4000, height: 3000 })).toBe(false);
    expect(await checkPanoFile(jpeg(15520, 7760), 'IMG_1.jpg', 1e6)).toBeNull();
    expect(await checkPanoFile(jpeg(4000, 3000), 'IMG_1.jpg', 1e6)).toBe('not360');
    expect(await checkPanoFile(jpeg(15520, 7760), 'IMG_1.insp', 1e6)).toBe('raw');
    expect(await checkPanoFile(jpeg(15520, 7760), 'IMG_1.jpg', 10)).toBe('big');
  });
  it('카메라가 붙인 이름의 시각을 먼저 쓴다', async () => {
    expect(await panoTakenAt(jpeg(2000, 1000), 'IMG_20261230_101432_00_012.jpg')).toBe(new Date(2026, 11, 30, 10, 14, 32).getTime());
    expect(await panoTakenAt(jpeg(2000, 1000), '제목 없음.jpg')).toBeNull();
  });
});

describe('잘라서 평평하게 펴기', () => {
  const pano = { width: 720, height: 360 };
  /** 한 점의 색으로 방향을 알 수 있는 360 그림: R = 가로 각도, G = 세로 각도 */
  const full = () => {
    const data = new Uint8ClampedArray(pano.width * pano.height * 4);
    for (let y = 0; y < pano.height; y++) for (let x = 0; x < pano.width; x++) data.set([(x / pano.width) * 255, (y / pano.height) * 255, 0, 255], (y * pano.width + x) * 4);
    return data;
  };
  const part = (src: Uint8ClampedArray, b: { x: number; y: number; width: number; height: number }) => {
    const data = new Uint8ClampedArray(b.width * b.height * 4);
    for (let y = 0; y < b.height; y++)
      for (let x = 0; x < b.width; x++) {
        const sx = (((b.x + x) % pano.width) + pano.width) % pano.width;
        data.set(src.subarray(((b.y + y) * pano.width + sx) * 4, ((b.y + y) * pano.width + sx) * 4 + 4), (y * b.width + x) * 4);
      }
    return { data, width: b.width, height: b.height };
  };
  it('가운데 점은 보는 방향, 옆 끝은 화각의 절반', () => {
    const out = { width: 401, height: 301 };
    const at = mapper({ yaw: 30, pitch: 0, hfov: 90 }, out, pano);
    expect(at(200, 150).x).toBeCloseTo((30 / 360 + 0.5) * 720 - 0.5, 3);
    expect(at(200, 150).y).toBeCloseTo(179.5, 3);
    expect(at(400.5, 150).x - at(200, 150).x).toBeCloseTo((45 / 360) * 720, 1);
    expect(mapper({ yaw: 0, pitch: 40, hfov: 60 }, out, pano)(200, 150).y).toBeCloseTo((0.5 - 40 / 180) * 360 - 0.5, 3);
  });
  it.each([
    { yaw: 0, pitch: 0, hfov: 60 },
    { yaw: 179, pitch: 10, hfov: 70 },
    { yaw: -175, pitch: -30, hfov: 50 },
    { yaw: 40, pitch: 80, hfov: 60 },
    { yaw: 100, pitch: -90, hfov: 80 },
    { yaw: -90, pitch: 55, hfov: 90 },
  ])('필요한 곳만 읽어도 전체에서 자른 것과 같다 %o', (look) => {
    const src = full();
    const out = { width: 120, height: 90 };
    const whole = flatten({ data: src, ...pano }, { x: 0, y: 0 }, look, out, pano);
    const box = needed(look, out, pano);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(pano.height);
    expect(box.width).toBeLessThanOrEqual(pano.width);
    expect(flatten(part(src, box), box, look, out, pano)).toEqual(whole);
  });
  describe('알아보기 쉬운 쪽', () => {
    const small = { width: 360, height: 180 };
    /** 빈 벽(회색)에 yaw 쪽만 줄무늬(문·창처럼 또렷한 금) */
    const wall = (yaw: number, rows: [number, number] = [70, 110]) => {
      const data = new Uint8ClampedArray(small.width * small.height * 4).fill(200);
      const mid = Math.round((yaw / 360 + 0.5) * small.width);
      for (let y = rows[0]; y < rows[1]; y++)
        for (let d = -20; d <= 20; d++) {
          const x = (mid + d + small.width) % small.width;
          data.fill(Math.floor(d / 4) % 2 ? 40 : 220, (y * small.width + x) * 4, (y * small.width + x) * 4 + 3);
        }
      return { data, ...small };
    };
    const far = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);
    it.each([0, 90, -120, 175, -178])('빈 벽 말고 문이 있는 쪽(%i도) — 사진 양 끝이 이어진 뒤쪽이어도', (yaw) => {
      const got = clearest(wall(yaw));
      expect(far(got, yaw)).toBeLessThanOrEqual(15);
      expect(got).toBeGreaterThanOrEqual(-180);
      expect(got).toBeLessThan(180);
    });
    it('천장등과 발밑은 보지 않는다', () => {
      const a = wall(60);
      const lamp = wall(-90, [0, 50]);
      const feet = wall(150, [130, 180]);
      const data = a.data.map((v, i) => (lamp.data[i] !== 200 ? lamp.data[i] : feet.data[i] !== 200 ? feet.data[i] : v));
      expect(far(clearest({ data, ...small }), 60)).toBeLessThanOrEqual(15);
    });
  });
  it('자른 크기는 원본이 가진 만큼, 3200 까지', () => {
    expect(cutSize(15520, 50, 4 / 3)).toEqual({ width: 2304, height: 1728 });
    expect(cutSize(15520, 100, 4 / 3).width).toBe(3200);
    expect(cutSize(15520, 20, 4 / 3).width).toBeLessThan(1000);
  });
  it('자르는 칸의 화각', () => {
    expect(frameHfov(90, 1)).toBeCloseTo(90);
    expect(frameHfov(90, 0.5)).toBeCloseTo(53.13, 1);
  });
  it('도면 방향 맞추기: 맞춘 뒤 돌리면 부채꼴도 같이 돈다', () => {
    expect(bearing({ x: 0.5, y: 0.5 }, { x: 0.5, y: 0.2 }, 2)).toBeCloseTo(0);
    expect(bearing({ x: 0.5, y: 0.5 }, { x: 0.8, y: 0.5 }, 2)).toBeCloseTo(90);
    expect(bearing({ x: 0.5, y: 0.5 }, { x: 0.6, y: 0.7 }, 2)).toBeCloseTo(135);
    const north = northOf(90, 20);
    expect(planDirection(north, 20)).toBeCloseTo(90);
    expect(planDirection(north, 50)).toBeCloseTo(120);
  });
});

describe('저장소와 파일로 보내기', () => {
  beforeEach(() => {
    db.resetDbConnection();
    (globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
  });
  it('360 자리는 파일에 담겨 다른 기기로 가고, 핀 수에는 들지 않는다', async () => {
    const p = await db.createProject('한빛빌딩', '2026-12-30');
    const s = { id: db.newId(), projectId: p.id, name: '4층', order: 0, blob: new Blob([new Uint8Array([1])], { type: 'image/png' }), mime: 'image/png', width: 10, height: 10, createdAt: T, updatedAt: T };
    await db.putSheet(s);
    const spot = newPanoPin(db.newId(), s, [], 0.3, 0.4, T);
    await db.putPin(spot);
    await db.updatePin(spot.id, (x) => pressAgain(x, T + 5000));
    expect(await db.summarizeProject(p.id)).toMatchObject({ pins: 0, panos: 1 });
    // 서버로 보내기는 이 자료를 쓴다 → 360 자리가 들어 있어야 한다
    expect((await db.loadProjectData(p.id))!.pins.map((x) => x.id)).toEqual([spot.id]);
    const out = await exportProjectPackage(p.id);
    expect(out.counts).toMatchObject({ pins: 0, panos: 1 });

    db.resetDbConnection();
    (globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
    const got = await importProjectPackage(out.blob);
    expect(got.added).toMatchObject({ pins: 0, panos: 1 });
    const back = (await db.loadProjectData(p.id))!.pins[0];
    expect(back).toMatchObject({ id: spot.id, number: 1, x: 0.3, y: 0.4 });
    expect(pressTimes(back)).toEqual([T, T + 5000]);
  });
  it('이 기기에 없는 점검은 열지 않을 수 있고, 그때는 아무것도 저장하지 않는다', async () => {
    const p = await db.createProject('한빛빌딩', '2026-12-31');
    const { blob } = await exportProjectPackage(p.id);
    await expect(importProjectPackage(blob, undefined, () => '안 됨')).resolves.toMatchObject({ merged: true });
    db.resetDbConnection();
    (globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
    await expect(importProjectPackage(blob, undefined, (id) => (id === p.id ? '안 됨' : null))).rejects.toThrow('안 됨');
    expect(await db.listProjects()).toEqual([]);
    await expect(importProjectPackage(blob, undefined, () => null)).resolves.toMatchObject({ merged: false });
  });
  it('360 자리를 지우면 지운 기록이 남아 서버에서도 지워진다', async () => {
    const p = await db.createProject('한빛빌딩', '2026-12-30');
    const spot = newPanoPin(db.newId(), { id: 's1', projectId: p.id }, [], 0.3, 0.4, T);
    await db.putPin(spot);
    await db.deletePin(spot.id);
    expect((await db.listTombstones(p.id)).map((t) => t.id)).toEqual([spot.id]);
  });
});
