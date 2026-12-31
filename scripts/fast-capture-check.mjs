// 바로 찍기(2026-12-16) 확인: 진짜 Edge + 가짜 카메라로
//   ① 층 화면 「사진 찍기」 → 핀 없이 3장 → 층 사진에 저장
//   ② 카메라 안에서 다음 층 → 그 층에 저장(섞이지 않음)
//   ③ 「이 사진에 핀」 → 도면 누르기 → 분류 → 계속 찍기 → 그 한 장만 핀으로
//   ④ 「이 핀에 사진 더 찍기」 → 빨간 띠 → 핀에 저장 → 핀 끝내기
//   ⑤ 있던 핀을 누르면 그 핀에 넣기
//   ⑥ 안드로이드 「뒤로」는 덮은 화면만 닫고, 카메라는 그대로
//   ⑦ 층 화면 사진 줄에서 나중에 핀, 핀 지우기 → 사진이 남는지
//   ⑧ 핀 놓고 사진 찍기 → 바로 카메라(핀 모드)
//   ⑩ 「목록」을 누르면 나가기 전 확인: 사진 없는 층, 열 가지, 「지금 찍기」, 다 확인하면 다시 안 뜸
//   ⑪ 찍다가 화면이 꺼졌다(다른 앱에 갔다) 돌아오면 찍던 층·덮은 화면 그대로 카메라가 다시 켜짐, 잇달아 눌러도 다 저장
//   ⑫ 찍다가 휴대폰이 앱을 꺼 버려도 다시 열면 찍던 층
//   ⑬ 휴대폰을 눕혀도 카메라 화면·도면이 크게 보이고 누를 것이 모두 화면 안에
//   ⑨ 저장이 실패한 사진을 층을 바꾼 뒤 다시 저장해도 찍은 층으로
// 사용: npm run dev (다른 창, 5180) → node scripts/fast-capture-check.mjs [주소] [그림 폴더]
// 휴대폰 실제 기기 확인(카메라 화질·방향·아이폰에서 말로 적은 뒤 카메라)은 이 스크립트로 대신할 수 없다.
import { chromium } from 'playwright-core';

const url = process.argv[2] ?? 'http://127.0.0.1:5180/';
const shots = process.argv[3] ?? 'test-output';
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
const ctx = await browser.newContext({ viewport: { width: 375, height: 740 }, permissions: ['camera'], hasTouch: true });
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
const pic = (name) => page.screenshot({ path: `${shots}/fast-${name}.png` });
await page.goto(url);

const ids = await page.evaluate(async () => {
  const db = await import('/src/lib/db.ts');
  const p = await db.createProject('한빛빌딩', '2026-12-16');
  const now = Date.now();
  const out = { pid: p.id };
  const names = [['지하1층', 'b1'], ['7층', 's7'], ['8층', 's8'], ['외부', 'out']];
  for (const [i, [name, key]] of names.entries()) {
    const c = new OffscreenCanvas(1200, 800);
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, 1200, 800);
    g.strokeStyle = '#333';
    g.lineWidth = 6;
    g.strokeRect(60, 60, 1080, 680);
    g.strokeRect(60, 60, 400, 340);
    g.font = '48px sans-serif';
    g.fillStyle = '#333';
    g.fillText(name, 560, 420);
    const noplan = key === 'out';
    const blob = noplan ? new Blob([]) : await c.convertToBlob({ type: 'image/png' });
    const id = db.newId();
    out[key] = id;
    await db.putSheet({ id, projectId: p.id, name, order: i, kind: noplan ? 'noplan' : 'plan', mime: noplan ? '' : 'image/png', width: noplan ? 0 : 1200, height: noplan ? 0 : 800, blob, createdAt: now, updatedAt: now });
  }
  return out;
});
const load = () =>
  page.evaluate(async (pid) => {
    const db = await import('/src/lib/db.ts');
    const d = await db.loadProjectData(pid);
    return { pins: d.pins.map(({ id, sheetId, number, parts, measures, memo }) => ({ id, sheetId, number, parts, measures, memo })), photos: d.photos.sort((a, b) => a.createdAt - b.createdAt).map(({ id, pinId, mime, size }) => ({ id, pinId, mime, size })) };
  }, ids.pid);
const onFloor = (d, sheet) => d.photos.filter((p) => p.pinId.startsWith('floor-') && d.pins.find((x) => x.id === p.pinId)?.sheetId === sheet).length;
const realPins = (d) => d.pins.filter((p) => !p.id.startsWith('floor-'));
const btn = (name, exact = true) => page.getByRole('button', { name, exact });
const shutter = btn('찍기');
const ready = () =>
  page.waitForFunction(() => {
    const v = document.querySelector('.cam video');
    return v && v.videoWidth > 0 && !document.querySelector('.cam-shutter').disabled;
  });
const saved = (t) => page.locator('.cam-title', { hasText: t }).waitFor();
const tapPlan = async (fx, fy) => {
  const img = await page.locator('.cam-cover .plan img.sheet, .field-screen .plan img.sheet').last().boundingBox();
  await page.touchscreen.tap(img.x + img.width * fx, img.y + img.height * fy);
};

await page.goto(`${url}#/p/${ids.pid}?sheet=${ids.s8}`);
await page.getByTestId('capture-start').waitFor();
await pic('1-floor-empty');
ok('① 층 화면 주 단추는 「사진 찍기」 하나', (await page.locator('.field-screen .btn-primary').count()) === 1);
await page.getByTestId('capture-start').click();
await ready();
ok('① 카메라 위에 층 이름', /^8층/.test((await page.locator('.cam-title').textContent()).trim()));
for (let i = 1; i <= 3; i += 1) {
  await shutter.click();
  await saved(`${i}장 저장됨`);
}
await pic('2-camera');
let d = await load();
ok('① 핀 없이 3장이 8층 사진에', onFloor(d, ids.s8) === 3 && realPins(d).length === 0, JSON.stringify(d));

ok('② 다음 층 단추가 아래층', /7층/.test(await page.getByTestId('cam-next-floor').textContent()));
await page.getByTestId('cam-next-floor').click();
await saved('7층');
await shutter.click();
await saved('1장 저장됨');
d = await load();
ok('② 층을 바꾸면 그 층에', onFloor(d, ids.s7) === 1 && onFloor(d, ids.s8) === 3, JSON.stringify(d.photos));
await page.waitForTimeout(750);
ok('② 이어서 더 아래층', /지하1층/.test(await page.getByTestId('cam-next-floor').textContent()));
await page.getByTestId('cam-next-floor').click();
await saved('지하1층');
await page.waitForTimeout(750);
// 같은 단추를 빨리 두 번(지하1층 → 7층 → 8층으로 건너뛰지 않아야)
await page.getByTestId('cam-next-floor').dblclick();
await page.waitForTimeout(300);
ok('② 다음 층 단추를 빨리 두 번 눌러도 한 층만', (await page.locator('.cam-title').textContent()).trim().startsWith('7층'), await page.locator('.cam-title').textContent());
await page.waitForTimeout(750);
await btn('다른 층').click();
await page.locator('.floor-grid').getByRole('button', { name: /^지하1층/ }).click();
await saved('지하1층');
ok('② 맨 아래면 위로 돌아섬', /7층/.test(await page.getByTestId('cam-next-floor').textContent()));
await btn('다른 층').click();
await pic('3-floors');
await page.locator('.floor-grid').getByRole('button', { name: /^8층/ }).click();
await saved('8층 · 3장 저장됨');
ok('② 다른 층으로 고르면 앞에 찍은 수가 그대로', true);

await shutter.click();
await saved('4장 저장됨');
await btn('이 사진에 핀 놓기').click();
await page.locator('.cam-cover .plan').waitFor();
await page.waitForTimeout(300);
await pic('4-place');
await tapPlan(0.5, 0.5);
await page.locator('.class-q').waitFor();
// 도면을 빨리 두 번 누른 흉내: 막 뜬 분류를 바로 누름
await page.locator('.class-grid .chip').nth(1).dispatchEvent('click');
await pic('5-class');
await page.waitForTimeout(400);
ok('③ 도면을 누른 손가락이 뒤에 뜬 분류까지 누르지 않음', (await page.locator('.class-grid [aria-pressed="true"]').count()) === 0);
ok('③ 분류 8개', (await page.locator('.class-grid .chip').count()) === 8);
await btn('균열·누수').click();
await btn('벽').click();
await btn('0.3~0.5mm').click();
await btn('자국만').click();
await btn('말이나 글로 남기기').click();
await page.locator('.cam-cover textarea').fill('보 옆 세로 균열');
await page.waitForTimeout(200);
await pic('6-class-crack');
await btn('저장하고 다음 곳 찍기').click();
await page.locator('.cam-cover').waitFor({ state: 'detached' });
await ready();
d = await load();
let p1 = realPins(d)[0];
ok('③ 그 한 장만 핀으로', realPins(d).length === 1 && d.photos.filter((p) => p.pinId === p1.id).length === 1 && onFloor(d, ids.s8) === 3, JSON.stringify(d));
ok('③ 분류·낱말·고른 값·메모 저장', JSON.stringify(p1.parts) === '["균열·누수","벽"]' && p1.measures.length === 2 && p1.memo === '보 옆 세로 균열', JSON.stringify(p1));
ok('③ 방금 사진 아래 「핀 1에 넣음」', (await page.locator('.cam-note').textContent()) === '핀 1에 넣음');
ok('③ 카메라는 다시 켜지 않고 이어짐', (await page.locator('.cam-title').textContent()).startsWith('8층'));

await shutter.click();
await page.waitForTimeout(800);
await btn('이 사진에 핀 놓기').click();
await page.locator('.cam-cover .plan').waitFor();
await page.waitForTimeout(300);
await tapPlan(0.7, 0.7);
await page.waitForTimeout(400);
await btn('방화문·관통부').click();
await btn('계단 방화문').click();
await btn('하나 더하기').click();
await btn('하나 더하기').click();
await pic('7-class-door');
await btn('이 핀에 사진 더 찍기').click();
await page.locator('.cam-top.pin-mode').waitFor();
await ready();
await shutter.click();
await saved('1장 저장됨');
await shutter.click();
await saved('2장 저장됨');
await page.waitForTimeout(1500);
await pic('8-pin-mode');
d = await load();
const p2 = realPins(d).find((p) => p.number === 2);
ok('④ 핀 2에 모두 3장', d.photos.filter((p) => p.pinId === p2.id).length === 3, JSON.stringify(d));
ok('④ 개수 2개', p2.measures?.[0]?.value === '2' && p2.measures[0].unit === '개', JSON.stringify(p2));
await btn('핀 끝내기').click();
await page.locator('.cam-cover').waitFor();
await btn('저장하고 다음 곳 찍기').click();
await page.locator('.cam-top:not(.pin-mode)').waitFor();

await shutter.click();
await page.waitForTimeout(800);
await btn('이 사진에 핀 놓기').click();
await page.locator('.cam-cover .plan').waitFor();
await page.waitForTimeout(300);
await tapPlan(0.5, 0.5);
await btn('핀 1에 넣기').waitFor();
await pic('9-into-pin');
await btn('핀 1에 넣기').click();
await page.locator('.cam-cover').waitFor({ state: 'detached' });
d = await load();
p1 = realPins(d).find((p) => p.number === 1);
ok('⑤ 있던 핀에 넣기', realPins(d).length === 2 && d.photos.filter((p) => p.pinId === p1.id).length === 2, JSON.stringify(d));

await shutter.click();
await page.waitForTimeout(800);
await btn('이 사진에 핀 놓기').click();
await page.locator('.cam-cover .plan').waitFor();
await page.goBack();
await page.locator('.cam-cover').waitFor({ state: 'detached' });
ok('⑥ 「뒤로」는 도면만 닫고 카메라는 그대로', await page.locator('.cam video').isVisible());
ok('⑥ 핀이 생기지 않음', realPins(await load()).length === 2);
await page.goBack();
await page.locator('.cam').waitFor({ state: 'detached' });
await page.getByTestId('capture-start').waitFor();
ok('⑥ 한 번 더 「뒤로」면 카메라를 닫고 층 화면', page.url().includes(ids.s8), page.url());
await page.waitForTimeout(400);
await pic('10-floor');
const head = await page.getByTestId('strip-head').textContent();
ok('⑦ 「사진 N장 · 핀 2개」', /사진 9장 · 핀 2개/.test(head), head);
await page.locator('.strip-row .thumb').first().click();
await pic('11-viewer');
await btn('이 사진에 핀 놓기').click();
await page.locator('.cam-cover .plan').waitFor();
await page.waitForTimeout(300);
await tapPlan(0.5, 0.2);
await page.waitForTimeout(400);
await btn('설비').click();
await btn('저장하고 닫기').click();
d = await load();
const p3 = realPins(d).find((p) => p.number === 3);
ok('⑦ 나중에 핀(층 화면에서)', !!p3 && d.photos.filter((p) => p.pinId === p3.id).length === 1 && p3.parts[0] === '설비', JSON.stringify(d.pins));
const before = d.photos.length;
await page.goto(`${url}#/p/${ids.pid}?sheet=${ids.s8}&pin=${p1.id}`);
await page.getByTestId('pin-save').waitFor();
await page.waitForTimeout(300);
await pic('12-record');
await btn('핀 지우기').click();
const msg = await page.locator('.dialog').textContent();
ok('⑦ 지우기 전에 「사진은 남아요」라고 알림', /사진 2장은 지워지지 않고/.test(msg), msg);
await page.locator('.dialog').getByRole('button', { name: '핀 지우기' }).click();
await page.locator('.dialog').waitFor({ state: 'detached' });
await page.waitForTimeout(400);
d = await load();
ok('⑦ 핀을 지워도 사진 수 그대로', d.photos.length === before && !d.pins.some((p) => p.id === p1.id), JSON.stringify(d));

await btn('도면 전체 보기').click();
await page.waitForTimeout(200);
const planAt = () => page.evaluate(() => JSON.stringify(document.querySelector('.plan img.sheet').getBoundingClientRect()));
const planWas = await planAt();
await btn('핀 놓고 사진 찍기').click();
await page.waitForTimeout(300);
ok('⑧ 「핀 놓고 사진 찍기」를 눌러도 도면이 움직이지 않음', (await planAt()) === planWas, `${planWas} → ${await planAt()}`);
await tapPlan(0.8, 0.3);
await page.locator('.cam-top.pin-mode').waitFor();
await ready();
ok('⑧ 핀을 찍으면 바로 카메라', /핀 4에 넣는 중/.test(await page.locator('.cam-title').textContent()));
await shutter.click();
await saved('1장 저장됨');
d = await load();
const p4 = realPins(d).find((p) => p.number === 4);
ok('⑧ 그 핀에 저장', !!p4 && d.photos.filter((p) => p.pinId === p4.id).length === 1, JSON.stringify(d.pins));
// 층을 바꾸면 핀은 끝난다
await page.getByTestId('cam-next-floor').click();
await page.locator('.cam-top:not(.pin-mode)').waitFor();
ok('⑧ 층을 바꾸면 핀은 끝남', /^7층/.test((await page.locator('.cam-title').textContent()).trim()));

// ⑨ 저장 실패 → 층 바꾸기 → 다시 저장
await page.evaluate(() => {
  const orig = IDBObjectStore.prototype.put;
  let left = 1;
  IDBObjectStore.prototype.put = function (...a) {
    if (this.name === 'photos' && left > 0) {
      left -= 1;
      throw new DOMException('full', 'QuotaExceededError');
    }
    return orig.apply(this, a);
  };
});
const before7 = onFloor(await load(), ids.s7);
await shutter.click();
await page.locator('.cam-fail').waitFor();
await pic('13-fail');
await page.waitForTimeout(750);
await page.getByTestId('cam-next-floor').click();
await saved('지하1층');
await btn('다시 저장').click();
await page.locator('.cam-fail').waitFor({ state: 'detached' });
await page.waitForTimeout(500);
d = await load();
ok('⑨ 다시 저장해도 찍은 층(7층)으로', onFloor(d, ids.s7) === before7 + 1 && onFloor(d, ids.b1) === 0, JSON.stringify(d.photos));
await btn('다 찍었어요').click();
await page.locator('.cam').waitFor({ state: 'detached' });
await page.waitForTimeout(400);
ok('닫으면 마지막에 찍던 층', page.url().includes(ids.b1), page.url());

// 도면 없는 곳
await page.locator('.tab', { hasText: '외부' }).click();
await page.getByTestId('capture-start').click();
await ready();
ok('도면 없는 곳은 옆 층 단추 없이 「다른 층」만', (await page.getByTestId('cam-next-floor').count()) === 0);
await shutter.click();
await saved('1장 저장됨');
await btn('이 사진 기록').click();
await page.locator('.class-q').waitFor();
await page.waitForTimeout(400);
await btn('저장하고 다음 곳 찍기').click();
await btn('다 찍었어요').click();
await page.locator('.cam').waitFor({ state: 'detached' });
await page.waitForTimeout(300);
await pic('14-noplan');
d = await load();
ok('도면 없는 곳도 바로 기록', realPins(d).some((p) => p.sheetId === ids.out), JSON.stringify(d.pins));

// ⑩ 나가기 전 확인
const floorsLine = () => page.getByTestId('leave-floors').textContent();
await page.locator('.field-screen .back').click();
await page.getByTestId('leave-check').waitFor();
await page.waitForTimeout(300);
await pic('15-leave');
ok('⑩ 사진 없는 층만 나옴', (await floorsLine()).includes('지하1층') && !(await floorsLine()).includes('8층') && !(await floorsLine()).includes('외부'), await floorsLine());
ok('⑩ 로그인 안 했으면 「이 휴대폰 사진만」이라고 알림', (await page.getByTestId('leave-scope').textContent()).includes('이 휴대폰 사진만'));
ok('⑩ 열 가지', (await page.locator('.leave-item').count()) === 10);
await page.getByTestId('leave-floors').getByRole('button', { name: /^지하1층 찍기/ }).click();
await ready();
ok('⑩ 사진 없는 층을 누르면 바로 그 층 카메라', /^지하1층/.test((await page.locator('.cam-title').textContent()).trim()));
ok('⑩ 한 장도 안 찍었으면 「닫기」', (await btn('다 찍었어요').count()) === 0);
await page.locator('.cam').getByRole('button', { name: '닫기', exact: true }).click();
await page.getByTestId('leave-check').waitFor();
ok('⑩ 안 찍고 오면 그 층은 그대로 남음', (await floorsLine()).includes('지하1층'));
await page.getByTestId('leave-lift').getByRole('button', { name: '이 건물에 없음' }).click();
await page.getByTestId('leave-water').getByRole('button', { name: '지금 찍기' }).click();
await page.locator('.floor-grid').getByRole('button', { name: /^지하1층/ }).click();
await ready();
ok('⑩ 「지금 찍기」 → 고른 층 카메라', /^지하1층/.test((await page.locator('.cam-title').textContent()).trim()));
await shutter.click();
await saved('1장 저장됨');
await btn('다 찍었어요').click();
await page.getByTestId('leave-check').waitFor();
await page.waitForTimeout(400);
const pressed = (id, name) => page.getByTestId(`leave-${id}`).getByRole('button', { name }).getAttribute('aria-pressed');
ok('⑩ 찍고 오면 확인 화면으로 돌아와 「찍었어요」', (await pressed('water', '찍었어요')) === 'true' && (await pressed('lift', '이 건물에 없음')) === 'true');
ok('⑩ 찍은 층은 빠짐', !(await floorsLine()).includes('지하1층'), await floorsLine());
await page.getByTestId('leave-tank').getByRole('button', { name: '지금 찍기' }).click();
await page.locator('.floor-grid').getByRole('button', { name: /^지하1층/ }).click();
await ready();
await page.locator('.cam').getByRole('button', { name: '닫기', exact: true }).click();
await page.getByTestId('leave-check').waitFor();
ok('⑩ 안 찍고 돌아오면 표시하지 않음', (await pressed('tank', '찍었어요')) === 'false');
await btn('나중에 보고 목록으로').click();
await page.locator('.list, .card').first().waitFor();
await page.goto(`${url}#/p/${ids.pid}?sheet=${ids.s8}`);
await page.locator('.field-screen .back').click();
await page.getByTestId('leave-check').waitFor();
ok('⑩ 나중에 보기로 나가면 다음에 또 나옴, 답은 그대로', (await pressed('lift', '이 건물에 없음')) === 'true');
const leaveDone = page.getByTestId('leave-done');
ok('⑩ 안 본 것이 남았으면 「다 확인했어요」 대신 몇 개 남았는지', /^남은 확인 8개 보기$/.test((await leaveDone.textContent()).trim()) && (await page.getByRole('button', { name: '다 확인했어요' }).count()) === 0, await leaveDone.textContent());
await leaveDone.click();
await page.waitForTimeout(300);
const firstLeft = await page.evaluate(() => {
  const row = document.activeElement?.closest('.leave-item');
  const r = row?.getBoundingClientRect();
  return { left: !!row && ![...row.querySelectorAll('[aria-pressed]')].some((b) => b.getAttribute('aria-pressed') === 'true'), inView: !!r && r.top >= 0 && r.bottom <= innerHeight };
});
ok('⑩ 누르면 아직 안 본 줄로 데려감(확인 화면은 그대로)', firstLeft.left && firstLeft.inView && (await page.getByTestId('leave-check').count()) === 1, JSON.stringify(firstLeft));
for (const row of await page.locator('.leave-item').all()) if (!(await row.locator('[aria-pressed="true"]').count())) await row.getByRole('button', { name: '이 건물에 없음' }).click();
await btn('다 확인했어요').click();
await page.getByTestId('leave-check').waitFor({ state: 'detached' });
await page.goto(`${url}#/p/${ids.pid}?sheet=${ids.s8}`);
await page.locator('.field-screen .back').click();
await page.waitForTimeout(400);
ok('⑩ 다 확인했으면 다시 안 뜸', (await page.getByTestId('leave-check').count()) === 0 && !page.url().includes(ids.pid), page.url());

// ⑪ 화면을 끄고 켠 것처럼
await page.evaluate(() => {
  const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  window.__tracks = [];
  window.__busy = 0;
  navigator.mediaDevices.getUserMedia = async (c) => {
    if (window.__hang) return new Promise(() => {});
    if (window.__busy > 0) {
      window.__busy -= 1;
      throw new DOMException('Could not start video source', 'NotReadableError');
    }
    const s = await real(c);
    window.__tracks.push(...s.getVideoTracks());
    return s;
  };
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => window.__vis ?? 'visible' });
});
const setVis = (v) => page.evaluate((v) => ((window.__vis = v), document.dispatchEvent(new Event('visibilitychange'))), v);
const live = () => page.evaluate(() => window.__tracks.filter((t) => t.readyState === 'live').length);
await page.goto(`${url}#/p/${ids.pid}?sheet=${ids.s8}`);
await page.getByTestId('capture-start').click();
await ready();
const before8 = onFloor(await load(), ids.s8);
for (let i = 0; i < 6; i += 1) {
  await page.evaluate(() => document.querySelector('.cam-shutter').click());
  await page.waitForTimeout(150);
}
await saved('6장 저장됨');
ok('⑪ 0.15초마다 여섯 번 눌러도 여섯 장 다 저장', onFloor(await load(), ids.s8) === before8 + 6);
await setVis('hidden');
await page.waitForTimeout(200);
ok('⑪ 화면이 꺼지면 카메라도 꺼짐', (await live()) === 0);
await setVis('visible');
await ready();
ok('⑪ 켜면 찍던 층 그대로 카메라가 다시 켜짐', /^8층 · 6장 저장됨/.test((await page.locator('.cam-title').textContent()).trim()) && (await live()) === 1, await page.locator('.cam-title').textContent());
await shutter.click();
await saved('7장 저장됨');
ok('⑪ 바로 이어 찍힘', onFloor(await load(), ids.s8) === before8 + 7);
// 껐다 켰다를 빨리 되풀이해도 켜진 카메라는 하나
for (const v of ['hidden', 'visible', 'hidden', 'visible']) await setVis(v);
await ready();
await page.waitForTimeout(400);
ok('⑪ 빨리 껐다 켰다 해도 켜진 카메라는 하나', (await live()) === 1, String(await live()));
await btn('이 사진에 핀 놓기').click();
await page.locator('.cam-cover .plan').waitFor();
await setVis('hidden');
await page.waitForTimeout(100);
await setVis('visible');
await page.waitForTimeout(300);
ok('⑪ 도면에서 자리를 고르다 다녀와도 그 도면 그대로', (await page.locator('.cam-cover .plan').count()) === 1);
await page.goBack({ waitUntil: 'commit' }).catch(() => {});
await page.locator('.cam-cover').waitFor({ state: 'detached' });
await ready();
await page.waitForTimeout(600);
ok('⑪ 도면을 닫으면 카메라가 켜져 있음', (await live()) === 1 && (await page.locator('.cam-shutter').isEnabled()));
await setVis('hidden');
await page.evaluate(() => (window.__busy = 1));
await setVis('visible');
await ready();
ok('⑪ 다른 앱이 카메라를 막 놓아 한 번 못 켜도 스스로 다시 켬', (await live()) === 1);
await page.locator('.cam-chip', { hasText: '2×' }).click();
await setVis('hidden');
await setVis('visible');
await ready();
ok('⑪ 확대해 둔 배율도 그대로', (await page.locator('.cam-chip', { hasText: '2×' }).getAttribute('aria-pressed')) === 'true');
await page.locator('.cam-chip', { hasText: '1×' }).click();
// 미리 보기가 멈춘 채로는 찍지 않는다
const nBefore = onFloor(await load(), ids.s8);
await page.evaluate(() => document.querySelector('.cam video').pause());
await page.evaluate(() => document.querySelector('.cam-shutter').click());
await page.getByText('카메라가 멈춰 있어 다시 켜요').waitFor();
await ready();
ok('⑪ 멈춘 화면은 찍지 않고 카메라를 다시 켬', onFloor(await load(), ids.s8) === nBefore && (await live()) === 1);
await page.evaluate(() => document.querySelector('.cam video').pause());
await page.evaluate(() => document.querySelector('.cam-shutter').click());
await btn('카메라 다시 켜기').click();
await ready();
await shutter.click();
await page.waitForFunction(() => !/저장 중/.test(document.querySelector('.cam-title').textContent));
ok('⑪ 또 멈추면 「카메라 다시 켜기」 → 다시 찍힘', onFloor(await load(), ids.s8) === nBefore + 1);
// 켜 달라고 했는데 답이 없으면
await setVis('hidden');
await page.evaluate(() => (window.__hang = true));
await setVis('visible');
await btn('카메라 다시 켜기').waitFor({ timeout: 13000 });
await page.evaluate(() => (window.__hang = false));
await btn('카메라 다시 켜기').click();
await ready();
ok('⑪ 카메라가 10초 넘게 안 켜지면 「카메라 다시 켜기」', (await live()) === 1);
await setVis('hidden');
await page.evaluate(() => {
  const now = Date.now;
  Date.now = () => now() + 31 * 60_000;
});
await setVis('visible');
await page.getByTestId('capture-start').waitFor();
ok('⑪ 30분 넘게 비웠으면 카메라를 켜지 않고 층 화면으로', (await page.locator('.cam').count()) === 0 && (await live()) === 0);

// ⑫ 카메라 안에서 층을 바꿔 찍다가 휴대폰이 뒤에서 앱을 꺼 버림 → 다시 열면(주소에는 처음 층) 찍던 층으로
await page.goto('about:blank');
await page.goto(`${url}#/p/${ids.pid}?sheet=${ids.s8}`);
await page.getByTestId('capture-start').click();
await ready();
await btn('다른 층').click();
await page.locator('.floor-grid').getByRole('button', { name: /^지하1층/ }).click();
await saved('지하1층');
ok('⑫ 카메라 안에서 층을 바꿔도 주소는 처음 층(그래서 따로 적어 둠)', page.url().includes(ids.s8), page.url());
await page.reload();
await page.getByTestId('capture-start').waitFor();
await page.waitForTimeout(500);
const tabNow = () => page.locator('.tab[aria-selected="true"]').textContent();
ok('⑫ 다시 열면 찍던 층', /^지하1층/.test(await tabNow()) && page.url().includes(ids.b1), `${await tabNow()} ${page.url()}`);
ok('⑫ 카메라가 넣어 둔 「뒤로」 기록은 걷어 냄', !(await page.evaluate(() => history.state?.liveCamera)));
await page.getByRole('tab', { name: /^8층/ }).click();
await page.waitForTimeout(300);
await page.reload();
await page.getByTestId('capture-start').waitFor();
await page.waitForTimeout(400);
ok('⑫ 한 번만 — 그 뒤 고른 층은 그대로', /^8층/.test(await tabNow()), await tabNow());
await page.getByTestId('capture-start').click();
await ready();
await page.locator('.cam').getByRole('button', { name: '닫기', exact: true }).click();
await page.getByTestId('capture-start').waitFor();
ok('⑫ 제대로 닫으면 적어 둔 층이 남지 않음', (await page.evaluate(() => localStorage.getItem('inspect-shooting'))) === null);
// 핀에 넣다가 꺼지면 그 핀의 기록 창으로
await page.getByRole('button', { name: '핀 놓고 사진 찍기' }).click();
await page.waitForTimeout(200);
await tapPlan(0.2, 0.75);
await ready();
const pinTitle = (await page.locator('.cam-title').textContent()).trim();
await page.reload();
await page.getByTestId('pin-save').waitFor();
const recTitle = await page.locator('.sheet-panel h2').first().textContent();
ok('⑫ 핀에 넣다가 꺼지면 다시 열 때 그 핀의 기록 창', recTitle.includes(pinTitle.match(/핀 \d+/)[0]) && (await btn('사진 찍기').or(btn('사진 더 찍기')).count()) > 0, `${pinTitle} → ${recTitle}`);
await page.getByTestId('pin-save').click();
await page.locator('.sheet-panel').waitFor({ state: 'detached' });
// 저장이 멈추면 닫기 전에도 알리고, 그대로 꺼지면 다시 열 때 알린다
await page.getByTestId('capture-start').click();
await ready();
await page.evaluate(() => {
  // 저장을 시작만 하고 답이 오지 않게(camera-check ⑤ 와 같은 방법)
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (...a) {
    return this.name === 'photos' ? new Promise(() => {}) : put.apply(this, a);
  };
});
await shutter.click();
await page.waitForTimeout(1500);
ok('⑫ 저장이 잠깐 걸리는 동안에는 알리지 않음', (await page.locator('.cam-fail').count()) === 0);
await page.evaluate(() => {
  const now = Date.now;
  Date.now = () => now() + 21_000;
});
await page.locator('.cam-fail').waitFor();
ok('⑫ 저장이 20초 넘게 멈추면 닫지 않아도 바로 알림', /아직 저장 중이에요/.test(await page.locator('.cam-fail').textContent()) && !/저절로 닫혀요/.test(await page.locator('.cam-fail').textContent()) && (await btn('휴대폰에 내려받기').isVisible()));
await page.reload();
await page.getByText('마지막 사진 1장이 저장되지 않았을 수 있어요').waitFor();
ok('⑫ 저장 못 하고 꺼졌으면 다시 열 때 몇 장인지 알림', true);

// 눕혔을 때: 보는 것(도면·카메라·사진)의 높이와, 화면 밖으로 나간 단추
const lying = (box) =>
  page.evaluate((sel) => {
    const r = document.querySelector(sel).getBoundingClientRect();
    const top = document.querySelector('.cam-cover, .cam, .viewer, .field-screen');
    const out = [...top.querySelectorAll('button')].filter((b) => {
      const q = b.getBoundingClientRect();
      return q.width && !b.closest('.tabs, .strip-row') && (q.left < 0 || q.top < 0 || q.right > innerWidth + 1 || q.bottom > innerHeight + 1);
    });
    return { h: Math.round(r.height), share: +(r.height / innerHeight).toFixed(2), out: out.map((b) => b.textContent.trim() || b.ariaLabel) };
  }, box);
for (const [w, h] of [[740, 360], [568, 320]]) {
  await page.setViewportSize({ width: w, height: h });
  await page.waitForTimeout(300);
  let m = await lying('.plan-wrap');
  await pic(`13-lying-floor-${w}`);
  ok(`⑬ ${w}×${h} 층 화면: 도면이 반 넘게, 단추 모두 화면 안`, m.share >= 0.5 && !m.out.length, JSON.stringify(m));
  await page.locator('.strip-row .thumb').first().click();
  await page.locator('.viewer .vimg img').waitFor();
  m = await lying('.viewer .vimg');
  await pic(`13-lying-photo-${w}`);
  ok(`⑬ ${w}×${h} 사진 크게 보기도 화면 가득`, m.share >= 0.9 && !m.out.length, JSON.stringify(m));
  await page.locator('.viewer').getByRole('button', { name: '닫기' }).click();
  await page.getByTestId('pano-start').click();
  await page.getByTestId('pano-shoot').waitFor();
  await page.waitForTimeout(300);
  m = await lying('[data-testid="pano-shoot"] .plan-wrap');
  await pic(`13-lying-360-${w}`);
  ok(`⑬ ${w}×${h} 360 촬영도 도면이 크게`, m.share >= 0.8 && !m.out.length, JSON.stringify(m));
  await btn('끝내기').click();
  await page.getByTestId('capture-start').click();
  await ready();
  m = await lying('.cam-view');
  await pic(`13-lying-camera-${w}`);
  ok(`⑬ ${w}×${h} 카메라 화면이 위아래로 가득`, m.share >= 0.9 && !m.out.length, JSON.stringify(m));
  const had = onFloor(await load(), ids.s8);
  await shutter.click();
  await page.waitForFunction(() => /장 저장됨/.test(document.querySelector('.cam-title').textContent));
  ok(`⑬ ${w}×${h} 누운 채로도 찍힘`, onFloor(await load(), ids.s8) === had + 1);
  await btn('다 찍었어요').click();
  await page.getByTestId('capture-start').waitFor();
}
await page.setViewportSize({ width: 375, height: 740 });
await page.waitForTimeout(300);
const planFits = () =>
  page.evaluate(() => {
    const a = document.querySelector('.plan-wrap').getBoundingClientRect();
    const b = document.querySelector('.plan img.sheet').getBoundingClientRect();
    return b.left >= a.left - 1 && b.right <= a.right + 1 && b.top >= a.top - 1 && b.bottom <= a.bottom + 1 && b.width > a.width * 0.4;
  });
await btn('도면 전체 보기').click();
await page.setViewportSize({ width: 740, height: 360 });
await page.waitForTimeout(300);
const turned = await planFits();
await page.setViewportSize({ width: 375, height: 740 });
await page.waitForTimeout(300);
ok('⑬ 휴대폰을 돌려도 도면 전체가 보임(눕혔다 다시 세워도)', turned && (await planFits()));

// ⑭ 「360 촬영」 안에서 층을 바꾼 뒤 앱이 완전히 꺼짐 → 새로 열어도(sessionStorage 가 빈 새 창) 찍던 층의 360 화면
await page.getByTestId('pano-start').click();
await page.getByTestId('pano-shoot').getByRole('tab', { name: /^지하1층/ }).click();
await page.waitForTimeout(200);
const again = await ctx.newPage();
await again.goto(`${url}#/p/${ids.pid}?sheet=${ids.s8}`);
await again.getByTestId('pano-shoot').waitFor();
await again.waitForTimeout(500);
ok('⑭ 다시 열면 찍던 층의 「360 촬영」', /^지하1층/.test(await again.locator('[data-testid="pano-shoot"] .tab[aria-selected="true"]').textContent()));
await again.getByRole('button', { name: '끝내기' }).click();
await again.getByTestId('capture-start').waitFor();
await again.waitForTimeout(400);
ok('⑭ 끝내면 그 층 화면', /^지하1층/.test(await again.locator('.tab[aria-selected="true"]').textContent()) && again.url().includes(ids.b1), again.url());
await again.close();
await btn('끝내기').click();
await page.getByTestId('capture-start').waitFor();

// ⑮ 저장 공간이 꽉 차 사진도 메모도 저장 못 함 → 분류 화면에 갇히지 않고, 찍은 사진을 내려받을 수 있다
await page.waitForTimeout(400);
await btn('핀 놓고 사진 찍기').click();
await tapPlan(0.7, 0.8);
await page.locator('.cam-top.pin-mode').waitFor();
await ready();
await page.evaluate(() => {
  window.__put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = () => {
    throw new DOMException('full', 'QuotaExceededError');
  };
});
await shutter.click();
await page.locator('.cam-fail').waitFor();
await btn('핀 끝내기').click();
await btn('말이나 글로 남기기').click();
await page.locator('.cam-cover textarea').first().fill('천장 누수 자국');
await btn('저장하고 다음 곳 찍기').click();
await page.getByTestId('cover-stuck').waitFor();
await page.waitForTimeout(700); // 자동 저장(0.5초)이 또 실패해도 알림이 이 글을 덮지 않는다
ok('⑮ 까닭 글을 다른 알림이 덮지 않음', (await page.locator('.toast').count()) === 0, await page.locator('.toast').allTextContents().then((t) => t.join(' / ')));
await pic('15-stuck');
ok('⑮ 메모를 저장 못 하면 적은 글을 두고 까닭을 알림', (await page.locator('.cam-cover textarea').first().inputValue()) === '천장 누수 자국');
await btn('저장하지 않고 나가기').click();
await page.locator('.cam-cover').waitFor({ state: 'detached' });
ok('⑮ 나가면 저장 못 한 사진을 내려받을 수 있음', await btn('휴대폰에 내려받기').isEnabled());
await page.evaluate(() => (IDBObjectStore.prototype.put = window.__put));
await btn('다시 저장').click();
await page.locator('.cam-fail').waitFor({ state: 'detached' });

// ⑯ 「휴대폰 카메라 앱으로」 다녀온 뒤 층을 바꾸고 「뒤로」 → 앞 층이 아니라 목록
await btn('다 찍었어요').click();
await page.getByTestId('capture-start').waitFor();
await page.goto(`${url}#/`);
await page.getByTestId('project-row').first().waitFor();
await page.goto(`${url}#/p/${ids.pid}?sheet=${ids.s8}`);
await page.getByTestId('capture-start').click();
await ready();
await Promise.all([page.waitForEvent('filechooser'), btn('휴대폰 카메라 앱').click()]);
await page.getByRole('tab', { name: /^7층/ }).click();
await page.waitForFunction((id) => location.hash.includes(id), ids.s7);
await page.waitForTimeout(400);
await page.goBack();
await page.waitForTimeout(400);
ok('⑯ 「뒤로」 한 번에 점검 목록으로', !page.url().includes('/p/'), page.url());

d = await load();
const thumbs = await page.evaluate(async (pid) => (await (await import('/src/lib/db.ts')).loadProjectData(pid)).photos.map((p) => [p.size, p.thumb.size]), ids.pid);
ok('찍은 사진마다 작은 그림이 따로', thumbs.every(([a, b]) => b > 500 && b < a), JSON.stringify(thumbs));
ok('사진은 모두 원본 그림(jpeg)', d.photos.every((p) => p.mime === 'image/jpeg' && p.size > 1000));
ok('화면 오류 없음', errors.length === 0, errors.join(' | '));
console.log(`\n${pass}/${pass + fail} 통과`);
await browser.close();
process.exit(fail ? 1 : 0);
