// 만졌을 때의 반응 확인(2026-12-31 사장님 「이 틀로」 — docs/디자인-규칙.md 4절) — 실제 Edge, 가짜 카메라, 지어낸 자료:
//   ① 누르는 순간 표시: 손가락을 댄 채(떼지 않고) 앞뒤 그림을 견줘 바뀌는지 — 집 줄·층 탭·뒤로·글자 단추·고르는 칸·사진·카메라 단추 …
//      그리고 연 화면마다 보이는 단추·링크 가운데 눌린 표시가 안 걸리는 것이 없는지
//   ② 창은 나온 쪽(아래)으로 들어감: 닫자마자 앱은 이미 닫힌 것으로 치고(다음 누름이 바로 먹음) 겉모습만 내려가다 사라짐
//   ③ 기기의 「움직임 줄이기」: 창이 밀려 올라오지도 내려가지도 않음
//   ④ 고른 것 하나 = 바다색 채움 + 흰 글자(사무실 거르기·층 단추도 휴대폰 층 탭과 같게)
// 사용: 가짜 서버 + 가짜 모드 앱을 켠 뒤  node scripts/touch-feel-check.mjs [앱 주소]   (30초쯤, 한쪽만은 ONLY=field·ONLY=office. 가짜 서버 하나에 확인 도구 하나씩)
import { chromium } from 'playwright-core';
import { randomUUID } from 'node:crypto';
import { fakeProfile } from './fake-profile.mjs';

const APP = process.argv[2] ?? 'http://127.0.0.1:5180/';
const cfg = fakeProfile();
const FAKE = new URL(cfg.apiUrl).origin;
const USER = process.env.FAKE_USER ?? 'tester';
const PASS = process.env.FAKE_PASS ?? 'fake-password-1234';
const BRAND = 'rgb(0, 111, 149)';
let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) pass += 1;
  else fail += 1;
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${cond ? '' : ` — ${extra}`}`);
};
await fetch(`${FAKE}/__test/reset`, { method: 'POST', headers: { 'x-fake-test': '1' } });
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
const errors = [];

/** 누른 채로 앞뒤 그림 견주기. 뗄 때는 단추 밖에서 떼어 눌리지 않게 한다 */
async function press(pg, loc, name, want) {
  await loc.scrollIntoViewIfNeeded();
  await pg.waitForTimeout(80);
  const r = await loc.boundingBox();
  const v = pg.viewportSize();
  const x0 = Math.max(0, r.x);
  const y0 = Math.max(0, r.y);
  const clip = { x: x0, y: y0, width: Math.min(r.x + r.width, v.width) - x0, height: Math.min(r.y + r.height, v.height) - y0 };
  await pg.mouse.move(1, 1);
  const before = await pg.screenshot({ clip });
  await pg.mouse.move(clip.x + clip.width / 2, clip.y + clip.height / 2);
  const still = await pg.screenshot({ clip });
  await pg.mouse.down();
  await pg.waitForTimeout(60);
  const held = await pg.screenshot({ clip });
  const shadow = await loc.evaluate((e) => getComputedStyle(e).boxShadow);
  await pg.mouse.move(1, 1);
  await pg.mouse.up();
  await pg.waitForTimeout(60);
  if (want) ok(`① ${name}: ${want.what}`, want.test(shadow), shadow);
  ok(`① ${name}: 대는 순간 바뀜`, !still.equals(held), before.equals(held) ? '그대로' : '마우스를 올린 것과 같음');
}
/** 지금 화면에서 눌린 표시(:active)가 안 걸리는 단추·링크 */
const silent = (pg) =>
  pg.evaluate(() => {
    const sels = [];
    const walk = (rules) => {
      for (const r of rules) {
        if (r.selectorText?.includes(':active')) sels.push(r.selectorText.replaceAll(':active', ''));
        if (r.cssRules) walk(r.cssRules);
      }
    };
    for (const s of document.styleSheets) walk(s.cssRules);
    return [...document.querySelectorAll('button, a[href], summary')]
      .filter((e) => e.checkVisibility() && !e.disabled && !sels.some((s) => e.matches(s)))
      .map((e) => `${e.tagName}.${e.className} «${e.textContent.trim().slice(0, 16)}»`);
  });
/** 테두리도 바탕도 없는 단추(2027-01-01). 줄 전체를 누르는 것은 안에 단추 모양(.go)이 있어야 하고, 점검 화면의 밑줄 탭만 예외 */
const bare = (pg) =>
  pg.evaluate(() => {
    const boxed = (e, more) => {
      const s = getComputedStyle(e, more);
      return (parseFloat(s.borderTopWidth) > 0 && s.borderTopStyle !== 'none' && parseFloat(s.borderLeftWidth) > 0) || !/^(transparent|rgba\(.*, 0\))$/.test(s.backgroundColor);
    };
    return [...document.querySelectorAll('button, a[href], summary')]
      .filter((e) => e.checkVisibility() && !e.closest('.dash-tabs') && !e.querySelector('img') && !boxed(e) && !boxed(e, '::after') && ![...e.querySelectorAll('.go')].some((g) => boxed(g)))
      .map((e) => `${e.tagName}.${e.className} «${e.textContent.trim().slice(0, 16)}»`);
  });
const heard = async (pg, where) => {
  const left = await silent(pg);
  ok(`① ${where}: 눌린 표시 없는 단추·링크 0`, left.length === 0, `${left.length}개 ${left.slice(0, 4).join(' | ')}`);
  const plain = await bare(pg);
  ok(`① ${where}: 글자뿐인 단추 0(모두 단추 모양)`, plain.length === 0, `${plain.length}개 ${plain.slice(0, 4).join(' | ')}`);
};
const login = async (pg) => {
  await pg.getByRole('button', { name: '들어가기' }).first().click();
  await pg.getByLabel('아이디').fill(USER);
  await pg.getByLabel('비밀번호', { exact: true }).fill(PASS);
  await pg.getByRole('button', { name: '들어가기' }).last().click();
};
const moving = (pg) => pg.evaluate(() => document.getAnimations().map((a) => a.animationName ?? a.id ?? ''));

// ── 휴대폰 ──
async function phone() {
  const ctx = await browser.newContext({ viewport: { width: 375, height: 740 }, hasTouch: true, isMobile: true, permissions: ['camera'] });
  const pg = await ctx.newPage();
  pg.setDefaultTimeout(10000);
  pg.on('pageerror', (e) => errors.push(String(e)));
  pg.on('requestfailed', (r) => r.url().startsWith('blob:') && errors.push(`치운 사진 주소를 다시 부름 ${r.failure()?.errorText}`));
  await pg.goto(APP);
  const ids = await pg.evaluate(async () => {
    const db = await import('/src/lib/db.ts');
    const p = await db.createProject('한빛빌딩', '2026-12-19');
    const now = Date.now();
    const c = new OffscreenCanvas(1200, 800);
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, 1200, 800);
    g.strokeRect(60, 60, 1080, 680);
    const blob = await c.convertToBlob({ type: 'image/png' });
    const sheets = [];
    for (const [order, name] of ['1층', '2층'].entries()) {
      const id = db.newId();
      sheets.push(id);
      await db.putSheet({ id, projectId: p.id, name, order, kind: 'plan', mime: 'image/png', width: 1200, height: 800, blob, createdAt: now, updatedAt: now });
    }
    const pin = db.newId();
    await db.putPin({ id: pin, projectId: p.id, sheetId: sheets[0], number: 1, x: 0.5, y: 0.5, location: '복도', memo: '', createdAt: now, updatedAt: now });
    const oc = new OffscreenCanvas(400, 300);
    const o = oc.getContext('2d');
    o.fillStyle = '#9ab';
    o.fillRect(0, 0, 400, 300);
    const jpg = await oc.convertToBlob({ type: 'image/jpeg' });
    await db.addPhotoTo({ sheetId: sheets[0], pinId: pin }, { id: db.newId(), blob: jpg, thumb: jpg, mime: 'image/jpeg', origName: 'a.jpg', size: jpg.size, takenAt: now, createdAt: now });
    return { pid: p.id, sheets, pin };
  });
  const floor = `${APP}#/p/${ids.pid}?sheet=${ids.sheets[0]}`;
  const openPin = async () => {
    await pg.goto('about:blank');
    await pg.goto(`${floor}&pin=${ids.pin}`);
    await pg.getByTestId('save-state').waitFor();
    await pg.waitForTimeout(400);
  };
  const row = pg.getByTestId('project-row').first().getByRole('button').first();
  await row.waitFor();
  await pg.waitForTimeout(700);
  await press(pg, row, '집 목록 줄', { what: '글자 옆 12px까지 물듦', test: (s) => s.includes('-12px') });
  await press(pg, pg.locator('.link').first(), '글자 단추');
  await heard(pg, '첫 화면');

  await pg.goto(floor);
  await pg.getByTestId('capture-start').waitFor();
  await pg.waitForTimeout(400);
  await press(pg, pg.locator('.tab').nth(1), '층 탭');
  await press(pg, pg.locator('.tab').nth(0), '고른 층 탭');
  await press(pg, pg.locator('.back').first(), '「‹ 목록」');
  await press(pg, pg.getByTestId('capture-start'), '「사진 찍기」');
  await press(pg, pg.locator('.strip-head'), '「모두 보기」 줄');
  await press(pg, pg.locator('.strip-row .thumb').first(), '작은 사진');
  await press(pg, pg.locator('.zoom-ctl button').first(), '도면 확대');
  await heard(pg, '층 화면');

  await openPin();
  await press(pg, pg.locator('.sheet-panel .chip').first(), '고르는 칸');
  await press(pg, pg.locator('.sheet-panel .link').first(), '기록 창 글자 단추');
  await press(pg, pg.locator('.sheet-panel summary').first(), '「더 적기」');
  await heard(pg, '기록 창');

  // ② 닫힘
  const close = () => pg.locator('.sheet-panel .sheet-head button').last();
  const right = await pg.evaluate(async () => {
    document.querySelector('.sheet-panel').scrollTop = 120;
    document.querySelector('.sheet-panel .sheet-head button').click();
    // 저장이 끝나고 닫히는 순간을 그림마다 본다
    for (let i = 0; i < 240; i++) {
      await new Promise((r) => requestAnimationFrame(r));
      if (!document.querySelector('.sheet-panel')) break;
    }
    const g = document.querySelector('.sheet-ghost');
    if (!g) return { ghost: false };
    const at = document.elementFromPoint(187, 640);
    const first = g.getBoundingClientRect().top;
    await new Promise((r) => setTimeout(r, 110));
    return {
      ghost: true,
      scroll: g.scrollTop,
      down: g.getBoundingClientRect().top - first,
      hidden: g.inert && g.getAttribute('aria-hidden') === 'true',
      marks: g.querySelectorAll('[id],[data-testid],[name],audio,video').length + (g.id || g.dataset.testid ? 1 : 0),
      under: !at?.closest('.sheet-ghost'),
      imgs: g.querySelectorAll('img').length,
      drawn: [...g.querySelectorAll('canvas')].filter((c) => c.width > 1 && c.getContext('2d').getImageData(c.width >> 1, c.height >> 1, 1, 1).data[3] === 255).length,
    };
  });
  ok('② 닫으면 겉모습이 아래로 내려감', right.ghost && right.down > 4, JSON.stringify(right));
  ok('② 내려가는 동안 그 아래를 바로 누를 수 있음', right.under === true, JSON.stringify(right));
  ok('② 겉모습은 읽어 주는 기계·확인 도구에 안 잡힘', right.hidden && right.marks === 0, JSON.stringify(right));
  ok('② 보던 자리 그대로 내려감(맨 위로 튀지 않음)', right.scroll > 60, JSON.stringify(right));
  ok('② 내려가는 창의 사진은 보이던 그림 그대로(주소를 다시 부르지 않음)', right.imgs === 0 && right.drawn >= 1, JSON.stringify(right));
  await pg.waitForTimeout(400);
  ok('② 다 내려가면 남는 것 없음', (await pg.locator('.sheet-ghost-box').count()) === 0);
  await openPin();
  await pg.goBack({ waitUntil: 'commit' }).catch(() => {});
  await pg.waitForTimeout(700);
  ok('② 「뒤로」로 닫아도 남는 것 없음, 층 화면 그대로', (await pg.locator('.sheet-ghost, .sheet-panel').count()) === 0 && (await pg.getByTestId('capture-start').isVisible()));

  // 닫자마자 다시 열기: 내려가던 겉모습이 새 창과 겹쳐 남지 않는다
  await pg.getByRole('button', { name: '메뉴' }).click();
  await pg.waitForTimeout(400);
  const again = await pg.evaluate(async () => {
    const menu = [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent).trim() === '메뉴');
    const until = async (f) => {
      for (let i = 0; i < 60 && !f(); i++) await new Promise((r) => requestAnimationFrame(r));
    };
    [...document.querySelectorAll('.sheet-panel .sheet-head button')].pop().click();
    await until(() => !document.querySelector('.sheet-panel'));
    const sinking = document.querySelectorAll('.sheet-ghost').length;
    menu?.click();
    await until(() => document.querySelector('.sheet-panel'));
    await new Promise((r) => requestAnimationFrame(r));
    return { sinking, ghost: document.querySelectorAll('.sheet-ghost').length, panel: document.querySelectorAll('.sheet-panel').length };
  });
  ok('② 닫자마자 다시 열면 겉모습은 바로 비킴', again.sinking === 1 && again.ghost === 0 && again.panel === 1, JSON.stringify(again));
  await pg.waitForTimeout(400);
  await close().click();
  await pg.waitForTimeout(400);

  // ③ 움직임 줄이기
  await pg.emulateMedia({ reducedMotion: 'reduce' });
  const menu = pg.getByRole('button', { name: '메뉴' });
  await menu.click();
  const on = await moving(pg);
  ok('③ 「움직임 줄이기」: 밀려 올라오지 않음', !on.includes('rise'), on.join(','));
  await close().click();
  ok('③ 「움직임 줄이기」: 내려가지 않고 바로 닫힘', (await pg.locator('.sheet-ghost, .sheet-panel').count()) === 0);
  await pg.emulateMedia({ reducedMotion: 'no-preference' });
  await pg.waitForTimeout(400);
  await menu.click();
  await pg.waitForTimeout(300);
  await heard(pg, '메뉴');
  await close().click();
  await pg.waitForTimeout(400);

  // 사진 크게 보기 · 카메라
  await pg.locator('.strip-row .thumb').first().click();
  await pg.locator('.viewer').waitFor();
  await press(pg, pg.locator('.viewer .vbar button').last(), '크게 보기 「닫기」');
  await heard(pg, '사진 크게 보기');
  await pg.locator('.viewer .vbar button').last().click();
  await pg.waitForTimeout(400);
  await pg.getByTestId('capture-start').click();
  await pg.waitForFunction(() => document.querySelector('.cam video')?.videoWidth > 0 && !document.querySelector('.cam-shutter').disabled);
  // 카메라 그림은 계속 움직이므로 영상 밖의 단추만 견준다
  await press(pg, pg.locator('.cam-shutter'), '카메라 셔터', { what: '덧칠 없이 가운데만 작아짐', test: (s) => s === 'none' });
  await press(pg, pg.locator('.cam-btn').first(), '카메라 층 단추');
  await press(pg, pg.locator('.cam-chip[aria-pressed="true"]').first(), '카메라 고른 배율');
  await heard(pg, '카메라');
  await pg.getByRole('button', { name: '다른 층', exact: true }).click();
  await pg.locator('.floor-grid').waitFor();
  await press(pg, pg.locator('.floor-grid .chip').last(), '카메라 층 고르기 칸');
  await heard(pg, '카메라 층 고르기');
  await ctx.close();
}

// ── 사무실(PC) ──
async function office() {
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
  const sheet = (name, order) => ({ id: `sheet-${randomUUID()}`, name, order, kind: 'noplan', mime: '', width: 0, height: 0, createdAt: now, updatedAt: now });
  const sheets = [sheet('지하1층', 0), sheet('1층', 1)];
  const put = await fetch(`${cfg.apiUrl}/p/${PID}/field`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      project: { id: PID, name: '예시빌딩 정기점검', date: '2026-12-19', createdAt: now, updatedAt: now, metaUpdatedAt: now },
      sheets,
      pins: sheets.map((x, i) => ({ id: `pin-${randomUUID()}`, sheetId: x.id, number: i + 1, x: 0.5, y: 0.5, location: '복도', memo: '', createdAt: now, updatedAt: now })),
    }),
  });
  ok('④ 시험 점검 올림', put.ok, String(put.status));
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 } });
  const pg = await ctx.newPage();
  pg.setDefaultTimeout(10000);
  pg.on('pageerror', (e) => errors.push(String(e)));
  await pg.goto(`${APP}#/d`);
  await login(pg);
  await pg.getByTestId('dash-row').first().waitFor();
  await pg.waitForTimeout(400);
  const look = (sel) => pg.locator(sel).first().evaluate((e) => ({ bg: getComputedStyle(e).backgroundColor, fg: getComputedStyle(e).color, cnt: getComputedStyle(e.querySelector('.cnt') ?? e).color }));
  const filled = (l) => l.bg === BRAND && l.fg === 'rgb(255, 255, 255)' && l.cnt === 'rgb(255, 255, 255)';
  const seg = await look('.dash-seg button[aria-pressed="true"]');
  ok('④ 목록 거르기: 고른 것은 바다색 채움 + 흰 글자', filled(seg), JSON.stringify(seg));
  await press(pg, pg.locator('.dash-seg button').nth(1), '목록 거르기');
  await press(pg, pg.getByTestId('dash-row').first(), '점검 목록 줄');
  await heard(pg, '사무실 점검 목록');
  await pg.goto(`${APP}#/d/${PID}`);
  await pg.locator('.dash-floors button').first().waitFor();
  const fl = await look('.dash-floors button[aria-pressed="true"]');
  ok('④ 층 단추: 고른 것은 바다색 채움 + 흰 글자', filled(fl), JSON.stringify(fl));
  await press(pg, pg.locator('.dash-floors button').nth(1), '층 단추');
  await press(pg, pg.getByRole('tab').nth(1), '큰 탭');
  await heard(pg, '사무실 층별로 보기');
  await pg.getByRole('tab', { name: '건물 정보·서류' }).click();
  await pg.waitForTimeout(500);
  await heard(pg, '사무실 건물 정보·서류');
  await pg.getByRole('button', { name: /^(직접 적기|고치기)$/ }).first().click();
  await pg.locator('.sheet-panel').waitFor();
  await pg.waitForTimeout(400);
  const same = await pg.evaluate(async () => {
    const tall = document.querySelector('.sheet-panel').offsetHeight;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    for (let i = 0; i < 60 && document.querySelector('.sheet-panel'); i++) await new Promise((r) => requestAnimationFrame(r));
    const g = document.querySelector('.sheet-ghost');
    return { tall, ghost: g?.offsetHeight ?? 0, dash: !!g?.closest('.dash') };
  });
  ok('② 사무실 창은 내려가는 동안 모양이 그대로', Math.abs(same.tall - same.ghost) <= 1 && same.dash, JSON.stringify(same));
  await pg.waitForTimeout(500);
  ok('② 사무실 창도 닫은 뒤 남는 것 없음', (await pg.locator('.sheet-ghost, .sheet-panel').count()) === 0);
  await ctx.close();
}

for (const [name, run, key] of [['휴대폰', phone, 'field'], ['사무실', office, 'office']]) {
  if (process.env.ONLY && process.env.ONLY !== key) continue;
  try {
    await run();
  } catch (e) {
    ok(`${name} 끝까지 감`, false, String(e).split('\n').slice(0, 3).join(' '));
  }
}
ok('화면 오류 없음', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();
console.log(`\n${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);
