import { describe, expect, it } from 'vitest';
import { LEAVE_ITEMS, leaveGaps } from '../src/lib/leaveCheck';
import { directionAfter, directionSoFar, floorInText, nextFloor } from '../src/lib/floorNext';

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

describe('지난번 지적 글에 적힌 층', () => {
  const sheets = ['지하2층', '지하1층', '1층', '3층', '13층', '옥상', '외부'].map((name) => ({ id: name, name }));
  const at = (t: string) => floorInText(t, sheets)?.name ?? null;
  it('층이 하나로 뚜렷하면 그 층', () => {
    expect(['3층 방화문 닫힘 불량', '지하 1층 물 고임', '지하1층 기계실', '옥상 난간 높이 부족', '계단실(13층) 누수'].map(at)).toEqual(['3층', '지하1층', '지하1층', '옥상', '13층']);
  });
  it('흔한 글은 그대로 읽는다', () => {
    expect(['복도 3층 천장 누수', '3층 외벽 균열', '방화문(3층) 불량', '계단실, 3층 난간 흔들림', ' 3 층 화장실', '건물옥상 방수'].map(at)).toEqual(['3층', '3층', '3층', '3층', '3층', '옥상']);
  });
  it('둘 이상이거나 어디인지 모르면 묻지 않고 옮기지 않는다', () => {
    expect(['지하 주차장 바닥 물 고임', '1~3층 복도 적치물', '1층, 3층 방화문', '1·3층 방화문', '3층~옥상 계단', '외부 담장 기움', '5층 누수', ''].map(at)).toEqual(Array(8).fill(null));
  });
  it('이름이 같은 층이 둘이면 고르지 않는다', () => {
    expect(floorInText('3층 누수', [{ id: 'a', name: '3층' }, { id: 'b', name: '3층' }])).toBeNull();
    expect(floorInText('3층 누수', [{ id: 'a', name: '3층' }, { id: 'b', name: '3층 (2)' }])).toBeNull();
  });
  it.each(['B1층 기계실 누수', '지하주차장 1층', '지하 주차장 3층', '지하(1층) 전기실', '지하 제1층', '1–3층 복도', '1～3층 복도', '1ㆍ3층', '1・3층', '1、3층', '1 및 3층', '1층을 제외한 전 층', '3층 이상 외벽 균열', '3층까지 배관', '지상 3층 건물 외벽 균열', '3층 건물 외벽', '1층 로비와 지하 주차장 누수', '1․3층', '1‧3층', '1∙3층', '1•3층', '1⋅3층', '1，3층', '1‐3층', '지1층', '−1층', '1층 외 나머지 층', '중3층', '1 또는 3층', '1이나 3층', '3층짜리 건물', '3층 높이', '총 3층', '제3층'])('「%s」은 한 층으로 읽지 않는다', (t) => {
    expect(at(t)).toBeNull();
  });
});

describe('카메라를 새로 열 때의 방향', () => {
  const sheets = ['지하1층', '1층', '2층', '3층', '외부'].map((name) => ({ id: name, name }));
  it('아래층에서 올라왔으면 위로, 위층에서 내려왔으면 아래로, 처음이면 아래로', () => {
    expect(directionSoFar(sheets, [{ sheetId: '1층', at: 5 }, { sheetId: '3층', at: 1 }, { sheetId: '2층', at: 9 }], '2층')).toBe('up');
    expect(directionSoFar(sheets, [{ sheetId: '3층', at: 5 }], '2층')).toBe('down');
    expect(directionSoFar(sheets, [], '2층')).toBe('down');
    expect(directionSoFar(sheets, [{ sheetId: '외부', at: 5 }], '2층')).toBe('down');
  });
});
