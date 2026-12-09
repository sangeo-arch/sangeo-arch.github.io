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
// 처음 열 때 받은 글꼴 조각이 저장될 때까지(main.tsx keepUsedFonts) — 바로 끊으면 저장 전이라 시험이 흔들린다
const fontsCached = await page.evaluate(async () => {
  await document.fonts.ready;
  const want = performance.getEntriesByType('resource').map((e) => e.name).filter((n) => n.endsWith('.woff2'));
  for (let i = 0; i < 50; i++) {
    const c = await caches.open('inspect-extra');
    const have = new Set((await c.keys()).map((r) => r.url));
    if (want.every((u) => have.has(u))) return want.length;
    await new Promise((r) => setTimeout(r, 200));
  }
  return -1;
});
await ctx.setOffline(true);
await page.reload();
const h1 = await page.locator('h1').first().textContent({ timeout: 10000 });
// 글꼴(앱 안에 둔 Noto Sans KR)도 인터넷 없이 나오는지 — 처음 열 때 쓴 글꼴 조각은 따로 저장해 둔다
const fontsLoaded = await page.evaluate(async () => {
  await document.fonts.ready;
  const faces = [...document.fonts].filter((f) => /Noto Sans KR/.test(f.family));
  return { loaded: faces.filter((f) => f.status === 'loaded').length, error: faces.filter((f) => f.status === 'error').length };
});
console.log(JSON.stringify({ controlled, cachedFiles: cached, fontsCached, offlineTitle: h1, fontsLoaded }));
await browser.close();
