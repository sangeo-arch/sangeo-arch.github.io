/** 브라우저에서 그림 다루기: 크기 재기, 작은 그림 만들기, PDF 도면을 그림으로 바꾸기. */

function loadImage(blob: Blob): Promise<HTMLImageElement> {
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
}

/**
 * PDF 쪽마다 그림(PNG)으로 바꾼다. 긴 변 4,000px — 휴대폰에서 크게 키워도 선이 또렷하고,
 * 아이폰 그림 크기 한도(약 1,670만 화소) 안에 든다.
 */
export async function pdfToImages(file: Blob, onProgress?: (done: number, total: number) => void): Promise<RenderedPage[]> {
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
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(4000 / Math.max(base.width, base.height), Math.sqrt(16_000_000 / (base.width * base.height)));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas, viewport, background: '#ffffff' }).promise;
      const blob = await canvasToBlob(canvas, 'image/png');
      out.push({ page: i, blob, width: canvas.width, height: canvas.height });
      canvas.width = canvas.height = 0;
      page.cleanup();
      onProgress?.(i, doc.numPages);
    }
  } finally {
    await task.destroy();
  }
  return out;
}

export interface PinMark {
  number: number;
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
    const label = String(p.number);
    const size = label.length >= 3 ? r * 0.85 : label.length === 2 ? r * 1.0 : r * 1.15;
    ctx.font = `700 ${Math.round(size)}px "Noto Sans KR", "Malgun Gothic", sans-serif`;
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, cx, cy + r * 0.04);
  }
}
