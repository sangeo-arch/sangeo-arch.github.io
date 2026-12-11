/**
 * 지난번 지적(2026-12-11) — 사무실 화면에서 여러 줄을 한꺼번에 붙여 넣을 때 줄마다 세움터 항목 번호를 찾아 나눈다.
 * 지난 보고서 PDF 를 자동으로 읽지는 않는다(사장님 결정) — 사람이 붙여 넣은 글만, 넣은 뒤 화면에서 고쳐 저장한다.
 */
import { SEUMTEO_ITEMS, TEXT_MAX, cleanLine, tagOf } from '../shared/sync-model';

const BY_CODE = new Map(SEUMTEO_ITEMS.map((i) => [i.code, tagOf(i)]));
// 줄 앞 글머리: -, •, ·, *, ①~⑳, 「1.」「1)」「(1)」 (「3.2.2」는 점 뒤에 빈칸이 없어 번호로 안 봄)
const BULLET = /^(?:[\s\-–—•·*▪◦○●□■◇◆→>]+|[①-⑳]\s*|\(?\d{1,3}[.)]\s+)+/;
const CODE = /(?<![\d.])(\d{1,2}\.\d{1,2}\.\d{1,2})(?![\d.])/g;

export interface PriorLine {
  tags: string[];
  text: string;
}

export function parsePriorLines(raw: string): PriorLine[] {
  const out: PriorLine[] = [];
  for (const line of raw.split(/\r?\n/)) {
    let s = line.replace(BULLET, '').trim();
    if (!s) continue;
    const tags: string[] = [];
    s = s.replace(CODE, (m, code: string) => {
      const tag = BY_CODE.get(code);
      if (!tag) return m;
      if (!tags.includes(tag) && tags.length < TEXT_MAX.priorTags) tags.push(tag);
      return ' ';
    });
    // 번호를 뺀 자리에 남은 쉼표·쌍점·괄호 정리
    const tidy = (t: string) => t.replace(/^[\s,:;·\-–—/|()[\]]+/, '').replace(/\(\s*\)|\[\s*\]/g, ' ');
    const kept = tidy(s);
    const text = cleanLine((tags.length && tidy(dropItemNames(kept, tags))) || kept, TEXT_MAX.priorText);
    if (text || tags.length) out.push({ tags, text });
  }
  return out;
}

/**
 * 「대지의 조경 / 대지 안의 공지: 1층 조경 훼손」처럼 항목 이름이 글에 남아 있으면 뺀다(항목은 따로 보이므로 두 번 안 보이게).
 * 찾은 항목의 이름과 맞는 꼬리표만 뺀다 — 「배수로 막힘 / 맨홀 녹」처럼 이름이 아닌 글은 그대로.
 */
function dropItemNames(text: string, tags: string[]): string {
  const names = tags.map((t) => t.slice(t.indexOf(' ') + 1).replace(/\s+/g, ''));
  const isName = (label: string) => {
    const n = label.replace(/\s+/g, '');
    return n.length >= 2 && names.some((x) => x.startsWith(n) || n.startsWith(x));
  };
  return text
    .split(/\s*\/\s*/)
    .map((chunk) => {
      const m = chunk.match(/^(.{1,24}?)\s*[:：\-–—]\s*(.+)$/);
      if (m && isName(m[1])) return m[2];
      return isName(chunk) ? '' : chunk;
    })
    .filter(Boolean)
    .join(' / ');
}

/** 오늘 날짜(이 PC 시각) YYYY-MM-DD */
export function todayYmd(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
