import { describe, expect, it } from 'vitest';
import { suggestFor } from '../src/lib/suggest';

const ph = (id: string, ...tags: string[]) => ({ id, tags });
describe('보고서 항목 제안', () => {
  it('분류가 있는 핀의, 항목 없는 사진에만', () => {
    const s = suggestFor({ parts: ['설비', '승강기'], place: '지상' }, '1층', [ph('a'), ph('b', '3.2.9 승강기'), ph('c')])!;
    expect(s.photoIds).toEqual(['a', 'c']);
    expect(s.items.map((i) => i.code)).toEqual(['3.2.9']);
    expect(s.items[0].name).toBeTruthy();
  });
  it('분류가 없거나 「그 밖」이거나 사진에 모두 항목이 있으면 묻지 않는다', () => {
    expect(suggestFor({ parts: ['벽'] }, '1층', [ph('a')])).toBeNull();
    expect(suggestFor({ parts: ['그 밖'] }, '1층', [ph('a')])).toBeNull();
    expect(suggestFor({ parts: ['균열·누수'] }, '1층', [ph('a', '3.1.1 x')])).toBeNull();
    expect(suggestFor({ parts: ['균열·누수'] }, '1층', [])).toBeNull();
  });
  it('나중에 올라온 사진은 다시 여쭌다', () => {
    expect(suggestFor({ parts: ['균열·누수', '벽'] }, '1층', [ph('a', '3.4.5 구조부재육안점검'), ph('late')])!.photoIds).toEqual(['late']);
  });
});
