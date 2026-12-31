// 사용성 재기(2026-12-31 사장님 「UX UI를 최대한 개선하여 사용성을 최대한」)
//   실제 점검 크기의 지어낸 자료(집 13곳, 층 11개, 사진 48장)로 자주 하는 일을 끝까지 해 보며
//   「누른 횟수」와 「누를 것이 화면 밖이라 민 횟수」를 센다. 고치기 전·후를 같은 도구로 재서 비교한다.
//   화면 그림: test-output/ux-walk/ · 숫자: test-output/ux-walk/result.json
// 사용: npm run fake-server · npm run dev:fake 를 켠 뒤 node scripts/ux-walk.mjs [앱 주소]   (한쪽만: ONLY=field 또는 ONLY=office)
// 통과·실패 시험이 아니라 재는 도구다. 새 화면의 단추가 있으면 그것을, 없으면 예전 길로 간다.
import { chromium } from 'playwright-core';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fakeProfile } from './fake-profile.mjs';

const APP = process.argv[2] ?? 'http://127.0.0.1:5180/';
const ONLY = process.env.ONLY ?? '';
const cfg = fakeProfile();
const FAKE = new URL(cfg.apiUrl).origin;
const USER = process.env.FAKE_USER ?? 'tester';
const PASS = process.env.FAKE_PASS ?? 'fake-password-1234';
const out = resolve('test-output/ux-walk');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const sha = (buf) => createHash('sha256').update(buf).digest('hex');
let tok = '';
async function token() {
  if (tok) return tok;
  const r = await fetch(cfg.authUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': 'AWSCognitoIdentityProviderService.InitiateAuth' },
    body: JSON.stringify({ AuthFlow: 'USER_PASSWORD_AUTH', ClientId: cfg.clientId, AuthParameters: { USERNAME: USER, PASSWORD: PASS } }),
  });
  return (tok = (await r.json()).AuthenticationResult.AccessToken);
}
async function api(method, path, body) {
  const r = await fetch(`${cfg.apiUrl}${path}`, {
    method,
    headers: { authorization: `Bearer ${await token()}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`${method} ${path} ${r.status} ${JSON.stringify(j)}`);
  return j;
}
const id = (p) => `${p}-${randomUUID()}`;

await fetch(`${FAKE}/__test/reset`, { method: 'POST', headers: { 'x-fake-test': '1' } });
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });

// ── 시험 자료(모두 지어낸 값) ──
const FLOORS = ['지하3층', '지하2층', '지하1층', '1층', '2층', '3층', '4층', '5층', '6층', '7층', '옥상'];
const painter = await (await browser.newContext()).newPage();
await painter.setContent('<canvas></canvas>');
const drawn = await painter.evaluate((names) => {
  const c = document.querySelector('canvas');
  const g = c.getContext('2d');
  const b64 = (type) => c.toDataURL(type, 0.8).split(',')[1];
  const plans = names.map((name) => {
    c.width = 1600;
    c.height = 1100;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, 1600, 1100);
    g.strokeStyle = '#2b2b2b';
    g.lineWidth = 10;
    g.strokeRect(80, 80, 1440, 860);
    g.lineWidth = 6;
    for (const [x, y, w, h] of [[80, 80, 420, 360], [500, 80, 520, 360], [1020, 80, 500, 360], [80, 580, 560, 360], [640, 580, 240, 360], [880, 580, 640, 360]]) g.strokeRect(x, y, w, h);
    g.lineWidth = 3;
    for (let i = 0; i < 9; i++) g.strokeRect(650, 590 + i * 38, 100, 38);
    g.fillStyle = '#2b2b2b';
    g.font = '34px sans-serif';
    for (const [t, x, y] of [['사무실 1', 210, 270], ['사무실 2', 690, 270], ['회의실', 1220, 270], ['창고', 320, 770], ['계단', 780, 770], ['화장실', 1150, 770], ['복도', 740, 525]]) g.fillText(t, x, y);
    g.font = 'bold 44px sans-serif';
    g.fillText(`${name} 평면도`, 650, 1030);
    return b64('image/png');
  });
  const photo = (w, h, i) => {
    c.width = w;
    c.height = h;
    const wall = g.createLinearGradient(0, 0, w, h);
    wall.addColorStop(0, `hsl(${30 + ((i * 7) % 40)} 14% ${70 + (i % 5) * 3}%)`);
    wall.addColorStop(1, `hsl(${30 + ((i * 7) % 40)} 12% ${52 + (i % 4) * 3}%)`);
    g.fillStyle = wall;
    g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(60,60,60,.35)';
    g.fillRect(0, h * 0.82, w, h * 0.18);
    g.strokeStyle = 'rgba(40,30,25,.75)';
    g.lineWidth = w / 160;
    g.beginPath();
    let x = w * (0.2 + (i % 6) * 0.1);
    g.moveTo(x, h * 0.05);
    for (let k = 1; k < 9; k++) g.lineTo((x += ((i * 13 + k * 29) % 40) - 14), h * (0.05 + k * 0.09));
    g.stroke();
    return b64('image/jpeg');
  };
  return { plans, bigs: Array.from({ length: 12 }, (_, i) => photo(1200, 900, i)), smalls: Array.from({ length: 12 }, (_, i) => photo(320, 240, i)) };
}, FLOORS);
const buf = (s) => Buffer.from(s, 'base64');
const plans = drawn.plans.map(buf);
const bigs = drawn.bigs.map(buf);
const smalls = drawn.smalls.map(buf);

const PID = id('proj');
const now = Date.now() - 60_000;
const sheets = FLOORS.map((name, i) => ({ id: id('sheet'), name, order: i, kind: 'plan', mime: 'image/png', width: 1600, height: 1100, createdAt: now, updatedAt: now }));
const pins = [];
const photos = [];
const files = [];
const add = (kind, fid, bytes, mime) => files.push({ kind, id: fid, bytes, mime, size: bytes.length, sha256: sha(bytes) });
sheets.forEach((s, i) => {
  add('sheet', s.id, plans[i], 'image/png');
  s.sha256 = files.at(-1).sha256;
});
const WHERE = ['복도 천장', '계단실 벽', '화장실 바닥', '창고 앞'];
for (const [si, n] of [[2, 6], [3, 10], [4, 8], [5, 8], [7, 12], [10, 4]].values()) {
  const nPin = Math.ceil(n / 4);
  const here = Array.from({ length: nPin }, (_, k) => {
    const p = { id: id('pin'), sheetId: sheets[si].id, number: k + 1, x: 0.2 + 0.25 * k, y: k % 2 ? 0.7 : 0.35, location: WHERE[(si + k) % 4], memo: k % 2 ? '물 자국이 있음' : '', parts: k % 2 ? ['균열·누수', '벽'] : [], createdAt: now, updatedAt: now };
    pins.push(p);
    return p;
  });
  for (let k = 0; k < n; k++) {
    const pid = id('photo');
    const pick = photos.length % 12;
    const at = now - (n - k) * 1000;
    photos.push({ id: pid, pinId: here[k % nPin].id, mime: 'image/jpeg', origName: 'IMG.jpg', size: bigs[pick].length, takenAt: at, createdAt: at, updatedAt: at });
    add('photo', pid, bigs[pick], 'image/jpeg');
    add('thumb', pid, smalls[pick], 'image/jpeg');
  }
}
const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
await api('PUT', `/p/${PID}/field`, { project: { id: PID, name: '한빛빌딩 정기점검', date: today, createdAt: now, updatedAt: now, metaUpdatedAt: now }, sheets, pins, photos, audios: [], tombstones: [], files: files.map(({ bytes, ...f }) => f) });
await Promise.all(
  Array.from({ length: 6 }, async (_, w) => {
    for (let i = w; i < files.length; i += 6) {
      const f = files[i];
      const t = await api('POST', `/p/${PID}/files/upload-url`, { kind: f.kind, id: f.id, sha256: f.sha256, size: f.size, mime: f.mime });
      if (t.done) continue;
      const r = await fetch(t.url, { method: 'PUT', headers: t.headers, body: f.bytes });
      if (!r.ok) throw new Error(`PUT ${r.status}`);
      await api('POST', `/p/${PID}/files/done`, { kind: f.kind, id: f.id, sha256: f.sha256, size: f.size });
    }
  }),
);
await api('PATCH', `/p/${PID}/building`, { building: { roadAddress: '서울특별시 중구 예시대로 123', name: '한빛빌딩', mainUse: '업무시설', floors: '지하 3층, 지상 7층' } });
for (let i = 1; i <= 12; i++) {
  const p = id('proj');
  await api('PUT', `/p/${p}/field`, { project: { id: p, name: `예시빌딩 ${i}호`, date: `2026-${String(i).padStart(2, '0')}-1${i % 9}`, createdAt: now, updatedAt: now, metaUpdatedAt: now } });
  await api('PATCH', `/p/${p}/building`, { building: { roadAddress: `서울특별시 중구 보기로 ${i * 11}`, name: `예시빌딩 ${i}호`, mainUse: i % 2 ? '업무시설' : '근린생활시설' } });
}

// ── 세기 ──
const result = {};
/** 화면마다 따로 센다(현장·사무실을 나란히 돌려도 섞이지 않게) */
const counts = new WeakMap();
const task = (pg, name) => counts.set(pg, (result[name] = { taps: 0, moves: 0 }));
const curOf = (pg) => counts.get(pg);
/** 누르기 한 번. 화면 밖에 있으면 손가락으로 몇 번 밀어야 하는지 더한다 */
async function tap(pg, loc) {
  await loc.waitFor({ state: 'attached' });
  const far = await loc.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const W = innerWidth;
    const H = innerHeight;
    // 가운데가 실제로 보이고 눌리는가
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const hit = cx > 0 && cy > 0 && cx < W && cy < H ? document.elementFromPoint(cx, cy) : null;
    if (hit && (hit === el || el.contains(hit) || hit.contains(el))) return 0;
    const dx = cx < 0 ? -cx : cx > W ? cx - W : 0;
    const dy = cy < 0 ? -cy : cy > H ? cy - H : 0;
    // 한 번 밀면 화면의 70% 쯤 간다
    return Math.max(1, Math.ceil(dx / (W * 0.7)) + Math.ceil(dy / (H * 0.7)));
  });
  const cur = curOf(pg);
  cur.moves += far;
  cur.taps += 1;
  await loc.click();
}
const shot = (pg, name) => pg.screenshot({ path: resolve(out, `${name}.png`) });
async function login(pg) {
  await pg.getByRole('button', { name: '들어가기' }).first().click();
  await pg.getByLabel('아이디').fill(USER);
  await pg.getByLabel('비밀번호', { exact: true }).fill(PASS);
  await pg.getByRole('button', { name: '들어가기' }).last().click();
}
const quiet = (pg) => pg.addStyleTag({ content: '.toast{display:none!important}' });
const camReady = (pg) =>
  pg.waitForFunction(() => {
    const v = document.querySelector('.cam video');
    return v && v.videoWidth > 0 && !document.querySelector('.cam-shutter').disabled;
  });
const shutter = (pg) => pg.getByRole('button', { name: '찍기', exact: true });
const safe = async (name, fn) => {
  try {
    await fn();
  } catch (e) {
    result[name] = { ...(result[name] ?? {}), error: String(e).split('\n')[0] };
  }
};

async function field() {
  const ctx = await browser.newContext({ viewport: { width: 375, height: 740 }, hasTouch: true, isMobile: true, permissions: ['camera'] });
  const pg = await ctx.newPage();
  pg.setDefaultTimeout(9000);
  await pg.goto(APP);
  await login(pg);
  await pg.getByTestId('project-row').first().waitFor({ timeout: 15000 });
  await quiet(pg);
  await pg.waitForTimeout(700);
  await shot(pg, 'f1-집목록');
  const house = () => pg.getByTestId('project-row').filter({ hasText: '한빛빌딩' }).first().getByRole('button').first();
  await safe('현장 1. 집을 열고 첫 사진', async () => {
    task(pg, '현장 1. 집을 열고 첫 사진');
    await tap(pg, house());
    await pg.getByTestId('capture-start').waitFor({ timeout: 30000 });
    await pg.waitForTimeout(600);
    await shot(pg, 'f2-층화면');
    await tap(pg, pg.getByTestId('capture-start'));
    await camReady(pg);
    await tap(pg, shutter(pg));
    await pg.locator('.cam-title', { hasText: '1장 저장됨' }).waitFor();
    await shot(pg, 'f3-카메라');
    await pg.getByRole('button', { name: '다 찍었어요' }).click();
    await pg.getByTestId('capture-start').waitFor();
  });
  /** 층 화면에서 그 층으로 */
  const toFloor = async (name) => {
    const all = pg.getByTestId('all-floors');
    const tab = pg.getByRole('tab', { name: new RegExp(`^${name}`) });
    const seen = await tab.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !!at && (at === el || el.contains(at));
    });
    if (!seen && (await all.count())) {
      await tap(pg, all);
      await pg.locator('.floor-grid').waitFor();
      await shot(pg, 'f4-모든층');
      await tap(pg, pg.locator('.floor-grid').getByRole('button', { name: new RegExp(`^${name}`) }));
    } else await tap(pg, tab);
    await pg.waitForFunction((n) => document.querySelector('.tab[aria-selected="true"]')?.textContent?.startsWith(n), name);
  };
  await safe('현장 2. 맨 아래층 보다가 6층으로', async () => {
    await toFloorQuiet('지하3층');
    task(pg, '현장 2. 맨 아래층 보다가 6층으로');
    await toFloor('6층');
    await shot(pg, 'f5-6층');
  });
  // 6층을 찍다가 앱이 꺼진 것으로 친다(세지 않음)
  await pg.getByTestId('capture-start').click();
  await camReady(pg);
  await shutter(pg).click();
  await pg.locator('.cam-title', { hasText: '장 저장됨' }).waitFor();
  await pg.getByRole('button', { name: '다 찍었어요' }).click();
  await pg.getByTestId('capture-start').waitFor();
  async function toFloorQuiet(name) {
    counts.set(pg, { taps: 0, moves: 0 });
    await toFloor(name);
  }
  await safe('현장 3. 앱을 껐다 켜서 6층 이어 찍기', async () => {
    await pg.goto('about:blank');
    await pg.goto(APP);
    await pg.getByTestId('project-row').first().waitFor();
    await quiet(pg);
    await pg.waitForTimeout(900);
    await shot(pg, 'f6-다시켬');
    task(pg, '현장 3. 앱을 껐다 켜서 6층 이어 찍기');
    await tap(pg, house());
    await pg.getByTestId('capture-start').waitFor();
    await pg.waitForTimeout(400);
    if (!(await pg.locator('.tab[aria-selected="true"]').textContent()).startsWith('6층')) await toFloor('6층');
    await tap(pg, pg.getByTestId('capture-start'));
    await camReady(pg);
    await tap(pg, shutter(pg));
    await pg.locator('.cam-title', { hasText: '장 저장됨' }).waitFor();
  });
  await safe('현장 4. 방금 사진에 핀·분류 달고 다음 곳', async () => {
    task(pg, '현장 4. 방금 사진에 핀·분류 달고 다음 곳');
    await tap(pg, pg.getByRole('button', { name: /이 사진에 핀/ }));
    const img = pg.locator('.cam-cover .plan img.sheet').last();
    await img.waitFor();
    await pg.waitForTimeout(300);
    const b = await img.boundingBox();
    await pg.touchscreen.tap(b.x + b.width * 0.3, b.y + b.height * 0.4);
    curOf(pg).taps += 1;
    await pg.getByRole('button', { name: '균열·누수' }).waitFor();
    await pg.waitForTimeout(450);
    await tap(pg, pg.getByRole('button', { name: '균열·누수' }));
    await pg.waitForTimeout(200);
    await shot(pg, 'f7-분류');
    await tap(pg, pg.getByRole('button', { name: '저장하고 다음 곳 찍기' }));
    await pg.locator('.cam-cover').waitFor({ state: 'detached' });
    await pg.getByRole('button', { name: '다 찍었어요' }).click();
    await pg.getByTestId('capture-start').waitFor();
  });
  await safe('현장 5. 기록 창에 위치를 적고 저장', async () => {
    const pin = pg.locator('.plan .pin').first();
    const b = await pin.boundingBox();
    task(pg, '현장 5. 기록 창에 위치를 적고 저장');
    await pg.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
    curOf(pg).taps += 1;
    await pg.getByRole('button', { name: /저장하고 닫기$/ }).waitFor();
    await pg.waitForTimeout(400);
    await shot(pg, 'f8-기록창');
    await tap(pg, pg.getByLabel('위치 이름'));
    await pg.getByLabel('위치 이름').fill('복도 끝');
    await tap(pg, pg.getByRole('button', { name: /저장하고 닫기$/ }));
    await pg.locator('.sheet-panel').waitFor({ state: 'detached' });
  });
  await safe('현장 6. 하나도 안 본 채 「다 확인」이 되는가', async () => {
    task(pg, '현장 6. 하나도 안 본 채 「다 확인」이 되는가');
    await pg.getByRole('button', { name: '점검 목록으로' }).click();
    await pg.getByTestId('leave-check').waitFor();
    await pg.waitForTimeout(500);
    await shot(pg, 'f9-나가기전');
    delete curOf(pg).taps;
    delete curOf(pg).moves;
    curOf(pg).passes = (await pg.getByRole('button', { name: '다 확인했어요' }).count()) > 0;
  });
  await ctx.close();
}

/** 사무실 층 고르기: 단추면 한 번, 휴대폰의 고르기 칸이면 두 번(열기 + 고르기) */
async function pickFloor(pg, testid, name, count) {
  const box = pg.getByTestId(`${testid}-select`);
  if (await box.isVisible().catch(() => false)) {
    const value = await box.locator('option', { hasText: new RegExp(`^${name}`) }).getAttribute('value');
    if (count) await tap(pg, box);
    if (count) curOf(pg).taps += 1;
    await box.selectOption(value);
    return;
  }
  const btn = (testid === 'floor-list' ? pg.locator('.dash-floors') : pg.getByTestId(testid)).getByRole('button', { name: new RegExp(`^${name}`) });
  if (count) await tap(pg, btn);
  else await btn.click();
}

async function office() {
  for (const [W, H, touch, tag] of [
    [1366, 768, false, 'PC'],
    [375, 740, true, '휴대폰'],
  ]) {
    const ctx = await browser.newContext({ viewport: { width: W, height: H }, hasTouch: touch, isMobile: touch });
    const pg = await ctx.newPage();
    pg.setDefaultTimeout(9000);
    await pg.goto(`${APP}#/d`);
    await login(pg);
    await pg.getByTestId('dash-row').first().waitFor({ timeout: 15000 });
    await quiet(pg);
    await pg.waitForTimeout(400);
    await shot(pg, `o1-${tag}-목록`);
    const top = (loc) => loc.evaluate((el) => Math.round(el.getBoundingClientRect().top + scrollY));
    result[`사무실 ${tag} 1. 첫 화면에 보이는 점검 수`] = {
      seen: await pg.getByTestId('dash-row').evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().bottom <= innerHeight).length),
      firstAt: await top(pg.getByTestId('dash-row').first()),
    };
    await pg.getByTestId('dash-row').filter({ hasText: '한빛빌딩' }).getByRole('button').click();
    await pg.getByTestId('floor-photo').first().waitFor();
    await pg.waitForTimeout(700);
    await shot(pg, `o2-${tag}-층별로`);
    result[`사무실 ${tag} 2. 점검을 열면 도면이 나오는 곳(px)`] = { firstAt: await top(pg.getByTestId('floor-plan')), photosAt: await top(pg.getByTestId('floor-photo').first()) };
    await safe(`사무실 ${tag} 3. 사진 5장을 차례로 크게 보기`, async () => {
      // 앞 화면(PC)에서 지운 사진과 상관없는 층에서 잰다
      await pickFloor(pg, 'floor-list', '5층', false);
      await pg.getByTestId('floor-photo').nth(5).waitFor();
      await pg.waitForTimeout(500);
      task(pg, `사무실 ${tag} 3. 사진 5장을 차례로 크게 보기`);
      for (let i = 0; i < 5; i++) {
        const next = pg.locator('.viewer').getByRole('button', { name: '다음 사진' });
        if (i > 0 && (await next.count())) await tap(pg, next);
        else {
          if (i > 0) await tap(pg, pg.locator('.viewer').getByRole('button', { name: '닫기' }));
          await tap(pg, pg.getByTestId('floor-photo').nth(i).getByRole('button', { name: '크게 보기' }));
        }
        await pg.locator('.viewer img').waitFor();
      }
      await shot(pg, `o3-${tag}-크게보기`);
      await pg.locator('.viewer').getByRole('button', { name: '닫기' }).click();
    });
    await safe(`사무실 ${tag} 4. 5층 한 자리 사진 4장에 항목 붙이기`, async () => {
      await pg.evaluate(() => scrollTo(0, 0));
      task(pg, `사무실 ${tag} 4. 5층 한 자리 사진 4장에 항목 붙이기`);
      await tap(pg, pg.getByRole('tab', { name: '사진에 항목 붙이기' }));
      await pg.getByTestId('dash-photo').first().waitFor();
      await pg.waitForTimeout(500);
      await shot(pg, `o4-${tag}-항목`);
      const list = pg.getByTestId('tag-floors');
      let group;
      if (await list.count()) {
        await pickFloor(pg, 'tag-floors', '5층', true);
        await pg.waitForTimeout(400);
        group = pg.getByTestId('dash-pin').filter({ has: pg.getByTestId('dash-photo').nth(3) }).first();
      } else group = pg.locator('section', { has: pg.getByRole('heading', { name: '5층', exact: true }) }).getByTestId('dash-pin').filter({ has: pg.getByTestId('dash-photo').nth(3) }).first();
      const allBtn = group.getByRole('button', { name: '모두 고르기' });
      if (await allBtn.count()) await tap(pg, allBtn);
      else for (let i = 0; i < 4; i++) await tap(pg, group.getByTestId('dash-photo').nth(i).locator('.thumb'));
      await shot(pg, `o5-${tag}-고름`);
      await tap(pg, pg.getByRole('button', { name: '항목 붙이기', exact: true }));
      await pg.locator('.sheet-panel').waitFor();
      await pg.waitForTimeout(300);
      await shot(pg, `o6-${tag}-항목고르기`);
      await tap(pg, pg.locator('.sheet-panel').getByRole('button', { name: /^3\.4\.7/ }).first());
      await pg.locator('.dash-tag').first().waitFor();
    });
    await safe(`사무실 ${tag} 5. 흐린 사진 3장 지우기`, async () => {
      await pg.waitForTimeout(400);
      await pg.evaluate(() => scrollTo(0, 0));
      result[`사무실 ${tag} 6. 사진 옆 「지우기」 글자 수(잘못 누를 곳)`] = { n: await pg.locator('main, #app').getByRole('button', { name: /지우기$/ }).count() };
      task(pg, `사무실 ${tag} 5. 흐린 사진 3장 지우기`);
      const bulk = pg.getByTestId('trash-selected');
      if (await pg.getByTestId('tag-floors').count()) {
        for (let i = 0; i < 3; i++) await tap(pg, pg.getByTestId('dash-photo').nth(i).locator('.thumb'));
        await tap(pg, bulk);
        await tap(pg, pg.getByRole('button', { name: '휴지통으로' }));
      } else
        for (let i = 0; i < 3; i++) {
          await tap(pg, pg.getByTestId('dash-photo').first().getByRole('button', { name: '지우기' }));
          await tap(pg, pg.getByRole('button', { name: '휴지통으로' }));
          await pg.locator('.dialog').waitFor({ state: 'detached' });
          await pg.waitForTimeout(500);
        }
    });
    for (const [tab, name] of [
      ['세움터 순서로 받기', 'o7'],
      ['건물 정보·서류', 'o8'],
    ])
      await safe(`${tag} ${tab}`, async () => {
        await pg.waitForTimeout(400);
        await pg.evaluate(() => scrollTo(0, 0));
        await pg.getByRole('tab', { name: tab }).click();
        await pg.waitForTimeout(500);
        await shot(pg, `${name}-${tag}`);
      });
    await ctx.close();
  }
}

await Promise.all([ONLY === 'office' ? null : field(), ONLY === 'field' ? null : office()]);
await browser.close();
writeFileSync(resolve(out, 'result.json'), JSON.stringify(result, null, 1));
for (const [k, v] of Object.entries(result)) console.log(`${k}: ${v.taps !== undefined ? `누름 ${v.taps} · 밀기 ${v.moves}${v.error ? '' : ` = ${v.taps + v.moves}`}` : JSON.stringify(v)}${v.error ? ` !! ${v.error}` : ''}`);
