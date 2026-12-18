/**
 * 이 기기(앱)에 저장하지 못한 사진을 휴대폰에 따로 받아 두기 — 앱 안 카메라와 「저장 못 한 사진」 창이 같이 쓴다.
 * 아이폰은 공유 창(「이미지 저장」 → 사진 앱), 그 밖은 「다운로드」 폴더로 한 장씩.
 * 다 받아졌는지는 브라우저가 알려 주지 않으므로, 부르는 쪽은 버리기 전에 한 번 더 묻는다.
 */

export const isIOS = (): boolean => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export function download(f: File): void {
  const url = URL.createObjectURL(f);
  const a = document.createElement('a');
  a.href = url;
  a.download = f.name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** 사용자가 공유 창을 그냥 닫으면 AbortError 를 던진다(부르는 쪽에서 조용히 넘긴다) */
export async function saveFilesToPhone(files: File[]): Promise<void> {
  if (!files.length) return;
  const nav = navigator as Navigator & { canShare?(d: ShareData): boolean };
  if (isIOS() && nav.share && nav.canShare?.({ files })) {
    await nav.share({ files });
    return;
  }
  for (const [i, f] of files.entries()) {
    if (i) await new Promise((r) => setTimeout(r, 700));
    download(f);
  }
}

/** 저장 위치 안내(화면 글) */
export const phoneSavePlace = (): string => (isIOS() ? '사진 앱' : '「다운로드」 폴더');
