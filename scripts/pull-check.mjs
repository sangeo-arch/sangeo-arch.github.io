// 집 등록(사무실 화면) → 휴대폰 첫 화면 집 목록 → 누르면 받아서 열기 확인(실제 Edge, 가짜 서버).
// 2026-12-14 사장님 「여기서(사무실 화면) 업로드 하면 휴대폰은 점검이랑 촬영만」 · 2026-12-21 「검색과 집 리스트, 집 등록은 대시보드에서만」.
// PC(기기 A)가 「집 등록하기」로 집·도면(그림·「도면 없는 곳」)을 넣음 → 휴대폰 B·C(저장소가 따로인 브라우저)가 첫 화면에서 찾아 누름 →
// 도면이 원본과 바이트까지 같은지 · 지난번 지적이 보이는지 · B·C 가 찍은 사진이 같은 서버 점검으로 모이는지 · 도면을 다시 올리지 않는지 · 서버 도면·층 이름이 그대로인지.
// 사용: 터미널 두 개에서  npm run fake-server  /  npm run dev:fake  를 켠 뒤
//       node scripts/pull-check.mjs [앱 주소]     (기본 http://127.0.0.1:5180/)
// 결과: test-output/pull-check/result.json, 화면 사진 *.png. 시험 그림은 브라우저 안에서 그려 만든다(실제 현장 도면·사진을 쓰지 않음).
import { chromium } from 'playwright-core';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fakeProfile } from './fake-profile.mjs';
import { openRow, registerHouse, setupPid } from './house.mjs';

const APP = process.argv[2] ?? 'http://127.0.0.1:5180/';
const cfg = fakeProfile();
const FAKE = new URL(cfg.apiUrl).origin;
const USER = process.env.FAKE_USER ?? 'tester';
const PASS = process.env.FAKE_PASS ?? 'fake-password-1234';
const out = resolve('test-output/pull-check');
mkdirSync(out, { recursive: true });

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail: String(detail) });
  console.log(ok ? '  통과' : '  실패', name, detail === '' ? '' : `— ${detail}`);
};
const T = (path) => fetch(`${FAKE}/__test/${path}`, { method: 'POST', headers: { 'x-fake-test': '1' } }).then((r) => r.json());
const sha = (buf) => createHash('sha256').update(buf).digest('hex');

async function nodeToken() {
  const r = await fetch(cfg.authUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': 'AWSCognitoIdentityProviderService.InitiateAuth' },
    body: JSON.stringify({ AuthFlow: 'USER_PASSWORD_AUTH', ClientId: cfg.clientId, AuthParameters: { USERNAME: USER, PASSWORD: PASS } }),
  });
  return (await r.json()).AuthenticationResult.AccessToken;
}
async function api(path, method = 'GET', body) {
  const r = await fetch(`${cfg.apiUrl}${path}`, {
    method,
    headers: { authorization: `Bearer ${await nodeToken()}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return r.json();
}
async function serverHashes(pid, kind) {
  const objs = await T('objects');
  const mine = objs.filter((o) => o.key.startsWith(`p/${pid}/${kind}/`));
  const hs = [];
  for (const o of mine) hs.push(sha(Buffer.from(await (await fetch(`${FAKE}/__test/object?key=${encodeURIComponent(o.key)}`, { headers: { 'x-fake-test': '1' } })).arrayBuffer())));
  return hs;
}

/** 브라우저 안에서 그림을 그려 파일 고르기 칸에 넣는다 → 원본 해시 목록 */
async function putFiles(page, selector, spec) {
  await page.locator(selector).waitFor({ state: 'attached' });
  return page.evaluate(
    async ({ selector, spec }) => {
      const dt = new DataTransfer();
      const hashes = [];
      for (const s of spec) {
        const c = document.createElement('canvas');
        c.width = s.w;
        c.height = s.h;
        const g = c.getContext('2d');
        g.fillStyle = s.bg ?? '#fff';
        g.fillRect(0, 0, s.w, s.h);
        g.strokeStyle = '#000';
        g.lineWidth = 8;
        g.strokeRect(40, 40, s.w - 80, s.h - 80);
        g.fillStyle = '#000';
        g.font = 'bold 80px sans-serif';
        g.fillText(s.label ?? 'PLAN', 100, 200);
        const blob = await new Promise((r) => c.toBlob(r, s.type, 0.85));
        const buf = await blob.arrayBuffer();
        hashes.push(Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buf)), (b) => b.toString(16).padStart(2, '0')).join(''));
        dt.items.add(new File([blob], s.name, { type: s.type, lastModified: Date.now() }));
      }
      const input = document.querySelector(selector);
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return hashes;
    },
    { selector, spec },
  );
}
const photoSpec = (n, from) => Array.from({ length: n }, (_, i) => ({ name: `IMG_${String(from + i).padStart(4, '0')}.jpg`, type: 'image/jpeg', w: 640, h: 480, label: `P${from + i}`, bg: `hsl(${(from + i) * 37} 60% 70%)` }));

const seen = (loc, ms) => loc.first().waitFor({ state: 'visible', timeout: ms }).then(() => true, () => false);
const home = async (p) => {
  await p.evaluate(() => (location.hash = '#/'));
  await p.locator('h1', { hasText: '현장 점검 기록' }).waitFor();
};
async function waitAllUp(p, ms = 60000) {
  try {
    await p.waitForFunction(() => [...document.querySelectorAll('[data-testid="sync-line"]')].every((e) => /^모두 올라갔어요$/.test(e.textContent ?? '')) && document.querySelectorAll('[data-testid="sync-line"]').length > 0, null, { timeout: ms });
    return true;
  } catch {
    return false;
  }
}
async function login(p) {
  await p.goto(APP);
  await p.getByRole('button', { name: '들어가기' }).first().click();
  await p.getByLabel('아이디').fill(USER);
  await p.getByLabel('비밀번호', { exact: true }).fill(PASS);
  await p.getByRole('button', { name: '들어가기' }).click();
  // PC 는 들어가면 사무실 화면으로 갈 수 있다 → 로그인 칸이 사라진 뒤 처음 화면으로
  await p.getByLabel('비밀번호', { exact: true }).waitFor({ state: 'detached', timeout: 15000 });
  await home(p);
}
/** 그 기기 저장소(IndexedDB)에 있는 점검·층 — 도면 해시까지 */
const localState = (p, pid) =>
  p.evaluate(async (pid) => {
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open('theboda-inspection');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    const all = (store) =>
      new Promise((res, rej) => {
        const r = db.transaction(store).objectStore(store).getAll();
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
    const projects = (await all('projects')).filter((x) => x.id === pid);
    const sheets = (await all('sheets')).filter((x) => x.projectId === pid).sort((a, b) => a.order - b.order);
    const out = [];
    for (const s of sheets) {
      const buf = await s.blob.arrayBuffer();
      const h = buf.byteLength ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buf)), (b) => b.toString(16).padStart(2, '0')).join('') : '';
      out.push({ id: s.id, name: s.name, order: s.order, kind: s.kind, mime: s.mime, width: s.width, height: s.height, sha: h });
    }
    db.close();
    return { project: projects[0] ?? null, sheets: out };
  }, pid);

// ─────────────────────────────────────────────────────────
await T('reset');
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const consoleErrors = [];
const watch = (pg, who) => {
  // 끊긴 동안의 「연결 안 됨」은 세지 않는다
  pg.on('console', (m) => m.type() === 'error' && !/ERR_INTERNET_DISCONNECTED|ERR_FAILED|Failed to fetch|NetError|서버에 연결하지 못했어요/.test(m.text()) && consoleErrors.push(`${who}: ${m.text()}`));
  pg.on('pageerror', (e) => consoleErrors.push(`${who}: ${String(e)}`));
};
// 앱 안 카메라가 없는 휴대폰처럼 — 핀을 찍으면 카메라 대신 기록 창이 바로 열린다(카메라 흐름은 fast-capture-check.mjs)
const phoneCtx = async () => {
  const c = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await c.addInitScript(() => void delete MediaDevices.prototype.getUserMedia);
  return c;
};

console.log('1 PC(기기 A): 사무실 화면 「집 등록하기」 → 도면 2장 + 도면 없는 곳 「외부」');
const ctxA = await browser.newContext({ viewport: { width: 1366, height: 900 } });
const a = await ctxA.newPage();
a.setDefaultTimeout(20000);
watch(a, 'A');
await login(a);
check('A: 처음 화면에 「새 점검 만들기」 없음(등록은 사무실 화면에서만)', (await a.getByRole('button', { name: /새 점검/ }).count()) === 0);
await a.evaluate(() => (location.hash = '#/d'));
await a.getByRole('button', { name: '집 등록하기' }).click();
await a.getByRole('button', { name: '등록하고 도면 넣기' }).click();
check('A: 이름을 안 적으면 등록하지 않고 알려 줌', await seen(a.getByText('건물 이름을 적어 주세요.'), 3000));
await a.getByRole('button', { name: '그만두기' }).click();
await registerHouse(a, { name: '받기 확인 빌딩', date: '2026-12-15', address: '서울특별시 중구 시험로 12' });
const pid = await setupPid(a);
await a.locator('h1', { hasText: '받기 확인 빌딩' }).waitFor();
check('A: 아직 층이 없으면 「도면 파일 고르기」가 주 단추', (await a.locator('#app .btn-primary').allTextContents()).join() === '도면 파일 고르기', (await a.locator('#app .btn-primary').allTextContents()).join());
const planHashes = await putFiles(a, '[data-testid="office-sheet-input"]', [
  { name: '1층.png', type: 'image/png', w: 1400, h: 980, label: 'PLAN 1F' },
  { name: '2층.jpg', type: 'image/jpeg', w: 1200, h: 840, label: 'PLAN 2F' },
]);
await a.getByText('도면 2장을 넣었어요').waitFor();
await a.getByRole('button', { name: '+ 외부' }).click();
await a.locator('h2', { hasText: '층 3개' }).waitFor();
check('A: 층 3개가 순서대로, 도면 그림이 보임', JSON.stringify(await a.locator('[data-testid="setup-row"] input').evaluateAll((x) => x.map((i) => i.value))) === JSON.stringify(['1층', '2층', '외부']) && (await seen(a.locator('.setup-plan img').nth(1), 10000)));
await a.waitForTimeout(500);
await a.screenshot({ path: resolve(out, 'a-setup.png'), fullPage: true });
await a.getByRole('button', { name: '다 넣었어요' }).click();
check('A: 「다 넣었어요」 → 집 화면에 층이 보임', await seen(a.locator('[data-testid="floor-list"] button', { hasText: '1층' }), 10000));
const view0 = (await api(`/p/${pid}`)).view;
const srvSheets0 = await serverHashes(pid, 'sheet');
check('서버: 층 3개(도면 2 + 도면 없는 곳 1), 도면 원본 그대로', view0.sheets.length === 3 && srvSheets0.length === 2 && planHashes.every((h) => srvSheets0.includes(h)), JSON.stringify(view0.sheets.map((s) => [s.name, s.kind, s.uploaded])));
// 사무실에서 지난번 지적 2줄 저장
const priorItems = [
  { id: randomUUID(), text: '옥상 난간 낮음', tags: [] },
  { id: randomUUID(), text: '방화문 닫힘 유지', tags: [] },
];
const priorSaved = await api(`/p/${pid}/prior`, 'PUT', { items: priorItems, base: 0 });
check('사무실: 지난번 지적 2줄 저장', priorSaved.ok === true, JSON.stringify(priorSaved));
// 납품 완료한 다른 점검(받을 목록에 나오면 안 됨)
const pidDone = randomUUID();
const tNow = Date.now();
await api(`/p/${pidDone}/field`, 'PUT', {
  project: { id: pidDone, name: '납품 끝난 빌딩', date: '2026-11-01', createdAt: tNow, updatedAt: tNow, metaUpdatedAt: tNow },
  sheets: [{ id: randomUUID(), name: '외부', order: 0, kind: 'noplan', mime: '', width: 0, height: 0, createdAt: tNow, updatedAt: tNow }],
  pins: [],
  photos: [],
  audios: [],
  tombstones: [],
  files: [],
});
const staged = await api(`/p/${pidDone}/stage`, 'PATCH', { stage: 'delivered' });
check('사무실: 다른 점검 하나를 「납품 완료」로', staged.ok === true, JSON.stringify(staged));
const statsBefore = await T('stats');

// 이름이 다른 집 하나 더(찾기 확인용)
const pidOther = randomUUID();
await api(`/p/${pidOther}/field`, 'PUT', { project: { id: pidOther, name: '푸른상가', date: '2026-12-20', createdAt: tNow, updatedAt: tNow, metaUpdatedAt: tNow }, sheets: [], pins: [], photos: [], audios: [], tombstones: [], files: [] });

console.log('2 휴대폰 B: 로그인 → 집 목록 → 찾기 → 누르면 받아서 열림');
const ctxB = await phoneCtx();
const b = await ctxB.newPage();
watch(b, 'B');
await b.goto(APP);
check('B 로그인 전: 집 목록 없음, 주 단추는 「들어가기」 하나', (await b.getByTestId('project-row').count()) === 0 && (await b.locator('.btn-primary').allTextContents()).join().trim() === '들어가기', (await b.locator('.btn-primary').allTextContents()).join());
await login(b);
const rowOf = (pg, name) => pg.locator('[data-testid="project-row"]', { hasText: name });
const row = rowOf(b, '받기 확인 빌딩');
check('B: 들어가면 바로 집 목록 — 등록한 집이 점검일·주소와 함께', (await seen(row, 10000)) && /12.*15/.test(await row.first().textContent()) && /시험로\s12/.test(await row.first().textContent()), await row.first().textContent().catch(() => ''));
check('B: 납품 완료한 집은 목록에 없음', (await rowOf(b, '납품 끝난 빌딩').count()) === 0);
check('B: 점검일이 늦은 집이 위', /푸른상가/.test(await b.getByTestId('project-row').first().textContent()));
check('B: 첫 화면에 「새 점검 만들기」·「서버에서 점검 받기」 없음', (await b.getByRole('button', { name: /새 점검|점검 받기/ }).count()) === 0);
check('B: 아직 안 받은 집은 「받기 ›」, 무슨 뜻인지는 목록 위에 한 번만', /받기 ›/.test(await row.textContent()) && (await b.locator('.home-first').count()) === 1 && /인터넷이 되는 곳에서 눌러 도면을 받아/.test(await b.locator('.home-first').textContent()), await row.textContent());
await b.waitForTimeout(500);
await b.screenshot({ path: resolve(out, 'b-list.png') });
const overflow = await b.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
const tiny = await b.evaluate(() => [...document.querySelectorAll('.page *')].filter((e) => e.childElementCount === 0 && e.textContent.trim() && parseFloat(getComputedStyle(e).fontSize) < 16).map((e) => e.textContent.trim()));
check('B 375px: 옆으로 넘치지 않음 · 16px 미만 글자 없음', !overflow && tiny.length === 0, tiny.join(' | '));
const search = b.getByLabel('건물 이름·주소로 찾기');
await search.fill('시험로');
check('B 찾기: 주소 일부로 그 집만', (await b.getByTestId('project-row').count()) === 1 && (await row.count()) === 1);
await search.fill('푸른 상');
check('B 찾기: 띄어쓰기가 달라도 이름으로', (await b.getByTestId('project-row').count()) === 1 && (await rowOf(b, '푸른상가').count()) === 1);
await search.fill('없는집');
check('B 찾기: 없으면 쉬운 안내(등록은 사무실 PC)', (await b.getByTestId('project-row').count()) === 0 && (await seen(b.getByText('없는 집은 사무실 PC에서 등록해요.'), 2000)));
await b.screenshot({ path: resolve(out, 'b-search-none.png') });
await search.fill('');
await openRow(b, '받기 확인 빌딩');
check('B: 누르면 받은 뒤 바로 현장 화면', await b.waitForURL(new RegExp(`#/p/${pid}`), { timeout: 20000 }).then(() => true, () => false), b.url());
check('B: 「도면 2장, 도면 없는 곳 1곳을 받았어요」 알림', await seen(b.getByText('도면 2장, 도면 없는 곳 1곳을 받았어요'), 5000));
const lb = await localState(b, pid);
check('B 저장소: 점검 이름·점검일 같음', lb.project?.name === '받기 확인 빌딩' && lb.project?.date === '2026-12-15', JSON.stringify(lb.project));
check(
  'B 저장소: 층 3개 이름·순서·종류가 서버와 같음',
  JSON.stringify(lb.sheets.map((s) => [s.id, s.name, s.order, s.kind === 'noplan' ? 'noplan' : 'plan'])) === JSON.stringify(view0.sheets.map((s) => [s.id, s.name, s.order, s.kind])),
  JSON.stringify(lb.sheets.map((s) => [s.name, s.order, s.kind])),
);
const bPlans = lb.sheets.filter((s) => s.kind === 'plan');
check('B 저장소: 도면 2장이 원본과 바이트까지 같음', bPlans.length === 2 && planHashes.every((h) => bPlans.some((s) => s.sha === h)), bPlans.map((s) => s.sha.slice(0, 8)).join(','));
check('B 저장소: 도면 크기·종류를 그림에서 읽음(1400×980 png, 1200×840 jpeg)', bPlans.some((s) => s.width === 1400 && s.height === 980 && s.mime === 'image/png') && bPlans.some((s) => s.width === 1200 && s.height === 840 && s.mime === 'image/jpeg'), JSON.stringify(bPlans.map((s) => [s.width, s.height, s.mime])));
check('B 현장 화면: 「지난번 지적 2개 보기」', await seen(b.getByText(/지난번 지적 2개 보기/), 15000));
await b.screenshot({ path: resolve(out, 'b-field.png') });

console.log('3 휴대폰 B: 1층에 기록 + 사진 2장 → 모두 올라감, 도면은 다시 안 올림');
await b.getByRole('button', { name: '핀 놓고 사진 찍기' }).click();
let box = await b.locator('.plan').boundingBox();
await b.touchscreen.tap(box.x + box.width * 0.4, box.y + box.height * 0.5);
await b.getByPlaceholder('예: 남자 화장실 천정').fill('로비 기둥');
await putFiles(b, '[data-testid="album-input"]', photoSpec(2, 1));
await b.getByText('사진 2장 저장됨').waitFor({ timeout: 30000 });
await home(b);
check('B: 「모두 올라갔어요」', await waitAllUp(b), await b.locator('[data-testid="sync-line"]').first().textContent());

check('B: 받아 둔 집 줄에 핀·사진 수, 주소는 그대로', /핀 1 · 사진 2장/.test(await row.textContent()) && /시험로\s12/.test(await row.textContent()), await row.textContent());

console.log('3-1 휴대폰 B: 인터넷이 끊기면');
await seen(rowOf(b, '푸른상가'), 10000);
await b.context().setOffline(true);
await b.evaluate((h) => (location.hash = h), `#/p/${pid}`);
await b.getByRole('button', { name: '핀 놓고 사진 찍기' }).waitFor();
await home(b);
check('B 끊김: 마지막으로 본 목록이 그대로 + 안내', (await seen(b.getByText('마지막으로 본 목록이에요'), 8000)) && (await seen(rowOf(b, '푸른상가'), 5000)) && (await rowOf(b, '푸른상가').count()) === 1);
await b.screenshot({ path: resolve(out, 'b-offline.png') });
await rowOf(b, '푸른상가').getByRole('button').click();
check('B 끊김: 안 받은 집을 누르면 인터넷이 필요하다고 알려 주고 목록에 그대로', (await seen(b.getByText('처음 여는 집은 도면을 받아야 해서 인터넷이 필요해요'), 20000)) && !/#\/p\//.test(b.url()));
await row.getByRole('button').click();
check('B 끊김: 받아 둔 집은 바로 열림', await seen(b.getByRole('button', { name: '핀 놓고 사진 찍기' }), 5000));
await b.context().setOffline(false);
await home(b);

console.log('4 휴대폰 C: 같은 점검을 받아 같은 1층에 기록 + 사진 1장');
const ctxC = await phoneCtx();
const c = await ctxC.newPage();
watch(c, 'C');
await login(c);
const rowC = rowOf(c, '받기 확인 빌딩');
await openRow(c, '받기 확인 빌딩');
await c.waitForURL(new RegExp(`#/p/${pid}`), { timeout: 20000 });
await c.getByRole('button', { name: '핀 놓고 사진 찍기' }).click();
box = await c.locator('.plan').boundingBox();
await c.touchscreen.tap(box.x + box.width * 0.6, box.y + box.height * 0.55);
await c.getByPlaceholder('예: 남자 화장실 천정').fill('계단실 벽');
await putFiles(c, '[data-testid="album-input"]', photoSpec(1, 10));
await c.getByText('사진 1장 저장됨').waitFor({ timeout: 30000 });
await home(c);
check('C: 「모두 올라갔어요」', await waitAllUp(c), await c.locator('[data-testid="sync-line"]').first().textContent());
check('C: 받은 집이 목록에 두 번 나오지 않음', (await rowC.count()) === 1, await c.getByTestId('project-row').allTextContents());

console.log('5 서버: 두 휴대폰 기록이 한 점검에, 도면·층은 그대로');
const view1 = (await api(`/p/${pid}`)).view;
const statsAfter = await T('stats');
const srvSheets1 = await serverHashes(pid, 'sheet');
check('서버: 기록 2개(B·C), 사진 3장 모두 올라옴', view1.pins.length === 2 && view1.counts.photos === 3 && view1.counts.photosUp === 3, JSON.stringify({ pins: view1.pins.map((p) => [p.number, p.location]), counts: view1.counts }));
check('서버: 층 3개·이름·순서 그대로', JSON.stringify(view1.sheets.map((s) => [s.id, s.name, s.order, s.kind, s.uploaded])) === JSON.stringify(view0.sheets.map((s) => [s.id, s.name, s.order, s.kind, s.uploaded])), JSON.stringify(view1.sheets));
check('서버: 도면 파일 2개 그대로(새 판이 생기지 않음)', srvSheets1.length === 2 && planHashes.every((h) => srvSheets1.includes(h)), srvSheets1.length);
const putsPhotos = (statsAfter['S3 PUT'] ?? 0) - (statsBefore['S3 PUT'] ?? 0);
check('휴대폰이 도면을 다시 올리지 않음(S3 PUT = 사진 3장 + 작은 그림만)', putsPhotos <= 6, `받은 뒤 S3 PUT ${putsPhotos}회`);
check('같은 층 두 휴대폰: 둘 다 1번(알려진 한계 — 사무실 화면은 위치 이름으로 구분)', view1.pins.every((p) => p.number === 1), view1.pins.map((p) => p.number).join(','));

console.log('6 이미 있는 점검·오류');
const again = await b.evaluate(async (pid) => {
  const m = await import('/src/lib/sync/pull.ts');
  try {
    await m.pullProject(pid);
    return 'no-error';
  } catch (e) {
    return String(e.message);
  }
}, pid);
check('이미 이 기기에 있는 점검은 다시 받지 않음(기록 안 건드림)', /이미 이 기기에 있는 점검/.test(again), again);
const lb2 = await localState(b, pid);
check('B 저장소: 그대로(층 3개)', lb2.sheets.length === 3);

console.log('7 받은 층은 휴대폰에서 고치지 못함(사무실 도면이 옛 그림으로 되돌아가지 않게) · 새로 더한 곳은 고침');
await c.evaluate((h) => (location.hash = h), `#/p/${pid}/sheets`);
await c.locator('h1', { hasText: '층 더하기' }).waitFor();
check('C 도면 화면: 사무실에서 받은 집 안내', await seen(c.locator('[data-testid="pulled-note"]'), 5000));
const rowsC = c.locator('[data-testid="sheet-row"]');
check('C: 받은 층 3개는 이름 칸·지우기·그림 바꾸기 없음', (await c.locator('[data-testid="sheet-name-locked"]').count()) === 3 && (await rowsC.getByRole('button', { name: '지우기' }).count()) === 0 && (await rowsC.getByRole('button', { name: /그림 (바꾸기|넣기)/ }).count()) === 0);
check('C: 순서 ▲▼·「층 순서대로 정리」 없음', (await c.getByRole('button', { name: /위로|아래로/ }).count()) === 0 && (await c.getByRole('button', { name: '층 순서대로 정리' }).count()) === 0);
await c.getByRole('button', { name: '+ 옥상' }).click();
await c.getByText('층 4개').waitFor();
const roof = rowsC.filter({ has: c.getByLabel('층 이름') });
check('C: 새로 더한 「옥상」은 이름 칸·지우기 있음', (await roof.count()) === 1 && (await roof.getByRole('button', { name: '지우기' }).count()) === 1);
await c.screenshot({ path: resolve(out, 'c-sheets.png'), fullPage: true });
await roof.getByRole('button', { name: '지우기' }).click();
await c.getByRole('button', { name: '도면 지우기' }).click();
await c.getByText('층 3개').waitFor();
const overflowC = await c.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
check('C 도면 화면 375px: 옆으로 넘치지 않음', !overflowC);

console.log('8 사무실이 나중에 도면을 더 넣고 이름을 고치면');
const lbBefore = await localState(b, pid);
await a.evaluate((h) => (location.hash = h), `#/d/${pid}/setup`);
await a.locator('h2', { hasText: '층 3개' }).waitFor();
const addHash = await putFiles(a, '[data-testid="office-sheet-input"]', [{ name: '지하1층.png', type: 'image/png', w: 900, h: 700, label: 'PLAN B1' }]);
await a.getByText('도면 1장을 넣었어요').waitFor();
await a.locator('h2', { hasText: '층 4개' }).waitFor();
const nameInputs = () => a.locator('[data-testid="setup-row"] input').evaluateAll((x) => x.map((i) => i.value));
check('A: 지하1층이 맨 앞으로', JSON.stringify(await nameInputs()) === JSON.stringify(['지하1층', '1층', '2층', '외부']), JSON.stringify(await nameInputs()));
const second = a.locator('[data-testid="setup-row"] input').nth(2);
await second.fill('3층');
await second.press('Tab');
await a.getByText('층 이름을 저장했어요 — 「3층」').waitFor();
await a.getByRole('button', { name: '이름·점검일 고치기' }).click();
await a.getByLabel('건물 이름', { exact: true }).fill('받기 확인 타워');
await a.getByRole('button', { name: '저장하기' }).click();
await a.locator('h1', { hasText: '받기 확인 타워' }).waitFor();
const v8 = (await api(`/p/${pid}`)).view;
check('서버: 이름·순서만 바뀌고 도면 3장은 모두 그대로 올라와 있음', JSON.stringify(v8.sheets.map((s) => [s.name, s.kind, s.uploaded])) === JSON.stringify([['지하1층', 'plan', true], ['1층', 'plan', true], ['3층', 'plan', true], ['외부', 'noplan', true]]), JSON.stringify(v8.sheets));
await b.reload();
await b.locator('h1', { hasText: '현장 점검 기록' }).waitFor();
const renamed = rowOf(b, '받기 확인 타워');
check('B: 목록에 고친 이름이 바로 보임', await seen(renamed, 10000));
await openRow(b, '받기 확인 타워');
await b.getByRole('button', { name: '핀 놓고 사진 찍기' }).waitFor();
check('B: 「사무실에서 넣은 층 1개를 받았어요」', await seen(b.getByText('사무실에서 넣은 층 1개를 받았어요'), 15000));
const lb8 = await localState(b, pid);
check('B 저장소: 층 이름·순서가 사무실과 같고, 새 도면이 바이트까지 같음', JSON.stringify(lb8.sheets.map((s) => s.name)) === JSON.stringify(['지하1층', '1층', '3층', '외부']) && lb8.sheets[0].sha === addHash[0], JSON.stringify(lb8.sheets.map((s) => [s.name, s.sha.slice(0, 8)])));
check('B 저장소: 있던 도면은 그대로', lbBefore.sheets.filter((s) => s.sha).every((s) => lb8.sheets.some((x) => x.id === s.id && x.sha === s.sha)));
check('B: 보던 층(1층)이 새 층 때문에 바뀌지 않음', /1층/.test(await b.locator('.tab[aria-selected="true"], .tab.on').first().textContent()) && !/지하1층/.test(await b.locator('.tab[aria-selected="true"], .tab.on').first().textContent()), await b.locator('.tab[aria-selected="true"], .tab.on').first().textContent());
await b.screenshot({ path: resolve(out, 'b-after-add.png') });
await b.getByRole('tab', { name: /^3층/ }).click();
await b.locator('.tab[aria-selected="true"]', { hasText: /^3층/ }).waitFor();
await b.goBack({ waitUntil: 'commit' }).catch(() => {});
// 층을 여럿 눌러 봐도 「뒤로」 한 번이면 점검 목록(층마다 하나씩 되돌아가지 않게, 2026-12-31)
check('B: 다른 층을 눌렀다 「뒤로」 한 번 → 점검 목록', await seen(renamed, 5000), await b.evaluate(() => location.hash));
await openRow(b, '받기 확인 타워');
await b.getByRole('button', { name: '핀 놓고 사진 찍기' }).waitFor();
await b.getByRole('tab', { name: /^1층/ }).click();
await b.locator('.tab[aria-selected="true"]', { hasText: /^1층/ }).waitFor();

console.log('8-1 층 이름 두 칸을 잇달아 고치기 · 저장 실패');
const inputs = a.locator('[data-testid="setup-row"] input');
await a.route('**/p/*/field', async (r) => (await new Promise((f) => setTimeout(f, 700)), r.continue()));
await inputs.nth(2).fill('4층');
await inputs.nth(2).press('Tab');
await inputs.nth(3).evaluate((el) => ((el.value = '외부 마당'), el.dispatchEvent(new Event('change', { bubbles: true }))));
await a.getByText('층 이름을 저장했어요 — 「외부 마당」').waitFor();
check('A: 앞 저장이 끝나기 전에 고친 둘째 칸도 저장됨', JSON.stringify((await api(`/p/${pid}`)).view.sheets.map((s) => s.name)) === JSON.stringify(['지하1층', '1층', '4층', '외부 마당']), JSON.stringify((await api(`/p/${pid}`)).view.sheets.map((s) => s.name)));
await a.unroute('**/p/*/field');
await a.route('**/p/*/field', (r) => r.abort());
await inputs.nth(2).fill('9층');
await inputs.nth(2).press('Tab');
await a.waitForFunction(() => document.querySelectorAll('[data-testid="setup-row"] input')[2].value === '4층', null, { timeout: 30000 }).catch(() => {});
check('A: 저장하지 못하면 칸이 서버 이름으로 돌아오고 까닭을 알림', (await inputs.nth(2).inputValue()) === '4층' && (await a.locator('.toast').count()) > 0, await inputs.nth(2).inputValue());
await a.unroute('**/p/*/field');
await inputs.nth(2).fill('3층');
await inputs.nth(2).press('Tab');
await a.getByText('층 이름을 저장했어요 — 「3층」').last().waitFor();
await inputs.nth(3).fill('외부');
await inputs.nth(3).press('Tab');
await a.getByText('층 이름을 저장했어요 — 「외부」').waitFor();

console.log('9 층 빼기 — 기록 있는 층은 막고, 빈 층만');
const rowsA = a.locator('[data-testid="setup-row"]');
await rowsA.nth(1).getByRole('button', { name: '빼기' }).click();
check('A: 사진이 있는 1층은 뺄 수 없다고 알림', await seen(a.getByText('휴대폰에서 이미 쓴 층(「1층」)은 뺄 수 없어요'), 5000));
await rowsA.nth(0).getByRole('button', { name: '빼기' }).click();
await a.getByRole('alertdialog').getByRole('button', { name: '층 빼기' }).click();
await a.locator('h2', { hasText: '층 3개' }).waitFor();
check('서버: 빈 지하1층만 빠지고 사진 3장은 그대로', JSON.stringify((await api(`/p/${pid}`)).view.sheets.map((s) => s.name)) === JSON.stringify(['1층', '3층', '외부']) && (await api(`/p/${pid}`)).view.counts.photosUp === 3);
await a.setViewportSize({ width: 375, height: 812 });
await a.waitForTimeout(400);
check('A 375px(휴대폰에서 연 사무실 화면): 도면 넣기 화면이 옆으로 안 넘침', !(await a.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)));
await a.screenshot({ path: resolve(out, 'a-setup-375.png'), fullPage: true });

console.log('10 도면을 아직 안 넣은 집도 열린다');
await home(b);
await openRow(b, '푸른상가');
check('B: 「사무실에서 아직 도면을 넣지 않은 집」 안내 + 직접 넣는 길', (await seen(b.getByText('사무실에서 아직 도면을 넣지 않은 집이에요'), 10000)) && (await b.getByRole('button', { name: '도면 넣기' }).isVisible()));
await b.screenshot({ path: resolve(out, 'b-no-plan.png') });

console.log('11 휴대폰에서 점검 파일(zip)로 없는 집이 새로 생기지 않는다');
const zipOf = (p, id) =>
  p.evaluate(async (id) => {
    const db = await import('/src/lib/db.ts');
    const { exportProjectPackage } = await import('/src/lib/pkg.ts');
    const pid = id ?? (await db.createProject('등록 안 한 집', '2026-12-31')).id;
    return [...new Uint8Array(await (await exportProjectPackage(pid)).blob.arrayBuffer())];
  }, id);
const asFile = (bytes) => ({ name: '점검.zip', mimeType: 'application/zip', buffer: Buffer.from(bytes) });
const lone = await (await browser.newContext()).newPage();
await lone.goto(APP);
const strange = asFile(await zipOf(lone));
const known = asFile(await zipOf(b, pid));
await lone.close();
const listed = async () => (await api('/p')).projects.map((p) => p.name).sort().join();
const wasList = await listed();
await home(b);
await b.getByTestId('import-input').setInputFiles(strange);
check('B: 사무실에 없는 집의 점검 파일은 열지 않고 까닭을 알림', await seen(b.getByText('사무실에 등록되지 않은 집이에요. 이 파일은 사무실 PC에서 열어 주세요.'), 10000));
// 막은 까닭은 콘솔에도 남는다 — 일부러 낸 것이라 세지 않는다
const meant = consoleErrors.findIndex((e) => /사무실에 등록되지 않은 집이에요/.test(e));
if (meant >= 0) consoleErrors.splice(meant, 1);
await b.waitForTimeout(1500);
check('B: 휴대폰 목록에도 서버에도 새 집이 없음', (await b.getByText('등록 안 한 집').count()) === 0 && (await listed()) === wasList, await listed());
await home(b);
await b.getByTestId('import-input').setInputFiles(known);
check('B: 등록된 집의 점검 파일은 그대로 합쳐짐', await seen(b.getByText(/점검에 합쳤어요/), 10000));

check('콘솔 오류 없음', consoleErrors.length === 0, consoleErrors.slice(0, 5).join(' / '));
await browser.close();
writeFileSync(resolve(out, 'result.json'), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 통과`);
process.exit(failed.length ? 1 : 0);
