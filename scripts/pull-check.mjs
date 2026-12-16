// 「서버에서 점검 받기」 확인(실제 Edge, 가짜 서버) — 2026-12-14 사장님 「여기서(사무실 화면) 업로드 하면 휴대폰은 점검이랑 촬영만」.
// PC(기기 A)가 점검·도면을 만들어 올림 → 휴대폰 B·C(저장소가 따로인 브라우저)가 「서버에서 점검 받기」로 받음 →
// 도면이 원본과 바이트까지 같은지 · 지난번 지적이 보이는지 · B·C 가 찍은 사진이 같은 서버 점검으로 모이는지 · 도면을 다시 올리지 않는지 · 서버 도면·층 이름이 그대로인지.
// 사용: 터미널 두 개에서  npm run fake-server  /  npm run dev:fake  를 켠 뒤
//       node scripts/pull-check.mjs [앱 주소]     (기본 http://127.0.0.1:5180/)
// 결과: test-output/pull-check/result.json, 화면 사진 *.png. 시험 그림은 브라우저 안에서 그려 만든다(실제 현장 도면·사진을 쓰지 않음).
import { chromium } from 'playwright-core';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fakeProfile } from './fake-profile.mjs';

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
  await p.getByLabel('비밀번호').fill(PASS);
  await p.getByRole('button', { name: '들어가기' }).click();
  // PC 는 들어가면 사무실 화면으로 갈 수 있다 → 로그인 칸이 사라진 뒤 처음 화면으로
  await p.getByLabel('비밀번호').waitFor({ state: 'detached', timeout: 15000 });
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
  pg.on('console', (m) => m.type() === 'error' && consoleErrors.push(`${who}: ${m.text()}`));
  pg.on('pageerror', (e) => consoleErrors.push(`${who}: ${String(e)}`));
};
// 앱 안 카메라가 없는 휴대폰처럼 — 핀을 찍으면 카메라 대신 기록 창이 바로 열린다(카메라 흐름은 fast-capture-check.mjs)
const phoneCtx = async () => {
  const c = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await c.addInitScript(() => void delete MediaDevices.prototype.getUserMedia);
  return c;
};

console.log('1 PC(기기 A): 점검 만들고 도면 2장 + 도면 없는 곳 「외부」 → 모두 올라감');
const ctxA = await browser.newContext({ viewport: { width: 1366, height: 900 } });
const a = await ctxA.newPage();
watch(a, 'A');
await login(a);
await a.getByRole('button', { name: '새 점검 만들기' }).click();
await a.getByPlaceholder('예: 한빛빌딩').fill('받기 확인 빌딩');
await a.locator('input[type="date"]').fill('2026-12-15');
await a.getByRole('button', { name: '만들고 도면 넣기' }).click();
await a.waitForURL(/#\/p\/[^/]+\/sheets/);
const pid = decodeURIComponent(a.url().match(/#\/p\/([^/]+)\//)[1]);
const planHashes = await putFiles(a, '[data-testid="sheet-input"]', [
  { name: '1층.png', type: 'image/png', w: 1400, h: 980, label: 'PLAN 1F' },
  { name: '2층.jpg', type: 'image/jpeg', w: 1200, h: 840, label: 'PLAN 2F' },
]);
await a.getByText('도면 2장을 넣었어요').waitFor();
await a.getByRole('button', { name: '+ 외부' }).click();
await a.getByText('층 3개').waitFor();
await home(a);
check('A: 도면·층이 모두 서버에 올라감', await waitAllUp(a), await a.locator('[data-testid="sync-line"]').first().textContent());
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

console.log('2 휴대폰 B: 로그인 → 「서버에서 점검 받기」 → 받기');
const ctxB = await phoneCtx();
const b = await ctxB.newPage();
watch(b, 'B');
await b.goto(APP);
check('B 로그인 전: 「서버에서 점검 받기」 단추 없음', !(await b.getByRole('button', { name: '서버에서 점검 받기' }).isVisible()));
await login(b);
check('B 로그인 뒤(점검 0개): 빈 목록 안내에 「서버에서 점검 받기」', await seen(b.getByText('사무실에서 만든 점검은 「서버에서 점검 받기」로 받으세요'), 5000));
await b.getByRole('button', { name: '서버에서 점검 받기' }).click();
const row = b.locator('[data-testid="pull-row"]', { hasText: '받기 확인 빌딩' });
check('B: 받을 점검 목록에 그 점검이 보임(점검일 함께)', await seen(row, 10000), await row.first().textContent().catch(() => ''));
check('B: 납품 완료한 점검은 목록에 없음', (await b.locator('[data-testid="pull-row"]', { hasText: '납품 끝난 빌딩' }).count()) === 0);
await b.waitForTimeout(1200); // 아래에서 올라오는 창·알림이 멈춘 뒤
await b.screenshot({ path: resolve(out, 'b-list.png') });
const overflow = await b.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
const tiny = await b.evaluate(() => [...document.querySelectorAll('.sheet-panel *')].filter((e) => e.childElementCount === 0 && e.textContent.trim() && parseFloat(getComputedStyle(e).fontSize) < 13).map((e) => e.textContent.trim()));
check('B 375px: 옆으로 넘치지 않음 · 13px 미만 글자 없음', !overflow && tiny.length === 0, tiny.join(' | '));
await row.getByRole('button', { name: '이 휴대폰으로 받기' }).click();
check('B: 받은 뒤 바로 현장 화면', await b.waitForURL(new RegExp(`#/p/${pid}`), { timeout: 20000 }).then(() => true, () => false), b.url());
check('B: 「점검을 받았어요 — 도면 2장, 도면 없는 곳 1곳」 알림', await seen(b.getByText('도면 2장, 도면 없는 곳 1곳'), 5000));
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
await b.getByRole('button', { name: '도면에 핀 찍고 찍기' }).click();
let box = await b.locator('.plan').boundingBox();
await b.touchscreen.tap(box.x + box.width * 0.4, box.y + box.height * 0.5);
await b.getByPlaceholder('예: 남자 화장실 천장').fill('로비 기둥');
await putFiles(b, '[data-testid="album-input"]', photoSpec(2, 1));
await b.getByText('사진 2장 저장됨').waitFor({ timeout: 30000 });
await home(b);
check('B: 「모두 올라갔어요」', await waitAllUp(b), await b.locator('[data-testid="sync-line"]').first().textContent());

console.log('4 휴대폰 C: 같은 점검을 받아 같은 1층에 기록 + 사진 1장');
const ctxC = await phoneCtx();
const c = await ctxC.newPage();
watch(c, 'C');
await login(c);
await c.getByRole('button', { name: '서버에서 점검 받기' }).click();
const rowC = c.locator('[data-testid="pull-row"]', { hasText: '받기 확인 빌딩' });
check('C: 목록에 「다른 기기 사진 2장 올라옴」', await seen(rowC.filter({ hasText: '다른 기기 사진 2장 올라옴' }), 10000), await rowC.first().textContent().catch(() => ''));
await rowC.getByRole('button', { name: '이 휴대폰으로 받기' }).click();
await c.waitForURL(new RegExp(`#/p/${pid}`), { timeout: 20000 });
await c.getByRole('button', { name: '도면에 핀 찍고 찍기' }).click();
box = await c.locator('.plan').boundingBox();
await c.touchscreen.tap(box.x + box.width * 0.6, box.y + box.height * 0.55);
await c.getByPlaceholder('예: 남자 화장실 천장').fill('계단실 벽');
await putFiles(c, '[data-testid="album-input"]', photoSpec(1, 10));
await c.getByText('사진 1장 저장됨').waitFor({ timeout: 30000 });
await home(c);
check('C: 「모두 올라갔어요」', await waitAllUp(c), await c.locator('[data-testid="sync-line"]').first().textContent());
await c.getByRole('button', { name: '서버에서 점검 받기' }).click();
check('C: 받은 뒤에는 받을 목록에서 빠짐', await seen(c.getByText('이 휴대폰에 없는 점검이 서버에 없어요.'), 10000));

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
await c.locator('h1', { hasText: '도면 넣기' }).waitFor();
check('C 도면 화면: 「사무실(서버)에서 받은 점검」 안내', await seen(c.locator('[data-testid="pulled-note"]'), 5000));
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

check('콘솔 오류 없음', consoleErrors.length === 0, consoleErrors.slice(0, 5).join(' / '));
await browser.close();
writeFileSync(resolve(out, 'result.json'), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 통과`);
process.exit(failed.length ? 1 : 0);
