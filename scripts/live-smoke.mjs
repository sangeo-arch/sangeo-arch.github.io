// 배포 주소 종합 확인(실제 Edge, 휴대폰 크기, 가짜 마이크):
// (휴대폰 저장소에 시험 집 — 서버에 들어가지 않음) → 도면 넣기 → 핀 찍기 → 사진·메모·녹음 → PC로 보낼 파일 → (빈 PC에서) 열기 → 보고서 자료 내려받기
// 사용: node scripts/live-smoke.mjs [주소]   — test-fixtures/check_F1.png 가 있어야 한다(깃 제외 폴더).
// 내려받은 파일은 test-output/live/ 에 저장된다.
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { makeHouse } from './house.mjs';

const url = process.argv[2] ?? 'https://sangeo-arch.github.io/';
const out = resolve('test-output/live');
mkdirSync(out, { recursive: true });
const plan = resolve('test-fixtures/check_F1.png');
const log = (...a) => console.log(...a);

const browser = await chromium.launch({
  channel: 'msedge',
  headless: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
});

// ── 휴대폰 ─────────────────────────────
const phone = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, acceptDownloads: true, permissions: ['microphone'] });
const p = await phone.newPage();
await p.goto(url);
await p.getByRole('heading', { name: '현장 점검 기록' }).waitFor();
await makeHouse(p, '배포 확인용 건물');
await p.locator('[data-testid="sheet-input"]').setInputFiles(plan);
await p.getByText('도면 1장을 넣었어요').waitFor();
log('도면 넣기:', await p.locator('input[aria-label="층 이름"]').inputValue());
await p.getByRole('button', { name: '기록하러 가기' }).click();
await p.getByRole('button', { name: '핀 놓고 사진 찍기' }).click();
const box = await p.locator('.plan').boundingBox();
await p.touchscreen.tap(box.x + box.width * 0.5, box.y + box.height * 0.5);
// 핀을 찍으면 카메라가 열린다 — 닫고 핀을 눌러 기록 창으로
await p.getByRole('button', { name: '핀 끝내기' }).click();
await p.getByRole('button', { name: '저장하고 다음 곳 찍기' }).click();
await p.getByRole('button', { name: '다 찍었어요' }).click();
await p.locator('.cam').waitFor({ state: 'detached' });
await p.touchscreen.tap(box.x + box.width * 0.5, box.y + box.height * 0.5);
await p.getByText('핀 1', { exact: false }).first().waitFor();
await p.getByPlaceholder('예: 남자 화장실 천정').fill('로비 바닥');
await p.getByPlaceholder('예: 천정 마감재 얼룩, 누수 흔적 의심').fill('타일 들뜸');
// 사진(카메라 입력에 파일 넣기 — 실제 휴대폰에서는 카메라가 열린다)
const jpg = await p.evaluate(async () => {
  const c = document.createElement('canvas');
  c.width = 4000; c.height = 3000;
  const g = c.getContext('2d'); g.fillStyle = '#8aa'; g.fillRect(0, 0, 4000, 3000);
  const b = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
  return Array.from(new Uint8Array(await b.arrayBuffer()));
});
await p.locator('[data-testid="camera-input"]').setInputFiles({ name: 'IMG_0001.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(jpg) });
await p.getByText('사진 1장 저장됨').waitFor();
await p.getByRole('button', { name: '녹음하기' }).click();
await p.waitForTimeout(2500);
await p.getByRole('button', { name: '녹음 멈추고 저장하기' }).click();
await p.getByText('녹음 저장됨').waitFor();
log('녹음:', await p.locator('.audio-row span').first().textContent());
// 접힌 「더 적기」 → 균열폭 빠른 단추 → 값
await p.locator('.field-more summary').click();
await p.getByRole('button', { name: '+ 균열폭(mm)' }).click();
await p.getByLabel('균열폭 값').fill('0.3');
await p.getByLabel('균열폭 값').blur();
log('더 적기:', await p.locator('.chip[aria-pressed="true"]').allTextContents());
await p.locator('.sheet-head').getByRole('button', { name: '닫기' }).click();
await p.getByRole('button', { name: '메뉴' }).click();
await p.getByRole('button', { name: /PC로 보내기/ }).click();
await p.getByRole('button', { name: 'PC로 보낼 파일 만들기' }).click();
await p.getByText('파일이 준비됐어요').waitFor();
const [dl] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: '파일로 저장하기' }).click()]);
const pkgPath = resolve(out, dl.suggestedFilename());
await dl.saveAs(pkgPath);
log('PC로 보낼 파일:', dl.suggestedFilename());

// ── PC(빈 저장소) ───────────────────────
const pc = await browser.newContext({ viewport: { width: 1366, height: 860 }, acceptDownloads: true });
const q = await pc.newPage();
await q.goto(url);
await q.locator('[data-testid="import-input"]').setInputFiles(pkgPath);
await q.waitForURL(/office/);
log('PC 열기:', await q.locator('.toast').textContent());
log('핀 카드:', await q.locator('.pin-card .files').first().textContent());
const [dl2] = await Promise.all([q.waitForEvent('download', { timeout: 60000 }), q.getByRole('button', { name: '보고서 자료 전부 받기' }).click()]);
await dl2.saveAs(resolve(out, dl2.suggestedFilename()));
log('보고서 자료:', dl2.suggestedFilename());
await browser.close();
