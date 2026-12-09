/**
 * 건축물대장 PDF(정부24·세움터에서 받은 것)에서 건물 정보 읽기.
 *
 * 건축물대장은 칸마다 왼쪽 위에 칸 이름(「대지위치」), 그 칸 오른쪽 아래에 값이 있다.
 * 그래서 「칸 이름 → 같은 줄 다음 칸 이름 전까지, 바로 아래 줄 높이」에 있는 글자를 값으로 읽는다.
 * 일반건축물대장(갑)·집합건축물대장(표제부)이 같은 칸 이름을 쓴다.
 *
 * 스캔한 PDF·사진은 글자가 없어 읽지 못한다 → 화면에서 직접 적는다. 읽은 값도 사람이 확인한 뒤 저장한다.
 */
import type { BuildingInfo } from '../shared/sync-model';

/** 글자 조각 하나(쪽 위에서 아래로 잰 위치, 단위 pt) */
export interface TextItem {
  s: string;
  x0: number;
  x1: number;
  /** 글자 기준선 높이(위에서부터) */
  y: number;
  /** 글자 크기 */
  h: number;
}

type Key = keyof BuildingInfo | 'lot';
const LABELS: { key: Key; is(n: string): boolean }[] = [
  { key: 'name', is: (n) => n === '명칭' },
  { key: 'address', is: (n) => n === '대지위치' },
  { key: 'lot', is: (n) => n === '지번' },
  { key: 'roadAddress', is: (n) => n === '도로명주소' },
  { key: 'siteArea', is: (n) => n === '대지면적' },
  { key: 'totalArea', is: (n) => n === '연면적' },
  { key: 'buildingArea', is: (n) => n === '건축면적' },
  { key: 'structure', is: (n) => n === '주구조' },
  { key: 'mainUse', is: (n) => n === '주용도' },
  { key: 'floors', is: (n) => n === '층수' },
  { key: 'height', is: (n) => n === '높이' },
  // 옆 칸 글자와 붙어 「개사용승인일」처럼 나오기도 한다
  { key: 'approvalDate', is: (n) => n.endsWith('사용승인일') },
  { key: 'uniqueNo', is: (n) => n === '고유번호' },
];

const normLabel = (s: string) => s.replace(/[\s※:：]/g, '');
const labelOf = (s: string) => LABELS.find((l) => l.is(normLabel(s)));

/** 같은 글자를 겹쳐 찍어 굵게 보이게 한 PDF — 같은 자리 같은 글자는 하나만 */
function dedupe(items: TextItem[]): TextItem[] {
  const seen = new Set<string>();
  const out: TextItem[] = [];
  for (const it of items) {
    const s = it.s.trim();
    if (!s) continue;
    const k = `${s}|${Math.round(it.x0 / 3)}|${Math.round(it.y / 3)}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ ...it, s });
  }
  return out;
}

/** 칸 이름 하나의 값 글자(없으면 '') */
function valueOf(label: TextItem, items: TextItem[]): string {
  const h = label.h || 8;
  const sameRow = (it: TextItem) => Math.abs(it.y - label.y) <= 0.35 * h;
  // 같은 줄에서 오른쪽에 있는 가장 가까운 글자(= 다음 칸 이름)까지가 이 칸
  let right = Infinity;
  for (const it of items) if (it !== label && sameRow(it) && it.x0 > label.x1 + 1) right = Math.min(right, it.x0);
  const vals = items.filter(
    (it) =>
      it !== label &&
      it.y > label.y + 0.35 * h &&
      it.y <= label.y + 2.2 * h &&
      it.x0 >= label.x0 - 0.5 * h &&
      it.x1 <= right + 0.5 * h &&
      !labelOf(it.s) &&
      !it.s.startsWith('※'),
  );
  vals.sort((a, b) => a.y - b.y || a.x0 - b.x0);
  return vals
    .map((v) => v.s)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const hasDigit = (s: string) => /\d/.test(s);

/** 칸마다 값 다듬기 — 빈 칸(단위만 있는 「㎡」「m」)은 '' */
export function tidy(key: Key, raw: string): string {
  const s = raw.replace(/\s+/g, ' ').trim();
  if (!s) return '';
  switch (key) {
    case 'siteArea':
    case 'totalArea':
    case 'buildingArea': {
      const m = s.match(/(\d[\d,]*(?:\.\d+)?)/);
      return m ? `${m[1]} ㎡` : '';
    }
    case 'height': {
      const m = s.match(/(\d[\d,]*(?:\.\d+)?)/);
      return m ? `${m[1]} m` : '';
    }
    case 'approvalDate': {
      const m = s.match(/(\d{4})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})/);
      return m ? `${m[1]}.${m[2].padStart(2, '0')}.${m[3].padStart(2, '0')}` : '';
    }
    case 'floors': {
      const under = s.match(/지하\s*:?\s*(\d+)\s*층/);
      const over = s.match(/지상\s*:?\s*(\d+)\s*층/);
      const parts = [under ? `지하 ${under[1]}층` : '', over ? `지상 ${over[1]}층` : ''].filter(Boolean);
      if (parts.length) return parts.join(', ');
      return hasDigit(s) ? s : '';
    }
    case 'uniqueNo': {
      const m = s.match(/\d[\d-]{9,}/);
      return m ? m[0] : '';
    }
    default:
      return s;
  }
}

/** 쪽마다 글자 조각 → 건물 정보. 앞쪽에서 먼저 찾은 값을 쓴다. */
export function parseLedgerPages(pages: TextItem[][]): BuildingInfo {
  const found = new Map<Key, string>();
  for (const raw of pages) {
    const items = dedupe(raw);
    for (const it of items) {
      const l = labelOf(it.s);
      if (!l || found.has(l.key)) continue;
      const v = tidy(l.key, valueOf(it, items));
      if (v) found.set(l.key, v);
    }
  }
  const out: BuildingInfo = {};
  for (const [k, v] of found) if (k !== 'lot') out[k] = v;
  // 지번 주소 = 대지위치 + 지번
  const lot = found.get('lot');
  if (lot && out.address && !out.address.endsWith(lot)) out.address = `${out.address} ${lot}`;
  return out;
}

/** pdf.js 의 쪽 글자 → TextItem(쪽 회전까지 반영) */
interface PdfjsLike {
  Util: { transform(a: number[], b: number[]): number[] };
}
interface PageLike {
  getViewport(o: { scale: number }): { transform: number[] };
  getTextContent(): Promise<{ items: unknown[] }>;
}
export async function pageItems(pdfjs: PdfjsLike, page: PageLike): Promise<TextItem[]> {
  const vp = page.getViewport({ scale: 1 });
  const tc = await page.getTextContent();
  const out: TextItem[] = [];
  for (const raw of tc.items) {
    const it = raw as { str?: string; transform?: number[]; width?: number; height?: number };
    if (!it.str || !it.transform) continue;
    const t = pdfjs.Util.transform(vp.transform, it.transform);
    const h = Math.hypot(t[2], t[3]) || it.height || 8;
    // 글자 끝: 글자 방향으로 width 만큼 간 점을 화면 좌표로(돌린 쪽 PDF 도 맞게)
    const [a, , c, , e] = vp.transform;
    const len = Math.hypot(it.transform[0], it.transform[1]) || 1;
    const w = it.width ?? 0;
    const ux = it.transform[4] + (w * it.transform[0]) / len;
    const uy = it.transform[5] + (w * it.transform[1]) / len;
    const endX = a * ux + c * uy + e;
    out.push({ s: it.str, x0: Math.min(t[4], endX), x1: Math.max(t[4], endX), y: t[5], h });
  }
  return out;
}

/** 브라우저에서: 건축물대장 PDF → 건물 정보. 글자가 하나도 없으면(스캔) hasText=false. */
export async function readLedgerPdf(file: Blob): Promise<{ info: BuildingInfo; hasText: boolean }> {
  const pdfjs = await import('pdfjs-dist');
  const workerUrl = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const base = new URL('./pdfjs/', document.baseURI).href;
  const task = pdfjs.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    cMapUrl: `${base}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${base}standard_fonts/`,
    wasmUrl: `${base}wasm/`,
  });
  try {
    const doc = await task.promise;
    const pages: TextItem[][] = [];
    // 건물 정보는 앞 두 쪽에 있다(뒤쪽은 변동 사항)
    for (let i = 1; i <= Math.min(doc.numPages, 3); i++) {
      const page = await doc.getPage(i);
      pages.push(await pageItems(pdfjs, page));
      page.cleanup();
    }
    const hasText = pages.some((p) => p.some((it) => it.s.trim()));
    return { info: hasText ? parseLedgerPages(pages) : {}, hasText };
  } catch {
    throw new Error('PDF를 열 수 없어요. 암호가 걸렸거나 손상된 파일인지 확인해 주세요.');
  } finally {
    await task.destroy();
  }
}
