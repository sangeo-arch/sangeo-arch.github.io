/**
 * 한글 2022에서 바로 열리는 사진대지(.hwpx)를 브라우저에서 직접 만든다.
 *
 * 틀: 한글 2022로 저장한 견본 문서의 Contents/header.xml(hwpx-header.xml)을 그대로 쓰고,
 * 우리가 쓰는 글자 모양(맑은 고딕)·문단 모양·표 테두리만 뒤에 덧붙인다.
 * 본문(section0.xml)은 층마다: 층 이름 → 핀 평면도 그림 → 표(번호·위치·내용·사진 파일 이름·사진).
 * 표는 합친 칸 없이, 첫 줄(제목 줄)은 쪽이 넘어가면 다시 나온다.
 *
 * 구조 참고: 한글 2022가 저장한 .hwpx, 오픈소스 python-hwpx(Apache-2.0).
 * 줄 배치 정보(linesegarray)는 넣지 않는다 — 한글이 열 때 다시 계산한다.
 */
import { strToU8, zipSync } from 'fflate';
import HEADER_TEMPLATE from './hwpx-header.xml?raw';
import type { DocxImage, DocxInput, DocxRow } from './docx';

/** 한글 길이 단위(HWPUNIT): 1인치 = 7200 */
const mm = (v: number) => Math.round((v * 7200) / 25.4);

const PAGE = { width: 59528, height: 84186, left: mm(20), right: mm(20), top: mm(15), bottom: mm(15), header: mm(10), footer: mm(10) };
const TEXT_W = PAGE.width - PAGE.left - PAGE.right;
/** 표 칸 너비(mm, 합계 170 = A4 폭 210 - 좌우 여백 20씩) */
const COLS_MM = [12, 28, 40, 34, 56];
const HEADERS = ['번호', '위치', '내용', '사진 파일 이름', '사진'];
const CELL_PAD_X = mm(1.5);
const CELL_PAD_Y = mm(1);
/** 표 안 사진 너비 */
const PHOTO_W = mm(COLS_MM[4] - 4);
/** 평면도 최대 높이(표 제목 줄이 같은 쪽에 오게) */
const PLAN_MAX_H = mm(150);
const FONT = '맑은 고딕';

function x(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '')
    .replace(/\t/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ── 머리(header.xml): 틀 + 우리 모양 덧붙이기 ─────────────────────────────

const LANGS = ['hangul', 'latin', 'hanja', 'japanese', 'other', 'symbol', 'user'] as const;
const LANG_TAGS: Record<string, (typeof LANGS)[number]> = {
  HANGUL: 'hangul',
  LATIN: 'latin',
  HANJA: 'hanja',
  JAPANESE: 'japanese',
  OTHER: 'other',
  SYMBOL: 'symbol',
  USER: 'user',
};

function count(xml: string, tag: string): number {
  const m = xml.match(new RegExp(`<hh:${tag} itemCnt="(\\d+)"`));
  if (!m) throw new Error(`hwpx 틀에 ${tag} 가 없습니다`);
  return Number(m[1]);
}

function setCount(xml: string, tag: string, n: number): string {
  return xml.replace(new RegExp(`<hh:${tag} itemCnt="\\d+"`), `<hh:${tag} itemCnt="${n}"`);
}

function appendTo(xml: string, tag: string, add: string): string {
  const close = `</hh:${tag}>`;
  const i = xml.indexOf(close);
  if (i < 0) throw new Error(`hwpx 틀에 ${close} 가 없습니다`);
  return xml.slice(0, i) + add + xml.slice(i);
}

interface Styles {
  char: { title: number; sub: number; floor: number; head: number; body: number; bold: number; small: number };
  para: { left: number; center: number; floor: number; cellPic: number };
  fill: { cell: number; head: number };
}

function buildHeader(): { xml: string; ids: Styles } {
  let xml = HEADER_TEMPLATE;

  // 글꼴: 언어마다 맑은 고딕을 맨 뒤에 하나 더
  const fontIdx: Partial<Record<(typeof LANGS)[number], number>> = {};
  xml = xml.replace(/<hh:fontface lang="(\w+)" fontCnt="(\d+)">([\s\S]*?)<\/hh:fontface>/g, (_m, lang: string, n: string, inner: string) => {
    const key = LANG_TAGS[lang];
    if (key) fontIdx[key] = Number(n);
    return `<hh:fontface lang="${lang}" fontCnt="${Number(n) + 1}">${inner}<hh:font id="${n}" face="${FONT}" type="TTF" isEmbedded="0"><hh:typeInfo familyType="FCAT_GOTHIC" weight="6" proportion="4" contrast="0" strokeVariation="1" armStyle="1" letterform="1" midline="1" xHeight="1"/></hh:font></hh:fontface>`;
  });
  if (LANGS.some((l) => fontIdx[l] === undefined)) throw new Error('hwpx 틀의 글꼴 목록이 예상과 다릅니다');
  const all = (f: (l: (typeof LANGS)[number]) => string | number) => LANGS.map((l) => `${l}="${f(l)}"`).join(' ');

  // 표 테두리: 보통 칸 / 회색 제목 칸 (borderFill id 는 1부터)
  const fillBase = count(xml, 'borderFills');
  const side = (s: string) => `<hh:${s}Border type="SOLID" width="0.12 mm" color="#000000"/>`;
  const borderFill = (id: number, face?: string) =>
    `<hh:borderFill id="${id}" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0"><hh:slash type="NONE" Crooked="0" isCounter="0"/><hh:backSlash type="NONE" Crooked="0" isCounter="0"/>${['left', 'right', 'top', 'bottom'].map(side).join('')}<hh:diagonal type="SOLID" width="0.1 mm" color="#000000"/>${face ? `<hc:fillBrush><hc:winBrush faceColor="${face}" hatchColor="#999999" alpha="0"/></hc:fillBrush>` : ''}</hh:borderFill>`;
  const fill = { cell: fillBase + 1, head: fillBase + 2 };
  xml = setCount(xml, 'borderFills', fillBase + 2);
  xml = appendTo(xml, 'borderFills', borderFill(fill.cell) + borderFill(fill.head, '#E8E8E8'));

  // 글자 모양 (height: 1pt = 100)
  const charBase = count(xml, 'charProperties');
  const charDefs: [keyof Styles['char'], number, boolean][] = [
    ['title', 1600, true],
    ['sub', 1000, false],
    ['floor', 1300, true],
    ['head', 900, true],
    ['body', 950, false],
    ['bold', 950, true],
    ['small', 800, false],
  ];
  const char = {} as Styles['char'];
  const charXml = charDefs
    .map(([name, h, bold], i) => {
      const id = charBase + i;
      char[name] = id;
      return `<hh:charPr id="${id}" height="${h}" textColor="#000000" shadeColor="none" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="2"><hh:fontRef ${all((l) => fontIdx[l]!)}/><hh:ratio ${all(() => 100)}/><hh:spacing ${all(() => 0)}/><hh:relSz ${all(() => 100)}/><hh:offset ${all(() => 0)}/>${bold ? '<hh:bold/>' : ''}<hh:underline type="NONE" shape="SOLID" color="#000000"/><hh:strikeout shape="NONE" color="#000000"/><hh:outline type="NONE"/><hh:shadow type="NONE" color="#C0C0C0" offsetX="10" offsetY="10"/></hh:charPr>`;
    })
    .join('');
  xml = setCount(xml, 'charProperties', charBase + charDefs.length);
  xml = appendTo(xml, 'charProperties', charXml);

  // 문단 모양 (한글·숫자 자동 띄어쓰기 끔: autoSpacing 0)
  const paraBase = count(xml, 'paraProperties');
  const paraDefs: [keyof Styles['para'], 'LEFT' | 'CENTER', number, number, number, boolean][] = [
    // 이름, 정렬, 줄 간격(%), 문단 위(HWPUNIT), 문단 아래, 다음 문단과 함께
    ['left', 'LEFT', 130, 0, 0, false],
    ['center', 'CENTER', 130, 0, 0, false],
    ['floor', 'LEFT', 130, 0, 400, true],
    ['cellPic', 'CENTER', 100, 100, 100, false],
  ];
  const para = {} as Styles['para'];
  const paraXml = paraDefs
    .map(([name, align, ls, prev, next, keep], i) => {
      const id = paraBase + i;
      para[name] = id;
      // hp:case(HwpUnitChar) 값의 두 배를 hp:default 에 적는 것이 한글 2022의 방식
      const margin = (k: number) =>
        `<hh:margin><hc:intent value="0" unit="HWPUNIT"/><hc:left value="0" unit="HWPUNIT"/><hc:right value="0" unit="HWPUNIT"/><hc:prev value="${prev * k}" unit="HWPUNIT"/><hc:next value="${next * k}" unit="HWPUNIT"/></hh:margin><hh:lineSpacing type="PERCENT" value="${ls}" unit="HWPUNIT"/>`;
      return `<hh:paraPr id="${id}" tabPrIDRef="0" condense="0" fontLineHeight="0" snapToGrid="1" suppressLineNumbers="0" checked="0"><hh:align horizontal="${align}" vertical="BASELINE"/><hh:heading type="NONE" idRef="0" level="0"/><hh:breakSetting breakLatinWord="KEEP_WORD" breakNonLatinWord="KEEP_WORD" widowOrphan="0" keepWithNext="${keep ? 1 : 0}" keepLines="0" pageBreakBefore="0" lineWrap="BREAK"/><hh:autoSpacing eAsianEng="0" eAsianNum="0"/><hp:switch><hp:case hp:required-namespace="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar">${margin(1)}</hp:case><hp:default>${margin(2)}</hp:default></hp:switch><hh:border borderFillIDRef="2" offsetLeft="0" offsetRight="0" offsetTop="0" offsetBottom="0" connect="0" ignoreMargin="0"/></hh:paraPr>`;
    })
    .join('');
  xml = setCount(xml, 'paraProperties', paraBase + paraDefs.length);
  xml = appendTo(xml, 'paraProperties', paraXml);

  return { xml, ids: { char, para, fill } };
}

// ── 본문(section0.xml) ───────────────────────────────────────────────

interface Bin {
  id: string;
  file: string;
  mime: string;
  data: Uint8Array;
}

function secPr(): string {
  const noteLine = (len: number) => `<hp:noteLine length="${len}" type="SOLID" width="0.12 mm" color="#000000"/>`;
  const fmt = '<hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/>';
  const pageBorder = (type: string) =>
    `<hp:pageBorderFill type="${type}" borderFillIDRef="1" textBorder="PAPER" headerInside="0" footerInside="0" fillArea="PAPER"><hp:offset left="1417" right="1417" top="1417" bottom="1417"/></hp:pageBorderFill>`;
  return (
    `<hp:secPr id="" textDirection="HORIZONTAL" spaceColumns="1134" tabStop="8000" tabStopVal="4000" tabStopUnit="HWPUNIT" outlineShapeIDRef="1" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="0">` +
    `<hp:grid lineGrid="0" charGrid="0" wonggojiFormat="0"/><hp:startNum pageStartsOn="BOTH" page="0" pic="0" tbl="0" equation="0"/>` +
    `<hp:visibility hideFirstHeader="0" hideFirstFooter="0" hideFirstMasterPage="0" border="SHOW_ALL" fill="SHOW_ALL" hideFirstPageNum="0" hideFirstEmptyLine="0" showLineNumber="0"/>` +
    `<hp:lineNumberShape restartType="0" countBy="0" distance="0" startNumber="0"/>` +
    `<hp:pagePr landscape="WIDELY" width="${PAGE.width}" height="${PAGE.height}" gutterType="LEFT_ONLY"><hp:margin header="${PAGE.header}" footer="${PAGE.footer}" gutter="0" left="${PAGE.left}" right="${PAGE.right}" top="${PAGE.top}" bottom="${PAGE.bottom}"/></hp:pagePr>` +
    `<hp:footNotePr>${fmt}${noteLine(-1)}<hp:noteSpacing betweenNotes="283" belowLine="567" aboveLine="850"/><hp:numbering type="CONTINUOUS" newNum="1"/><hp:placement place="EACH_COLUMN" beneathText="0"/></hp:footNotePr>` +
    `<hp:endNotePr>${fmt}${noteLine(14692344)}<hp:noteSpacing betweenNotes="0" belowLine="567" aboveLine="850"/><hp:numbering type="CONTINUOUS" newNum="1"/><hp:placement place="END_OF_DOCUMENT" beneathText="0"/></hp:endNotePr>` +
    `${pageBorder('BOTH')}${pageBorder('EVEN')}${pageBorder('ODD')}</hp:secPr>` +
    `<hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>`
  );
}

export function buildHwpx(input: DocxInput): Uint8Array {
  const { xml: headerXml, ids } = buildHeader();
  const bins: Bin[] = [];
  let objId = 1000000001;
  let zOrder = 0;

  const p = (content: string, paraId: number, pageBreak = false) =>
    `<hp:p id="0" paraPrIDRef="${paraId}" styleIDRef="0" pageBreak="${pageBreak ? 1 : 0}" columnBreak="0" merged="0">${content}</hp:p>`;
  const run = (text: string, charId: number) => (text ? `<hp:run charPrIDRef="${charId}"><hp:t>${x(text)}</hp:t></hp:run>` : `<hp:run charPrIDRef="${charId}"/>`);
  /** 줄바꿈이 있는 글은 문단 여러 개로 */
  const paras = (text: string, charId: number, paraId: number) =>
    text
      .split(/\r?\n/)
      .map((line) => p(run(line, charId), paraId))
      .join('');

  const pic = (img: DocxImage, width: number, height: number, comment: string): string => {
    const n = bins.length + 1;
    const ext = img.ext === 'jpeg' ? 'jpg' : 'png';
    const id = `image${n}`;
    bins.push({ id, file: `BinData/${id}.${ext}`, mime: ext === 'jpg' ? 'image/jpg' : 'image/png', data: img.data });
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    // 원본 그림 크기(96dpi 기준: 1px = 75 HWPUNIT)
    const dw = Math.max(1, img.widthPx) * 75;
    const dh = Math.max(1, img.heightPx) * 75;
    const oid = objId++;
    return (
      `<hp:pic id="${oid}" zOrder="${zOrder++}" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="${oid - 900000000}" reverse="0">` +
      `<hp:offset x="0" y="0"/><hp:orgSz width="${w}" height="${h}"/><hp:curSz width="0" height="0"/><hp:flip horizontal="0" vertical="0"/>` +
      `<hp:rotationInfo angle="0" centerX="${Math.round(w / 2)}" centerY="${Math.round(h / 2)}" rotateimage="1"/>` +
      `<hp:renderingInfo><hc:transMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:scaMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/></hp:renderingInfo>` +
      `<hc:img binaryItemIDRef="${id}" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/>` +
      `<hp:imgRect><hc:pt0 x="0" y="0"/><hc:pt1 x="${w}" y="0"/><hc:pt2 x="${w}" y="${h}"/><hc:pt3 x="0" y="${h}"/></hp:imgRect>` +
      `<hp:imgClip left="0" right="${dw}" top="0" bottom="${dh}"/><hp:inMargin left="0" right="0" top="0" bottom="0"/><hp:imgDim dimwidth="${dw}" dimheight="${dh}"/><hp:effects/>` +
      `<hp:sz width="${w}" widthRelTo="ABSOLUTE" height="${h}" heightRelTo="ABSOLUTE" protect="0"/>` +
      `<hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
      `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:shapeComment>${x(comment)}</hp:shapeComment></hp:pic>`
    );
  };
  const picPara = (img: DocxImage, width: number, height: number, comment: string, paraId: number, charId: number) =>
    p(`<hp:run charPrIDRef="${charId}">${pic(img, width, height, comment)}<hp:t/></hp:run>`, paraId);

  const cols = COLS_MM.map(mm);
  const tableW = cols.reduce((a, b) => a + b, 0);
  const lineH = 1300; // 표 안 글 한 줄 높이(대략, 줄 간격 포함)

  const cell = (col: number, row: number, content: string, head: boolean, estH: number) =>
    `<hp:tc name="" header="${head ? 1 : 0}" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="${head ? ids.fill.head : ids.fill.cell}">` +
    `<hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${content}</hp:subList>` +
    `<hp:cellAddr colAddr="${col}" rowAddr="${row}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${cols[col]}" height="${estH}"/>` +
    `<hp:cellMargin left="${CELL_PAD_X}" right="${CELL_PAD_X}" top="${CELL_PAD_Y}" bottom="${CELL_PAD_Y}"/></hp:tc>`;

  const table = (rows: DocxRow[]): string => {
    const headH = lineH + 2 * CELL_PAD_Y;
    let totalH = headH;
    const head = `<hp:tr>${HEADERS.map((h, i) => cell(i, 0, paras(h, ids.char.head, ids.para.center), true, headH)).join('')}</hp:tr>`;
    const body = rows
      .map((r, ri) => {
        const photos = r.images.map((img) => {
          const h = (PHOTO_W * img.heightPx) / Math.max(1, img.widthPx);
          return { img, h };
        });
        const textLines = Math.max(1, r.memo.split(/\r?\n/).length, r.fileNames.length * 2);
        const estH = Math.max(textLines * lineH, photos.reduce((s, ph) => s + ph.h + 200, 0)) + 2 * CELL_PAD_Y;
        totalH += estH;
        const picCell = photos.length
          ? photos.map((ph, i) => picPara(ph.img, PHOTO_W, ph.h, `핀 ${r.number} 사진 ${i + 1}`, ids.para.cellPic, ids.char.body)).join('')
          : p(run('', ids.char.body), ids.para.center);
        const row = ri + 1;
        return (
          `<hp:tr>` +
          cell(0, row, paras(r.number, ids.char.bold, ids.para.center), false, estH) +
          cell(1, row, paras(r.location || '-', ids.char.body, ids.para.left), false, estH) +
          cell(2, row, paras(r.memo || '-', ids.char.body, ids.para.left), false, estH) +
          cell(3, row, paras(r.fileNames.join('\n') || '-', ids.char.small, ids.para.left), false, estH) +
          cell(4, row, picCell, false, estH) +
          `</hp:tr>`
        );
      })
      .join('');
    const tid = objId++;
    // 표가 쪽을 넘으면 칸 단위로 나누고(CELL), 제목 줄은 쪽마다 다시(repeatHeader)
    const tbl =
      `<hp:tbl id="${tid}" zOrder="${zOrder++}" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="1" rowCnt="${rows.length + 1}" colCnt="${cols.length}" cellSpacing="0" borderFillIDRef="${ids.fill.cell}" noAdjust="0">` +
      `<hp:sz width="${tableW}" widthRelTo="ABSOLUTE" height="${Math.round(totalH)}" heightRelTo="ABSOLUTE" protect="0"/>` +
      `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
      `<hp:outMargin left="0" right="0" top="0" bottom="${mm(1)}"/><hp:inMargin left="${CELL_PAD_X}" right="${CELL_PAD_X}" top="${CELL_PAD_Y}" bottom="${CELL_PAD_Y}"/>` +
      `${head}${body}</hp:tbl>`;
    return p(`<hp:run charPrIDRef="${ids.char.body}">${tbl}<hp:t/></hp:run>`, ids.para.left);
  };

  // 첫 문단에 쪽 설정(secPr)을 넣는다
  const titleLines = input.title.split(/\r?\n/);
  let body = p(`<hp:run charPrIDRef="${ids.char.title}">${secPr()}</hp:run>${run(titleLines[0], ids.char.title)}`, ids.para.left);
  if (titleLines.length > 1) body += paras(titleLines.slice(1).join('\n'), ids.char.title, ids.para.left);
  body += paras(input.subtitle, ids.char.sub, ids.para.left);
  body += p(run('', ids.char.sub), ids.para.left);

  input.sections.forEach((sec, i) => {
    body += p(run(sec.title, ids.char.floor), ids.para.floor, i > 0);
    if (sec.plan) {
      let w = TEXT_W;
      let h = (w * sec.plan.heightPx) / Math.max(1, sec.plan.widthPx);
      if (h > PLAN_MAX_H) {
        w = (w * PLAN_MAX_H) / h;
        h = PLAN_MAX_H;
      }
      body += picPara(sec.plan, w, h, `${sec.title} 핀 평면도`, ids.para.center, ids.char.body);
    }
    // 표 뒤에 빈 문단을 두지 않는다 — 표가 쪽 끝에 닿으면 빈 문단만 다음 쪽으로 가서 빈 쪽이 생긴다
    body += sec.rows.length ? table(sec.rows) : paras('이 층에는 핀이 없습니다.', ids.char.body, ids.para.left);
  });

  const NS =
    'xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hp10="http://www.hancom.co.kr/hwpml/2016/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hhs="http://www.hancom.co.kr/hwpml/2011/history" xmlns:hm="http://www.hancom.co.kr/hwpml/2011/master-page" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf/" xmlns:ooxmlchart="http://www.hancom.co.kr/hwpml/2016/ooxmlchart" xmlns:hwpunitchar="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar" xmlns:epub="http://www.idpf.org/2007/ops" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"';
  const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>';
  const sectionXml = `${XML_HEAD}<hs:sec ${NS}>${body}</hs:sec>`;

  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const contentHpf =
    `${XML_HEAD}<opf:package ${NS} version="" unique-identifier="" id=""><opf:metadata><opf:title>${x(input.title)}</opf:title><opf:language>ko</opf:language>` +
    `<opf:meta name="creator" content="text">상어 건축사사무소 현장 점검 기록</opf:meta><opf:meta name="subject" content="text"/><opf:meta name="description" content="text"/>` +
    `<opf:meta name="lastsaveby" content="text">상어 건축사사무소 현장 점검 기록</opf:meta><opf:meta name="CreatedDate" content="text">${now}</opf:meta><opf:meta name="ModifiedDate" content="text">${now}</opf:meta><opf:meta name="keyword" content="text"/></opf:metadata>` +
    `<opf:manifest><opf:item id="header" href="Contents/header.xml" media-type="application/xml"/>` +
    bins.map((b) => `<opf:item id="${b.id}" href="${b.file}" media-type="${b.mime}" isEmbeded="1"/>`).join('') +
    `<opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/><opf:item id="settings" href="settings.xml" media-type="application/xml"/></opf:manifest>` +
    `<opf:spine><opf:itemref idref="header" linear="yes"/><opf:itemref idref="section0" linear="yes"/></opf:spine></opf:package>`;

  const versionXml = `${XML_HEAD}<hv:HCFVersion xmlns:hv="http://www.hancom.co.kr/hwpml/2011/version" tagetApplication="WORDPROCESSOR" major="5" minor="1" micro="1" buildNumber="0" os="1" xmlVersion="1.5" application="Hancom Office Hangul" appVersion="12, 0, 0, 893 WIN32LEWindows_10"/>`;
  const settingsXml = `${XML_HEAD}<ha:HWPApplicationSetting xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"><ha:CaretPosition listIDRef="0" paraIDRef="0" pos="0"/></ha:HWPApplicationSetting>`;
  const containerXml = `${XML_HEAD}<ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/><ocf:rootfile full-path="Preview/PrvText.txt" media-type="text/plain"/><ocf:rootfile full-path="META-INF/container.rdf" media-type="application/rdf+xml"/></ocf:rootfiles></ocf:container>`;
  const pkg = 'http://www.hancom.co.kr/hwpml/2016/meta/pkg#';
  const containerRdf = `${XML_HEAD}<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about=""><ns0:hasPart xmlns:ns0="${pkg}" rdf:resource="Contents/header.xml"/></rdf:Description><rdf:Description rdf:about="Contents/header.xml"><rdf:type rdf:resource="${pkg}HeaderFile"/></rdf:Description><rdf:Description rdf:about=""><ns0:hasPart xmlns:ns0="${pkg}" rdf:resource="Contents/section0.xml"/></rdf:Description><rdf:Description rdf:about="Contents/section0.xml"><rdf:type rdf:resource="${pkg}SectionFile"/></rdf:Description><rdf:Description rdf:about=""><rdf:type rdf:resource="${pkg}Document"/></rdf:Description></rdf:RDF>`;
  const manifestXml = `${XML_HEAD}<odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>`;
  // 미리보기 글(파일 탐색기·한글 파일 열기 창에서 보임)
  const preview = [input.title, input.subtitle, ...input.sections.map((s) => `${s.title}: 핀 ${s.rows.length}곳`)].join('\r\n').slice(0, 1000);

  // 한글이 저장하는 순서: mimetype 이 맨 앞(압축 없이)
  const files: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {
    mimetype: [strToU8('application/hwp+zip'), { level: 0 }],
    'version.xml': strToU8(versionXml),
    'Contents/header.xml': strToU8(headerXml),
  };
  for (const b of bins) files[b.file] = [b.data, { level: 0 }];
  files['Contents/section0.xml'] = strToU8(sectionXml);
  files['Preview/PrvText.txt'] = strToU8(preview);
  files['settings.xml'] = strToU8(settingsXml);
  files['META-INF/container.rdf'] = strToU8(containerRdf);
  files['Contents/content.hpf'] = strToU8(contentHpf);
  files['META-INF/container.xml'] = strToU8(containerXml);
  files['META-INF/manifest.xml'] = strToU8(manifestXml);
  return zipSync(files, { level: 6 });
}
