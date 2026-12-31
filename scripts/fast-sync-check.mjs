// 바로 찍기 → 서버 → 사무실 화면 · 두 번째 휴대폰 (2026-12-16) 확인: 실제 Edge, 가짜 카메라, 가짜 서버.
//   ① 휴대폰 A: 핀 없이 찍은 사진과 핀 사진이 서버에  ② 사무실: 층 사진 따로, 항목 제안 → 「맞아요」는 그 핀 사진에만
//   ③ 나중에 올라온 사진은 다시 여쭘  ④ PC: 같은 건물을 또 등록하려 하면 알림 / 휴대폰 B: 첫 화면에서 그 집을 받아 찍음 → 같은 층 사진 묶음으로 모임
//   ⑤ 나가기 전 확인은 다른 휴대폰 사진까지 셈  ⑥ 핀을 지워도 사진은 서버에 남음  ⑦ 「아니요, 새로 만들기」·인터넷 없음
// 사용: FAKE_PORT=5191 npm run fake-server · FAKE_PORT=5191 npx vite --mode fake --port 5184 --host 127.0.0.1 --strictPort 를 켠 뒤
//       FAKE_PORT=5191 node scripts/fast-sync-check.mjs http://127.0.0.1:5184/
// 시험 자료는 지어낸 건물 이름과 브라우저에서 그린 그림만.
import { mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { fakeProfile } from './fake-profile.mjs';
import { makeHouse, openRow, registerHouse, setupPid } from './house.mjs';

const APP = process.argv[2] ?? 'http://127.0.0.1:5180/';
const cfg = fakeProfile();
const FAKE = new URL(cfg.apiUrl).origin;
const USER = process.env.FAKE_USER ?? 'tester';
const PASS = process.env.FAKE_PASS ?? 'fake-password-1234';
const out = resolve('test-output/fast-sync-check');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) pass += 1;
  else fail += 1;
  console.log(ok ? '  통과' : '  실패', name, ok || detail === '' ? '' : `— ${detail}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T = (path) => fetch(`${FAKE}/__test/${path}`, { method: 'POST', headers: { 'x-fake-test': '1' } });
async function viewOf(pid) {
  const r = await fetch(cfg.authUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': 'AWSCognitoIdentityProviderService.InitiateAuth' },
    body: JSON.stringify({ AuthFlow: 'USER_PASSWORD_AUTH', ClientId: cfg.clientId, AuthParameters: { USERNAME: USER, PASSWORD: PASS } }),
  });
  const token = (await r.json()).AuthenticationResult.AccessToken;
  return (await (await fetch(`${cfg.apiUrl}/p/${pid}`, { headers: { authorization: `Bearer ${token}` } })).json()).view;
}
const until = async (fn, ms = 30000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() > end) return null;
    await sleep(400);
  }
};
const loose = (v) => v.photos.filter((p) => p.pinId.startsWith('floor-'));

await T('reset');
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
const errors = [];
const watch = (p, who) => p.on('pageerror', (e) => errors.push(`${who}: ${e}`));
const login = async (p, back = '/') => {
  await p.goto(`${APP}#/login?back=${encodeURIComponent(back)}`);
  await p.getByLabel('아이디').fill(USER);
  await p.getByLabel('비밀번호', { exact: true }).fill(PASS);
  await p.getByRole('button', { name: '들어가기' }).click();
  await p.getByLabel('비밀번호', { exact: true }).waitFor({ state: 'detached' });
};
const phone = async (who) => {
  const c = await browser.newContext({ viewport: { width: 375, height: 740 }, permissions: ['camera'], hasTouch: true });
  const p = await c.newPage();
  p.setDefaultTimeout(15000);
  watch(p, who);
  await login(p);
  return p;
};
const btn = (p, name) => p.getByRole('button', { name, exact: true });
const shoot = async (p, n) => {
  await p.waitForFunction(() => document.querySelector('.cam video')?.videoWidth > 0 && !document.querySelector('.cam-shutter').disabled);
  for (let i = 0; i < n; i += 1) {
    const before = Number((await p.locator('.cam-title').textContent()).match(/(\d+)장 저장됨/)?.[1] ?? 0);
    await btn(p, '찍기').click();
    await p.locator('.cam-title', { hasText: `${before + 1}장 저장됨` }).waitFor();
  }
};
const closeCam = async (p) => {
  await btn(p, '다 찍었어요').click();
  await p.locator('.cam').waitFor({ state: 'detached' });
};

console.log('① 휴대폰 A: 새 점검, 도면 2장, 바로 찍기');
const a = await phone('A');
const pid = await makeHouse(a, '한빛빌딩');
const plan = await a.evaluate(async () => {
  const c = new OffscreenCanvas(1200, 800);
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, 1200, 800);
  g.lineWidth = 6;
  g.strokeRect(60, 60, 1080, 680);
  return [...new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer())];
});
await a.getByTestId('sheet-input').setInputFiles(['1층.png', 'B1.png'].map((name) => ({ name, mimeType: 'image/png', buffer: Buffer.from(plan) })));
await a.getByText('도면 2장을 넣었어요').waitFor();
await btn(a, '기록하러 가기').click();
await a.locator('.tab', { hasText: /^1층/ }).click();
await a.getByTestId('capture-start').click();
await shoot(a, 3);
await btn(a, '이 사진에 핀 놓기').click();
await a.locator('.cam-cover .plan').waitFor();
await sleep(400);
const box = await a.locator('.cam-cover .plan img.sheet').boundingBox();
await a.touchscreen.tap(box.x + box.width * 0.4, box.y + box.height * 0.5);
await a.locator('.class-q').waitFor();
await sleep(400);
await btn(a, '설비').click();
await btn(a, '승강기').click();
await btn(a, '저장하고 다음 곳 찍기').click();
await closeCam(a);
let v = await until(async () => {
  const x = await viewOf(pid);
  return x.photos.length === 3 && x.photos.every((p) => p.uploaded) && loose(x).length === 2 ? x : null;
});
check('서버: 사진 3장, 층 사진 2장 + 핀 1장', !!v, JSON.stringify((await viewOf(pid)).photos.map((p) => p.pinId)));
// 핀은 자리를 누른 순간 한 번, 분류를 고른 뒤 또 한 번 올라간다 — 두 번째가 올 때까지 기다린다(늦어도 꼭 와야 한다)
const pinOf = (x) => x.pins.find((p) => !p.id.startsWith('floor-'));
v = (await until(async () => {
  const x = await viewOf(pid);
  return pinOf(x)?.parts?.length === 2 ? x : null;
})) ?? (await viewOf(pid));
const pin = pinOf(v);
check('서버: 핀에 분류가 그대로', pin?.parts?.join() === '설비,승강기', JSON.stringify(pin));

console.log('② 사무실 화면');
const pcCtx = await browser.newContext({ viewport: { width: 1366, height: 860 } });
const pc = await pcCtx.newPage();
pc.setDefaultTimeout(15000);
watch(pc, 'PC');
await login(pc, `/d/${pid}`);
await pc.locator('[data-testid="floor-list"] button', { hasText: /^1층/ }).click();
await pc.locator('[data-testid="photo-group"]').first().waitFor();
const titles = await pc.locator('[data-testid="photo-group"] h3').allTextContents();
check('층 사진 묶음이 핀과 따로', titles.length === 2 && titles.some((t) => /층 사진/.test(t) && /2장/.test(t)), titles.join(' | '));
check('도면에는 핀 하나만', (await pc.locator('[data-testid="floor-plan"] .pin').count()) === 1);
const pb = await pc.locator('[data-testid="floor-plan"] .pin').first().boundingBox();
await pc.mouse.click(pb.x + pb.width / 2, pb.y + pb.height / 2);
const card = pc.getByTestId('pin-card');
await card.getByTestId('suggest').waitFor();
check('핀을 누르면 항목 제안', /3\.2\.9/.test(await card.getByTestId('suggest').textContent()), await card.textContent());
await pc.screenshot({ path: resolve(out, '1-사무실-제안.png') });
check('누르기 전에는 붙지 않음', (await viewOf(pid)).photos.every((p) => p.tags.length === 0));
await card.getByRole('button', { name: '맞아요, 붙이기' }).click();
await card.getByTestId('suggest').waitFor({ state: 'detached' });
v = await viewOf(pid);
check('「맞아요」 → 그 핀 사진에만 붙고 제안이 사라짐', v.photos.filter((p) => p.tags.some((t) => t.startsWith('3.2.9'))).map((p) => p.pinId).join() === pin?.id && loose(v).every((p) => !p.tags.length), JSON.stringify(v.photos.map((p) => [p.pinId, p.tags])));

console.log('③ 같은 핀에 사진이 더 올라오면');
const ab = await a.locator('.field-screen .pin').first().boundingBox();
await a.touchscreen.tap(ab.x + ab.width / 2, ab.y + ab.height / 2);
await a.getByTestId('pin-save').waitFor();
await a.locator('.sheet-panel').getByRole('button', { name: /사진 찍기|사진 더 찍기/ }).first().click();
await shoot(a, 1);
await closeCam(a);
await a.getByTestId('pin-save').click();
v = await until(async () => {
  const x = await viewOf(pid);
  return x.photos.filter((p) => p.pinId === pin.id && p.uploaded).length === 2 ? x : null;
});
check('서버: 핀 사진 2장', !!v);
await pc.reload();
await pc.getByRole('tab', { name: '사진에 항목 붙이기' }).click();
const tagPin = pc.locator('[data-testid="dash-pin"]', { hasText: '승강기' });
await tagPin.getByTestId('suggest').waitFor();
check('나중 사진 1장만 다시 여쭘', /항목 없는 사진 1장/.test(await tagPin.getByTestId('suggest').textContent()), await tagPin.getByTestId('suggest').textContent());
check('층 사진에는 제안 없음', (await pc.getByTestId('suggest').count()) === 1);
await pc.screenshot({ path: resolve(out, '2-항목-탭.png') });

console.log('④ PC에서 같은 건물을 또 등록하려 하면 · 휴대폰 B는 등록 없이 첫 화면에서 그 집을 연다');
await registerHouse(pc, { name: '261216 한빛 빌딩 정기점검' });
await pc.getByTestId('similar-list').waitFor();
check('「이 집인가요?」에 이미 있는 집', /한빛빌딩/.test(await pc.getByTestId('similar-list').textContent()), await pc.getByTestId('similar-list').textContent());
await pc.screenshot({ path: resolve(out, '3-이-집인가요.png') });
await pc.getByTestId('similar-list').getByRole('button').first().click();
await pc.waitForURL(new RegExp(`#/d/${pid}`));
const b = await phone('B');
await openRow(b, '한빛빌딩');
await b.waitForURL(new RegExp(`#/p/${pid}`));
await b.getByTestId('capture-start').waitFor();
await b.locator('.tab', { hasText: /^1층/ }).click();
await b.getByTestId('capture-start').click();
await shoot(b, 2);
await closeCam(b);
v = await until(async () => {
  const x = await viewOf(pid);
  return loose(x).filter((p) => p.uploaded).length === 4 ? x : null;
});
check('두 휴대폰 층 사진이 한 묶음에', !!v && new Set(loose(v).map((p) => p.pinId)).size === 1, JSON.stringify((await viewOf(pid)).photos.map((p) => p.pinId)));
check('점검이 나뉘지 않음(서버 점검 하나)', (await b.evaluate(async () => (await (await import('/src/lib/sync/api.ts')).api.list()).projects.length)) === 1);

console.log('⑤ 나가기 전 확인');
await a.locator('.tab', { hasText: /^지하1층/ }).click();
await a.getByTestId('capture-start').click();
await shoot(a, 1);
await closeCam(a);
await until(async () => ((await viewOf(pid)).photos.length === 7 ? true : null));
await btn(b, '메뉴').click();
await b.locator('.sheet-panel').waitFor();
const menuFolded = (await b.locator('.sheet-panel .row-btn').count()) === 2 && (await b.getByRole('button', { name: /PC로 보내기/ }).count()) === 0;
await btn(b, '그 밖의 기능 ▾').click();
check('로그인한 휴대폰 메뉴: 두 가지만 보이고 「PC로 보내기」는 펴야 나옴', menuFolded && (await b.getByRole('button', { name: /PC로 보내기/ }).count()) === 1);
await btn(b, '닫기').click();
await b.locator('.sheet-panel').waitFor({ state: 'detached' });
await b.locator('.field-screen .back').click();
await b.getByTestId('leave-check').waitFor();
await b.getByText('다른 분이 올린 사진까지 센 거예요').waitFor();
check('B 는 안 찍은 지하1층도 A 사진까지 세어 「없어요」', /없어요/.test(await b.getByTestId('leave-floors').textContent()), await b.getByTestId('leave-floors').textContent());
await btn(b, '나중에 보고 목록으로').click();

console.log('⑥ 휴대폰 A 에서 핀을 지우면');
await a.locator('.tab', { hasText: /^1층/ }).click();
await sleep(300);
const ab2 = await a.locator('.field-screen .pin').first().boundingBox();
await a.touchscreen.tap(ab2.x + ab2.width / 2, ab2.y + ab2.height / 2);
await a.getByTestId('pin-save').waitFor();
await btn(a, '핀 지우기').click();
await a.getByRole('alertdialog').getByRole('button', { name: '핀 지우기' }).click();
v = await until(async () => {
  const x = await viewOf(pid);
  return x.pins.every((p) => p.id !== pin.id) ? x : null;
});
check('핀은 사라지고 사진 7장은 그대로, 붙인 항목도 남음', v?.photos.length === 7 && v.photos.some((p) => p.tags.some((t) => t.startsWith('3.2.9'))) && v.photos.every((p) => p.pinId.startsWith('floor-')), JSON.stringify(v?.photos.map((p) => [p.pinId, p.tags])));

console.log('⑧ 사무실에서 층 사진을 모두 지운 뒤');
const in1F = (x) => loose(x).filter((p) => p.pinId === x.pins.find((q) => q.id === p.pinId)?.id && x.sheets.find((s) => s.id === x.pins.find((q) => q.id === p.pinId)?.sheetId)?.name === '1층');
const was = in1F(v).length;
await pc.reload();
await pc.getByRole('tab', { name: '사진에 항목 붙이기' }).click();
const loose1F = pc.locator('section', { has: pc.getByRole('heading', { name: '1층', exact: true }) }).locator('[data-testid="dash-pin"]', { hasText: '층 사진' });
if (was > 1) await loose1F.getByRole('button', { name: '모두 고르기' }).click();
else await loose1F.locator('.dash-photo .thumb').click();
await pc.getByTestId('trash-selected').click();
await pc.getByRole('alertdialog').getByRole('button', { name: '휴지통으로' }).click();
v = await until(async () => {
  const x = await viewOf(pid);
  return in1F(x).length === 0 ? x : null;
});
check('사진만 휴지통으로, 묶음은 살아 있음', !!v && v.trash.photos.length === was && v.trash.pins.length === 0, JSON.stringify(v?.trash));
await pc.getByTestId('trash-photos').first().waitFor();
const rowsText = await pc.getByTestId('trash-photos').allTextContents();
check('휴지통에는 한 줄로', rowsText.length === 1 && rowsText[0].includes(`사진 ${was}장`), rowsText.join(' | '));
await pc.getByRole('tab', { name: '층별로 보기' }).click();
await pc.locator('[data-testid="floor-list"] button', { hasText: /^1층/ }).click();
await pc.getByTestId('drop-floor').click();
await pc.getByRole('alertdialog').getByRole('button', { name: '목록에서 빼기' }).click();
await pc.locator('.toast', { hasText: '휴대폰에 아직 있는 층' }).waitFor();
check('휴대폰에 있는 층은 빠지지 않고 그대로', (await viewOf(pid)).sheets.some((s) => s.name === '1층') && (await viewOf(pid)).trash.pins.length === 0);
await a.getByTestId('capture-start').click();
await shoot(a, 1);
await closeCam(a);
v = await until(async () => {
  const x = await viewOf(pid);
  return in1F(x).filter((p) => p.uploaded).length === 1 ? x : null;
});
check('그 뒤 휴대폰이 찍은 사진은 바로 보임', !!v);
await pc.reload();
await pc.getByRole('tab', { name: '사진에 항목 붙이기' }).click();
await pc.getByTestId('trash-photos').getByRole('button', { name: '되살리기' }).click();
check('한 번에 되살리기', !!(await until(async () => in1F(await viewOf(pid)).length === was + 1 || null)));

console.log('⑨ 휴대폰에서 층을 지우면');
await a.evaluate((id) => (location.hash = `#/p/${id}/sheets`), pid);
await a.getByTestId('sheet-row').first().waitFor();
const b1Row = a.getByTestId('sheet-row').nth((await a.locator('[data-testid="sheet-row"] input').evaluateAll((x) => x.map((i) => i.value))).indexOf('지하1층'));
check('층 줄에 사진 수(「핀 1개」가 아니라)', /사진 1장/.test(await b1Row.textContent()) && !/핀/.test(await b1Row.locator('.cap').textContent()), await b1Row.textContent());
await b1Row.getByRole('button', { name: '지우기', exact: true }).click();
const askDel = await a.getByRole('alertdialog').textContent();
check('지우기 전에 사진 수를 알려 줌', /사진 1장도 함께 지워지고/.test(askDel) && !/핀/.test(askDel), askDel);
await a.getByRole('alertdialog').getByRole('button', { name: '도면 지우기' }).click();
await until(async () => (await viewOf(pid)).photos.every((p) => in1F({ ...v, photos: [p] }).length) || null);
await sleep(1500);
await pc.reload();
await pc.locator('[data-testid="floor-list"] button', { hasText: /^지하1층/ }).click();
await pc.getByTestId('drop-floor').click();
await pc.getByRole('alertdialog').getByRole('button', { name: '목록에서 빼기' }).click();
await pc.locator('.toast', { hasText: '목록에서 뺐어요' }).waitFor();
v = await viewOf(pid);
check('지운 층이 사무실 목록에서 빠짐', v.sheets.every((s) => s.name !== '지하1층') && v.photos.length === was + 1, JSON.stringify(v.sheets.map((s) => s.name)));
await pc.screenshot({ path: resolve(out, '4-층-뺀-뒤.png') });

console.log('⑦ 사무실 화면에서 새로 등록하기');
await registerHouse(pc, { name: '푸른상가' });
await pc.getByTestId('similar-list').waitFor();
check('이름이 다르고 점검일만 같으면 그렇다고 적음', /점검일만 같아요/.test(await pc.getByTestId('similar-list').textContent()), await pc.getByTestId('similar-list').textContent());
await pc.screenshot({ path: resolve(out, '5-같은-날.png') });
await btn(pc, '그만두기').click();
await registerHouse(pc, { name: '한빛빌딩 별관' });
await pc.getByTestId('similar-list').waitFor();
await btn(pc, '아니요, 새로 등록하기').click();
check('「아니요, 새로 등록하기」 → 새 집', (await setupPid(pc)) !== pid);
await registerHouse(pc, { name: '새벽타워', date: '2026-03-02' });
check('비슷한 집이 없으면 묻지 않고 바로 등록', !!(await setupPid(pc).catch(() => null)) && (await pc.locator('h1', { hasText: '새벽타워' }).waitFor().then(() => true, () => false)));
await pc.context().setOffline(true);
await registerHouse(pc, { name: '끊긴집', date: '2026-01-05' });
await pc.locator('.toast').first().waitFor();
check('인터넷이 없으면 등록되지 않고, 적은 이름은 그대로', (await pc.getByLabel('건물 이름', { exact: true }).inputValue()) === '끊긴집', await pc.locator('.toast').allTextContents());
await pc.context().setOffline(false);
// 서버는 받았는데 답만 끊긴 경우 — 이름을 고쳐 다시 눌러도 한 채, 고친 이름
let lost = 0;
await pc.route('**/p/*/field', async (r) => {
  await r.fetch();
  lost += 1;
  await r.abort();
});
await btn(pc, '등록하고 도면 넣기').click();
await until(async () => (lost > 0 ? true : null));
await pc.locator('.busy, .overlay').waitFor({ state: 'detached' }).catch(() => {});
await sleep(1500);
await pc.unroute('**/p/*/field');
await pc.getByLabel('건물 이름', { exact: true }).fill('이어진집');
await btn(pc, '등록하고 도면 넣기').click();
await pc.locator('h1', { hasText: '이어진집' }).waitFor();
const houses = await pc.evaluate(async () => (await (await import('/src/lib/sync/api.ts')).api.list()).projects.map((x) => x.name));
check('답이 끊겨 다시 눌러도 한 채만, 고친 이름으로', lost > 0 && houses.filter((n) => n === '이어진집').length === 1 && !houses.includes('끊긴집'), JSON.stringify({ lost, houses }));
check('화면 오류 없음', errors.length === 0, errors.join(' | '));
console.log(`\n${pass}/${pass + fail} 통과`);
await browser.close();
process.exit(fail ? 1 : 0);
