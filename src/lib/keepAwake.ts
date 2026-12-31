/** 켜 둔 동안 휴대폰 화면이 저절로 꺼지지 않게(못 하는 브라우저면 아무 일도 안 함). 돌려준 함수로 푼다 */
export function keepAwake(): () => void {
  let lock: WakeLockSentinel | null = null;
  let on = true;
  const wl = (navigator as Navigator & { wakeLock?: WakeLock }).wakeLock;
  const ask = () => {
    if (!on || document.visibilityState !== 'visible') return;
    wl?.request('screen').then(
      (s) => {
        if (on) lock = s;
        else s.release().catch(() => {});
      },
      () => {},
    );
  };
  ask();
  // 다른 앱에 갔다 오면 브라우저가 풀어 버리므로 다시 건다
  document.addEventListener('visibilitychange', ask);
  return () => {
    on = false;
    document.removeEventListener('visibilitychange', ask);
    lock?.release().catch(() => {});
    lock = null;
  };
}
