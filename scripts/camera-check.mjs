// 앱 안 카메라(여러 장 연속) 확인: 진짜 Edge + 가짜 카메라(640×480 움직이는 그림)로
//   ① 사진 찍기 → 카메라 화면 → 3장 연속 → 「다 찍었어요」 → 사진 3장이 저장되는지
//   ② 휴대폰을 왼쪽으로 눕힌 것처럼 센서 값을 보내면(자동 회전 꺼짐) 사진이 세로→가로로 돌아 저장되는지
//   ③ 분류와 이어지는 낱말을 누르면 저장되는지
//   ④ 저장이 실패하면(일부러 IndexedDB 쓰기를 한 번 막음) 안내가 뜨고, 안드로이드 「뒤로」로도 그냥 닫히지 않으며,
//      「휴대폰에 내려받기」를 해도 닫기는 두 번 눌러야 하고, 「다시 저장」으로 저장되는지
//   ⑤ 저장이 끝나지 않으면(일부러 멈춤) 20초 뒤 「아직 저장 중」 안내 + 내려받기, 버리고 닫기는 두 번
// 사용: npm run dev (다른 창, 5180) → node scripts/camera-check.mjs [주소]
// 휴대폰 실제 기기 확인(카메라 방향·화질)은 이 스크립트로 대신할 수 없다.
import { chromium } from 'playwright-core';

const url = process.argv[2] ?? 'http://127.0.0.1:5180/';
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, permissions: ['camera'] });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(url);

// 시험 점검 하나: 도면 없는 곳(외부) + 기록 하나
const ids = await page.evaluate(async () => {
  const db = await import('/src/lib/db.ts');
  const p = await db.createProject('카메라 시험', '2026-12-09');
  const now = Date.now();
  const sheet = {
    id: db.newId(),
    projectId: p.id,
    name: '외부',
    order: 0,
    kind: 'noplan',
    mime: '',
    width: 0,
    height: 0,
    blob: new Blob([]),
    createdAt: now,
    updatedAt: now,
  };
  await db.putSheet(sheet);
  const pin = { id: db.newId(), projectId: p.id, sheetId: sheet.id, number: 1, x: 0.5, y: 0.5, location: '정문', memo: '', createdAt: now, updatedAt: now };
  await db.putPin(pin);
  return { pid: p.id, sid: sheet.id, pinId: pin.id };
});
await page.goto(`${url}#/p/${ids.pid}?sheet=${ids.sid}&pin=${ids.pinId}`);
await page.locator('.sheet-panel').getByRole('button', { name: /^사진 (더 )?찍기/ }).click();
await page.locator('.cam video').waitFor();
await page.waitForFunction(() => {
  const v = document.querySelector('.cam video');
  return v && v.videoWidth > 0;
});
const stream = await page.evaluate(() => {
  const v = document.querySelector('.cam video');
  return { w: v.videoWidth, h: v.videoHeight };
});
const shutter = page.getByRole('button', { name: '찍기', exact: true });
await page.screenshot({ path: 'test-output/camera-check-open.png' });
// 똑바로 세운 채 2장
await page.evaluate(() => {
  const e = new Event('devicemotion');
  e.accelerationIncludingGravity = { x: 0, y: 9.8, z: 0 };
  window.dispatchEvent(e);
});
await shutter.click();
await shutter.click();
// 왼쪽으로 눕힘(윗부분이 왼쪽, 화면 자동 회전 꺼짐) 1장
await page.evaluate(() => {
  const e = new Event('devicemotion');
  e.accelerationIncludingGravity = { x: 9.8, y: 0, z: 0 };
  window.dispatchEvent(e);
});
await shutter.click();
await page.getByRole('button', { name: '다 찍었어요' }).click();
await page.locator('.cam').waitFor({ state: 'detached', timeout: 15000 });
const toastText = await page
  .locator('.toast')
  .first()
  .textContent({ timeout: 5000 })
  .catch(() => '');

// ③ 분류 하나 + 낱말 두 개
await page.getByRole('button', { name: '균열·누수', exact: true }).click();
await page.getByRole('button', { name: '천정', exact: true }).click();
await page.getByRole('button', { name: '벽', exact: true }).click();
await page.waitForTimeout(300);

const saved = await page.evaluate(async (pinId) => {
  const db = await import('/src/lib/db.ts');
  const d = await db.getDb();
  const photos = (await d.getAll('photos')).filter((p) => p.pinId === pinId).sort((a, b) => a.createdAt - b.createdAt);
  const sizes = [];
  for (const p of photos) {
    const bmp = await createImageBitmap(p.blob);
    sizes.push({ w: bmp.width, h: bmp.height, type: p.mime, name: p.origName, thumbSmaller: p.thumb.size < p.blob.size });
  }
  const pin = await d.get('pins', pinId);
  return { count: photos.length, sizes, parts: pin.parts };
}, ids.pinId);
const thumbs = await page.locator('.thumbs .thumb:not(.thumb-add)').count();
await page.screenshot({ path: 'test-output/camera-check-after.png' });

// ④ 저장 실패 → 안내 → 닫히지 않음 → 다시 저장
await page.evaluate(() => {
  window.__failPut = 1;
  const orig = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (...a) {
    if (this.name === 'photos' && window.__failPut > 0) {
      window.__failPut -= 1;
      throw new DOMException('시험용 저장 실패', 'QuotaExceededError');
    }
    return orig.apply(this, a);
  };
});
await page.locator('.sheet-panel').getByRole('button', { name: /^사진 (더 )?찍기/ }).click();
await page.waitForFunction(() => document.querySelector('.cam video')?.videoWidth > 0);
await page.getByRole('button', { name: '찍기', exact: true }).click();
const failShown = await page.getByText('사진 1장을 저장하지 못했어요.').waitFor({ timeout: 10000 }).then(() => true, () => false);
await page.screenshot({ path: 'test-output/camera-check-fail.png' });
const hashBefore = await page.evaluate(() => location.hash);
// 안드로이드 「뒤로」 = 「다 찍었어요」: 저장 못 한 사진이 있으면 닫히지 않는다
await page.evaluate(() => history.back());
const stuck = await page.getByRole('dialog', { name: '저장 못 한 사진' }).waitFor({ timeout: 10000 }).then(() => true, () => false);
const hashAfterBack = await page.evaluate(() => location.hash);
const trackLive = await page.evaluate(() => !!document.querySelector('.cam video')?.srcObject?.getTracks?.().some((t) => t.readyState === 'live'));
// 내려받아도 닫기는 두 번
const dl = page.waitForEvent('download', { timeout: 10000 });
await page.getByRole('button', { name: '휴대폰에 내려받기' }).click();
const dlName = (await dl.then((d) => d.suggestedFilename(), () => '')) || '';
await page.getByRole('dialog', { name: '저장 못 한 사진' }).getByRole('button', { name: '닫기', exact: true }).click();
const secondStep = await page.getByRole('button', { name: '받은 1장을 휴대폰에서 확인했어요 — 닫기' }).isVisible();
const stillOpen = await page.locator('.cam').isVisible();
await page.screenshot({ path: 'test-output/camera-check-stuck.png' });
await page.getByRole('button', { name: '다시 저장' }).click();
await page.locator('.cam').waitFor({ state: 'detached', timeout: 15000 });
const after = await page.evaluate(async (pinId) => {
  const db = await import('/src/lib/db.ts');
  return (await (await db.getDb()).getAll('photos')).filter((p) => p.pinId === pinId).length;
}, ids.pinId);
const afterClose = await page.evaluate(() => ({ hash: location.hash, trapLeft: !!history.state?.liveCamera }));
const failCase = {
  failShown,
  stuckAfterBack: stuck,
  samePageAfterBack: hashAfterBack === hashBefore,
  cameraStillOn: trackLive,
  downloaded: dlName,
  closeNeedsSecondStep: secondStep && stillOpen,
  photosAfterRetry: after,
  pinStillOpenAfterClose: afterClose.hash === hashBefore,
  backTrapRemoved: !afterClose.trapLeft,
};

// ⑤ 저장이 멈춤 → 20초 뒤 안내
await page.evaluate(() => {
  window.__hangPut = 1;
  const orig = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (...a) {
    if (this.name === 'photos' && window.__hangPut > 0) {
      window.__hangPut -= 1;
      return new Promise(() => {});
    }
    return orig.apply(this, a);
  };
});
await page.locator('.sheet-panel').getByRole('button', { name: /^사진 (더 )?찍기/ }).click();
await page.waitForFunction(() => document.querySelector('.cam video')?.videoWidth > 0);
await page.getByRole('button', { name: '찍기', exact: true }).click();
await page.waitForTimeout(500);
const t0 = Date.now();
await page.getByRole('button', { name: '다 찍었어요' }).click();
const waitShown = await page.getByText('사진 1장이 아직 저장 중이에요.').waitFor({ timeout: 30000 }).then(() => true, () => false);
const waitedSec = Math.round((Date.now() - t0) / 1000);
await page.screenshot({ path: 'test-output/camera-check-hang.png' });
await page.getByRole('button', { name: '저장하지 않고 닫기' }).click();
const discardBtn = page.getByRole('button', { name: '정말 버리고 닫기(1장 사라짐)' });
const discardShown = await discardBtn.isVisible();
await discardBtn.click();
const closedAfterDiscard = await page.locator('.cam').waitFor({ state: 'detached', timeout: 5000 }).then(() => true, () => false);
const hangCase = { waitShown, waitedSec, discardNeedsSecondStep: discardShown, closedAfterDiscard };
console.log(JSON.stringify({ stream, toast: toastText, saved, thumbsOnScreen: thumbs, failCase, hangCase, errors }, null, 1));
await browser.close();
