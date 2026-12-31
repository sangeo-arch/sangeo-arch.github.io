// 60대 사용자 눈으로 화면 재기(2026-12-19 사장님 「사용자가 60대인 걸 감안해 최대한 단순하게, 5회 이상 재검토」)
//   현장 앱(휴대폰 375×740·손가락)과 사무실 화면(휴대폰 375·PC 1366)의 주요 화면을 차례로 열어 화면마다:
//   ① 글자 크기: 13px 미만(금지)·16px 미만(노안에 작음)
//   ② 누르는 칸: 높이나 너비 44px 미만(국제 접근성 지침 AAA·애플 기준), 단추(.btn) 높이 48px 미만
//   ③ 글자와 바탕의 밝기 차이: 4.5배 미만(지침 AA 미달) · 7배 미만(노안 권장 AAA 미달, 참고만)
//   ④ 옆으로 넘침 · ⑤ 처음 보이는 칸 안의 누를 것 수(많을수록 헷갈림) · 주 단추 수 · ⑥ 영어 낱말
//   결과: test-output/senior-ux/ 에 화면 그림(375 는 처음 보이는 칸·전체 둘 다)과 report.json · report.txt
// 사용: npm run fake-server · npx vite --host 127.0.0.1 --port 5180 --mode fake --strictPort 를 켠 뒤
//       node scripts/senior-ux-check.mjs [앱 주소]   (5190 을 다른 세션이 쓰면 세 곳 모두 FAKE_PORT=5191)
//       화면을 크게 해 쓰는 휴대폰처럼 좁은 폭으로 재기: W=320 H=568 · 한쪽만: ONLY=field 또는 ONLY=office (그림은 test-output/senior-ux-320-field/ 처럼)
// 숫자는 「고칠 후보」를 찾는 것이고 통과·실패 시험이 아니다 — 그림을 사람이 같이 본다.
import { chromium } from 'playwright-core';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fakeProfile } from './fake-profile.mjs';

const APP = process.argv[2] ?? 'http://127.0.0.1:5180/';
const cfg = fakeProfile();
const FAKE = new URL(cfg.apiUrl).origin;
const USER = process.env.FAKE_USER ?? 'tester';
const PASS = process.env.FAKE_PASS ?? 'fake-password-1234';
const PW = +(process.env.W ?? 375);
const PH = +(process.env.H ?? 740);
const ONLY = process.env.ONLY ?? '';
const out = resolve(`test-output/senior-ux${PW === 375 ? '' : `-${PW}`}${ONLY && `-${ONLY}`}`);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const T = (path) => fetch(`${FAKE}/__test/${path}`, { method: 'POST', headers: { 'x-fake-test': '1' } }).then((r) => r.json());
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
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
const id = (p) => `${p}-${randomUUID()}`;

// ── 화면 재기(브라우저 안) ──
function measureInPage() {
  const lum = (c) => {
    const m = c.match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/);
    if (!m) return null;
    const a = m[4] === undefined ? 1 : +m[4];
    const ch = [+m[1], +m[2], +m[3]].map((v) => {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return { L: 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2], a, rgb: [+m[1], +m[2], +m[3]] };
  };
  const bgOf = (el) => {
    for (let e = el; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.backgroundImage && s.backgroundImage !== 'none') return null; // 그림 위 글자는 재지 않음
      const c = lum(s.backgroundColor);
      if (c && c.a > 0.5) return c;
    }
    return lum('rgb(255,255,255)');
  };
  const ratio = (a, b) => (Math.max(a.L, b.L) + 0.05) / (Math.min(a.L, b.L) + 0.05);
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    if (el.checkVisibility && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    return true;
  };
  const label = (el) => (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || el.value || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 40);
  const res = { tiny: [], small: [], lowContrast: [], weakContrast: [], smallTargets: [], shortButtons: [], english: [], overflow: 0, firstViewTargets: 0, primary: 0, minFont: 99 };
  const seenText = new Set();
  // 글자
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n.textContent.replace(/\s+/g, ' ').trim();
    if (!t) continue;
    const el = n.parentElement;
    if (!el || !shown(el) || el.closest('script,style,noscript')) continue;
    const s = getComputedStyle(el);
    const fs = parseFloat(s.fontSize);
    const key = `${el.tagName}|${t.slice(0, 30)}`;
    if (seenText.has(key)) continue;
    seenText.add(key);
    res.minFont = Math.min(res.minFont, fs);
    const snip = `${fs}px «${t.slice(0, 36)}»`;
    if (fs < 13) res.tiny.push(snip);
    else if (fs < 16) res.small.push(snip);
    const fg = lum(s.color);
    const bg = bgOf(el);
    if (fg && bg && fg.a > 0.5) {
      const r = ratio(fg, bg);
      const big = fs >= 24 || (fs >= 18.66 && +s.fontWeight >= 700);
      if (r < (big ? 3 : 4.5)) res.lowContrast.push(`${r.toFixed(2)} ${s.color}/${bg.rgb.join(',')} «${t.slice(0, 30)}»`);
      else if (r < 7) res.weakContrast.push(`${r.toFixed(1)} «${t.slice(0, 24)}»`);
    }
    for (const w of t.match(/[A-Za-z][A-Za-z.]+/g) ?? []) if (!/^(PC|PDF|zip|ZIP|CSV|JPG|PNG|HEIC|px|mm|MB|GB|KB|Wi-Fi|OK)$/.test(w)) res.english.push(`${w} «${t.slice(0, 30)}»`);
  }
  // 누를 것
  const tappables = document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, summary, [role=button], [role=tab], label:has(input[type=checkbox]), label:has(input[type=radio])');
  const vh = window.innerHeight;
  for (const el of tappables) {
    if (!shown(el)) continue;
    if (el.matches('input[type=checkbox], input[type=radio]') && el.closest('label')) continue; // 감싼 label 로 잰다
    const r = el.getBoundingClientRect();
    if (r.top < vh && r.bottom > 0) res.firstViewTargets += 1;
    if (r.height < 44 || r.width < 44) res.smallTargets.push(`${Math.round(r.width)}×${Math.round(r.height)} ${el.tagName.toLowerCase()}${el.className ? '.' + String(el.className).split(' ')[0] : ''} «${label(el)}»`);
    if (el.classList.contains('btn') && r.height < 48) res.shortButtons.push(`${Math.round(r.height)}px «${label(el)}»`);
    if (el.classList.contains('btn-primary')) res.primary += 1;
  }
  res.overflow = document.documentElement.scrollWidth - window.innerWidth;
  return res;
}

const report = [];
let n = 0;
async function measure(pg, name) {
  n += 1;
  const tag = `${String(n).padStart(2, '0')}-${name}`;
  await pg.waitForTimeout(250);
  const W = pg.viewportSize().width;
  await pg.screenshot({ path: resolve(out, `${tag}.png`) });
  if (W < 800) await pg.screenshot({ path: resolve(out, `${tag}-full.png`), fullPage: true });
  const m = await pg.evaluate(measureInPage);
  report.push({ screen: tag, width: W, ...m });
  const pad = (s) => s.padEnd(34);
  console.log(
    `${pad(tag)} 최소글자 ${m.minFont}px · 13px↓ ${m.tiny.length} · 16px↓ ${m.small.length} · 대비부족 ${m.lowContrast.length} · 44px↓칸 ${m.smallTargets.length} · 낮은단추 ${m.shortButtons.length} · 넘침 ${m.overflow} · 첫칸 누를것 ${m.firstViewTargets} · 주단추 ${m.primary} · 영어 ${m.english.length}`,
  );
}
const safe = async (name, fn) => {
  try {
    await fn();
  } catch (e) {
    console.log(`!! ${name} 못 감: ${String(e).split('\n')[0]}`);
    report.push({ screen: `(못 감) ${name}`, error: String(e).split('\n')[0] });
  }
};

// ── 시험 자료(모두 지어낸 값) ──
await T('reset');
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
const painter = await (await browser.newContext()).newPage();
await painter.setContent('<canvas></canvas>');
const jpeg = async (w, h, hue) =>
  Buffer.from(
    await painter.evaluate(
      ([w, h, hue]) => {
        const c = document.querySelector('canvas');
        c.width = w;
        c.height = h;
        const g = c.getContext('2d');
        g.fillStyle = `hsl(${hue} 40% 70%)`;
        g.fillRect(0, 0, w, h);
        g.fillStyle = '#173541';
        g.fillRect(w * 0.2, h * 0.3, w * 0.6, h * 0.1);
        return c.toDataURL('image/jpeg', 0.8).split(',')[1];
      },
      [w, h, hue],
    ),
    'base64',
  );
const PID = id('proj');
const SHEET = id('sheet');
const PINS = [id('pin'), id('pin')];
const PHOTOS = [0, 0, 1].map((pin, i) => ({ id: id('photo'), pinId: PINS[pin], hue: i * 60 }));
const files = [];
for (const ph of PHOTOS) {
  const big = await jpeg(1200, 900, ph.hue);
  const small = await jpeg(320, 240, ph.hue);
  ph.size = big.length;
  files.push({ kind: 'photo', id: ph.id, bytes: big, mime: 'image/jpeg' }, { kind: 'thumb', id: ph.id, bytes: small, mime: 'image/jpeg' });
}
for (const f of files) Object.assign(f, { size: f.bytes.length, sha256: sha(f.bytes) });
const now = Date.now();
await api('PUT', `/p/${PID}/field`, {
  project: { id: PID, name: '한빛빌딩 정기점검', date: '2026-12-19', createdAt: now, updatedAt: now, metaUpdatedAt: now },
  sheets: [{ id: SHEET, name: '지하1층', order: 0, kind: 'noplan', mime: '', width: 0, height: 0, createdAt: now, updatedAt: now }],
  pins: [
    { id: PINS[0], sheetId: SHEET, number: 1, x: 0.5, y: 0.5, location: '기계실 앞', parts: ['균열', '벽'], memo: '균열 폭 0.3mm', createdAt: now, updatedAt: now },
    { id: PINS[1], sheetId: SHEET, number: 2, x: 0.5, y: 0.5, location: '계단실', memo: '', createdAt: now, updatedAt: now },
  ],
  photos: PHOTOS.map((p) => ({ id: p.id, pinId: p.pinId, mime: 'image/jpeg', origName: 'IMG.jpg', size: p.size, takenAt: now, createdAt: now, updatedAt: now })),
  audios: [],
  tombstones: [],
  files: files.map(({ bytes, ...f }) => f),
});
for (const f of files) {
  const t = await api('POST', `/p/${PID}/files/upload-url`, { kind: f.kind, id: f.id, sha256: f.sha256, size: f.size, mime: f.mime });
  if (!t.done) {
    const r = await fetch(t.url, { method: 'PUT', headers: t.headers, body: f.bytes });
    if (!r.ok) throw new Error(`PUT ${r.status}`);
    await api('POST', `/p/${PID}/files/done`, { kind: f.kind, id: f.id, sha256: f.sha256, size: f.size });
  }
}
await api('PATCH', `/p/${PID}/building`, { building: { roadAddress: '서울특별시 중구 예시대로 123', name: '한빛빌딩', mainUse: '업무시설', floors: '지하 1층, 지상 5층' } });
await api('PUT', `/p/${PID}/prior`, { base: 0, items: [{ id: 'prior-0000001', tags: [], text: '3.2.2 배수 불량 — 지하 주차장 바닥 물 고임' }, { id: 'prior-0000002', tags: [], text: '3.4.3 옥상 난간 높이 부족' }] }).catch((e) => console.log('지난번 지적 넣기 건너뜀:', String(e).slice(0, 120)));
for (let i = 2; i <= 4; i++) {
  const p = id('proj');
  await api('PUT', `/p/${p}/field`, { project: { id: p, name: `예시빌딩 ${i}호`, date: `2025-0${i}-1${i}`, createdAt: now, updatedAt: now, metaUpdatedAt: now } });
}

/** 앞 화면(카메라·덮은 화면)이 남지 않게 빈 쪽을 거쳐 새로 연다 */
const open = async (pg, path) => {
  await pg.goto('about:blank');
  await pg.goto(`${APP}${path}`);
};

async function login(pg) {
  await pg.getByLabel('아이디').fill(USER);
  await pg.getByLabel('비밀번호', { exact: true }).fill(PASS);
  await pg.getByRole('button', { name: '들어가기' }).last().click();
}

// ── 현장 앱(휴대폰) ──
if (ONLY !== 'office') {
  const ctx = await browser.newContext({ viewport: { width: PW, height: PH }, hasTouch: true, isMobile: true, permissions: ['camera'] });
  const pg = await ctx.newPage();
  pg.setDefaultTimeout(10000);
  await pg.goto(APP);
  await pg.getByRole('heading', { name: '현장 점검 기록' }).waitFor();
  await measure(pg, '현장-처음화면-빈');
  await safe('들어가기', async () => {
    await pg.getByRole('button', { name: '들어가기' }).first().click();
    await pg.getByLabel('아이디').waitFor();
    await measure(pg, '현장-들어가기');
    await login(pg);
    await pg.getByRole('heading', { name: '현장 점검 기록' }).waitFor();
  });
  await safe('집 목록', async () => {
    await pg.getByTestId('project-row').first().waitFor({ timeout: 15000 });
    await measure(pg, '현장-집목록');
    await pg.getByRole('button', { name: /^그 밖의 기능/ }).click();
    await measure(pg, '현장-집목록-그밖의기능');
    await pg.getByTestId('project-row').filter({ hasText: '한빛빌딩' }).first().getByRole('button').click();
    await pg.waitForFunction(() => /#\/p\//.test(location.hash), null, { timeout: 30000 });
  });
  // 도면이 있는 점검은 이 휴대폰에서 만든다(사진·핀 포함)
  const ids = await pg.evaluate(async () => {
    const db = await import('/src/lib/db.ts');
    const p = await db.createProject('한빛빌딩 별관', '2026-12-19');
    const out = { pid: p.id, sheets: [] };
    const now = Date.now();
    for (const [i, name] of ['지하1층', '1층', '2층'].entries()) {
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
      const blob = await c.convertToBlob({ type: 'image/png' });
      const id = db.newId();
      out.sheets.push(id);
      await db.putSheet({ id, projectId: p.id, name, order: i, kind: 'plan', mime: 'image/png', width: 1200, height: 800, blob, createdAt: now, updatedAt: now });
    }
    const pin = { id: db.newId(), projectId: p.id, sheetId: out.sheets[1], number: 1, x: 0.3, y: 0.4, location: '복도', memo: '천장 누수 흔적', parts: ['누수', '천정'], createdAt: now, updatedAt: now };
    await db.putPin(pin);
    out.pin = pin.id;
    const c = new OffscreenCanvas(800, 600);
    const g = c.getContext('2d');
    g.fillStyle = '#9ab';
    g.fillRect(0, 0, 800, 600);
    const blob = await c.convertToBlob({ type: 'image/jpeg' });
    await db.addPhoto({ id: db.newId(), projectId: p.id, pinId: pin.id, blob, thumb: blob, mime: 'image/jpeg', origName: 'a.jpg', size: blob.size, takenAt: now, createdAt: now });
    return out;
  });
  await safe('처음 화면(점검 있음)', async () => {
    await open(pg, '#/');
    await pg.getByTestId('project-row').first().waitFor();
    await measure(pg, '현장-처음화면-점검있음');
  });
  await safe('층 화면', async () => {
    await open(pg, `#/p/${ids.pid}?sheet=${ids.sheets[1]}`);
    await pg.getByTestId('capture-start').waitFor();
    await measure(pg, '현장-층화면');
  });
  await safe('핀 놓을 자리 누르기', async () => {
    await pg.getByRole('button', { name: '핀 놓고 사진 찍기' }).click();
    await pg.waitForTimeout(300);
    await measure(pg, '현장-핀놓을자리');
  });
  await safe('지난번 지적(받은 점검)', async () => {
    await open(pg, '#/');
    await pg.getByTestId('project-row').filter({ hasText: '한빛빌딩 정기점검' }).click();
    await pg.waitForTimeout(800);
    await measure(pg, '현장-받은점검-도면없는곳');
    if (await pg.getByTestId('prior-strip').count()) {
      await pg.getByTestId('prior-strip').click();
      await pg.waitForTimeout(400);
      await measure(pg, '현장-지난번지적');
      await pg.keyboard.press('Escape');
    }
  });
  await safe('카메라', async () => {
    await open(pg, `#/p/${ids.pid}?sheet=${ids.sheets[1]}`);
    await pg.getByTestId('capture-start').click();
    await pg.waitForFunction(() => {
      const v = document.querySelector('.cam video');
      return v && v.videoWidth > 0 && !document.querySelector('.cam-shutter').disabled;
    });
    await measure(pg, '현장-카메라');
    await pg.getByRole('button', { name: '찍기', exact: true }).click();
    await pg.locator('.cam-title', { hasText: '1장 저장됨' }).waitFor();
    await measure(pg, '현장-카메라-1장');
    await pg.getByRole('button', { name: '다른 층', exact: true }).click();
    await pg.locator('.floor-grid').waitFor();
    await measure(pg, '현장-카메라-다른층');
    await pg.locator('.floor-grid').getByRole('button', { name: /^1층/ }).click();
    const pinBtn = pg.getByRole('button', { name: /이 사진에 핀/ });
    if (await pinBtn.count()) {
      await pinBtn.first().click();
      await pg.waitForTimeout(400);
      await measure(pg, '현장-카메라-이사진에핀');
      const img = await pg.locator('.cam-cover .plan img.sheet').last().boundingBox();
      if (img) {
        await pg.touchscreen.tap(img.x + img.width * 0.6, img.y + img.height * 0.5);
        await pg.waitForTimeout(500);
        await measure(pg, '현장-카메라-분류고르기');
      }
    }
  });
  await safe('기록 창', async () => {
    await open(pg, `#/p/${ids.pid}?sheet=${ids.sheets[1]}&pin=${ids.pin}`);
    await pg.getByTestId('save-state').waitFor();
    await measure(pg, '현장-기록창');
    const more = pg.locator('details.field-more summary');
    if (await more.count()) {
      await more.first().click();
      await measure(pg, '현장-기록창-더적기');
    }
  });
  await safe('사진 크게 보기', async () => {
    await open(pg, `#/p/${ids.pid}?sheet=${ids.sheets[1]}`);
    await pg.getByTestId('capture-start').waitFor();
    const th = pg.locator('.strip-row .thumb').first();
    if (await th.count()) {
      await th.click();
      await pg.waitForTimeout(400);
      await measure(pg, '현장-사진크게');
    }
  });
  await safe('나가기 전 확인', async () => {
    await open(pg, `#/p/${ids.pid}?sheet=${ids.sheets[1]}`);
    await pg.getByTestId('capture-start').waitFor();
    await pg.getByRole('button', { name: '점검 목록으로' }).click();
    await pg.getByTestId('leave-check').waitFor({ timeout: 4000 });
    await measure(pg, '현장-나가기전확인');
  });
  await safe('층 고치기', async () => {
    await open(pg, `#/p/${ids.pid}/sheets`);
    await pg.getByTestId('sheet-row').first().waitFor();
    await measure(pg, '현장-층고치기');
  });
  await safe('PC로 보내기', async () => {
    await open(pg, `#/p/${ids.pid}/send`);
    await pg.waitForTimeout(800);
    await measure(pg, '현장-PC로보내기');
  });
  await safe('사무실 정리(휴대폰 안)', async () => {
    await open(pg, `#/p/${ids.pid}/office`);
    await pg.waitForTimeout(800);
    await measure(pg, '현장-사무실정리');
  });
  await ctx.close();
}

// ── 사무실 화면(휴대폰 375 · PC 1366) ──
for (const [W, H, touch] of ONLY === 'field' ? [] : [
  [PW, PH, true],
  [1366, 860, false],
]) {
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, hasTouch: touch, isMobile: touch });
  const pg = await ctx.newPage();
  pg.setDefaultTimeout(10000);
  const tag = W < 800 ? '사무실폰' : '사무실PC';
  await pg.goto(`${APP}#/d`);
  await pg.getByRole('button', { name: '들어가기' }).first().click();
  await login(pg);
  await pg.getByTestId('dash-row').first().waitFor({ timeout: 15000 });
  await measure(pg, `${tag}-목록`);
  // 집 등록은 PC 에서만
  if (!touch) await safe(`${tag} 집 등록하기`, async () => {
    await pg.getByRole('button', { name: '집 등록하기' }).click();
    await pg.getByLabel('건물 이름', { exact: true }).waitFor();
    await measure(pg, `${tag}-집등록`);
    await pg.getByRole('button', { name: '그만두기' }).click();
    await pg.goto(`${APP}#/d/${PID}/setup`);
    await pg.getByRole('button', { name: '도면 파일 고르기' }).waitFor();
    await pg.waitForTimeout(800);
    await measure(pg, `${tag}-도면넣기`);
  });
  await safe(`${tag} 점검 화면`, async () => {
    await pg.goto(`${APP}#/d/${PID}`);
    await pg.waitForTimeout(1500);
    await measure(pg, `${tag}-층별로보기`);
    const ph = pg.getByTestId('floor-photo').first();
    if (await ph.count()) {
      await ph.click();
      await pg.waitForTimeout(400);
      await measure(pg, `${tag}-사진고름`);
    }
  });
  for (const tab of ['건물 정보·서류', '사진에 항목 붙이기', '세움터 순서로 받기']) {
    await safe(`${tag} ${tab}`, async () => {
      await pg.goto(`${APP}#/d/${PID}`);
      await pg.getByRole('tab', { name: tab }).click();
      await pg.waitForTimeout(800);
      await measure(pg, `${tag}-${tab.replace(/[^가-힣]/g, '')}`);
    });
  }
  await ctx.close();
}
await browser.close();

writeFileSync(resolve(out, 'report.json'), JSON.stringify(report, null, 1));
const lines = [];
for (const r of report) {
  lines.push(`\n## ${r.screen}${r.width ? ` (${r.width}px)` : ''}`);
  if (r.error) {
    lines.push(`  못 감: ${r.error}`);
    continue;
  }
  for (const [k, title] of [
    ['tiny', '13px 미만 글자'],
    ['small', '16px 미만 글자'],
    ['lowContrast', '밝기 차이 부족(4.5배 미만)'],
    ['smallTargets', '44px 미만 누름 칸'],
    ['shortButtons', '48px 미만 단추'],
    ['english', '영어'],
  ])
    if (r[k].length) lines.push(`  ${title} ${r[k].length}: ${r[k].slice(0, 12).join(' | ')}`);
  lines.push(`  넘침 ${r.overflow}px · 처음 칸 누를 것 ${r.firstViewTargets} · 주 단추 ${r.primary} · 7배 미만(참고) ${r.weakContrast.length}`);
}
writeFileSync(resolve(out, 'report.txt'), lines.join('\n'));
console.log(`\n결과: ${out}\\report.txt`);
