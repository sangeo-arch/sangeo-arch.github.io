/**
 * 「지난 점검」 자료(2026-12-14 사장님 「이전 진단 내역을 휴대폰에서도」 → 「앱에 바로 반영」).
 * 사무실 화면 「서류·사진 올리기」로 올린 자료 중 **제목이 「지난 점검 <세움터 번호> …」**인 것(예 「지난 점검 3.1.1 대지의 조경」)은
 * - 휴대폰 「지난번 지적」에서 같은 번호 항목 아래 「지난 점검 사진 보기」로 보인다(지난 보고서의 의견·위치·현황사진을 한 장에 담은 그림)
 * - 올해 사진이 아니므로 「세움터 순서로 받기」에는 넣지 않는다(항목을 붙여도)
 * 서버는 그대로(제목 규칙만). 화면과 무관한 순수 함수.
 */

/** 띄어쓰기를 빼고 본 머리말 — 「지난점검」·「지난 점검」 둘 다 */
const HEAD = '지난점검';

/** 「지난 점검」 자료인가(번호가 없어도 — 세움터 순서로 받기에서는 뺀다) */
export function isPriorDoc(title: string): boolean {
  return title.normalize('NFC').replace(/\s+/g, '').startsWith(HEAD);
}

/** 「지난 점검 3.1.1 대지의 조경」 → 「3.1.1」. 지난 점검 자료가 아니거나 번호가 없으면 null */
export function priorDocCode(title: string): string | null {
  if (!isPriorDoc(title)) return null;
  const m = title.normalize('NFC').match(/(?:^|[\s_·:(])(\d{1,2}\.\d{1,2}\.\d{1,2})(?=$|[\s_·:)])/);
  return m ? m[1] : null;
}

/** 지난번 지적 한 줄의 세움터 번호들(꼬리표 「3.1.1 대지의 조경」 → 「3.1.1」) */
export function priorItemCodes(item: { tags: readonly string[] }): string[] {
  return [...new Set(item.tags.map((t) => t.trim().split(/\s+/)[0]).filter(Boolean))];
}
