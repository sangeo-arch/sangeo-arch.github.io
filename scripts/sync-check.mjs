// 2단계 휴대폰 H1~H4 확인(실제 Edge, 가짜 서버) — docs/설계-서버·대시보드.md §1 휴대폰 표·§6 2단계.
// 사용: 터미널 두 개에서  npm run fake-server  /  npm run dev:fake  를 켠 뒤
//       node scripts/sync-check.mjs [앱 주소]     (기본 http://127.0.0.1:5180/)
// 결과: test-output/sync-check/result.json (항목마다 통과·실패), 화면 사진 *.png
// 시험 그림·사진은 브라우저 안에서 그려 만든다(실제 현장 사진·도면을 쓰지 않음).
import { chromium } from 'playwright-core';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fakeProfile } from './fake-profile.mjs';
import { makeHouse } from './house.mjs';

const APP = process.argv[2] ?? 'http://127.0.0.1:5180/';
const cfg = fakeProfile();
const FAKE = new URL(cfg.apiUrl).origin;
const USER = process.env.FAKE_USER ?? 'tester';
const PASS = process.env.FAKE_PASS ?? 'fake-password-1234';
const out = resolve('test-output/sync-check');
mkdirSync(out, { recursive: true });

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail: String(detail) });
  console.log(ok ? '  통과' : '  실패', name, detail === '' ? '' : `— ${detail}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
async function api(path) {
  const r = await fetch(`${cfg.apiUrl}${path}`, { headers: { authorization: `Bearer ${await nodeToken()}` } });
  return r.json();
}
/** 서버(가짜 S3)에 있는 그 종류 파일들의 실제 바이트 해시 */
async function serverHashes(pid, kind) {
  const objs = await T('objects');
  const mine = objs.filter((o) => o.key.startsWith(`p/${pid}/${kind}/`));
  const out = [];
  for (const o of mine) out.push(sha(Buffer.from(await (await fetch(`${FAKE}/__test/object?key=${encodeURIComponent(o.key)}`, { headers: { 'x-fake-test': '1' } })).arrayBuffer())));
  return out;
}

// 연결 종류 흉내: 안드로이드 크롬의 navigator.connection.type (wifi / cellular)
function netInit() {
  const conn = new EventTarget();
  Object.defineProperty(conn, 'type', { get: () => localStorage.getItem('__netType') || 'wifi' });
  Object.defineProperty(Navigator.prototype, 'connection', { configurable: true, get: () => conn });
  window.__setNet = (t) => {
    localStorage.setItem('__netType', t);
    conn.dispatchEvent(new Event('change'));
  };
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
        if (s.noise) {
          const img = g.createImageData(s.w, s.h);
          let x = (s.seed * 2654435761) >>> 0 || 1;
          for (let i = 0; i < img.data.length; i += 4) {
            x ^= x << 13;
            x ^= x >>> 17;
            x ^= x << 5;
            x >>>= 0;
            img.data[i] = x & 255;
            img.data[i + 1] = (x >> 8) & 255;
            img.data[i + 2] = (x >> 16) & 255;
            img.data[i + 3] = 255;
          }
          g.putImageData(img, 0, 0);
        } else {
          g.fillStyle = '#fff';
          g.fillRect(0, 0, s.w, s.h);
          g.strokeStyle = '#000';
          g.lineWidth = 8;
          g.strokeRect(40, 40, s.w - 80, s.h - 80);
          g.fillStyle = '#000';
          g.font = 'bold 80px sans-serif';
          g.fillText(s.label ?? 'PLAN', 100, 200);
        }
        const blob = await new Promise((r) => c.toBlob(r, s.type, 0.85));
        const buf = await blob.arrayBuffer();
        const h = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buf)), (b) => b.toString(16).padStart(2, '0')).join('');
        hashes.push(h);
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
const photoSpec = (n, from) => Array.from({ length: n }, (_, i) => ({ name: `IMG_${String(from + i).padStart(4, '0')}.jpg`, type: 'image/jpeg', w: 640, h: 480, noise: true, seed: from + i + 1 }));

const lineText = (p) => p.locator('[data-testid="sync-line"]').first().textContent({ timeout: 5000 }).catch(() => null);
async function waitLine(p, re, ms = 20000) {
  try {
    await p.waitForFunction((src) => new RegExp(src).test(document.querySelector('[data-testid="sync-line"]')?.textContent ?? ''), re.source, { timeout: ms });
    return true;
  } catch {
    return false;
  }
}
/** 시간 안에 보이면 true */
const seen = (loc, ms) => loc.first().waitFor({ state: 'visible', timeout: ms }).then(() => true, () => false);
const home = async (p) => {
  await p.evaluate(() => (location.hash = '#/'));
  await p.locator('h1', { hasText: '현장 점검 기록' }).waitFor();
};

// ─────────────────────────────────────────────────────────
await T('reset');
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const phone = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
// 앱 안 카메라가 없는 휴대폰처럼 — 핀을 찍으면 카메라 대신 기록 창이 바로 열린다(카메라 흐름은 fast-capture-check.mjs)
await phone.addInitScript(() => void delete MediaDevices.prototype.getUserMedia);
await phone.addInitScript(netInit);
// 가짜 S3 올리기를 장당 0.25초 늦춰 「보내는 중 끊김」을 만들 틈을 둔다
let slowPut = 250;
await phone.route(`${FAKE}/files/**`, async (route) => {
  if (route.request().method() === 'PUT' && slowPut) await sleep(slowPut);
  await route.continue().catch(() => {});
});
const consoleErrors = [];
const watch = (pg) => {
  pg.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
  pg.on('pageerror', (e) => consoleErrors.push(String(e)));
};
let p = await phone.newPage();
watch(p);
await p.goto(APP);

console.log('H1 들어가기');
check('로그인 전: 「들어가기」 단추가 보인다', await seen(p.getByRole('button', { name: '들어가기' }), 5000));
await p.getByRole('button', { name: '들어가기' }).click();
await p.getByLabel('아이디').fill(USER);
await p.getByLabel('비밀번호', { exact: true }).fill('wrong-password-0');
await p.getByRole('button', { name: '들어가기' }).click();
check('틀린 비밀번호 → 쉬운 말 안내', await seen(p.getByText('아이디나 비밀번호가 맞지 않아요.'), 5000));
await p.getByLabel('비밀번호', { exact: true }).fill(PASS);
await p.getByRole('button', { name: '들어가기' }).click();
await p.locator('h1', { hasText: '현장 점검 기록' }).waitFor();
check('맞는 비밀번호 → 처음 화면, 「들어가기」 사라짐', !(await p.getByRole('button', { name: '들어가기' }).isVisible()));
await p.close();
p = await phone.newPage();
watch(p);
await p.goto(APP);
await p.locator('h1', { hasText: '현장 점검 기록' }).waitFor();
check(
  '앱을 껐다 켜도 들어가 있음',
  !(await p.getByRole('button', { name: '들어가기' }).isVisible()) && (await p.getByText('점검할 집을 누르세요.').isVisible()),
);
const savedKeys = await p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('inspection-login:')));
const savedText = await p.evaluate(() => Object.entries(localStorage).map(([k, v]) => k + v).join(''));
check('비밀번호는 기기에 저장하지 않음(갱신 토큰만)', savedKeys.length === 1 && !savedText.includes(PASS));

console.log('H2 저절로 올리기 — 사진 30장, 보내는 중 와이파이 끊김');
const pid = await makeHouse(p, '한빛빌딩 올리기 확인');
const planHash = await putFiles(p, '[data-testid="sheet-input"]', [{ name: '1F.png', type: 'image/png', w: 1000, h: 700, label: 'PLAN 1F' }]);
await p.getByText('도면 1장을 넣었어요').waitFor();
await p.getByRole('button', { name: '기록하러 가기' }).click();
await p.getByRole('button', { name: '핀 놓고 사진 찍기' }).click();
const box = await p.locator('.plan').boundingBox();
await p.touchscreen.tap(box.x + box.width * 0.4, box.y + box.height * 0.5);
await p.getByPlaceholder('예: 남자 화장실 천정').fill('로비 기둥');
const photoHashes = await putFiles(p, '[data-testid="album-input"]', photoSpec(30, 1));
await p.getByText('사진 30장 저장됨').waitFor({ timeout: 60000 });
// 몇 장 올라가기 시작하면 와이파이를 끊는다
let puts = 0;
for (let i = 0; i < 200 && puts < 6; i++) {
  await sleep(100);
  puts = (await T('stats'))['S3 PUT'] ?? 0;
}
await phone.setOffline(true);
const putsAtCut = (await T('stats'))['S3 PUT'] ?? 0;
await sleep(3000);
const putsAfterCut = (await T('stats'))['S3 PUT'] ?? 0;
await home(p);
const midLine = await lineText(p);
await p.screenshot({ path: resolve(out, 'h3-mid.png') });
check('끊긴 동안은 더 안 올라감', putsAfterCut <= putsAtCut + 2, `끊을 때 ${putsAtCut}장 → 3초 뒤 ${putsAfterCut}장`);
check('끊긴 동안 「사진 30장 중 N장 올라감」(N<30)', /^사진 30장 중 \d+장 올라감/.test(midLine ?? '') && !/중 30장/.test(midLine ?? ''), midLine);
await phone.setOffline(false);
const allUp1 = await waitLine(p, /^모두 올라갔어요$/, 60000);
check('다시 연결되면 남은 것부터 올라가 「모두 올라갔어요」', allUp1, await lineText(p));
const srvPhotos = await serverHashes(pid, 'photo');
check(
  '서버 사진 30장이 원본과 바이트까지 같다',
  srvPhotos.length === 30 && photoHashes.every((h) => srvPhotos.includes(h)),
  `서버 ${srvPhotos.length}장, 같은 것 ${photoHashes.filter((h) => srvPhotos.includes(h)).length}장`,
);
const srvSheets = await serverHashes(pid, 'sheet');
check('도면도 원본 그대로 올라감', srvSheets.length === 1 && srvSheets[0] === planHash[0]);
const view1 = (await api(`/p/${pid}`)).view;
check('서버 숫자: 사진 30장 중 30장', view1.counts.photos === 30 && view1.counts.photosUp === 30, JSON.stringify(view1.counts));
const { id: pinId, sheetId } = view1.pins[0];
/** 그 핀 기록 열기(사진 넣는 칸이 보일 때까지) */
const openPin = async () => {
  await p.evaluate((h) => (location.hash = h), `#/p/${pid}?sheet=${sheetId}&pin=${pinId}`);
  await p.locator('[data-testid="album-input"]').waitFor({ state: 'attached' });
};
const stats1 = await T('stats');
check('같은 사진이 두 번 올라가지 않음(서버 사진 파일 30개)', srvPhotos.length === 30, `S3 PUT ${stats1['S3 PUT']}회`);
await p.screenshot({ path: resolve(out, 'h3-done.png') });

console.log('H3 숫자 · 응답 없는 서버에서 멈추지 않음 · 그림 바꾸기');
slowPut = 0;
await T('hang?on=1');
await p.evaluate((id) => (location.hash = `#/p/${id}/sheets`), pid);
await p.getByRole('button', { name: '그림 바꾸기' }).click();
await putFiles(p, '[data-testid="replace-input"]', [{ name: '1F-new.png', type: 'image/png', w: 1000, h: 700, label: 'PLAN 1F NEW' }]);
await p.getByRole('alertdialog').getByRole('button', { name: '그림 바꾸기' }).click();
await p.getByText('그림을 바꿨어요').waitFor();
await home(p);
const afterReplace = await waitLine(p, /^사진 30장 중 30장 올라감 · 남은 파일 1개$/, 5000);
check('도면 「그림 바꾸기」 뒤엔 「모두 올라갔어요」가 안 뜸', afterReplace, await lineText(p));
// 서버가 답하지 않는 동안에도 화면이 움직인다(점검 열기 → 핀 열기 → 처음 화면)
const t0 = Date.now();
await p.getByRole('button', { name: /한빛빌딩 올리기 확인/ }).click();
await openPin();
await home(p);
check('서버가 답하지 않아도 화면이 멈추지 않음', Date.now() - t0 < 5000, `${Date.now() - t0}ms`);
// 사진을 새로 찍으면 수가 바로 바뀐다(서버는 여전히 응답 없음)
await openPin();
await putFiles(p, '[data-testid="album-input"]', photoSpec(1, 31));
await p.getByText('사진 1장 저장됨').waitFor({ timeout: 20000 });
await home(p);
check('사진을 새로 찍으면 수가 바로 바뀜', await waitLine(p, /^사진 31장 중 30장 올라감$/, 3000), await lineText(p));
await T('hang?on=0');
// 잠깐 오류 뒤 30초 안팎에 스스로 다시 올린다(누르지 않아도)
const allUp2 = await waitLine(p, /^모두 올라갔어요$/, 75000);
check('응답 없던 서버가 돌아오면 스스로 다시 올림', allUp2, await lineText(p));
const srvSheets2 = await serverHashes(pid, 'sheet');
check('바꾼 도면이 서버에 올라감', srvSheets2.length === 2);

console.log('와이파이에서만 — 모바일 데이터에선 안 올림, 앱을 껐다 켜면 올림');
await p.evaluate(() => window.__setNet('cellular'));
const before = (await T('stats'))['POST /p/{pid}/files/upload-url'] ?? 0;
await openPin();
await putFiles(p, '[data-testid="album-input"]', photoSpec(1, 32));
await p.getByText('사진 1장 저장됨').waitFor({ timeout: 20000 });
await sleep(5000);
const afterCell = (await T('stats'))['POST /p/{pid}/files/upload-url'] ?? 0;
await home(p);
check('모바일 데이터에선 안 올림', afterCell === before && (await lineText(p)) === '사진 32장 중 31장 올라감', `${await lineText(p)}`);
// 사진을 하나 더 저장하자마자 앱을 끈다
await openPin();
await putFiles(p, '[data-testid="album-input"]', photoSpec(1, 33));
await p.getByText('사진 1장 저장됨').waitFor({ timeout: 20000 });
await p.close();
await phone.addInitScript(() => localStorage.setItem('__netType', 'wifi'));
p = await phone.newPage();
watch(p);
await p.goto(APP);
check('사진 저장 직후 앱을 끄고 와이파이에서 다시 열면 올라감', await waitLine(p, /^모두 올라갔어요$/, 30000), await lineText(p));
check('서버 사진 33장', (await serverHashes(pid, 'photo')).length === 33);

console.log('로그인 유지 — 사용 토큰이 끝나도 갱신 토큰으로 계속');
await T('access-ttl?ms=2500');
await p.reload();
await p.locator('h1', { hasText: '현장 점검 기록' }).waitFor();
await openPin();
const memoBox = p.getByPlaceholder('예: 천정 마감재 얼룩, 누수 흔적 의심');
await memoBox.fill('기둥 균열');
await sleep(4000); // 이때 받은 사용 토큰(2.5초)이 끝나게
await memoBox.fill('기둥 균열 0.3mm');
await sleep(800);
await home(p);
const allUp3 = await waitLine(p, /^모두 올라갔어요$/, 30000);
const memoOnServer = (await api(`/p/${pid}`)).view.pins.some((x) => x.memo === '기둥 균열 0.3mm');
check('사용 토큰이 끝나도 다시 받아 계속 올림', allUp3 && memoOnServer);
await T('access-ttl?ms=1800000');

console.log('H4 이 휴대폰에서만 지우기');
await p.getByRole('button', { name: /^그 밖의 기능/ }).click();
await p.getByRole('button', { name: '점검 지우기' }).click();
const delBtn = p.getByRole('button', { name: '이 휴대폰에서만 지우기' });
check('「모두 올라갔어요」인 점검에만 단추가 보임', await delBtn.isVisible());
const objs = await T('objects');
const victim = objs.find((o) => o.key.startsWith(`p/${pid}/photo/`));
await T(`delete-object?key=${encodeURIComponent(victim.key)}`);
await delBtn.click();
await p.getByRole('alertdialog').getByRole('button', { name: '이 휴대폰에서만 지우기' }).click();
const refused = await seen(p.getByText(/서버에 빠진 파일이 1개 있어 지우지 않았어요/), 15000);
check('서버에서 파일 하나를 빼 두면 지워지지 않음', refused && (await p.getByRole('button', { name: /한빛빌딩 올리기 확인/ }).isVisible()));
await p.screenshot({ path: resolve(out, 'h4-refused.png') });
const reup = await waitLine(p, /^모두 올라갔어요$/, 30000);
const back = (await T('objects')).some((o) => o.key === victim.key);
check('빠진 파일을 다시 올림', reup && back);
await p.getByRole('button', { name: '이 휴대폰에서만 지우기' }).click();
await p.getByRole('alertdialog').getByRole('button', { name: '이 휴대폰에서만 지우기' }).click();
const gone = await seen(p.getByText('이 휴대폰에서 지웠어요. 서버에는 그대로 있어요.'), 15000);
const leftRow = p.locator('[data-testid="project-row"]', { hasText: '한빛빌딩 올리기 확인' });
check('빠진 파일이 0이면 휴대폰에서 지움', gone && (await seen(leftRow.getByText(/^받기 ›/), 10000)), await p.locator('[data-testid="project-row"]').allTextContents());
check('지운 집은 목록에 「서버에 있는 집」으로 남음(올라간 수 줄 없음)', (await leftRow.count()) === 1 && (await leftRow.locator('[data-testid="sync-line"]').count()) === 0);
const list = (await api('/p')).projects;
const v4 = (await api(`/p/${pid}`)).view;
check('서버 자료는 그대로', list.some((x) => x.id === pid) && v4.counts.photos === 33 && v4.counts.photosUp === 33, JSON.stringify(v4.counts));

console.log('로그인이 풀리면 「들어가기」');
await T('revoke-all');
await p.reload();
check('갱신 토큰이 취소되면 앱을 열 때 「들어가기」 단추가 다시 보임', await seen(p.getByRole('button', { name: '들어가기' }), 15000));
await makeHouse(p, '한빛빌딩 로그아웃 확인');
await p.getByRole('button', { name: '+ 외부' }).click();
await p.getByText('층 1개').waitFor();
await home(p);
check(
  '로그인이 풀려도 휴대폰에 있는 집은 보이고, 아래 큰 단추가 「들어가기」(기록은 그대로 됨)',
  (await seen(p.locator('[data-testid="project-row"]', { hasText: '한빛빌딩 로그아웃 확인' }), 5000)) && (await p.locator('.bottombar').getByRole('button', { name: '들어가기' }).isVisible()) && (await p.locator('[data-testid="sync-line"]').count()) === 0,
);
check('로그인이 풀리면 서버에만 있는 집은 목록에서 빠짐', (await p.locator('[data-testid="project-row"]').count()) === 1, await p.locator('[data-testid="project-row"]').allTextContents());
await p.screenshot({ path: resolve(out, 'h1-logged-out.png') });

const csp = consoleErrors.filter((e) => /Content Security Policy|Refused to/i.test(e));
check('보안 규칙(CSP) 때문에 막힌 것 없음', csp.length === 0, csp.slice(0, 3).join(' | '));
await browser.close();
writeFileSync(resolve(out, 'result.json'), JSON.stringify({ at: new Date().toISOString(), app: APP, results, consoleErrors: consoleErrors.slice(0, 50) }, null, 2));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length}개 중 ${results.length - failed.length}개 통과${failed.length ? ` — 실패: ${failed.map((f) => f.name).join(', ')}` : ''}`);
process.exit(failed.length ? 1 : 0);
