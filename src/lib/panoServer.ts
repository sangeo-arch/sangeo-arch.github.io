/** 휴대폰에서 360 자리·층을 지우기 전에, 사무실이 이미 넣은 360 사진이 있는지 본다(휴대폰에는 그 사진이 없어 모르고 지울 수 있다). */
import { SYNC } from './sync/config';
import { api } from './sync/api';
import { RESUME_MS } from './lastFloor';

/** 기다리는 시간 — 지하처럼 인터넷이 느린 곳에서 오래 붙잡지 않는다 */
const WAIT_MS = 6000;

/** 그 자리들에 들어 있는 360 사진 수. 인터넷이 없거나 로그인 전이면 null(모름) */
async function panosOnServer(pid: string, pinIds: readonly string[]): Promise<number | null> {
  const ids = new Set(pinIds);
  const ask = api.get(pid).then(
    (r) => (r.view.panos?.photos ?? []).filter((p) => ids.has(p.pinId)).length,
    () => null,
  );
  return Promise.race([ask, new Promise<null>((ok) => setTimeout(() => ok(null), WAIT_MS))]);
}

/** 지우면 사무실의 360 사진이 함께 안 보이게 되는가 → 지우지 않을 까닭(지워도 되면 null) */
export async function whyKeepPanos(pid: string, pins: readonly { id: string; createdAt: number }[], what: '자리' | '층'): Promise<string | null> {
  if (!pins.length) return null;
  const n = await panosOnServer(pid, pins.map((p) => p.id));
  if (n) return `사무실에서 이 ${what}에 360 사진 ${n}장을 넣었어요. 사진을 잃지 않게 지우지 않았어요.`;
  // 오늘 누른 자리에는 아직 사무실 사진이 없다 → 인터넷이 없는 지하에서도 잘못 누른 자리는 지울 수 있게
  if (n === null && SYNC && pins.some((p) => Date.now() - p.createdAt > RESUME_MS)) return `사무실에서 넣은 360 사진이 있는지 확인하지 못해 지우지 않았어요. 인터넷이 될 때 다시 지워 주세요.`;
  return null;
}
