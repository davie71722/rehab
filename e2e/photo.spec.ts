import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { gasBackend } from '../tests/gasBackend';
import { add, btn, card, key, noHScroll, start, tab } from './helpers';

test.use({
  serviceWorkers: 'block',
  permissions: ['camera', 'clipboard-read', 'clipboard-write'],
  launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
});

async function shoot(page: Page, unit: string, n: number) {
  await btn(page, '拍頭盔建檔').click();
  // 假相機沒有文字，先指定分隊
  await btn(page, '設定', true).click();
  await btn(page, unit, true).click();
  await btn(page, '完成設定').click();
  await expect.poll(() => page.getByTestId('finder').evaluate((v: HTMLVideoElement) => v.videoWidth)).toBeGreaterThan(0);
  for (let i = 1; i <= n; i++) {
    await btn(page, '拍下一位').click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(`已拍 ${i} 人`);
  }
}

test('連續拍頭盔建檔、分組、取消上一張、照片牆、補拍', async ({ page }) => {
  await start(page);
  await shoot(page, '湖口', 2);
  await btn(page, '開始分組').click();
  await btn(page, '拍下一位').click();
  await expect(page.getByText('第 1 組，1 人')).toBeVisible();
  await btn(page, '取消上一張').click({ timeout: 40_000 });
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('已拍 2 人');
  await noHScroll(page, 'camera');
  await btn(page, '完成', true).click();
  await tab(page, '人員');
  await expect(page.locator('.pcard img.helmet')).toHaveCount(2);
  await btn(page, '照片牆').click();
  await expect(page.getByTestId('wall').locator('img')).toHaveCount(2);
  const size = await page.locator('img.helmet').first().evaluate((i: HTMLImageElement) => [i.naturalWidth, i.naturalHeight, i.src.length]);
  expect(size.slice(0, 2)).toEqual([400, 300]);
  expect(size[2]).toBeLessThan(80_000);
  // 照片不進事件紀錄
  const leaked = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((ok) => { const r = indexedDB.open('hsinchu-rehab'); r.onsuccess = () => ok(r.result); });
    return new Promise<boolean>((ok) => { const r = db.transaction('events').objectStore('events').getAll(); r.onsuccess = () => ok(JSON.stringify(r.result).includes('data:image')); });
  });
  expect(leaked).toBe(false);
  // 沒有照片的人可以補拍；重新整理後照片還在
  await add(page, '竹東', 1);
  await tab(page, '人員');
  await btn(page, '清單', true).or(btn(page, '照片牆', true)).first().click();
  await page.reload();
  await card(page, '竹東-01').getByRole('button').first().click();
  await btn(page, '拍頭盔', true).click();
  await expect.poll(() => page.getByTestId('finder').evaluate((v: HTMLVideoElement) => v.videoWidth)).toBeGreaterThan(0);
  await btn(page, '拍照', true).click();
  await expect(page.locator('img.helmet')).toBeVisible();
});

test('生命徵象表：橫向自動跳格、異常標示、強制轉送、一次確認', async ({ page }) => {
  await start(page);
  await add(page, '湖口', 3);
  await btn(page, '生命徵象表').click();
  const cell = (code: string, name: string) => page.getByRole('button', { name: `${code} ${name}`, exact: true });
  await cell('湖口-01', '體溫 °C').click();
  // 一口氣打完三個人的數字，自動跳格、跳列
  await key(page, '368' + '88' + '128' + '78' + '98' + '16');
  await expect(cell('湖口-02', '體溫 °C')).toHaveAttribute('aria-pressed', 'true');
  // 鍵盤開著時，正在填的格子不能被蓋住
  const over = async () => {
    const c = (await page.locator('.cell[aria-pressed=true]').boundingBox())!;
    const f = (await page.locator('.foot').boundingBox())!;
    expect(c.y + c.height).toBeLessThanOrEqual(f.y + 1);
  };
  await over();
  await key(page, '386' + '92' + '130' + '80' + '97' + '18');
  await over();
  await key(page, '369' + '118' + '126' + '76' + '98' + '16');
  await expect(cell('湖口-03', '心率')).toHaveClass(/bad/);
  await expect(cell('湖口-01', '心率')).not.toHaveClass(/bad/);
  // 38.6 不必填完就能轉
  await btn(page, '轉主動降溫', true).click();
  await expect(page.locator('[data-row="湖口-02"]')).toContainText('→ 主動降溫');
  for (const c of ['湖口-01', '湖口-03']) {
    await cell(c, '意識').click();
    await cell(c, '症狀').click();
    await btn(page, '無症狀', true).click();
    await cell(c, '補水').click();
  }
  await expect(page.locator('[data-row="湖口-03"]')).toContainText('記錄不符合');
  await noHScroll(page, 'grid');
  await btn(page, '指揮官確認：1 人列入可派').click();
  await expect(page.locator('[data-row="湖口-01"]')).toContainText('✓ 可派');
  await page.locator('[data-row="湖口-03"]').getByRole('button', { name: '記錄不符合' }).click();
  await expect(page.locator('[data-row="湖口-03"]')).toContainText('重測');
  await tab(page, '總覽');
  await expect(page.getByTestId('ready')).toContainText('1 人');
  await expect(page.locator('[data-status=COOLING]')).toContainText('1');

  // 被打斷：離開再回來，填到一半的還在；顯示前次數值
  await add(page, '竹北', 1);
  await btn(page, '生命徵象表').click();
  await cell('竹北-01', '體溫 °C').click();
  await key(page, '370');
  await tab(page, '總覽');
  await btn(page, '生命徵象表').click();
  await expect(cell('竹北-01', '體溫 °C')).toContainText('37.0');
  await btn(page, '含未到時間').click();
  await expect(cell('湖口-03', '心率')).toContainText('前 118');
});

const helmet = (name: string) => `e2e/fixtures/helmet-${name}.jpg`;

test('拍照自動辨識分隊與姓名：橫書、直書、夜間、重複的人，接著登打生命徵象', async ({ page }) => {
  test.setTimeout(120_000);
  const outside: string[] = [];
  page.on('request', (q) => { if (!q.url().startsWith('http://localhost:4173') && !q.url().startsWith('data:') && !q.url().startsWith('blob:')) outside.push(q.url()); });
  await start(page);
  await btn(page, '拍頭盔建檔').click();
  const input = page.locator('input[type=file]');
  await input.setInputFiles(helmet('hukou'));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('已拍 1 人');
  // 不等辨識完就能繼續拍
  await input.setInputFiles(helmet('zhudong-vertical'));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('已拍 2 人');
  await input.setInputFiles(helmet('hengshan-night'));
  const slow = { timeout: 60_000 };
  await expect(page.getByLabel('湖口-01 姓名')).toHaveValue('陳志豪', slow);
  await expect(page.getByLabel('竹東-01 姓名')).toHaveValue('林冠宇', slow);
  await expect(page.getByLabel('橫山-01 姓名')).toHaveValue('吳佳穎', slow);
  await noHScroll(page, 'ocr');
  // 同一個人再拍一次：找回原本的紀錄，不重複建檔
  await input.setInputFiles(helmet('hukou-again'));
  await expect(page.getByText('已經有 湖口-01 陳志豪，是同一個人嗎？')).toBeVisible(slow);
  await btn(page, '同一人，開啟他').click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('湖口-01 陳志豪');
  await tab(page, '人員');
  await expect(page.locator('.pcard')).toHaveCount(3);
  // 手動改分隊時，還沒量過的人代號一起換
  await btn(page, '拍頭盔', true).click();
  await tab(page, '人員');
  await btn(page, '編組姓名').click();
  await btn(page, '竹東', true).click();
  await page.getByLabel('竹東-01 分隊').selectOption('新埔');
  await tab(page, '總覽');
  await btn(page, '生命徵象表').click();
  await expect(page.locator('[data-row="新埔-01"]')).toContainText('林冠宇');
  await page.getByRole('button', { name: '橫山-01 體溫 °C', exact: true }).click();
  await key(page, '368' + '88');
  await expect(page.getByRole('button', { name: '橫山-01 心率', exact: true })).toContainText('88');
  expect(outside).toEqual([]);
});

test('照片加密同步到另一台；結束後兩台上傳的照片都換成結束標記', async ({ browser }) => {
  const b = gasBackend();
  const seen: string[] = [];
  const opts = { baseURL: 'http://localhost:4173', serviceWorkers: 'block' as const, permissions: ['camera', 'clipboard-read', 'clipboard-write'], locale: 'zh-TW' };
  const wire = (c: BrowserContext) => c.route('https://script.google.com/**', (r) => {
    const body = r.request().postData() ?? '';
    seen.push(body);
    return r.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: b.api(body) });
  });
  const [ca, cb] = [await browser.newContext({ ...opts, viewport: { width: 390, height: 844 } }), await browser.newContext({ ...opts, viewport: { width: 1180, height: 820 } })];
  await wire(ca);
  await wire(cb);
  const a = await ca.newPage();
  await start(a);
  await shoot(a, '湖口', 3);
  await btn(a, '完成', true).click();
  await tab(a, '更多');
  await btn(a, '多裝置同步').click();
  await btn(a, '開始同步此案件').click();
  await expect(a.getByTestId('qr')).toBeVisible();
  await btn(a, '複製加入連結').click();
  const p = await cb.newPage();
  await p.goto(await a.evaluate(() => navigator.clipboard.readText()));
  await btn(p, '加入', true).last().click();
  await tab(p, '人員');
  await expect(p.locator('.pcard img.helmet')).toHaveCount(3, { timeout: 20_000 });
  // 同一張照片只傳一次
  const big = seen.filter((t) => t.length > 20_000).length;
  await add(a, '竹北', 1);
  await expect(card(p, '竹北-01')).toBeVisible({ timeout: 15_000 });
  expect(seen.filter((t) => t.length > 20_000).length).toBe(big);
  expect(seen.some((t) => t.includes('data:image'))).toBe(false);

  await tab(a, '更多');
  await btn(a, '多裝置同步').click();
  await btn(a, '結束所有裝置的同步').click();
  await btn(a, '結束同步', true).click();
  await expect(p.getByText('同步已結束')).toBeVisible({ timeout: 15_000 });
  await btn(p, '清除', true).click();
  await expect(p.getByRole('heading', { name: '開案' })).toBeVisible();
  await expect.poll(() => a.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((ok) => { const r = indexedDB.open('hsinchu-rehab'); r.onsuccess = () => ok(r.result); });
    return new Promise((ok) => { const r = db.transaction('meta').objectStore('meta').get('ending'); r.onsuccess = () => ok((r.result?.value as unknown[] | undefined)?.length ?? 0); });
  })).toBe(2);
});
