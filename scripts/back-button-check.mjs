// 안드로이드 「뒤로」(브라우저 뒤로)로 아래에서 올라온 칸 닫기(2026-12-19 60대 재검토) 확인 — 실제 Edge, 가짜 카메라:
//   ① 기록 창: 메모를 적고 「뒤로」 → 칸만 닫히고 층 화면 그대로, 메모 저장됨
//   ② 단추로 닫은 뒤 「뒤로」 한 번 → 점검 목록(헛 「뒤로」가 남지 않음)
//   ③ 메뉴 칸도 「뒤로」로 닫힘
//   ④ 기록 창 → 앱 안 카메라 → 「뒤로」는 카메라만, 또 「뒤로」는 기록 창, 또 「뒤로」는 점검 목록
//   ⑥ 메뉴에서 다른 화면(PC로 보내기)으로 → 「뒤로」 한 번에 층 화면(헛 「뒤로」 없음)
//   ⑦ 사무실 화면 「집 등록하기」 칸 → 「뒤로」는 칸만 닫음 / 등록 → 도면 넣기 화면 → 「뒤로」 한 번에 점검 목록
//   ⑨ 기록 창 → 사진 크게 보기 → 「뒤로」는 사진만 닫음 / 사진 지우기 확인 창 → 「뒤로」는 확인 창만(사진 그대로)
//   ⑧ 저장이 계속 실패(저장 공간 꽉 참 흉내): 한 번은 닫히지 않고, 10초 안에 또 닫으려 하면(「뒤로」 포함) 「그래도 닫기」를 묻는다 — 나갈 길이 있음
//   ⑤ 사무실 화면(PC): 건물 정보 칸 → 「뒤로」는 칸만 닫고 점검 화면 그대로
// 사용: npm run fake-server · npx vite --host 127.0.0.1 --port 5180 --mode fake --strictPort 를 켠 뒤
//       node scripts/back-button-check.mjs [앱 주소]
import { chromium } from 'playwright-core';
import { randomUUID } from 'node:crypto';
import { fakeProfile } from './fake-profile.mjs';

const APP = process.argv[2] ?? 'http://127.0.0.1:5180/';
const cfg = fakeProfile();
const FAKE = new URL(cfg.apiUrl).origin;
const USER = process.env.FAKE_USER ?? 'tester';
const PASS = process.env.FAKE_PASS ?? 'fake-password-1234';
let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) pass += 1;
  else fail += 1;
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${cond ? '' : ` — ${extra}`}`);
};
const T = (path) => fetch(`${FAKE}/__test/${path}`, { method: 'POST', headers: { 'x-fake-test': '1' } }).then((r) => r.json());
await T('reset');

const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
const errors = [];
{
  const ctx = await browser.newContext({ viewport: { width: 375, height: 740 }, hasTouch: true, isMobile: true, permissions: ['camera'] });
  const pg = await ctx.newPage();
  pg.setDefaultTimeout(10000);
  pg.on('pageerror', (e) => errors.push(String(e)));
  await pg.goto(APP);
  const ids = await pg.evaluate(async () => {
    const db = await import('/src/lib/db.ts');
    const p = await db.createProject('한빛빌딩', '2026-12-19');
    const now = Date.now();
    const c = new OffscreenCanvas(1200, 800);
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, 1200, 800);
    g.strokeStyle = '#333';
    g.lineWidth = 6;
    g.strokeRect(60, 60, 1080, 680);
    const blob = await c.convertToBlob({ type: 'image/png' });
    const sheet = db.newId();
    await db.putSheet({ id: sheet, projectId: p.id, name: '1층', order: 0, kind: 'plan', mime: 'image/png', width: 1200, height: 800, blob, createdAt: now, updatedAt: now });
    const pin = db.newId();
    await db.putPin({ id: pin, projectId: p.id, sheetId: sheet, number: 1, x: 0.5, y: 0.5, location: '복도', memo: '', createdAt: now, updatedAt: now });
    const oc = new OffscreenCanvas(400, 300);
    oc.getContext('2d').fillRect(0, 0, 40, 30);
    const jpg = await oc.convertToBlob({ type: 'image/jpeg' });
    await db.addPhotoTo({ sheetId: sheet, pinId: pin }, { id: db.newId(), blob: jpg, thumb: jpg, mime: 'image/jpeg', origName: 'a.jpg', size: jpg.size, takenAt: now, createdAt: now });
    return { pid: p.id, sheet, pin };
  });
  const memo = () => pg.evaluate(async (id) => (await (await import('/src/lib/db.ts')).getPin(id))?.memo, ids.pin);
  const sheetOpen = () => pg.locator('.sheet-panel').count();
  const home = () => pg.getByRole('heading', { name: '현장 점검 기록' }).isVisible();
  const toFloor = async () => {
    if (!(await home())) await pg.goto(`${APP}#/`);
    await pg.getByTestId('project-row').filter({ hasText: '한빛빌딩' }).first().click();
    await pg.getByTestId('capture-start').waitFor();
    await pg.locator('.field-screen .pin').first().waitFor();
    await pg.waitForTimeout(400);
  };
  const where = () => pg.evaluate(() => JSON.stringify({ hash: location.hash, state: history.state, sheets: document.querySelectorAll('.sheet-panel').length }));
  const tapPin = async () => {
    const b = await pg.locator('.field-screen .pin').first().boundingBox();
    await pg.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
    await pg.getByTestId('save-state').waitFor();
  };
  const back = async () => {
    await pg.goBack({ waitUntil: 'commit' }).catch(() => {});
    await pg.waitForTimeout(500);
  };

  // ①
  await toFloor();
  const floorHash = await pg.evaluate(() => location.hash);
  await tapPin();
  await pg.locator('.sheet-panel textarea').first().fill('천장 누수 흔적');
  await back();
  ok('① 기록 창에서 「뒤로」 → 칸만 닫힘', (await sheetOpen()) === 0);
  ok('① 층 화면 그대로', (await pg.evaluate(() => location.hash)) === floorHash && (await pg.getByTestId('capture-start').isVisible()));
  await pg.waitForTimeout(800);
  ok('① 적은 메모가 저장됨', (await memo()) === '천장 누수 흔적', String(await memo()));

  // ②
  await tapPin();
  await pg.getByTestId('pin-save').click();
  await pg.waitForFunction(() => !document.querySelector('.sheet-panel'));
  await pg.waitForTimeout(300);
  await back();
  ok('② 단추로 닫은 뒤 「뒤로」 한 번 → 점검 목록', await home(), await pg.evaluate(() => location.hash));

  // ③ 메뉴
  await toFloor();
  await pg.getByRole('button', { name: '메뉴', exact: true }).click();
  await pg.locator('.sheet-panel').waitFor();
  await back();
  ok('③ 메뉴 칸 「뒤로」 → 칸만 닫힘', (await sheetOpen()) === 0 && (await pg.getByTestId('capture-start').isVisible()), await where());
  await back();
  ok('③ 한 번 더 「뒤로」 → 점검 목록', await home());

  // ④ 기록 창 → 카메라
  await toFloor();
  await tapPin();
  await pg.locator('.sheet-panel').getByRole('button', { name: /^사진 (더 )?찍기/ }).click();
  await pg.waitForFunction(() => {
    const v = document.querySelector('.cam video');
    return v && v.videoWidth > 0;
  });
  await back();
  await pg.waitForTimeout(500);
  ok('④ 카메라에서 「뒤로」 → 카메라만 닫힘(기록 창은 남음)', (await pg.locator('.cam').count()) === 0 && (await sheetOpen()) === 1);
  await back();
  ok('④ 또 「뒤로」 → 기록 창 닫힘, 층 화면', (await sheetOpen()) === 0 && (await pg.getByTestId('capture-start').isVisible()));
  await back();
  ok('④ 또 「뒤로」 → 점검 목록', await home(), await pg.evaluate(() => location.hash));

  // ⑥ 메뉴 칸에서 다른 화면으로
  await toFloor();
  await pg.getByRole('button', { name: '메뉴', exact: true }).click();
  await pg.locator('.sheet-panel').waitFor();
  // 로그인하지 않은 휴대폰이라 메뉴가 펴져 있다(로그인했으면 접힘 — fast-sync-check ⑤)
  await pg.getByRole('button', { name: /PC로 보내기/ }).click();
  await pg.waitForFunction(() => location.hash.endsWith('/send'));
  await pg.waitForTimeout(300);
  await back();
  ok('⑥ 메뉴 → PC로 보내기 → 「뒤로」 한 번에 층 화면', (await pg.getByTestId('capture-start').isVisible()) && (await sheetOpen()) === 0, await where());
  await back();
  ok('⑥ 또 「뒤로」 → 점검 목록', await home(), await where());

  // ⑩ 층 바꾸기·나가기 전 확인 (층 5개짜리 집)
  await pg.evaluate(async () => {
    const db = await import('/src/lib/db.ts');
    const p = await db.createProject('예시빌딩 층많음', '2026-12-31');
    const now = Date.now();
    const c = new OffscreenCanvas(600, 400);
    c.getContext('2d').fillRect(0, 0, 10, 10);
    const blob = await c.convertToBlob({ type: 'image/png' });
    let first = '';
    for (let i = 0; i < 5; i += 1) {
      const id = db.newId();
      first ||= id;
      await db.putSheet({ id, projectId: p.id, name: `${i + 1}층`, order: i, kind: 'plan', mime: 'image/png', width: 600, height: 400, blob, createdAt: now, updatedAt: now });
    }
    const pin = db.newId();
    await db.putPin({ id: pin, projectId: p.id, sheetId: first, number: 1, x: 0.5, y: 0.5, location: '', memo: '', createdAt: now, updatedAt: now });
    await db.addPhotoTo({ sheetId: first, pinId: pin }, { id: db.newId(), blob, thumb: blob, mime: 'image/png', origName: 'a.png', size: blob.size, takenAt: now, createdAt: now });
  });
  const openMany = async () => {
    if (!(await home())) await pg.goto(`${APP}#/`);
    await pg.waitForTimeout(700);
    await pg.getByTestId('project-row').filter({ hasText: '예시빌딩 층많음' }).first().click();
    await pg.getByTestId('capture-start').waitFor();
    await pg.waitForTimeout(400);
  };
  const tab = () => pg.locator('.tab[aria-selected="true"]').first().textContent();
  const pick = async (n) => {
    await pg.getByTestId('all-floors').click();
    await pg.locator('.cam-cover').getByRole('button', { name: new RegExp(`^${n}층`) }).click();
    await pg.locator('.tab[aria-selected="true"]', { hasText: `${n}층` }).waitFor();
    await pg.waitForTimeout(400);
  };
  await openMany();
  await pg.getByTestId('all-floors').click();
  await pg.locator('.cam-cover').waitFor();
  await back();
  ok('⑩ 「모든 층」에서 「뒤로」 → 그 화면만 닫힘', (await pg.locator('.cam-cover').count()) === 0 && (await pg.getByTestId('capture-start').isVisible()), await where());
  await pick(5);
  await pick(3);
  ok('⑩ 「모든 층」으로 5층 → 3층', /3층/.test(await tab()), await tab());
  await back();
  ok('⑩ 층을 두 번 바꾼 뒤 「뒤로」 한 번 → 점검 목록(앞 층으로 안 감)', await home(), await where());
  await openMany();
  await pg.locator('.field-screen .back').click();
  await pg.getByTestId('leave-check').waitFor();
  await back();
  ok('⑩ 나가기 전 확인에서 「뒤로」 → 층 화면', (await pg.getByTestId('leave-check').count()) === 0 && (await pg.getByTestId('capture-start').isVisible()), await where());
  await pg.locator('.field-screen .back').click();
  await pg.getByTestId('leave-check').getByRole('button', { name: /^4층 찍기/ }).click();
  await pg.waitForFunction(() => document.querySelector('.cam video')?.videoWidth > 0);
  await back();
  await pg.waitForTimeout(700);
  ok('⑩ 확인 → 「4층 찍기」 → 카메라에서 「뒤로」 → 확인 화면으로', (await pg.locator('.cam').count()) === 0 && (await pg.getByTestId('leave-check').isVisible()), await where());
  await back();
  ok('⑩ 또 「뒤로」 → 4층 화면', (await pg.getByTestId('leave-check').count()) === 0 && (await pg.getByTestId('capture-start').isVisible()), await where());
  await back();
  ok('⑩ 또 「뒤로」 → 점검 목록', await home(), await where());

  // ⑨ 사진 크게 보기·확인 창
  await toFloor();
  await tapPin();
  await pg.locator('.sheet-panel .thumb:not(.thumb-add)').first().click();
  await pg.locator('.viewer').waitFor();
  await back();
  ok('⑨ 사진 크게 보기에서 「뒤로」 → 사진만 닫히고 기록 창 그대로', (await pg.locator('.viewer').count()) === 0 && (await sheetOpen()) === 1, await where());
  await pg.locator('.sheet-panel .thumb:not(.thumb-add)').first().click();
  await pg.locator('.viewer').getByRole('button', { name: '사진 지우기' }).click();
  await pg.locator('.dialog').waitFor();
  await back();
  const nPhotos = await pg.evaluate(async (id) => (await (await (await import('/src/lib/db.ts')).getDb()).getAll('photos')).filter((x) => x.pinId === id).length, ids.pin);
  ok('⑨ 지우기 확인 창에서 「뒤로」 → 확인 창만 닫힘(사진 그대로, 크게 보기·기록 창 남음)', (await pg.locator('.dialog').count()) === 0 && (await pg.locator('.viewer').count()) === 1 && (await sheetOpen()) === 1 && nPhotos === 1, { n: nPhotos, w: await where() });
  await back();
  await back();
  ok('⑨ 「뒤로」 두 번 더 → 크게 보기, 기록 창 차례로 닫히고 층 화면', (await pg.locator('.viewer').count()) === 0 && (await sheetOpen()) === 0 && (await pg.getByTestId('capture-start').isVisible()), await where());

  // ⑧ 저장이 계속 실패
  await toFloor();
  await tapPin();
  await pg.evaluate(() => {
    const orig = IDBObjectStore.prototype.put;
    window.__restorePut = () => (IDBObjectStore.prototype.put = orig);
    IDBObjectStore.prototype.put = function (...a) {
      if (this.name === 'pins') throw new DOMException('시험용 저장 실패', 'QuotaExceededError');
      return orig.apply(this, a);
    };
  });
  await pg.locator('.sheet-panel textarea').first().fill('보 처짐');
  await pg.getByTestId('pin-save').click();
  await pg.waitForTimeout(800);
  ok('⑧ 저장 실패: 첫 번째는 기록 창이 닫히지 않음', (await sheetOpen()) === 1);
  await back();
  const ask = pg.getByRole('button', { name: '그래도 닫기' });
  ok('⑧ 또 닫으려 하면(「뒤로」) 「그래도 닫기」를 물음', await ask.isVisible().catch(() => false), await where());
  await pg.getByRole('button', { name: '다시 해 보기' }).click();
  await pg.waitForTimeout(300);
  ok('⑧ 「다시 해 보기」 → 기록 창 그대로', (await sheetOpen()) === 1);
  await pg.getByTestId('pin-save').click();
  await ask.waitFor({ timeout: 5000 }).catch(() => {});
  await ask.click();
  await pg.waitForFunction(() => !document.querySelector('.sheet-panel'), null, { timeout: 5000 }).catch(() => {});
  ok('⑧ 「그래도 닫기」 → 닫히고 층 화면', (await sheetOpen()) === 0 && (await pg.getByTestId('capture-start').isVisible()), await where());
  await pg.evaluate(() => window.__restorePut());
  await ctx.close();
}

// ⑤ 사무실 화면(PC)
{
  const tok = (
    await (
      await fetch(cfg.authUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': 'AWSCognitoIdentityProviderService.InitiateAuth' },
        body: JSON.stringify({ AuthFlow: 'USER_PASSWORD_AUTH', ClientId: cfg.clientId, AuthParameters: { USERNAME: USER, PASSWORD: PASS } }),
      })
    ).json()
  ).AuthenticationResult.AccessToken;
  const PID = `proj-${randomUUID()}`;
  const now = Date.now();
  const put = await fetch(`${cfg.apiUrl}/p/${PID}/field`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' },
    body: JSON.stringify({ project: { id: PID, name: '한빛빌딩 정기점검', date: '2026-12-19', createdAt: now, updatedAt: now, metaUpdatedAt: now } }),
  });
  ok('⑤ 시험 점검 올림', put.ok, String(put.status));
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 } });
  const pg = await ctx.newPage();
  pg.setDefaultTimeout(10000);
  pg.on('pageerror', (e) => errors.push(String(e)));
  await pg.goto(`${APP}#/d`);
  await pg.getByRole('button', { name: '들어가기' }).first().click();
  await pg.getByLabel('아이디').fill(USER);
  await pg.getByLabel('비밀번호', { exact: true }).fill(PASS);
  await pg.getByRole('button', { name: '들어가기' }).last().click();
  await pg.getByTestId('dash-row').first().click();
  await pg.getByRole('tab', { name: '건물 정보·서류' }).click();
  await pg.getByRole('button', { name: /^(직접 적기|고치기)$/ }).first().click();
  await pg.locator('.sheet-panel').waitFor();
  const hash = await pg.evaluate(() => location.hash);
  await pg.goBack({ waitUntil: 'commit' }).catch(() => {});
  await pg.waitForTimeout(500);
  ok('⑤ 사무실 화면 건물 정보 칸 「뒤로」 → 칸만 닫히고 점검 화면 그대로', (await pg.locator('.sheet-panel').count()) === 0 && (await pg.evaluate(() => location.hash)) === hash, await pg.evaluate(() => location.hash));

  // ⑦ 집 등록하기
  const sheets = () => pg.locator('.sheet-panel').count();
  const back = async () => {
    await pg.goBack({ waitUntil: 'commit' }).catch(() => {});
    await pg.waitForTimeout(500);
  };
  await pg.evaluate(() => (location.hash = '#/d'));
  await pg.getByRole('button', { name: '집 등록하기' }).click();
  await pg.locator('.sheet-panel').waitFor();
  await back();
  ok('⑦ 「집 등록하기」 칸 「뒤로」 → 칸만 닫히고 점검 목록', (await sheets()) === 0 && (await pg.getByRole('button', { name: '집 등록하기' }).isVisible()));
  await pg.getByRole('button', { name: '집 등록하기' }).click();
  await pg.getByLabel('건물 이름', { exact: true }).fill('한빛빌딩 별관');
  await pg.getByRole('button', { name: '등록하고 도면 넣기' }).click();
  await pg.getByRole('button', { name: '아니요, 새로 등록하기' }).click();
  await pg.waitForFunction(() => location.hash.endsWith('/setup'));
  await pg.locator('h1', { hasText: '한빛빌딩 별관' }).waitFor();
  await back();
  ok('⑦ 등록(칸 → 칸) → 도면 넣기 화면 → 「뒤로」 한 번에 점검 목록', (await sheets()) === 0 && (await pg.getByRole('button', { name: '집 등록하기' }).isVisible()), await pg.evaluate(() => location.hash));
  await ctx.close();
}
await browser.close();
ok('화면 오류 없음', errors.length === 0, errors.join(' | '));
console.log(`\n통과 ${pass} / 실패 ${fail}`);
process.exit(fail ? 1 : 0);
