// 오프라인 확인: 배포용 결과물(npm run preview)을 진짜 Edge로 한 번 연 뒤, 인터넷을 끊고 다시 열어 본다.
// 사용: npm run build && npm run preview  (다른 창)  →  node scripts/offline-check.mjs [주소]
import { chromium } from 'playwright-core';

const url = process.argv[2] ?? 'http://127.0.0.1:5181/';
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const ctx = await browser.newContext({ viewport: { width: 375, height: 812 } });
const page = await ctx.newPage();
await page.goto(url);
await page.evaluate(async () => {
  await navigator.serviceWorker.ready;
});
// 서비스 워커가 페이지를 맡을 때까지(clients.claim) 기다린다 — 새로고침 없이
await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 15000 });
const controlled = await page.evaluate(() => !!navigator.serviceWorker.controller);
const cached = await page.evaluate(async () => {
  const keys = await caches.keys();
  const c = await caches.open(keys.find((k) => k.startsWith('inspect-app-')));
  return (await c.keys()).length;
});
await ctx.setOffline(true);
await page.reload();
const h1 = await page.locator('h1').first().textContent({ timeout: 10000 });
// 글꼴(앱 안에 둔 Noto Sans KR)도 인터넷 없이 나오는지 — 처음 열 때 쓴 글꼴 조각은 따로 저장해 둔다
const fontsLoaded = await page.evaluate(async () => {
  await document.fonts.ready;
  return [...document.fonts].filter((f) => f.status === 'loaded' && /Noto Sans KR/.test(f.family)).length;
});
console.log(JSON.stringify({ controlled, cachedFiles: cached, offlineTitle: h1, fontsLoaded }));
await browser.close();
