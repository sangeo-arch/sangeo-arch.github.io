import { describe, expect, it } from 'vitest';
import { groupBySeumteo, seumteoCaption, seumteoFileName } from '../src/lib/seumteo';
import { SEUMTEO_ITEMS, tagOf } from '../src/shared/sync-model';

const pin = (o: Record<string, unknown> = {}) => ({ location: '집수정', place: '지하', measures: [], method: 'direct' as const, ...o });

describe('세움터 설명·파일 이름', () => {
  it('설명 한 줄: 위치 이름 현황 + (위치: 낱말) + (잰 값) + 소유자 제공', () => {
    expect(seumteoCaption(pin(), '지하1층')).toBe('집수정 현황(위치: 지하)');
    expect(seumteoCaption(pin({ measures: [{ name: '균열폭', value: '0.3', unit: 'mm' }, { name: '높이', value: '', unit: 'm' }] }), '1층')).toBe('집수정 현황(위치: 지하)(균열폭: 0.3mm)');
    expect(seumteoCaption(pin({ method: 'owner', place: '' }), '1층')).toBe('집수정 현황(건축물소유자제공자료)');
    expect(seumteoCaption(pin({ location: '  ', place: undefined }), '옥상')).toBe('옥상 현황');
  });

  it('받는 이름: 「3.2.1 집수정 현황(위치 지하) -1.jpg」, 못 쓰는 글자는 뺀다', () => {
    expect(seumteoFileName('3.2.1', '집수정 현황(위치: 지하)', 1, 'jpg')).toBe('3.2.1 집수정 현황(위치 지하) -1.jpg');
    expect(seumteoFileName('3.4.1', '기둥 "A/B" 현황(균열폭: 0.3mm)', 2, 'jpg')).toBe('3.4.1 기둥 AB 현황(균열폭 0.3mm) -2.jpg');
    expect(seumteoFileName('3.1.1', 'x'.repeat(300), 1, 'png').length).toBeLessThan(140);
  });

  it('47개 항목 순서로, 사진이 있는 항목만, 사진 순서는 그대로', () => {
    expect(SEUMTEO_ITEMS).toHaveLength(47);
    const t = (i: number) => tagOf(SEUMTEO_ITEMS[i]);
    const photos = [
      { id: 'a', tags: [t(20)] },
      { id: 'b', tags: [t(0), t(20)] },
      { id: 'c', tags: [t(0)] },
      { id: 'd', tags: ['9.9.9 옛 항목'] },
    ];
    const g = groupBySeumteo(photos);
    expect(g.map((x) => x.item.code)).toEqual([SEUMTEO_ITEMS[0].code, SEUMTEO_ITEMS[20].code]);
    expect(g[0].photos.map((p) => p.id)).toEqual(['b', 'c']);
    expect(g[1].photos.map((p) => p.id)).toEqual(['a', 'b']);
  });
});
