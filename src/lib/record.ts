/** 기록 하나의 세움터용 정보(위치 낱말·확인 방법·잰 값)를 글로 만들기. 화면과 무관한 순수 함수. */
import { CHECK_METHODS, type CheckMethod, type Measure, type Pin } from './types';

/**
 * 세움터 점검현황의 「(위치: …)」 낱말 8개. 층 칸은 지금 층 이름이 「N층」이면 그 이름을 쓴다.
 * (지하 N층 → 「지하」, 옥상 → 「옥상」은 따로 있음)
 */
export function placeWords(sheetName: string, current?: string): string[] {
  const floor = floorOf(sheetName);
  const words = ['지하', '지상', ...(floor ? [floor] : []), '옥상', '외부', '내부', '계단실', '기타/개별'];
  // 지금 값이 목록에 없으면(층 이름이 바뀌었거나 다른 기기에서 온 값) 눌린 칸으로 보이게 덧붙인다
  if (current && !words.includes(current)) words.push(current);
  return words;
}

/** 층 이름에서 「N층」 부분(예: 「1층 2쪽」 → 「1층」). 지상 층이 아니면 null */
function floorOf(sheetName: string): string | null {
  const m = sheetName.match(/^(\d+)층/);
  return m ? `${Number(m[1])}층` : null;
}

/** 층 이름으로 처음 고를 만한 위치 낱말(없으면 빈 칸) */
export function defaultPlace(sheetName: string): string {
  if (/^지하/.test(sheetName)) return '지하';
  const floor = floorOf(sheetName);
  if (floor) return floor;
  if (sheetName === '옥상') return '옥상';
  if (sheetName === '외부') return '외부';
  return '';
}

/** 화면·표용 위치: 「남자 화장실 (천정·벽)」, 위치 이름이 없으면 「천정·벽」 */
export function locationLabel(p: Pick<Pin, 'location' | 'parts'>): string {
  const loc = p.location.trim();
  const parts = (p.parts ?? []).filter(Boolean).join('·');
  if (loc && parts) return `${loc} (${parts})`;
  return loc || parts;
}

/** 파일 이름용 위치: 「남자화장실_천정·벽」(빈칸은 파일 이름 만들 때 빠짐) */
export function fileLocation(p: Pick<Pin, 'location' | 'parts'>): string {
  return [p.location.trim(), (p.parts ?? []).filter(Boolean).join('·')].filter(Boolean).join('_');
}

export function methodLabel(m: CheckMethod | undefined): string {
  return CHECK_METHODS.find((x) => x.value === (m ?? 'direct'))?.label ?? '직접 확인';
}

export function formatMeasure(m: Measure): string {
  const v = m.value.trim();
  return `${m.name.trim() || '잰 값'}: ${v}${v && m.unit ? m.unit : ''}`;
}

/** 채운 잰 값만 */
export function filledMeasures(p: Pick<Pin, 'measures'>): Measure[] {
  return (p.measures ?? []).filter((m) => m.value.trim() !== '');
}

/**
 * 표·사진대지 「내용」 칸에 넣을 글: 메모 + 잰 값 + (직접 확인이 아니면) 확인 방법·사유 + 위치 낱말.
 * 예: "천장 얼룩\n균열폭: 0.3mm\n[멀리서 확인]\n(위치: 옥상)"
 */
export function recordText(p: Pick<Pin, 'memo' | 'measures' | 'method' | 'reason' | 'place'>): string {
  const lines: string[] = [];
  if (p.memo.trim()) lines.push(p.memo.trim());
  const ms = filledMeasures(p);
  if (ms.length) lines.push(ms.map(formatMeasure).join(', '));
  if (p.method && p.method !== 'direct') lines.push(`[${methodLabel(p.method)}]${p.reason?.trim() ? ` 사유: ${p.reason.trim()}` : ''}`);
  if (p.place?.trim()) lines.push(`(위치: ${p.place.trim()})`);
  return lines.join('\n');
}
