/**
 * 도면 그림에서 층 이름 읽기(2026-12-16). 모두 이 휴대폰 안에서 읽는다 — 도면을 바깥으로 보내지 않는다.
 * 글자 읽기 부품(tesseract.js, 한글)은 도면을 넣을 때만 앱 안 `ocr/` 폴더에서 받는다(약 5MB, 한 번 받으면 저장).
 * 인터넷이 없어 부품을 못 받거나 오래 걸리면 조용히 넘어간다 — 층 이름은 사람이 적으면 된다.
 */
import type { Worker as OcrWorker } from 'tesseract.js';
import { floorsInLines } from './floorTitle';
import { loadImage } from './images';

const ocrBase = () => new URL(`./${__OCR_DIR__}`, document.baseURI).href;
const LOAD_MS = 30_000;
const PAGE_MS = 25_000;
/** 이 크기로 줄여 읽는다(긴 변). 3,000px 보다 빠르고 정확도는 같았다(인쇄된 도면 11쪽 시험) */
const LONG_SIDE = 2400;

const within = <T>(p: Promise<T>, ms: number): Promise<T> =>
  new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('글자 읽기가 오래 걸려 그만둠')), ms);
    p.then(resolve, reject).finally(() => clearTimeout(t));
  });

export interface FloorReader {
  /** 층 이름. 못 찾았거나 한 장에 여러 층이면 null */
  read(plan: Blob): Promise<string | null>;
  close(): void;
}

export async function openFloorReader(): Promise<FloorReader> {
  const { createWorker, PSM } = await import('tesseract.js');
  const base = ocrBase();
  const starting = createWorker(['kor'], 1, {
    workerPath: `${base}/worker.min.js`,
    corePath: base,
    langPath: base,
    workerBlobURL: false,
    cacheMethod: 'none',
    gzip: true,
    errorHandler: (e: unknown) => console.warn('글자 읽기', e),
  });
  let worker: OcrWorker;
  try {
    worker = await within(starting, LOAD_MS);
  } catch (e) {
    void starting.then((w) => w.terminate()).catch(() => {});
    throw e;
  }
  await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT, user_defined_dpi: '300' });

  const readLines = async (canvas: HTMLCanvasElement, leftCut: boolean): Promise<string[]> => {
    const { data } = await worker.recognize(canvas);
    // 띠 왼쪽 끝에 걸린 줄은 앞 글자가 잘렸을 수 있어 버린다(「지하1층」 → 「1층」)
    return data.lines.filter((l) => !leftCut || l.bbox.x0 > 3).map((l) => l.text);
  };

  const readOnce = async (plan: Blob): Promise<string | null> => {
    const img = await loadImage(plan);
    const w0 = img.naturalWidth;
    const h0 = img.naturalHeight;
    const scale = Math.min(1.5, LONG_SIDE / Math.max(w0, h0));
    /** 도면을 시계 방향으로 turn×90° 돌려 놓고, 그중 한 칸(비율)만 그린다 */
    const crop = (turn: 0 | 1 | 3, x: number, y: number, w: number, h: number): HTMLCanvasElement => {
      const W = Math.round((turn ? h0 : w0) * scale);
      const H = Math.round((turn ? w0 : h0) * scale);
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(w * W));
      c.height = Math.max(1, Math.round(h * H));
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.imageSmoothingQuality = 'high';
      ctx.translate(-x * W, -y * H);
      if (turn === 1) ctx.transform(0, 1, -1, 0, W, 0);
      if (turn === 3) ctx.transform(0, -1, 1, 0, 0, H);
      ctx.drawImage(img, 0, 0, w0 * scale, h0 * scale);
      return c;
    };
    const look = async (parts: [HTMLCanvasElement, boolean][]): Promise<string[]> => {
      const lines: string[] = [];
      for (const [c, cut] of parts) {
        lines.push(...(await readLines(c, cut)));
        c.width = c.height = 0;
      }
      return floorsInLines(lines);
    };
    // 제목은 거의 아래쪽(도면 이름)이나 오른쪽(표제란)에 있다. 거기부터 읽고, 없을 때만 넓게 본다
    const strips = (turn: 0 | 1 | 3): Promise<string[]> =>
      look([
        [crop(turn, 0, 0.78, 1, 0.22), false],
        [crop(turn, 0.76, 0, 0.24, 1), true],
      ]);
    let found = await strips(0);
    if (!found.length && h0 > w0 * 1.15) {
      // 세로로 들어온 쪽: 가로 도면이 누워 있을 수 있다
      found = await strips(1);
      if (!found.length) found = await strips(3);
    }
    if (!found.length) found = await look([[crop(0, 0, 0, 1, 1), false]]);
    return found.length === 1 ? found[0] : null;
  };

  return {
    read: (plan) => within(readOnce(plan), PAGE_MS),
    close: () => void worker.terminate().catch(() => {}),
  };
}
