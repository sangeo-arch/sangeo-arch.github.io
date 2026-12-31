// 한글 사진대지(.hwpx) 확인용 시험 점검(실제 Edge):
// 휴대폰 크기로 새 점검 → 도면 2장 → 핀 3개(사진 1·2·6장, 특수 문자·두 줄 메모) → PC로 보낼 파일
// → (빈 PC에서) 열기 → 「한글 사진대지」·「보고서 자료 전부 받기」 내려받기.
// 사용: npm run dev 를 켠 뒤  node scripts/hwpx-check.mjs [주소]
//   test-fixtures/check_B1.png·check_F1.png 가 있어야 한다(깃 제외 폴더).
//   test-output/expanded/사진/ 에 시험 사진(jpg)이 있으면 그것을, 없으면 그린 그림을 쓴다.
// 받은 파일은 test-output/hwpx-check/ 에 저장된다 → 한글 2022로 직접 열어 본다.
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const url = process.argv[2] ?? 'http://127.0.0.1:5180/';
const out = resolve('test-output/hwpx-check');
mkdirSync(out, { recursive: true });
const plans = ['check_B1.png', 'check_F1.png'].map((f) => resolve('test-fixtures', f));
const log = (...a) => console.log(...a);

function fixturePhotos() {
  const dir = resolve('test-output/expanded/사진');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true })
    .filter((f) => /\.jpe?g$/i.test(String(f)))
    .map((f, i) => ({ name: `IMG_${String(i + 1).padStart(4, '0')}.jpg`, mimeType: 'image/jpeg', buffer: readFileSync(join(dir, String(f))) }));
}

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const phone = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, acceptDownloads: true });
// 앱 안 카메라가 없는 휴대폰처럼 — 핀을 찍으면 카메라 대신 기록 창이 바로 열린다(카메라 흐름은 fast-capture-check.mjs)
await phone.addInitScript(() => void delete MediaDevices.prototype.getUserMedia);
const p = await phone.newPage();
await p.goto(url);

let photos = fixturePhotos();
if (!photos.length) {
  const jpg = await p.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 4000;
    c.height = 3000;
    const g = c.getContext('2d');
    g.fillStyle = '#8aa';
    g.fillRect(0, 0, 4000, 3000);
    g.fillStyle = '#1a3669';
    g.font = 'bold 400px sans-serif';
    g.fillText('TEST', 1200, 1700);
    const b = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
    return Array.from(new Uint8Array(await b.arrayBuffer()));
  });
  photos = [{ name: 'IMG_0001.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(jpg) }];
}
const pick = (n, from = 0) => Array.from({ length: n }, (_, i) => ({ ...photos[(from + i) % photos.length], name: `IMG_${String(from + i + 1).padStart(4, '0')}.jpg` }));
log('시험 사진', photos.length, '종류');

await p.getByRole('button', { name: '새 점검 만들기' }).click();
await p.getByPlaceholder('예: 한빛빌딩').fill('한빛빌딩 사진대지 확인');
await p.getByRole('button', { name: '만들고 도면 넣기' }).click();
await p.locator('[data-testid="sheet-input"]').setInputFiles(plans);
await p.getByText('도면 2장을 넣었어요').waitFor();
await p.getByRole('button', { name: '기록하러 가기' }).click();

const pins = [
  { floor: '지하1층', at: [0.45, 0.45], location: '기계실 천장', memo: '누수 흔적 <확인> & "보수"\n두 번째 줄 — 폭 0.3mm', photos: pick(2, 0) },
  { floor: '1층', at: [0.35, 0.55], location: '주계단실 벽', memo: '균열', photos: pick(1, 2) },
  { floor: '1층', at: [0.6, 0.4], location: '로비 바닥', memo: '타일 들뜸, 사진 6장(쪽 넘김 확인)', photos: pick(6, 3) },
];
for (const pin of pins) {
  await p.getByRole('tab', { name: new RegExp(`^${pin.floor}`) }).click();
  await p.getByRole('button', { name: '핀 놓고 사진 찍기' }).click();
  const box = await p.locator('.plan').boundingBox();
  await p.touchscreen.tap(box.x + box.width * pin.at[0], box.y + box.height * pin.at[1]);
  await p.getByPlaceholder('예: 남자 화장실 천정').waitFor();
  await p.getByPlaceholder('예: 남자 화장실 천정').fill(pin.location);
  await p.getByPlaceholder('예: 천정 마감재 얼룩, 누수 흔적 의심').fill(pin.memo);
  await p.locator('[data-testid="album-input"]').setInputFiles(pin.photos);
  await p.getByText(`사진 ${pin.photos.length}장 저장됨`).waitFor({ timeout: 60000 });
  await p.locator('.sheet-head').getByRole('button', { name: '닫기' }).click();
  log('핀:', pin.floor, pin.location, '사진', pin.photos.length);
}

await p.getByRole('button', { name: '메뉴' }).click();
await p.getByRole('button', { name: /PC로 보내기/ }).click();
await p.getByRole('button', { name: 'PC로 보낼 파일 만들기' }).click();
await p.getByText('파일이 준비됐어요').waitFor({ timeout: 60000 });
const [dl] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: '파일로 저장하기' }).click()]);
const pkgPath = resolve(out, dl.suggestedFilename());
await dl.saveAs(pkgPath);
log('PC로 보낼 파일:', dl.suggestedFilename());

const pc = await browser.newContext({ viewport: { width: 1366, height: 860 }, acceptDownloads: true });
const q = await pc.newPage();
await q.goto(url);
await q.locator('[data-testid="import-input"]').setInputFiles(pkgPath);
await q.waitForURL(/office/);
await q.getByText('하나씩 따로 받기').click();
for (const name of ['한글 사진대지', '보고서 자료 전부 받기']) {
  const [d] = await Promise.all([q.waitForEvent('download', { timeout: 120000 }), q.getByRole('button', { name }).click()]);
  await d.saveAs(resolve(out, d.suggestedFilename()));
  log(`${name}:`, d.suggestedFilename());
}
await browser.close();
