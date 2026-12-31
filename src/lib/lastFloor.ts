/**
 * 이어 찍기(2026-12-31): 오늘 찍던 집을 다시 열면 마지막에 사진을 찍은 층부터 보인다 — 층이 많은 건물에서 매번 맨 아래층부터 찾아가지 않게.
 * 따로 저장하지 않고 사진이 든 층으로 알아낸다. 한나절이 지나면 새로 온 것으로 보고 첫 층부터.
 */
export const RESUME_MS = 12 * 3600_000;

export function lastFloor<S extends { id: string }>(
  photos: readonly { pinId: string; createdAt: number }[],
  pins: readonly { id: string; sheetId: string }[],
  sheets: readonly S[],
  now: number,
): S | null {
  let at = now - RESUME_MS;
  let pinId = '';
  for (const p of photos) if (p.createdAt > at && p.createdAt <= now + 60_000) [at, pinId] = [p.createdAt, p.pinId];
  const pin = pinId ? pins.find((p) => p.id === pinId) : undefined;
  return (pin && sheets.find((s) => s.id === pin.sheetId)) ?? null;
}

/**
 * 카메라로 찍고 있는 곳. 카메라 안에서 층을 바꿔도 주소에는 처음 층이 남아 있어, 휴대폰이 뒤에서 앱을 꺼 버린 뒤
 * 다시 열면 엉뚱한 층이 열린다 → 찍는 동안 적어 두고, 카메라를 닫으면 지운다. 남아 있으면 닫지 못하고 꺼진 것.
 */
const SHOOTING = 'inspect-shooting';
export interface Shooting {
  sheetId: string;
  /** 넣고 있던 핀(층 사진이면 null) */
  pinId: string | null;
  /** 그때 아직 저장되지 않은 사진 수 */
  waiting: number;
  /** 「360 촬영」 화면이었나 */
  pano: boolean;
}
// localStorage: 홈 화면에 추가한 앱은 완전히 꺼지면 sessionStorage 가 빈다(2026-12-31 재검토)
export function markShooting(s: { sheetId: string; pinId?: string | null; waiting: number; pano?: boolean }): void {
  try {
    localStorage.setItem(SHOOTING, JSON.stringify({ sheetId: s.sheetId, pinId: s.pinId ?? null, waiting: s.waiting, pano: !!s.pano, at: Date.now() }));
  } catch {
    /* 저장 못 해도 찍기는 계속 */
  }
}
export function clearShooting(): void {
  try {
    localStorage.removeItem(SHOOTING);
  } catch {
    /* 무시 */
  }
}
/** 찍다가 꺼진 곳(한 번만 돌려주고 지운다). 다른 점검의 층이면 그 점검을 열 때까지 그대로 둔다 */
export function takeShooting(mine: (sheetId: string) => boolean, now = Date.now()): Shooting | null {
  try {
    const m = JSON.parse(localStorage.getItem(SHOOTING) ?? 'null') as (Shooting & { at: number }) | null;
    const live = !!m?.sheetId && now - m.at < RESUME_MS;
    if (live && !mine(m.sheetId)) return null;
    clearShooting();
    return live ? { sheetId: m.sheetId, pinId: m.pinId ?? null, waiting: Number(m.waiting) || 0, pano: !!m.pano } : null;
  } catch {
    return null;
  }
}
