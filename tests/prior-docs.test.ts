import { describe, expect, it } from 'vitest';
import { isPriorDoc, priorDocCode, priorItemCodes } from '../src/lib/priorDocs';

describe('지난 점검 자료 제목 규칙', () => {
  it('「지난 점검 <번호> …」에서 번호를 찾는다', () => {
    expect(priorDocCode('지난 점검 3.1.1 대지의 조경')).toBe('3.1.1');
    expect(priorDocCode('지난점검 3.5.10 지하층')).toBe('3.5.10');
    expect(priorDocCode('지난 점검 3.2.2')).toBe('3.2.2');
    expect(priorDocCode('  지난  점검   3.4.5 구조부재 육안점검 ')).toBe('3.4.5');
    expect(priorDocCode('지난 점검(3.1.2) 옥상')).toBe('3.1.2');
  });
  it('지난 점검 자료가 아니면 null', () => {
    expect(priorDocCode('정화조 청소 영수증 3.2.2')).toBeNull();
    expect(priorDocCode('3.1.1 지난 점검')).toBeNull();
    expect(isPriorDoc('정화조 청소 영수증')).toBe(false);
  });
  it('번호가 없거나 날짜 같은 숫자는 번호로 보지 않는다', () => {
    expect(isPriorDoc('지난 점검 사진')).toBe(true);
    expect(priorDocCode('지난 점검 사진')).toBeNull();
    expect(priorDocCode('지난 점검 2024.02.15 보고서')).toBeNull();
    expect(priorDocCode('지난 점검 3.1.1.2')).toBeNull();
  });
  it('지난번 지적 줄의 번호', () => {
    expect(priorItemCodes({ tags: ['3.1.1 대지의 조경', '3.1.8 대지안의 공지'] })).toEqual(['3.1.1', '3.1.8']);
    expect(priorItemCodes({ tags: [] })).toEqual([]);
  });
});
