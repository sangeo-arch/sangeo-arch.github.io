// 확인 스크립트가 같이 쓰는 「집 만들기」 두 가지(2026-12-21 — 집 등록은 사무실 화면에서만, 휴대폰의 「새 점검 만들기」는 없앰).
//   makeHouse    : 휴대폰 저장소에 바로 집을 만들고 도면 넣기 화면으로(예전에 휴대폰에서 만든 집과 같은 모양 — 층을 휴대폰에서 고칠 수 있음)
//   registerHouse: 사무실 화면 「집 등록하기」를 실제로 눌러 등록하고 도면 넣기 화면까지
import { randomUUID } from 'node:crypto';

export async function makeHouse(page, name, date = '2026-12-16') {
  const id = randomUUID();
  await page.evaluate(
    async ([id, name, date]) => {
      const db = await new Promise((res, rej) => {
        const r = indexedDB.open('theboda-inspection');
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      const now = Date.now();
      await new Promise((res, rej) => {
        const tx = db.transaction('projects', 'readwrite');
        tx.objectStore('projects').put({ id, name, date, createdAt: now, updatedAt: now, metaUpdatedAt: now });
        tx.oncomplete = res;
        tx.onerror = () => rej(tx.error);
      });
      db.close();
      location.hash = `#/p/${id}/sheets`;
    },
    [id, name, date],
  );
  await page.locator('h1', { hasText: '도면 넣기' }).waitFor();
  return id;
}

/** 사무실 화면(목록)에서 등록. similar: 「이 집인가요?」가 뜨면 새로 등록할지 */
export async function registerHouse(page, { name, date = '2026-12-16', address = '' }) {
  await page.evaluate(() => (location.hash = '#/d'));
  await page.getByRole('button', { name: '집 등록하기' }).click();
  await page.getByLabel('건물 이름', { exact: true }).fill(name);
  await page.getByLabel('점검일', { exact: true }).fill(date);
  if (address) await page.getByLabel(/^주소/).fill(address);
  await page.getByRole('button', { name: '등록하고 도면 넣기' }).click();
}
/** 첫 화면에서 집 누르기 — 목록이 막 바뀐 0.5초는 앱이 누름을 받지 않는다(다른 집이 열리지 않게) */
export async function openRow(page, name) {
  const row = page.getByTestId('project-row').filter({ hasText: name }).first();
  await row.waitFor();
  await page.waitForTimeout(700);
  await row.getByRole('button').click();
}
export async function setupPid(page) {
  await page.waitForURL(/#\/d\/[^/]+\/setup/);
  // 주소가 바뀐 바로 그때(0.03초 안) 도구가 주소를 또 바꾸면 창을 닫는 「뒤로」와 엇갈린다 — 단추를 누르는 사람에게는 없는 일(2027-01-01 재 봄)
  await page.locator('button.back').waitFor();
  await page.waitForTimeout(100);
  return decodeURIComponent(page.url().match(/#\/d\/([^/]+)\/setup/)[1]);
}
