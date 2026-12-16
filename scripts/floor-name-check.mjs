// 도면에서 층 이름 읽기(2026-12-16) 확인: 진짜 Edge 로
//   ① 글자가 든 PDF 는 바로, 그림만 있는 PDF 는 읽어서 층 이름을 채우고 순서대로 놓는지
//   ② 제목이 없는 쪽은 짐작하지 않고 「층 이름을 못 읽었어요」 ③ 이름을 적고 나가면 제자리로
//   ④ 있던 층과 함께 순서를 맞추고, 같은 이름은 「1층 (2)」 ⑤ 「그만 읽기」, 읽는 도중 앱이 꺼져도 도면은 남음 ⑥ 부품을 못 받아도(인터넷 없음) 도면은 들어감
//   ⑦ 도면이 바깥 주소로 나가지 않는지
// 사용: npm run dev (다른 창, 5180) → node scripts/floor-name-check.mjs [주소] [그림 폴더] [내 PDF]
//   [내 PDF] 를 주면 그 파일을 넣고 읽은 층 이름과 걸린 시간을 보여 준다(파일은 저장소에 넣지 않는다).
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

const url = process.argv[2] ?? 'http://127.0.0.1:5180/';
const shots = process.argv[3] ?? 'test-output';
const mine = process.argv[4];
mkdirSync(shots, { recursive: true });
const browser = await chromium.launch({ channel: 'msedge', headless: true });

/** 시험용 도면: 그림만 있는 쪽(scan) 또는 글자가 든 쪽. 브라우저로 PDF 를 찍어 만든다 */
async function makePdf(titles, scan) {
  const p = await (await browser.newContext()).newPage();
  const draw = (t) =>
    `<section><svg viewBox="0 0 1130 790" width="1130" height="790" style="background:#fff" font-family="Malgun Gothic">` +
    `<g fill="none" stroke="#111" stroke-width="2"><rect x="30" y="30" width="1070" height="730"/><rect x="180" y="100" width="640" height="470"/><path d="M180 300H500V570M620 100V330H820M950 30V760M950 520H1100"/></g>` +
    `<g font-size="13" fill="#111"><text x="250" y="200">사무실</text><text x="660" y="220">화장실</text><text x="560" y="450">5층에 한함</text><text x="380" y="90">25,000</text></g>` +
    (t ? `<text x="380" y="690" font-size="24" font-weight="700">${t}   평면도</text><text x="470" y="715" font-size="12">축척 : 1/100</text><text x="965" y="560" font-size="13">${t} 평면도</text>` : '') +
    `</svg></section>`;
  const page = (b) => `<style>@page{size:1130px 790px;margin:0}body{margin:0}section{page-break-after:always;height:790px;overflow:hidden}img{width:1130px;display:block}</style>${b}`;
  let body = titles.map(draw).join('');
  if (scan) {
    const imgs = [];
    await p.setViewportSize({ width: 1130, height: 790 });
    for (const t of titles) {
      await p.setContent(page(draw(t)));
      imgs.push((await p.screenshot({ type: 'jpeg', quality: 70 })).toString('base64'));
    }
    body = imgs.map((b) => `<section><img src="data:image/jpeg;base64,${b}"></section>`).join('');
  }
  await p.setContent(page(body));
  const pdf = await p.pdf({ width: '1130px', height: '790px', printBackground: true, pageRanges: `1-${titles.length}` });
  await p.context().close();
  return pdf;
}

const ctx = await browser.newContext({ viewport: { width: 375, height: 740 }, serviceWorkers: 'block' });
const page = await ctx.newPage();
page.setDefaultTimeout(120000);
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
const outside = [];
page.on('request', (r) => {
  if (!r.url().startsWith(new URL(url).origin) && !/^(blob|data):/.test(r.url())) outside.push(r.url());
});
let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) pass += 1;
  else fail += 1;
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${cond ? '' : ` — ${extra}`}`);
};
await page.goto(url);
const start = async () => {
  const pid = await page.evaluate(async () => (await (await import('/src/lib/db.ts')).createProject('한빛빌딩', '2026-12-16')).id);
  await page.goto(`${url}#/p/${pid}/sheets`);
  await page.getByText('도면 파일 고르기').waitFor();
  return pid;
};
const names = (pid) => page.evaluate(async (id) => (await (await import('/src/lib/db.ts')).loadProjectData(id)).sheets.sort((a, b) => a.order - b.order).map((s) => s.name), pid);
const put = async (name, buffer, mimeType = 'application/pdf') => {
  // 앞 시험의 알림이 남아 있으면 그것을 보고 넘어가지 않게
  await page.locator('.toast').first().waitFor({ state: 'detached' });
  const t0 = Date.now();
  await page.getByTestId('sheet-input').setInputFiles({ name, mimeType, buffer });
  await page.locator('.toast').filter({ hasText: /넣었어요/ }).waitFor();
  return Date.now() - t0;
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

if (mine) {
  const { readFileSync } = await import('node:fs');
  const pid = await start();
  const ms = await put('도면.pdf', readFileSync(mine));
  console.log(`내 PDF: ${(ms / 1000).toFixed(1)}초`, await names(pid));
  await page.screenshot({ path: `${shots}/floor-mine.png`, fullPage: true });
}

{
  const pid = await start();
  // 「내 PDF」를 먼저 읽었으면 그때 받은 부품은 세지 않는다
  await page.evaluate(() => performance.clearResourceTimings());
  await put('지하1층~옥상 도면.pdf', await makePdf(['2층', '지하1층', '옥탑층', '1층'], false));
  let n = await names(pid);
  ok('① 글자가 든 PDF: 쪽마다 층 이름, 지하부터 순서대로', same(n, ['지하1층', '1층', '2층', '옥탑층']), n.join());
  ok('① 글자가 든 PDF 는 읽는 부품을 받지 않음', !(await page.evaluate(() => performance.getEntriesByType('resource').some((r) => r.name.includes('/ocr/')))));
}
const scan = await makePdf(['기준층(4층)', '3층', '', '지하2층', '1층'], true);
let pid = await start();
{
  const ms = await put('현장도면.pdf', scan);
  const n = await names(pid);
  console.log(`   스캔 5쪽 ${(ms / 1000).toFixed(1)}초`);
  ok('① 그림만 있는 PDF: 제목을 읽어 층 이름', same(n, ['지하2층', '1층', '3층', '4층', '현장도면 3쪽']), n.join());
  ok('② 제목이 없는 쪽은 「층 이름을 못 읽었어요」 하나만', (await page.getByTestId('check-name').count()) === 1 && (await page.getByTestId('check-names').textContent()).includes('1장'));
  await page.screenshot({ path: `${shots}/floor-1-read.png`, fullPage: true });
}
{
  const box = page.locator('input.check-name');
  await box.fill('2층');
  await box.blur();
  await page.getByTestId('check-name').waitFor({ state: 'detached' });
  ok('③ 이름을 적으면 빨간 표시가 사라짐', (await page.getByTestId('check-names').count()) === 0);
  await page.getByText('기록하러 가기').click();
  await page.getByTestId('capture-start').waitFor();
  const n = await names(pid);
  ok('③ 나가면 제자리로', same(n, ['지하2층', '1층', '2층', '3층', '4층']), n.join());
}
{
  await page.goto(`${url}#/p/${pid}/sheets`);
  await page.getByRole('button', { name: '+ 외부', exact: true }).click();
  await page.waitForTimeout(300);
  await put('추가.pdf', await makePdf(['지하1층', '1층'], true));
  let n = await names(pid);
  ok('④ 있던 층과 함께 순서 맞추고, 겹치는 이름은 「1층 (2)」', same(n, ['지하2층', '지하1층', '1층', '1층 (2)', '2층', '3층', '4층', '외부']), n.join());
  await page.getByRole('button', { name: '4층 위로' }).click();
  await page.waitForTimeout(300);
  await put('6F.png', await page.screenshot(), 'image/png');
  n = await names(pid);
  ok('④ 사람이 순서를 바꿨으면 뒤에 붙임, 파일 이름에 층이 있으면 그대로', same(n, ['지하2층', '지하1층', '1층', '1층 (2)', '2층', '4층', '3층', '외부', '6층']), n.join());
}
{
  pid = await start();
  await page.locator('.toast').first().waitFor({ state: 'detached' });
  await page.getByTestId('sheet-input').setInputFiles({ name: '현장도면.pdf', mimeType: 'application/pdf', buffer: scan });
  await page.getByText('도면에서 층 이름 읽는 중').waitFor();
  await page.screenshot({ path: `${shots}/floor-2-reading.png` });
  await page.getByRole('button', { name: '그만 읽기' }).click();
  await page.locator('.toast').filter({ hasText: /5장을 넣었어요/ }).waitFor({ timeout: 5000 });
  ok('⑤ 「그만 읽기」: 바로 끝나고 나머지는 사람이 적게', (await page.getByTestId('check-name').count()) >= 1 && (await names(pid)).length === 5);
  pid = await start();
  await page.locator('.toast').first().waitFor({ state: 'detached' });
  await page.getByTestId('sheet-input').setInputFiles({ name: '현장도면.pdf', mimeType: 'application/pdf', buffer: scan });
  await page.getByText('도면에서 층 이름 읽는 중').waitFor();
  await page.reload();
  await page.getByTestId('sheet-row').first().waitFor();
  const left = await names(pid);
  ok('⑤ 읽는 도중 앱이 꺼져도 도면 5장이 남고 이름을 적으라고 나옴', left.length === 5 && (await page.getByTestId('check-name').count()) === 5, left.join());
}
{
  await ctx.route('**/ocr/**', (r) => r.abort());
  await page.goto('about:blank');
  await page.goto(url);
  pid = await start();
  const ms = await put('현장도면.pdf', scan);
  const n = await names(pid);
  ok('⑥ 부품을 못 받아도 도면은 들어감', n.length === 5 && n.every((x) => /쪽$/.test(x)) && ms < 40000, `${ms}ms ${n.join()}`);
}
ok('⑦ 바깥 주소로 나간 요청 없음', outside.length === 0, outside.slice(0, 3).join());
ok('화면 오류 없음', errors.length === 0, errors.join(' / '));
console.log(`\n${pass}/${pass + fail} 통과`);
await browser.close();
process.exit(fail ? 1 : 0);
