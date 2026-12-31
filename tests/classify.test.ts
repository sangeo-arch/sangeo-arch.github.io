import { describe, expect, it } from 'vitest';
import { EMPTY_FILTER, NO_ADDRESS, NO_DATE, NO_USE, applyFilter, countWithout, facet, filterQuery, isFiltered, parseFilter, regionOf, yearOf, monthOf, type DashFilter } from '../src/lib/classify';
import type { ProjectListItem } from '../src/shared/sync-model';

const item = (id: string, o: Partial<ProjectListItem> = {}): ProjectListItem => ({ id, name: `예시빌딩 ${id}`, date: '2026-12-09', stage: 'inspect', photos: 0, photosUp: 0, files: 0, filesUp: 0, updatedAt: 0, ...o });
const F = (o: Partial<DashFilter> = {}): DashFilter => ({ ...EMPTY_FILTER, ...o });

describe('대시보드 분류: 저절로 나뉘는 값', () => {
  it('지역 = 주소의 시·도 + 시·군·구(줄임말·옛 이름·우편번호 정리)', () => {
    expect(regionOf('서울특별시 중구 예시로 1')).toBe('서울특별시 중구');
    expect(regionOf('  서울 중구 예시로 1')).toBe('서울특별시 중구');
    expect(regionOf('(04524) 서울특별시 중구 예시로 1')).toBe('서울특별시 중구');
    expect(regionOf('경기도 성남시 분당구 예시로 2')).toBe('경기도 성남시');
    expect(regionOf('경기 양평군 예시면 3')).toBe('경기도 양평군');
    expect(regionOf('강원도 춘천시 예시길 4')).toBe('강원특별자치도 춘천시');
    expect(regionOf('세종특별자치시 예시대로 5')).toBe('세종특별자치시');
    expect(regionOf('부산광역시 예시로 6')).toBe('부산광역시');
    expect(regionOf('')).toBe(NO_ADDRESS);
    expect(regionOf(undefined)).toBe(NO_ADDRESS);
  });

  it('연도·월은 점검일에서, 날짜가 없으면 「날짜 없음」', () => {
    expect(yearOf('2025-03-04')).toBe('2025');
    expect(monthOf('2025-03-04')).toBe('03');
    expect(yearOf('')).toBe(NO_DATE);
    expect(monthOf('')).toBe('');
  });

  it('주소 거르기 값은 모르는 것을 버리고, 다시 글자로 만들면 같은 순서', () => {
    const f = parseFilter(new URLSearchParams('use=%EC%97%85%EB%AC%B4%EC%8B%9C%EC%84%A4&stage=report&month=13&year=2026&zzz=1&q=%20%ED%95%9C%EB%B9%9B%20'));
    expect(f).toEqual({ q: '한빛', stage: 'report', year: '2026', month: '', region: '', use: '업무시설' });
    expect(filterQuery(f)).toBe('stage=report&year=2026&use=%EC%97%85%EB%AC%B4%EC%8B%9C%EC%84%A4&q=%ED%95%9C%EB%B9%9B');
    expect(parseFilter(new URLSearchParams(filterQuery(f)))).toEqual(f);
    expect(parseFilter(new URLSearchParams('stage=점검 중')).stage).toBe('');
    expect(isFiltered(EMPTY_FILTER)).toBe(false);
    expect(isFiltered(F({ region: NO_ADDRESS }))).toBe(true);
  });
});

describe('대시보드 분류: 거르기·건수', () => {
  const list: ProjectListItem[] = [
    item('a', { date: '2026-12-01', stage: 'inspect', address: '서울특별시 중구 예시로 1', use: '업무시설' }),
    item('b', { date: '2026-11-02', stage: 'report', address: '서울특별시 중구 예시로 2', use: '업무시설' }),
    item('c', { date: '2025-03-03', stage: 'delivered', address: '부산광역시 해운대구 예시로 3', use: '공동주택' }),
    item('d', { date: '2026-12-04', stage: 'delivered', address: '서울특별시 강남구 예시로 4' }),
    item('e', { date: '', stage: 'inspect', name: '한빛빌딩' }),
  ];

  it('겹쳐 거르고, 점검일 최근 순', () => {
    expect(applyFilter(list, EMPTY_FILTER).map((p) => p.id)).toEqual(['d', 'a', 'b', 'c', 'e']);
    expect(applyFilter(list, F({ year: '2026' })).map((p) => p.id)).toEqual(['d', 'a', 'b']);
    expect(applyFilter(list, F({ year: '2026', month: '12' })).map((p) => p.id)).toEqual(['d', 'a']);
    expect(applyFilter(list, F({ region: '서울특별시 중구', stage: 'report' })).map((p) => p.id)).toEqual(['b']);
    expect(applyFilter(list, F({ use: NO_USE })).map((p) => p.id)).toEqual(['d', 'e']);
    expect(applyFilter(list, F({ region: NO_ADDRESS })).map((p) => p.id)).toEqual(['e']);
    expect(applyFilter(list, F({ year: NO_DATE })).map((p) => p.id)).toEqual(['e']);
    expect(applyFilter(list, F({ q: '한빛' })).map((p) => p.id)).toEqual(['e']);
    expect(applyFilter(list, F({ q: '해운대' })).map((p) => p.id)).toEqual(['c']);
    expect(applyFilter(list, F({ q: '부산 해운대' })).map((p) => p.id)).toEqual(['c']);
  });

  it('칸마다 건수는 그 칸만 빼고 나머지 거르기를 적용해 센다', () => {
    const f = F({ region: '서울특별시 중구' });
    expect(facet(list, f, 'stage')).toEqual([
      { value: 'inspect', label: '점검 중', count: 1 },
      { value: 'report', label: '보고서 작성', count: 1 },
      { value: 'delivered', label: '납품 완료', count: 0 },
    ]);
    expect(countWithout(list, F({ region: '서울특별시 중구', stage: 'delivered' }), 'stage')).toBe(2);
    // 지역 칸은 지역 거르기를 빼고 센다(다른 지역으로 바꾸면 몇 건인지), 「주소 없음」은 맨 뒤
    expect(facet(list, f, 'region').map((o) => `${o.label}:${o.count}`)).toEqual(['부산광역시 해운대구:1', '서울특별시 강남구:1', '서울특별시 중구:2', '주소 없음:1']);
    expect(facet(list, EMPTY_FILTER, 'year').map((o) => `${o.label}:${o.count}`)).toEqual(['2026년:3', '2025년:1', '날짜 없음:1']);
    expect(facet(list, F({ year: '2026' }), 'month').map((o) => `${o.label}:${o.count}`)).toEqual(['11월:1', '12월:2']);
    expect(facet(list, EMPTY_FILTER, 'use').map((o) => `${o.label}:${o.count}`)).toEqual(['공동주택:1', '업무시설:2', '용도 없음:2']);
    // 고른 값이 다른 거르기 때문에 0건이어도 보인다(풀 수 있게)
    expect(facet(list, F({ use: '공동주택', year: '2026' }), 'use').find((o) => o.value === '공동주택')?.count).toBe(0);
  });

  it('월을 고른 채 연도 칸 건수는 월을 빼고 센다(연도를 바꾸면 월이 풀리므로), 연도 없는 월은 버린다', () => {
    // 2026년 12월을 고른 상태: 「2025년」은 1건(2025년 전체), 월 때문에 0건이 되지 않음
    const f = F({ year: '2026', month: '12' });
    expect(facet(list, f, 'year').map((o) => `${o.label}:${o.count}`)).toEqual(['2026년:3', '2025년:1', '날짜 없음:1']);
    expect(applyFilter(list, { ...f, year: '2025', month: '' }).length).toBe(1);
    // 월 칸이 안 보이는데 거르기만 남는 일이 없게
    expect(parseFilter(new URLSearchParams('month=03')).month).toBe('');
    expect(parseFilter(new URLSearchParams(`year=${encodeURIComponent(NO_DATE)}&month=03`)).month).toBe('');
    expect(parseFilter(new URLSearchParams('year=2026&month=03')).month).toBe('03');
    // 옛 6자리 우편번호도 뺀다
    expect(regionOf('100-101 서울특별시 중구 예시로 1')).toBe('서울특별시 중구');
  });

  it('진행 상태 칸이 없는 줄(새 칸을 모르는 서버)은 「점검 중」으로 센다', () => {
    const old = [item('x'), item('y', { stage: 'report' })].map((p, i) => (i === 0 ? ({ ...p, stage: undefined } as unknown as ProjectListItem) : p));
    expect(facet(old, EMPTY_FILTER, 'stage').map((o) => o.count)).toEqual([1, 1, 0]);
    expect(applyFilter(old, F({ stage: 'inspect' })).map((p) => p.id)).toEqual(['x']);
  });
});
