/** 브라우저에서 그림 다루기: 크기 재기, 작은 그림 만들기, PDF 도면을 그림으로 바꾸기. */

export function loadImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('그림을 열 수 없어요. JPG·PNG 그림인지 확인해 주세요.'));
    };
    img.src = url;
  });
}

export async function imageSize(blob: Blob): Promise<{ width: number; height: number }> {
  const img = await loadImage(blob);
  return { width: img.naturalWidth, height: img.naturalHeight };
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('그림을 만들 수 없어요. 그림이 너무 클 수 있어요.'))), type, quality);
  });
}

/** 긴 변을 maxSide 이하로 줄인 JPEG (사진 방향 정보는 브라우저가 반영) */
export async function resizeToJpeg(blob: Blob, maxSide: number, quality = 0.82): Promise<{ blob: Blob; width: number; height: number }> {
  const img = await loadImage(blob);
  const w0 = img.naturalWidth;
  const h0 = img.naturalHeight;
  const scale = Math.min(1, maxSide / Math.max(w0, h0));
  const w = Math.max(1, Math.round(w0 * scale));
  const h = Math.max(1, Math.round(h0 * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, w, h);
  const out = await canvasToBlob(canvas, 'image/jpeg', quality);
  canvas.width = canvas.height = 0;
  return { blob: out, width: w, height: h };
}

export async function makeThumb(blob: Blob): Promise<Blob> {
  return (await resizeToJpeg(blob, 480, 0.8)).blob;
}

/** pdf.js 글꼴·cMap·wasm — 바깥 CDN 이 아니라 앱 안 pdfjs/ 폴더(vite.config.ts pdfjsAssets) */
const pdfjsBase = () => new URL('./pdfjs/', document.baseURI).href;

export interface RenderedPage {
  page: number;
  blob: Blob;
  width: number;
  height: number;
  /** 쪽에 들어 있는 글자 줄(캐드에서 바로 만든 PDF 만. 스캔한 PDF 는 빈 목록) */
  lines?: string[];
}

/**
 * PDF 쪽마다 그림(PNG)으로 바꾼다. 긴 변 4,000px — 휴대폰에서 크게 키워도 선이 또렷하고,
 * 아이폰 그림 크기 한도(약 1,670만 화소) 안에 든다.
 */
export async function pdfToImages(file: Blob, onProgress?: (done: number, total: number) => void): Promise<RenderedPage[]> {
  return (await renderPdf(file, { maxSide: 4000, maxPixels: 16_000_000, mime: 'image/png', withText: true }, onProgress)).pages;
}

/**
 * 사무실에서 올리는 서류 PDF(2026-12-11). 먼저 작은 그림으로 쪽을 보여 주고(pdfPreview) 고른 쪽만 크게 바꾼다(pdfPagesAt).
 * 크게 = 긴 변 2,000px·400만 화소까지·JPG 품질 0.85 — 글자가 읽히고 한 쪽 1MB 안팎. 원본 PDF 는 따로 보관.
 */
export async function pdfPreview(file: Blob, maxPages: number, onProgress?: (done: number, total: number) => void): Promise<{ pages: RenderedPage[]; total: number }> {
  return renderPdf(file, { maxSide: 360, maxPixels: 200_000, mime: 'image/jpeg', quality: 0.7, maxPages }, onProgress);
}
export async function pdfPagesAt(file: Blob, pages: number[], onProgress?: (done: number, total: number) => void): Promise<RenderedPage[]> {
  return (await renderPdf(file, { maxSide: 2000, maxPixels: 4_000_000, mime: 'image/jpeg', quality: 0.85, only: pages }, onProgress)).pages;
}

interface RenderOpts {
  maxSide: number;
  maxPixels: number;
  mime: 'image/png' | 'image/jpeg';
  quality?: number;
  maxPages?: number;
  /** 이 쪽들만(1부터) */
  only?: number[];
  /** 글자 줄도 함께(층 이름 찾기용) */
  withText?: boolean;
}

/** 같은 높이에 놓인 글자 조각을 왼쪽부터 이어 한 줄로. 멀리 떨어진 글자는 다른 줄로 본다(나란히 놓인 두 도면의 제목) */
export function joinTextLines(items: readonly { str: string; transform: number[]; height: number; width?: number }[]): string[] {
  const rows: { y: number; h: number; parts: { x: number; end: number; s: string }[] }[] = [];
  for (const it of items) {
    if (!it.str.trim()) continue;
    const [, , , , x, y] = it.transform;
    const h = it.height || Math.hypot(it.transform[2], it.transform[3]) || 1;
    const row = rows.find((r) => Math.abs(r.y - y) < Math.min(r.h, h) * 0.5);
    const part = { x, end: x + (it.width || it.str.length * h), s: it.str };
    if (row) row.parts.push(part);
    else rows.push({ y, h, parts: [part] });
  }
  return rows.flatMap((r) => {
    const lines: string[] = [];
    let end = Infinity;
    for (const p of r.parts.sort((a, b) => a.x - b.x)) {
      if (lines.length && p.x - end < r.h * 5) lines[lines.length - 1] += ` ${p.s}`;
      else lines.push(p.s);
      end = p.end;
    }
    return lines;
  });
}

async function renderPdf(file: Blob, o: RenderOpts, onProgress?: (done: number, total: number) => void): Promise<{ pages: RenderedPage[]; total: number }> {
  const pdfjs = await import('pdfjs-dist');
  const workerUrl = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const data = new Uint8Array(await file.arrayBuffer());
  const base = pdfjsBase();
  const task = pdfjs.getDocument({
    data,
    cMapUrl: `${base}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${base}standard_fonts/`,
    wasmUrl: `${base}wasm/`,
    iccUrl: `${base}iccs/`,
  });
  let doc;
  try {
    doc = await task.promise;
  } catch {
    await task.destroy();
    throw new Error('PDF를 열 수 없어요. 암호가 걸렸거나 손상된 파일인지 확인해 주세요.');
  }
  const out: RenderedPage[] = [];
  const total = doc.numPages;
  const list = o.only ? o.only.filter((n) => Number.isInteger(n) && n >= 1 && n <= total) : Array.from({ length: Math.min(total, o.maxPages ?? total) }, (_, k) => k + 1);
  try {
    for (const [k, i] of list.entries()) {
      const page = await doc.getPage(i);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(o.maxSide / Math.max(base.width, base.height), Math.sqrt(o.maxPixels / (base.width * base.height)));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas, viewport, background: '#ffffff' }).promise;
      const blob = await canvasToBlob(canvas, o.mime, o.quality);
      let lines: string[] | undefined;
      if (o.withText) {
        // 글자를 못 꺼내도 그림은 쓴다
        const text = await page.getTextContent().catch(() => null);
        lines = joinTextLines((text?.items ?? []).filter((t) => 'str' in t));
      }
      out.push({ page: i, blob, width: canvas.width, height: canvas.height, lines });
      canvas.width = canvas.height = 0;
      page.cleanup();
      onProgress?.(k + 1, list.length);
    }
  } finally {
    await task.destroy();
  }
  return { pages: out, total };
}

export interface PinMark {
  number: number;
  /** 번호 대신 쓸 글자(「1-2」) */
  label?: string;
  x: number;
  y: number;
}

/** 도면 위에 핀 번호를 그린 PNG. 원래 도면 해상도 그대로(너무 크면 긴 변 8,000px로). */
export async function renderPinnedPlan(sheetBlob: Blob, pins: PinMark[]): Promise<{ blob: Blob; width: number; height: number }> {
  const img = await loadImage(sheetBlob);
  const scale = Math.min(1, 8000 / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.round(img.naturalWidth * scale);
  const h = Math.round(img.naturalHeight * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  drawPins(ctx, w, h, pins);
  const blob = await canvasToBlob(canvas, 'image/png');
  canvas.width = canvas.height = 0;
  return { blob, width: w, height: h };
}

export function drawPins(ctx: CanvasRenderingContext2D, w: number, h: number, pins: PinMark[]): void {
  const r = Math.max(11, Math.min(64, Math.round(Math.min(w, h) * 0.016)));
  for (const p of pins) {
    const cx = p.x * w;
    const cy = p.y * h;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = '#006f95';
    ctx.fill();
    ctx.lineWidth = Math.max(2, r * 0.18);
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    const label = p.label ?? String(p.number);
    const size = label.length >= 3 ? r * 0.85 : label.length === 2 ? r * 1.0 : r * 1.15;
    ctx.font = `700 ${Math.round(size)}px "Noto Sans KR", "Malgun Gothic", sans-serif`;
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, cx, cy + r * 0.04);
  }
}
