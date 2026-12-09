/**
 * 한글(HWP)·워드에서 여는 표 문서(.docx)를 직접 만든다.
 * 한글에서 서식이 깨지지 않도록 합친 칸 없는 단순한 표, 글꼴은 맑은 고딕.
 * 층마다 한 쪽: 층 이름 → 핀 평면도 그림 → 표(번호·위치·내용·사진 파일 이름·사진).
 */
import { zipSync, strToU8 } from 'fflate';

export interface DocxImage {
  data: Uint8Array;
  ext: 'jpeg' | 'png';
  widthPx: number;
  heightPx: number;
}

export interface DocxRow {
  number: string;
  location: string;
  memo: string;
  fileNames: string[];
  images: DocxImage[];
}

export interface DocxSection {
  title: string;
  plan?: DocxImage;
  rows: DocxRow[];
}

export interface DocxInput {
  title: string;
  subtitle: string;
  sections: DocxSection[];
}

const EMU_PER_CM = 360000;
const TWIP_PER_CM = 567;
const FONT = '맑은 고딕';
/** 한글·숫자 사이 자동 띄어쓰기 끄기(한글에서 '지하 1 층'처럼 벌어지지 않게) */
const NO_AUTOSPACE = '<w:autoSpaceDE w:val="0"/><w:autoSpaceDN w:val="0"/>';

function x(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function runProps(sizeHalfPt: number, bold = false): string {
  return `<w:rPr><w:rFonts w:ascii="${FONT}" w:hAnsi="${FONT}" w:eastAsia="${FONT}" w:cs="${FONT}"/>${bold ? '<w:b/>' : ''}<w:sz w:val="${sizeHalfPt}"/><w:szCs w:val="${sizeHalfPt}"/></w:rPr>`;
}

/** 줄바꿈이 있는 글을 문단 여러 개로 */
function paragraphs(text: string, sizeHalfPt = 19, bold = false, align?: 'center'): string {
  const lines = text.split(/\r?\n/);
  return lines
    .map(
      (line) =>
        `<w:p><w:pPr>${NO_AUTOSPACE}<w:spacing w:before="0" w:after="0" w:line="276" w:lineRule="auto"/>${align ? `<w:jc w:val="${align}"/>` : ''}</w:pPr><w:r>${runProps(sizeHalfPt, bold)}<w:t xml:space="preserve">${x(line)}</w:t></w:r></w:p>`,
    )
    .join('');
}

export function buildDocx(input: DocxInput): Uint8Array {
  const media: { name: string; data: Uint8Array; rid: string }[] = [];
  let docPrId = 1;

  const imageRun = (img: DocxImage, widthCm: number): string => {
    const idx = media.length + 1;
    const name = `image${idx}.${img.ext === 'jpeg' ? 'jpg' : 'png'}`;
    const rid = `rIdImg${idx}`;
    media.push({ name, data: img.data, rid });
    const cx = Math.round(widthCm * EMU_PER_CM);
    const cy = Math.round((cx * img.heightPx) / Math.max(1, img.widthPx));
    const id = docPrId++;
    return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="${id}" name="그림 ${id}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  };

  // 표 칸 너비(합계 17cm = A4 폭 21cm - 좌우 여백 2cm씩)
  const colsCm = [1.2, 3.0, 4.6, 3.8, 4.4];
  const cols = colsCm.map((c) => Math.round(c * TWIP_PER_CM));
  const headers = ['번호', '위치', '내용', '사진 파일 이름', '사진'];

  const cell = (i: number, content: string, shade = false): string =>
    `<w:tc><w:tcPr><w:tcW w:w="${cols[i]}" w:type="dxa"/>${shade ? '<w:shd w:val="clear" w:color="auto" w:fill="E8E8E8"/>' : ''}</w:tcPr>${content || '<w:p/>'}</w:tc>`;

  const tableXml = (rows: DocxRow[]): string => {
    const border = (side: string) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="000000"/>`;
    const head = `<w:tr><w:trPr><w:tblHeader/></w:trPr>${headers.map((h, i) => cell(i, paragraphs(h, 18, true, 'center'), true)).join('')}</w:tr>`;
    const body = rows
      .map((r) => {
        const pics = r.images.map((img) => `<w:p><w:pPr>${NO_AUTOSPACE}<w:spacing w:before="40" w:after="40"/></w:pPr>${imageRun(img, colsCm[4] - 0.4)}</w:p>`).join('');
        return `<w:tr><w:trPr><w:cantSplit/></w:trPr>${[
          cell(0, paragraphs(r.number, 19, true, 'center')),
          cell(1, paragraphs(r.location || '-')),
          cell(2, paragraphs(r.memo || '-')),
          cell(3, paragraphs(r.fileNames.join('\n') || '-', 16)),
          cell(4, pics),
        ].join('')}</w:tr>`;
      })
      .join('');
    return `<w:tbl><w:tblPr><w:tblW w:w="${cols.reduce((a, b) => a + b, 0)}" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(border).join('')}</w:tblBorders><w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${cols.map((c) => `<w:gridCol w:w="${c}"/>`).join('')}</w:tblGrid>${head}${body}</w:tbl>`;
  };

  const pageBreak = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
  let body = paragraphs(input.title, 32, true) + paragraphs(input.subtitle, 20) + '<w:p/>';
  input.sections.forEach((sec, i) => {
    if (i > 0) body += pageBreak;
    body += paragraphs(sec.title, 26, true);
    if (sec.plan) body += `<w:p><w:pPr>${NO_AUTOSPACE}<w:spacing w:before="80" w:after="120"/><w:jc w:val="center"/></w:pPr>${imageRun(sec.plan, 17)}</w:p>`;
    body += sec.rows.length ? tableXml(sec.rows) : paragraphs('이 층에는 핀이 없습니다.', 19);
    body += '<w:p/>';
  });

  const NS =
    'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
  const sect = `<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1020" w:right="1134" w:bottom="1020" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr>`;
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body>${body}${sect}</w:body></w:document>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${FONT}" w:hAnsi="${FONT}" w:eastAsia="${FONT}" w:cs="${FONT}"/><w:sz w:val="19"/><w:szCs w:val="19"/><w:lang w:val="en-US" w:eastAsia="ko-KR"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr>${NO_AUTOSPACE}<w:spacing w:after="0" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style></w:styles>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpg" ContentType="image/jpeg"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`;

  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${media
    .map((m) => `<Relationship Id="${m.rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${m.name}"/>`)
    .join('')}</Relationships>`;

  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${x(input.title)}</dc:title><dc:creator>상어 건축사사무소 현장 점검 기록</dc:creator></cp:coreProperties>`;

  const files: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {
    '[Content_Types].xml': strToU8(contentTypes),
    '_rels/.rels': strToU8(rootRels),
    'docProps/core.xml': strToU8(core),
    'word/document.xml': strToU8(documentXml),
    'word/styles.xml': strToU8(stylesXml),
    'word/_rels/document.xml.rels': strToU8(docRels),
  };
  for (const m of media) files[`word/media/${m.name}`] = [m.data, { level: 0 }];
  return zipSync(files, { level: 6 });
}
