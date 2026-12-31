/** 360 카메라 파일 알아보기: 크기는 앞머리만 읽고, 찍은 시각은 카메라가 붙인 이름을 먼저 본다. */
import { readExifTakenAt } from './exif';
import { takenAtFromName } from './officeImport';

/** JPEG 의 가로·세로(그림을 펼치지 않고 앞머리만 읽는다 — 360 한 장을 펼치면 메모리 480MB). JPEG 이 아니면 null */
export async function jpegSize(file: Blob): Promise<{ width: number; height: number } | null> {
  const read = async (at: number, n: number) => new Uint8Array(await file.slice(at, at + n).arrayBuffer());
  const head = await read(0, 2);
  if (head[0] !== 0xff || head[1] !== 0xd8) return null;
  for (let p = 2, i = 0; p + 4 <= file.size && i < 2000; i++) {
    const b = await read(p, 9);
    if (b.length < 4 || b[0] !== 0xff) return null;
    const m = b[1];
    if (m === 0xff) {
      p += 1; // 채움 글자
      continue;
    }
    if (m === 0xda || m === 0xd9) return null;
    // SOF0~15 가운데 표(DHT c4 · JPG c8 · DAC cc)는 크기가 아니다
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return b.length < 9 ? null : { height: (b[5] << 8) | b[6], width: (b[7] << 8) | b[8] };
    const len = (b[2] << 8) | b[3];
    if (len < 2) return null;
    p += 2 + len;
  }
  return null;
}

/** 360 사진은 가로가 세로의 꼭 두 배다 */
export const is360 = (s: { width: number; height: number }): boolean => s.width >= 2000 && Math.abs(s.width / s.height - 2) < 0.01;

/** 360 카메라가 붙인 이름 「IMG_20261230_101432_00_012.jpg」 — 내보내는 프로그램이 사진 속 시각을 바꿔도 이름은 찍은 때다 */
const CAMERA_NAME = /^IMG_\d{8}_\d{6}_\d{2}_\d{2,}/i;
export const isCameraName = (name: string): boolean => CAMERA_NAME.test(name);
export async function panoTakenAt(file: Blob, name: string): Promise<number | null> {
  return (isCameraName(name) ? takenAtFromName(name) : null) ?? (await readExifTakenAt(file)) ?? takenAtFromName(name);
}

/** raw = 카메라 안에서만 쓰는 파일(.insp·.dng) · not360 = 보통 사진·동영상 · big = 너무 큼 */
export type PanoBad = 'raw' | 'not360' | 'big';
export async function checkPanoFile(file: Blob, name: string, maxBytes: number): Promise<PanoBad | null> {
  if (/\.(insp|dng|insv)$/i.test(name)) return 'raw';
  if (file.size > maxBytes) return 'big';
  const size = await jpegSize(file).catch(() => null);
  return size && is360(size) ? null : 'not360';
}
