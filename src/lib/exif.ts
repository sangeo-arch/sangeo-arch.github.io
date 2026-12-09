/**
 * JPEG 사진 속 촬영 시각(EXIF DateTimeOriginal) 읽기. 앞부분 256KB만 읽는다.
 * 앨범·카카오톡으로 받은 사진은 파일 시각이 "받은 때"라서, 찍은 때를 알려면 이 값을 봐야 한다.
 * 시각대(OffsetTimeOriginal)가 있으면 반영, 없으면 이 기기의 시각대로 본다. 못 읽으면 null.
 */
export async function readExifTakenAt(file: Blob): Promise<number | null> {
  try {
    const buf = new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer());
    return parseExifTakenAt(buf);
  } catch {
    return null;
  }
}

export function parseExifTakenAt(b: Uint8Array): number | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let p = 2;
  while (p + 4 <= b.length) {
    if (b[p] !== 0xff) return null;
    const marker = b[p + 1];
    if (marker === 0xda || marker === 0xd9) return null; // 그림 데이터 시작 — EXIF 없음
    const len = (b[p + 2] << 8) | b[p + 3];
    if (len < 2) return null;
    if (marker === 0xe1 && p + 10 <= b.length && b[p + 4] === 0x45 && b[p + 5] === 0x78 && b[p + 6] === 0x69 && b[p + 7] === 0x66) {
      return fromTiff(b, p + 10, Math.min(b.length, p + 2 + len));
    }
    p += 2 + len;
  }
  return null;
}

function fromTiff(b: Uint8Array, t: number, end: number): number | null {
  if (t + 8 > end) return null;
  const le = b[t] === 0x49 && b[t + 1] === 0x49;
  if (!le && !(b[t] === 0x4d && b[t + 1] === 0x4d)) return null;
  const u16 = (o: number) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
  const u32 = (o: number) => (le ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000 : b[o] * 0x1000000 + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]));
  const ascii = (o: number, n: number) => {
    let s = '';
    for (let i = 0; i < n && o + i < end; i++) {
      const c = b[o + i];
      if (c === 0) break;
      s += String.fromCharCode(c);
    }
    return s;
  };
  const readIfd = (off: number): Map<number, { type: number; count: number; valueOff: number }> => {
    const m = new Map<number, { type: number; count: number; valueOff: number }>();
    const at = t + off;
    if (at + 2 > end) return m;
    const n = u16(at);
    for (let i = 0; i < n && at + 2 + i * 12 + 12 <= end; i++) {
      const e = at + 2 + i * 12;
      const type = u16(e + 2);
      const count = u32(e + 4);
      // 4바이트보다 길면 값이 다른 곳에 있다
      const size = (type === 2 || type === 1 || type === 7 ? 1 : type === 3 ? 2 : 4) * count;
      m.set(u16(e), { type, count, valueOff: size > 4 ? t + u32(e + 8) : e + 8 });
    }
    return m;
  };
  const ifd0 = readIfd(u32(t + 4));
  const exifPtr = ifd0.get(0x8769);
  if (!exifPtr) return null;
  const exif = readIfd(u32(exifPtr.valueOff));
  // 찍은 때(0x9003) → 디지털로 만든 때(0x9004) → 파일 시각(0x0132). 시각대 칸은 각각 0x9011·0x9012·0x9010.
  const pick = exif.has(0x9003) ? { dt: exif.get(0x9003)!, tz: 0x9011 } : exif.has(0x9004) ? { dt: exif.get(0x9004)!, tz: 0x9012 } : ifd0.has(0x0132) ? { dt: ifd0.get(0x0132)!, tz: 0x9010 } : null;
  if (!pick) return null;
  const s = ascii(pick.dt.valueOff, pick.dt.count);
  const m = s.match(/^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  const [y, mo, d, h, mi, se] = m.slice(1).map(Number);
  const daysInMonth = new Date(y, mo, 0).getDate();
  if (y < 1990 || y > new Date().getFullYear() + 1 || mo < 1 || mo > 12 || d < 1 || d > daysInMonth || h > 23 || mi > 59 || se > 59) return null;
  const off = exif.get(pick.tz);
  const tz = off ? ascii(off.valueOff, off.count).match(/^([+-])(\d{2}):(\d{2})$/) : null;
  if (tz) {
    const sign = tz[1] === '-' ? -1 : 1;
    return Date.UTC(y, mo - 1, d, h, mi, se) - sign * (Number(tz[2]) * 60 + Number(tz[3])) * 60000;
  }
  return new Date(y, mo - 1, d, h, mi, se).getTime();
}
