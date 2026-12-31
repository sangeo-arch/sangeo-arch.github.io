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
