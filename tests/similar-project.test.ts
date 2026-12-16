import { describe, expect, it } from 'vitest';
import { findSimilar, nameKey, similarName } from '../src/lib/similarProject';

describe('비슷한 점검', () => {
  it('날짜·「정기점검」·빈칸은 빼고 본다', () => {
    expect(nameKey('261215_한빛빌딩 정기점검')).toBe('한빛빌딩');
    expect(similarName('한빛빌딩', '261215 한빛 빌딩 정기점검')).toBe(true);
    expect(similarName('한빛빌딩', 'HB 한빛빌딩 본관')).toBe(true);
    expect(similarName('한빛빌딩 본관', '한빛빌딘 본관')).toBe(true);
    expect(similarName('한빛빌딩', '푸른빌딩')).toBe(false);
    expect(similarName('점검', '정기점검')).toBe(false);
  });
  const list = [
    { id: 'old', name: '한빛빌딩', date: '2025-12-15' },
    { id: 'near', name: '한빛빌딩 정기점검', date: '2026-12-10' },
    { id: 'same', name: '한빛 빌딩', date: '2026-12-15' },
    { id: 'day', name: '푸른상가', date: '2026-12-15' },
    { id: 'no', name: '푸른상가', date: '2026-12-14' },
    { id: 'nodate', name: '한빛빌딩', date: '' },
  ];
  it('이름이 비슷하고 한 달 안, 또는 같은 날만. 지난해 점검은 뺀다', () => {
    expect(findSimilar(list, '한빛빌딩', '2026-12-15').map((p) => p.id)).toEqual(['same', 'nodate', 'near', 'day']);
    expect(findSimilar(list, '한빛빌딩', '2026-12-15').map((p) => p.named)).toEqual([true, true, true, false]);
    expect(findSimilar(list, '새벽타워', '2026-12-20')).toEqual([]);
  });
});
