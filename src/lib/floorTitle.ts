/**
 * 도면 제목에서 층 이름 찾기(2026-12-16). 화면과 무관한 순수 함수.
 * 「○층 평면도」라고 적힌 줄만 믿는다 — 「5층에 한함」 같은 메모를 층 이름으로 잘못 쓰지 않게.
 * 한 장에서 서로 다른 층이 나오면 짐작하지 않고 비워 둔다(사람이 확인).
 */

// 앞에 모르는 한글이 붙은 숫자는 버린다: 「지하1층」이 「하1층」이나 「지히1층」으로 읽혔을 때 「1층」이 되지 않게
const BASEMENT = /지하(\d{1,2})층/;
const RANGE = /(지하)?(\d{1,2})(?:층)?[~∼〜～\-–](지하)?(\d{1,2})층/;
const ABOVE = /(?:^|지상|조사|및|겸|[^가-힣0-9.,])(\d{1,2})층/;
const PENTHOUSE = /옥탑(?:층|(\d)층)?/;

function floorInLine(raw: string): string | null {
  // 글자 읽기는 낱말 사이가 벌어지거나 밑줄이 섞인다
  const s = raw.replace(/[\s_]+/g, '');
  const at = s.indexOf('평면도');
  const en = /(?:^|[^A-Z0-9])(B?\d{1,2})(?:F|ST|ND|RD|TH)?\.?FLOORPLAN/i.exec(s);
  if (at < 0) {
    if (!en) return null;
    const n = Number(en[1].replace(/^B/i, ''));
    return /^B/i.test(en[1]) ? `지하${n}층` : `${n}층`;
  }
  // 제목에서 층 이름은 「평면도」 바로 앞에 있다. 멀리 떨어진 앞 글자는 다른 메모일 수 있다
  const head = s.slice(Math.max(0, at - 24), at);
  const range = RANGE.exec(head);
  if (range) {
    const a = Number(range[2]);
    const b = Number(range[4]);
    if (a !== b) return range[1] || range[3] ? `지하${a}~${range[3] || !range[1] ? '지하' : ''}${b}층` : `${a}~${b}층`;
  }
  // 「1층, 2층 평면도」처럼 두 층을 함께 적은 제목은 정하지 않는다
  const all = head.match(/\d{1,2}층/g) ?? [];
  if (new Set(all).size > 1) return null;
  let m = PENTHOUSE.exec(head);
  if (m) return m[1] ? `옥탑${Number(m[1])}층` : '옥탑층';
  if (/옥상/.test(head)) return '옥상';
  if (/지붕/.test(head)) return '지붕';
  m = BASEMENT.exec(head);
  if (m) return `지하${Number(m[1])}층`;
  m = ABOVE.exec(head);
  if (m && Number(m[1]) > 0) return `${Number(m[1])}층`;
  m = /(?:^|[^A-Z0-9])(B?)(\d{1,2})F?$/i.exec(head);
  if (m && (m[1] || /F$/i.test(head)) && Number(m[2]) > 0) return m[1] ? `지하${Number(m[2])}층` : `${Number(m[2])}층`;
  return null;
}

/** 도면 한 장에서 읽은 줄들에 나온 층 이름(겹치면 하나로). 하나일 때만 믿는다 */
export function floorsInLines(lines: readonly string[]): string[] {
  return [...new Set(lines.map(floorInLine).filter((f): f is string => !!f))];
}
/** 층 이름 하나. 못 찾았거나 서로 다르면 null */
export function floorFromLines(lines: readonly string[]): string | null {
  const found = floorsInLines(lines);
  return found.length === 1 ? found[0] : null;
}

/** 같은 이름이 있으면 「1층 (2)」 — 어느 도면인지 목록에서 구분되게 */
export function uniqueName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name;
  for (let k = 2; ; k++) if (!taken.has(`${name} (${k})`)) return `${name} (${k})`;
}

/** 아직 층 이름을 못 정한 도면(PDF 쪽 이름 그대로) */
export const needsFloorName = (name: string): boolean => /\d+쪽(?: \(\d+\))?$/.test(name);
