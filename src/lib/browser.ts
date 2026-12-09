/** 브라우저 기능 묶음: 파일 저장·공유, 그림 주소, 저장 공간, 클립보드. */

/** Blob 화면 주소를 같은 key로 한 번만 만든다(메모리 아끼기). */
const urlCache = new Map<string, { blob: Blob; url: string }>();

export function blobUrl(key: string, blob: Blob): string {
  const hit = urlCache.get(key);
  // 저장소에서 다시 읽으면 같은 내용이라도 Blob 객체가 새로 생긴다 → 크기·종류가 같으면 그대로 쓴다
  // (큰 도면을 저장할 때마다 다시 그리지 않게). 내용이 바뀌는 그림은 key 에 바뀐 시각을 넣는다.
  if (hit && (hit.blob === blob || (hit.blob.size === blob.size && hit.blob.type === blob.type))) return hit.url;
  if (hit) URL.revokeObjectURL(hit.url);
  const url = URL.createObjectURL(blob);
  urlCache.set(key, { blob, url });
  return url;
}

export function releaseUrls(prefix = ''): void {
  for (const [k, v] of urlCache) {
    if (k.startsWith(prefix)) {
      URL.revokeObjectURL(v.url);
      urlCache.delete(k);
    }
  }
}

/** 파일 내려받기(휴대폰은 '다운로드' 폴더, PC는 내려받기 폴더) */
export function saveFile(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  // 큰 파일은 저장이 시작될 때까지 시간이 걸리므로 넉넉히 기다렸다가 주소를 푼다.
  setTimeout(() => URL.revokeObjectURL(url), 5 * 60 * 1000);
}

export function canShareFile(blob: Blob, fileName: string, type = 'application/zip'): boolean {
  try {
    const file = new File([blob], fileName, { type });
    return typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] });
  } catch {
    return false;
  }
}

/** 휴대폰 공유 창(Quick Share·구글 드라이브·카카오톡 등)으로 보내기. 취소하면 false */
export async function shareFile(blob: Blob, fileName: string, type = 'application/zip'): Promise<boolean> {
  const file = new File([blob], fileName, { type });
  try {
    await navigator.share({ files: [file], title: fileName });
    return true;
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') return false;
    throw e;
  }
}

/** 저장 공간 보존이 켜졌는지(모르면 null) */
export async function isPersisted(): Promise<boolean | null> {
  try {
    if (!navigator.storage?.persisted) return null;
    return await navigator.storage.persisted();
  } catch {
    return null;
  }
}

export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (navigator.storage?.persisted && (await navigator.storage.persisted())) return true;
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}

export async function storageEstimate(): Promise<{ usage: number; quota: number } | null> {
  try {
    const e = await navigator.storage?.estimate?.();
    if (!e) return null;
    return { usage: e.usage ?? 0, quota: e.quota ?? 0 };
  } catch {
    return null;
  }
}

export function isIos(): boolean {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

/** 카카오톡·네이버·인스타그램 등 앱 안 브라우저면 그 이름(기록이 따로 저장돼 위험) */
export function inAppBrowserName(): string | null {
  const ua = navigator.userAgent;
  if (/KAKAOTALK/i.test(ua)) return '카카오톡';
  if (/NAVER\(inapp/i.test(ua)) return '네이버 앱';
  if (/Instagram/i.test(ua)) return '인스타그램';
  if (/FBAN|FBAV/i.test(ua)) return '페이스북';
  if (/Line\//i.test(ua)) return '라인';
  return null;
}

export function isStandalone(): boolean {
  return window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/** 표 복사: HTML과 글자를 같이 넣어 한글·엑셀 어디에 붙여도 되게 */
export async function copyTable(html: string, text: string): Promise<void> {
  if (navigator.clipboard && 'write' in navigator.clipboard && typeof ClipboardItem !== 'undefined') {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([text], { type: 'text/plain' }),
        }),
      ]);
      return;
    } catch {
      // 일부 브라우저(앱 안 브라우저 등)는 새 방식이 막혀 있다 → 예전 방식으로
    }
  }
  const box = document.createElement('div');
  box.contentEditable = 'true';
  box.innerHTML = html;
  box.style.position = 'fixed';
  box.style.left = '-9999px';
  document.body.appendChild(box);
  const range = document.createRange();
  range.selectNodeContents(box);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
  const ok = document.execCommand('copy');
  sel.removeAllRanges();
  box.remove();
  if (!ok) throw new Error('복사하지 못했어요.');
}
