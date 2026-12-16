import { describe, expect, it } from 'vitest';
import { floorFromLines, needsFloorName, uniqueName } from '../src/lib/floorTitle';
import { floorSortKey } from '../src/lib/naming';

describe('도면 제목에서 층 이름', () => {
  it.each([
    [['지하 1층   평면도'], '지하1층'],
    [['^ㅣ” 지하3층  평면도', '지하3층 평면도'], '지하3층'],
    [['~1층 평면도'], '1층'],
    [['^>” 2층 평면도', '축척 : 1/100'], '2층'],
    [['지상 3층 평면도'], '3층'],
    [['^、”, 기준층(4층) _평면도', '5층에 한함'], '4층'],
    [['기준층(4~7층) 평면도'], '4~7층'],
    [['지하1~지하3층 평면도'], '지하1~지하3층'],
    [['옥탑층 평면도'], '옥탑층'],
    [['옥탑1층 평면도'], '옥탑1층'],
    [['옥상 평면도'], '옥상'],
    [['지붕층 평면도'], '지붕'],
    [['현장조사 1층   평면도'], '1층'],
    [['지상1층   평면도(스캔 현황:00.00)'], '1층'],
    [['1층 바닥 평면도'], '1층'],
    [['2ND FLOOR PLAN'], '2층'],
    [['B1 FLOOR PLAN'], '지하1층'],
    [['B2F 평면도'], '지하2층'],
  ])('%j → %s', (lines, want) => expect(floorFromLines(lines as string[])).toBe(want));

  it('앞 글자가 잘린 제목은 지상층으로 바꾸어 읽지 않는다', () => {
    expect(floorFromLines(['하1층 평면도'])).toBeNull();
    expect(floorFromLines(['|하2층평면도'])).toBeNull();
    expect(floorFromLines(['지히1층 평면도'])).toBeNull();
    expect(floorFromLines(['탑1층 평면도'])).toBeNull();
    expect(floorFromLines(['배치도 및 1층 평면도'])).toBe('1층');
    expect(floorFromLines(['|하1층평면도', '지하1층 평면도'])).toBe('지하1층');
  });
  it('메모 속 층 이름이나 서로 다른 제목은 정하지 않는다', () => {
    expect(floorFromLines(['5층에 한함', '3층 화장실'])).toBeNull();
    expect(floorFromLines(['1층 평면도', '2층 평면도'])).toBeNull();
    expect(floorFromLines(['1층, 2층 평면도'])).toBeNull();
    expect(floorFromLines(['배치도', '확대 평면도'])).toBeNull();
    expect(floorFromLines(['평면도(원도면 캐드화)'])).toBeNull();
    expect(floorFromLines([])).toBeNull();
  });
  it('겹치는 이름과 아직 못 정한 이름', () => {
    expect(uniqueName('1층', new Set())).toBe('1층');
    expect(uniqueName('1층', new Set(['1층', '1층 (2)']))).toBe('1층 (3)');
    expect(needsFloorName('도면 3쪽')).toBe(true);
    expect(needsFloorName('도면 3쪽 (2)')).toBe(true);
    expect(needsFloorName('3층')).toBe(false);
  });
});

describe('층 순서 — 옥탑·여러 층·겹친 이름', () => {
  it('지하 → 지상 → 옥상 → 옥탑 → 지붕 → 그 밖', () => {
    const names = ['외부', '지붕', '옥탑2층', '옥탑층', '옥상', '4~7층', '3층', '1층 (2)', '1층', '지하1층', '지하1~지하3층', '지하2층', '도면 2쪽'];
    expect([...names].sort((a, b) => floorSortKey(a) - floorSortKey(b))).toEqual(['지하2층', '지하1층', '지하1~지하3층', '1층', '1층 (2)', '3층', '4~7층', '옥상', '옥탑층', '옥탑2층', '지붕', '외부', '도면 2쪽']);
  });
});
