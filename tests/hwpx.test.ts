/** 한글 사진대지(.hwpx) 구조 시험 — 한글 2022가 여는 데 필요한 뼈대가 깨지지 않게 */
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import type { DocxImage, DocxInput } from '../src/lib/docx';
import { buildHwpx } from '../src/lib/hwpx';

const PNG_1PX = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
const fakeJpeg = (n: number): DocxImage => ({ data: new Uint8Array([0xff, 0xd8, n, 0xff, 0xd9]), ext: 'jpeg', widthPx: 1000, heightPx: 750 });

function sample(): DocxInput {
  return {
    title: '한빛빌딩 정기 점검 기록',
    subtitle: '점검일 2026년 12월 2일 · 핀 3곳 · 사진 3장\n핀이 없는 층: 옥상',
    sections: [
      {
        title: '지하1층',
        plan: { data: PNG_1PX, ext: 'png', widthPx: 1540, heightPx: 1078 },
        rows: [
          { number: '1', location: '기계실 천장', memo: '누수 흔적 <확인> & "보수"\n두 번째 줄\u0001', fileNames: ['지하1층_01_기계실천장_1.jpg', '지하1층_01_기계실천장_2.jpg'], images: [fakeJpeg(1), fakeJpeg(2)] },
          { number: '2', location: '', memo: '', fileNames: [], images: [] },
        ],
      },
      {
        title: '1층',
        // 세로로 긴 도면 → 높이 150mm 로 줄어야 함
        plan: { data: PNG_1PX, ext: 'png', widthPx: 1000, heightPx: 3000 },
        rows: [{ number: '1', location: '주계단실 벽', memo: '균열', fileNames: ['1층_01_주계단실벽_1.jpg'], images: [fakeJpeg(3)] }],
      },
    ],
  };
}

/** 아주 단순한 XML 짜임 검사: 여닫는 태그 짝, & 는 정해진 글자 참조만 */
function checkWellFormed(xml: string, name: string) {
  expect(xml.startsWith('<?xml'), `${name}: XML 선언`).toBe(true);
  const body = xml.replace(/^<\?xml[^>]*\?>/, '');
  const stack: string[] = [];
  const tag = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let roots = 0;
  while ((m = tag.exec(body))) {
    const text = body.slice(last, m.index);
    expect(text.includes('<'), `${name}: 태그 모양이 아닌 < (${text.slice(0, 40)})`).toBe(false);
    expect(/&(?!(amp|lt|gt|quot|apos|#\d+);)/.test(text), `${name}: 풀리지 않은 & (${text.slice(0, 40)})`).toBe(false);
    for (const v of m[3].matchAll(/="([^"]*)"/g)) expect(/&(?!(amp|lt|gt|quot|apos|#\d+);)/.test(v[1]), `${name}: 속성의 &`).toBe(false);
    const [, close, tname, , self] = m;
    if (close) expect(stack.pop(), `${name}: </${tname}> 짝`).toBe(tname);
    else if (!self) {
      if (!stack.length) roots++;
      stack.push(tname);
    } else if (!stack.length) roots++;
    last = tag.lastIndex;
  }
  expect(body.slice(last).trim(), `${name}: 끝에 남은 글`).toBe('');
  expect(stack, `${name}: 닫히지 않은 태그`).toEqual([]);
  expect(roots, `${name}: 뿌리 요소 1개`).toBe(1);
}

const attr = (s: string, a: string) => s.match(new RegExp(`\\s${a}="([^"]*)"`))?.[1];
const ids = (xml: string, tag: string) => [...xml.matchAll(new RegExp(`<hh:${tag} id="(\\d+)"`, 'g'))].map((m) => Number(m[1]));
const itemCnt = (xml: string, tag: string) => Number(xml.match(new RegExp(`<hh:${tag} itemCnt="(\\d+)"`))![1]);

describe('한글 사진대지(.hwpx)', () => {
  const bytes = buildHwpx(sample());
  const files = unzipSync(bytes);
  const text = (p: string) => strFromU8(files[p]);
  const header = text('Contents/header.xml');
  const section = text('Contents/section0.xml');
  const hpf = text('Contents/content.hpf');

  it('mimetype 이 맨 앞에 압축 없이 들어 있다(한글이 파일 종류를 이걸로 안다)', () => {
    const dv = new DataView(bytes.buffer, bytes.byteOffset);
    expect(dv.getUint32(0, true)).toBe(0x04034b50);
    expect(dv.getUint16(8, true)).toBe(0); // STORE
    const nameLen = dv.getUint16(26, true);
    const extraLen = dv.getUint16(28, true);
    expect(strFromU8(bytes.subarray(30, 30 + nameLen))).toBe('mimetype');
    const start = 30 + nameLen + extraLen;
    expect(strFromU8(bytes.subarray(start, start + 19))).toBe('application/hwp+zip');
  });

  it('한글 2022가 저장하는 파일이 모두 있고, XML 짜임이 맞다', () => {
    for (const p of ['version.xml', 'settings.xml', 'Contents/header.xml', 'Contents/section0.xml', 'Contents/content.hpf', 'META-INF/container.xml', 'META-INF/container.rdf', 'META-INF/manifest.xml', 'Preview/PrvText.txt'])
      expect(files[p], p).toBeDefined();
    for (const p of Object.keys(files).filter((f) => f.endsWith('.xml') || f.endsWith('.hpf') || f.endsWith('.rdf'))) checkWellFormed(text(p), p);
    expect(text('META-INF/container.xml')).toContain('full-path="Contents/content.hpf"');
    // 이 노트북 사용자 이름 같은 개인 정보가 들어가지 않는다
    expect(hpf).toContain('상어 건축사사무소 현장 점검 기록');
  });

  it('머리(header)의 개수 표시가 실제 항목 수와 같다', () => {
    for (const [list, item] of [
      ['charProperties', 'charPr'],
      ['paraProperties', 'paraPr'],
      ['borderFills', 'borderFill'],
      ['styles', 'style'],
    ] as const) {
      const got = ids(header, item);
      expect(got.length, item).toBe(itemCnt(header, list));
      // id 는 겹치지 않고 차례대로(borderFill 은 1부터, 나머지는 0부터)
      const start = item === 'borderFill' ? 1 : 0;
      expect(got, item).toEqual(got.map((_, i) => i + start));
    }
    const faces = [...header.matchAll(/<hh:fontface lang="(\w+)" fontCnt="(\d+)">([\s\S]*?)<\/hh:fontface>/g)];
    expect(faces.length).toBe(itemCnt(header, 'fontfaces'));
    for (const f of faces) {
      expect((f[3].match(/<hh:font /g) ?? []).length, f[1]).toBe(Number(f[2]));
      expect(f[3], f[1]).toContain('face="맑은 고딕"');
    }
  });

  it('본문이 가리키는 글자·문단·테두리 모양과 그림이 모두 있다', () => {
    const charN = itemCnt(header, 'charProperties');
    const paraN = itemCnt(header, 'paraProperties');
    const fillN = itemCnt(header, 'borderFills');
    for (const m of section.matchAll(/charPrIDRef="(\d+)"/g)) expect(Number(m[1])).toBeLessThan(charN);
    for (const m of section.matchAll(/paraPrIDRef="(\d+)"/g)) expect(Number(m[1])).toBeLessThan(paraN);
    for (const m of section.matchAll(/borderFillIDRef="(\d+)"/g)) expect(Number(m[1])).toBeLessThanOrEqual(fillN);

    const refs = [...section.matchAll(/binaryItemIDRef="(\w+)"/g)].map((m) => m[1]);
    expect(refs.length).toBe(2 + 3); // 평면도 2 + 사진 3
    const items = new Map([...hpf.matchAll(/<opf:item id="(\w+)" href="([^"]+)" media-type="([^"]+)" isEmbeded="1"\/>/g)].map((m) => [m[1], m[2]]));
    for (const r of refs) {
      const href = items.get(r);
      expect(href, r).toBeDefined();
      expect(files[href!], href).toBeDefined();
    }
    expect([...files['BinData/image2.jpg']]).toEqual([0xff, 0xd8, 1, 0xff, 0xd9]);
    expect([...files['BinData/image1.png']]).toEqual([...PNG_1PX]);
    // 그림·표 id·순서(zOrder)가 겹치지 않는다
    const objIds = [...section.matchAll(/<hp:(?:pic|tbl) id="(\d+)" zOrder="(\d+)"/g)];
    expect(new Set(objIds.map((m) => m[1])).size).toBe(objIds.length);
    expect(new Set(objIds.map((m) => m[2])).size).toBe(objIds.length);
  });

  it('표: 합친 칸 없이 5칸, 제목 줄은 쪽마다 반복, 칸 주소가 맞다', () => {
    const tables = [...section.matchAll(/<hp:tbl [^>]*>([\s\S]*?)<\/hp:tbl>/g)];
    expect(tables.length).toBe(2);
    for (const t of tables) {
      const open = t[0].slice(0, t[0].indexOf('>') + 1);
      expect(attr(open, 'repeatHeader')).toBe('1');
      expect(attr(open, 'pageBreak')).toBe('CELL');
      const rows = [...t[1].matchAll(/<hp:tr>([\s\S]*?)<\/hp:tr>/g)];
      expect(rows.length).toBe(Number(attr(open, 'rowCnt')));
      rows.forEach((r, ri) => {
        const cells = [...r[1].matchAll(/<hp:tc [^>]*header="(\d)"[\s\S]*?<hp:cellAddr colAddr="(\d+)" rowAddr="(\d+)"\/><hp:cellSpan colSpan="1" rowSpan="1"\/>/g)];
        expect(cells.length).toBe(Number(attr(open, 'colCnt')));
        cells.forEach((c, ci) => {
          expect([Number(c[2]), Number(c[3])]).toEqual([ci, ri]);
          expect(c[1]).toBe(ri === 0 ? '1' : '0');
        });
      });
      // 칸 너비 합 = 표 너비
      const widths = [...rows[0][1].matchAll(/<hp:cellSz width="(\d+)"/g)].map((m) => Number(m[1]));
      expect(widths.reduce((a, b) => a + b, 0)).toBe(Number(t[0].match(/<hp:sz width="(\d+)"/)![1]));
    }
    expect(section).toContain('<hp:t>번호</hp:t>');
    expect(section).toContain('<hp:t>사진 파일 이름</hp:t>');
  });

  it('글: 특수 문자는 바꿔 넣고, 줄바꿈은 문단으로, 보이지 않는 제어 문자는 뺀다', () => {
    expect(section).toContain('<hp:t>누수 흔적 &lt;확인&gt; &amp; &quot;보수&quot;</hp:t>');
    expect(section).toContain('<hp:t>두 번째 줄</hp:t>');
    expect(section).not.toContain('\u0001');
    expect(section).toContain('<hp:t>지하1층_01_기계실천장_2.jpg</hp:t>');
    // 빈 위치·내용은 '-'
    expect(section).toContain('<hp:t>-</hp:t>');
    expect(text('Preview/PrvText.txt')).toContain('한빛빌딩 정기 점검 기록');
  });

  it('층마다 새 쪽, 평면도는 본문 폭 안에, 세로로 긴 도면은 높이 150mm 까지', () => {
    const floors = [...section.matchAll(/<hp:p id="0" paraPrIDRef="\d+" styleIDRef="0" pageBreak="(\d)"[^>]*><hp:run charPrIDRef="\d+"><hp:t>(지하1층|1층)<\/hp:t>/g)];
    expect(floors.map((m) => [m[2], m[1]])).toEqual([
      ['지하1층', '0'],
      ['1층', '1'],
    ]);
    const pics = [...section.matchAll(/<hp:pic [\s\S]*?<hp:sz width="(\d+)" widthRelTo="ABSOLUTE" height="(\d+)"/g)].map((m) => [Number(m[1]), Number(m[2])]);
    const textW = 59528 - 2 * Math.round((20 * 7200) / 25.4);
    const plan1 = pics[0];
    expect(plan1[0]).toBeLessThanOrEqual(textW);
    expect(plan1[1] / plan1[0]).toBeCloseTo(1078 / 1540, 2);
    const plan2 = pics[3]; // 지하1층 평면도, 사진 2장 다음
    expect(plan2[1]).toBe(Math.round((150 * 7200) / 25.4));
    expect(plan2[0] / plan2[1]).toBeCloseTo(1000 / 3000, 2);
  });
  // 실제 사진·도면으로 한글 2022에서 여는 확인은 scripts/hwpx-check.mjs(앱 화면에서 내려받기)로 한다.
});
