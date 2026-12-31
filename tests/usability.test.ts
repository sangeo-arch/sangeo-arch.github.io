import { describe, expect, it } from 'vitest';
import { resumeFirst } from '../src/lib/houses';
import { shortAddress } from '../src/lib/classify';
import { RESUME_MS, lastFloor } from '../src/lib/lastFloor';

const now = 1_800_000_000_000;
const sheets = [{ id: 's1' }, { id: 's6' }];
const pins = [
  { id: 'p1', sheetId: 's1' },
  { id: 'p6', sheetId: 's6' },
];

describe('이어 찍기', () => {
  it('마지막에 사진을 찍은 층', () => {
    expect(lastFloor([{ pinId: 'p6', createdAt: now - 1000 }, { pinId: 'p1', createdAt: now - 5000 }], pins, sheets, now)?.id).toBe('s6');
  });
  it('한나절 지난 것·사진이 없는 것·지운 층은 첫 층부터', () => {
    expect(lastFloor([{ pinId: 'p6', createdAt: now - RESUME_MS - 1 }], pins, sheets, now)).toBeNull();
    expect(lastFloor([], pins, sheets, now)).toBeNull();
    expect(lastFloor([{ pinId: 'p6', createdAt: now - 1000 }], pins, [{ id: 's1' }], now)).toBeNull();
  });
  it('시계가 앞선 휴대폰의 사진(앞날 시각)에 끌려가지 않는다', () => {
    expect(lastFloor([{ pinId: 'p6', createdAt: now + 3600_000 }, { pinId: 'p1', createdAt: now - 5000 }], pins, sheets, now)?.id).toBe('s1');
  });
  it('오늘 찍던 집만 맨 위로, 나머지 차례는 그대로', () => {
    expect(resumeFirst(['가', '나', '다', '라'], (h) => h === '다')).toEqual(['다', '가', '나', '라']);
  });
});

describe('짧은 주소', () => {
  it('시·도 이름만 줄인다', () => {
    expect(shortAddress('서울특별시 중구 예시대로 123')).toBe('서울 중구 예시대로 123');
    expect(shortAddress('부산광역시 해운대구 보기로 1')).toBe('부산 해운대구 보기로 1');
    expect(shortAddress('경기도 성남시 보기로 1')).toBe('경기 성남시 보기로 1');
    expect(shortAddress('강원특별자치도 춘천시')).toBe('강원 춘천시');
  });
  it('줄일 것이 없으면 그대로', () => {
    expect(shortAddress('중구 예시대로 123')).toBe('중구 예시대로 123');
    expect(shortAddress('')).toBe('');
  });
});
