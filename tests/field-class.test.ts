/** 현장 분류 8가지(2026-12-16) */
import { describe, expect, it } from 'vitest';
import { DOC_CODES, FIELD_CLASSES, classOf, partsText, pickClass, setMeasure, suggestCodes, toggleDetail } from '../src/lib/fieldClass';
import { fileLocation, locationLabel, recordText } from '../src/lib/record';
import { seumteoCaption } from '../src/lib/seumteo';
import { SEUMTEO_ITEMS, TEXT_MAX } from '../src/shared/sync-model';

describe('분류 → 세움터 항목', () => {
  it('47개가 빠짐도 겹침도 없이 들어 있다', () => {
    const all = [...FIELD_CLASSES.flatMap((c) => c.codes), ...DOC_CODES];
    expect(all.length).toBe(47);
    expect(new Set(all).size).toBe(47);
    expect([...all].sort()).toEqual(SEUMTEO_ITEMS.map((i) => i.code).sort());
  });
  it('낱말로 좁힌 항목은 모두 그 분류의 항목이고, 낱말은 화면에 있는 것이다', () => {
    for (const c of FIELD_CLASSES)
      for (const [w, codes] of Object.entries(c.byDetail ?? {})) {
        expect(c.details).toContain(w);
        for (const code of codes) expect(c.codes).toContain(code);
      }
  });
  it('덧붙이거나 좁히기', () => {
    const s = (parts: string[], floor = '8층', place = '') => suggestCodes({ parts, place }, floor);
    expect(s([])).toEqual([]);
    expect(s(['벽'])).toEqual([]);
    expect(s(['균열·누수'])).toEqual(['3.4.3', '3.4.5', '3.4.7']);
    expect(s(['균열·누수', '배관'])).toEqual(['3.2.1', '3.2.2', '3.4.3', '3.4.5', '3.4.7']);
    expect(s(['균열·누수'], '외부')).toEqual(['3.4.1', '3.4.2', '3.4.3', '3.4.5', '3.4.7']);
    expect(s(['방화문·관통부', '계단 방화문'])).toEqual(['3.5.1', '3.5.4', '3.5.7']);
    expect(s(['방화문·관통부'], '지하2층')).toEqual(['3.5.4', '3.5.7', '3.5.10']);
    expect(s(['피난·적치물'], '1층', '외부')).toEqual(['3.1.3', '3.1.4', '3.1.8', '3.5.1', '3.5.2', '3.5.3', '3.5.10']);
    expect(s(['증축·변경', '쓰임만 바뀜'])).toEqual(['3.4.8']);
    expect(s(['증축·변경', '옆으로 늘림', '쓰임만 바뀜']).length).toBe(6);
    expect(s(['설비', '급수', '승강기'])).toEqual(['3.2.1', '3.2.9']);
    expect(s(['설비']).length).toBe(10);
    expect(s(['그 밖'])).toEqual([]);
  });
});

describe('분류 고르기', () => {
  it('하나만 고르고, 같은 것을 다시 누르면 빠진다', () => {
    const a = pickClass({ parts: [], measures: [] }, '균열·누수');
    expect(a.parts).toEqual(['균열·누수']);
    expect(pickClass(a, '설비').parts).toEqual(['설비']);
    expect(pickClass(a, '균열·누수').parts).toEqual([]);
  });
  it('바꾸면 앞 분류의 낱말과 단추로 고른 값은 빠지고, 직접 적은 값과 같이 쓰는 낱말은 남는다', () => {
    const p = {
      parts: ['균열·누수', '벽', '계단'],
      measures: [{ name: '균열폭', value: '0.5mm 이상', unit: '' }, { name: '누수', value: '자국만', unit: '' }, { name: '높이', value: '2.1', unit: 'm' }],
    };
    expect(pickClass(p, '피난·적치물')).toEqual({ parts: ['피난·적치물', '계단'], measures: [{ name: '높이', value: '2.1', unit: 'm' }] });
    const typed = { parts: ['균열·누수'], measures: [{ name: '균열폭', value: '0.4', unit: 'mm' }] };
    expect(pickClass(typed, '설비').measures).toEqual(typed.measures);
  });
  it('예전 부위만 있는 기록에 분류를 붙여도 부위가 남는다. 「설비」는 분류로 본다', () => {
    expect(pickClass({ parts: ['벽', '기타'] }, '균열·누수').parts).toEqual(['균열·누수', '벽', '기타']);
    expect(classOf({ parts: ['벽', '설비'] })?.name).toBe('설비');
    expect(classOf({ parts: ['창호'] })).toBeNull();
  });
  it('이어지는 낱말은 화면 순서대로, 같은 이름의 값은 하나만', () => {
    expect(toggleDetail({ parts: ['균열·누수', '벽'] }, '보')).toEqual(['균열·누수', '보', '벽']);
    expect(toggleDetail({ parts: ['균열·누수', '보', '벽'] }, '보')).toEqual(['균열·누수', '벽']);
    // 서버 한도(10개)를 넘게 고르지 않는다
    const ten = ['균열·누수', '벽', '기타', '창호', 'a', 'b', 'c', 'd', 'e', 'f'];
    expect(toggleDetail({ parts: ten }, '보')).toEqual(ten);
    const ms = setMeasure({ measures: setMeasure({}, '균열폭', '0.3mm 미만') }, '균열폭', '0.5mm 이상');
    expect(ms).toEqual([{ name: '균열폭', value: '0.5mm 이상', unit: '' }]);
    expect(setMeasure({ measures: ms }, '균열폭', '')).toEqual([]);
  });
  it('서버가 받는 길이를 넘지 않는다(넘으면 서버가 잘라 기록이 남은 채로 된다)', () => {
    for (const c of FIELD_CLASSES) {
      const words = [c.name, ...c.details];
      for (const w of words) expect(Array.from(w).length).toBeLessThanOrEqual(TEXT_MAX.partName);
      expect(words.length).toBeLessThanOrEqual(TEXT_MAX.parts);
      for (const ch of c.choices ?? []) for (const o of ch.options) expect(o.length).toBeLessThanOrEqual(TEXT_MAX.measureValue);
    }
  });
});

describe('글로 보이기', () => {
  it('화면·파일 이름·사진 설명', () => {
    const pin = { location: '기계실', parts: ['균열·누수', '벽'], place: '지하', measures: [{ name: '균열폭', value: '0.3~0.5mm', unit: '' }], method: undefined, memo: '', reason: '' };
    expect(partsText(pin.parts)).toBe('벽 균열·누수');
    expect(locationLabel(pin)).toBe('기계실 (벽 균열·누수)');
    expect(fileLocation(pin)).toBe('기계실_벽 균열·누수');
    expect(seumteoCaption(pin, '지하1층')).toBe('기계실 벽 균열·누수 현황(위치: 지하)(균열폭: 0.3~0.5mm)');
    expect(recordText(pin)).toContain('균열폭: 0.3~0.5mm');
    expect(partsText(['방화문·관통부', '계단 방화문'])).toBe('계단 방화문');
    expect(partsText(['방화문·관통부'])).toBe('방화문·관통부');
    expect(partsText(['벽', '천정'])).toBe('벽·천정');
  });
});
