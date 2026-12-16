/**
 * 새 점검을 만들 때 비슷한 점검 찾기(2026-12-16) — 한 건물이 점검 여러 개로 나뉘지 않게.
 * 앱은 여쭙기만 하고, 만들지 말지는 사람이 정한다. 화면과 무관한 순수 함수.
 */
const NEAR_DAYS = 30;

/** 비교할 이름: 빈칸·기호·점검 날짜·「정기점검」 같은 말을 뺀다 */
export function nameKey(name: string): string {
  return name
    .normalize('NFC')
    .toLowerCase()
    .replace(/(?:정기|긴급|소규모|해체|유지관리)?\s*점검(?:표|보고서)?/g, '')
    .replace(/\d{6,8}/g, '')
    .replace(/[^0-9a-z가-힣]/g, '');
}

const pairs = (s: string): string[] => Array.from({ length: Math.max(0, s.length - 1) }, (_, i) => s.slice(i, i + 2));

export function similarName(a: string, b: string): boolean {
  const x = nameKey(a);
  const y = nameKey(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (short.length >= 2 && long.includes(short)) return true;
  // 두 글자씩 겹치는 정도(한두 글자 잘못 적은 이름)
  const rest = pairs(y);
  let hit = 0;
  for (const p of pairs(x)) {
    const i = rest.indexOf(p);
    if (i >= 0) {
      hit += 1;
      rest.splice(i, 1);
    }
  }
  return (2 * hit) / (x.length - 1 + (y.length - 1) || 1) >= 0.6;
}

const dayOf = (iso: string): number => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;

/**
 * 같은 점검일 수 있는 것: 이름이 비슷하고 점검일이 한 달 안이거나, 점검일이 같은 것.
 * (같은 건물이라도 지난해 점검은 다른 점검이다) 이름이 비슷한 것부터, 그다음 가까운 날짜부터.
 * named = 이름이 비슷함. 아니면 점검일만 같은 것이라 화면에서 따로 보여 준다(다른 건물일 수 있음).
 */
export function findSimilar<T extends { name: string; date: string }>(list: readonly T[], name: string, date: string): (T & { named: boolean })[] {
  const day = dayOf(date);
  return list
    .map((p) => ({ p, named: similarName(p.name, name), gap: Math.abs(dayOf(p.date) - day) }))
    .filter((x) => (x.named && !(x.gap > NEAR_DAYS)) || x.gap === 0)
    .sort((a, b) => Number(b.named) - Number(a.named) || (a.gap || 0) - (b.gap || 0))
    .slice(0, 5)
    .map((x) => ({ ...x.p, named: x.named }));
}
