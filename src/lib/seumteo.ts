/**
 * 세움터 순서로 받기(P3): 자동 설명 한 줄 · 받을 파일 이름 · 47개 항목 순서로 묶기. 화면과 무관한 순수 함수.
 * 설명 = `{위치 이름} 현황` + `(위치: {낱말})` + `({잰 값})` + (소유자 제공이면) `(건축물소유자제공자료)`.
 * 고칠 땐 복사해서 세움터에서 고친다(앱에서 설명을 고치는 기능은 1차에 없음).
 */
import { SEUMTEO_ITEMS, tagOf, type SeumteoItem } from '../shared/sync-model';
import { partsText } from './fieldClass';
import { extFromMime } from './naming';
import { filledMeasures, formatMeasure } from './record';
import type { Pin } from './types';

export function seumteoCaption(pin: Pick<Pin, 'location' | 'parts' | 'place' | 'measures' | 'method'>, sheetName: string): string {
  // 위치 이름 + 부위(「남자 화장실 천정·벽」), 둘 다 없으면 층 이름
  const parts = partsText(pin.parts);
  const where = [pin.location.trim(), parts].filter(Boolean).join(' ') || sheetName.trim() || '기록';
  let s = `${where} 현황`;
  if (pin.place?.trim()) s += `(위치: ${pin.place.trim()})`;
  const ms = filledMeasures(pin);
  if (ms.length) s += `(${ms.map(formatMeasure).join(', ')})`;
  if (pin.method === 'owner') s += '(건축물소유자제공자료)';
  return s;
}

/**
 * 사무실에서 올린 자료 한 쪽의 설명(2026-12-11 사장님 「권장 진행」): 서류는 제목만(「정화조 청소 영수증」),
 * 소유자 제공 사진은 현장 사진과 같은 규칙 `{제목} 현황(건축물소유자제공자료)`.
 */
export function docCaption(doc: { title: string; method: 'document' | 'owner' }): string {
  if (doc.method === 'document') return doc.title.trim() || '자료';
  return seumteoCaption({ location: doc.title, parts: [], place: '', measures: [], method: doc.method }, '');
}

// 윈도우 파일 이름에 못 쓰는 글자(쌍점은 빈칸으로 먼저 바꾼다)
const FORBIDDEN = /[\\/*?"<>|\u0000-\u001f\u007f]/g;

/** 받을 파일 이름: `3.2.1 집수정 현황(위치 지하) -1.jpg` — `-1, -2` 는 항목마다 1부터 */
export function seumteoFileName(code: string, caption: string, n: number, ext: string): string {
  const body = `${code} ${caption}`.normalize('NFC').replace(/\s*:\s*/g, ' ').replace(FORBIDDEN, '').replace(/\s+/g, ' ').trim();
  const cut = Array.from(body).slice(0, 120).join('').replace(/[. ]+$/, '');
  return `${cut} -${n}.${ext}`;
}

export function photoExt(p: { mime: string; origName: string }): string {
  return extFromMime(p.mime, p.origName);
}

export interface SeumteoGroup<P> {
  item: SeumteoItem;
  tag: string;
  photos: P[];
}

/** 3.1.1 → 3.5.10 순서로, 사진이 있는 항목만. 사진 순서는 넘겨준 순서(서버가 찍은 순서로 줌) 그대로 */
export function groupBySeumteo<P extends { tags: string[] }>(photos: P[]): SeumteoGroup<P>[] {
  return SEUMTEO_ITEMS.map((item) => {
    const tag = tagOf(item);
    return { item, tag, photos: photos.filter((p) => p.tags.includes(tag)) };
  }).filter((g) => g.photos.length > 0);
}
