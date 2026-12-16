// 앱 안 카메라 확대·축소 + 기록 「저장하고 닫기」 확인(2026-12-14 사장님 「멀리 있는 걸 가까이, 가까이 있는 걸 멀리」·「저장을 안 누르니까 입력이 된지 모르겠어」)
//   진짜 Edge + 가짜 카메라. 가짜 카메라에는 자체 확대가 없어서:
//   ① 화면 확대(가짜 카메라 그대로): 1·2·4× 단추, 2× → 미리 보기 2배·찍은 사진은 보이는 만큼 잘림, 휠·두 손가락으로 배율 바뀜, 1× → 전체
//   ② 카메라 자체 확대(능력을 흉내): 1·2·4·8× 단추, 4× → 카메라에 zoom 4(미리 보기는 그대로)·사진은 잘리지 않음, 불 켜기에 zoom 같이,
//      0.6~ 기기는 「0.6×」 넓게 단추, 카메라가 확대를 거절하면 화면 확대로
//   ③ 렌즈 바꾸기(뒤쪽 렌즈 둘을 흉내): 「렌즈 1/2」 → 「렌즈 2/2 넓게」, 바꾼 뒤에도 찍힘
//   ④ 저장 표시: 빈 기록 안내 → 위치 적기 → 「저장하는 중…」→ 「✓ 이 휴대폰에 저장됨」, 적자마자 「저장하고 닫기」해도 저장됨·알림,
//      사진이 생기면 「저장하고 닫기」가 주 단추, 위 「목록으로」로 닫아도 알림
//   ⑤ 375px: 카메라 아래 줄·기록 창이 옆으로 넘치지 않고 13px 미만 글자 없음
// 사용: npm run dev (다른 창, 5180) → node scripts/zoom-save-check.mjs [주소]
// 실제 휴대폰 확대 화질·렌즈 이름은 이 스크립트로 대신할 수 없다.
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const url = process.argv[2] ?? 'http://127.0.0.1:5180/';
const outDir = 'test-output/zoom-save-check';
mkdirSync(outDir, { recursive: true });
const results = [];
const ok = (name, pass, detail) => {
  results.push({ name, pass: !!pass, detail });
  console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}${detail !== undefined ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
};

const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
const errors = [];

async function newPage(init) {
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, permissions: ['camera'], hasTouch: true });
  if (init) await ctx.addInitScript(init.fn, init.arg);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(url);
  return page;
}

/** 도면 없는 곳 하나 + 기록 하나(위치 이름 location) */
async function seed(page, location = '정문') {
  return page.evaluate(async (loc) => {
    const db = await import('/src/lib/db.ts');
    const p = await db.createProject('확대 시험', '2026-12-14');
    const now = Date.now();
    const sheet = { id: db.newId(), projectId: p.id, name: '외부', order: 0, kind: 'noplan', mime: '', width: 0, height: 0, blob: new Blob([]), createdAt: now, updatedAt: now };
    await db.putSheet(sheet);
    const pin = { id: db.newId(), projectId: p.id, sheetId: sheet.id, number: 1, x: 0.5, y: 0.5, location: loc, memo: '', createdAt: now, updatedAt: now };
    await db.putPin(pin);
    return { pid: p.id, sid: sheet.id, pinId: pin.id };
  }, location);
}

async function openCamera(page) {
  await page.getByRole('button', { name: /^사진 찍기/ }).click();
  await page.waitForFunction(() => document.querySelector('.cam video')?.videoWidth > 0, null, { timeout: 15000 });
  await page.locator('.cam-zoom').waitFor({ timeout: 10000 });
}

const photoSizes = (page, pinId) =>
  page.evaluate(async (id) => {
    const db = await import('/src/lib/db.ts');
    const photos = (await (await db.getDb()).getAll('photos')).filter((p) => p.pinId === id).sort((a, b) => a.createdAt - b.createdAt);
    const out = [];
    for (const p of photos) {
      const b = await createImageBitmap(p.blob);
      out.push({ w: b.width, h: b.height });
    }
    return out;
  }, pinId);

const chipLabels = (page) => page.locator('.cam-zoom .cam-chip:not(.cam-lens)').allTextContents();
const pressed = (page) => page.locator('.cam-zoom .cam-chip[aria-pressed="true"]').allTextContents();
const videoTransform = (page) => page.evaluate(() => document.querySelector('.cam video').style.transform || '');
const zoomNow = (page) => page.locator('[data-testid="cam-zoom-now"]').textContent({ timeout: 1000 }).catch(() => '');
const shoot = async (page, n) => {
  const before = (await page.locator('.cam-count').textContent()) ?? '';
  await page.getByRole('button', { name: '찍기', exact: true }).click();
  await page.waitForFunction((want) => (document.querySelector('.cam-count')?.textContent ?? '').includes(`${want}장 저장됨`), n, { timeout: 15000 });
  return before;
};
const layout = (page, sel) =>
  page.evaluate((s) => {
    const root = document.querySelector(s);
    if (!root) return { missing: true };
    const vw = document.documentElement.clientWidth;
    let overflow = [];
    let small = [];
    for (const el of root.querySelectorAll('*')) {
      const r = el.getBoundingClientRect();
      if (r.width && (r.right > vw + 1 || r.left < -1) && !el.closest('.cam-stage')) overflow.push(el.className || el.tagName);
      if ([...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) {
        const fs = parseFloat(getComputedStyle(el).fontSize);
        if (fs < 13 && r.width) small.push(`${el.tagName}:${fs}`);
      }
    }
    return { overflow: overflow.slice(0, 5), small: small.slice(0, 5) };
  }, sel);

// ── ① 화면 확대 ─────────────────────────────
{
  const page = await newPage();
  const ids = await seed(page);
  await page.goto(`${url}#/p/${ids.pid}?sheet=${ids.sid}&pin=${ids.pinId}`);
  await openCamera(page);
  const v = await page.evaluate(() => {
    const el = document.querySelector('.cam video');
    return { w0: el.videoWidth, h0: el.videoHeight, vw: el.clientWidth, vh: el.clientHeight };
  });
  ok('① 화면 확대: 단추 1×·2×·4×, 처음은 1×', JSON.stringify(await chipLabels(page)) === '["1×","2×","4×"]' && JSON.stringify(await pressed(page)) === '["1×"]', await chipLabels(page));
  ok('① 휴대폰 카메라 앱 길이 카메라 안에 보임', await page.locator('.cam').getByRole('button', { name: '휴대폰 카메라 앱으로', exact: true }).isVisible());
  const lay = await layout(page, '.cam');
  ok('① 375px 카메라: 옆으로 넘침 없음·13px 미만 없음', !lay.overflow.length && !lay.small.length, lay);
  await page.screenshot({ path: `${outDir}/1-cam-1x.png` });
  // 1× 로 한 장(전체)
  await shoot(page, 1);
  // 2× → 미리 보기 2배, 사진은 보이는 만큼
  await page.getByRole('button', { name: '2× 확대' }).click();
  const hint2 = await page.locator('.cam-hint').textContent();
  ok('① 화면 확대 중엔 「사진이 작아져요」 안내', hint2.includes('화면 확대는 사진이 작아져요'), hint2);
  ok('① 2× 누르면 미리 보기 2배·배율 표시 「2× 화면 확대」', (await videoTransform(page)) === 'scale(2)' && (await zoomNow(page)) === '2× 화면 확대' && JSON.stringify(await pressed(page)) === '["2×"]', {
    t: await videoTransform(page),
    now: await zoomNow(page),
  });
  await page.screenshot({ path: `${outDir}/1-cam-2x.png` });
  await shoot(page, 2);
  // 휠로 더 키움
  await page.locator('.cam-stage').hover();
  await page.mouse.wheel(0, -300);
  await page.waitForTimeout(200);
  const afterWheel = await zoomNow(page);
  ok('① 휠로 배율이 커짐(2× 넘게)', parseFloat(afterWheel) > 2, afterWheel);
  // 두 손가락(포인터 둘)으로 오므려 줄임
  await page.evaluate(() => {
    const el = document.querySelector('.cam-stage');
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const ev = (type, id, x) => el.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', clientX: x, clientY: cy, bubbles: true, isPrimary: id === 1 }));
    ev('pointerdown', 1, cx - 120);
    ev('pointerdown', 2, cx + 120);
    for (let i = 1; i <= 10; i++) {
      ev('pointermove', 1, cx - 120 + i * 9);
      ev('pointermove', 2, cx + 120 - i * 9);
    }
    ev('pointerup', 1, cx - 30);
    ev('pointerup', 2, cx + 30);
  });
  await page.waitForTimeout(200);
  const afterPinch = await zoomNow(page);
  ok('① 두 손가락으로 오므리면 배율이 작아짐', parseFloat(afterPinch || '1') < parseFloat(afterWheel), { afterWheel, afterPinch });
  // 1× 로 돌아오면 확대 없음
  await page.getByRole('button', { name: '1× 확대' }).click();
  ok('① 1× 누르면 확대 풀림', (await videoTransform(page)) === '' && (await zoomNow(page)) === '', await videoTransform(page));
  await page.getByRole('button', { name: '다 찍었어요' }).click();
  await page.locator('.cam').waitFor({ state: 'detached', timeout: 15000 });
  const sizes = await photoSizes(page, ids.pinId);
  const s = Math.min(v.vw / v.w0, v.vh / v.h0);
  const expW = Math.round(v.w0 * Math.min(1, v.vw / (v.w0 * s * 2)));
  const expH = Math.round(v.h0 * Math.min(1, v.vh / (v.h0 * s * 2)));
  ok('① 1× 사진 = 카메라 그림 전체', sizes[0] && sizes[0].w === v.w0 && sizes[0].h === v.h0, { got: sizes[0], v });
  ok('① 2× 사진 = 미리 보기에 보이던 가운데만(늘리지 않음)', sizes[1] && Math.abs(sizes[1].w - expW) <= 1 && Math.abs(sizes[1].h - expH) <= 1 && sizes[1].w < v.w0, { got: sizes[1], expW, expH });
  // ④ 저장 표시: 사진이 생기면 「저장하고 닫기」가 주 단추, 사진 찍기는 보조
  const state = await page.locator('[data-testid="save-state"]').textContent();
  ok('④ 저장 상태 줄: 사진 2장·위치 이름', /✓ 이 휴대폰에 저장됨 — 사진 2장 · 위치 「정문」/.test(state ?? ''), state);
  const saveBtnPrimary = await page.locator('[data-testid="pin-save"]').evaluate((b) => b.classList.contains('btn-primary'));
  const camBtnSecondary = await page.getByRole('button', { name: /^사진 찍기/ }).evaluate((b) => b.classList.contains('btn-secondary'));
  ok('④ 사진이 있으면 「저장하고 닫기」가 주 단추(사진 찍기는 보조)', saveBtnPrimary && camBtnSecondary);
  await page.screenshot({ path: `${outDir}/4-record-saved.png`, fullPage: false });
  await page.locator('[data-testid="pin-save"]').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${outDir}/4-record-bottom.png` });
  await page.locator('[data-testid="pin-save"]').click();
  // 저장은 잠깐 걸린다 — 앞 알림(「사진 2장 저장됨」)이 아니라 새 알림을 기다린다
  await page.locator('.toast', { hasText: '기록 1번 저장됨' }).first().waitFor({ timeout: 5000 }).catch(() => {});
  const toast = await page.locator('.toast').first().textContent({ timeout: 5000 }).catch(() => '');
  ok('④ 「저장하고 닫기」 → 창이 닫히고 「기록 1번 저장됨 — 사진 2장 · 정문」', toast === '기록 1번 저장됨 — 사진 2장 · 정문' && !(await page.locator('.sheet-panel').count()), toast);
  await page.context().close();
}

// ── ② 카메라 자체 확대(능력 흉내) ────────────────
const hwInit = {
  fn: (cfg) => {
    window.__zoomCalls = [];
    window.__zoomFail = false;
    const proto = MediaStreamTrack.prototype;
    const caps = proto.getCapabilities;
    const sets = proto.getSettings;
    const apply = proto.applyConstraints;
    proto.getCapabilities = function () {
      const c = caps ? caps.call(this) : {};
      return this.kind === 'video' ? { ...c, zoom: { min: cfg.min, max: cfg.max, step: 0.1 }, torch: true } : c;
    };
    proto.getSettings = function () {
      const s = sets.call(this);
      return this.kind === 'video' ? { ...s, zoom: this.__z ?? 1 } : s;
    };
    proto.applyConstraints = function (c) {
      const set = c?.advanced?.[0];
      if (set && ('zoom' in set || 'torch' in set)) {
        window.__zoomCalls.push(set);
        if (window.__zoomFail && 'zoom' in set && set.zoom !== 1) return Promise.reject(new DOMException('no', 'OverconstrainedError'));
        if ('zoom' in set) this.__z = set.zoom;
        return Promise.resolve();
      }
      return apply.call(this, c);
    };
  },
};
{
  const page = await newPage({ ...hwInit, arg: { min: 1, max: 8 } });
  const ids = await seed(page);
  await page.goto(`${url}#/p/${ids.pid}?sheet=${ids.sid}&pin=${ids.pinId}`);
  await openCamera(page);
  const v = await page.evaluate(() => ({ w0: document.querySelector('.cam video').videoWidth, h0: document.querySelector('.cam video').videoHeight }));
  ok('② 카메라 자체 확대: 단추 1×·2×·4×·8×', JSON.stringify(await chipLabels(page)) === '["1×","2×","4×","8×"]', await chipLabels(page));
  await page.getByRole('button', { name: '4× 확대' }).click();
  await page.waitForTimeout(200);
  let calls = await page.evaluate(() => window.__zoomCalls);
  ok('② 4× → 카메라에 zoom 4, 미리 보기는 그대로(화면 확대 안 함)', calls.at(-1)?.zoom === 4 && (await videoTransform(page)) === '' && (await zoomNow(page)) === '4×', { calls, t: await videoTransform(page) });
  await page.getByRole('button', { name: '불 켜기' }).click();
  await page.waitForTimeout(200);
  calls = await page.evaluate(() => window.__zoomCalls);
  ok('② 불 켜기에도 확대(zoom 4)를 같이 넣음', calls.at(-1)?.torch === true && calls.at(-1)?.zoom === 4, calls.at(-1));
  await page.getByRole('button', { name: '2× 확대' }).click();
  await page.waitForTimeout(200);
  calls = await page.evaluate(() => window.__zoomCalls);
  ok('② 불 켠 채 2× → zoom 2 + 불 그대로', calls.at(-1)?.zoom === 2 && calls.at(-1)?.torch === true, calls.at(-1));
  await shoot(page, 1);
  const sizes = await photoSizes(page, ids.pinId);
  ok('② 카메라 자체 확대 사진은 잘리지 않음(들어온 그림 그대로)', sizes[0]?.w === v.w0 && sizes[0]?.h === v.h0, { got: sizes[0], v });
  // 앞서 된 적이 있는데 한 값만 거절 → 자체 확대 그대로, 표시만 앞 배율로
  await page.evaluate(() => (window.__zoomFail = true));
  await page.getByRole('button', { name: '8× 확대' }).click();
  await page.waitForTimeout(300);
  ok('② 한 값만 거절하면 자체 확대 그대로·표시는 앞 배율(2×)', JSON.stringify(await chipLabels(page)) === '["1×","2×","4×","8×"]' && (await zoomNow(page)) === '2×' && (await videoTransform(page)) === '', {
    chips: await chipLabels(page),
    now: await zoomNow(page),
  });
  await page.getByRole('button', { name: '다 찍었어요' }).click();
  await page.locator('.cam').waitFor({ state: 'detached', timeout: 15000 });
  await page.context().close();
}
{
  // 처음부터 확대를 거절하는 기기 → 화면 확대로
  const page = await newPage({ ...hwInit, arg: { min: 1, max: 8 } });
  const ids = await seed(page);
  await page.goto(`${url}#/p/${ids.pid}?sheet=${ids.sid}&pin=${ids.pinId}`);
  await page.evaluate(() => (window.__zoomFail = true));
  await openCamera(page);
  await page.evaluate(() => (window.__zoomFail = true));
  await page.getByRole('button', { name: '2× 확대' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.cam-zoom .cam-chip:not(.cam-lens)').length === 3, null, { timeout: 5000 }).catch(() => {});
  ok('② 처음부터 확대를 거절하는 기기는 화면 확대로(1·2·4×, 2× 그대로)', JSON.stringify(await chipLabels(page)) === '["1×","2×","4×"]' && (await videoTransform(page)) === 'scale(2)', {
    chips: await chipLabels(page),
    t: await videoTransform(page),
  });
  await page.getByRole('button', { name: '다 찍었어요' }).click();
  await page.locator('.cam').waitFor({ state: 'detached', timeout: 15000 });
  await page.context().close();
}
{
  const page = await newPage({ ...hwInit, arg: { min: 0.6, max: 10 } });
  const ids = await seed(page);
  await page.goto(`${url}#/p/${ids.pid}?sheet=${ids.sid}&pin=${ids.pinId}`);
  await openCamera(page);
  ok('② 넓게 되는 기기: 0.6× 단추가 맨 앞', JSON.stringify(await chipLabels(page)) === '["0.6×","1×","2×","4×","8×"]', await chipLabels(page));
  await page.getByRole('button', { name: '넓게 0.6×' }).click();
  await page.waitForTimeout(200);
  const calls = await page.evaluate(() => window.__zoomCalls);
  const hint = await page.locator('.cam-hint').textContent();
  ok('② 0.6× → 카메라에 zoom 0.6, 안내에 「0.6×」', calls.at(-1)?.zoom === 0.6 && (await zoomNow(page)) === '0.6×' && hint.includes('「0.6×」'), { last: calls.at(-1), hint });
  const lay = await layout(page, '.cam');
  ok('② 375px 단추 5개 줄도 넘치지 않음·13px 미만 없음', !lay.overflow.length && !lay.small.length, lay);
  await page.screenshot({ path: `${outDir}/2-cam-wide.png` });
  await page.getByRole('button', { name: '다 찍었어요' }).click();
  await page.locator('.cam').waitFor({ state: 'detached', timeout: 15000 });
  await page.context().close();
}

// ── ③ 렌즈 바꾸기(뒤쪽 렌즈 둘 흉내) ─────────────
{
  const page = await newPage({
    fn: () => {
      window.__opened = [];
      const md = navigator.mediaDevices;
      const enumerate = md.enumerateDevices.bind(md);
      const gum = md.getUserMedia.bind(md);
      md.enumerateDevices = async () => {
        const list = await enumerate();
        const cam = list.find((d) => d.kind === 'videoinput');
        if (!cam || !cam.label) return list;
        return [...list, { kind: 'videoinput', deviceId: 'wide-fake', label: '후면 울트라 와이드 카메라', groupId: 'g', toJSON() {} }];
      };
      md.getUserMedia = async (c) => {
        const id = c?.video?.deviceId?.exact;
        window.__opened.push(id ?? 'default');
        if (id === 'wide-fake') return gum({ audio: false, video: true });
        return gum(c);
      };
    },
  });
  const ids = await seed(page);
  await page.goto(`${url}#/p/${ids.pid}?sheet=${ids.sid}&pin=${ids.pinId}`);
  await openCamera(page);
  const lens = page.getByRole('button', { name: '렌즈 바꾸기' });
  await lens.waitFor({ timeout: 5000 }).catch(() => {});
  const t1 = await lens.textContent().catch(() => '');
  ok('③ 뒤쪽 렌즈가 둘이면 「렌즈 1/2」 단추', t1 === '렌즈 1/2', t1);
  await lens.click();
  await page.waitForFunction(() => document.querySelector('.cam-lens')?.textContent === '렌즈 2/2 넓게', null, { timeout: 10000 }).catch(() => {});
  const t2 = await lens.textContent().catch(() => '');
  const opened = await page.evaluate(() => window.__opened);
  ok('③ 누르면 다음 렌즈로 다시 열림 「렌즈 2/2 넓게」', t2 === '렌즈 2/2 넓게' && opened.at(-1) === 'wide-fake', { t2, opened });
  await page.waitForFunction(() => document.querySelector('.cam video')?.videoWidth > 0, null, { timeout: 10000 });
  await shoot(page, 1);
  ok('③ 렌즈를 바꾼 뒤에도 찍혀 저장됨', (await photoSizes(page, ids.pinId)).length === 1);
  const hint = await page.locator('.cam-hint').textContent();
  ok('③ 안내에 「렌즈」 단추', hint.includes('「렌즈」'), hint);
  await page.screenshot({ path: `${outDir}/3-cam-lens.png` });
  await page.getByRole('button', { name: '다 찍었어요' }).click();
  await page.locator('.cam').waitFor({ state: 'detached', timeout: 15000 });
  await page.context().close();
}

// ── ④ 저장 표시(사진 없이) ──────────────────────
{
  const page = await newPage();
  const ids = await seed(page, '');
  await page.goto(`${url}#/p/${ids.pid}?sheet=${ids.sid}&pin=${ids.pinId}`);
  const st = page.locator('[data-testid="save-state"]');
  await st.waitFor();
  ok('④ 빈 기록: 「아직 사진·메모가 없어요」', ((await st.textContent()) ?? '').startsWith('아직 사진·메모가 없어요'), await st.textContent());
  const lay = await layout(page, '.sheet-panel');
  ok('⑤ 375px 기록 창: 옆으로 넘침 없음·13px 미만 없음', !lay.overflow.length && !lay.small.length, lay);
  await page.getByLabel('위치 이름').fill('남자 화장실 천장');
  const during = await st.textContent();
  await page.waitForFunction(() => document.querySelector('[data-testid="save-state"]')?.textContent?.startsWith('✓'), null, { timeout: 5000 }).catch(() => {});
  const afterSave = await st.textContent();
  ok('④ 적는 동안 「저장하는 중…」 → 잠시 뒤 「✓ 이 휴대폰에 저장됨 — 사진 0장 · 위치 「남자 화장실 천장」」', during === '저장하는 중…' && afterSave === '✓ 이 휴대폰에 저장됨 — 사진 0장 · 위치 「남자 화장실 천장」', { during, afterSave });
  const saveBtnSecondary = await page.locator('[data-testid="pin-save"]').evaluate((b) => b.classList.contains('btn-secondary'));
  ok('④ 사진이 없으면 「저장하고 닫기」는 보조(사진 찍기가 주 단추)', saveBtnSecondary);
  // 메모를 적자마자(0.5초 안) 「저장하고 닫기」 → 그래도 저장됨
  await page.getByLabel('메모').fill('천장 얼룩');
  await page.locator('[data-testid="pin-save"]').click();
  const toast = await page.locator('.toast').first().textContent({ timeout: 5000 }).catch(() => '');
  const pin = await page.evaluate(async (id) => (await import('/src/lib/db.ts')).getPin(id), ids.pinId);
  ok('④ 적자마자 닫아도 메모가 저장되고 알림', pin?.memo === '천장 얼룩' && toast === '기록 1번 저장됨 — 사진 0장 · 남자 화장실 천장', { memo: pin?.memo, toast });
  // 위 「목록으로」로 닫아도 알림
  await page.goto(`${url}#/p/${ids.pid}?sheet=${ids.sid}&pin=${ids.pinId}`);
  await st.waitFor();
  await page.locator('.toast').waitFor({ state: 'detached', timeout: 8000 }).catch(() => {});
  await page.getByRole('button', { name: '목록으로', exact: true }).click();
  const toast2 = await page.locator('.toast').first().textContent({ timeout: 5000 }).catch(() => '');
  ok('④ 위 「목록으로」로 닫아도 저장 알림', toast2 === '기록 1번 저장됨 — 사진 0장 · 남자 화장실 천장', toast2);
  // 빈 기록을 닫으면 「비어 있어요」
  const ids2 = await seed(page, '');
  await page.goto(`${url}#/p/${ids2.pid}?sheet=${ids2.sid}&pin=${ids2.pinId}`);
  await st.waitFor();
  // 앞 알림(3초)이 사라진 뒤 눌러 새 알림을 읽는다
  await page.locator('.toast').waitFor({ state: 'detached', timeout: 8000 }).catch(() => {});
  await page.locator('[data-testid="pin-save"]').click();
  const toast3 = await page.locator('.toast').first().textContent({ timeout: 5000 }).catch(() => '');
  ok('④ 빈 기록을 닫으면 「기록 1번은 아직 비어 있어요」', toast3 === '기록 1번은 아직 비어 있어요 — 사진·메모가 없어요', toast3);
  await page.context().close();
}

// ── ④ 저장 실패 → 창이 안 닫히고 안내, 다시 누르면 저장 / 부위만 적은 기록은 「비어 있어요」가 아님 ──
{
  const page = await newPage();
  const ids = await seed(page, '');
  await page.goto(`${url}#/p/${ids.pid}?sheet=${ids.sid}&pin=${ids.pinId}`);
  const st = page.locator('[data-testid="save-state"]');
  await st.waitFor();
  await page.evaluate(() => {
    window.__failPins = 2; // 입력칸을 떠날 때 한 번 + 「저장하고 닫기」에서 한 번
    const orig = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...a) {
      if (this.name === 'pins' && window.__failPins > 0) {
        window.__failPins -= 1;
        throw new DOMException('시험용 저장 실패', 'QuotaExceededError');
      }
      return orig.apply(this, a);
    };
  });
  await page.getByLabel('메모').fill('기둥 균열');
  await page.locator('[data-testid="pin-save"]').click();
  await page.waitForTimeout(600);
  const stillOpen = await page.locator('.sheet-panel').count();
  const failText = await st.textContent();
  const errToast = await page.locator('.toast').first().textContent({ timeout: 3000 }).catch(() => '');
  ok('④ 저장 실패: 창이 닫히지 않고 상태 줄·알림에 「저장하지 못했어요」', stillOpen === 1 && failText.startsWith('저장하지 못했어요') && errToast.startsWith('저장하지 못했어요'), { stillOpen, failText, errToast });
  await page.locator('.toast').waitFor({ state: 'detached', timeout: 8000 }).catch(() => {});
  await page.locator('[data-testid="pin-save"]').click();
  const okToast = await page.locator('.toast').first().textContent({ timeout: 5000 }).catch(() => '');
  const pin = await page.evaluate(async (id) => (await import('/src/lib/db.ts')).getPin(id), ids.pinId);
  ok('④ 다시 누르면 실패했던 메모가 저장되고 닫힘', pin?.memo === '기둥 균열' && !(await page.locator('.sheet-panel').count()) && okToast === '기록 1번 저장됨 — 사진 0장', { memo: pin?.memo, okToast });
  // 입력칸을 떠날 때 한 번만 실패 → 「저장하고 닫기」가 그 저장을 기다렸다 다시 저장하고 닫음(메모가 사라지지 않음)
  const ids3 = await seed(page, '');
  await page.goto(`${url}#/p/${ids3.pid}?sheet=${ids3.sid}&pin=${ids3.pinId}`);
  await st.waitFor();
  await page.evaluate(() => (window.__failPins = 1));
  await page.getByLabel('메모').fill('보 처짐');
  await page.locator('.toast').waitFor({ state: 'detached', timeout: 8000 }).catch(() => {});
  await page.locator('[data-testid="pin-save"]').click();
  await page.waitForFunction(() => !document.querySelector('.sheet-panel'), null, { timeout: 8000 }).catch(() => {});
  const pin3 = await page.evaluate(async (id) => (await import('/src/lib/db.ts')).getPin(id), ids3.pinId);
  const t3 = await page.locator('.toast').first().textContent({ timeout: 3000 }).catch(() => '');
  ok('④ 한 번 실패한 메모도 「저장하고 닫기」가 다시 저장(사라지지 않음)', pin3?.memo === '보 처짐' && !(await page.locator('.sheet-panel').count()) && t3 === '기록 1번 저장됨 — 사진 0장', { memo: pin3?.memo, t3 });
  // 부위만 고른 기록
  const ids2 = await seed(page, '');
  await page.goto(`${url}#/p/${ids2.pid}?sheet=${ids2.sid}&pin=${ids2.pinId}`);
  await st.waitFor();
  await page.getByRole('button', { name: '천정', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[data-testid="save-state"]')?.textContent?.includes('부위'), null, { timeout: 5000 }).catch(() => {});
  const partsState = await st.textContent();
  await page.locator('.toast').waitFor({ state: 'detached', timeout: 8000 }).catch(() => {});
  await page.locator('[data-testid="pin-save"]').click();
  const partsToast = await page.locator('.toast').first().textContent({ timeout: 5000 }).catch(() => '');
  ok('④ 부위만 고른 기록: 상태 줄에 「부위」, 닫으면 「저장됨」(비어 있어요 아님)', partsState === '✓ 이 휴대폰에 저장됨 — 사진 0장 · 부위' && partsToast === '기록 1번 저장됨 — 사진 0장', { partsState, partsToast });
  await page.context().close();
}

ok('콘솔 오류 없음', errors.length === 0, errors.slice(0, 5));
const failed = results.filter((r) => !r.pass);
writeFileSync(`${outDir}/result.json`, JSON.stringify({ results, errors }, null, 1));
console.log(`\n${results.length - failed.length}/${results.length} 통과`);
await browser.close();
process.exit(failed.length ? 1 : 0);
