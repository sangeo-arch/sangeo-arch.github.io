// 「지난 점검 사진 보기」 확인(2026-12-14, 실제 Edge, 가짜 서버) — lib/priorDocs.ts·lib/sync/priorDocs.ts·PriorDocViewer:
//   PC 「서류·사진 올리기」로 제목 「지난 점검 3.2.2 …」 그림 → 휴대폰 「지난번 지적」 3.2.2 줄에만 「지난 점검 사진 보기」
//   → 그림이 보임(받은 바이트 = 올린 바이트) → 「이 지적 기록하기」 → 인터넷이 끊겨도 다시 보임 → 항목을 붙여도 「세움터 순서로 받기」에 안 들어감
//   → PC 에서 그 자료를 휴지통에 넣으면 휴대폰에서도 빠짐, 375px 넘침·13px 미만 글자 없음
// 사용: npm run fake-server · npm run dev:fake 를 켠 뒤  node scripts/prior-photos-check.mjs [앱 주소(기본 http://127.0.0.1:5180/)]
// 결과: test-output/prior-photos-check/ (result.json, 화면 사진). 시험 그림은 이 스크립트가 그린다(실제 보고서 X).
import { chromium } from 'playwright-core';
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { fakeProfile } from './fake-profile.mjs';
import { makeHouse } from './house.mjs';

const APP = process.argv[2] ?? 'http://127.0.0.1:5180/';
const cfg = fakeProfile();
const FAKE = new URL(cfg.apiUrl).origin;
const USER = process.env.FAKE_USER ?? 'tester';
const PASS = process.env.FAKE_PASS ?? 'fake-password-1234';
const out = resolve('test-output/prior-photos-check');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail: String(detail) });
  console.log(ok ? '  통과' : '  실패', name, detail === '' ? '' : `— ${detail}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T = (path) => fetch(`${FAKE}/__test/${path}`, { method: 'POST', headers: { 'x-fake-test': '1' } }).then((r) => r.json());
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const seen = (loc, ms = 10000) => loc.first().waitFor({ state: 'visible', timeout: ms }).then(() => true, () => false);
async function token() {
  const r = await fetch(cfg.authUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': 'AWSCognitoIdentityProviderService.InitiateAuth' },
    body: JSON.stringify({ AuthFlow: 'USER_PASSWORD_AUTH', ClientId: cfg.clientId, AuthParameters: { USERNAME: USER, PASSWORD: PASS } }),
  });
  return (await r.json()).AuthenticationResult.AccessToken;
}
async function api(method, path, body) {
  const r = await fetch(`${cfg.apiUrl}${path}`, {
    method,
    headers: { authorization: `Bearer ${await token()}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json() };
}
const getView = async (pid) => (await api('GET', `/p/${pid}`)).body.view;
async function until(fn, ms, step = 500) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await sleep(step);
  }
  return null;
}
const items = JSON.parse(readFileSync('src/data/seumteo-items.v1.json', 'utf8')).groups.flatMap((g) => g.items);
const tag = (code) => {
  const i = items.find((x) => x.code === code);
  return `${i.code} ${i.name}`;
};
async function putFiles(page, selector, spec) {
  await page.locator(selector).waitFor({ state: 'attached' });
  return page.evaluate(
    async ({ selector, spec }) => {
      const dt = new DataTransfer();
      for (const s of spec) {
        const c = document.createElement('canvas');
        c.width = s.w;
        c.height = s.h;
        const g = c.getContext('2d');
        g.fillStyle = '#fff';
        g.fillRect(0, 0, s.w, s.h);
        g.strokeStyle = '#000';
        g.lineWidth = 8;
        g.strokeRect(40, 40, s.w - 80, s.h - 80);
        g.fillStyle = '#000';
        g.font = 'bold 60px sans-serif';
        g.fillText(s.label ?? 'PLAN', 80, 160);
        const blob = await new Promise((r) => c.toBlob(r, s.type, 0.85));
        dt.items.add(new File([blob], s.name, { type: s.type, lastModified: Date.now() }));
      }
      const input = document.querySelector(selector);
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    },
    { selector, spec },
  );
}
/** 세로로 긴 시험 그림(지난 보고서 그림 흉내) */
async function drawTall(page, label) {
  const b64 = await page.evaluate(async (label) => {
    const c = document.createElement('canvas');
    c.width = 1080;
    c.height = 3000;
    const g = c.getContext('2d');
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, 1080, 3000);
    g.fillStyle = '#1a3669';
    g.font = 'bold 72px sans-serif';
    g.fillText(label, 60, 140);
    g.fillStyle = '#c8d6dc';
    g.fillRect(60, 300, 960, 720);
    g.fillRect(60, 1100, 960, 720);
    return c.toDataURL('image/jpeg', 0.85).split(',')[1];
  }, label);
  return Buffer.from(b64, 'base64');
}
async function layoutProblems(page, scope = 'body') {
  return page.evaluate((scope) => {
    const root = document.querySelector(scope) ?? document.body;
    const over = document.documentElement.scrollWidth - window.innerWidth;
    const small = [];
    for (const el of root.querySelectorAll('*')) {
      if (!el.offsetParent && getComputedStyle(el).position !== 'fixed') continue;
      const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      if (!hasText) continue;
      const fs = parseFloat(getComputedStyle(el).fontSize);
      if (fs < 13) small.push(`${el.tagName}.${el.className}:${fs}px:${el.textContent.trim().slice(0, 16)}`);
    }
    const wide = [...root.querySelectorAll('*')].filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1 && el.offsetParent).map((el) => `${el.tagName}.${el.className}`).slice(0, 5);
    return { over, small: small.slice(0, 5), wide };
  }, scope);
}
function netInit() {
  const conn = new EventTarget();
  Object.defineProperty(conn, 'type', { get: () => 'wifi' });
  Object.defineProperty(Navigator.prototype, 'connection', { configurable: true, get: () => conn });
}
async function login(p) {
  await p.getByRole('button', { name: '들어가기' }).first().click();
  await p.getByLabel('아이디').fill(USER);
  await p.getByLabel('비밀번호', { exact: true }).fill(PASS);
  await p.getByRole('button', { name: '들어가기' }).last().click();
}

// ─────────────────────────────────────────────────────────
await T('reset');
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const errors = [];
const watch = (pg, who) => {
  pg.on('pageerror', (e) => errors.push(`${who}: ${e}`));
  pg.on('console', (m) => m.type() === 'error' && errors.push(`${who}: ${m.text()}`));
};

console.log('준비 — 휴대폰에서 점검 만들기(도면 1층), 서버로 올라감 · 지난번 지적 2줄');
const phoneCtx = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
await phoneCtx.addInitScript(netInit);
// 앱 안 카메라가 없는 휴대폰처럼 — 핀을 찍으면 카메라 대신 기록 창이 바로 열린다(카메라 흐름은 fast-capture-check.mjs)
await phoneCtx.addInitScript(() => void delete MediaDevices.prototype.getUserMedia);
const phone = await phoneCtx.newPage();
watch(phone, '휴대폰');
await phone.goto(APP);
await login(phone);
await phone.locator('h1', { hasText: '현장 점검 기록' }).waitFor();
const PID = await makeHouse(phone, '한빛빌딩 지난 사진 확인');
await putFiles(phone, '[data-testid="sheet-input"]', [{ name: '1F.png', type: 'image/png', w: 1000, h: 700, label: 'PLAN 1F' }, { name: '2F.png', type: 'image/png', w: 1000, h: 700, label: 'PLAN 2F' }]);
await phone.getByText('도면 2장을 넣었어요').waitFor();
await phone.getByRole('button', { name: '기록하러 가기' }).click();
await phone.getByRole('button', { name: '핀 놓고 사진 찍기' }).waitFor();
check('휴대폰 점검이 서버에 올라감', !!(await until(async () => (await getView(PID))?.project, 30000)));
const pr = await api('PUT', `/p/${PID}/prior`, {
  items: [
    { id: 'prior-item-0001', tags: [tag('3.2.2')], text: '2층 배수배관 정기 관리' },
    { id: 'prior-item-0002', tags: [tag('3.5.4')], text: '방화문 닫힘 유지' },
  ],
  base: 0,
});
check('지난번 지적 2줄 저장', pr.status === 200, pr.status);

console.log('① PC — 「지난 점검 3.2.2 배수성능」 그림 올리기');
const pcCtx = await browser.newContext({ viewport: { width: 1366, height: 900 }, acceptDownloads: true });
const pc = await pcCtx.newPage();
watch(pc, 'PC');
await pc.goto(`${APP}#/d/${encodeURIComponent(PID)}`);
await login(pc);
await pc.getByRole('heading', { name: '한빛빌딩 지난 사진 확인' }).waitFor({ timeout: 15000 });
const tall = await drawTall(pc, 'PRIOR 3.2.2');
const plain = await drawTall(pc, 'RECEIPT');
const other = await drawTall(pc, 'PRIOR 3.4.3');
await pc.getByRole('tab', { name: '건물 정보·서류' }).click();
const chooser = pc.waitForEvent('filechooser');
await pc.getByTestId('doc-upload').click();
await (
  await chooser
).setFiles([
  { name: '지난_점검_3.2.2_배수성능.jpg', mimeType: 'image/jpeg', buffer: tall },
  { name: '정화조 영수증.jpg', mimeType: 'image/jpeg', buffer: plain },
  { name: '지난_점검_3.4.3_지반침하.jpg', mimeType: 'image/jpeg', buffer: other },
]);
const news = pc.getByTestId('doc-new');
await news.first().waitFor({ timeout: 20000 });
check('제목은 파일 이름에서 「지난 점검 3.2.2 배수성능」', (await news.nth(0).getByLabel('제목').inputValue()) === '지난 점검 3.2.2 배수성능');
await news.nth(0).getByRole('button', { name: '서류', exact: true }).click();
await news.nth(2).getByRole('button', { name: '서류', exact: true }).click();
await pc.getByTestId('doc-upload-go').click();
await pc.getByText(/자료 3개를 올렸어요/).waitFor({ timeout: 30000 });
const v1 = await until(async () => {
  const v = await getView(PID);
  const d = v.docs?.find((x) => x.title === '지난 점검 3.2.2 배수성능');
  return d && d.pages.every((p) => p.uploaded) ? v : null;
}, 15000);
const priorDoc = v1?.docs.find((x) => x.title === '지난 점검 3.2.2 배수성능');
check('서버: 자료 「지난 점검 3.2.2 배수성능」 1쪽, 원본 바이트 그대로', priorDoc?.pages.length === 1 && priorDoc.pages[0].sha256 === sha(tall));
check('PC 자료 칸에 「휴대폰 지난번 지적 3.2.2 항목에 보여요」', await seen(pc.getByTestId('dash-doc-prior').filter({ hasText: '3.2.2 항목에 보여요' }), 5000));
check('지난번 지적에 없는 번호(3.4.3)는 「줄이 없어 아직 안 보여요」', await seen(pc.getByTestId('dash-doc-prior').filter({ hasText: '3.4.3 항목 줄이 없어' }), 5000));
check('영수증(지난 점검 아님)엔 안내 글 없음', (await pc.getByTestId('dash-doc-prior').count()) === 2);
// 일부러 항목을 붙여도 세움터 순서로 받기에 안 들어가야 한다
const tg = await api('PATCH', `/p/${PID}/tags`, { add: [{ photoId: priorDoc.pages[0].id, tag: tag('3.2.2') }] });
check('지난 점검 쪽에 3.2.2 항목 붙임(시험용)', tg.status === 200, tg.status);
await pc.reload();
await pc.getByRole('heading', { name: '한빛빌딩 지난 사진 확인' }).waitFor({ timeout: 15000 });
await pc.getByRole('tab', { name: '세움터 순서로 받기' }).click();
await pc.waitForTimeout(800);
const orderText = await pc.locator('body').innerText();
check('세움터 순서로 받기에 지난 점검 쪽이 없음(항목을 붙였어도)', (await pc.getByTestId('order-item').count()) === 0 && orderText.includes('아직 항목을 붙인 사진이 없어요'), orderText.slice(0, 120));
await pc.screenshot({ path: resolve(out, '1-pc-docs.png'), fullPage: true });

console.log('② 휴대폰 — 지난번 지적 → 지난 점검 사진 보기');
const listOk = await until(async () => {
  await phone.evaluate((h) => (location.hash = h), '#/');
  await phone.locator('h1', { hasText: '현장 점검 기록' }).waitFor();
  await phone.evaluate((h) => (location.hash = h), `#/p/${PID}`);
  if (!(await seen(phone.getByTestId('prior-strip'), 4000))) return false;
  await phone.getByTestId('prior-strip').click();
  if (await seen(phone.getByTestId('prior-photos'), 5000)) return true;
  await phone.getByRole('button', { name: /닫기|그만두기/ }).last().click().catch(() => {});
  return false;
}, 90000, 1000);
check('휴대폰 「지난번 지적」에 「지난 점검 사진 보기」가 뜸', !!listOk);
const rows = phone.locator('.sheet-panel .list > li');
const row322 = rows.filter({ hasText: '배수배관 정기 관리' });
const row354 = rows.filter({ hasText: '방화문 닫힘 유지' });
check('3.2.2 줄에만 있음(3.5.4 줄엔 없음)', (await row322.getByTestId('prior-photos').count()) === 1 && (await row354.getByTestId('prior-photos').count()) === 0);
const sheetProb = await layoutProblems(phone, '.sheet-panel');
check('375px: 지난번 지적 창이 옆으로 안 넘침·13px 미만 없음', sheetProb.over <= 0 && !sheetProb.small.length && !sheetProb.wide.length, JSON.stringify(sheetProb));
await phone.screenshot({ path: resolve(out, '2-phone-list.png') });
await row322.getByTestId('prior-photos').click();
const viewer = phone.getByTestId('prior-viewer');
check('보기 창이 뜸 · 제목에 3.2.2', (await seen(viewer, 5000)) && (await viewer.locator('.pv-title').textContent()).includes('3.2.2'));
const imgOk = await until(() => phone.evaluate(() => {
  const im = document.querySelector('[data-testid="prior-viewer-img"]');
  return im && im.complete && im.naturalWidth === 1080 && im.naturalHeight === 3000;
}), 8000);
check('그림이 보임(1080×3000, 화면 폭에 맞춤)', !!imgOk);
// 앱 CSP 가 blob: 받기를 막으므로 받아 둔 곳(Cache Storage)에서 바로 읽어 해시를 본다
const got = await phone.evaluate(async () => {
  const c = await caches.open('theboda-prior-docs-v1');
  const req = (await c.keys()).find((r) => r.url.includes('/page/'));
  const buf = await (await c.match(req)).arrayBuffer();
  const h = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
});
check('휴대폰이 받아 둔 그림 = 올린 그림(해시)', got === sha(tall));
const vProb = await layoutProblems(phone, '[data-testid="prior-viewer"]');
check('375px: 보기 창이 옆으로 안 넘침·13px 미만 없음', vProb.over <= 0 && !vProb.small.length && !vProb.wide.length, JSON.stringify(vProb));
await phone.screenshot({ path: resolve(out, '3-phone-viewer.png') });
// 창 안 확대(브라우저 확대 X): ＋ 두 번 = 3배, 가로로도 밀어 볼 수 있음, － 로 돌아옴
const imgW = () => phone.evaluate(() => document.querySelector('[data-testid="prior-viewer-img"]').getBoundingClientRect().width);
const w1 = await imgW();
await phone.getByTestId('prior-viewer-zoom-in').click();
await phone.getByTestId('prior-viewer-zoom-in').click();
const w3 = await imgW();
const scrollable = await phone.evaluate(() => {
  const b = document.querySelector('[data-testid="prior-viewer-body"]');
  return b.scrollWidth > b.clientWidth + 100;
});
check('「＋」 두 번 → 그림 3배·가로로 밀어 볼 수 있음·＋ 막힘', Math.abs(w3 / w1 - 3) < 0.05 && scrollable && (await phone.getByTestId('prior-viewer-zoom-in').isDisabled()), `${w1}→${w3}`);
const zProb = await layoutProblems(phone, '.pv-bar');
check('3배여도 페이지 자체는 옆으로 안 넘침', zProb.over <= 0, JSON.stringify(zProb));
await phone.screenshot({ path: resolve(out, '3b-phone-viewer-zoom.png') });
await phone.getByTestId('prior-viewer-zoom-out').click();
await phone.getByTestId('prior-viewer-zoom-out').click();
check('「－」 → 화면 폭에 맞춤으로', Math.abs((await imgW()) - w1) < 1 && (await phone.getByTestId('prior-viewer-zoom-out').isDisabled()));
// 안드로이드 「뒤로」 = 보기 창만 닫힘(현장 화면에 남음)
const hashBefore = await phone.evaluate(() => location.hash);
await phone.goBack();
await phone.waitForTimeout(500);
check('「뒤로」 → 보기 창만 닫히고 현장 화면·지난번 지적 목록 그대로', (await viewer.count()) === 0 && (await phone.evaluate(() => location.hash)) === hashBefore && (await phone.getByTestId('prior-photos').count()) === 1);
await phone.getByTestId('prior-photos').first().click();
await viewer.waitFor();
await phone.getByTestId('prior-viewer-record').click();
check('「이 지적 기록하기」 → 보기 창 닫히고 기록할 자리 고르기', (await viewer.count()) === 0 && (await seen(phone.getByTestId('prior-pending').filter({ hasText: '배수배관 정기 관리' }), 3000)));
await phone.screenshot({ path: resolve(out, '4-phone-pending.png') });
// 지적에 적힌 층으로 함께 옮기고, 그만두면 있던 층으로, 「뒤로」는 앞 층이 아니라 목록으로(2026-12-31 검토)
const floorNow = () => phone.locator('.field-screen [role="tab"][aria-selected="true"]').textContent();
const onFloor = (name) => until(async () => (await floorNow()).startsWith(name), 3000, 100);
check('지적에 적힌 2층으로 옮기고, 다르면 바꾸라고 알림', !!(await onFloor('2층')) && (await seen(phone.getByText('다른 층이면 위에서 층을 바꾸세요'), 2000)), await floorNow());
await phone.getByRole('button', { name: '그만두기' }).click();
check('그만두면 찍던 1층으로 돌아옴', !!(await onFloor('1층')), await floorNow());
await phone.waitForTimeout(400);
await phone.getByTestId('prior-strip').click();
await phone.getByTestId('prior-item').filter({ hasText: '배수배관' }).click();
await onFloor('2층');
await phone.getByRole('tab', { name: /^1층/ }).click();
await phone.getByRole('tab', { name: /^2층/ }).click();
await onFloor('2층');
await phone.getByRole('button', { name: '그만두기' }).click();
await phone.waitForTimeout(400);
check('층을 직접 고른 뒤 그만두면 고른 층에 그대로', !!(await onFloor('2층')), await floorNow());
await phone.getByRole('tab', { name: /^1층/ }).click();
await onFloor('1층');
for (const [how, open] of [
  ['목록에서', () => phone.getByTestId('prior-item').filter({ hasText: '배수배관' }).click()],
  ['사진 보기에서', async () => (await phone.getByTestId('prior-photos').first().click(), await phone.getByTestId('prior-viewer-record').click())],
]) {
  await phone.waitForTimeout(400);
  await phone.getByTestId('prior-strip').click();
  await open();
  const moved = !!(await onFloor('2층'));
  await phone.waitForTimeout(400);
  await phone.goBack();
  const home = await seen(phone.locator('h1', { hasText: '현장 점검 기록' }), 3000);
  check(`${how} 층을 옮긴 뒤 「뒤로」 = 목록(앞 층이 아님)`, moved && home, `${moved} ${await phone.evaluate(() => location.hash)}`);
  await phone.evaluate((h) => (location.hash = h), `#/p/${PID}`);
  await phone.getByTestId('prior-strip').waitFor();
  await phone.getByRole('tab', { name: /^1층/ }).click();
}

console.log('②-2 지난번 지적이 있는 집에서도 핀 놓을 때 도면이 그대로');
await phone.evaluate((h) => (location.hash = h), '#/');
await phone.locator('h1', { hasText: '현장 점검 기록' }).waitFor();
await phone.evaluate((h) => (location.hash = h), `#/p/${PID}`);
await phone.getByTestId('prior-strip').waitFor();
await phone.locator('.plan img.sheet').waitFor();
await phone.waitForTimeout(500);
const planTop = () => phone.evaluate(() => JSON.stringify(document.querySelector('.plan img.sheet').getBoundingClientRect()));
const planWas = await planTop();
await phone.getByRole('button', { name: '핀 놓고 사진 찍기' }).click();
await phone.waitForTimeout(400);
check('핀 놓을 자리를 물을 때 도면이 움직이지 않음', (await planTop()) === planWas && (await seen(phone.getByText('핀을 놓을 곳을 도면에서 누르세요').first())), `${planWas} → ${await planTop()}`);
await phone.getByRole('button', { name: '그만두기' }).click();

console.log('③ 인터넷이 끊겨도 보임');
await phoneCtx.setOffline(true);
await phone.evaluate((h) => (location.hash = h), '#/');
await phone.locator('h1', { hasText: '현장 점검 기록' }).waitFor();
await phone.evaluate((h) => (location.hash = h), `#/p/${PID}`);
await phone.getByTestId('prior-strip').click();
await phone.getByTestId('prior-photos').first().click();
const offImg = await until(() => phone.evaluate(() => {
  const im = document.querySelector('[data-testid="prior-viewer-img"]');
  return im && im.complete && im.naturalWidth === 1080;
}), 8000);
check('끊긴 채로 다시 열어도 그림이 보임(이 기기에 받아 둠)', !!offImg);
await phone.getByTestId('prior-viewer').getByRole('button', { name: '닫기', exact: true }).click();
check('보기 창 「닫기」 → 지난번 지적 목록으로', (await phone.getByTestId('prior-viewer').count()) === 0 && (await phone.getByTestId('prior-photos').count()) === 1);
await phoneCtx.setOffline(false);

console.log('④ PC 에서 휴지통에 넣으면 휴대폰에서도 빠짐');
const hd = await api('PATCH', `/p/${PID}/hide`, { items: [{ kind: 'doc', id: priorDoc.id, hidden: true }] });
check('PC: 지난 점검 자료를 휴지통으로', hd.status === 200, hd.status);
const gone = await until(async () => {
  // 목록을 다시 열 때 30초 안에 물었으면 다시 묻지 않는다 → 기다리며 다시 연다
  await phone.getByRole('button', { name: /닫기|그만두기/ }).last().click().catch(() => {});
  await phone.evaluate((h) => (location.hash = h), '#/');
  await phone.locator('h1', { hasText: '현장 점검 기록' }).waitFor();
  await phone.evaluate((h) => (location.hash = h), `#/p/${PID}`);
  await phone.getByTestId('prior-strip').click();
  await phone.waitForTimeout(1500);
  return (await phone.getByTestId('prior-photos').count()) === 0;
}, 120000, 3000);
check('휴대폰 「지난 점검 사진 보기」가 사라짐', !!gone);
const cacheLeft = await phone.evaluate(async (pageId) => {
  const c = await caches.open('theboda-prior-docs-v1');
  const pages = (await c.keys()).filter((r) => r.url.includes('/page/'));
  return { gone: pages.filter((r) => r.url.includes(encodeURIComponent(pageId))).length, other: pages.length };
}, priorDoc.pages[0].id);
// 3.4.3 그림(지난번 지적 줄이 없어 단추는 없음)은 받아 둔 채 남는다 — 줄을 더하면 바로 보이게
check('휴대폰에 받아 둔 3.2.2 그림도 지움(3.4.3 은 남음)', cacheLeft.gone === 0 && cacheLeft.other === 1, JSON.stringify(cacheLeft));

check('브라우저 오류 없음', errors.filter((e) => !/Failed to load resource|ERR_INTERNET_DISCONNECTED|net::ERR/.test(e)).length === 0, errors.slice(0, 5).join(' | '));
await browser.close();
writeFileSync(resolve(out, 'result.json'), JSON.stringify(results, null, 1));
const bad = results.filter((r) => !r.ok).length;
console.log(`${results.length - bad}/${results.length} 통과`);
process.exit(bad ? 1 : 0);
