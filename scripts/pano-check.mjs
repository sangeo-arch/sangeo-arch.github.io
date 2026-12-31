// 360 촬영 · 사진 모으기 · 돌려 보고 자르기 확인(실제 Edge, 가짜 서버) — 2026-12-30.
//   ① 휴대폰: 「360 촬영」 → 도면에 자리 누르기 → 다시 찍기·옮기기·지우기 → 서버로
//   ② 사무실: 「360 사진 넣기」 → 찍은 시각으로 자리 찾기 → 못 찾은 것 고르기 → 넣기
//   ③ 사무실: 네모 → 돌려 보기 → 칸에 맞춰 보고서 사진으로 → 화면에 보이던 것과 잘린 것이 같은지
//   ④ 카메라 시계가 9시간 다를 때 한 장으로 맞추기
//   ⑤ 휴대폰 너비 375px 에서도 넘치지 않는지
// ①②는 이어지고 ③ ④ ⑤는 제 점검을 따로 만들어 나란히 돈다. 한 부분만: ONLY=3 node scripts/pano-check.mjs
// 사용: npm run fake-server · npm run dev:fake 를 켠 뒤  node scripts/pano-check.mjs [앱 주소]
// 시험 사진: test-fixtures/pano/(깃 제외) — 그림으로 지어낸 복도. base_1~6.jpg(2:1) · big.jpg(15520×7760) · truth_front/back.png · plan3~4.png · crack.jpg · leak.jpg
// 실제 휴대폰·실제 360 카메라 파일 확인은 이 스크립트로 대신할 수 없다.
import { chromium } from 'playwright-core';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fakeProfile } from './fake-profile.mjs';

const APP = process.argv[2] ?? 'http://127.0.0.1:5180/';
const cfg = fakeProfile();
const FAKE = new URL(cfg.apiUrl).origin;
const USER = process.env.FAKE_USER ?? 'tester';
const PASS = process.env.FAKE_PASS ?? 'fake-password-1234';
const out = resolve('test-output/pano-check');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const fx = (n) => readFileSync(resolve('test-fixtures/pano', n));

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail: String(detail) });
  console.log(ok ? '  통과' : '  실패', name, detail === '' ? '' : `— ${detail}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const seen = (loc, ms = 8000) => loc.first().waitFor({ state: 'visible', timeout: ms }).then(() => true, () => false);
const id = (p) => `${p}-${randomUUID()}`;

let access;
async function api(method, path, body) {
  access ??= (
    await (
      await fetch(cfg.authUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': 'AWSCognitoIdentityProviderService.InitiateAuth' },
        body: JSON.stringify({ AuthFlow: 'USER_PASSWORD_AUTH', ClientId: cfg.clientId, AuthParameters: { USERNAME: USER, PASSWORD: PASS } }),
      })
    ).json()
  ).AuthenticationResult.AccessToken;
  const r = await fetch(`${cfg.apiUrl}${path}`, { method, headers: { authorization: `Bearer ${access}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error(`${method} ${path} ${r.status} ${JSON.stringify(j)}`);
  return j;
}
const viewOf = async (pid) => (await api('GET', `/p/${pid}`)).view;
/** 점검 하나를 서버에 바로 만들기(도면·하자 핀·휴대폰 사진) */
async function seed(p) {
  const files = [];
  const add = (kind, fid, bytes, mime) => files.push({ kind, id: fid, bytes, mime, size: bytes.length, sha256: sha(bytes) }) && files.at(-1);
  for (const s of p.sheets) if (s.image) s.sha256 = add('sheet', s.id, s.image, 'image/png').sha256;
  for (const ph of p.photos) {
    add('photo', ph.id, ph.bytes, 'image/jpeg');
    add('thumb', ph.id, ph.small ?? ph.bytes, 'image/jpeg');
  }
  const now = p.at ?? Date.now() - 60_000;
  await api('PUT', `/p/${p.id}/field`, {
    project: { id: p.id, name: p.name, date: '2026-12-30', createdAt: now, updatedAt: now, metaUpdatedAt: now },
    sheets: p.sheets.map(({ image, ...s }, order) => ({ order, kind: image ? 'plan' : 'noplan', mime: image ? 'image/png' : '', width: image ? 1600 : 0, height: image ? 1200 : 0, createdAt: now, updatedAt: now, ...s })),
    pins: p.pins.map((x) => ({ x: 0.5, y: 0.5, location: '', memo: '', createdAt: now, updatedAt: now, ...x })),
    photos: p.photos.map(({ bytes, small: _s, ...x }) => ({ mime: 'image/jpeg', origName: 'IMG.jpg', size: bytes.length, takenAt: now, createdAt: now, updatedAt: now, ...x })),
    audios: [],
    tombstones: [],
    files: files.map(({ bytes, ...f }) => f),
  });
  for (const f of files) {
    const t = await api('POST', `/p/${p.id}/files/upload-url`, { kind: f.kind, id: f.id, sha256: f.sha256, size: f.size, mime: f.mime });
    if (!t.done) await fetch(t.url, { method: 'PUT', headers: t.headers, body: f.bytes });
    await api('POST', `/p/${p.id}/files/done`, { kind: f.kind, id: f.id, sha256: f.sha256, size: f.size });
  }
}
/** 360 카메라가 붙이는 이름 */
const camName = (ms, n) => {
  const d = new Date(ms);
  const p = (v, k = 2) => String(v).padStart(k, '0');
  return `IMG_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}_00_${p(n, 3)}.jpg`;
};
/** 내용이 서로 다른 파일이 되게 꼬리말(COM)을 하나 붙인다 */
const mark = (jpeg, n) => {
  const text = Buffer.from(`shot ${n}`);
  const head = Buffer.from([0xff, 0xfe, 0, text.length + 2]);
  return Buffer.concat([jpeg.subarray(0, 2), head, text, jpeg.subarray(2)]);
};

// ─────────────────────────────────────────────────────────
await fetch(`${FAKE}/__test/reset`, { method: 'POST', headers: { 'x-fake-test': '1' } });
/** 3층·4층·외부, 4층 하자 핀 둘과 휴대폰 사진 둘 — 부분마다 제 것을 하나씩 만든다 */
const building = (name) => {
  const PID = id('hanbit');
  const F = { f3: id('sheet'), f4: id('sheet'), out: id('sheet') };
  const PIN = { a: id('pin'), b: id('pin') };
  return {
    PID,
    F,
    seedWith: (panos = [], shots = []) =>
      seed({
        id: PID,
        name,
        sheets: [{ id: F.f3, name: '3층', image: fx('plan3.png') }, { id: F.f4, name: '4층', image: fx('plan4.png') }, { id: F.out, name: '외부' }],
        pins: [{ id: PIN.a, sheetId: F.f4, number: 1, x: 0.47, y: 0.78, location: '화장실 천장' }, { id: PIN.b, sheetId: F.f4, number: 2, x: 0.68, y: 0.45, location: '벽 균열' }, ...panos],
        photos: [{ id: id('photo'), pinId: PIN.a, bytes: fx('leak.jpg') }, { id: id('photo'), pinId: PIN.b, bytes: fx('crack.jpg') }, ...shots],
      }),
  };
};
const SPOTS = [[0.2, 0.25], [0.14, 0.5], [0.34, 0.75], [0.5, 0.51]];
/** 360 자리와 사진이 이미 들어 있는 점검 */
async function filled(name, pics) {
  const b = building(name);
  const t = Date.now() - 600_000;
  const at = [...SPOTS.map(([x, y], i) => ({ sheetId: b.F.f4, number: i + 1, x, y })), { sheetId: b.F.f3, number: 1, x: 0.3, y: 0.3 }].map((p, i) => ({ id: id('pano'), createdAt: t + i * 12_000, updatedAt: t + i * 12_000, ...p }));
  const small = fx('leak.jpg');
  await b.seedWith(at, pics.map(([i, file, late = 6000], n) => {
    const bytes = mark(fx(file), 200 + n);
    return { id: `p360-${sha(bytes).slice(0, 40)}`, pinId: at[i].id, bytes, small, takenAt: at[i].createdAt + late, origName: camName(at[i].createdAt + late, n + 1) };
  }));
  return { ...b, spots: at };
}

const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const errors = [];
const watch = (pg, who) => {
  pg.setDefaultTimeout(15000);
  pg.on('pageerror', (e) => errors.push(`${who}: ${e}`));
  pg.on('console', (m) => m.type() === 'error' && errors.push(`${who}: ${m.text()}`));
};
async function login(p) {
  await p.getByRole('button', { name: '들어가기' }).first().click();
  await p.getByLabel('아이디').fill(USER);
  await p.getByLabel('비밀번호', { exact: true }).fill(PASS);
  await p.getByRole('button', { name: '들어가기' }).last().click();
  await p.getByLabel('비밀번호', { exact: true }).waitFor({ state: 'detached' });
}
/** 화면 크기 점검: 옆으로 넘침 · 작은 글자 · 작은 누름 칸 */
const layout = (p, root) =>
  p.evaluate((sel) => {
    const box = document.querySelector(sel);
    const vis = (e) => e.offsetParent && e.getBoundingClientRect().width > 0;
    return {
      over: document.documentElement.scrollWidth - window.innerWidth,
      small: [...box.querySelectorAll('*')].filter((e) => vis(e) && [...e.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim()) && parseFloat(getComputedStyle(e).fontSize) < 15).map((e) => e.textContent.slice(0, 16)),
      low: [...box.querySelectorAll('button')].filter((e) => vis(e) && e.getBoundingClientRect().height < 43).map((e) => `${e.textContent.slice(0, 12)} ${Math.round(e.getBoundingClientRect().height)}`),
    };
  }, root);
const goodLayout = (name, l) => check(`${name}: 옆으로 안 넘침 · 15px 아래 글자 없음 · 누름 칸 44px`, l.over <= 0 && !l.small.length && !l.low.length, JSON.stringify(l));

/** 도면이 자리를 잡아 네모가 멈춘 뒤에 누른다 */
const tapSquare = async (scope, label) => {
  await scope.locator('.pin.pano').first().waitFor();
  const read = () =>
    scope.locator('.plan').evaluate((plan, l) => {
      const a = plan.getBoundingClientRect();
      const b = [...plan.querySelectorAll('.pin.pano')].find((x) => x.textContent.trim() === l).getBoundingClientRect();
      return { x: Math.round(b.x + b.width / 2 - a.x), y: Math.round(b.y + b.height / 2 - a.y) };
    }, label);
  let position = await read();
  for (let i = 0; i < 20; i++) {
    await sleep(150);
    const next = await read();
    if (next.x === position.x && next.y === position.y) break;
    position = next;
  }
  await scope.locator('.plan').click({ position, timeout: 6000 }).catch(async (e) => {
    const pg = scope.page();
    await pg.screenshot({ path: resolve(out, `막힘-${Date.now()}.png`) });
    throw e;
  });
};
/** 새 창으로 들어가 그 점검을 연다 */
async function office(who, pid, width = 1360, height = 900) {
  const pg = await (await browser.newContext({ viewport: { width, height }, acceptDownloads: true })).newPage();
  watch(pg, who);
  await pg.goto(`${APP}#/d/${pid}`);
  await login(pg);
  await pg.goto(`${APP}#/d/${pid}`);
  await pg.getByTestId('floor-list').waitFor({ state: 'attached' });
  return pg;
}

// ── ① 휴대폰 ──────────────────────────────────────────────
async function phoneThenGather() {
  const { PID, F, seedWith } = building('한빛빌딩');
  await seedWith();
  console.log('① 휴대폰 「360 촬영」');
  const pc = await browser.newContext({ viewport: { width: 375, height: 740 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const p = await pc.newPage();
  watch(p, '휴대폰');
  // 자리 사이의 걷는 시간은 기다리지 않고 휴대폰 시계를 돌린다(2분 전에서 시작해 한 자리에 12초씩)
  await p.addInitScript(() => {
    const real = Date.now.bind(Date);
    window.__skew = Number(sessionStorage.getItem('skew') ?? -120000);
    Date.now = () => real() + window.__skew;
  });
  const now = () => p.evaluate(() => Date.now());
  const walk = () => p.evaluate(() => sessionStorage.setItem('skew', String((window.__skew += 12000))));
  await p.goto(APP);
  await login(p);
  await p.goto(APP);
  await p.getByTestId('project-row').filter({ hasText: '한빛빌딩' }).getByRole('button').first().click();
  await p.getByRole('tab', { name: /^4층/ }).click();
  await p.getByTestId('pano-start').waitFor();
  // 「도면을 받았어요」 알림이 도면을 가리지 않을 때 찍는다
  await p.locator('.toast').first().waitFor({ state: 'detached', timeout: 15000 });
  await p.screenshot({ path: resolve(out, '1-현장-층화면.png') });
  goodLayout('층 화면', await layout(p, '.field-bottom'));
  check('주 단추는 「사진 찍기」 하나 그대로', (await p.locator('.field-screen .btn-primary').count()) === 1);
  await p.getByTestId('pano-start').click();
  const say = p.getByTestId('pano-say');
  check('처음 안내: 선 자리를 누르세요', /선 자리를 도면에서 누르세요/.test(await say.textContent()));
  const tapPlan = async (fxx, fy) => {
    const b = await p.locator('.plan img.sheet').last().boundingBox();
    await p.touchscreen.tap(b.x + b.width * fxx, b.y + b.height * fy);
  };
  const pressed = [];
  for (const [i, [x, y]] of SPOTS.entries()) {
    await tapPlan(x, y);
    pressed.push(await now());
    await p.locator('.pin.pano.selected', { hasText: String(i + 1) }).waitFor();
    if (i === 3) {
      check('누르면 「4번에서 카메라로 찍으세요」', /4번에서 카메라로 찍으세요/.test(await say.textContent()), await say.textContent());
      await p.screenshot({ path: resolve(out, '2-360-촬영.png') });
    }
    await walk();
    await sleep(750);
  }
  goodLayout('360 촬영 화면', await layout(p, '[data-testid="pano-shoot"]'));
  // 번호가 방 이름을 비켜서도(2027-01-01) 적힌 자리는 누른 곳 그대로, 번호를 눌러도 그 자리, 번호 옆은 새 자리
  const drawn = () =>
    p.evaluate(() => {
      const plan = document.querySelector('.plan img.sheet').getBoundingClientRect();
      return [...document.querySelectorAll('.plan .pin.pano')].map((e) => {
        const r = e.getBoundingClientRect();
        return { n: e.textContent.trim(), x: r.x + r.width / 2, y: r.y + r.height / 2, fx: (r.x + r.width / 2 - plan.x) / plan.width, fy: (r.y + r.height / 2 - plan.y) / plan.height, w: plan.width };
      });
    });
  await p.locator('.pin-tie').first().waitFor();
  const kept = await p.evaluate(async (pid) => (await (await import('/src/lib/db.ts')).loadProjectData(pid)).pins.filter((x) => x.id.startsWith('pano-')).map((x) => [x.number, x.x, x.y]), PID);
  const badge = (await drawn()).find((d) => d.n === '1');
  const moved = Math.hypot(badge.fx - SPOTS[0][0], badge.fy - SPOTS[0][1]) * badge.w;
  check('「사무실」 위의 1번은 옆으로 비켜 그려지고 점이 남음', moved > 20 && (await p.locator('.pin-tie').count()) >= 1, `${moved.toFixed(0)}px`);
  check('적힌 자리는 누른 곳 그대로(넷 모두)', kept.length === 4 && kept.every(([n, x, y]) => Math.abs(x - SPOTS[n - 1][0]) < 0.01 && Math.abs(y - SPOTS[n - 1][1]) < 0.01), JSON.stringify(kept));
  await p.touchscreen.tap(badge.x, badge.y);
  check('비켜 그린 번호를 눌러도 그 자리', await seen(p.locator('.sheet-panel').getByText('360 자리 1')), await p.locator('.sheet-panel').textContent().catch(() => ''));
  await p.locator('.sheet-panel').getByRole('button', { name: '닫기' }).click();
  await p.locator('.sheet-panel').waitFor({ state: 'detached' });
  await sleep(400);
  // 빠른 두 번 톡 → 자리 하나만, 창도 안 뜸
  await p.getByRole('tab', { name: /^3층/ }).click();
  await sleep(300);
  await tapPlan(0.3, 0.3);
  await sleep(90);
  await tapPlan(0.3, 0.3);
  pressed.push(await now());
  await sleep(500);
  check('빠르게 두 번 눌러도 자리 하나, 창이 뜨지 않음', (await p.locator('.pin.pano').count()) === 1 && (await p.locator('.sheet-panel').count()) === 0, await p.locator('.pin.pano').count());
  check('3층 자리 번호는 1부터', (await p.locator('.pin.pano').textContent()).trim() === '1');
  await walk();
  await sleep(300);
  // 다시 찍기(4층 1번)
  await p.getByRole('tab', { name: /^4층/ }).click();
  await sleep(300);
  await tapPlan(...SPOTS[0]);
  await p.getByRole('button', { name: '여기서 다시 찍기' }).waitFor();
  await sleep(500);
  await p.screenshot({ path: resolve(out, '3-자리-누르면.png') });
  await p.getByRole('button', { name: '여기서 다시 찍기' }).click();
  pressed.push(await now());
  await p.locator('.sheet-panel').waitFor({ state: 'detached' });
  check('다시 찍기: 그 자리가 지금 자리로', /1번에서 카메라로 찍으세요/.test(await say.textContent()), await say.textContent());
  // 새로 놓고 옮기고 지우기
  await walk();
  await sleep(300);
  await tapPlan(0.8, 0.3);
  await p.locator('.pin.pano.selected', { hasText: '5' }).waitFor();
  await sleep(800);
  await tapPlan(0.8, 0.3);
  await p.getByRole('button', { name: '자리 옮기기' }).click();
  await tapPlan(0.8, 0.7);
  await p.getByText('자리를 옮겼어요').waitFor();
  // 옮긴 바로 뒤의 빠른 두 번째 톡은 무시한다(사람은 이보다 천천히 누른다)
  await sleep(800);
  const local = () =>
    p.evaluate(async (pid) => {
      const d = await (await import('/src/lib/db.ts')).loadProjectData(pid);
      return d.pins.filter((x) => x.id.startsWith('pano-'));
    }, PID);
  check('옮긴 자리가 저장됨', (await local()).some((x) => x.number === 5 && Math.abs(x.y - 0.7) < 0.02));
  await tapPlan(0.8, 0.7);
  await p.getByRole('button', { name: '자리 지우기' }).click();
  await p.locator('.dialog').getByRole('button', { name: '자리 지우기' }).click();
  await p.getByText('자리를 지웠어요').waitFor();
  check('지우면 네 자리', (await p.locator('.pin.pano').count()) === 4, await p.locator('.pin.pano').count());
  await p.goBack();
  check('안드로이드 「뒤로」 = 도면으로', (await seen(p.getByTestId('capture-start'))) && p.url().includes(PID), p.url());
  check('현장 도면에는 360 자리가 하자 핀으로 섞이지 않음', (await p.locator('.plan .pin').count()) === 0, await p.locator('.plan .pin').count());
  await p.getByRole('button', { name: '점검 목록으로' }).click();
  check('목록에서 360 자리 수', await seen(p.getByText('핀 0 · 360 자리 5')), await p.getByTestId('project-row').first().textContent());
  await p.evaluate(() => ((window.__skew = 0), sessionStorage.setItem('skew', '0')));
  // 안내 글에도 같은 말이 있어서 그 줄 글자가 딱 이것일 때까지 본다
  await p.waitForFunction(() => [...document.querySelectorAll('[data-testid="project-row"]')].some((r) => /한빛빌딩/.test(r.textContent) && [...r.querySelectorAll('[data-testid="sync-line"]')].some((e) => e.textContent.trim() === '모두 올라갔어요')), null, { timeout: 20000 });
  const v1 = await viewOf(PID);
  const spots = v1.pins.filter((x) => x.id.startsWith('pano-')).sort((a, b) => a.createdAt - b.createdAt);
  check('서버에 자리 5곳', spots.length === 5, spots.map((s) => `${s.number}`).join());

  // ── ② 사진 모으기 ──────────────────────────────────────────
  console.log('② 사무실 「360 사진 넣기」');
  const oc = await browser.newContext({ viewport: { width: 1360, height: 900 }, acceptDownloads: true });
  const o = await oc.newPage();
  watch(o, '사무실');
  await o.goto(`${APP}#/d/${PID}`);
  await login(o);
  await o.goto(`${APP}#/d/${PID}`);
  await o.getByTestId('floor-list').waitFor();
  await o.getByTestId('floor-list').getByRole('button', { name: /4층/ }).click();
  await o.locator('.dash-plan .pin.pano').first().waitFor();
  check('도면에 네모 넷·동그라미 둘', (await o.locator('.dash-plan .pin.pano').count()) === 4 && (await o.locator('.dash-plan .pin:not(.pano)').count()) === 2);
  check('사진 수에 360 자리가 안 섞임', /사진 2장 모두 올라옴/.test(await o.locator('.dash-sub').first().textContent()));
  await sleep(300);
  await o.screenshot({ path: resolve(out, '4-사무실-층별로.png') });

  // 자리마다 누르고 1초 뒤에 찍은 것 + 1번 다시 찍은 것 + 마지막 자리에서 한 장 더 + 보통 사진 + 카메라 원본
  const lag = 6000;
  const at = [...pressed.map((t) => t + lag), pressed.at(-1) + 9000];
  const pics = ['base_1.jpg', 'base_2.jpg', 'base_5.jpg', 'big.jpg', 'base_3.jpg', 'base_6.jpg', 'base_4.jpg'];
  const files = pics.map((n, i) => ({ name: camName(at[i], i + 1), mimeType: 'image/jpeg', buffer: mark(fx(n), i + 1) }));
  const blank = async () => (await o.getByTestId('blank-360').textContent()).trim();
  check('사진 없는 360 자리를 층별로 보기에서 알림', /^360 자리 5곳에 사진이 아직 없어요 \(.*3층\s1곳.*\)\.$/.test(await blank()) && /4층\s4곳/.test(await blank()), await blank());
  const row3 = o.getByTestId('floor-list').getByRole('button', { name: /3층/ });
  check('360 자리만 있는 층은 「없음」이 아니라 「360 1곳」', /360 1곳/.test(await row3.textContent()) && (await row3.locator('.none').count()) === 0, await row3.textContent());
  await o.getByTestId('gather').click();
  await o.getByTestId('pano-import').waitFor();
  await o.screenshot({ path: resolve(out, '5-사진모으기-처음.png') });
  // 보여 드릴 그림: 360 사진만 골랐을 때
  await o.getByTestId('pano-input').setInputFiles(files);
  await o.waitForFunction(() => document.querySelectorAll('.pano-rows .thumb img').length >= 3, null, { timeout: 30000 });
  await o.screenshot({ path: resolve(out, '6-사진모으기-찾음.png'), fullPage: true });
  const t0 = Date.now();
  await o.getByTestId('pano-input').setInputFiles([...files, { name: 'crack.jpg', mimeType: 'image/jpeg', buffer: fx('crack.jpg') }, { name: 'IMG_1.insp', mimeType: 'application/octet-stream', buffer: Buffer.from('x') }]);
  // 앞에서 고른 결과가 아직 화면에 있다 → 섞인 두 파일의 까닭이 뜰 때까지
  await o.getByTestId('pano-bad').nth(1).waitFor();
  await o.getByTestId('pano-count').waitFor();
  check('7장 가운데 5장 자리를 찾음(다시 찍기 전 것과 한 장 더 찍은 것은 뺌)', /7장 가운데 5장은 자리를 찾았어요/.test(await o.getByTestId('pano-count').textContent()), await o.getByTestId('pano-count').textContent());
  check('한 장은 여쭘', /1장은 자리를 골라 주세요/.test(await o.getByTestId('pano-ask').textContent()));
  check('다시 찍기 전 사진 한 장은 뺐다고 알림', /같은 자리를 다시 찍어, 먼저 찍은 1장은 뺐어요/.test(await o.getByTestId('pano-old').textContent()));
  const bad = await o.getByTestId('pano-bad').allTextContents();
  check('360 이 아닌 파일은 까닭과 함께 뺌', bad.length === 2 && bad.some((t) => /360 사진이 아니라서 뺐어요\(crack\.jpg\)/.test(t)) && bad.some((t) => /\.insp.*JPG로 내보낸/.test(t)), bad.join(' | '));
  check('시계가 다르다고 잘못 알리지 않음', (await o.getByTestId('clock-fix').count()) === 0);
  await o.waitForFunction(() => document.querySelectorAll('.pano-rows .thumb img').length >= 3, null, { timeout: 30000 });
  console.log(`   고른 뒤 처음 세 장의 작은 그림까지 ${((Date.now() - t0) / 1000).toFixed(1)}초`);
  await o.screenshot({ path: resolve(out, '6-2-다른-파일이-섞이면.png'), fullPage: true });
  // 펼친 360 그림(가로가 세로의 두 배, 벽이 휘어 보인다)은 어디에도 보이지 않는다(2026-12-31 사장님)
  const shape = await o.locator('.pano-gather img').evaluateAll((l) => l.filter((e) => !e.classList.contains('sheet')).map((e) => e.naturalWidth / e.naturalHeight));
  check('목록 사진은 펼친 그림이 아니라 보통 사진', shape.length >= 3 && shape.every((r) => r === 1.5), shape.join());
  await o.getByRole('button', { name: /나머지 2장 보기/ }).click();
  const rows = await o.getByTestId('pano-row').allTextContents();
  // 여쭙는 사진의 층(4층)부터 층·번호 순서로 늘어놓는다. 자리와 사진이 맞는지는 넣은 뒤 서버에서도 본다(찍은 시각으로)
  // node 에 한국어 시각 글자가 없는 PC 가 있어 「11:24」 부분만 견준다
  const minute = (i) => ` ${new Date(at[i]).getHours() % 12 || 12}:${String(new Date(at[i]).getMinutes()).padStart(2, '0')}`;
  check('자리마다 제 사진(층·번호 순)', rows.length === 5 && [['4층 360 자리 1', 5], ['4층 360 자리 2', 1], ['4층 360 자리 3', 2], ['4층 360 자리 4', 3], ['3층 360 자리 1', 4]].every(([t, i], k) => rows[k].includes(t) && rows[k].includes(minute(i))), rows.join(' | '));
  // 찾은 사진을 누르면 돌려 보며 도면과 견준다
  const turned = o.getByTestId('spot-picker').locator('[data-testid="pano-stage"][data-ready="true"]');
  await o.getByTestId('pano-row').nth(2).getByRole('button').click();
  await turned.waitFor({ timeout: 30000 });
  await sleep(500);
  check('돌려 보기에는 자르는 칸이 없음', (await o.getByTestId('spot-picker').getByTestId('pano-frame').count()) === 0);
  const yaw = async () => Number(await turned.getAttribute('data-yaw'));
  const turn = (a, b) => ((b - a + 540) % 360) - 180;
  const y0 = await yaw();
  await o.screenshot({ path: resolve(out, '7-0-돌려-보기.png') });
  await o.getByRole('button', { name: '오른쪽으로 돌리기' }).click();
  await sleep(600);
  const y1 = await yaw();
  check('「오른쪽」을 누르면 오른쪽으로 45도', Math.abs(turn(y0, y1) - 45) <= 2, `${y0} → ${y1}`);
  await o.getByRole('button', { name: '왼쪽으로 돌리기' }).click();
  await sleep(600);
  const y2 = await yaw();
  check('「왼쪽」을 누르면 제자리로', Math.abs(turn(y0, y2)) <= 2, `${y1} → ${y2}`);
  const sb = await turned.boundingBox();
  await o.mouse.move(sb.x + sb.width * 0.7, sb.y + sb.height * 0.4);
  await o.mouse.down();
  await o.mouse.move(sb.x + sb.width * 0.3, sb.y + sb.height * 0.4, { steps: 8 });
  await o.mouse.up();
  await sleep(900);
  check('왼쪽으로 끌면 오른쪽이 보임', turn(y2, await yaw()) > 10, `${y2} → ${await yaw()}`);
  await o.getByRole('button', { name: '이 자리가 맞아요' }).click();
  check('「맞아요」를 누르면 그대로 목록으로', (await o.getByTestId('spot-picker').count()) === 0 && (await o.getByTestId('pano-row').count()) === 5);
  await o.getByTestId('pano-ask-row').getByRole('button').click();
  await o.getByTestId('spot-picker').locator('.pin.pano').first().waitFor();
  await sleep(300);
  await o.screenshot({ path: resolve(out, '7-자리-고르기.png') });
  check('임자 없는 사진은 자리를 미리 골라 두지 않음', await seen(o.getByRole('button', { name: '자리를 아직 안 골랐어요' })));
  await o.getByTestId('spot-picker').locator('.plan').click({ position: await o.getByTestId('spot-picker').evaluate((el) => {
    const plan = el.querySelector('.plan').getBoundingClientRect();
    const pin = [...el.querySelectorAll('.pin.pano')].find((x) => x.textContent.trim() === '3').getBoundingClientRect();
    return { x: pin.x + pin.width / 2 - plan.x, y: pin.y + pin.height / 2 - plan.y };
  }) });
  check('사진이 있는 자리를 고르면 알림', await seen(o.getByTestId('spot-full')));
  await o.getByRole('button', { name: '「4층 360 자리 3」로 하기' }).click();
  check('고르면 6장', /360 사진 6장 넣기/.test(await o.getByTestId('pano-run').textContent()), await o.getByTestId('pano-run').textContent());
  await o.getByTestId('pano-run').click();
  await o.getByTestId('pano-result').waitFor({ timeout: 60000 });
  check('6장 넣음', /360 사진 6장을 넣었어요/.test(await o.getByTestId('pano-result').textContent()), await o.getByTestId('pano-result').textContent());
  await o.screenshot({ path: resolve(out, '8-넣은-뒤.png') });
  const v2 = await viewOf(PID);
  const p360 = v2.photos.filter((x) => x.id.startsWith('p360-'));
  const numOf = (x) => {
    const s = spots.find((k) => k.id === x.pinId);
    return `${s.sheetId === F.f3 ? 3 : 4}-${s.number}`;
  };
  check('서버 원본: 자리·크기가 맞고 바이트가 그대로', p360.length === 6 && p360.every((x) => x.uploaded && x.thumb && files.some((f) => f.name === x.origName && f.buffer.length === x.size && x.id === `p360-${sha(f.buffer).slice(0, 40)}`)), p360.map(numOf).join());
  check('자리마다 넣은 장수', JSON.stringify(p360.map(numOf).sort()) === JSON.stringify(['3-1', '4-1', '4-2', '4-3', '4-3', '4-4']), p360.map(numOf).sort().join());
  const wentTo = [1, 2, 3, 4, 5, 6].map((i) => numOf(p360.find((x) => x.origName === files[i].name))).join();
  check('찍은 사진마다 제 자리로(서버)', wentTo === '4-2,4-3,4-4,3-1,4-1,4-3', wentTo);
  // 넣고 나면 할 일이 남지 않는다: 다시 찍기 전 사진은 「골라 주세요」로 바뀌지 않고, 더 골라도 목록에 그대로 있다
  check('넣은 뒤: 다시 찍기 전 사진을 다시 묻지 않음', (await o.getByTestId('pano-ask').count()) === 0 && /같은 자리를 다시 찍어, 먼저 찍은 1장은 뺐어요/.test(await o.getByTestId('pano-old').textContent()));
  await o.getByTestId('pano-input').setInputFiles([{ name: 'crack.jpg', mimeType: 'image/jpeg', buffer: fx('crack.jpg') }]);
  check('넣은 뒤 「360 사진 더 고르기」: 남은 사진이 사라지지 않음', await seen(o.getByTestId('pano-old')));
  // 같은 사진을 또 고르면
  await o.getByTestId('pano-input').setInputFiles(files.slice(1, 4));
  check('같은 사진을 또 고르면 이미 들어 있다고', await seen(o.getByText(/3장은 이미 들어 있어/)));
  // 휴대폰에서 지운 자리에서 찍은 사진은 앞자리에 말없이 넣지 않고 여쭌다
  const gone = spots.flatMap((s) => s.measures ?? []).filter((m) => m.name === '지운 자리').map((m) => m.value.split('~').map(Number));
  check('지운 자리를 누른 때가 서버까지 감', gone.length === 1 && gone[0][1] > gone[0][0] + 1500, JSON.stringify(gone));
  await o.getByTestId('pano-input').setInputFiles([{ name: camName((gone[0][0] + gone[0][1]) / 2, 77), mimeType: 'image/jpeg', buffer: mark(fx('base_5.jpg'), 77) }]);
  check('지운 자리에서 찍은 사진은 까닭과 함께 여쭘', (await seen(o.getByText(/휴대폰에서 지운 자리에서 찍었어요/))) && (await o.getByTestId('pano-run').count()) === 0);
  await o.getByRole('button', { name: '‹ 도면으로' }).click();
  // 남은 것이 있으면 그만둘지 여쭌다
  if (await o.getByText('360 사진 넣기를 그만둘까요?').isVisible().catch(() => false)) await o.getByRole('button', { name: '그만두기' }).last().click();
  await o.getByTestId('floor-list').waitFor();
  check('다 넣으면 알림이 사라짐', (await o.getByTestId('blank-360').count()) === 0);
  check('사진 수에 360 이 몇 장인지 따로 적음(목록과 같은 수)', /사진 8장 모두 올라옴 \(360\s사진 6장\s포함\)( · 항목 없는 사진 2장)?$/.test((await o.locator('.dash-sub').first().textContent()).trim()), await o.locator('.dash-sub').first().textContent());

  // 사무실이 사진을 넣은 자리는 휴대폰에서 지울 수 없다(휴대폰에는 그 사진이 없어 모르고 지운다)
  await p.getByTestId('project-row').filter({ hasText: '한빛빌딩' }).getByRole('button').first().click();
  await p.getByRole('tab', { name: /^4층/ }).click();
  await p.getByTestId('pano-start').click();
  await sleep(500);
  await tapPlan(...SPOTS[1]);
  await p.getByRole('button', { name: '자리 지우기' }).click();
  check('360 사진이 든 자리는 휴대폰에서 못 지움', (await seen(p.getByText('사무실에서 이 자리에 360 사진 1장을 넣었어요. 사진을 잃지 않게 지우지 않았어요.'))) && (await p.locator('.pin.pano').count()) === 4);
  // 인터넷이 없으면 막지 않고, 지울지 여쭙는 글로 알린다
  await pc.setOffline(true);
  await p.getByRole('button', { name: '자리 지우기' }).first().click();
  check('인터넷이 없으면 물어보는 창으로', await seen(p.getByText(/이미 넣은 360 사진이 있으면 함께 안 보이게 돼요/)));
  await pc.setOffline(false);
}

// ── ③ 돌려 보고 자르기 ────────────────────────────────────
async function turnAndCut() {
  const { PID, F } = await filled('한빛빌딩 별관', [[3, 'big.jpg'], [1, 'base_2.jpg'], [2, 'base_5.jpg'], [2, 'base_4.jpg', 9000], [4, 'base_3.jpg']]);
  const o = await office('사무실', PID);
  /** 두 그림의 평균 차이(0~255) */
  const diff = (a, b) =>
    o.evaluate(
      async ([x, y]) => {
        const px = async (src) => {
          const im = new Image();
          im.src = src;
          await im.decode();
          const c = document.createElement('canvas');
          c.width = 200;
          c.height = 150;
          const g = c.getContext('2d');
          g.imageSmoothingQuality = 'high';
          g.drawImage(im, 0, 0, 200, 150);
          return g.getImageData(0, 0, 200, 150).data;
        };
        const [d, e] = [await px(x), await px(y)];
        let s = 0;
        for (let i = 0; i < d.length; i++) s += Math.abs(d[i] - e[i]);
        return s / (d.length * 0.75);
      },
      [a, b],
    );
  const url64 = (buf, mime = 'image/png') => `data:${mime};base64,${Buffer.from(buf).toString('base64')}`;
  for (const [name, look, truth] of [['앞(원본 크기 15520)', { yaw: 0, pitch: 0, hfov: 60 }, 'truth_front.png'], ['그림 이음매 뒤쪽', { yaw: 170, pitch: -12, hfov: 60 }, 'truth_back.png']]) {
    const big = look.yaw === 0;
    await o.evaluate(() => (document.getElementById('fx') ?? document.body.appendChild(Object.assign(document.createElement('input'), { type: 'file', id: 'fx', hidden: true }))) && 0);
    await o.locator('#fx').setInputFiles({ name: 'x.jpg', mimeType: 'image/jpeg', buffer: fx(big ? 'big.jpg' : 'base_1.jpg') });
    const r = await o.evaluate(async (lk) => {
      const { cutPano } = await import('/src/lib/panoImage.ts');
      const t = performance.now();
      const c = await cutPano(document.getElementById('fx').files[0], lk, 4 / 3);
      const ms = performance.now() - t;
      return { ms, width: c.width, height: c.height, src: await new Promise((ok) => Object.assign(new FileReader(), { onload: (e) => ok(e.target.result) }).readAsDataURL(c.jpeg)) };
    }, look);
    const d = await diff(r.src, url64(fx(truth)));
    check(`자르기 계산이 진짜 모습과 같음: ${name}`, d < 4, `평균 차이 ${d.toFixed(2)} · ${r.width}×${r.height} · ${(r.ms / 1000).toFixed(1)}초`);
  }
  await o.getByTestId('floor-list').getByRole('button', { name: /4층/ }).click();
  const t1 = Date.now();
  await tapSquare(o.getByTestId('floor-plan'), '4');
  const stage = o.getByTestId('pano-stage');
  await o.locator('[data-testid="pano-stage"][data-ready="true"]').waitFor({ timeout: 45000 });
  console.log(`   15520 원본을 받아 여는 데 ${((Date.now() - t1) / 1000).toFixed(1)}초`);
  check('제목이 「4층 360 자리 4」', (await o.locator('.pano-view h2').textContent()) === '4층 360 자리 4');
  await sleep(800);
  const box = await stage.boundingBox();
  const drag = async (dx, dy) => {
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await o.mouse.move(cx, cy);
    await o.mouse.down();
    await o.mouse.move(cx + dx / 2, cy + dy / 2, { steps: 5 });
    await o.mouse.move(cx + dx, cy + dy, { steps: 5 });
    await sleep(300);
    await o.mouse.up();
    await sleep(1500);
  };
  await drag(-60, -40);
  const frame = await o.getByTestId('pano-frame').boundingBox();
  const inner = await o.screenshot({ path: resolve(out, 'frame.png'), clip: { x: frame.x + 12, y: frame.y + 9, width: frame.width - 24, height: frame.height - 18 } });
  await o.getByTestId('pano-cut').click();
  await o.getByText('보고서 사진으로 넣었어요.').waitFor({ timeout: 30000 });
  const cutOf = async () => (await viewOf(PID)).photos.filter((x) => x.id.startsWith('cut-'));
  let cuts = await cutOf();
  const getFile = async (pid, kind, fid) => Buffer.from(await (await fetch((await api('POST', `/p/${pid}/files/urls`, { files: [{ kind, id: fid }] })).urls[0].url)).arrayBuffer());
  const cutBytes = await getFile(PID, 'photo', cuts[0].id);
  writeFileSync(resolve(out, '잘린-사진.jpg'), cutBytes);
  const d2 = await o.evaluate(
    async ([scr, cut, m]) => {
      const load = async (s) => {
        const i = new Image();
        i.src = s;
        await i.decode();
        return i;
      };
      const [a, b] = [await load(scr), await load(cut)];
      const g = (im, sx, sy, sw, sh) => {
        const c = document.createElement('canvas');
        c.width = 200;
        c.height = 150;
        const x = c.getContext('2d');
        x.imageSmoothingQuality = 'high';
        x.drawImage(im, sx, sy, sw, sh, 0, 0, 200, 150);
        return x.getImageData(0, 0, 200, 150).data;
      };
      const p1 = g(a, 0, 0, a.width, a.height);
      const p2 = g(b, b.width * m[0], b.height * m[1], b.width * (1 - 2 * m[0]), b.height * (1 - 2 * m[1]));
      let s = 0;
      for (let i = 0; i < p1.length; i++) s += Math.abs(p1[i] - p2[i]);
      return { d: s / (p1.length * 0.75), w: b.width, h: b.height };
    },
    [url64(inner), url64(cutBytes, 'image/jpeg'), [12 / frame.width, 9 / frame.height]],
  );
  check('칸 안에 보이던 것과 잘린 사진이 같음', d2.d < 6, `평균 차이 ${d2.d.toFixed(2)} · ${d2.w}×${d2.h}`);
  check('자른 사진은 4층 「층 사진」으로', cuts.length === 1 && cuts[0].uploaded && cuts[0].thumb && cuts[0].pinId === `floor-${F.f4}`, JSON.stringify(cuts[0]));
  await o.getByTestId('pano-cut').click();
  check('같은 칸을 또 넣으면 두 벌이 되지 않음', (await seen(o.getByText('똑같은 사진이 이미 들어 있어요.'), 20000)) && (await cutOf()).length === 1);
  // 보는 쪽 맞추기: 오른쪽(계단실)을 보고 있다고 알려 준다
  await o.getByTestId('aim').click();
  const plan = await o.locator('.pano-plan .plan img.sheet').boundingBox();
  await o.mouse.click(plan.x + plan.width * 0.78, plan.y + plan.height * 0.51); // 오른쪽 끝에는 확대 단추가 있다
  check('보는 쪽 부채꼴이 보임', await seen(o.locator('.pin-fan')));
  const deg = () => o.locator('.pin-fan').evaluate((e) => Number(/rotate\((.*?)deg/.exec(e.style.transform)[1]));
  const before = await deg();
  await drag(120, 0);
  const turned = ((((await deg()) - before) % 360) + 360) % 360;
  check('부채꼴이 누른 쪽(오른쪽 90°)을 가리키고, 왼쪽으로 돌리면 같이 돎', Math.abs(before - 90) < 3 && turned > 330, `${before} → ${await deg()}`);
  await drag(-420, 30);
  await o.getByTestId('pano-cut').click();
  await o.waitForFunction(() => document.querySelectorAll('[data-cut="true"]').length === 2, null, { timeout: 30000 });
  await o.waitForFunction(() => [...document.querySelectorAll('.pano-used .thumb')].every((e) => e.querySelector('img')?.complete), null, { timeout: 15000 });
  await sleep(300);
  await o.screenshot({ path: resolve(out, '9-돌려-보고-자르기.png'), fullPage: true });
  const used = await o.getByTestId('used-photo').allTextContents();
  check('아래 목록: 자른 것 둘 + 휴대폰 사진 둘', used.length === 4 && used.filter((t) => /360에서 자름/.test(t)).length === 2 && used.some((t) => /벽 균열휴대폰, 하자 핀 2/.test(t)), used.join(' | '));
  goodLayout('360 화면(PC)', await layout(o, '.pano-view'));
  await o.getByTestId('used-photo').first().getByRole('button', { name: '빼기' }).click();
  await o.getByRole('button', { name: '휴지통으로' }).click();
  await o.waitForFunction(() => document.querySelectorAll('[data-cut="true"]').length === 1);
  check('자른 사진 빼기 → 휴지통', (await viewOf(PID)).trash.photos.some((x) => x.id.startsWith('cut-')));
  // 다른 자리·옮기기·빼기
  await tapSquare(o.locator('.pano-plan'), '3');
  check('다른 네모를 누르면 그 자리로', await seen(o.locator('.pano-view h2', { hasText: '4층 360 자리 3' })));
  check('두 장이면 시각으로 고름', (await o.locator('.pano-main-side .chip').count()) === 2);
  await o.locator('[data-testid="pano-stage"][data-ready="true"]').waitFor({ timeout: 30000 });
  await o.getByRole('button', { name: '다른 자리로 옮기기' }).click();
  await o.getByTestId('spot-picker').getByRole('tab', { name: /3층/ }).click();
  await tapSquare(o.getByTestId('spot-picker'), '1');
  await o.getByRole('button', { name: '「3층 360 자리 1」로 하기' }).click();
  check('옮기면 그 자리 화면으로', await seen(o.locator('.pano-view h2', { hasText: '3층 360 자리 1' }), 15000));
  await o.locator('[data-testid="pano-stage"][data-ready="true"]').waitFor({ timeout: 30000 });
  await o.getByRole('button', { name: '이 360 사진 빼기' }).click();
  await o.getByRole('button', { name: '휴지통으로' }).click();
  await o.waitForFunction(() => document.querySelectorAll('.pano-main-side .chip').length === 0);
  const v3 = await viewOf(PID);
  check('360 사진 빼기 → 휴지통, 원본은 남음', v3.photos.filter((x) => x.id.startsWith('p360-')).length === 4 && v3.trash.photos.some((x) => x.id.startsWith('p360-')));
  await o.goBack();
  check('브라우저 「뒤로」 = 층별로 보기', (await seen(o.getByTestId('floor-list'))) && o.url().includes(PID));
  await o.getByText(/휴지통/).first().scrollIntoViewIfNeeded();
  await o.screenshot({ path: resolve(out, '10-휴지통.png'), fullPage: true });
}

// ── ④ 시계가 9시간 다를 때 ────────────────────────────────
async function clockOff() {
  const PID2 = id('clock');
  const f1 = id('sheet');
  const base = new Date(2026, 11, 29, 10, 0, 0).getTime();
  const gaps = [0, 45, 100, 190, 230, 300, 420, 455, 520, 610];
  await seed({
    id: PID2,
    name: '늘봄빌딩',
    at: base,
    sheets: [{ id: f1, name: '1층', image: fx('plan3.png') }],
    pins: gaps.map((g, i) => ({ id: id('pano'), sheetId: f1, number: i + 1, x: 0.1 + i * 0.085, y: 0.5, createdAt: base + g * 1000, updatedAt: base + g * 1000 })),
    photos: [],
  });
  const shift = 9 * 3600_000;
  const late = gaps.map((g, i) => ({ name: camName(base + (g + 9 + (i % 3) * 4) * 1000 + shift, i + 1), mimeType: 'image/jpeg', buffer: mark(fx(`base_${(i % 6) + 1}.jpg`), 100 + i) }));
  const o = await (await browser.newContext({ viewport: { width: 1360, height: 900 } })).newPage();
  watch(o, '시계');
  await o.goto(`${APP}#/d/${PID2}`);
  await login(o);
  await o.goto(`${APP}#/d/${PID2}`);
  await o.getByTestId('gather').click();
  await o.getByTestId('pano-input').setInputFiles(late);
  check('시계가 다른 것 같다고 알리고, 그때는 그 단추 하나만', (await seen(o.getByTestId('clock-fix'))) && (await o.locator('.pano-gather .btn-primary').count()) === 1 && (await o.getByTestId('pano-run').count()) === 0);
  await o.screenshot({ path: resolve(out, '11-시계-다름.png'), fullPage: true });
  await o.getByRole('button', { name: '한 장 고르기' }).click();
  // 맨 뒤 사진은 작은 그림이 가장 늦게 뜬다 → 창이 열린 뒤에 떠도 도면의 네모가 가려지지 않아야 한다
  await o.getByTestId('fix-photo').nth(9).click();
  const picker = o.getByTestId('spot-picker');
  await picker.locator('.pin.pano').first().waitFor();
  await picker.locator('[data-testid="pano-stage"][data-ready="true"]').waitFor({ timeout: 30000 });
  await sleep(400);
  const seat = await picker.evaluate((el) => {
    const box = el.querySelector('.plan-wrap').getBoundingClientRect();
    return [...el.querySelectorAll('.plan img.sheet')].map((e) => e.getBoundingClientRect()).every((r) => r.top >= box.top - 1 && r.bottom <= box.bottom + 1);
  });
  check('작은 그림이 늦게 떠도 도면이 가려지지 않음', seat);
  // 한 칸 옆자리로 잘못 알려 주면 맞춘 뒤에도 어긋난 것을 알리고, 다시 맞출 수 있다
  await tapSquare(picker, '9');
  await o.getByRole('button', { name: '「1층 360 자리 9」로 하기' }).click();
  check('옆자리로 잘못 맞추면 말없이 넣지 않고 다시 묻는다', /맞춘 뒤에도/.test(await o.getByTestId('clock-fix').textContent()) && (await o.getByTestId('pano-run').count()) === 0);
  await o.screenshot({ path: resolve(out, '11-2-맞춘뒤에도.png'), fullPage: true });
  await o.getByRole('button', { name: '이대로 보기 ›' }).click();
  check('그대로 보면 사진이 없는 자리를 알려 준다', /사진이 없는 자리 \d+곳: 1층 \d+번/.test(await o.getByTestId('pano-blank').textContent()), await o.getByTestId('pano-blank').textContent());
  await o.getByRole('button', { name: '사진과 자리가 모두 어긋나 보이면 ›' }).click();
  await o.getByTestId('fix-photo').nth(9).click();
  await picker.locator('.pin.pano').first().waitFor();
  await picker.locator('[data-testid="pano-stage"][data-ready="true"]').waitFor({ timeout: 30000 });
  await sleep(400);
  await tapSquare(picker, '10');
  await o.getByRole('button', { name: '「1층 360 자리 10」로 하기' }).click();
  check('한 장으로 10장 모두 맞음', /10장 모두 자리를 찾았어요/.test(await o.getByTestId('pano-count').textContent()) && /약 9시간 빨라서/.test(await o.getByTestId('clock-note').textContent()), `${await o.getByTestId('pano-count').textContent()} · ${await o.getByTestId('clock-note').textContent()}`);

  // 여섯 장만 넣고 나머지 넷을 나중에 고르면, 맞춰 둔 시계를 이어 쓴다
  await o.getByTestId('pano-input').setInputFiles(late.slice(0, 6));
  await o.getByRole('button', { name: '한 장 고르기' }).click();
  await o.getByTestId('fix-photo').nth(2).click();
  await picker.locator('.pin.pano').first().waitFor();
  await picker.locator('[data-testid="pano-stage"][data-ready="true"]').waitFor({ timeout: 30000 });
  await tapSquare(picker, '3');
  await o.getByRole('button', { name: '「1층 360 자리 3」로 하기' }).click();
  await o.getByTestId('pano-run').click();
  await o.getByTestId('pano-result').waitFor({ timeout: 60000 });
  await o.getByTestId('pano-input').setInputFiles(late.slice(6));
  await o.getByTestId('pano-count').waitFor();
  check('나머지를 나중에 골라도 맞춘 시계를 이어 씀', /4장 모두 자리를 찾았어요/.test(await o.getByTestId('pano-count').textContent()) && (await o.getByTestId('clock-fix').count()) === 0 && /약 9시간 빨라서/.test(await o.getByTestId('clock-note').textContent()), await o.getByTestId('pano-count').textContent());
  await o.getByTestId('pano-run').click();
  await o.waitForFunction(() => /4장을 넣었어요/.test(document.querySelector('[data-testid="pano-result"]')?.textContent ?? ''), null, { timeout: 60000 });
  const v = await viewOf(PID2);
  const no = new Map(v.pins.map((x) => [x.id, x.number]));
  check('열 장이 모두 제자리에 들어감', v.photos.length === 10 && v.photos.every((x) => Number(x.origName.match(/_(\d+)\.jpg$/)[1]) === no.get(x.pinId)), v.photos.map((x) => `${x.origName.slice(-7, -4)}→${no.get(x.pinId)}`).join());
}

// ── ⑤ 좁은 화면 ──────────────────────────────────────────
async function narrow() {
  const { PID, spots } = await filled('한빛빌딩 신관', [[1, 'base_2.jpg']]);
  const n = await office('375', PID, 375, 740);
  await n.screenshot({ path: resolve(out, '11-3-층별로-375.png'), fullPage: true });
  goodLayout('층별로 보기 + 360 알림(375)', await layout(n, '.dash-floor-tab'));
  await n.getByTestId('gather').click();
  await n.getByTestId('pano-input').setInputFiles([[spots[4].createdAt + 60_000, 'base_4.jpg'], [spots[0].createdAt + 5000, 'base_1.jpg']].map(([t, f], i) => ({ name: camName(t, i + 1), mimeType: 'image/jpeg', buffer: mark(fx(f), 55 + i) })));
  await n.getByTestId('pano-count').waitFor();
  goodLayout('360 사진 넣기(375)', await layout(n, '[data-testid="pano-import"]'));
  await n.screenshot({ path: resolve(out, '12-사진모으기-375.png'), fullPage: true });
  // 자리 고르기: 돌려 보는 사진과 도면이 한 화면에(세로는 위아래, 눕히면 나란히)
  await n.getByTestId('pano-ask-row').getByRole('button').click();
  const see = n.getByTestId('spot-picker');
  await see.locator('[data-testid="pano-stage"][data-ready="true"]').waitFor({ timeout: 30000 });
  await see.locator('.pin.pano').first().waitFor();
  for (const [name, w, h] of [['세로', 375, 740], ['눕힘', 740, 375]]) {
    await n.setViewportSize({ width: w, height: h });
    await sleep(700);
    const box = await see.evaluate((el) => Object.fromEntries(['.pano-turn', '.plan-wrap', '.pano-pick-foot'].map((k) => { const r = el.querySelector(k).getBoundingClientRect(); return [k, { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height }]; })));
    const [a, b, c] = [box['.pano-turn'], box['.plan-wrap'], box['.pano-pick-foot']];
    check(`자리 고르기(${name}): 사진과 도면이 한 화면에, 겹치지 않음`, a.h >= 180 && b.h >= 180 && a.w >= 300 && b.w >= 300 && (a.b <= b.t + 1 || a.r <= b.l + 1) && b.b <= c.t + 1 && c.b <= h + 1, JSON.stringify(box));
    goodLayout(`자리 고르기(${name})`, await layout(n, '[data-testid="spot-picker"]'));
    await n.screenshot({ path: resolve(out, `12-2-자리고르기-${name}.png`) });
  }
  await n.setViewportSize({ width: 375, height: 740 });
  await n.getByRole('button', { name: '‹ 뒤로' }).click();
  await n.getByRole('button', { name: '‹ 도면으로' }).click();
  if (await seen(n.getByText('360 사진 넣기를 그만둘까요?'), 1500)) await n.getByRole('button', { name: '그만두기' }).last().click();
  await n.getByTestId('floor-list-select').selectOption({ index: await n.getByTestId('floor-list-select').locator('option').evaluateAll((x) => x.findIndex((e) => /4층/.test(e.textContent))) });
  await tapSquare(n.getByTestId('floor-plan'), '2');
  await n.locator('[data-testid="pano-stage"][data-ready="true"]').waitFor({ timeout: 30000 });
  await sleep(500);
  goodLayout('360 화면(375)', await layout(n, '.pano-view'));
  await n.screenshot({ path: resolve(out, '13-돌려보기-375.png'), fullPage: true });
}

const PARTS = { 1: phoneThenGather, 3: turnAndCut, 4: clockOff, 5: narrow };
await Promise.all(Object.entries(PARTS).filter(([k]) => !process.env.ONLY || process.env.ONLY.split(',').includes(k)).map(([k, run]) => run().catch((e) => check(`${k} 부분이 끝까지 돌지 못함`, false, String(e).slice(0, 1500)))));

const csp = errors.filter((e) => /Content Security Policy|Refused to/i.test(e));
check('보안 규칙(CSP) 때문에 막힌 것 없음', !csp.length, csp.slice(0, 3).join(' | '));
const broken = errors.filter((e) => !/Content Security|Failed to load resource/i.test(e));
check('화면 오류 없음', !broken.length, broken.slice(0, 4).join(' | '));
await browser.close();
writeFileSync(resolve(out, 'result.json'), JSON.stringify({ at: new Date().toISOString(), app: APP, results, errors: errors.slice(0, 50) }, null, 2));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length}개 중 ${results.length - failed.length}개 통과${failed.length ? ` — 실패: ${failed.map((f) => f.name).join(', ')}` : ''}`);
process.exit(failed.length ? 1 : 0);
