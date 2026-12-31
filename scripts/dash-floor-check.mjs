// 사무실 화면 「층별로 보기」 확인(실제 Edge, 가짜 서버) — 2026-12-15 수정안 1차.
//   핀 ↔ 사진 · 받기 네 가지 · 다른 층으로 옮기기 · 휴대폰 사진 넣기 · 다른 점검에서 사진 가져오기.
// 사용: npm run fake-server · npm run dev:fake 를 켠 뒤  node scripts/dash-floor-check.mjs [앱 주소]
// 시험 자료는 지어낸 건물·브라우저에서 그린 그림만(실제 점검 자료를 쓰지 않는다).
// 결과: test-output/dash-floor-check/result.json, 받은 파일 downloads/, 화면 사진 *.png
import { chromium } from 'playwright-core';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fakeProfile } from './fake-profile.mjs';

const APP = process.argv[2] ?? 'http://127.0.0.1:5180/';
const cfg = fakeProfile();
const FAKE = new URL(cfg.apiUrl).origin;
const USER = process.env.FAKE_USER ?? 'tester';
const PASS = process.env.FAKE_PASS ?? 'fake-password-1234';
const out = resolve('test-output/dash-floor-check');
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
const seen = (loc, ms = 8000) => loc.first().waitFor({ state: 'visible', timeout: ms }).then(() => true, () => false);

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
const viewOf = async (pid) => (await api('GET', `/p/${pid}`)).view;

/** 묶음(zip)의 파일 이름·크기·내용(압축 없이 담은 것만) */
function unzip(buf) {
  const files = new Map();
  let e = buf.length - 22;
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  const n = buf.readUInt16LE(e + 10);
  let p = buf.readUInt32LE(e + 16);
  for (let i = 0; i < n; i++) {
    const size = buf.readUInt32LE(p + 24);
    const nl = buf.readUInt16LE(p + 28);
    const xl = buf.readUInt16LE(p + 30);
    const cl = buf.readUInt16LE(p + 32);
    const at = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nl).toString('utf8');
    const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
    files.set(name, buf.subarray(start, start + size));
    p += 46 + nl + xl + cl;
  }
  return files;
}

/** JPEG 에 찍은 시각(EXIF DateTimeOriginal)을 넣는다 — 휴대폰 카메라 사진처럼 */
function withExif(jpeg, text) {
  const tiff = Buffer.alloc(8 + 2 + 12 + 4 + 2 + 12 + 4 + 20);
  tiff.write('II', 0);
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(1, 8);
  tiff.writeUInt16LE(0x8769, 10);
  tiff.writeUInt16LE(4, 12);
  tiff.writeUInt32LE(1, 14);
  tiff.writeUInt32LE(26, 18);
  tiff.writeUInt16LE(1, 26);
  tiff.writeUInt16LE(0x9003, 28);
  tiff.writeUInt16LE(2, 30);
  tiff.writeUInt32LE(20, 32);
  tiff.writeUInt32LE(44, 36);
  tiff.write(`${text}\0`, 44, 'latin1');
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const head = Buffer.alloc(4);
  head.writeUInt16BE(0xffe1, 0);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), head, body, jpeg.subarray(2)]);
}

function wav() {
  const n = 8000;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(n, 24);
  b.writeUInt32LE(n * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n * 2, 40);
  return b;
}

/** 휴대폰처럼 점검 하나 올리기. photos[].wait = 아직 안 올라온 사진 */
async function seedProject(p) {
  const files = [];
  const add = (kind, id, bytes, mime) => {
    files.push({ kind, id, bytes, mime, size: bytes.length, sha256: sha(bytes) });
    return files.at(-1);
  };
  for (const s of p.sheets) if (s.kind === 'plan') s.sha256 = add('sheet', s.id, s.image, 'image/png').sha256;
  for (const ph of p.photos) {
    ph.size = ph.bytes.length;
    if (ph.wait) continue;
    add('photo', ph.id, ph.bytes, 'image/jpeg');
    add('thumb', ph.id, ph.small, 'image/jpeg');
  }
  for (const a of p.audios) add('audio', a.id, wav(), 'audio/wav');
  const now = Date.now() - 60_000;
  const project = { id: p.id, name: p.name, date: p.date, createdAt: now, updatedAt: now, metaUpdatedAt: now };
  await api('PUT', `/p/${p.id}/field`, {
    project,
    sheets: p.sheets.map(({ image, ...s }) => ({ mime: s.kind === 'plan' ? 'image/png' : '', width: 800, height: 600, createdAt: now, updatedAt: now, ...s })),
    pins: p.pins.map((x) => ({ x: 0.5, y: 0.5, location: '', memo: '', createdAt: now, updatedAt: now, ...x })),
    photos: p.photos.map(({ bytes, small, wait, ...x }) => ({ mime: 'image/jpeg', origName: 'IMG.jpg', createdAt: now, updatedAt: now, ...x })),
    audios: p.audios.map((a) => ({ mime: 'audio/wav', durationMs: 1000, createdAt: now, ...a })),
    tombstones: [],
    files: files.map(({ bytes, ...f }) => f),
  });
  for (const f of files) {
    const t = await api('POST', `/p/${p.id}/files/upload-url`, { kind: f.kind, id: f.id, sha256: f.sha256, size: f.size, mime: f.mime });
    if (t.done) continue;
    const r = await fetch(t.url, { method: 'PUT', headers: t.headers, body: f.bytes });
    if (!r.ok) throw new Error(`PUT ${r.status}`);
    await api('POST', `/p/${p.id}/files/done`, { kind: f.kind, id: f.id, sha256: f.sha256, size: f.size });
  }
}
const id = (p) => `${p}-${randomUUID()}`;

// ─────────────────────────────────────────────────────────
await T('reset');
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const consoleErrors = [];
const watch = (pg) => {
  pg.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
  pg.on('pageerror', (e) => consoleErrors.push(String(e)));
};

const painter = await (await browser.newContext()).newPage();
await painter.goto(APP);
const drawn = await painter.evaluate(async () => {
  const blob = async (c, type) => Array.from(new Uint8Array(await (await new Promise((r) => c.toBlob(r, type, 0.9))).arrayBuffer()));
  const plan = async (w, h, label) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, w, h);
    g.strokeStyle = '#333';
    g.lineWidth = 6;
    g.strokeRect(w * 0.08, h * 0.1, w * 0.84, h * 0.8);
    g.strokeRect(w * 0.08, h * 0.1, w * 0.4, h * 0.45);
    g.strokeRect(w * 0.62, h * 0.55, w * 0.3, h * 0.35);
    g.fillStyle = '#333';
    g.font = `bold ${Math.round(h / 14)}px sans-serif`;
    g.fillText(label, w * 0.12, h * 0.2);
    return blob(c, 'image/png');
  };
  const photo = async (w, h, label, hue) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d');
    g.fillStyle = `hsl(${hue} 35% 75%)`;
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#173541';
    g.font = `bold ${Math.round(h / 5)}px sans-serif`;
    g.fillText(label, w / 10, h / 2);
    return blob(c, 'image/jpeg');
  };
  const photos = [];
  for (let i = 0; i < 24; i++) photos.push([await photo(1200, 900, `사진 ${i + 1}`, i * 15), await photo(320, 240, `${i + 1}`, i * 15)]);
  return { b2: await plan(1600, 1100, 'B2 PLAN'), f8: await plan(1600, 1200, '8F PLAN'), tall: await plan(900, 1400, 'OTHER'), photos };
});
await painter.context().close();
const B = (x) => Buffer.from(x);
const PIC = drawn.photos.map(([a, b]) => ({ bytes: B(a), small: B(b) }));

const base = new Date(2026, 11, 15, 10, 0, 0).getTime();
const MAIN = id('hanbit');
const S = { b2: id('sheet'), f8: id('sheet'), b3: id('sheet'), out: id('sheet') };
const P = { b2a: id('pin'), b2b: id('pin'), f8a: id('pin'), f8b: id('pin'), f8c: id('pin'), out: id('pin') };
const PH = Array.from({ length: 9 }, () => id('photo'));
const ph = (i, pinId, more = {}) => ({ id: PH[i], pinId, ...PIC[i], takenAt: base + i * 1000, ...more });
await seedProject({
  id: MAIN,
  name: '한빛빌딩',
  date: '2026-12-15',
  sheets: [
    { id: S.b3, name: '지하3층', order: 0, kind: 'plan', image: B(drawn.b2) },
    { id: S.b2, name: '지하2층', order: 1, kind: 'plan', image: B(drawn.b2) },
    { id: S.f8, name: '8층', order: 2, kind: 'plan', image: B(drawn.f8) },
    { id: S.out, name: '외부', order: 3, kind: 'noplan' },
  ],
  pins: [
    { id: P.b2a, sheetId: S.b2, number: 1, x: 0.3, y: 0.3, location: '방화문', memo: '닫히지 않음' },
    { id: P.b2b, sheetId: S.b2, number: 2, x: 0.75, y: 0.7, location: '집수정' },
    { id: P.f8a, sheetId: S.f8, number: 1, x: 0.25, y: 0.4, location: '복도 천장', memo: '누수 자국' },
    { id: P.f8b, sheetId: S.f8, number: 1, x: 0.7, y: 0.65, location: '창호', createdAt: Date.now() - 30_000 },
    { id: P.f8c, sheetId: S.f8, number: 2, x: 0.5, y: 0.8, location: '' },
    { id: P.out, sheetId: S.out, number: 1, location: '정면 외벽' },
  ],
  photos: [ph(0, P.b2a), ph(1, P.b2a), ph(2, P.b2b), ph(3, P.f8a), ph(4, P.f8a), ph(5, P.f8b), ph(6, P.f8b), ph(7, P.f8b), ph(8, P.out)],
  audios: [{ id: id('audio'), pinId: P.b2a }],
});
const OLD = id('hanbit-two');
const O = { top: id('sheet'), etc: id('sheet') };
const OP = [id('pin'), id('pin'), id('pin')];
const OPH = Array.from({ length: 5 }, () => id('photo'));
await seedProject({
  id: OLD,
  name: '한빛빌딩 2',
  date: '2026-12-15',
  sheets: [
    { id: O.top, name: '옥탑층', order: 0, kind: 'plan', image: B(drawn.f8) },
    { id: O.etc, name: '2쪽', order: 1, kind: 'plan', image: B(drawn.tall) },
  ],
  pins: [
    { id: OP[0], sheetId: O.top, number: 1, x: 0.4, y: 0.4, location: '계단실', memo: '균열' },
    { id: OP[1], sheetId: O.top, number: 2, x: 0.6, y: 0.2 },
    { id: OP[2], sheetId: O.etc, number: 1, x: 0.5, y: 0.5 },
  ],
  photos: [0, 1, 2, 3, 4].map((i) => ({ id: OPH[i], pinId: i < 2 ? OP[0] : i < 4 ? OP[1] : OP[2], ...PIC[10 + i], takenAt: base + 50_000 + i * 1000 })),
  audios: [],
});
console.log('시험 자료: 한빛빌딩(사진 9장) · 한빛빌딩 2(사진 5장, 층 이름 틀림)');

const login = async (pg, back) => {
  await pg.goto(`${APP}#/login?back=${encodeURIComponent(back)}`);
  await pg.getByLabel('아이디').fill(USER);
  await pg.getByLabel('비밀번호', { exact: true }).fill(PASS);
  await pg.getByRole('button', { name: '들어가기' }).click();
};
const pc = await browser.newContext({ viewport: { width: 1366, height: 860 }, acceptDownloads: true });
const a = await pc.newPage();
watch(a);
await login(a, `/d/${MAIN}`);
await a.locator('[data-testid="floor-list"]').waitFor();
const floorBtn = (name) => a.locator('[data-testid="floor-list"] button', { hasText: name });
const group = (pid) => a.locator(`[data-testid="photo-group"][data-pin="${pid}"]`);
const photo = (pid) => a.locator(`[data-testid="floor-photo"][data-photo="${pid}"]`);
const pinAt = (pg, label) => pg.locator('[data-testid="floor-plan"] .pin', { hasText: new RegExp(`^${label}$`) });
/** 도면 위 핀을 사람처럼 누른다(핀 그림은 누르기를 받지 않고 도면이 받는다) */
const tapPin = async (pg, label) => {
  const b = await pinAt(pg, label).boundingBox();
  await pg.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
};
const save = async (pg, act, name) => {
  const [d] = await Promise.all([pg.waitForEvent('download', { timeout: 60000 }), act()]);
  const to = resolve(out, 'downloads', name ?? d.suggestedFilename());
  await d.saveAs(to);
  return { name: d.suggestedFilename(), bytes: readFileSync(to) };
};

console.log('층·도면·핀 ↔ 사진');
const list = await a.locator('[data-testid="floor-list"] button').allTextContents();
check('층 목록에 사진 수, 사진 없는 층은 「사진 없음」', list.join('|') === '지하3층사진 없음|지하2층3장|8층5장|외부1장', list.join(' | '));
check('사진이 있는 첫 층이 열려 있음', (await floorBtn('지하2층').getAttribute('aria-pressed')) === 'true');
await floorBtn('8층').click();
await pinAt(a, '1').waitFor();
await sleep(400);
const labels = await a.locator('[data-testid="floor-plan"] .pin').allTextContents();
check('같은 번호 핀 두 개가 1 · 1-2 로 구별됨', labels.join('|') === '1|1-2|2', labels.join(' | '));
await a.screenshot({ path: resolve(out, '1-8층-1366.png') });
await tapPin(a, '1-2');
await sleep(300);
const first = await a.locator('[data-testid="photo-group"]').first().getAttribute('data-pin');
const red = await a.locator('[data-testid="floor-plan"] .pin.selected').allTextContents();
check('도면의 핀을 누르면 그 사진 묶음이 맨 앞으로 + 빨간 핀 + 아래 설명 칸', first === P.f8b && red.join() === '1-2' && /핀 1-2 · 창호/.test(await a.locator('[data-testid="pin-card"]').textContent()), `${red} / ${await a.locator('[data-testid="pin-card"]').textContent()}`);
await a.screenshot({ path: resolve(out, '2-핀-누름-1366.png') });
await photo(PH[3]).locator('button.thumb').click();
await sleep(300);
const red2 = await a.locator('[data-testid="floor-plan"] .pin.selected').allTextContents();
const size = await a.locator('[data-testid="floor-plan"] .pin.selected').boundingBox();
check('사진을 누르면 찍은 자리의 핀이 크고 빨갛게', red2.join() === '1' && size.width > 45, `핀 ${red2}, ${Math.round(size.width)}px`);
check('사진이 골라지고 묶음 순서는 그대로', (await photo(PH[3]).locator('button.thumb').getAttribute('aria-pressed')) === 'true' && (await a.locator('[data-testid="photo-group"]').first().getAttribute('data-pin')) === P.f8b);
await tapPin(a, '2');
check('사진 없는 핀도 눌러 볼 수 있음', /사진 0장/.test(await a.locator('[data-testid="pin-card"]').textContent()));
await a.getByRole('button', { name: '모두 취소' }).click();
await group(P.f8a).getByRole('button', { name: '도면에서 보기' }).click();
await sleep(300);
const c = await a.locator('[data-testid="floor-plan"]').boundingBox();
const pz = await a.locator('[data-testid="floor-plan"] .pin.selected').boundingBox();
check('「도면에서 보기」 = 그 핀이 도면 가운데로', Math.abs(pz.x + pz.width / 2 - c.x - c.width / 2) < 5 && Math.abs(pz.y + pz.height / 2 - c.y - c.height / 2) < 5);

console.log('받기 네 가지');
const one = await save(a, () => photo(PH[6]).getByRole('button', { name: '받기' }).click());
check('한 장 받기: 이름·원본 그대로', one.name === '8층_핀1-2_창호_2.jpg' && sha(one.bytes) === sha(PIC[6].bytes), one.name);
await a.locator('.viewer').waitFor({ state: 'detached' }).catch(() => {});
for (const i of [3, 7]) await photo(PH[i]).locator('button.thumb').click();
await floorBtn('지하2층').click();
await photo(PH[2]).locator('button.thumb').click();
check('다른 층에서 고른 것도 있으면 알림', await seen(a.getByText('사진 3장 골랐어요 (다른 층 2장 포함)')));
const sel = await save(a, () => a.getByRole('button', { name: /^고른 사진 3장 받기/ }).click());
const selZip = unzip(sel.bytes);
check('고른 사진 받기: 고른 3장만, 이름이 한 장 받기와 같은 규칙', [...selZip.keys()].sort().join('|') === ['8층_핀1_복도천장_1.jpg', '8층_핀1-2_창호_3.jpg', '지하2층_핀2_집수정_1.jpg'].sort().join('|'), [...selZip.keys()].join(' | '));
check('고른 사진 원본 그대로', [...selZip.values()].map(sha).sort().join() === [2, 3, 7].map((i) => sha(PIC[i].bytes)).sort().join(), sel.name);
await a.getByRole('button', { name: '모두 취소' }).click();
const tagsNow = async (id) => (await viewOf(MAIN)).photos.find((p) => p.id === id).tags.join();
await photo(PH[2]).locator('button.thumb').click();
const tagWas = await tagsNow(PH[2]);
await a.getByTestId('tag-selected').click();
await a.getByRole('dialog').getByRole('button', { name: /3\.2\.2/ }).first().click();
await a.getByText(/사진 1장에 「3\.2\.2 [^」]+」을 붙였어요/).waitFor();
check('층별 화면에서 고른 사진에 바로 항목 붙이기', /3\.2\.2/.test(await tagsNow(PH[2])), await tagsNow(PH[2]));
await a.getByRole('button', { name: '되돌리기' }).click();
await a.getByText('방금 붙인 항목을 뺐어요.').waitFor();
check('알림의 「되돌리기」 = 방금 붙인 것만 빠짐', (await tagsNow(PH[2])) === tagWas, `${tagWas || '없음'} → ${(await tagsNow(PH[2])) || '없음'}`);
check('되돌린 뒤에도 보던 층 그대로', (await a.locator('[data-testid="floor-list"] button[aria-pressed="true"]').textContent()).includes('지하2층'));
// 다른 PC가 먼저 붙인 항목은 되돌리기로 빠지지 않고, 되돌리기 전에 새로 고른 사진은 그대로
const OTHER = '3.2.2 배수성능';
await api('PATCH', `/p/${MAIN}/tags`, { add: [{ photoId: PH[1], tag: OTHER }], remove: [] });
await photo(PH[1]).locator('button.thumb').click();
await photo(PH[2]).locator('button.thumb').click();
await a.getByTestId('tag-selected').click();
await a.getByRole('dialog').getByRole('button', { name: /3\.2\.2/ }).first().click();
await a.getByText(/사진 2장에 「3\.2\.2 [^」]+」을 붙였어요/).waitFor();
await photo(PH[0]).locator('button.thumb').click();
await a.getByRole('button', { name: '되돌리기' }).click();
await a.getByText('방금 붙인 항목을 뺐어요.').waitFor();
check('되돌리기: 다른 PC가 먼저 붙인 항목은 남음', (await tagsNow(PH[1])).includes(OTHER) && !(await tagsNow(PH[2])).includes(OTHER), `${await tagsNow(PH[1])} / ${(await tagsNow(PH[2])) || '없음'}`);
check('되돌리기: 그사이 새로 고른 사진은 그대로 골라져 있음', await a.getByText('사진 1장 골랐어요').isVisible());
await a.getByRole('button', { name: '모두 취소' }).click();
await api('PATCH', `/p/${MAIN}/tags`, { add: [], remove: [{ photoId: PH[1], tag: OTHER }] });
const fl = await save(a, () => a.getByRole('button', { name: /이 층 받기/ }).click());
const flZip = unzip(fl.bytes);
const flKeys = [...flZip.keys()];
check('이 층 받기: 사진 3장 + 녹음 + 핀 찍힌 도면', flKeys.filter((k) => k.endsWith('.jpg')).length === 3 && flKeys.some((k) => k.endsWith('핀평면도.png')) && flKeys.some((k) => k.includes('녹음')), `${fl.name}: ${flKeys.join(' | ')}`);
// 2026-12-18: 1GB 넘는 점검은 「전체 받기」가 막히므로 층마다 그 층 문서도 받게
check('이 층 받기: 그 층의 사진대지·점검표·핀 목록(이름 끝에 층)', ['사진대지_', '점검표_', '핀 찍은 것 목록_'].every((h) => flKeys.some((k) => k.startsWith(h) && /_지하2층\.(hwpx|csv)$/.test(k))) && flZip.size === 8, flKeys.join(' | '));
const flCsv = new TextDecoder().decode(flZip.get(flKeys.find((k) => k.startsWith('점검표_'))));
check('이 층 받기: 점검표에 다른 층 기록이 섞이지 않음', flCsv.includes('지하2층') && !flCsv.includes('8층'), flCsv.slice(0, 200));
writeFileSync(resolve(out, '사진대지-지하2층.hwpx'), flZip.get(flKeys.find((k) => k.startsWith('사진대지_'))));
await api('PATCH', `/p/${MAIN}/tags`, { add: [{ photoId: PH[0], tag: '3.2.2 배수성능' }], remove: [] });
const all = await save(a, () => a.getByRole('button', { name: /전체 받기/ }).click());
const allZip = unzip(all.bytes);
const keys = [...allZip.keys()];
const inPhotos = keys.filter((k) => k.startsWith('사진/'));
check('전체 받기: 층 폴더별 사진 9장', all.name === '한빛빌딩_2026-12-15.zip' && inPhotos.length === 9 && new Set(inPhotos.map((k) => k.split('/')[1])).size === 3, inPhotos.join(' | '));
check('전체 받기: 사진 원본 9장 그대로', inPhotos.map((k) => sha(allZip.get(k))).sort().join() === PIC.slice(0, 9).map((x) => sha(x.bytes)).sort().join());
check('전체 받기: 핀 평면도·사진대지·점검표·핀 목록·녹음', ['평면도/', '사진대지_', '점검표_', '핀 찍은 것 목록_', '녹음/'].every((h) => keys.some((k) => k.startsWith(h))), keys.filter((k) => !k.startsWith('사진/')).join(' | '));
check('전체 받기: 항목을 붙인 사진은 보고서항목별 폴더에도', keys.filter((k) => k.startsWith('보고서항목별/')).join('|') === '보고서항목별/3.2.2 방화문 현황 -1.jpg', keys.filter((k) => k.startsWith('보고서항목별/')).join(' | '));
check('빠진 사진 없음', !keys.includes('빠진 사진.txt'));
writeFileSync(resolve(out, '핀평면도-8층.png'), allZip.get(keys.find((k) => k.startsWith('평면도/8층'))));
const csv = allZip.get(keys.find((k) => k.startsWith('핀 찍은 것 목록'))).toString('utf8');
check('핀 목록에 층·핀·위치·메모·파일 이름', csv.includes('핀 1-2') && csv.includes('누수 자국') && csv.includes('지하2층_핀1_방화문_1.jpg'), `${csv.split('\r\n').length - 2}줄`);

console.log('다른 층으로 옮기기');
await floorBtn('8층').click();
for (const i of [5, 6]) await photo(PH[i]).locator('button.thumb').click();
await a.getByRole('button', { name: '다른 층으로 옮기기' }).click();
await a.locator('[data-testid="floor-picker"]').waitFor();
await a.screenshot({ path: resolve(out, '3-층-고르기-1366.png') });
await a.locator('[data-testid="floor-picker"] button', { hasText: '지하3층' }).click();
const ask = await a.getByRole('alertdialog').textContent();
check('옮기기 전에 몇 장을 어디로 옮기는지 여쭘', /사진 2장을 「지하3층」으로 옮길까요/.test(ask) && /휴대폰의 화면은 바뀌지 않아요/.test(ask) && /원래 핀이나 층을 지우면 이 사진이 되돌아가거나 지워져요/.test(ask), ask);
await a.getByRole('alertdialog').getByRole('button', { name: '옮기기' }).click();
check('옮겼다는 안내(원래 핀을 지우지 말라는 말과 함께)와 「되돌리기」', await seen(a.locator('[data-testid="moved"]', { hasText: '원래 핀을 지우지 마세요' })));
await sleep(500);
check('옮긴 뒤 안내가 바로 눈에 보이는 자리에 있음', await a.locator('[data-testid="moved"]').evaluate((el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight; }));
await a.screenshot({ path: resolve(out, '3-옮긴-뒤-1366.png') });
await a.setViewportSize({ width: 375, height: 812 });
await a.locator('[data-testid="moved"]').scrollIntoViewIfNeeded();
await sleep(300);
check('옮겼다는 안내가 375px 에서도 넘치지 않음', await a.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
await a.screenshot({ path: resolve(out, '3-옮긴-뒤-375.png') });
await a.setViewportSize({ width: 1366, height: 860 });
await sleep(300);
let v = await viewOf(MAIN);
const sheetOf = (view, pid) => view.pins.find((p) => p.id === view.photos.find((x) => x.id === pid)?.pinId)?.sheetId;
check('서버에도 옮겨짐, 사진 수는 그대로, 핀은 그대로', sheetOf(v, PH[5]) === S.b3 && sheetOf(v, PH[6]) === S.b3 && v.photos.length === 9 && v.pins.some((p) => p.id === P.f8b && p.sheetId === S.f8));
check('층 목록의 장수도 바뀜', /지하3층2장/.test(await floorBtn('지하3층').textContent()), await floorBtn('지하3층').textContent());
// 옮긴 사진을 지워도 「없어요. 다시 골라 옮겨 주세요」로 세지 않는다(2026-12-31 검토). 한 번에 지운 것은 한 줄로 되살린다
await floorBtn('지하3층').click();
await a.locator('[data-testid="dash-photo"], [data-testid="photo-group"]').first().waitFor();
await a.getByRole('button', { name: '크게 보기' }).first().click();
await a.locator('.viewer img').waitFor();
await a.locator('.viewer').getByRole('button', { name: '이 사진 지우기' }).click();
await a.getByRole('alertdialog').getByRole('button', { name: '휴지통으로' }).click();
await a.getByTestId('trash-photos').first().waitFor();
await a.locator('.viewer').getByRole('button', { name: '닫기' }).click();
const movedText = await a.locator('[data-testid="moved"]').textContent();
check('옮긴 사진 하나를 지우면 안내는 「1장」으로, 「없어요」는 안 뜸', /사진 1장을 「지하3층」/.test(movedText) && !/없어요/.test(movedText), movedText);
await a.getByTestId('trash-photos').first().getByRole('button', { name: '되살리기' }).click();
await a.locator('[data-testid="moved"]', { hasText: '사진 2장을' }).waitFor();
await a.getByRole('button', { name: '「지하3층」 보기' }).click();
check('옮긴 사진은 「층 사진」 묶음에(도면에 거짓 핀 없음)', (await seen(a.getByRole('heading', { name: /층 사진/ }))) && (await a.locator('[data-testid="floor-plan"] .pin').count()) === 0);
await floorBtn('8층').click();
await photo(PH[7]).locator('button.thumb').click();
await a.getByRole('button', { name: '다른 층으로 옮기기' }).click();
await a.getByRole('button', { name: '목록에 없는 층 만들기' }).click();
await a.getByLabel('새로 만들 층 이름').fill('옥탑 1층');
await a.getByRole('button', { name: '이 층으로 하기' }).click();
await a.getByRole('alertdialog').getByRole('button', { name: '옮기기' }).click();
await a.locator('[data-testid="moved"]').waitFor();
await sleep(400);
check('목록에 없는 층을 만들어 옮김', (await floorBtn('옥탑 1층').count()) === 1);
await a.getByRole('button', { name: '되돌리기' }).click();
check('되돌리기', await seen(a.getByText('사진 1장을 원래 자리로 되돌렸어요.')));
await sleep(400);
v = await viewOf(MAIN);
check('되돌린 사진은 원래 핀으로, 빈 층은 목록에서 사라짐', v.photos.find((p) => p.id === PH[7]).pinId === P.f8b && (await floorBtn('옥탑 1층').count()) === 0);

console.log('휴대폰 사진 넣기');
const pad = (n) => String(n).padStart(2, '0');
const shot = (i, h, m, s) => withExif(PIC[i].bytes, `2026:12:15 ${pad(h)}:${pad(m)}:${pad(s)}`);
const phone = [
  { name: 'A1.jpg', mimeType: 'image/jpeg', buffer: shot(15, 14, 0, 0) },
  { name: 'A2.jpg', mimeType: 'image/jpeg', buffer: shot(16, 14, 0, 30) },
  { name: 'A3.jpg', mimeType: 'image/jpeg', buffer: shot(17, 14, 1, 0) },
  { name: 'B1.jpg', mimeType: 'image/jpeg', buffer: shot(18, 14, 20, 0) },
  { name: 'B2.jpg', mimeType: 'image/jpeg', buffer: shot(19, 14, 20, 20) },
  { name: 'KakaoTalk_1.jpg', mimeType: 'image/jpeg', buffer: PIC[20].bytes },
  { name: '동영상.mp4', mimeType: 'video/mp4', buffer: Buffer.from('x') },
];
await a.getByTestId('add-photos').click();
await a.getByRole('button', { name: /^휴대폰 사진 넣기/ }).click();
await a.locator('[data-testid="import-input"]').setInputFiles(phone);
await a.locator('[data-testid="bundle"]').first().waitFor();
const bundles = await a.locator('[data-testid="bundle"] h3').allTextContents();
check('찍은 시각으로 묶음(3장·2장) + 시각 모르는 사진 따로', bundles.length === 3 && /사진 3장/.test(bundles[0]) && /사진 2장/.test(bundles[1]) && /시각을 모르는/.test(bundles[2]), bundles.join(' | '));
check('동영상은 빼고 알림', await seen(a.getByText(/넣을 수 없는 파일 1개는 뺐어요/)));
// 첫 묶음의 셋째 사진부터 다른 층
await a.locator('[data-testid="bundle"]').first().locator('.thumb').nth(2).click();
await a.getByRole('button', { name: '이 사진부터 다른 층' }).click();
check('「이 사진부터 다른 층」으로 나눔', (await a.locator('[data-testid="bundle"]').count()) === 4);
await a.screenshot({ path: resolve(out, '4-사진-넣기-1366.png'), fullPage: true });
const pickFloor = async (i, name) => {
  await a.locator('[data-testid="bundle"]').nth(i).locator('.dash-bundle-floor').click();
  await a.locator('[data-testid="floor-picker"] button', { hasText: name }).click();
};
await pickFloor(0, '지하3층');
await pickFloor(1, '지하2층');
await pickFloor(2, '지하2층');
await a.getByRole('button', { name: '5장 넣기' }).click();
check('층을 안 고른 사진이 있으면 여쭘', /층을 안 고른 사진 1장/.test(await a.getByRole('alertdialog').textContent()));
await a.getByRole('alertdialog').getByRole('button', { name: '5장만 넣기' }).click();
await a.locator('[data-testid="import-result"]').waitFor({ timeout: 30000 });
check('5장을 넣었다는 안내', /사진 5장을 넣었어요/.test(await a.locator('[data-testid="import-result"]').textContent()));
v = await viewOf(MAIN);
const mine = v.photos.filter((p) => p.id.startsWith('pc-'));
check('서버: 5장 모두 올라옴, 찍은 시각·층이 맞음', mine.length === 5 && mine.every((p) => p.uploaded && p.thumb) && mine.filter((p) => sheetOf(v, p.id) === S.b3).length === 2 && mine.some((p) => p.takenAt === new Date(2026, 11, 15, 14, 20, 20).getTime()));
await a.getByRole('button', { name: '사진 더 넣기' }).click();
await a.locator('[data-testid="import-input"]').setInputFiles(phone.slice(0, 5));
await a.locator('[data-testid="bundle"]').first().waitFor();
await pickFloor(0, '8층');
await pickFloor(1, '8층');
await a.getByRole('button', { name: '5장 넣기' }).click();
await a.locator('[data-testid="import-result"]').waitFor({ timeout: 30000 });
const again = await a.locator('[data-testid="import-result"]').textContent();
check('같은 사진을 또 넣어도 두 벌이 되지 않음', /새로 넣은 사진이 없어요/.test(again) && /5장은 이미 들어 있어서/.test(again) && (await viewOf(MAIN)).photos.length === 14, again);
await a.getByRole('button', { name: '도면에서 보기' }).last().click();

console.log('다른 점검에서 사진 가져오기');
await a.getByTestId('add-photos').click();
await a.getByRole('button', { name: /^다른 점검에서 사진 가져오기/ }).click();
await a.locator('[data-testid="merge-list"] button', { hasText: '한빛빌딩 2' }).click();
await a.locator('[data-testid="merge-floor"]').first().waitFor();
check('층을 고르기 전에는 가져올 수 없음', await a.getByRole('button', { name: '가져오기', exact: true }).isDisabled());
await a.locator('[data-testid="merge-floor"]').first().locator('.dash-bundle-floor').click();
await a.locator('[data-testid="floor-picker"] button', { hasText: '8층' }).click();
await a.locator('[data-testid="merge-floor"]').first().locator('.dash-mini-plan img').nth(1).waitFor();
await sleep(300);
check('같은 도면이면 「핀 그대로」가 골라져 있음', (await a.locator('[data-testid="merge-floor"]').first().getByRole('button', { name: /핀 그대로/ }).getAttribute('aria-pressed')) === 'true');
await a.locator('[data-testid="merge-floor"]').nth(1).locator('.dash-bundle-floor').click();
await a.locator('[data-testid="floor-picker"] button', { hasText: '지하2층' }).click();
await a.locator('[data-testid="merge-floor"]').nth(1).locator('.dash-mini-plan img').nth(1).waitFor();
await sleep(300);
check('다른 도면이면 「사진만 그 층으로」가 골라져 있음', (await a.locator('[data-testid="merge-floor"]').nth(1).getByRole('button', { name: /사진만 그 층으로/ }).getAttribute('aria-pressed')) === 'true');
await a.screenshot({ path: resolve(out, '5-합치기-1366.png'), fullPage: true });
await a.getByRole('button', { name: '가져오기', exact: true }).click();
await a.locator('[data-testid="merge-result"]').waitFor({ timeout: 30000 });
const merged = await a.locator('[data-testid="merge-result"]').textContent();
check('모두 들어왔는지 세어 알려 줌', /모두 이 점검에 있어요/.test(merged), merged);
await a.screenshot({ path: resolve(out, '6-합친-뒤-1366.png') });
v = await viewOf(MAIN);
const old = await viewOf(OLD);
check('5장 모두 있고 층이 맞음, 겹친 핀 번호는 뒤 번호로', v.photos.length === 19 && OPH.slice(0, 4).every((x) => sheetOf(v, x) === S.f8) && sheetOf(v, OPH[4]) === S.b2 && v.pins.find((p) => p.id === OP[0]).number > 2, `핀 번호 ${v.pins.find((p) => p.id === OP[0])?.number}`);
check('옛 점검은 아직 그대로', old.photos.length === 5);
// 합친 뒤에 그 휴대폰이 메모를 덧붙인 경우 — 메모가 빠진 채 휴지통에 들어가면 안 된다
{
  const { prior: _p, ...late } = old.pins.find((p) => p.id === OP[0]);
  await api('PUT', `/p/${OLD}/field`, { project: old.project, sheets: [], pins: [{ ...late, memo: '나중에 쓴 메모', updatedAt: Date.now() }], photos: [], audios: [], tombstones: [], files: [] });
  await a.getByRole('button', { name: '옛 점검 휴지통에 넣기' }).click();
  await a.getByRole('alertdialog').getByRole('checkbox').check();
  await a.getByRole('alertdialog').getByRole('button', { name: '휴지통으로' }).click();
  check('그사이 휴대폰에서 메모를 쓰면 휴지통에 넣지 않고 알림', (await seen(a.locator('[data-testid="merge-result"]', { hasText: '메모 1개' }))) && !(await api('GET', '/trash')).projects.some((p) => p.id === OLD), await a.locator('[data-testid="merge-result"]').textContent());
  await a.getByRole('button', { name: '다시 가져오기' }).click();
  check('다시 가져오면 그 메모도 들어옴', (await seen(a.locator('[data-testid="merge-result"]', { hasText: '모두 이 점검에 있어요' }))) && (await viewOf(MAIN)).pins.find((p) => p.id === OP[0])?.memo === '나중에 쓴 메모' && (await viewOf(MAIN)).photos.length === 19);
}
await a.getByRole('button', { name: '옛 점검 휴지통에 넣기' }).click();
await a.getByRole('alertdialog').getByRole('button', { name: '휴지통으로' }).click();
check('휴대폰이 다 올라갔는지 확인해야 휴지통으로', await seen(a.getByText('위 문장을 확인하고 체크해 주세요.')));
await a.getByRole('alertdialog').getByRole('checkbox').check();
await a.getByRole('alertdialog').getByRole('button', { name: '휴지통으로' }).click();
check('휴지통에 넣었다는 안내', await seen(a.getByText(/옛 점검을 휴지통에 넣었어요/)));
const trash = await api('GET', '/trash');
check('옛 점검은 휴지통에(되살릴 수 있음)', trash.projects.some((p) => p.id === OLD));

console.log('인터넷이 끊길 때');
await pc.setOffline(true);
await a.getByRole('button', { name: /이 층 받기/ }).click();
check('쉬운 말로 알림', await seen(a.getByText(/서버에 연결하지 못했어요|사진을 받지 못했어요/)));
await pc.setOffline(false);

console.log('다른 탭');
await a.getByRole('tab', { name: '사진에 항목 붙이기' }).click();
check('항목 붙이기 탭: 옮긴 사진도 「층 사진」으로 보임', await seen(a.locator('[data-testid="dash-pin"] h3', { hasText: '층 사진' })));
await a.getByRole('tab', { name: '건물 정보·서류' }).click();
check('건물 정보·서류 탭', await seen(a.getByRole('heading', { name: '건물 정보' })));

console.log('좁은 화면(375px)');
const narrow = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
const n = await narrow.newPage();
watch(n);
await login(n, `/d/${MAIN}`);
const floorBox = n.getByTestId('floor-list-select');
await floorBox.waitFor();
check('375px: 층은 고르기 칸 하나로(옆으로 미는 줄 없음)', !(await n.getByTestId('floor-list').isVisible()) && (await floorBox.locator('option').count()) >= 4);
await floorBox.selectOption(S.f8);
await pinAt(n, '1').waitFor();
await sleep(500);
const over = () => n.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
const o1 = await over();
await n.screenshot({ path: resolve(out, '7-8층-375.png'), fullPage: true });
await n.locator('[data-testid="floor-photo"] button.thumb').first().click();
await n.locator('.dash-bar').waitFor();
const o2 = await over();
await n.screenshot({ path: resolve(out, '8-고른-뒤-375.png') });
const bar = await n.locator('.dash-bar').boundingBox();
check('375px 에서 옆으로 넘치지 않음', o1 <= 0 && o2 <= 0, `${o1}/${o2}`);
check('375px 아래 단추 칸이 화면 절반을 넘지 않음', bar.height < 300, `${Math.round(bar.height)}px`);
const tiny = await n.evaluate(() =>
  [...document.querySelectorAll('body *')].filter((e) => e.offsetParent && [...e.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim()) && parseFloat(getComputedStyle(e).fontSize) < 13).map((e) => e.textContent.slice(0, 20)),
);
check('13px보다 작은 글자 없음', tiny.length === 0, tiny.join(' | '));
const low = await n.evaluate(() => [...document.querySelectorAll('.dash button')].filter((e) => e.offsetParent && e.getBoundingClientRect().height < 43).map((e) => `${e.textContent.slice(0, 12)} ${Math.round(e.getBoundingClientRect().height)}`));
check('누르는 곳이 모두 44px 이상', low.length === 0, low.join(' | '));

const csp = consoleErrors.filter((e) => /Content Security Policy|Refused to/i.test(e));
check('보안 규칙(CSP) 때문에 막힌 것 없음', csp.length === 0, csp.slice(0, 3).join(' | '));
const broken = consoleErrors.filter((e) => /TypeError|ReferenceError|is not a function|Cannot read/i.test(e));
check('화면 오류 없음', broken.length === 0, broken.slice(0, 3).join(' | '));
await browser.close();
writeFileSync(resolve(out, 'result.json'), JSON.stringify({ at: new Date().toISOString(), app: APP, results, consoleErrors: consoleErrors.slice(0, 50) }, null, 2));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length}개 중 ${results.length - failed.length}개 통과${failed.length ? ` — 실패: ${failed.map((f) => f.name).join(', ')}` : ''}`);
process.exit(failed.length ? 1 : 0);
