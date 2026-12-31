// 3단계 사무실 PC 화면 P1~P4 확인(실제 Edge, 가짜 서버) — docs/설계-서버·대시보드.md §1 PC 표·§6 3단계.
// 사용: npm run fake-server · npm run dev:fake 를 켠 뒤  node scripts/dash-check.mjs [앱 주소]
// 시험 자료는 휴대폰과 같은 API(현장 기록 보내기 → 올리기 주소 → PUT → 확인)로 가짜 서버에 넣는다(지어낸 건물·그린 그림).
// 결과: test-output/dash-check/result.json, 받은 파일 downloads/, 화면 사진 *.png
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
const out = resolve('test-output/dash-check');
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
const seen = (loc, ms = 5000) => loc.first().waitFor({ state: 'visible', timeout: ms }).then(() => true, () => false);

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

// 1초짜리 소리(WAV)
function wav() {
  const rate = 8000;
  const n = rate;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin((i / rate) * 2 * Math.PI * 440) * 8000), 44 + i * 2);
  return b;
}

/** 휴대폰처럼 점검 하나 올리기 */
async function seedProject(images, p) {
  const files = [];
  const add = (kind, id, bytes, mime) => {
    files.push({ kind, id, bytes, mime, size: bytes.length, sha256: sha(bytes) });
    return files.at(-1);
  };
  for (const s of p.sheets) if (s.kind === 'plan') s.sha256 = add('sheet', s.id, images.plan, 'image/png').sha256;
  for (const ph of p.photos) {
    add('photo', ph.id, images.photos[ph.img], 'image/jpeg');
    add('thumb', ph.id, images.thumbs[ph.img], 'image/jpeg');
    ph.size = images.photos[ph.img].length;
  }
  for (const a of p.audios) add('audio', a.id, wav(), 'audio/wav');
  const now = Date.now();
  const project = { id: p.id, name: p.name, date: p.date, createdAt: now, updatedAt: now, metaUpdatedAt: now };
  await api('PUT', `/p/${p.id}/field`, {
    project,
    sheets: p.sheets.map((s) => ({ mime: s.kind === 'plan' ? 'image/png' : '', width: 800, height: 600, createdAt: now, updatedAt: now, ...s })),
    pins: p.pins.map((x) => ({ x: 0.5, y: 0.5, memo: '', createdAt: now, updatedAt: now, ...x })),
    photos: p.photos.map(({ img, ...x }) => ({ mime: 'image/jpeg', origName: 'IMG.jpg', createdAt: now, updatedAt: now, ...x })),
    audios: p.audios.map((a) => ({ mime: 'audio/wav', durationMs: 1000, createdAt: now, ...a })),
    tombstones: [],
    files: files.map(({ bytes, ...f }) => f),
  });
  for (const f of files) {
    const t = await api('POST', `/p/${p.id}/files/upload-url`, { kind: f.kind, id: f.id, sha256: f.sha256, size: f.size, mime: f.mime });
    if (!t.done) {
      const r = await fetch(t.url, { method: 'PUT', headers: t.headers, body: f.bytes });
      if (!r.ok) throw new Error(`PUT ${r.status}`);
      await api('POST', `/p/${p.id}/files/done`, { kind: f.kind, id: f.id, sha256: f.sha256, size: f.size });
    }
  }
  await api('PUT', `/p/${p.id}/field`, { project, sheets: [], pins: [], photos: [], audios: [], tombstones: [], files: [] });
  return files;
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

// 시험 그림: 브라우저에서 그려 만든다
const painter = await (await browser.newContext()).newPage();
await painter.goto(APP);
const images = await painter.evaluate(async () => {
  const draw = async (w, h, label, type, hue) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d');
    g.fillStyle = `hsl(${hue} 40% 80%)`;
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#173541';
    g.font = `bold ${Math.round(h / 5)}px sans-serif`;
    g.fillText(label, w / 10, h / 2);
    const b = await new Promise((r) => c.toBlob(r, type, 0.9));
    return Array.from(new Uint8Array(await b.arrayBuffer()));
  };
  const photos = [];
  const thumbs = [];
  for (let i = 0; i < 8; i++) {
    photos.push(await draw(1600, 1200, `사진 ${i + 1}`, 'image/jpeg', i * 40));
    thumbs.push(await draw(320, 240, `작게 ${i + 1}`, 'image/jpeg', i * 40));
  }
  return { plan: await draw(800, 600, 'PLAN B1', 'image/png', 200), photos, thumbs };
});
await painter.context().close();
const imgs = { plan: Buffer.from(images.plan), photos: images.photos.map((x) => Buffer.from(x)), thumbs: images.thumbs.map((x) => Buffer.from(x)) };

const P1 = id('hanbit');
const S1 = id('sheet');
const S2 = id('sheet');
const R = [id('pin'), id('pin'), id('pin')];
const PH = Array.from({ length: 6 }, () => id('photo'));
const AU = id('audio');
const base = Date.now() - 3600_000;
const p1 = {
  id: P1,
  name: '한빛빌딩',
  date: '2026-12-01',
  sheets: [
    { id: S1, name: '지하1층', order: 0, kind: 'plan' },
    { id: S2, name: '옥상', order: 1, kind: 'noplan' },
  ],
  pins: [
    { id: R[0], sheetId: S1, number: 1, location: '집수정', memo: '물 고임', place: '지하', measures: [{ name: '균열폭', value: '0.3', unit: 'mm' }] },
    { id: R[1], sheetId: S1, number: 2, location: '기계실 벽', place: '지하', method: 'owner' },
    { id: R[2], sheetId: S2, number: 1, location: '방수층', place: '옥상' },
  ],
  photos: [
    { id: PH[0], pinId: R[0], img: 0, takenAt: base + 1 },
    { id: PH[1], pinId: R[0], img: 1, takenAt: base + 2 },
    { id: PH[2], pinId: R[0], img: 2, takenAt: base + 3 },
    { id: PH[3], pinId: R[1], img: 3, takenAt: base + 4 },
    { id: PH[4], pinId: R[1], img: 4, takenAt: base + 5 },
    { id: PH[5], pinId: R[2], img: 5, takenAt: base + 6 },
  ],
  audios: [{ id: AU, pinId: R[0] }],
};
const seeded = await seedProject(imgs, p1);
const one = (name, date, img) => {
  const s = id('sheet');
  const r = id('pin');
  return { id: id('proj'), name, date, sheets: [{ id: s, name: '1층', order: 0, kind: 'noplan' }], pins: [{ id: r, sheetId: s, number: 1, location: '로비' }], photos: [{ id: id('photo'), pinId: r, img, takenAt: base }], audios: [] };
};
await seedProject(imgs, one('푸른마을 아파트', '2026-12-05', 6));
await seedProject(imgs, one('한빛빌딩 별관', '2026-11-20', 7));
console.log('시험 자료: 점검 3건(한빛빌딩 사진 6장·녹음 1개)');

// ── PC 1366px ──
const pcA = await browser.newContext({ viewport: { width: 1366, height: 860 }, acceptDownloads: true, permissions: ['clipboard-read', 'clipboard-write'] });
const a = await pcA.newPage();
watch(a);
await a.goto(`${APP}#/d`);
console.log('P1 들어가기 + 점검 목록');
await a.getByRole('button', { name: '들어가기' }).click();
await a.getByLabel('아이디').fill(USER);
await a.getByLabel('비밀번호', { exact: true }).fill(PASS);
await a.getByRole('button', { name: '들어가기' }).click();
await a.locator('h1', { hasText: '점검 목록' }).waitFor();
await a.locator('[data-testid="dash-row"]').first().waitFor();
const names = await a.locator('[data-testid="dash-row"] .name').allTextContents();
check('휴대폰에서 올린 점검이 목록에 보임(점검일 최근 순)', names.join('|') === '푸른마을 아파트|한빛빌딩|한빛빌딩 별관', names.join(' | '));
const row1 = await a.locator('[data-testid="dash-row"]', { hasText: '한빛빌딩' }).first().textContent();
check('줄마다 건물 이름·점검일·「사진 6장」(모두 올라왔으면 「중」 없이)', /2026\.12\.01/.test(row1) && /사진 6장(?! 중)/.test(row1) && !/올라옴/.test(row1), row1);
await a.getByLabel('건물 이름·주소로 찾기').fill('한빛');
await sleep(200);
check('「건물 이름·주소로 찾기」', (await a.locator('[data-testid="dash-row"]').count()) === 2);
await a.screenshot({ path: resolve(out, 'p1-1366.png'), fullPage: true });

console.log('P2 사진에 세움터 항목 붙이기');
await a.locator('[data-testid="dash-row"]').filter({ hasText: '2026.12.01' }).getByRole('button').click();
await a.locator('h1', { hasText: '한빛빌딩' }).waitFor();
await a.getByRole('tab', { name: '사진에 항목 붙이기' }).click();
await a.locator('[data-testid="dash-photo"] img').first().waitFor();
await sleep(500);
const heads = await a.locator('.dash h2').allTextContents();
const pinHeads = await a.locator('[data-testid="dash-pin"] h3').allTextContents();
check('층 → 기록(번호·위치 이름) 순서', heads.filter((h) => h !== '건물 정보').slice(0, 2).join('|') === '지하1층|옥상' && pinHeads.join('|') === '핀 1 · 집수정|핀 2 · 기계실 벽|기록 1 · 방수층', `${heads.join(',')} / ${pinHeads.join(',')}`);
const loaded = await a.locator('[data-testid="dash-photo"] img').evaluateAll((els) => els.filter((e) => e.complete && e.naturalWidth > 0).length);
check('작은 그림 6장이 보임', loaded === 6, `${loaded}장`);
await a.screenshot({ path: resolve(out, 'p2-1366.png'), fullPage: true });
const memo = await a.locator('[data-testid="dash-pin"]').first().locator('.dash-memo').textContent();
check('기록 메모·잰 값·위치 낱말이 보임', /물 고임/.test(memo) && /균열폭: 0.3mm/.test(memo) && /위치: 지하/.test(memo), memo.replace(/\n/g, ' / '));
// 집수정 사진 3장 + 기계실 벽 사진 1장 고르기 → 3.2.2 배수성능
const tiles = a.locator('[data-testid="dash-photo"] button.thumb');
for (const i of [0, 1, 2, 3]) await tiles.nth(i).click();
check('고른 수가 아래에 보임', await seen(a.getByText('사진 4장 골랐어요')));
await a.getByRole('button', { name: '항목 붙이기' }).click();
const itemButtons = await a.locator('.dash-items .btn').count();
check('항목 고르기: 47개 항목(5묶음)', itemButtons === 47 && (await a.locator('.dash-groups h3').count()) === 5, `${itemButtons}개`);
await a.screenshot({ path: resolve(out, 'p2-picker-1366.png') });
await a.getByRole('button', { name: '3.2.2 배수성능' }).click();
check('붙였다는 안내', await seen(a.getByText('사진 4장에 「3.2.2 배수성능」을 붙였어요.')));
await sleep(500);
const tagCount = await a.locator('.dash-tag', { hasText: '3.2.2 배수성능' }).count();
check('사진 아래에 항목 이름이 보임', tagCount === 4, `${tagCount}개`);
// 옥상 사진 → 3.1.2 옥상의조경, 기계실 벽 두 번째 사진 → 3.2.2
await tiles.nth(5).click();
await a.getByRole('button', { name: '항목 붙이기' }).click();
check('방금 쓴 항목은 맨 위 「이 점검에서 쓴 항목」에', (await a.getByTestId('used-items').getByRole('button').allTextContents()).map((t) => t.trim()).join() === '3.2.2 배수성능');
await a.getByRole('button', { name: '3.1.2 옥상의조경' }).click();
await a.getByText('사진 1장에 「3.1.2 옥상의조경」을 붙였어요.').waitFor();
// 항목 없는 사진만
await a.getByLabel('항목 없는 사진만').check();
await sleep(200);
check('「항목 없는 사진만」', (await a.locator('[data-testid="dash-photo"]').count()) === 1);
await a.getByLabel('항목 없는 사진만').uncheck();
// 항목 빼기: 집수정 세 번째 사진의 3.2.2
await a.locator('[data-testid="dash-photo"]').nth(2).locator('.dash-tag').first().click();
await a.getByRole('alertdialog').getByRole('button', { name: '이 항목 빼기' }).click();
await a.getByText('항목을 뺐어요.').waitFor();
await sleep(400);
check('항목 이름을 누르면 「이 항목 빼기」', (await a.locator('[data-testid="dash-photo"]').nth(2).locator('.dash-tag').count()) === 0);
// 크게 보기 → 이 사진 받기
await a.locator('[data-testid="dash-photo"]').first().getByRole('button', { name: '크게 보기' }).click();
await a.locator('.viewer img').waitFor();
const bigOk = await a.locator('.viewer img').evaluate((e) => e.complete && e.naturalWidth === 1600);
// 다음 사진이 뜨기 전에 「이전 사진」 → 앞 사진이 다시 떠야 한다(버린 그림 주소를 써서 「열 수 없는 사진」이 뜨던 것, 2026-12-31 검토)
let slow = true;
await a.route('**/*', async (route) => {
  if (slow && route.request().resourceType() === 'fetch' && route.request().method() === 'GET') await new Promise((f) => setTimeout(f, 600));
  await route.continue().catch(() => {});
});
for (let i = 0; i < 3; i += 1) {
  await a.getByRole('button', { name: '다음 사진' }).click();
  await sleep(120);
  await a.getByRole('button', { name: '이전 사진' }).click();
  await sleep(120);
}
slow = false;
await a.unroute('**/*');
await a.locator('.viewer img').waitFor();
await sleep(900);
check('「다음」→ 뜨기 전에 「이전」을 거듭 눌러도 앞 사진이 제대로 보임', await a.locator('.viewer').evaluate((e) => { const i = e.querySelector('img'); return !!i && i.complete && i.naturalWidth === 1600 && !/열 수 없는|받지 못했어요/.test(e.textContent); }), await a.locator('.viewer').textContent());
const [d1] = await Promise.all([a.waitForEvent('download'), a.getByRole('button', { name: '이 사진 받기' }).click()]);
const big = resolve(out, 'downloads', d1.suggestedFilename());
await d1.saveAs(big);
check('「크게 보기」 원본 + 이 사진 받기', bigOk && d1.suggestedFilename() === '지하1층_핀1_집수정_1.jpg' && sha(readFileSync(big)) === sha(imgs.photos[0]), d1.suggestedFilename());
await a.getByRole('button', { name: '닫기' }).click();

// 고른 뒤 다른 층만 보면 — 안 보이는 사진에도 붙거나 지워진다는 것을 알린다
await a.locator('[data-testid="dash-photo"] .thumb').first().click();
await a.getByTestId('tag-floors').getByRole('button', { name: /^옥상/ }).click();
check('안 보이는 사진을 골라 둔 것이 있으면 아래 줄에 알림', await seen(a.getByText('사진 1장 골랐어요 (안 보이는 1장 포함)')));
await a.getByRole('button', { name: '항목 붙이기' }).click();
check('항목 고르기 창에도 알림', /1장은 지금 화면에 안 보여요/.test(await a.getByTestId('hidden-picked').textContent()));
await a.getByRole('dialog').getByRole('button', { name: '그만두기' }).click();
await a.getByTestId('trash-selected').click();
check('지우기 확인 창에도 알림', /안 보이는 사진 1장도 함께 지워요/.test(await a.getByRole('alertdialog').textContent()));
await a.getByRole('alertdialog').getByRole('button', { name: '그대로 두기' }).click();
await a.getByRole('button', { name: '모두 취소' }).click();
await a.getByTestId('tag-floors').getByRole('button', { name: /^모든 층/ }).click();

console.log('P4 녹음 듣기');
await a.getByRole('button', { name: /녹음 1 듣기/ }).click();
await a.locator('.dash-audio audio').waitFor();
const dur = await a.locator('.dash-audio audio').evaluate(
  (el) =>
    new Promise((r) => {
      if (el.readyState >= 1) return r(el.duration);
      el.addEventListener('loadedmetadata', () => r(el.duration), { once: true });
      setTimeout(() => r(-1), 5000);
    }),
);
check('녹음이 재생됨(길이 약 1초)', dur > 0.9 && dur < 1.1, `${dur}초`);

console.log('두 PC에서 같은 사진에 다른 항목을 동시에');
const pcB = await browser.newContext({ viewport: { width: 1366, height: 860 } });
const b = await pcB.newPage();
watch(b);
await b.goto(`${APP}#/login?back=${encodeURIComponent(`/d/${P1}`)}`);
await b.getByLabel('아이디').fill(USER);
await b.getByLabel('비밀번호', { exact: true }).fill(PASS);
await b.getByRole('button', { name: '들어가기' }).click();
await b.getByRole('tab', { name: '사진에 항목 붙이기' }).click();
await b.locator('[data-testid="dash-photo"] img').first().waitFor();
await a.reload();
await a.getByRole('tab', { name: '사진에 항목 붙이기' }).click();
await a.locator('[data-testid="dash-photo"] img').first().waitFor();
const target = 4; // 기계실 벽 두 번째 사진(항목 없음)
await a.locator('[data-testid="dash-photo"] button.thumb').nth(target).click();
await b.locator('[data-testid="dash-photo"] button.thumb').nth(target).click();
await a.getByRole('button', { name: '항목 붙이기' }).click();
await b.getByRole('button', { name: '항목 붙이기' }).click();
await Promise.all([a.getByRole('button', { name: '3.4.2 담장' }).click(), b.getByRole('button', { name: '3.4.3 지반침하' }).click()]);
await Promise.all([a.getByText(/3\.4\.2 담장」을 붙였어요/).waitFor(), b.getByText(/3\.4\.3 지반침하」[을를] 붙였어요/).waitFor()]);
const v = (await api('GET', `/p/${P1}`)).view;
const tagsX = v.photos.find((p) => p.id === PH[4]).tags;
check('두 PC가 동시에 붙여도 둘 다 남음', tagsX.includes('3.4.2 담장') && tagsX.includes('3.4.3 지반침하'), tagsX.join(', '));
await a.reload();
await a.getByRole('tab', { name: '사진에 항목 붙이기' }).click();
await a.locator('[data-testid="dash-photo"] img').first().waitFor();
await sleep(300);
const shown = await a.locator('[data-testid="dash-photo"]').nth(target).locator('.dash-tag').allTextContents();
check('다시 불러오면 두 항목이 다 보임', shown.includes('3.4.2 담장') && shown.includes('3.4.3 지반침하'), shown.join(', '));

console.log('P3 세움터 순서로 받기');
await a.getByRole('tab', { name: '세움터 순서로 받기' }).click();
await a.locator('[data-testid="order-item"]').first().waitFor();
const order = await a.locator('[data-testid="order-item"] h2').allTextContents();
check(
  '3.1.1 → 3.5.10 순서, 사진이 있는 항목만',
  order.map((x) => x.split(' ')[0]).join('|') === '3.1.2|3.2.2|3.4.2|3.4.3',
  order.join(' | '),
);
const caps = await a.locator('[data-testid="order-item"]').nth(1).locator('.dash-caption').allTextContents();
check(
  '자동 설명 한 줄(위치·잰 값·소유자 제공)',
  caps.join('|') === '집수정 현황(위치: 지하)(균열폭: 0.3mm)|집수정 현황(위치: 지하)(균열폭: 0.3mm)|기계실 벽 현황(위치: 지하)(건축물소유자제공자료)',
  caps.join(' | '),
);
await a.locator('[data-testid="order-item"]').nth(1).getByRole('button', { name: '설명 복사' }).first().click();
await a.getByText('설명을 복사했어요. 세움터에 붙여 넣으세요.').waitFor();
const clip = await a.evaluate(() => navigator.clipboard.readText());
check('「설명 복사」', clip === '집수정 현황(위치: 지하)(균열폭: 0.3mm)', clip);
const doneText = () => a.locator('[data-testid="order-item"]').nth(1).getByTestId('order-done').textContent();
check('어디까지 복사했는지', (await doneText()).trim() === '설명 3장 중 1장 복사함', await doneText());
const got = [];
a.on('download', (d) => got.push(d));
await a.locator('[data-testid="order-item"]').nth(1).getByRole('button', { name: '사진 받기' }).click();
await a.getByText('사진 3장을 받았어요.').waitFor({ timeout: 30000 });
await a.getByRole('tab', { name: '층별로 보기' }).click();
await a.getByRole('tab', { name: '세움터 순서로 받기' }).click();
const second = a.locator('[data-testid="order-item"]').nth(1);
const marks = async () => `${(await doneText()).trim()} / ${await second.getByRole('button', { name: '✓ 사진 받음' }).count()} / ${await second.getByRole('button', { name: '✓ 복사함' }).count()} / ${(await a.getByTestId('order-sum').textContent()).trim()}`;
check('다른 탭에 다녀와도 복사·받은 표시가 남음', (await marks()) === '설명 3장 중 1장 복사함 / 1 / 1 / 항목 4개 중 0개 끝냄', await marks());
for (const n of [2, 3]) {
  await second.getByRole('button', { name: '설명 복사' }).first().click();
  // 표시가 바뀐 뒤에 다음 것을 누른다(바로 누르면 같은 단추를 두 번 누르게 된다)
  await second.getByRole('button', { name: '✓ 복사함' }).nth(n - 1).waitFor();
}
await a.getByTestId('order-sum').getByText('1개 끝냄').waitFor();
await a.reload();
await a.getByRole('tab', { name: '세움터 순서로 받기' }).click();
await second.waitFor();
check('사진도 받고 설명도 다 복사하면 「끝냄」, 새로 고쳐도 남음', (await marks()) === '✓ 설명 3장 모두 복사함 / 1 / 3 / 항목 4개 중 1개 끝냄' && /✓ 끝냄/.test(await second.locator('h2').textContent()), await marks());
await a.screenshot({ path: resolve(out, 'order-done.png'), fullPage: true });
await sleep(500);
const gotNames = [];
const gotHashes = [];
for (const d of got) {
  const pth = resolve(out, 'downloads', d.suggestedFilename());
  await d.saveAs(pth);
  gotNames.push(d.suggestedFilename());
  gotHashes.push(sha(readFileSync(pth)));
}
const wantNames = ['3.2.2 집수정 현황(위치 지하)(균열폭 0.3mm) -1.jpg', '3.2.2 집수정 현황(위치 지하)(균열폭 0.3mm) -2.jpg', '3.2.2 기계실 벽 현황(위치 지하)(건축물소유자제공자료) -3.jpg'];
check('받은 파일 이름·순서·개수', gotNames.join('|') === wantNames.join('|'), gotNames.join(' | '));
check('받은 사진이 원본과 같음', gotHashes.join('|') === [0, 1, 3].map((i) => sha(imgs.photos[i])).join('|'));
await a.screenshot({ path: resolve(out, 'p3-1366.png'), fullPage: true });

console.log('375px 화면');
const narrow = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
const n = await narrow.newPage();
watch(n);
await n.goto(`${APP}#/login?back=/d`);
await n.getByLabel('아이디').fill(USER);
await n.getByLabel('비밀번호', { exact: true }).fill(PASS);
await n.getByRole('button', { name: '들어가기' }).click();
await n.locator('[data-testid="dash-row"]').first().waitFor();
const overflow = async () => n.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
const o1 = await overflow();
await n.screenshot({ path: resolve(out, 'p1-375.png'), fullPage: true });
await n.goto(`${APP}#/d/${P1}`);
await n.getByRole('tab', { name: '사진에 항목 붙이기' }).click();
await n.locator('[data-testid="dash-photo"] img').first().waitFor();
const o2 = await overflow();
await n.screenshot({ path: resolve(out, 'p2-375.png'), fullPage: true });
await n.getByRole('tab', { name: '세움터 순서로 받기' }).click();
await n.locator('[data-testid="order-item"]').first().waitFor();
const o3 = await overflow();
await n.screenshot({ path: resolve(out, 'p3-375.png'), fullPage: true });
check('375px에서 옆으로 넘치지 않음(목록·항목 붙이기·세움터 순서)', o1 <= 0 && o2 <= 0 && o3 <= 0, `${o1}/${o2}/${o3}`);
const small = await n.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => e.childNodes.length && [...e.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim()) && parseFloat(getComputedStyle(e).fontSize) < 13).length);
check('13px보다 작은 글자 없음', small === 0, `${small}곳`);

console.log('로그아웃(이 PC만)');
await a.getByRole('button', { name: '‹ 점검 목록' }).click();
await a.getByRole('button', { name: '로그아웃(이 PC만)' }).click();
await a.getByRole('alertdialog').getByRole('button', { name: '로그아웃' }).click();
await a.getByText('이 PC에서 로그아웃했어요.').waitFor();
await b.goto(`${APP}#/d`);
await b.reload();
check('다른 PC는 그대로 들어가 있음', await seen(b.locator('[data-testid="dash-row"]'), 10000));
await a.goto(`${APP}#/d`);
check('로그아웃한 PC는 「들어가기」', await seen(a.getByRole('button', { name: '들어가기' })));

const csp = consoleErrors.filter((e) => /Content Security Policy|Refused to/i.test(e));
check('보안 규칙(CSP) 때문에 막힌 것 없음', csp.length === 0, csp.slice(0, 3).join(' | '));
await browser.close();
writeFileSync(resolve(out, 'result.json'), JSON.stringify({ at: new Date().toISOString(), app: APP, results, consoleErrors: consoleErrors.slice(0, 50) }, null, 2));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length}개 중 ${results.length - failed.length}개 통과${failed.length ? ` — 실패: ${failed.map((f) => f.name).join(', ')}` : ''}`);
process.exit(failed.length ? 1 : 0);
