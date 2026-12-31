/** 브라우저에서 360 원본 다루기: 돌려 볼 그림 만들기, 보는 쪽 잘라 내기. 계산은 lib/panoView.ts */
import { clearest, cutSize, flatten, needed, type Look } from './panoView';

const canvasOf = (width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] => {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('그림을 펼칠 메모리가 모자라요. 다른 창을 닫고 다시 해 주세요.');
  return [c, ctx];
};
const free = (c: HTMLCanvasElement) => void (c.width = c.height = 0);

/**
 * 돌려 볼 그림(가로 8192 까지). 원본 그대로 화면에 올리면 그래픽 메모리가 모자란 PC 가 있다.
 * 휴대폰은 4096 으로 부른다 — 아이폰은 캔버스 하나가 약 1,670만 칸을 넘으면 말없이 빈 그림이 된다
 */
export async function panoCanvas(blob: Blob, size: { width: number; height: number }, maxWidth = 8192): Promise<HTMLCanvasElement> {
  const width = Math.min(maxWidth, size.width);
  const height = Math.round(width / 2);
  const bmp = await createImageBitmap(blob, { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' });
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  c.getContext('2d')!.drawImage(bmp, 0, 0);
  bmp.close();
  return c;
}

/**
 * 목록에 보일 보통 사진 한 장. 360 사진을 그대로 펼치면 벽과 문이 휘어 어디인지 알아보기 어렵다(2026-12-31 사장님).
 * 펼친 그림은 어디에도 보이지 않는다: 목록은 이 사진, 그 밖에는 돌려 보기(PanoStage).
 */
export async function plainView(blob: Blob): Promise<{ jpeg: Blob; yaw: number }> {
  const pano = { width: 1600, height: 800 };
  const bmp = await createImageBitmap(blob, { resizeWidth: pano.width, resizeHeight: pano.height, resizeQuality: 'medium' });
  const [c, ctx] = canvasOf(pano.width, pano.height);
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  const [s, sx] = canvasOf(360, 180);
  sx.drawImage(c, 0, 0, 360, 180);
  const yaw = clearest({ data: sx.getImageData(0, 0, 360, 180).data, width: 360, height: 180 });
  free(s);
  const out = { width: 480, height: 320 };
  const data = flatten({ data: ctx.getImageData(0, 0, pano.width, pano.height).data, ...pano }, { x: 0, y: 0 }, { yaw, pitch: 0, hfov: 95 }, out, pano);
  free(c);
  const [t, tx] = canvasOf(out.width, out.height);
  tx.putImageData(new ImageData(data as Uint8ClampedArray<ArrayBuffer>, out.width, out.height), 0, 0);
  const jpeg = await toJpeg(t, 0.85);
  free(t);
  return { jpeg, yaw };
}

/** 보는 쪽을 원본에서 잘라 보통 사진으로. aspect = 가로 ÷ 세로 */
export async function cutPano(blob: Blob, look: Look, aspect: number): Promise<{ jpeg: Blob; thumb: Blob; width: number; height: number }> {
  const bmp = await createImageBitmap(blob);
  const pano = { width: bmp.width, height: bmp.height };
  const out = cutSize(pano.width, look.hfov, aspect);
  const box = needed(look, out, pano);
  const [part, ctx] = canvasOf(box.width, box.height);
  // 그림의 왼쪽 끝과 오른쪽 끝은 이어져 있다 → 끝을 넘는 칸은 두 번 나눠 그린다
  for (const shift of [-pano.width, 0, pano.width]) {
    const left = shift - box.x;
    if (left < box.width && left + pano.width > 0) ctx.drawImage(bmp, left, -box.y);
  }
  bmp.close();
  const px = ctx.getImageData(0, 0, box.width, box.height).data;
  // 메모리가 모자라면 오류 없이 빈 그림이 되는 기기가 있다 → 까만 사진을 보고서에 넣지 않는다(JPG 는 늘 꽉 찬 색)
  if (!px[4 * (Math.floor(box.height / 2) * box.width + Math.floor(box.width / 2)) + 3]) throw new Error('이 기기에서는 사진을 자르지 못했어요. 사무실 PC에서 잘라 주세요.');
  const data = flatten({ data: px, width: box.width, height: box.height }, box, look, out, pano);
  free(part);
  const [c, cx] = canvasOf(out.width, out.height);
  cx.putImageData(new ImageData(data as Uint8ClampedArray<ArrayBuffer>, out.width, out.height), 0, 0);
  const jpeg = await toJpeg(c, 0.92);
  const tw = Math.min(480, out.width);
  const [t, tx] = canvasOf(tw, Math.round(tw / aspect));
  tx.imageSmoothingQuality = 'high';
  tx.drawImage(c, 0, 0, t.width, t.height);
  const thumb = await toJpeg(t, 0.8);
  free(c);
  free(t);
  return { jpeg, thumb, ...out };
}

const toJpeg = (c: HTMLCanvasElement, q: number) => new Promise<Blob>((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('사진을 만들지 못했어요. 다시 눌러 주세요.'))), 'image/jpeg', q));
