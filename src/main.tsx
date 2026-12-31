import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { App } from './app';
import '@fontsource-variable/noto-sans-kr';
import './styles.css';

/**
 * 오프라인용 서비스 워커 등록. 새 버전은 사용자가 「새 버전으로 다시 열기」를 누를 때만 바꾼다
 * (녹음·입력 중에 갑자기 새로고침되지 않게).
 */
function Root() {
  const [waiting, setWaiting] = useState<ServiceWorker | null>(null);
  const updateRequested = useRef(false);
  useEffect(() => {
    if (!('serviceWorker' in navigator) || import.meta.env.DEV) return;
    // 처음 설치 때는 새로고침하지 않는다. 「새 버전으로 다시 열기」를 눌렀을 때만.
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!updateRequested.current) return;
      updateRequested.current = false;
      location.reload();
    });
    navigator.serviceWorker
      .register('./sw.js')
      .then((reg) => {
        const track = (sw: ServiceWorker | null) => {
          if (!sw) return;
          if (sw.state === 'installed' && navigator.serviceWorker.controller) setWaiting(sw);
          sw.addEventListener('statechange', () => {
            if (sw.state === 'installed' && navigator.serviceWorker.controller) setWaiting(sw);
          });
        };
        track(reg.waiting);
        reg.addEventListener('updatefound', () => track(reg.installing));
        // 앱을 열어 둔 채로 오래 쓰면 가끔 새 버전을 확인
        setInterval(() => reg.update().catch(() => {}), 60 * 60 * 1000);
      })
      .catch(() => {});
    navigator.serviceWorker.ready.then(() => document.fonts.ready).then(keepUsedFonts, () => {});
  }, []);
  return (
    <App
      updateReady={!!waiting}
      onUpdate={() => {
        updateRequested.current = true;
        waiting?.postMessage('skip-waiting');
      }}
    />
  );
}

/**
 * 처음 열 때(서비스 워커가 맡기 전) 받은 글꼴 조각도 저장해 둔다 — 인터넷 없이 다시 열어도 글꼴이 나오게.
 * 그다음부터 쓰는 글꼴 조각은 서비스 워커가 저장한다. 저장소 이름은 vite.config.ts 의 EXTRA_CACHE 와 같게.
 */
async function keepUsedFonts() {
  try {
    const urls = performance
      .getEntriesByType('resource')
      .map((e) => e.name)
      .filter((u) => u.startsWith(location.origin) && u.endsWith('.woff2'));
    if (!urls.length) return;
    const cache = await caches.open('inspect-extra');
    for (const u of urls) if (!(await cache.match(u))) await cache.add(u);
  } catch {
    /* 저장 못 해도 다음에 쓸 때 서비스 워커가 저장한다 */
  }
}

// 아이폰은 손가락 누름을 듣는 곳이 하나라도 있어야 누르는 순간 표시(:active)를 보여 준다
document.addEventListener('touchstart', () => {}, { passive: true });

render(<Root />, document.getElementById('app')!);
