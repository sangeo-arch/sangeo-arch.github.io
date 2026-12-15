/**
 * 사무실(PC)에서 내려받는 보고서용 자료.
 *   사진/<층>/<층_번호_위치_순번>.jpg   원본 사진(이름만 바꿈)
 *   평면도/<층>_핀평면도.png           핀 번호를 찍은 도면
 *   녹음/<층>/<층_번호_위치_녹음N>.webm
 *   사진대지_<이름>.hwpx              한글 2022에서 바로 여는 사진대지(평면도 + 표 + 사진)
 *   점검표_<이름>.docx                워드(한컴오피스에서는 한워드)로 여는 같은 표
 *   점검표_<이름>.csv                 엑셀용 표
 */
import { buildDocx, type DocxImage, type DocxInput } from './docx';
import { buildHwpx } from './hwpx';
import { renderPinnedPlan, resizeToJpeg } from './images';
import { formatDate, projectFileStem } from './naming';
import { buildCsv, buildReport, rowNumber, type ReportSheet } from './report';
import { isNoPlan, type ProjectData } from './types';
import { locationLabel, recordText } from './record';
import { buildStoredZip, type ZipInput } from './zip';

export type Progress = (label: string, done: number, total: number) => void;

export function deliverableNames(data: ProjectData) {
  const stem = projectFileStem(data.project.name, data.project.date);
  return {
    all: `보고서자료_${stem}.zip`,
    photos: `원본사진_${stem}.zip`,
    plans: `핀평면도_${stem}.zip`,
    hwpx: `사진대지_${stem}.hwpx`,
    docx: `점검표_${stem}.docx`,
    csv: `점검표_${stem}.csv`,
  };
}

function pinMarks(rs: ReportSheet) {
  return rs.rows.filter((r) => !r.unplaced).map((r) => ({ number: r.pin.number, label: r.label, x: r.pin.x, y: r.pin.y }));
}

export async function buildPlanImages(report: ReportSheet[], onProgress?: Progress): Promise<ZipInput[]> {
  const out: ZipInput[] = [];
  let i = 0;
  for (const rs of report) {
    // 도면 없는 곳은 그릴 그림이 없다
    if (!isNoPlan(rs.sheet)) {
      const { blob } = await renderPinnedPlan(rs.sheet.blob, pinMarks(rs));
      out.push({ path: rs.planPath, data: blob });
    }
    onProgress?.('핀 평면도 그리는 중', ++i, report.length);
  }
  return out;
}

export function photoEntries(report: ReportSheet[]): ZipInput[] {
  return report.flatMap((rs) =>
    rs.rows.flatMap((r) => r.photos.map((p) => ({ path: p.path, data: p.photo.blob, modified: new Date(p.photo.takenAt || p.photo.createdAt) }))),
  );
}

export function audioEntries(report: ReportSheet[]): ZipInput[] {
  return report.flatMap((rs) =>
    rs.rows.flatMap((r) => r.audios.map((a) => ({ path: a.path, data: a.audio.blob, modified: new Date(a.audio.createdAt) }))),
  );
}

async function toDocxImage(blob: Blob, maxSide: number, keepPng = false): Promise<DocxImage> {
  if (keepPng) {
    // 핀 평면도: 선이 또렷하게 PNG 그대로(너무 크면 줄인 JPEG)
    const img = await createImageBitmap(blob);
    const { width, height } = img;
    img.close();
    if (Math.max(width, height) <= maxSide) return { data: new Uint8Array(await blob.arrayBuffer()), ext: 'png', widthPx: width, heightPx: height };
  }
  const r = await resizeToJpeg(blob, maxSide, 0.85);
  return { data: new Uint8Array(await r.blob.arrayBuffer()), ext: 'jpeg', widthPx: r.width, heightPx: r.height };
}

/** 핀이 있는 층만(보고서에 넣을 평면도·표). 핀이 하나도 없으면 빈 목록 */
export function sheetsWithPins(report: ReportSheet[]): ReportSheet[] {
  return report.filter((rs) => rs.rows.length > 0);
}

export class NothingToExportError extends Error {
  constructor() {
    super('아직 핀이 없어요. 현장에서 핀을 찍은 뒤 내려받아 주세요.');
  }
}

/**
 * 표 문서(.docx)·사진대지(.hwpx)가 같이 쓰는 내용: 층마다 핀 평면도 + 표(작은 사진 포함).
 * 사진을 줄이는 일이 가장 오래 걸리므로 「전부 받기」에서는 한 번만 만들어 두 문서에 같이 쓴다.
 */
export async function buildReportDoc(data: ProjectData, fullReport: ReportSheet[], onProgress?: Progress, planBlobs?: Map<string, Blob>): Promise<DocxInput> {
  const report = sheetsWithPins(fullReport);
  if (!report.length) throw new NothingToExportError();
  const empty = fullReport.filter((rs) => rs.rows.length === 0).map((rs) => rs.sheet.name);
  const totalPhotos = report.reduce((s, rs) => s + rs.rows.reduce((t, r) => t + r.photos.length, 0), 0) + report.length;
  let done = 0;
  const sections = [];
  for (const rs of report) {
    let plan: DocxImage | undefined;
    if (!isNoPlan(rs.sheet)) try {
      const planBlob = planBlobs?.get(rs.sheet.id) ?? (await renderPinnedPlan(rs.sheet.blob, pinMarks(rs))).blob;
      plan = await toDocxImage(planBlob, 3000, true);
    } catch {
      plan = undefined; // 도면을 못 그려도 표는 만든다
    }
    onProgress?.('보고서 문서 만드는 중', ++done, totalPhotos);
    const rows = [];
    for (const r of rs.rows) {
      const images: DocxImage[] = [];
      const noPreview: string[] = [];
      for (const p of r.photos) {
        try {
          images.push(await toDocxImage(p.photo.blob, 1000));
        } catch {
          // 브라우저가 못 여는 사진(HEIC 등) — 표에는 이름만 남기고 계속
          noPreview.push(p.fileName);
        }
        onProgress?.('보고서 문서 만드는 중', ++done, totalPhotos);
      }
      rows.push({
        number: rowNumber(r),
        location: locationLabel(r.pin),
        // 메모 + 잰 값 + 확인 방법(직접이 아니면) + 위치 낱말
        memo: recordText(r.pin),
        fileNames: r.photos.map((p) => (noPreview.includes(p.fileName) ? `${p.fileName} (${p.photo.blob.size ? '미리보기 없음 — 원본 사진 폴더에서 확인' : '사진 파일을 받지 못함'})` : p.fileName)),
        images,
      });
    }
    sections.push({ title: rs.sheet.name, plan, rows });
  }
  const pinCount = report.reduce((s, rs) => s + rs.rows.filter((r) => !r.unplaced).length, 0);
  const photoCount = totalPhotos - report.length;
  return {
    title: `${data.project.name} 정기 점검 기록`,
    subtitle:
      `점검일 ${formatDate(data.project.date)} · 핀 ${pinCount}곳 · 사진 ${photoCount}장` + (empty.length ? `\n핀이 없는 층: ${empty.join(', ')}` : ''),
    sections,
  };
}

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const HWPX_MIME = 'application/hwp+zip';
const docxBlob = (doc: DocxInput) => new Blob([buildDocx(doc) as BlobPart], { type: DOCX_MIME });
const hwpxBlob = (doc: DocxInput) => new Blob([buildHwpx(doc) as BlobPart], { type: HWPX_MIME });

export async function buildDocxBlob(data: ProjectData, fullReport: ReportSheet[], onProgress?: Progress, planBlobs?: Map<string, Blob>): Promise<Blob> {
  return docxBlob(await buildReportDoc(data, fullReport, onProgress, planBlobs));
}

/** 한글 2022에서 바로 여는 사진대지(.hwpx) */
export async function buildHwpxBlob(data: ProjectData, fullReport: ReportSheet[], onProgress?: Progress, planBlobs?: Map<string, Blob>): Promise<Blob> {
  return hwpxBlob(await buildReportDoc(data, fullReport, onProgress, planBlobs));
}

export async function buildPhotosZip(data: ProjectData, onProgress?: Progress): Promise<Blob> {
  const entries = photoEntries(buildReport(data));
  if (!entries.length) throw new Error('아직 사진이 없어요.');
  return buildStoredZip(entries, (d, t) => onProgress?.('사진 묶는 중', d, t));
}

export async function buildPlansZip(data: ProjectData, onProgress?: Progress): Promise<Blob> {
  const report = sheetsWithPins(buildReport(data));
  if (!report.length) throw new NothingToExportError();
  const plans = await buildPlanImages(report, onProgress);
  if (!plans.length) throw new Error('핀 평면도가 없어요. 기록이 모두 도면 없는 곳에 있어요.');
  return buildStoredZip(plans);
}

/** 전부 한꺼번에 */
export async function buildAllZip(data: ProjectData, onProgress?: Progress): Promise<Blob> {
  const fullReport = buildReport(data);
  const report = sheetsWithPins(fullReport);
  if (!report.length) throw new NothingToExportError();
  const names = deliverableNames(data);
  const plans = await buildPlanImages(report, onProgress);
  const planBlobs = new Map(plans.map((pl) => [report.find((rs) => rs.planPath === pl.path)!.sheet.id, pl.data]));
  const doc = await buildReportDoc(data, fullReport, onProgress, planBlobs);
  const entries: ZipInput[] = [
    { path: names.hwpx, data: hwpxBlob(doc) },
    { path: names.docx, data: docxBlob(doc) },
    { path: names.csv, data: buildCsv(report) },
    ...plans,
    ...photoEntries(report),
    ...audioEntries(report),
  ];
  return buildStoredZip(entries, (d, t) => onProgress?.('파일 묶는 중', d, t));
}
