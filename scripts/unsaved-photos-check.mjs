// 「저장 못 한 사진」 창(2026-12-18 재검토) 확인: 진짜 Edge 로
//   ① 핀 기록 창 「앨범에서 사진 넣기」 2장 → 저장 공간이 찼다고 흉내(사진 저장소 put 실패) → 창이 뜨고 사진은 버리지 않음
//   ② 기록 창을 닫아도(다른 화면으로 가도) 창은 그대로
//   ③ 「휴대폰에 내려받기」 → 2장이 원본 그대로 내려받아짐, 안내 글
//   ④ 「다시 저장」(아직 실패) → 창 그대로 / 공간이 다시 생기면 「다시 저장」 → 2장 저장, 창 닫힘, 같은 번호라 두 벌 아님
//   ⑤ 층 화면 「앨범에서 사진 넣기」 → 실패 → 내려받은 뒤 또 실패하면 「받았어요」가 다시 감춰짐
//     → 안드로이드 「뒤로」는 앱·화면을 떠나지 않고 「정말 버리고 닫기」 → 그것을 눌러야 닫힘(넣어 둔 기록도 걷힘)
//   ⑥ 375px 에서 창이 옆으로 넘치지 않고 13px 미만 글자 없음
// 사용: npm run dev (다른 창) → node scripts/unsaved-photos-check.mjs [주소]
import { chromium } from 'playwright-core';
import { mkdirSync, readFileSync } from 'node:fs';

const url = process.argv[2] ?? 'http://127.0.0.1:5180/';
const out = 'test-output/unsaved-photos-check';
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const ctx = await browser.newContext({ viewport: { width: 375, height: 740 }, hasTouch: true, acceptDownloads: true });
const page = await ctx.newPage();
page.setDefaultTimeout(10000);
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) pass += 1;
  else fail += 1;
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${cond ? '' : ` — ${extra}`}`);
};
const pic = (name) => page.screenshot({ path: `${out}/${name}.png` });
const btn = (name, exact = true) => page.getByRole('button', { name, exact });
const dialog = page.locator('.unsaved-photos');

// 지어낸 JPG 두 장(바이트가 그대로 내려받아지는지 보려고 내용이 다르게)
const jpg = (n) => {
  const b = Buffer.alloc(2048, n);
  b[0] = 0xff;
  b[1] = 0xd8;
  b[2048 - 2] = 0xff;
  b[2048 - 1] = 0xd9;
  return b;
};
const files = [
  { name: '앨범_1.jpg', mimeType: 'image/jpeg', buffer: jpg(1) },
  { name: '앨범_2.jpg', mimeType: 'image/jpeg', buffer: jpg(2) },
];

await page.goto(url);
// 저장 공간이 찼다고 흉내: 켜 두면 사진 저장소에 쓰기가 실패한다(이 페이지 안에서만)
await page.evaluate(() => {
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (...a) {
    if (window.__full && this.name === 'photos') throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    return put.apply(this, a);
  };
});
const ids = await page.evaluate(async () => {
  const db = await import('/src/lib/db.ts');
  const p = await db.createProject('한빛빌딩', '2026-12-18');
  const now = Date.now();
  const c = new OffscreenCanvas(1200, 800);
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, 1200, 800);
  g.strokeStyle = '#333';
  g.lineWidth = 6;
  g.strokeRect(60, 60, 1080, 680);
  const blob = await c.convertToBlob({ type: 'image/png' });
  const sid = db.newId();
  await db.putSheet({ id: sid, projectId: p.id, name: '1층', order: 0, kind: 'plan', mime: 'image/png', width: 1200, height: 800, blob, createdAt: now, updatedAt: now });
  const pin = { id: db.newId(), projectId: p.id, sheetId: sid, number: 1, x: 0.4, y: 0.4, location: '복도', memo: '', createdAt: now, updatedAt: now };
  await db.putPin(pin);
  // 층 화면 사진 줄이 보이게 한 장
  const one = await c.convertToBlob({ type: 'image/jpeg' });
  await db.addPhotoTo({ sheetId: sid }, { id: db.newId(), blob: one, thumb: one, mime: 'image/jpeg', origName: 'seed.jpg', size: one.size, takenAt: now, createdAt: now });
  return { pid: p.id, sid, pin: pin.id };
});
const photosOf = () =>
  page.evaluate(async (pid) => {
    const db = await import('/src/lib/db.ts');
    const d = await db.loadProjectData(pid);
    return d.photos.map((p) => ({ id: p.id, pinId: p.pinId, name: p.origName, size: p.size }));
  }, ids.pid);
const pick = async (button) => {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button.click()]);
  await chooser.setFiles(files);
};

// ① 핀 기록 창에서 앨범 2장 — 저장 실패
await page.goto(`${url}#/p/${ids.pid}?sheet=${ids.sid}&pin=${ids.pin}`);
await btn('앨범에서 사진 넣기').waitFor();
await page.evaluate(() => (window.__full = true));
await pick(btn('앨범에서 사진 넣기'));
await dialog.waitFor();
await page.waitForTimeout(400); // 나타나는 0.18초 동안은 흐리게 보인다
await pic('1-failed');
ok('① 창 제목에 2장', (await dialog.locator('h2').textContent()).includes('사진 2장을 저장하지 못했어요'));
ok('① 저장 공간 안내', (await dialog.textContent()).includes('저장 공간이 부족'));
ok('① 기기에 저장된 것 없음(씨앗 1장만)', (await photosOf()).length === 1);

// ② 기록 창·층 화면을 벗어나도 창은 남는다
await page.keyboard.press('Escape');
await page.goto(`${url}#/`);
await page.waitForTimeout(300);
ok('② 처음 화면으로 가도 창이 남음', await dialog.isVisible());

// ③ 휴대폰에 내려받기
const got = [];
page.on('download', (d) => got.push(d));
await btn('휴대폰에 내려받기').click();
await page.waitForFunction(() => document.querySelector('.unsaved-photos')?.textContent.includes('다 있는지 확인'), null, { timeout: 8000 });
await page.waitForTimeout(500);
const saved = await Promise.all(got.map(async (d) => ({ name: d.suggestedFilename(), bytes: readFileSync(await d.path()) })));
ok('③ 2장 내려받음', saved.length === 2, saved.map((s) => s.name).join(','));
ok('③ 원본 바이트 그대로', saved.length === 2 && saved.every((s, i) => s.bytes.equals(files[i].buffer)));

// ④ 다시 저장: 아직 가득 → 창 그대로, 공간이 생기면 저장
await page.getByRole('button', { name: '닫기', exact: true }).click();
ok('④ 「닫기」 한 번이면 아직 열려 있고 두 번째 확인', (await dialog.isVisible()) && (await btn('받은 2장을 휴대폰에서 확인했어요 — 닫기').isVisible()));
await btn('다시 저장').click();
await page.waitForTimeout(500);
ok('④ 아직 가득이면 창 그대로', await dialog.isVisible());
await page.evaluate(() => (window.__full = false));
await btn('다시 저장').click();
await dialog.waitFor({ state: 'detached' });
const after = await photosOf();
const added = after.filter((p) => p.name.startsWith('앨범_'));
ok('④ 2장 저장됨', added.length === 2, JSON.stringify(after));
ok('④ 고른 핀에 들어감', added.every((p) => p.pinId === ids.pin));
ok('④ 원본 크기 그대로', added.every((p) => p.size === 2048));
await page.locator('.toast', { hasText: '사진 2장 저장됨' }).waitFor();
ok('④ 「사진 2장 저장됨」 알림', true);

// ⑤ 층 화면 앨범 → 실패 → 내려받기 → 또 실패 → 「뒤로」 → 버리기
await page.goto(`${url}#/p/${ids.pid}?sheet=${ids.sid}`);
await page.getByTestId('strip-head').click();
await page.evaluate(() => (window.__full = true));
await pick(btn('앨범에서 사진 넣기'));
await dialog.waitFor();
await page.waitForTimeout(400);
got.length = 0;
await btn('휴대폰에 내려받기').click();
await page.waitForFunction(() => document.querySelector('.unsaved-photos')?.textContent.includes('다 있는지 확인'), null, { timeout: 8000 });
// 창이 떠 있는 동안 또 한 장이 저장 실패(같은 층 앨범 칸에 바로 넣음)
await page.getByTestId('floor-album-input').setInputFiles([{ name: '추가_3.jpg', mimeType: 'image/jpeg', buffer: jpg(3) }]);
await page.waitForFunction(() => document.querySelector('.unsaved-photos h2')?.textContent.includes('3장'), null, { timeout: 8000 });
ok('⑤ 또 실패하면 3장으로 늘고 「받았어요」 안내가 사라짐(새 사진은 아직 안 받음)', !(await dialog.textContent()).includes('다 있는지 확인'));
const before = await page.evaluate(() => location.hash);
await page.goBack();
await page.waitForTimeout(500);
const discard = btn('정말 버리고 닫기(3장 사라짐)');
ok('⑤ 「뒤로」를 눌러도 창이 남고 아래 화면도 그대로', (await dialog.isVisible()) && (await page.evaluate(() => location.hash)) === before, await page.evaluate(() => location.hash));
ok('⑤ 「뒤로」 = 두 번째 확인 「정말 버리고 닫기(3장 사라짐)」', await discard.isVisible());
// ⑥ 375px 넘침·글자 크기
const layout = await page.evaluate(() => {
  const d = document.querySelector('.unsaved-photos');
  const r = d.getBoundingClientRect();
  const small = [...d.querySelectorAll('*')].filter((e) => e.childElementCount === 0 && e.textContent.trim() && parseFloat(getComputedStyle(e).fontSize) < 13).map((e) => e.textContent);
  return { left: r.left, right: r.right, width: innerWidth, small, scrollX: document.documentElement.scrollWidth - innerWidth };
});
await pic('5-discard');
ok('⑥ 창이 화면 안', layout.left >= 0 && layout.right <= layout.width, JSON.stringify(layout));
ok('⑥ 옆으로 넘치지 않음', layout.scrollX <= 0, String(layout.scrollX));
ok('⑥ 13px 미만 글자 없음', layout.small.length === 0, layout.small.join('|'));
await discard.click();
await dialog.waitFor({ state: 'detached' });
await page.waitForTimeout(400);
await page.evaluate(() => (window.__full = false));
ok('⑤ 버린 뒤 저장된 것 그대로(3장)', (await photosOf()).length === 3);
ok('⑤ 닫으면 「뒤로」 막이 기록이 걷히고 화면은 그대로', (await page.evaluate(() => !history.state?.unsavedPhotos && location.hash)) === before);

ok('페이지 오류 없음', errors.length === 0, errors.join(' | '));
console.log(`\n${pass} 통과 / ${fail} 실패`);
await browser.close();
process.exit(fail ? 1 : 0);
