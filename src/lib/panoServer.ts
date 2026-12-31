/** 휴대폰에서 360 자리·층을 지우기 전에, 사무실이 이미 넣은 360 사진이 있는지 본다(휴대폰에는 그 사진이 없어 모르고 지울 수 있다). */
import { api } from './sync/api';

/** 기다리는 시간 — 지하처럼 인터넷이 느린 곳에서 오래 붙잡지 않는다 */
const WAIT_MS = 6000;

/** 그 자리들에 들어 있는 360 사진 수. 인터넷이 없거나 로그인 전이면 null(모름) */
export async function panosOnServer(pid: string, pinIds: readonly string[]): Promise<number | null> {
  const ids = new Set(pinIds);
  const ask = api.get(pid).then(
    (r) => (r.view.panos?.photos ?? []).filter((p) => ids.has(p.pinId)).length,
    () => null,
  );
  return Promise.race([ask, new Promise<null>((ok) => setTimeout(() => ok(null), WAIT_MS))]);
}
