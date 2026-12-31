/** 이만큼 아무것도 누르지 않으면 화면 켜 두기를 푼다 — 카메라를 켠 채 주머니에 넣으면 눌려서 층이 바뀔 수 있다(2026-12-31 재검토) */
const IDLE_MS = 3 * 60_000;

/** 켜 둔 동안 휴대폰 화면이 저절로 꺼지지 않게(못 하는 브라우저면 아무 일도 안 함). 돌려준 함수로 푼다 */
export function keepAwake(): () => void {
  let lock: WakeLockSentinel | null = null;
  let on = true;
  let asking = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wl = (navigator as Navigator & { wakeLock?: WakeLock }).wakeLock;
  const drop = () => {
    lock?.release().catch(() => {});
    lock = null;
  };
  const ask = () => {
    clearTimeout(timer);
    if (!wl || !on || document.visibilityState !== 'visible') return;
    timer = setTimeout(drop, IDLE_MS);
    if (asking || (lock && !lock.released)) return;
    asking = true;
    wl.request('screen')
      .then(
        (s) => {
          if (on) lock = s;
          else s.release().catch(() => {});
        },
        () => {},
      )
      .finally(() => (asking = false));
  };
  ask();
  // 다른 앱에 갔다 오면 브라우저가 풀어 버리므로 다시 건다. 화면을 누를 때마다 시간을 다시 센다
  document.addEventListener('visibilitychange', ask);
  document.addEventListener('pointerdown', ask, true);
  return () => {
    on = false;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', ask);
    document.removeEventListener('pointerdown', ask, true);
    drop();
  };
}
