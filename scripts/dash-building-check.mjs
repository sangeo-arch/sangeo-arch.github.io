// 사무실 화면 2026-12-09 추가분 확인(실제 Edge, 가짜 서버):
//   ① 건축물대장 올리기 → 칸 자동 채움 → 저장 → 목록에 주소·주소로 찾기 → 건축물대장 받기(바이트 같음)
//   ② 사진 지우기·기록 지우기 → 휴지통 → 되살리기
//   ③ 점검 지우기 → 목록에서 빠짐 → 휴지통에서 되살리기
// 사용: npm run fake-server · (vite --port 5186 --mode fake) 를 켠 뒤
//       LEDGER_PDF=<글자 있는 건축물대장 PDF> node scripts/dash-building-check.mjs [앱 주소]
//   LEDGER_PDF 를 안 주면 「사진 파일 → 직접 적기」 길만 확인한다(고객 PDF 는 저장소에 넣지 않는다).
import { chromium } from 'playwright-core';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { fakeProfile } from './fake-profile.mjs';

const APP = process.argv[2] ?? 'http://127.0.0.1:5186/';
const cfg = fakeProfile();
const FAKE = new URL(cfg.apiUrl).origin;
const USER = process.env.FAKE_USER ?? 'tester';
const PASS = process.env.FAKE_PASS ?? 'fake-password-1234';
const PDF = process.env.LEDGER_PDF;
const out = resolve('test-output/dash-building-check');
rmSync(out, { recursive: true, force: true });
mkdirSync(resolve(out, 'downloads'), { recursive: true });

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(ok ? '  통과' : '  실패', name, detail === '' ? '' : `— ${detail}`);
};
const T = (path) => fetch(`${FAKE}/__test/${path}`, { method: 'POST', headers: { 'x-fake-test': '1' } }).then((r) => r.json());
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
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
  const j = await r.json();
  if (!r.ok) throw new Error(`${method} ${path} ${r.status} ${JSON.stringify(j)}`);
  return j;
}

// 시험 점검(지어낸 건물): 1층 기록 2개, 사진 3장
await T('reset');
const PID = `proj-${randomUUID()}`;
const SHEET = `sheet-${randomUUID()}`;
const PIN1 = `pin-${randomUUID()}`;
const PIN2 = `pin-${randomUUID()}`;
const photos = [1, 2, 3].map((i) => ({ id: `photo-${randomUUID()}`, pinId: i < 3 ? PIN1 : PIN2, bytes: Buffer.from(`사진 ${i} ${'x'.repeat(200)}`) }));
const now = Date.now();
const project = { id: PID, name: '한빛빌딩', date: '2026-12-09', createdAt: now, updatedAt: now, metaUpdatedAt: now };
await api('PUT', `/p/${PID}/field`, {
  project,
  sheets: [{ id: SHEET, name: '1층', order: 0, kind: 'noplan', mime: '', width: 0, height: 0, createdAt: now, updatedAt: now }],
  pins: [
    { id: PIN1, sheetId: SHEET, number: 1, x: 0.5, y: 0.5, location: '로비', parts: ['벽', '천정'], memo: '균열', createdAt: now, updatedAt: now },
    { id: PIN2, sheetId: SHEET, number: 2, x: 0.5, y: 0.5, location: '계단실', memo: '', createdAt: now, updatedAt: now },
  ],
  photos: photos.map((p) => ({
    id: p.id,
    pinId: p.pinId,
    mime: 'image/jpeg',
    origName: 'IMG.jpg',
    size: p.bytes.length,
    takenAt: now,
    createdAt: now,
    updatedAt: now,
  })),
  audios: [],
  tombstones: [],
  files: photos.map((p) => ({ kind: 'photo', id: p.id, size: p.bytes.length, mime: 'image/jpeg', sha256: sha(p.bytes) })),
});

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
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
await page.getByTestId('dash-row').first().click();
await page.getByRole('tab', { name: '사진에 항목 붙이기' }).click();
await page.getByTestId('dash-pin').first().waitFor({ timeout: 8000 });
check('부위가 기록 제목에 보임', await page.getByText('기록 1 · 로비 (벽·천정)').isVisible());
await page.getByRole('tab', { name: '건물 정보·서류' }).click();
await page.getByRole('heading', { name: '건물 정보' }).waitFor();

// ① 건축물대장
const chooser = page.waitForEvent('filechooser');
await page.getByRole('button', { name: '건축물대장 올리기' }).click();
const fc = await chooser;
const pdfBytes = PDF ? readFileSync(PDF) : null;
if (pdfBytes) await fc.setFiles({ name: '건축물대장.pdf', mimeType: 'application/pdf', buffer: pdfBytes });
else await fc.setFiles({ name: '건축물대장.png', mimeType: 'image/png', buffer: Buffer.from('89504e470d0a1a0a', 'hex') });
await page.getByRole('dialog').getByRole('heading', { name: '건물 정보' }).waitFor({ timeout: 20000 });
const note = await page.getByRole('dialog').locator('.small, .notice').first().textContent();
check(PDF ? 'PDF에서 칸을 읽었다고 알림' : '사진 파일은 직접 적으라고 알림', PDF ? /칸을 읽었어요/.test(note) : /직접 적어/.test(note), note);
const road = page.getByRole('dialog').getByLabel('도로명주소');
if (PDF) check('도로명주소 자동 채움', (await road.inputValue()).length > 5, await road.inputValue());
else await road.fill('서울특별시 중구 예시로 1');
await page
  .getByRole('dialog')
  .getByLabel(/사용승인일/)
  .fill(
    PDF
      ? await page
          .getByRole('dialog')
          .getByLabel(/사용승인일/)
          .inputValue()
      : '1996.07.26',
  );
await page.screenshot({ path: resolve(out, '1-editor.png') });
await page.getByRole('button', { name: '저장', exact: true }).click();
await page.getByText(/건축물대장을 저장했어요/).waitFor({ timeout: 15000 });
await page.getByRole('button', { name: '건축물대장 받기' }).waitFor({ timeout: 10000 });
const roadValue = PDF ? await (async () => (await api('GET', `/p/${PID}`)).view.project.building.roadAddress)() : '서울특별시 중구 예시로 1';
check('건물 정보가 화면에 보임', await page.locator('.dash-dl').getByText(roadValue).isVisible(), roadValue);
const dl = page.waitForEvent('download');
await page.getByRole('button', { name: '건축물대장 받기' }).click();
const d = await dl;
const saved = resolve(out, 'downloads', d.suggestedFilename());
await d.saveAs(saved);
const back = readFileSync(saved);
check('받은 건축물대장이 올린 파일과 바이트까지 같음', pdfBytes ? back.equals(pdfBytes) : back.length === 8, `${back.length}바이트`);
await page.screenshot({ path: resolve(out, '2-building.png'), fullPage: true });

// ② 사진·기록 지우기 → 휴지통 → 되살리기
await page.getByRole('tab', { name: '사진에 항목 붙이기' }).click();
check('사진 옆에는 「지우기」가 없음(고른 뒤 아래에서)', (await page.locator('[data-testid="dash-pin"]').getByRole('button', { name: /지우기/ }).count()) === 0);
await page.getByTestId('dash-photo').first().locator('.thumb').click();
await page.getByTestId('trash-selected').click();
await page.getByRole('button', { name: '휴지통으로' }).click();
await page.getByText(/사진 1장을 휴지통으로 옮겼어요/).waitFor();
await page.waitForFunction(() => document.querySelectorAll('[data-testid="dash-photo"]').length === 2, null, { timeout: 10000 });
check('사진 지우기 → 화면에서 빠짐', (await page.getByTestId('dash-photo').count()) === 2);
const lastPin = page.getByTestId('dash-pin').last();
for (const t of await lastPin.locator('.dash-photo .thumb').all()) await t.click();
await lastPin.getByRole('button', { name: /지우기 \(사진/ }).click();
await page.getByRole('button', { name: '휴지통으로' }).click();
await page.waitForFunction(() => document.querySelectorAll('[data-testid="dash-pin"]').length === 1, null, { timeout: 10000 });
check('기록 지우기 → 화면에서 빠짐', (await page.getByTestId('dash-pin').count()) === 1);
check('휴지통에 기록·사진이 보임', (await page.locator('.dash-trash-row').count()) === 2);
await page.screenshot({ path: resolve(out, '3-trash.png'), fullPage: true });
await page.locator('.dash-trash-row').first().getByRole('button', { name: '되살리기' }).click();
await page.waitForFunction(() => document.querySelectorAll('[data-testid="dash-pin"]').length === 2, null, { timeout: 10000 });
check('기록 되살리기', (await page.getByTestId('dash-pin').count()) === 2);
await page.locator('.dash-trash-row').first().getByRole('button', { name: '되살리기' }).click();
await page.waitForFunction(() => document.querySelectorAll('[data-testid="dash-photo"]').length === 3, null, { timeout: 10000 });
check('사진 되살리기', (await page.getByTestId('dash-photo').count()) === 3);

// ③ 점검 지우기 → 휴지통 → 되살리기, 목록 주소·주소로 찾기
check('사진 보는 탭에는 「이 점검 지우기」가 없음', (await page.getByRole('button', { name: '이 점검 지우기' }).count()) === 0);
await page.getByRole('tab', { name: '건물 정보·서류' }).click();
await page.getByRole('button', { name: '이 점검 지우기' }).click();
await page.getByRole('button', { name: '휴지통으로' }).click();
await page.getByRole('heading', { name: '점검 목록' }).waitFor();
await page.waitForTimeout(500);
check('점검 지우기 → 목록에서 빠짐', (await page.getByTestId('dash-row').count()) === 0);
await page.getByRole('button', { name: '휴지통', exact: true }).click();
await page.locator('.dash-trash-row').first().waitFor();
await page.screenshot({ path: resolve(out, '4-list-trash.png'), fullPage: true });
await page.locator('.dash-trash-row').first().getByRole('button', { name: '되살리기' }).click();
await page.getByTestId('dash-row').first().waitFor({ timeout: 10000 });
check('점검 되살리기 → 목록에 돌아옴', (await page.getByTestId('dash-row').count()) === 1);
check('목록에 주소가 보임', await page.getByTestId('dash-row').first().getByText(roadValue.replace(/^서울특별시/, '서울')).isVisible());
const word = roadValue.split(' ').at(-2) ?? roadValue;
await page.getByLabel('건물 이름·주소로 찾기').fill(word);
check('주소로 찾기', (await page.getByTestId('dash-row').count()) === 1, word);
await page.getByLabel('건물 이름·주소로 찾기').fill('없는주소');
check('없는 주소는 안 나옴', (await page.getByTestId('dash-row').count()) === 0);
await page.screenshot({ path: resolve(out, '5-list.png'), fullPage: true });

check('화면 오류 없음', errors.length === 0, errors.join(' | '));
await browser.close();
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `실패 ${failed}개` : `모두 통과(${results.length}개)`);
process.exit(failed ? 1 : 0);
