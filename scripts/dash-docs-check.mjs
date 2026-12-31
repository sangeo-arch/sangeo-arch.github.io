// 사무실 화면 2026-12-11 확인(실제 Edge, 가짜 서버) — docs/설계-서류·지난지적·확인표.md §6:
//   ② PC 「지난번 지적」 붙여 넣기 → 저장(두 PC 겹침 409 도) → 휴대폰 「지난번 지적」 → 누르면 그 항목이 붙은 채로 기록 → PC 에 항목이 붙어 보임
//   ③ PC 「받을 서류」 빨리 두 번 눌러도 둘 다 저장 · 목록 고치기
//   ① PC 「서류·사진 올리기」(PDF 쪽 고르기 + JPG) → 항목 붙이기 → 「세움터 순서로 받기」에 현장 사진 뒤로 섞여 나옴 → 받은 파일 이름·원본 PDF 바이트
//   휴지통 되살리기, 사무실 화면 375px 에서 옆으로 넘치지 않음·13px 미만 글자 없음
// 사용: npm run fake-server · npx vite --host 127.0.0.1 --port 5186 --mode fake --strictPort 를 켠 뒤
//       node scripts/dash-docs-check.mjs [앱 주소]          (FAKE_PORT 를 쓰면 세 곳 모두 같은 값)
// 결과: test-output/dash-docs-check/ (result.json, 화면 사진, 받은 파일). 시험 PDF·그림은 이 스크립트가 만든다(실제 서류 X).
import { chromium } from 'playwright-core';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fakeProfile } from './fake-profile.mjs';
import { makeHouse } from './house.mjs';
// 아래에서 올라온 칸을 닫은 바로 뒤에는 그 칸이 넣어 둔 「뒤로」 기록을 걷는 중이다 → 다 걷힌 뒤 새로 고친다(사람은 이렇게 빨리 누르지 않음)
const settle = async (pg) => {
  await pg.waitForFunction(() => !document.querySelector('.sheet-panel') && !history.state?.bottomSheet, null, { timeout: 5000 }).catch(() => {});
  await pg.waitForTimeout(300);
};

const APP = process.argv[2] ?? 'http://127.0.0.1:5186/';
const cfg = fakeProfile();
const FAKE = new URL(cfg.apiUrl).origin;
const USER = process.env.FAKE_USER ?? 'tester';
const PASS = process.env.FAKE_PASS ?? 'fake-password-1234';
const out = resolve('test-output/dash-docs-check');
rmSync(out, { recursive: true, force: true });
mkdirSync(resolve(out, 'downloads'), { recursive: true });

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

/** 글자만 있는 작은 PDF(쪽마다 영어 글자 한 줄 + 테두리) */
function makePdf(texts) {
  const objs = [];
  const n = texts.length;
  const pageIds = texts.map((_, i) => 4 + i * 2);
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${n} >>`;
  objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  texts.forEach((t, i) => {
    const content = `0 0 0 RG 8 w 40 40 515 762 re S BT /F1 40 Tf 72 700 Td (${t}) Tj ET`;
    objs[4 + i * 2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`;
    objs[5 + i * 2] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  });
  let s = '%PDF-1.4\n';
  const offs = [];
  for (let i = 1; i < objs.length; i++) {
    offs[i] = Buffer.byteLength(s, 'latin1');
    s += `${i} 0 obj\n${objs[i]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(s, 'latin1');
  s += `xref\n0 ${objs.length}\n0000000000 65535 f \n${offs
    .slice(1)
    .map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)
    .join('')}trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(s, 'latin1');
}

/** 브라우저 안에서 그림을 그려 파일 고르기 칸에 넣는다(sync-check 와 같은 방식) */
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
        g.fillStyle = s.bg ?? '#fff';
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
/** 브라우저에서 JPG 한 장을 그려 바이트로 */
async function drawJpeg(page, label) {
  const b64 = await page.evaluate(async (label) => {
    const c = document.createElement('canvas');
    c.width = 800;
    c.height = 600;
    const g = c.getContext('2d');
    g.fillStyle = '#dfe9ee';
    g.fillRect(0, 0, 800, 600);
    g.fillStyle = '#173541';
    g.font = 'bold 56px sans-serif';
    g.fillText(label, 60, 300);
    return c.toDataURL('image/jpeg', 0.85).split(',')[1];
  }, label);
  return Buffer.from(b64, 'base64');
}
/** 사무실 화면이 옆으로 넘치는지·13px 미만 글자가 있는지 */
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

console.log('준비 — 휴대폰에서 점검 만들기(도면 1층 + 도면 없는 곳 「옥상」), 서버로 올라감');
const phoneCtx = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
await phoneCtx.addInitScript(netInit);
// 앱 안 카메라가 없는 휴대폰처럼 — 핀을 찍으면 카메라 대신 기록 창이 바로 열린다(카메라 흐름은 fast-capture-check.mjs)
await phoneCtx.addInitScript(() => void delete MediaDevices.prototype.getUserMedia);
const phone = await phoneCtx.newPage();
watch(phone, '휴대폰');
await phone.goto(APP);
await login(phone);
await phone.locator('h1', { hasText: '현장 점검 기록' }).waitFor();
const PID = await makeHouse(phone, '한빛빌딩 지난 지적 확인');
await putFiles(phone, '[data-testid="sheet-input"]', [{ name: '1F.png', type: 'image/png', w: 1000, h: 700, label: 'PLAN 1F' }]);
await phone.getByText('도면 1장을 넣었어요').waitFor();
await phone.getByRole('button', { name: '+ 옥상' }).click();
await phone.getByRole('button', { name: '기록하러 가기' }).click();
await phone.getByRole('button', { name: '핀 놓고 사진 찍기' }).waitFor();
const synced = await until(async () => (await getView(PID))?.project, 30000);
check('휴대폰 점검이 서버에 올라감', !!synced);
const stripBefore = await phone.getByTestId('prior-strip').count();
check('지난번 지적이 없으면 현장 화면에 줄이 안 보임', stripBefore === 0);

console.log('② PC — 지난번 지적 붙여 넣기·저장');
const pcCtx = await browser.newContext({ viewport: { width: 1366, height: 900 }, acceptDownloads: true });
const pc = await pcCtx.newPage();
watch(pc, 'PC');
await pc.goto(`${APP}#/d/${encodeURIComponent(PID)}`);
await login(pc);
await pc.getByRole('heading', { name: '한빛빌딩 지난 지적 확인' }).waitFor({ timeout: 15000 });
await pc.getByRole('tab', { name: '건물 정보·서류' }).click();
const prior = pc.getByTestId('prior-panel');
check('「지난번 지적」 칸이 보임(처음엔 없음)', (await prior.locator('summary').textContent()).includes('없음'));
await prior.locator('summary').click();
await prior.getByTestId('prior-edit').click();
await pc.getByRole('button', { name: '여러 줄 한꺼번에 넣기' }).click();
await pc.getByTestId('prior-paste').fill(['- 3.2.2 정화조 청소 기록 없음', '3.2.9 승강기 정기검사 합격증 확인 필요', '3.5.4 방화문 닫힘 불량(지하 1층)'].join('\n'));
await pc.getByRole('button', { name: '줄로 나누어 넣기' }).click();
const rows = pc.getByTestId('prior-row');
check('붙여 넣은 3줄이 저장 전에 줄로 나뉘어 보임', (await rows.count()) === 3);
const sel0 = await rows.nth(0).locator('select').first().inputValue();
check('줄마다 항목 번호를 골라 둠', sel0 === tag('3.2.2'), sel0);
await pc.screenshot({ path: resolve(out, '1-prior-editor.png') });
// 겹침: 다른 PC 가 그사이 저장(서버에 직접)
const other = await api('PUT', `/p/${PID}/prior`, { items: [{ id: 'other-pc-0001', tags: [], text: '다른 PC가 먼저 적음' }], base: 0 });
check('다른 PC 저장(시험용)', other.status === 200);
await pc.getByTestId('prior-save').click();
check('겹치면 쓴 글은 그대로 두고 「먼저 고쳤어요」 안내 + 지금 저장된 목록', await seen(pc.getByText('다른 PC에서 지난번 지적을 먼저 고쳤어요'), 8000));
check('겹친 뒤에도 쓴 3줄이 그대로', (await rows.count()) === 3 && (await rows.nth(0).locator('input').inputValue()) === '정화조 청소 기록 없음');
check('지금 저장된 목록이 보임', await pc.getByRole('dialog').getByText('다른 PC가 먼저 적음').isVisible());
await pc.getByTestId('prior-save').click();
await pc.getByText(/지난번 지적 3개를 저장했어요/).waitFor({ timeout: 8000 });
const gp = (await api('GET', `/p/${PID}/prior`)).body.prior;
check('두 번째 저장은 이 글로 바뀜(서버 3줄, 항목 번호 그대로)', gp?.items.length === 3 && gp.items[0].tags[0] === tag('3.2.2') && gp.items[2].tags[0] === tag('3.5.4'), JSON.stringify(gp?.items.map((x) => x.tags)));
check('PC 목록에 3줄 · 현장 기록 0개', (await prior.getByTestId('prior-line').count()) === 3 && (await prior.getByTestId('prior-line').first().textContent()).includes('현장 기록 0개'));

console.log('③ PC — 받을 서류');
const chk = pc.getByTestId('check-panel');
await chk.locator('summary').click();
check('처음 목록 10개 · 0개 받음', (await chk.getByTestId('check-count').textContent()).includes('10개 중 0개 받음'));
const boxes = chk.locator('input[type="checkbox"]');
await boxes.nth(0).click();
await boxes.nth(5).click();
await pc.waitForTimeout(1500);
check('빨리 두 번 눌러도 화면 2개 받음', (await chk.getByTestId('check-count').textContent()).includes('10개 중 2개 받음'));
const cv = await until(async () => {
  const v = await getView(PID);
  return v.check && v.check.items.filter((x) => x.got).length === 2 ? v.check : null;
}, 8000);
check('서버에도 둘 다 저장(승강기 검사·정화조 청소, 받은 날 오늘)', !!cv && cv.items[0].got && cv.items[5].got && /^\d{4}-\d{2}-\d{2}$/.test(cv.items[0].date), JSON.stringify(cv?.items.filter((x) => x.got)));
await chk.getByRole('button', { name: '목록 고치기' }).click();
await pc.getByRole('dialog').getByRole('button', { name: '한 줄 더하기' }).click();
await pc.getByRole('dialog').getByLabel('11. 서류 이름').fill('가스 안전점검');
await pc.getByRole('dialog').getByRole('button', { name: '저장' }).click();
await pc.getByText('받을 서류 목록을 고쳤어요.').waitFor();
check('목록 고치기: 11개 중 2개 받음', await seen(chk.getByText('11개 중 2개 받음'), 5000));
await settle(pc);
await pc.reload();
await pc.getByRole('heading', { name: '한빛빌딩 지난 지적 확인' }).waitFor({ timeout: 15000 });
await pc.getByRole('tab', { name: '건물 정보·서류' }).click();
check('새로 고쳐도 11개 중 2개 받음(서버 저장)', (await pc.getByTestId('check-count').textContent()).includes('11개 중 2개 받음'));

console.log('① PC — 서류·사진 올리기');
const pdf = makePdf(['SEPTIC RECEIPT 1', 'SEPTIC RECEIPT 2', 'SEPTIC RECEIPT 3']);
const jpg = await drawJpeg(pc, 'WATER TANK');
await pc.getByRole('tab', { name: '건물 정보·서류' }).click();
let chooser = pc.waitForEvent('filechooser');
await pc.getByTestId('doc-upload').click();
await (await chooser).setFiles([
  { name: '정화조_청소_영수증.pdf', mimeType: 'application/pdf', buffer: pdf },
  { name: '저수조 청소.jpg', mimeType: 'image/jpeg', buffer: jpg },
]);
const news = pc.getByTestId('doc-new');
await news.first().waitFor({ timeout: 20000 });
check('고른 파일 2개가 보임', (await news.count()) === 2);
check('PDF: 3쪽 중 3쪽 · 제목은 파일 이름에서', (await news.nth(0).textContent()).includes('3쪽 중 3쪽') && (await news.nth(0).getByLabel('제목').inputValue()) === '정화조 청소 영수증');
await news.nth(0).locator('.dash-pages .thumb').nth(1).click();
check('2쪽을 빼면 3쪽 중 2쪽', (await news.nth(0).textContent()).includes('3쪽 중 2쪽'));
check('JPG 는 「소유자 제공 사진」이 골라져 있음', (await news.nth(1).getByRole('button', { name: '소유자 제공 사진' }).getAttribute('aria-pressed')) === 'true');
await news.nth(1).getByLabel('제목').fill('저수조 청소 사진');
await pc.screenshot({ path: resolve(out, '2-upload-sheet.png') });
// 올리는 중 파일 하나가 실패(가짜 S3 가 3번째 PUT 에 500) — 다른 파일이 아직 올라가는 중이어도 「올리는 중」 창이 남지 않고,
// 「다시 올리기」로 같은 자료를 이어 올린다(2026-12-11 2차 검토 #1)
let puts = 0;
await pc.route(`${FAKE}/files/**`, async (route) => {
  if (route.request().method() !== 'PUT') return route.continue();
  puts++;
  if (puts === 3) return route.fulfill({ status: 500, body: 'fail' });
  await sleep(400);
  return route.continue();
});
await pc.getByTestId('doc-upload-go').click();
check('올리다 실패하면 이유와 「다시 올리기」', await seen(pc.getByRole('button', { name: '다시 올리기' }), 20000));
await pc.waitForTimeout(2500);
check('실패한 뒤 「올리는 중」 창이 다시 뜨거나 남지 않음', (await pc.locator('.dialog .progress').count()) === 0, `PUT ${puts}번`);
await pc.unroute(`${FAKE}/files/**`);
await pc.getByRole('button', { name: '다시 올리기' }).click();
await pc.getByText(/자료 2개를 올렸어요/).waitFor({ timeout: 30000 });
check('올리면 「사진에 항목 붙이기」로 옮겨 감', (await pc.getByRole('tab', { name: '사진에 항목 붙이기' }).getAttribute('aria-selected')) === 'true');
check('올린 뒤 새 쪽 3장이 골라져 「항목 붙이기」 줄이 뜸', await seen(pc.locator('.bottombar .hint', { hasText: '3장 골랐어요' }), 5000));
const docs = pc.getByTestId('dash-doc');
check('「사무실에서 올린 자료」에 2개', (await docs.count()) === 2);
// JPG 쪽은 고른 것에서 빼고 PDF 쪽 2장에 3.2.2
await docs.nth(1).getByTestId('dash-page').first().locator('.thumb').click();
await pc.locator('.bottombar').getByRole('button', { name: '항목 붙이기' }).click();
await pc.getByRole('dialog').getByRole('button', { name: new RegExp(`^${tag('3.2.2').replace(/\./g, '\\.')}`) }).click();
await pc.getByText(`2장에 「${tag('3.2.2')}」을 붙였어요.`).waitFor();
await docs.nth(1).getByTestId('dash-page').first().locator('.thumb').click();
await pc.locator('.bottombar').getByRole('button', { name: '항목 붙이기' }).click();
await pc.getByRole('dialog').getByRole('button', { name: new RegExp(`^${tag('3.2.1').replace(/\./g, '\\.')}`) }).click();
await pc.getByText(`1장에 「${tag('3.2.1')}」을 붙였어요.`).waitFor();
const v1 = await getView(PID);
const pdfDoc = v1.docs.find((d) => d.title === '정화조 청소 영수증');
const jpgDoc = v1.docs.find((d) => d.title === '저수조 청소 사진');
check('서버: PDF 자료 2쪽·원본 올라감, 쪽마다 3.2.2', pdfDoc?.pages.length === 2 && pdfDoc.fileUp && pdfDoc.pages.every((p) => p.uploaded && p.thumbUp && p.tags.includes(tag('3.2.2'))), JSON.stringify(pdfDoc?.pages.map((p) => [p.uploaded, p.thumbUp, p.tags])));
check('서버: JPG 는 원본 그대로 한 쪽(바이트 같음 — 해시)·소유자 제공·3.2.1', jpgDoc?.method === 'owner' && jpgDoc.pages.length === 1 && jpgDoc.pages[0].sha256 === sha(jpg) && !jpgDoc.file && jpgDoc.pages[0].tags[0] === tag('3.2.1'));
check('현장 사진 수에는 안 듦', v1.counts.photos === 0, JSON.stringify(v1.counts));
check('쪽 그림이 화면에 보임(작은 그림)', await seen(docs.nth(0).locator('img'), 8000));
// 원본 PDF 받기 → 바이트 같음
let dl = pc.waitForEvent('download');
await docs.nth(0).getByRole('button', { name: '원본 PDF 받기' }).click();
const d1 = await dl;
const pdfSaved = resolve(out, 'downloads', d1.suggestedFilename());
await d1.saveAs(pdfSaved);
check('원본 PDF 받기: 이름·바이트 같음', d1.suggestedFilename() === '정화조_청소_영수증.pdf' && readFileSync(pdfSaved).equals(pdf), d1.suggestedFilename());
// 같은 파일을 또 고르면 알림
await pc.getByRole('tab', { name: '건물 정보·서류' }).click();
chooser = pc.waitForEvent('filechooser');
await pc.getByTestId('doc-upload').click();
await (await chooser).setFiles([{ name: '정화조_청소_영수증.pdf', mimeType: 'application/pdf', buffer: pdf }]);
check('같은 PDF 를 또 고르면 「이미 올린 파일이에요」', await seen(pc.getByText(/이미 올린 파일이에요\(「정화조 청소 영수증」\)/), 15000));
await pc.getByRole('dialog').getByRole('button', { name: '그만두기' }).click();
await pc.screenshot({ path: resolve(out, '3-docs.png'), fullPage: true });

console.log('② 휴대폰 — 「지난번 지적」 → 그 항목이 붙은 채로 기록');
// 현장 화면은 30초 안에 물었으면 다시 묻지 않는다 → 화면을 다시 열며 기다림
const stripOk = await until(async () => {
  await phone.evaluate((h) => (location.hash = h), '#/');
  await phone.locator('h1', { hasText: '현장 점검 기록' }).waitFor();
  await phone.evaluate((h) => (location.hash = h), `#/p/${PID}`);
  return seen(phone.getByTestId('prior-strip'), 4000);
}, 60000, 1000);
check('휴대폰 현장 화면에 「지난번 지적 3개 보기」', stripOk && (await phone.getByTestId('prior-strip').textContent()).includes('3개'));
await phone.screenshot({ path: resolve(out, '4-phone-strip.png') });
await phone.getByTestId('prior-strip').click();
const pItems = phone.getByTestId('prior-item');
check('목록에 3줄', (await pItems.count()) === 3);
await pItems.nth(0).click();
check('고른 지적이 위에 보이고 도면에서 자리를 고르라고 함', (await seen(phone.getByTestId('prior-pending'), 3000)) && (await phone.getByText('지난번 지적이 있는 곳을 도면에서 누르세요').first().isVisible()));
// 층을 바꿨다 돌아와도 이어짐
await phone.getByRole('tab', { name: /옥상/ }).click();
check('도면 없는 곳으로 가면 「여기에 기록 더하기」', await seen(phone.getByRole('button', { name: '여기에 기록 더하기' }), 3000));
await phone.getByRole('tab', { name: /1F|1층/ }).click();
const box = await phone.locator('.plan').boundingBox();
await phone.touchscreen.tap(box.x + box.width * 0.4, box.y + box.height * 0.5);
check('기록 위에 「지난번 지적 3.2.2 · 정화조 청소 기록 없음」', await seen(phone.getByTestId('prior-banner').filter({ hasText: '3.2.2 · 정화조 청소 기록 없음' }), 5000));
check('현장에서 항목을 고르는 칸은 없음(항목은 따라옴)', (await phone.getByText('세움터 항목').count()) === 0);
await putFiles(phone, '[data-testid="album-input"]', [{ name: 'IMG_0001.jpg', type: 'image/jpeg', w: 640, h: 480, label: 'SEPTIC' }]);
await phone.getByText('사진 1장 저장됨').waitFor({ timeout: 20000 });
await phone.screenshot({ path: resolve(out, '5-phone-record.png') });
await phone.locator('.sheet-head').getByRole('button', { name: '닫기' }).click();
// 도면 없는 곳: 3.2.9
await phone.getByRole('tab', { name: /옥상/ }).click();
await phone.getByTestId('prior-strip').click();
await phone.getByTestId('prior-item').nth(1).click();
await phone.getByRole('button', { name: '여기에 기록 더하기' }).click();
check('도면 없는 곳에서도 그 지적으로 기록 시작', await seen(phone.getByTestId('prior-banner').filter({ hasText: '3.2.9' }), 5000));
await putFiles(phone, '[data-testid="album-input"]', [{ name: 'IMG_0002.jpg', type: 'image/jpeg', w: 640, h: 480, label: 'ELEVATOR' }]);
await phone.getByText('사진 1장 저장됨').waitFor({ timeout: 20000 });
await phone.locator('.sheet-head').getByRole('button', { name: '닫기', exact: true }).click();
const v2 = await until(async () => {
  const v = await getView(PID);
  return v.pins.filter((p) => p.prior).length === 2 && v.photos.length === 2 && v.photos.every((p) => p.uploaded) ? v : null;
}, 60000, 1000);
check('휴대폰 기록 2개가 지난번 지적을 달고 서버에 올라감(사진도)', !!v2, v2 ? '' : JSON.stringify((await getView(PID)).pins.map((p) => p.prior)));
if (v2) {
  const byPrior = Object.fromEntries(v2.pins.map((p) => [p.prior?.tags[0], p.id]));
  const tagsOfPin = (pinId) => v2.photos.find((ph) => ph.pinId === pinId)?.tags ?? [];
  check('그 기록 사진에 항목이 저절로 붙음(3.2.2 / 3.2.9)', tagsOfPin(byPrior[tag('3.2.2')]).includes(tag('3.2.2')) && tagsOfPin(byPrior[tag('3.2.9')]).includes(tag('3.2.9')));
}
// 올린 뒤 인터넷이 없어도 지난번 지적이 그대로 보임(받아 둔 것)
await phoneCtx.setOffline(true);
await phone.evaluate((h) => (location.hash = h), '#/');
await phone.locator('h1', { hasText: '현장 점검 기록' }).waitFor();
await phone.evaluate((h) => (location.hash = h), `#/p/${PID}`);
check('인터넷이 끊겨도 「지난번 지적」이 보임(올리기 뒤에도 지워지지 않음)', await seen(phone.getByTestId('prior-strip'), 5000));
await phoneCtx.setOffline(false);

console.log('PC — 휴대폰 기록이 지난번 지적과 함께 보임, 세움터 순서');
await settle(pc);
await pc.reload();
await pc.getByRole('heading', { name: '한빛빌딩 지난 지적 확인' }).waitFor({ timeout: 15000 });
await pc.getByRole('tab', { name: '사진에 항목 붙이기' }).click();
await pc.getByTestId('pin-prior').first().waitFor({ timeout: 8000 });
check('기록마다 「지난번 지적」 줄이 보임', (await pc.getByTestId('pin-prior').count()) === 2);
await pc.getByRole('tab', { name: '건물 정보·서류' }).click();
await pc.getByTestId('prior-panel').locator('summary').click();
check('지난번 지적 목록에 「현장 기록 1개」', (await pc.getByTestId('prior-line').first().textContent()).includes('현장 기록 1개'));
await pc.getByRole('tab', { name: '세움터 순서로 받기' }).click();
const sec322 = pc.getByTestId('order-item').filter({ hasText: tag('3.2.2') });
await sec322.waitFor({ timeout: 8000 });
const kinds = await sec322.locator('li').evaluateAll((els) => els.map((e) => e.dataset.testid));
check('3.2.2: 현장 사진 먼저, 그다음 올린 서류 2쪽', JSON.stringify(kinds) === JSON.stringify(['order-photo', 'order-page', 'order-page']), JSON.stringify(kinds));
const caps = await sec322.locator('.dash-caption').allTextContents();
check('서류 설명은 제목만 「정화조 청소 영수증」', caps[1] === '정화조 청소 영수증' && caps[2] === '정화조 청소 영수증', JSON.stringify(caps));
const cap321 = await pc.getByTestId('order-item').filter({ hasText: tag('3.2.1') }).locator('.dash-caption').allTextContents();
check('소유자 제공 사진 설명에 (건축물소유자제공자료)', cap321[0] === '저수조 청소 사진 현황(건축물소유자제공자료)', JSON.stringify(cap321));
const names = [];
pc.on('download', (d) => names.push(d.suggestedFilename()));
await sec322.getByRole('button', { name: '사진 받기' }).click();
await pc.getByText(/사진 3장을 받았어요/).waitFor({ timeout: 15000 });
await pc.waitForTimeout(500);
check('받은 파일 이름: 현장 사진 -1, 서류 -2·-3', names.length === 3 && names[1] === `3.2.2 정화조 청소 영수증 -2.jpg` && names[2] === `3.2.2 정화조 청소 영수증 -3.jpg` && names[0].endsWith('-1.jpg'), JSON.stringify(names));
await pc.screenshot({ path: resolve(out, '6-order.png'), fullPage: true });

console.log('PC — 지난번 지적 항목 빼기 · 자료 휴지통');
await pc.getByRole('tab', { name: '사진에 항목 붙이기' }).click();
const priorPin = pc.getByTestId('dash-pin').filter({ has: pc.getByTestId('pin-prior').filter({ hasText: '3.2.2' }) });
await priorPin.getByRole('button', { name: '이 기록 사진에서 항목 빼기' }).click();
await pc.getByRole('button', { name: '항목 빼기', exact: true }).click();
await pc.getByText('항목을 뺐어요.').waitFor();
const v3 = await getView(PID);
const pin322 = v3.pins.find((p) => p.prior?.tags[0] === tag('3.2.2'));
check('그 기록 사진에서만 3.2.2 가 빠짐(기록의 지난번 지적은 남음)', v3.photos.find((p) => p.pinId === pin322.id).tags.length === 0 && !!pin322.prior);
await docs.nth(1).getByRole('button', { name: '이 자료 지우기' }).click();
await pc.getByRole('button', { name: '휴지통으로' }).click();
await pc.getByText('휴지통으로 옮겼어요.').waitFor();
check('지운 자료가 휴지통에', await seen(pc.getByTestId('trash-doc'), 8000));
await pc.getByTestId('trash-doc').getByRole('button', { name: '되살리기' }).click();
await pc.getByText('되살렸어요.').waitFor();
check('되살리면 다시 2개', await until(async () => (await pc.getByTestId('dash-doc').count()) === 2, 8000));

await pc.getByRole('tab', { name: '건물 정보·서류' }).click();
await pc.getByTestId('docs-open').click();
check('「건물 정보·서류」 탭의 「올린 자료 2개 보기」 → 그 자료로', (await seen(pc.getByTestId('dash-doc').first(), 5000)) && (await pc.getByRole('tab', { name: '사진에 항목 붙이기' }).getAttribute('aria-selected')) === 'true');

console.log('사무실 화면 375px(휴대폰)');
await pc.setViewportSize({ width: 375, height: 812 });
await settle(pc);
await pc.reload();
await pc.getByRole('heading', { name: '한빛빌딩 지난 지적 확인' }).waitFor({ timeout: 15000 });
await pc.getByRole('tab', { name: '건물 정보·서류' }).click();
await pc.getByTestId('prior-panel').locator('summary').click();
await pc.getByTestId('check-panel').locator('summary').click();
let lp = await layoutProblems(pc, '.dash');
check('375px: 점검 화면이 옆으로 안 넘침', lp.over <= 0 && lp.wide.length === 0, JSON.stringify(lp));
check('375px: 13px 미만 글자 없음', lp.small.length === 0, JSON.stringify(lp.small));
await pc.screenshot({ path: resolve(out, '7-mobile.png'), fullPage: true });
await pc.getByRole('tab', { name: '건물 정보·서류' }).click();
chooser = pc.waitForEvent('filechooser');
await pc.getByTestId('doc-upload').click();
await (await chooser).setFiles([{ name: '승강기_합격증.pdf', mimeType: 'application/pdf', buffer: makePdf(['ELEVATOR OK']) }]);
await pc.getByTestId('doc-new').first().waitFor({ timeout: 15000 });
lp = await layoutProblems(pc, '.sheet-panel');
check('375px: 올리기 창이 옆으로 안 넘침·13px 미만 없음', lp.over <= 0 && lp.wide.length === 0 && lp.small.length === 0, JSON.stringify(lp));
await pc.screenshot({ path: resolve(out, '8-mobile-upload.png') });
await pc.getByRole('dialog').getByRole('button', { name: '그만두기' }).click();
await pc.getByTestId('prior-edit').click();
lp = await layoutProblems(pc, '.sheet-panel');
check('375px: 지난번 지적 고치기 창이 옆으로 안 넘침·13px 미만 없음', lp.over <= 0 && lp.wide.length === 0 && lp.small.length === 0, JSON.stringify(lp));
await pc.screenshot({ path: resolve(out, '9-mobile-prior.png') });
const phoneLp = await layoutProblems(phone, '.field-screen');
check('휴대폰 현장 화면(지난번 지적 줄)도 옆으로 안 넘침·13px 미만 없음', phoneLp.over <= 0 && phoneLp.small.length === 0, JSON.stringify(phoneLp));

// 일부러 만든 것은 뺀다: 두 PC 겹침 시험의 409 한 번, 올리기 실패 시험의 500 한 번, 인터넷 끊김 시험의 연결 실패
const unexpected = errors.filter((e) => !/status of 409 \(Conflict\)|status of 500 \(Internal Server Error\)|ERR_INTERNET_DISCONNECTED/.test(e));
const conflicts = errors.filter((e) => /status of 409/.test(e)).length;
const fails = errors.filter((e) => /status of 500/.test(e)).length;
check('브라우저 오류 없음(일부러 만든 409·500 한 번씩·끊김 빼고)', unexpected.length === 0 && conflicts <= 1 && fails <= 1, [...unexpected.slice(0, 5), `409 ${conflicts}번`, `500 ${fails}번`].join(' | '));
await browser.close();
writeFileSync(resolve(out, 'result.json'), JSON.stringify(results, null, 2));
const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} 통과`);
process.exit(bad.length ? 1 : 0);
