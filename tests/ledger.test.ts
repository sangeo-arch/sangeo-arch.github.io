/**
 * 건축물대장 읽기. 글자 위치는 실제 정부24 일반건축물대장(갑) PDF 와 같은 자리, 값은 지어낸 것.
 * 실제 파일로도 확인하려면: LEDGER_SAMPLE=<pdf 경로> npx vitest run tests/ledger.test.ts (파일은 저장소에 넣지 않는다)
 */
import { describe, expect, it } from 'vitest';
import { parseLedgerPages, tidy, type TextItem } from '../src/lib/ledger';

const t = (s: string, x0: number, y: number, x1 = x0 + s.length * 6): TextItem => ({ s, x0, x1, y, h: 8 });

// 1쪽(갑) — 칸 이름은 칸 왼쪽 위, 값은 그 칸 오른쪽 아래
const page1: TextItem[] = [
  t('일반건축물대장(갑)', 215, 59),
  t('일반건축물대장(갑)', 216, 59), // 겹쳐 찍은 굵은 글자
  t('건물ID', 20, 74),
  t('1111111111111111', 74, 79, 136),
  t('고유번호', 149, 74),
  t('1111011111-1-00010000', 204, 79, 280),
  t('명칭', 300, 74),
  t('한빛빌딩', 400, 84, 436),
  t('호수/가구수/세대수', 440, 74, 495),
  t('0호/0가구/0세대', 528, 84, 575),
  t('대지위치', 20, 104),
  t('서울특별시 중구 예시동1가', 76, 109, 184),
  t('지번', 244, 104),
  t('도로명주소', 356, 104),
  t('서울특별시 중구 예시로 1', 458, 113, 576),
  t('12-3', 336, 114, 352),
  t('※대지면적', 20, 127),
  t('연면적', 132, 127),
  t('※지역', 244, 127),
  t('※지구', 356, 127),
  t('※구역', 485, 127),
  t('330.5 ㎡', 100, 137, 128),
  t('1,234.56 ㎡', 205, 137, 240),
  t('일반상업지역', 310, 137, 352),
  t('건축면적', 20, 150),
  t('용적률 산정용 연면적', 132, 150, 192),
  t('주구조', 244, 150),
  t('주용도', 356, 150),
  t('층수', 485, 150),
  t('200 ㎡', 106, 160, 128),
  t('1,000 ㎡', 210, 160, 240),
  t('철근콘크리트구조', 300, 160, 352),
  t('제2종근린생활시설', 420, 160, 480),
  t('지하: 1층, 지상 5층', 520, 160, 575),
  t('※건폐율', 20, 173),
  t('높이', 244, 173),
  t('지붕', 356, 173),
  t('18.5 m', 330, 183, 352),
  t('(철근)콘크리트', 440, 183, 480),
];
// 2쪽 — 사용승인일(옆 칸 「개」와 붙어 나옴), 1쪽과 같은 칸은 1쪽 값을 쓴다
const page2: TextItem[] = [
  t('대지위치', 20, 47),
  t('다른 값이면 안 됨', 132, 47, 240),
  t('허가일', 499, 114),
  t('착공일', 499, 139),
  t('1995.5.7.', 546, 149, 576),
  t('개사용승인일', 488, 164),
  t('㎡', 488, 176, 495),
  t('1996.7.26.', 543, 174, 576),
];

describe('건축물대장 읽기', () => {
  it('칸 이름 아래 값을 칸 경계 안에서 읽는다', () => {
    expect(parseLedgerPages([page1, page2])).toEqual({
      uniqueNo: '1111011111-1-00010000',
      name: '한빛빌딩',
      address: '서울특별시 중구 예시동1가 12-3',
      roadAddress: '서울특별시 중구 예시로 1',
      siteArea: '330.5 ㎡',
      totalArea: '1,234.56 ㎡',
      buildingArea: '200 ㎡',
      structure: '철근콘크리트구조',
      mainUse: '제2종근린생활시설',
      floors: '지하 1층, 지상 5층',
      height: '18.5 m',
      approvalDate: '1996.07.26',
    });
  });
  it('빈 칸(단위만 있음)은 비워 둔다', () => {
    const p = page1.map((it) => (it.s === '18.5 m' ? { ...it, s: 'm' } : it.s === '한빛빌딩' ? { ...it, s: '' } : it));
    const r = parseLedgerPages([p]);
    expect(r.height).toBeUndefined();
    expect(r.name).toBeUndefined();
    expect(r.approvalDate).toBeUndefined();
  });
  it('글자가 없는 PDF(스캔)는 빈 정보', () => {
    expect(parseLedgerPages([[], []])).toEqual({});
  });
  it('값 다듬기', () => {
    expect(tidy('floors', '지하: 층, 지상 1층')).toBe('지상 1층');
    expect(tidy('floors', '지하 2층/지상 12층')).toBe('지하 2층, 지상 12층');
    expect(tidy('approvalDate', '2001년 3월 5일')).toBe('2001.03.05');
    expect(tidy('totalArea', '㎡')).toBe('');
  });
});

// 앱 tsconfig 에는 node 타입이 없어 globalThis 로 읽는다
const SAMPLE = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.LEDGER_SAMPLE;
describe.skipIf(!SAMPLE)('실제 건축물대장 PDF(저장소 밖 파일)', () => {
  it('pdf.js 로 읽어 주요 칸이 나온다', async () => {
    const fsName = 'node:fs/promises';
    const fs = (await import(/* @vite-ignore */ fsName)) as { readFile(p: string): Promise<Uint8Array> };
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const { pageItems } = await import('../src/lib/ledger');
    const doc = await pdfjs.getDocument({ data: new Uint8Array(await fs.readFile(SAMPLE!)), useSystemFonts: false }).promise;
    const pages: TextItem[][] = [];
    for (let i = 1; i <= Math.min(doc.numPages, 3); i++) pages.push(await pageItems(pdfjs, await doc.getPage(i)));
    const info = parseLedgerPages(pages);
    console.log(JSON.stringify(info, null, 1));
    expect(info.roadAddress).toBeTruthy();
    expect(info.approvalDate).toMatch(/^\d{4}\.\d{2}\.\d{2}$/);
    expect(info.mainUse).toBeTruthy();
    expect(info.floors).toBeTruthy();
  });
});
