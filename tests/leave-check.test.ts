import { describe, expect, it } from 'vitest';
import { LEAVE_ITEMS, leaveGaps } from '../src/lib/leaveCheck';
import { directionAfter, nextFloor } from '../src/lib/floorNext';

const sheets = [
  { id: 'b1', name: '지하1층' },
  { id: 's1', name: '1층' },
  { id: 's2', name: '2층' },
];
const prior = [
  { id: 'a', tags: ['3.2.2 급수설비'], text: '청소 기록 없음' },
  { id: 'b', tags: [], text: '균열' },
];

describe('나가기 전 확인', () => {
  it('꼭 필요한 열 가지, id 는 서로 다르다', () => {
    expect(LEAVE_ITEMS).toHaveLength(10);
    expect(new Set(LEAVE_ITEMS.map((i) => i.id)).size).toBe(10);
  });
  it('사진이 든 핀·층 사진이 있는 층만 빠진다(빈 핀은 안 센다)', () => {
    const data = {
      pins: [
        { id: 'p1', sheetId: 's1', prior: { id: 'a' } },
        { id: 'p2', sheetId: 's2', prior: { id: 'b' } },
      ],
      photos: [{ id: 'f1', pinId: 'p1' }],
    };
    const r = leaveGaps(sheets, prior, [data]);
    expect(r.emptyFloors.map((s) => s.name)).toEqual(['지하1층', '2층']);
    expect(r.emptyPrior.map((i) => i.id)).toEqual(['b']);
  });
  it('다른 휴대폰이 올린 사진까지 합쳐 센다', () => {
    const mine = { pins: [{ id: 'p1', sheetId: 's1' }], photos: [{ id: 'f1', pinId: 'p1' }] };
    const server = { pins: [{ id: 'q1', sheetId: 'b1', prior: { id: 'b' } }, { id: 'q2', sheetId: 's2', prior: { id: 'a' } }], photos: [{ id: 'g1', pinId: 'q1' }, { id: 'g2', pinId: 'q2' }] };
    expect(leaveGaps(sheets, prior, [mine, server])).toEqual({ emptyFloors: [], emptyPrior: [] });
  });
});

describe('카메라 안 다음 층', () => {
  const list = [...sheets, { id: 'out', name: '외부' }, { id: 'r', name: '옥상' }];
  it('가던 쪽으로, 끝이면 반대쪽', () => {
    expect(nextFloor(list, 's2', 'down')?.sheet.id).toBe('s1');
    expect(nextFloor(list, 's2', 'up')?.sheet.id).toBe('r');
    expect(nextFloor(list, 'b1', 'down')).toMatchObject({ sheet: { id: 's1' }, dir: 'up' });
    expect(nextFloor(list, 'r', 'up')).toMatchObject({ sheet: { id: 's2' }, dir: 'down' });
  });
  it('위아래가 없는 곳이나 층이 하나면 없음', () => {
    expect(nextFloor(list, 'out', 'up')).toBeNull();
    expect(nextFloor([list[0]], 'b1', 'up')).toBeNull();
  });
  it('직접 고른 층으로 방향을 잇는다', () => {
    expect(directionAfter(list, 's1', 'r', 'down')).toBe('up');
    expect(directionAfter(list, 's2', 'b1', 'up')).toBe('down');
    expect(directionAfter(list, 's1', 'out', 'up')).toBe('up');
    expect(directionAfter(list, 's1', 's1', 'down')).toBe('down');
  });
});
