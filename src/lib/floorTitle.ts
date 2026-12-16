/**
 * 도면 제목에서 층 이름 찾기(2026-12-16). 화면과 무관한 순수 함수.
 * 「○층 평면도」라고 적힌 줄만 믿는다 — 「5층에 한함」 같은 메모를 층 이름으로 잘못 쓰지 않게.
 * 한 장에서 서로 다른 층이 나오면 짐작하지 않고 비워 둔다(사람이 확인). 틀린 이름이 빈 이름보다 나쁘다.
 */

const RANGE = /(지하)?(\d{1,2})(?:층)?[~∼〜～\-–](지하)?(\d{1,2})층/;
const PENTHOUSE = /옥탑(?:층|(\d)층)?/;
/** 층 하나: 지하1층 · 1층 · 3F · B2F · (목록이나 끝의) B1 */
const FLOOR = /(지하|지상|B)?(\d{1,2})(?:층|FL?(?![A-Z]))|B(\d{1,2})(?=$|[,·ㆍ・/&+])/gi;
/** 이름을 정할 수 없는 층이 함께 적혀 있음 */
const UNKNOWN = '?';

/**
 * 층 숫자 바로 앞 글자를 본다.
 * bad = 앞 글자가 잘렸거나 잘못 읽힌 것(「지히1층」·「지하-1층」·「101층」) · list = 앞에 다른 숫자가 더 있음(「지하1·2층」)
 */
function before(head: string): 'ok' | 'bad' | 'list' {
  if (!head || /(?:지상|조사|및|겸)$/.test(head)) return 'ok';
  if (/(?:^|\D)\d{1,2}[^가-힣0-9A-Z]{1,2}$/i.test(head)) return 'list';
  if (/[가-힣0-9A-Z.,]$/i.test(head) || /[지하B][^가-힣0-9A-Z]{1,2}$/i.test(head)) return 'bad';
  return 'ok';
}

/** 제목 하나(「평면도」 앞 글자)에 적힌 층들. 하나면 그 이름, 여럿이거나 일부를 못 읽었으면 둘 이상 */
function floorsInTitle(title: string): string[] {
  const found = new Set<string>();
  let unsure = false;
  let head = title;
  /** 찾은 자리를 지워 뒤에서 또 세지 않게 */
  const cut = (m: RegExpExecArray) => (head = `${head.slice(0, m.index)}|${head.slice(m.index + m[0].length)}`);

  const range = RANGE.exec(head);
  if (range && before(head.slice(0, range.index)) === 'ok') {
    const a = Number(range[2]);
    const b = Number(range[4]);
    const under = !!(range[1] || range[3]);
    if (a > 0 && b > 0 && (under ? a !== b : a < b)) {
      found.add(under ? `지하${a}~${range[3] || !range[1] ? '지하' : ''}${b}층` : `${a}~${b}층`);
      cut(range);
    }
  }
  const top = PENTHOUSE.exec(head);
  if (top) {
    found.add(top[1] ? `옥탑${Number(top[1])}층` : '옥탑층');
    cut(top);
  }
  if (/옥상/.test(head)) found.add('옥상');
  else if (/지붕/.test(head)) found.add('지붕');

  for (const m of head.matchAll(FLOOR)) {
    const n = Number(m[2] ?? m[3]);
    const under = m[3] !== undefined || /^(?:지하|B)$/i.test(m[1] ?? '');
    const front = head.slice(0, m.index);
    const was = under && /^B/i.test(m[0]) && /[A-Z]$/i.test(front) ? 'bad' : before(front);
    // 「지하」는 앞에 다른 한글이 붙어도 뜻이 같다(「현황지하1층」)
    const ok = was === 'ok' || (was === 'bad' && m[1] === '지하' && !/\d$/.test(front));
    if (was === 'list') unsure = true;
    if ((ok || was === 'list') && n > 0 && !(under && n > 9)) found.add(under ? `지하${n}층` : `${n}층`);
    else unsure = true;
  }
  // 읽은 층이 하나도 없으면 모르는 것으로(다른 줄에서 찾을 수 있게)
  if (unsure && found.size) found.add(UNKNOWN);
  return [...found];
}

function floorsInLine(raw: string): string[] {
  // 글자 읽기는 낱말 사이가 벌어지거나 밑줄이 섞인다. 숫자와 숫자 사이의 빈칸은 남겨 둔다(「A-101 1층」이 「1011층」이 되지 않게)
  const s = raw.replace(/_+/g, ' ').replace(/(\d)\s+(?=\d)/g, '$1|').replace(/\s+/g, '');
  if (!s.includes('평면도')) {
    const en = /(^|[^A-Z0-9])(B?\d{1,2})(?:F|ST|ND|RD|TH)?\.?FLOORPLAN/i.exec(s);
    if (!en) return [];
    const n = Number(en[2].replace(/^B/i, ''));
    const name = /^B/i.test(en[2]) ? `지하${n}층` : `${n}층`;
    const many = /\d{1,2}(?:F|ST|ND|RD|TH)?[^A-Z0-9]+$/i.test(s.slice(0, en.index + en[1].length));
    return many ? [name, UNKNOWN] : [name];
  }
  // 한 줄에 제목이 둘 이상일 수 있다(「2층 평면도   3층 평면도」) → 「평면도」마다 바로 앞 글자를 본다
  const out: string[] = [];
  let from = 0;
  for (let at = s.indexOf('평면도'); at >= 0; at = s.indexOf('평면도', from)) {
    // 멀리 떨어진 앞 글자는 다른 메모일 수 있다
    const start = Math.max(from, at - 24);
    let head = s.slice(start, at);
    if (start > from) head = head.replace(/^\d+/, '');
    else if (from) head = head.replace(/^[^가-힣0-9A-Z]+/i, '');
    out.push(...floorsInTitle(head));
    from = at + 3;
  }
  return out;
}

/** 도면 한 장에서 읽은 줄들에 나온 층 이름(겹치면 하나로). 하나일 때만 믿는다 */
export function floorsInLines(lines: readonly string[]): string[] {
  return [...new Set(lines.flatMap(floorsInLine))];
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
