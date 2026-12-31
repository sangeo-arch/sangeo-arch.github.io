// 현장 앱 ⇄ 사무실 화면 바꾸기 + 사무실 화면을 휴대폰에서(2026-12-10 사장님) 확인 — 실제 Edge, 가짜 서버:
//   ① PC(1366px)·휴대폰(375×812, 손가락) 두 화면 모두 머리 오른쪽 위 바꾸기 단추로 처음 화면 ⇄ #/d, #/d/{점검} → 현장 앱
//   ② 휴대폰: 들어가지 않은 #/d 에서도 「현장 앱 ›」, 로그아웃·집 등록 단추 없음 / PC: 「로그아웃(이 PC만)」·「집 등록하기」 있음
//   ③ 375px 에서 옆으로 넘치지 않음: 처음 화면·목록·목록 휴지통·점검 화면(건물 정보·사진·항목 붙이기 아래 줄·항목 고르기 칸·
//      세움터 순서·점검 휴지통)·건물 정보 고치기 칸, 진행 상태·거르기 단추를 눌러 쓸 수 있음, 머리 단추 높이 48px 이상, 13px 미만 글자 없음
// 사용: npm run fake-server · (vite --port 5186 --mode fake --strictPort) 를 켠 뒤
//       node scripts/dash-mobile-check.mjs [앱 주소]
//   5190 을 다른 세션이 쓰고 있으면 세 곳 모두 FAKE_PORT=5191 처럼 같은 값을 준다(scripts/fake-profile.mjs).
import { chromium } from 'playwright-core';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { fakeProfile } from './fake-profile.mjs';

const APP = process.argv[2] ?? 'http://127.0.0.1:5186/';
const cfg = fakeProfile();
const FAKE = new URL(cfg.apiUrl).origin;
const USER = process.env.FAKE_USER ?? 'tester';
const PASS = process.env.FAKE_PASS ?? 'fake-password-1234';
const out = resolve(process.env.OUT ?? 'test-output/dash-mobile-check');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(ok ? '  통과' : '  실패', name, detail === '' ? '' : `— ${detail}`);
};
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

// ── 시험 자료(모두 지어낸 값) ──
await T('reset');
const browser = await chromium.launch({ channel: 'msedge', headless: true });

// 시험 사진: 브라우저 캔버스로 그린 JPEG(원본 1200×900·작은 그림 320×240)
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
const PINS = [id('pin'), id('pin'), id('pin')];
const PHOTOS = [0, 0, 0, 1, 1, 2].map((pin, i) => ({ id: id('photo'), pinId: PINS[pin], hue: i * 50 }));
const files = [];
for (const ph of PHOTOS) {
  const big = await jpeg(1200, 900, ph.hue);
  const small = await jpeg(320, 240, ph.hue);
  ph.size = big.length;
  files.push({ kind: 'photo', id: ph.id, bytes: big, mime: 'image/jpeg' }, { kind: 'thumb', id: ph.id, bytes: small, mime: 'image/jpeg' });
}
for (const f of files) Object.assign(f, { size: f.bytes.length, sha256: sha(f.bytes) });
const now = Date.now();
const project = { id: PID, name: '한빛빌딩 별관 정기점검(예시 이름이 조금 긴 건물)', date: '2026-12-09', createdAt: now, updatedAt: now, metaUpdatedAt: now };
await api('PUT', `/p/${PID}/field`, {
  project,
  sheets: [{ id: SHEET, name: '지하 1층', order: 0, kind: 'noplan', mime: '', width: 0, height: 0, createdAt: now, updatedAt: now }],
  pins: [
    { id: PINS[0], sheetId: SHEET, number: 1, x: 0.5, y: 0.5, location: '남자화장실 앞 복도 끝 기계실 출입문 옆', parts: ['벽', '천정', '바닥'], memo: '균열 폭 0.3mm 정도, 길이 약 1.2m. 누수 흔적 있음.', createdAt: now, updatedAt: now },
    { id: PINS[1], sheetId: SHEET, number: 2, x: 0.5, y: 0.5, location: '계단실', memo: '', createdAt: now, updatedAt: now },
    { id: PINS[2], sheetId: SHEET, number: 3, x: 0.5, y: 0.5, location: '주차장 입구', memo: '', createdAt: now, updatedAt: now },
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
await api('PATCH', `/p/${PID}/building`, {
  building: {
    roadAddress: '서울특별시 중구 예시대로 123-45 (예시동, 한빛빌딩 별관 지하주차장 입구 쪽)',
    address: '서울특별시 중구 예시동 1234-56번지',
    name: '한빛빌딩 별관',
    approvalDate: '1996.07.26',
    mainUse: '제2종근린생활시설',
    structure: '철근콘크리트구조',
    floors: '지하 2층, 지상 12층',
    totalArea: '12,345.67㎡',
    uniqueNo: '1114010100-3-12340056',
  },
});
await api('PATCH', `/p/${PID}/stage`, { stage: 'report' });
await api('PATCH', `/p/${PID}/tags`, { add: [{ photoId: PHOTOS[0].id, tag: '3.1.1 대지의조경' }, { photoId: PHOTOS[0].id, tag: '3.1.3 공개공지등의확보' }, { photoId: PHOTOS[3].id, tag: '3.1.1 대지의조경' }] });
// 점검 휴지통: 사진 한 장 + 기록 하나
await api('PATCH', `/p/${PID}/hide`, { items: [{ kind: 'photo', id: PHOTOS[2].id, hidden: true }, { kind: 'pin', id: PINS[2], hidden: true }] });
// 목록: 점검 몇 건 + 휴지통 점검 하나
for (let i = 2; i <= 6; i++) {
  const p = id('proj');
  await api('PUT', `/p/${p}/field`, { project: { id: p, name: `예시빌딩 ${i}호`, date: `2025-0${i}-1${i}`, createdAt: now, updatedAt: now, metaUpdatedAt: now } });
  await api('PATCH', `/p/${p}/building`, { building: { roadAddress: `부산광역시 해운대구 예시로 ${i}`, mainUse: i % 2 ? '업무시설' : '공동주택' } });
  if (i === 6) await api('PATCH', `/p/${p}/trash`, { trashed: true });
}

// ── 화면 도우미 ──
const errors = [];
const watch = (pg) => {
  pg.on('pageerror', (e) => errors.push(String(e)));
  pg.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
};
const seen = async (loc, timeout = 8000) => {
  try {
    await loc.first().waitFor({ state: 'visible', timeout });
    return true;
  } catch {
    return false;
  }
};
const overflow = (pg) => pg.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
/** 글자가 테두리 밖으로 나온 단추 */
const spilled = (pg) =>
  pg.evaluate(() =>
    [...document.querySelectorAll('button, a[href], summary')]
      .filter((e) => e.checkVisibility() && !e.querySelector('img') && !e.classList.contains('row-btn') && e.scrollWidth > e.clientWidth + 1)
      .map((e) => `«${e.textContent.trim().slice(0, 16)}» ${e.scrollWidth}>${e.clientWidth}`),
  );
/** 보이는 글자 중 13px 미만 */
const tinyText = (pg) =>
  pg.evaluate(() => {
    const bad = [];
    for (const el of document.querySelectorAll('body *')) {
      if (!el.childNodes.length || ![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const fs = parseFloat(getComputedStyle(el).fontSize);
      if (fs < 13) bad.push(`${el.tagName}.${el.className} ${fs}px «${el.textContent.trim().slice(0, 20)}»`);
    }
    return bad;
  });
/** 머리 줄 단추들: 높이·위치(바꾸기 단추가 맨 오른쪽, 로고와 같은 첫 줄인지) */
const headInfo = (pg) =>
  pg.evaluate(() => {
    const bar = document.querySelector('.topbar-nav');
    const sw = document.querySelector('[data-testid="mode-switch"]');
    if (!bar || !sw) return null;
    const first = bar.firstElementChild.getBoundingClientRect();
    const s = sw.getBoundingClientRect();
    const items = [...bar.querySelectorAll('.topnav > *')].map((e) => ({ t: e.textContent.trim(), h: Math.round(e.getBoundingClientRect().height), r: Math.round(e.getBoundingClientRect().right) }));
    return {
      text: sw.textContent.trim(),
      sameRow: s.top < first.bottom && s.bottom > first.top,
      rightmost: items.every((i) => i.r <= Math.round(s.right)),
      minH: Math.min(...items.map((i) => i.h)),
      items: items.map((i) => i.t),
      inView: s.right <= window.innerWidth && s.left >= 0,
    };
  });
const hashIs = (pg, re) => pg.waitForFunction((src) => new RegExp(src).test(location.hash), re.source, { timeout: 8000 }).then(
  () => true,
  () => false,
);
async function login(pg) {
  await pg.getByLabel('아이디').fill(USER);
  await pg.getByLabel('비밀번호', { exact: true }).fill(PASS);
  await pg.getByRole('button', { name: '들어가기' }).last().click();
}

/** 한 화면 크기에서 같은 흐름 */
async function run(label, ctxOpts, phone) {
  console.log(`\n${label}`);
  const ctx = await browser.newContext(ctxOpts);
  const pg = await ctx.newPage();
  watch(pg);
  const W = ctxOpts.viewport.width;
  const shot = (name) => pg.screenshot({ path: resolve(out, `${W}-${name}.png`), fullPage: true });
  const ov = {};
  const tiny = new Set();
  const spill = new Set();
  const measure = async (name) => {
    ov[name] = await overflow(pg);
    for (const t of await tinyText(pg)) tiny.add(`${name}: ${t}`);
    for (const t of await spilled(pg)) spill.add(`${name}: ${t}`);
    await shot(name);
  };

  // 들어가기 전 #/d — 「현장 앱 ›」
  await pg.goto(`${APP}#/d`);
  await pg.getByRole('heading', { name: '점검 목록' }).waitFor();
  let h = await headInfo(pg);
  check(`[${label}] 들어가기 전 사무실 화면에도 「현장 앱 ›」`, h?.text === '현장 앱 ›' && h.sameRow && h.inView, JSON.stringify(h));
  await measure('gate');
  await pg.getByTestId('mode-switch').click();
  check(`[${label}] 「현장 앱 ›」 → 처음 화면`, (await hashIs(pg, /^#\/?$/)) && (await seen(pg.getByRole('heading', { name: '현장 점검 기록' }))));
  check(`[${label}] 들어가기 전 처음 화면엔 「사무실 화면 ›」 없음`, (await pg.getByTestId('mode-switch').count()) === 0);

  // 들어가기: 휴대폰은 처음 화면의 「들어가기」(돌아오면 처음 화면), PC 는 #/d 의 「들어가기」(돌아오면 목록)
  if (phone) {
    await pg.getByRole('button', { name: '들어가기' }).first().click();
    await login(pg);
    await hashIs(pg, /^#\/?$/);
  } else {
    await pg.goto(`${APP}#/d`);
    await pg.getByRole('button', { name: '들어가기' }).first().click();
    await login(pg);
    await pg.getByTestId('dash-row').first().waitFor({ timeout: 15000 });
    await pg.getByTestId('mode-switch').click();
    await hashIs(pg, /^#\/?$/);
  }
  await pg.getByRole('heading', { name: '현장 점검 기록' }).waitFor();
  h = await headInfo(pg);
  // 360px 보다 좁으면 로고 옆에 자리가 없어 로고 아래 줄 오른쪽으로 내려간다(그래도 오른쪽 위·화면 안)
  check(
    `[${label}] 처음 화면 머리 오른쪽 위 「사무실 화면 ›」(${W < 360 ? '로고 아래 줄' : '로고와 같은 줄'}, 48px 이상)`,
    h?.text === '사무실 화면 ›' && (h.sameRow || W < 360) && h.rightmost && h.inView && h.minH >= 48,
    JSON.stringify(h),
  );
  check(`[${label}] 처음 화면 아래 「올라간 점검 보기」는 없앰(한 곳만)`, (await pg.getByRole('button', { name: '올라간 점검 보기' }).count()) === 0);
  await measure('home');

  // 처음 화면 → 사무실 화면 목록
  await pg.getByTestId('mode-switch').click();
  check(`[${label}] 「사무실 화면 ›」 → 점검 목록`, (await hashIs(pg, /^#\/d(\?|$)/)) && (await seen(pg.getByTestId('dash-row'), 15000)));
  h = await headInfo(pg);
  check(
    `[${label}] 목록 머리: 바꾸기 단추가 맨 오른쪽·로고와 같은 줄, 단추 높이 48px 이상`,
    h?.text === '현장 앱 ›' && h.sameRow && h.rightmost && h.inView && h.minH >= 48,
    JSON.stringify(h),
  );
  const hasLogout = (await pg.getByRole('button', { name: '로그아웃(이 PC만)' }).count()) > 0;
  check(phone ? `[${label}] 휴대폰엔 로그아웃 단추 없음` : `[${label}] PC엔 「로그아웃(이 PC만)」이 바꾸기 단추 옆에`, phone ? !hasLogout : hasLogout && h.items.join('|') === '휴지통|로그아웃(이 PC만)|현장 앱 ›', h?.items.join('|'));
  check(`[${label}] 목록 아래 「처음 화면으로」 줄은 없앰`, (await pg.getByRole('button', { name: '처음 화면으로' }).count()) === 0);
  // 집 등록은 PC 에서만(2026-12-31 사장님)
  const reg = await pg.getByRole('button', { name: '집 등록하기' }).count();
  check(phone ? `[${label}] 휴대폰엔 「집 등록하기」가 없고 PC에서 하라고 적힘` : `[${label}] PC엔 「집 등록하기」`, phone ? reg === 0 && (await pg.getByText('집 등록은 사무실 PC에서 해요.').isVisible()) : reg === 1);
  check(`[${label}] 목록에 점검 5건`, (await pg.getByTestId('dash-row').count()) === 5);
  await measure('list');

  // 거르기·진행 상태 단추를 눌러 씀
  await pg.getByTestId('stage-filter').getByRole('button', { name: /^보고서 작성/ }).click();
  check(`[${label}] 진행 상태 「보고서 작성」 누르면 1건`, (await pg.waitForFunction(() => document.querySelectorAll('[data-testid="dash-row"]').length === 1, null, { timeout: 5000 }).then(() => true, () => false)));
  await pg.getByTestId('stage-filter').getByRole('button', { name: /^전체/ }).click();
  await pg.getByRole('button', { name: '연도·지역·용도로 찾기' }).click();
  await pg.getByTestId('pick-region').selectOption('부산광역시 해운대구');
  check(`[${label}] 지역 「부산광역시 해운대구」 고르면 4건`, (await pg.waitForFunction(() => document.querySelectorAll('[data-testid="dash-row"]').length === 4, null, { timeout: 5000 }).then(() => true, () => false)));
  await measure('list-filtered');
  // 거른 채로 현장 앱 → 다시 사무실 화면: 같은 거르기 그대로
  await pg.getByTestId('mode-switch').click();
  await hashIs(pg, /^#\/?$/);
  await pg.getByTestId('mode-switch').click();
  check(
    `[${label}] 거른 채 「현장 앱 ›」 → 「사무실 화면 ›」로 돌아와도 거르기 그대로(4건)`,
    (await hashIs(pg, /^#\/d\?.*region=/)) && (await pg.waitForFunction(() => document.querySelectorAll('[data-testid="dash-row"]').length === 4, null, { timeout: 8000 }).then(() => true, () => false)),
    await pg.evaluate(() => decodeURIComponent(location.hash)),
  );
  await pg.getByRole('button', { name: '거르기 모두 풀기' }).click();

  // 목록 휴지통(머리의 「휴지통」 → 목록 위에 열림)
  await pg.getByRole('button', { name: '휴지통', exact: true }).click();
  check(`[${label}] 머리 「휴지통」 → 지운 점검이 보임`, await seen(pg.locator('#list-trash').getByText('예시빌딩 6호')));
  const trashTop = await pg.locator('#list-trash').evaluate((e) => e.getBoundingClientRect().top);
  check(`[${label}] 휴지통이 화면 위쪽(점검 목록보다 위)에 열림`, trashTop < (await pg.getByTestId('dash-row').first().evaluate((e) => e.getBoundingClientRect().top)), `${Math.round(trashTop)}px`);
  await measure('list-trash');
  await pg.getByRole('button', { name: '휴지통 닫기' }).click();

  // 점검 하나
  await pg.getByTestId('dash-row').filter({ hasText: '한빛빌딩 별관' }).click();
  await pg.getByTestId('floor-photo').first().waitFor({ timeout: 15000 });
  await measure('project-floor');
  await pg.getByRole('tab', { name: '사진에 항목 붙이기' }).click();
  await pg.locator('.dash-photo img').first().waitFor({ timeout: 15000 });
  h = await headInfo(pg);
  check(`[${label}] 점검 화면 머리: 「‹ 점검 목록」과 같은 줄 오른쪽에 「현장 앱 ›」`, h?.text === '현장 앱 ›' && h.sameRow && h.inView && h.minH >= 48, JSON.stringify(h));
  await measure('project');
  // 휴대폰 머리(2027-01-01): 이름·진행 상태·탭이 화면 위 4분의 1쯤에서 끝나고, 탭 네 개가 한 줄.
  // 긴 건물 이름은 자르지 않고 줄을 늘린다 → 가장 좁은 320px 에서는 그만큼 더 준다
  if (phone) {
    const top = await pg.evaluate(() => {
      const tabs = [...document.querySelectorAll('.dash-tabs .tab')].map((e) => e.getBoundingClientRect());
      const h1 = [...document.querySelectorAll('h1')].filter((e) => e.checkVisibility());
      return { end: Math.round(Math.max(...tabs.map((r) => r.bottom))), rows: new Set(tabs.map((r) => Math.round(r.top))).size, n: tabs.length, low: Math.round(Math.min(...tabs.map((r) => r.height))), thin: Math.round(Math.min(...tabs.map((r) => r.width))), h1: h1.length, name: h1[0]?.textContent, right: Math.round(Math.max(...tabs.map((r) => r.right))), wide: innerWidth };
    });
    const most = top.wide < 360 ? 230 : 190;
    check(`[${label}] 머리가 ${most}px 안에서 끝남 · 탭 넷이 한 줄 · 이름 하나`, top.end <= most && top.rows === 1 && top.n === 4 && top.low >= 48 && top.thin >= 44 && top.h1 === 1 && /한빛빌딩 별관/.test(top.name) && top.right <= top.wide, JSON.stringify(top));
    // 아직 덜 올라왔을 때의 긴 글로 바꿔 잰다(시험 자료는 모두 올라온 상태)
    const part = await pg.evaluate(() => {
      const [day, count] = document.querySelectorAll('.dash-head .dash-sub > span');
      const was = count.textContent;
      count.textContent = '사진 48장 중 40장 올라옴';
      const line = (e) => Math.round(e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight));
      const name = document.querySelector('.topbar-nav .title');
      const r = { day: line(day), count: line(count), over: document.documentElement.scrollWidth - innerWidth, cut: name.scrollHeight - name.clientHeight, wide: name.scrollWidth - name.clientWidth };
      count.textContent = was;
      return r;
    });
    check(`[${label}] 날짜가 안 끊기고, 덜 올라온 글도 ${top.wide < 360 ? '세' : '두'} 줄 안, 이름이 안 잘림`, part.day === 1 && part.count <= (top.wide < 360 ? 3 : 2) && part.over <= 0 && part.cut <= 4 && part.wide <= 1, JSON.stringify(part));
  }
  // 진행 상태 바꾸기
  await pg.getByTestId('stage-picker').selectOption({ label: '납품 완료' });
  check(`[${label}] 점검 화면 진행 상태 골라 바꿈`, await seen(pg.getByText('「납품 완료」 상태로 바꿨어요.')));
  await api('PATCH', `/p/${PID}/stage`, { stage: 'report' });
  // 사진 고르기 → 아래 줄 → 항목 고르기 칸
  await pg.locator('.dash-photo .thumb').nth(1).click();
  await pg.locator('.dash-photo .thumb').nth(2).click();
  check(`[${label}] 사진 고르면 아래 「항목 붙이기」 줄`, await seen(pg.locator('.bottombar').getByRole('button', { name: '항목 붙이기' })));
  const bar = await pg.locator('.bottombar .inner').evaluate((e) => ({ sw: e.scrollWidth, cw: e.clientWidth, right: Math.max(...[...e.children].map((c) => c.getBoundingClientRect().right)) }));
  check(`[${label}] 아래 줄 단추가 화면 안에`, bar.right <= (await pg.evaluate(() => innerWidth)) && bar.sw <= bar.cw, JSON.stringify(bar));
  const hintLines = await pg.locator('.bottombar .hint').evaluate((e) => Math.round(e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight)));
  check(`[${label}] 아래 줄 「사진 N장 골랐어요」가 세로로 눌리지 않음(한 줄)`, hintLines === 1, `${hintLines}줄`);
  await measure('project-selected');
  await pg.locator('.bottombar').getByRole('button', { name: '항목 붙이기' }).click();
  await pg.getByRole('dialog').locator('.dash-groups').getByRole('button', { name: /3\.1\.2 옥상의조경/ }).waitFor();
  const sheetOv = await pg.getByRole('dialog').evaluate((e) => e.scrollWidth - e.clientWidth);
  check(`[${label}] 항목 고르기 칸이 옆으로 넘치지 않음`, sheetOv <= 0 && (await overflow(pg)) <= 0, `${sheetOv}`);
  await shot('project-items');
  // 앞 크기에서 같은 두 사진에 이미 붙였으면: 알려 주고 창은 그대로 → 다른 항목
  const itemBtn = (name) => pg.getByRole('dialog').locator('.dash-groups').getByRole('button', { name });
  const already = (await itemBtn(/3\.1\.2 옥상의조경/).textContent()).includes('✓ 붙음');
  await itemBtn(/3\.1\.2 옥상의조경/).click();
  if (already) {
    check(`[${label}] 이미 붙은 항목을 누르면 알려 주고 창은 그대로`, (await seen(pg.getByText('고른 사진에 이미 붙어 있는 항목이에요.'))) && (await pg.getByRole('dialog').count()) === 1);
  }
  let picked = '3.1.2 옥상의조경';
  if (already) {
    const free = itemBtn(/^3\.1\./).filter({ hasNotText: '붙음' }).first();
    picked = (await free.textContent()).replace(/\d+장에만 붙음$/, '').trim();
    await free.click();
  }
  check(`[${label}] 항목 붙이기 됨`, await seen(pg.getByText(new RegExp(`사진 2장에 「${picked}」[을를] 붙였어요`))), picked);
  // 크게 보기
  await pg.locator('.dash-photo').first().getByRole('button', { name: '크게 보기' }).click();
  await pg.locator('.viewer .vimg img').waitFor({ timeout: 10000 });
  const vbar = await pg.locator('.viewer .vbar').evaluate((e) => Math.max(...[...e.children].map((c) => c.getBoundingClientRect().right)) - innerWidth);
  check(`[${label}] 크게 보기 위 줄(받기·닫기)이 화면 안에`, vbar <= 0 && (await overflow(pg)) <= 0, `${vbar}`);
  await pg.locator('.viewer').getByRole('button', { name: '닫기' }).click();
  // 건물 정보 고치기 칸
  await pg.getByRole('tab', { name: '건물 정보·서류' }).click();
  await pg.getByRole('heading', { name: '건물 정보' }).waitFor({ timeout: 15000 });
  await measure('project-info');
  await pg.locator('.dash-building').getByRole('button', { name: '건물 정보 고치기' }).click();
  await pg.getByRole('dialog').getByLabel('도로명주소').waitFor();
  const formOv = await pg.getByRole('dialog').evaluate((e) => e.scrollWidth - e.clientWidth);
  check(`[${label}] 건물 정보 고치기 칸이 옆으로 넘치지 않음`, formOv <= 0 && (await overflow(pg)) <= 0, `${formOv}`);
  await shot('building-edit');
  await pg.getByRole('dialog').getByRole('button', { name: '그만두기' }).click();
  // 세움터 순서
  await pg.getByRole('tab', { name: '세움터 순서로 받기' }).click();
  await pg.getByTestId('order-item').first().waitFor();
  await measure('project-order');
  // 점검 휴지통이 보임
  check(`[${label}] 점검 화면 휴지통(사진·기록)이 보임`, (await pg.locator('.dash-trash-row').count()) === 2);
  // 점검 화면 → 현장 앱, 다시 사무실 화면
  await pg.getByTestId('mode-switch').click();
  check(`[${label}] 점검 화면 「현장 앱 ›」 → 처음 화면`, (await hashIs(pg, /^#\/?$/)) && (await seen(pg.getByRole('heading', { name: '현장 점검 기록' }))));
  await pg.getByTestId('mode-switch').click();
  check(`[${label}] 다시 「사무실 화면 ›」 → 점검 목록`, (await hashIs(pg, /^#\/d(\?|$)/)) && (await seen(pg.getByTestId('dash-row'), 15000)));
  // 도면 넣기 주소를 바로 열어도 휴대폰에서는 고치는 칸이 없다
  await pg.goto(`${APP}#/d/${PID}/setup`);
  if (phone) {
    check(`[${label}] 도면 넣기 주소를 바로 열어도 PC에서 하라고만`, (await seen(pg.getByText('집 등록과 도면 넣기는 사무실 PC에서 해요.'))) && (await pg.getByRole('button', { name: '도면 파일 고르기' }).count()) === 0);
    await pg.goto(`${APP}#/d/${PID}`);
    await pg.getByRole('tab', { name: '건물 정보·서류' }).click();
    await pg.waitForTimeout(500);
    check(`[${label}] 건물 정보에도 「집 이름·도면 고치기」 없음`, (await pg.getByRole('button', { name: '집 이름·도면 고치기' }).count()) === 0);
  } else check(`[${label}] PC는 도면 넣기 화면이 열림`, await seen(pg.getByRole('button', { name: '도면 파일 고르기' }), 8000));

  const bad = Object.entries(ov).filter(([, v]) => v > 0);
  check(`[${label}] 옆으로 넘치지 않음(${Object.keys(ov).join('·')})`, bad.length === 0, JSON.stringify(ov));
  check(`[${label}] 글자가 밖으로 나온 단추 없음`, spill.size === 0, [...spill].slice(0, 6).join(' / '));
  check(`[${label}] 13px 미만 글자 없음`, tiny.size === 0, [...tiny].slice(0, 5).join(' / '));
  await ctx.close();
}

await run('PC 1366px', { viewport: { width: 1366, height: 860 } }, false);
await run('휴대폰 375px', { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, true);
await run('좁은 휴대폰 320px', { viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, true);

// 마우스가 있는 것처럼 답하는 갤럭시(hover: hover)에서도 집 등록은 없어야 한다
{
  const ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, userAgent: 'Mozilla/5.0 (Linux; Android 16; SM-S928N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36' });
  const pg = await ctx.newPage();
  watch(pg);
  await pg.goto(`${APP}#/d`);
  await pg.getByRole('button', { name: '들어가기' }).first().click();
  await login(pg);
  await pg.goto(`${APP}#/d`);
  // 안 뜨면 그때 화면을 남긴다(까닭을 짐작하지 않게)
  await pg.getByTestId('dash-row').first().waitFor({ timeout: 15000 }).catch(async (e) => {
    console.log('  목록이 안 뜸:', (await pg.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 300), '|', errors.slice(-3).join(' / '));
    await pg.screenshot({ path: resolve(out, 'galaxy-stuck.png') });
    throw e;
  });
  const hover = await pg.evaluate(() => matchMedia('(hover: hover)').matches);
  check('마우스가 있다고 답하는 휴대폰에도 「집 등록하기」·로그아웃 없음', hover && (await pg.getByRole('button', { name: /집 등록하기|로그아웃/ }).count()) === 0);
  await ctx.close();
}

check('화면 오류 없음', errors.length === 0, errors.slice(0, 3).join(' / '));
await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${failed.length ? `실패 ${failed.length}개` : '모두 통과'} — ${results.length}개 확인, 화면: ${out}`);
process.exit(failed.length ? 1 : 0);
