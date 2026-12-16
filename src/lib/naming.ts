/** 이름 규칙 — 층 이름 짐작, 파일 이름 만들기. 화면과 무관한 순수 함수만 둔다. */

/** 도면 파일 이름에서 층 이름을 짐작한다. 예: check_B1.png → 지하1층, 3F.pdf → 3층, RF → 옥상 */
export function guessFloorName(fileName: string): string {
  const stem = fileName.replace(/\.[^.]+$/, '').trim();
  let m = stem.match(/지하\s*(\d+)\s*층/);
  if (m) return `지하${Number(m[1])}층`;
  m = stem.match(/(\d+)\s*층/);
  if (m) return `${Number(m[1])}층`;
  if (/옥상|지붕|옥탑/.test(stem)) return '옥상';
  m = stem.match(/(?:^|[^a-z])b\s*(\d+)\s*f?(?:$|[^a-z0-9])/i);
  if (m) return `지하${Number(m[1])}층`;
  if (/(?:^|[^a-z])(?:rf|r|ph)(?:$|[^a-z0-9])/i.test(stem)) return '옥상';
  m = stem.match(/(?:^|[^a-z0-9])(\d+)\s*f(?:$|[^a-z])/i) || stem.match(/(?:^|[^a-z0-9])f\s*(\d+)(?:$|[^a-z0-9])/i);
  if (m) return `${Number(m[1])}층`;
  const cleaned = stem.replace(/^check[_-]?/i, '').trim();
  return cleaned || '도면';
}

/** 층 순서: 지하 깊은 층 → 지상 → 옥상 → 옥탑 → 지붕 → 그 밖(2000). 「1층 (2)」는 「1층」 바로 뒤, 「4~7층」은 4층 자리 */
export function floorSortKey(name: string): number {
  const dup = name.match(/^(.+) \((\d{1,2})\)$/);
  if (dup) {
    const k = floorSortKey(dup[1]);
    return k < 2000 ? k + Number(dup[2]) / 100 : k;
  }
  let m = name.match(/^지하(\d+)(?:~(?:지하)?\d+)?층$/);
  if (m) return -Number(m[1]) + (name.includes('~') ? 0.005 : 0);
  m = name.match(/^(\d+)(?:~\d+)?층$/);
  if (m) return Number(m[1]) + (name.includes('~') ? 0.005 : 0);
  if (name === '옥상') return 1000;
  m = name.match(/^옥탑(?:(\d+)층|층)?$/);
  if (m) return 1010 + Number(m[1] ?? 0);
  if (/^지붕층?$/.test(name)) return 1100;
  return 2000;
}

const FORBIDDEN = /[\\/:*?"<>|\u0000-\u001f\u007f]/g;

/** 파일 이름에 쓸 수 있게 다듬는다: 금지 글자·빈칸을 빼고 길이를 줄인다. */
export function cleanForFileName(text: string, maxLen = 30): string {
  const s = text
    .normalize('NFC')
    .replace(FORBIDDEN, '')
    .replace(/\s+/g, '')
    .replace(/_+/g, '_')
    .replace(/^[._]+|[._]+$/g, '');
  return Array.from(s).slice(0, maxLen).join('');
}

export function padNumber(n: number, width = 2): string {
  return String(n).padStart(width, '0');
}

const IMAGE_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/gif': 'gif',
};

const AUDIO_EXT: Record<string, string> = {
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'video/webm': 'webm',
  'video/mp4': 'm4a',
};

/** 형식을 모를 때 원래 파일 이름에서 가져와도 되는 확장자(그림·소리만 — 실행 파일 이름이 되지 않게) */
const SAFE_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif', 'gif', 'm4a', 'mp4', 'aac', 'webm', 'ogg', 'oga', 'mp3', 'wav']);

export function extFromMime(mime: string, fallbackName = ''): string {
  const base = (mime || '').split(';')[0].trim().toLowerCase();
  if (IMAGE_EXT[base]) return IMAGE_EXT[base];
  if (AUDIO_EXT[base]) return AUDIO_EXT[base];
  const m = fallbackName.match(/\.([a-z0-9]{1,5})$/i);
  if (m && SAFE_EXT.has(m[1].toLowerCase())) return m[1].toLowerCase();
  if (base.startsWith('audio/')) return 'webm';
  return 'jpg';
}

function pinPrefix(floor: string, number: number, location: string): string {
  const f = cleanForFileName(floor, 12) || '도면';
  const loc = cleanForFileName(location);
  const num = padNumber(number, number >= 100 ? 3 : 2);
  return loc ? `${f}_${num}_${loc}` : `${f}_${num}`;
}

/** 사진 파일 이름: 1층_03_남자화장실천장_1.jpg (층_핀번호_위치_순번) */
export function photoFileName(floor: string, number: number, location: string, index: number, ext: string): string {
  return `${pinPrefix(floor, number, location)}_${index}.${ext}`;
}

/** 녹음 파일 이름: 1층_03_남자화장실천장_녹음1.webm */
export function audioFileName(floor: string, number: number, location: string, index: number, ext: string): string {
  return `${pinPrefix(floor, number, location)}_녹음${index}.${ext}`;
}

/** 같은 경로가 두 번 나오면 뒤에 (2), (3)을 붙여 겹치지 않게 한다. */
export function makeUniquePaths(paths: string[]): string[] {
  const seen = new Map<string, number>();
  const used = new Set<string>();
  return paths.map((p) => {
    const key = p.toLowerCase();
    if (!used.has(key)) {
      used.add(key);
      seen.set(key, 1);
      return p;
    }
    const dot = p.lastIndexOf('.');
    const slash = p.lastIndexOf('/');
    const hasExt = dot > slash + 0 && dot > 0;
    const stem = hasExt ? p.slice(0, dot) : p;
    const ext = hasExt ? p.slice(dot) : '';
    let n = (seen.get(key) ?? 1) + 1;
    let candidate = `${stem}(${n})${ext}`;
    while (used.has(candidate.toLowerCase())) {
      n += 1;
      candidate = `${stem}(${n})${ext}`;
    }
    seen.set(key, n);
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

/** 2026-12-02 → 2026.12.02 */
export function formatDate(iso: string): string {
  return iso.replace(/-/g, '.');
}

export function todayIso(now = new Date()): string {
  const y = now.getFullYear();
  const m = padNumber(now.getMonth() + 1);
  const d = padNumber(now.getDate());
  return `${y}-${m}-${d}`;
}

export function formatDateTime(ms: number): string {
  const d = new Date(ms);
  return `${todayIso(d).replace(/-/g, '.')} ${padNumber(d.getHours())}:${padNumber(d.getMinutes())}`;
}

/** 내보내기 묶음 이름의 공통 부분: 이름_날짜 */
export function projectFileStem(name: string, date: string): string {
  return `${cleanForFileName(name, 40) || '점검'}_${date}`;
}

export function formatBytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))}KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)}MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)}GB`;
}

export function formatDuration(ms: number): string {
  const total = Math.round(ms / 1000);
  return `${Math.floor(total / 60)}:${padNumber(total % 60)}`;
}
