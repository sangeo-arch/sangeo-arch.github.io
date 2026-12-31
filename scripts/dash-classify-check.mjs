// 사무실 화면 목록 분류 확인(2026-12-09, 실제 Edge, 가짜 서버) — docs/설계-서버·대시보드.md §10:
//   점검 약 100건(지어낸 건물: 점검일·주소·주용도·진행 상태를 섞음)을 서버에 넣고
//   ① 진행 상태·연도·월·지역·건물 용도로 거르기와 건수 ② 점검 화면에서 진행 상태 바꾸기
//   ③ 점검을 열었다 「‹ 점검 목록」·브라우저 뒤로·새로 고침으로 돌아와도 거르기 그대로
//   ④ 휴대폰 기록이 다시 와도 진행 상태가 남음 ⑤ 375px 넘침·작은 글자 없음
// 사용: npm run fake-server · (vite --port 5186 --mode fake --strictPort) 를 켠 뒤
//       node scripts/dash-classify-check.mjs [앱 주소]
//   5190 을 다른 세션이 쓰고 있으면 세 곳 모두 FAKE_PORT=5191 처럼 같은 값을 준다(scripts/fake-profile.mjs).
import { chromium } from 'playwright-core';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { fakeProfile } from './fake-profile.mjs';

const APP = process.argv[2] ?? 'http://127.0.0.1:5186/';
const cfg = fakeProfile();
const FAKE = new URL(cfg.apiUrl).origin;
const USER = process.env.FAKE_USER ?? 'tester';
const PASS = process.env.FAKE_PASS ?? 'fake-password-1234';
const out = resolve('test-output/dash-classify-check');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(ok ? '  통과' : '  실패', name, detail === '' ? '' : `— ${detail}`);
};
const T = (path) => fetch(`${FAKE}/__test/${path}`, { method: 'POST', headers: { 'x-fake-test': '1' } }).then((r) => r.json());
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

// ── 시험 점검 104건(모두 지어낸 값) ──
// 주소 글자 → 기대하는 지역 이름(줄임말 「서울 마포구」도 「서울특별시 마포구」로 묶여야 함)
const REGIONS = [
  ['서울특별시 중구 예시로 #', '서울특별시 중구'],
  ['서울특별시 강남구 예시대로 #', '서울특별시 강남구'],
  ['서울 마포구 예시길 #', '서울특별시 마포구'],
  ['부산광역시 해운대구 예시로 #', '부산광역시 해운대구'],
  ['경기도 성남시 분당구 예시로 #', '경기도 성남시'],
  ['세종특별자치시 예시대로 #', '세종특별자치시'],
  [null, '주소 없음'],
];
const USES = ['업무시설', '제2종근린생활시설', '공동주택', '교육연구시설', null];
const STAGE_KEYS = ['inspect', 'report', 'delivered'];
const STAGE_LABEL = { inspect: '점검 중', report: '보고서 작성', delivered: '납품 완료' };
const N = 104;
// 늘 같은 순서로 섞는 수(돌릴 때마다 같은 자료 — 칸끼리 겹쳐 한쪽으로 쏠리지 않게)
let r = 20261209;
const rnd = (k) => ((r = (r * 1103515245 + 12345) % 2147483648), r % k);
const seed = Array.from({ length: N }, (_, i) => {
  const [addr, region] = REGIONS[rnd(REGIONS.length)];
  const use = USES[rnd(USES.length)];
  const stage = STAGE_KEYS[rnd(3)];
  const year = String(2024 + rnd(3));
  const month = String(rnd(12) + 1).padStart(2, '0');
  const date = i % 25 === 24 ? '' : `${year}-${month}-${String(rnd(28) + 1).padStart(2, '0')}`;
  return {
    id: `proj-${randomUUID()}`,
    name: i === 10 ? '한빛빌딩' : `예시빌딩 ${i + 1}호`,
    date,
    year: date ? year : '날짜 없음',
    month: date ? month : '',
    address: addr ? addr.replace('#', String(i + 1)) : '',
    region,
    use: use ?? '용도 없음',
    rawUse: use,
    stage,
  };
});
const count = (pred) => seed.filter(pred).length;

await T('reset');
const t0 = Date.now();
for (const s of seed) {
  const now = Date.now();
  await api('PUT', `/p/${s.id}/field`, { project: { id: s.id, name: s.name, date: s.date, createdAt: now, updatedAt: now, metaUpdatedAt: now } });
  const building = { ...(s.address ? { roadAddress: s.address } : {}), ...(s.rawUse ? { mainUse: s.rawUse } : {}) };
  if (Object.keys(building).length) await api('PATCH', `/p/${s.id}/building`, { building });
  if (s.stage !== 'inspect') await api('PATCH', `/p/${s.id}/stage`, { stage: s.stage });
}
const listed = (await api('GET', '/p')).projects;
check(`서버에 점검 ${N}건, 목록에 진행 상태·용도 칸`, listed.length === N && listed.every((p) => STAGE_KEYS.includes(p.stage)) && listed.filter((p) => p.use).length === count((s) => s.rawUse), `${listed.length}건, ${Date.now() - t0}ms`);

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await page.goto(`${APP}#/d`);
await page.getByRole('button', { name: '들어가기' }).first().click();
await page.getByLabel('아이디').fill(USER);
await page.getByLabel('비밀번호', { exact: true }).fill(PASS);
await page.getByRole('button', { name: '들어가기' }).last().click();
await page.getByTestId('dash-row').first().waitFor({ timeout: 15000 });

const rows = () => page.getByTestId('dash-row');
/** 화면 줄 수가 n 이 될 때까지(그리기는 바로지만 혹시 모를 늦음) */
async function rowsAre(n) {
  try {
    await page.waitForFunction((k) => document.querySelectorAll('[data-testid="dash-row"]').length === k, n, { timeout: 5000 });
  } catch {
    /* 아래 check 가 실패로 적는다 */
  }
  return rows().count();
}
const countText = () => page.getByTestId('dash-count').textContent();
/** 주소 # 뒤의 거르기 값 — want 를 주면 그렇게 될 때까지 기다린다(주소는 화면을 그린 바로 뒤에 바뀜) */
async function hp(want) {
  if (want)
    await page
      .waitForFunction(
        (w) => {
          const q = new URLSearchParams(location.hash.split('?')[1] ?? '');
          return Object.entries(w).every(([k, v]) => (v === null ? !q.has(k) : q.get(k) === v));
        },
        want,
        { timeout: 5000 },
      )
      .catch(() => {});
  return Object.fromEntries(new URLSearchParams(await page.evaluate(() => location.hash.split('?')[1] ?? '')));
}
const stageBtn = (label) => page.getByTestId('stage-filter').getByRole('button', { name: new RegExp(`^${label}`) });
const optionText = (testid, value) => page.getByTestId(testid).locator(`option[value="${value}"]`).textContent();

// ① 처음: 전체
check(`처음엔 전체 ${N}건`, (await rows().count()) === N && (await page.getByTestId('stage-filter').textContent()).replace(/\s/g, '').startsWith(`전체${N}건`), await page.getByTestId('stage-filter').textContent());
for (const k of STAGE_KEYS) {
  const want = count((s) => s.stage === k);
  const txt = await stageBtn(STAGE_LABEL[k]).textContent();
  check(`상태 단추 「${STAGE_LABEL[k]}」 건수 ${want}`, txt.includes(`${want}건`), txt);
}
await page.screenshot({ path: resolve(out, '1-list-all.png'), fullPage: false });

// 진행 상태
await stageBtn('보고서 작성').click();
let want = count((s) => s.stage === 'report');
check(`「보고서 작성」만 ${want}건`, (await rowsAre(want)) === want && (await stageBtn('보고서 작성').getAttribute('aria-pressed')) === 'true', `${await rows().count()}`);
check('거르기 값이 주소에 남음(stage=report)', (await hp({ stage: 'report' })).stage === 'report', await page.evaluate(() => location.hash));
check('줄마다 진행 상태 글자', (await page.getByTestId('row-stage').allTextContents()).every((t) => t === '보고서 작성'));

// 연도 → 월(칸은 찾을 때만 편다)
check('처음엔 연도·지역·용도 칸이 접혀 있음', (await page.getByTestId('pick-year').count()) === 0);
await page.getByRole('button', { name: '연도·지역·용도로 찾기' }).click();
await page.getByTestId('pick-year').selectOption('2025');
want = count((s) => s.stage === 'report' && s.year === '2025');
check(`+ 2025년 ${want}건`, (await rowsAre(want)) === want, `${await rows().count()}`);
const someMonth = seed.find((s) => s.stage === 'report' && s.year === '2025').month;
await page.getByTestId('pick-month').selectOption(someMonth);
want = count((s) => s.stage === 'report' && s.year === '2025' && s.month === someMonth);
check(`+ ${Number(someMonth)}월 ${want}건, 건수 글자도 같음`, (await rowsAre(want)) === want && (await countText()).startsWith(`${want}건`), await countText());
check('주소에 year·month', (await hp({ year: '2025', month: someMonth })).month === someMonth && (await hp()).year === '2025');
// 연도를 바꾸면 월은 풀린다
await page.getByTestId('pick-year').selectOption('');
check('연도를 풀면 월 칸이 사라지고 월도 풀림', (await page.getByTestId('pick-month').count()) === 0 && !(await hp({ month: null })).month);

// 지역(줄임말 주소 묶기)·건수
await page.getByRole('button', { name: '거르기 모두 풀기' }).click();
check(`「거르기 모두 풀기」 → ${N}건`, (await rowsAre(N)) === N && !(await page.evaluate(() => location.hash.includes('?'))));
const mapo = await optionText('pick-region', '서울특별시 마포구');
check('「서울 마포구」 주소도 「서울특별시 마포구」로 묶임(건수 맞음)', mapo.includes(`(${count((s) => s.region === '서울특별시 마포구')}건)`), mapo);
check('「서울」만 따로 생기지 않음', (await page.getByTestId('pick-region').locator('option[value="서울"]').count()) === 0);
await page.getByTestId('pick-region').selectOption('서울특별시 중구');
want = count((s) => s.region === '서울특별시 중구');
check(`지역 「서울특별시 중구」 ${want}건`, (await rowsAre(want)) === want);
// 다른 칸 건수는 지금 지역 안에서 센다
for (const k of STAGE_KEYS) {
  const w = count((s) => s.region === '서울특별시 중구' && s.stage === k);
  check(`지역 안 「${STAGE_LABEL[k]}」 건수 ${w}`, (await stageBtn(STAGE_LABEL[k]).textContent()).includes(`${w}건`));
}
await page.getByTestId('pick-use').selectOption('업무시설');
want = count((s) => s.region === '서울특별시 중구' && s.use === '업무시설');
check(`+ 용도 「업무시설」 ${want}건`, (await rowsAre(want)) === want);
await page.getByRole('button', { name: '거르기 모두 풀기' }).click();
await page.getByTestId('pick-use').selectOption('용도 없음');
want = count((s) => s.use === '용도 없음');
check(`용도 없음 ${want}건`, (await rowsAre(want)) === want);
await page.getByTestId('pick-use').selectOption('');
await page.getByTestId('pick-region').selectOption('주소 없음');
want = count((s) => s.region === '주소 없음');
check(`주소 없음 ${want}건`, (await rowsAre(want)) === want);
await page.getByTestId('pick-region').selectOption('');
await page.getByTestId('pick-year').selectOption('날짜 없음');
want = count((s) => s.year === '날짜 없음');
check(`날짜 없음 ${want}건`, (await rowsAre(want)) === want);
await page.getByRole('button', { name: '거르기 모두 풀기' }).click();
await page.getByLabel('건물 이름·주소로 찾기').fill('한빛');
check('이름으로 찾기도 함께(한빛 1건)', (await rowsAre(1)) === 1 && (await hp({ q: '한빛' })).q === '한빛');
await page.getByLabel('건물 이름·주소로 찾기').fill('');

// ② ③ 점검을 열어 진행 상태 바꾸고 돌아오기
await stageBtn('보고서 작성').click();
await page.getByTestId('pick-region').selectOption('서울특별시 중구');
const before = count((s) => s.stage === 'report' && s.region === '서울특별시 중구');
check(`보고서 작성 + 서울특별시 중구 ${before}건`, (await rowsAre(before)) === before);
await page.screenshot({ path: resolve(out, '2-list-filtered.png'), fullPage: true });
const target = (await rows().first().locator('.name').textContent()).trim();
const tgt = seed.find((s) => s.name === target);
await rows().first().click();
await page.getByTestId('stage-picker').waitFor();
check('점검 화면: 지금 상태 「보고서 작성」이 골라져 있음', (await page.getByTestId('stage-picker').inputValue()) === 'report');
await page.getByTestId('stage-picker').selectOption({ label: '납품 완료' });
await page.getByText('「납품 완료」 상태로 바꿨어요.').waitFor({ timeout: 10000 });
check('「납품 완료」가 골라짐', (await page.getByTestId('stage-picker').inputValue()) === 'delivered');
const srv = (await api('GET', `/p/${tgt.id}`)).view.project;
check('서버에 납품 완료로 저장', srv.stage === 'delivered', srv.stage);
await page.screenshot({ path: resolve(out, '3-project-stage.png') });
await page.getByRole('button', { name: '‹ 점검 목록' }).click();
await page.getByTestId('dash-row').first().waitFor({ timeout: 10000 });
let p = await hp({ stage: 'report', region: '서울특별시 중구' });
check('「‹ 점검 목록」: 주소에 거르기 그대로', p.stage === 'report' && p.region === '서울특별시 중구', JSON.stringify(p));
check('「‹ 점검 목록」: 고르기 칸·상태 단추 그대로', (await page.getByTestId('pick-region').inputValue()) === '서울특별시 중구' && (await stageBtn('보고서 작성').getAttribute('aria-pressed')) === 'true');
check(`바꾼 점검이 빠져 ${before - 1}건`, (await rowsAre(before - 1)) === before - 1, `${await rows().count()}`);
// 브라우저 「뒤로」
await rows().first().click();
await page.getByTestId('stage-picker').waitFor();
await page.goBack();
await page.getByTestId('dash-row').first().waitFor({ timeout: 10000 });
p = await hp({ stage: 'report', region: '서울특별시 중구' });
check('브라우저 「뒤로」로 와도 거르기 그대로', p.stage === 'report' && p.region === '서울특별시 중구' && (await rowsAre(before - 1)) === before - 1, JSON.stringify(p));
// 새로 고침
await page.reload();
await page.getByTestId('dash-row').first().waitFor({ timeout: 15000 });
check('새로 고침해도 거르기 그대로', (await page.getByTestId('pick-region').inputValue()) === '서울특별시 중구' && (await rowsAre(before - 1)) === before - 1);

// ④ 휴대폰 기록이 다시 와도 진행 상태가 남음
const later = Date.now();
await api('PUT', `/p/${tgt.id}/field`, { project: { id: tgt.id, name: `${tgt.name} 고침`, date: tgt.date, createdAt: later, updatedAt: later, metaUpdatedAt: later } });
const after = (await api('GET', '/p')).projects.find((x) => x.id === tgt.id);
check('휴대폰 기록 뒤에도 서버 목록에서 납품 완료', after.stage === 'delivered' && after.name.endsWith('고침'), JSON.stringify({ stage: after.stage, name: after.name }));
// 주소 # 뒤만 바뀌면 페이지를 다시 읽지 않으므로(목록도 그대로) 새로 고침까지
await page.goto(`${APP}#/d?stage=delivered&region=${encodeURIComponent('서울특별시 중구')}`);
await page.reload();
await page.getByTestId('dash-row').first().waitFor({ timeout: 15000 });
check('주소로 바로 열면 그 거르기가 적용됨', (await stageBtn('납품 완료').getAttribute('aria-pressed')) === 'true' && (await page.getByTestId('pick-region').inputValue()) === '서울특별시 중구');
const delivered = await page.getByTestId('dash-row').locator('.name').allTextContents();
check('주소로 바로 연 「납품 완료」 목록에 그 점검이 있음', delivered.some((t) => t.trim() === `${tgt.name} 고침`) && delivered.length === count((s) => s.stage === 'delivered' && s.region === '서울특별시 중구') + 1, `${delivered.length}건`);

// ⑤ 375px
const narrow = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, storageState: await ctx.storageState() });
const n = await narrow.newPage();
n.on('pageerror', (e) => errors.push(String(e)));
await n.goto(`${APP}#/d?stage=report`);
await n.getByTestId('dash-row').first().waitFor({ timeout: 15000 });
const o1 = await n.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
await n.screenshot({ path: resolve(out, '4-list-375.png'), fullPage: true });
await n.getByTestId('dash-row').first().click();
await n.getByTestId('stage-picker').waitFor();
const o2 = await n.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
await n.screenshot({ path: resolve(out, '5-project-375.png') });
check('375px에서 옆으로 넘치지 않음(목록·점검 화면)', o1 <= 0 && o2 <= 0, `${o1}/${o2}`);
await n.goBack();
await n.getByTestId('dash-row').first().waitFor({ timeout: 10000 });
const small = await n.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => e.childNodes.length && [...e.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim()) && parseFloat(getComputedStyle(e).fontSize) < 13).length);
check('13px보다 작은 글자 없음', small === 0, `${small}곳`);
const tiny = await n.evaluate(() => [...document.querySelectorAll('.dash-seg button, .dash-selects select')].filter((e) => e.getBoundingClientRect().height < 48).length);
check('거르기 단추·고르기 칸 높이 48px 이상', tiny === 0, `${tiny}곳`);

check('화면 오류 없음', errors.length === 0, errors.join(' | '));
await browser.close();
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `실패 ${failed}개` : `모두 통과(${results.length}개)`);
process.exit(failed ? 1 : 0);
