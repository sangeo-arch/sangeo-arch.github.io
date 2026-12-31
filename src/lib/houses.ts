/**
 * 휴대폰 첫 화면의 집 목록(2026-12-21 사장님 「검색과 집 리스트, 집 등록은 대시보드에서만」) — 이 휴대폰에 있는 점검과 서버의 점검을 한 줄로.
 * 화면과 무관한 순수 함수.
 */
import type { ProjectListItem } from '../shared/sync-model';
import { norm } from './classify';
import type { Project } from './types';

export interface House<L extends { project: Project } = { project: Project }> {
  id: string;
  name: string;
  date: string;
  address: string;
  /** 이 휴대폰에 있는 것(도면을 받아 둠). 없으면 누를 때 받는다 */
  local?: L;
}

/** 점검일이 늦은 것부터. 납품을 마친 집은 이 휴대폰에 남아 있을 때만(지난 고객 집이 목록을 채우지 않게) */
export function joinHouses<L extends { project: Project }>(local: readonly L[], server: readonly ProjectListItem[]): House<L>[] {
  const byId = new Map(server.map((s) => [s.id, s]));
  const here = new Set(local.map((l) => l.project.id));
  const out: House<L>[] = local.map((l) => {
    const { project: p } = l;
    const s = byId.get(p.id);
    // 사무실에서 등록해 받은 집은 사무실이 고친 이름·점검일로 보인다
    const from = p.pulledAt && s ? s : p;
    return { id: p.id, name: from.name, date: from.date, address: s?.address ?? '', local: l };
  });
  for (const s of server) if (!here.has(s.id) && s.stage !== 'delivered') out.push({ id: s.id, name: s.name, date: s.date, address: s.address ?? '' });
  return out.sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name, 'ko') || a.id.localeCompare(b.id));
}

/** 건물 이름·주소로 찾기(띄어쓰기·대소문자 상관없이) */
export function searchHouses<H extends Pick<House, 'name' | 'address'>>(list: readonly H[], q: string): H[] {
  const k = norm(q);
  return k ? list.filter((h) => norm(`${h.name} ${h.address}`).includes(k)) : [...list];
}

const SHORT: [RegExp, string][] = [
  [/^서울특별시/, '서울'],
  [/^(부산|대구|인천|광주|대전|울산)광역시/, '$1'],
  [/^세종특별자치시/, '세종'],
  [/^(경기|제주|강원)(특별자치)?도/, '$1'],
];
/** 휴대폰 한 줄에 들어가게 시·도 이름만 줄인다(「서울특별시 중구 …」 → 「서울 중구 …」) */
export function shortAddress(address: string): string {
  const a = address.trim();
  for (const [re, to] of SHORT) if (re.test(a)) return a.replace(re, to);
  return a;
}

/** 오늘 찍던 집을 맨 위로(나머지 차례는 그대로) */
export const resumeFirst = <H>(list: readonly H[], working: (h: H) => boolean): H[] => [...list.filter(working), ...list.filter((h) => !working(h))];
