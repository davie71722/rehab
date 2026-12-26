import { expect, test, type Page } from '@playwright/test';
import { btn, noHScroll, start, tab } from './helpers';

/** 1×1 圖磚，避免測試依賴外部服務 */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const tiles = (page: Page) =>
  page.route('https://wmts.nlsc.gov.tw/**', (r) => r.fulfill({ contentType: 'image/png', body: PNG, headers: { 'access-control-allow-origin': '*' } }));

test.use({ serviceWorkers: 'block', permissions: ['geolocation', 'clipboard-read', 'clipboard-write'], geolocation: { latitude: 24.9012, longitude: 121.0345 } });

async function set(page: Page, tool: string, coords: string) {
  await page.getByRole('group', { name: '要設定的位置' }).getByRole('button', { name: tool, exact: true }).click();
  await page.getByLabel(/座標、Google/).fill(coords);
  await btn(page, `設為${tool}`).click();
}

test('地圖：Google 座標設定火場、四面與 Rehab 站，並產生分享圖片', async ({ page }) => {
  await tiles(page);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await start(page, ['化學']);
  await tab(page, '站點');
  await btn(page, '地圖設定').click();
  await set(page, '火場中心', 'https://www.google.com/maps/@24.9012,121.0345,17z');
  // 第一面朝南（點火場南側）
  await set(page, '第一面方向', '24.9002, 121.0345');
  await expect(page.getByText('180°')).toBeVisible();
  // Rehab 站在北側 → 第三面
  await set(page, 'Rehab 站', '24.9020, 121.0345');
  await page.getByRole('button', { name: '南', exact: true }).click();
  await expect(page.getByText('Rehab 站在下風側，請改設上風處')).toBeVisible();
  await expect(page.getByText('尚未標示除污區', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: '北', exact: true }).click();
  await expect(page.getByText('Rehab 站在上風側')).toBeVisible();
  // 點地圖也能設定
  await page.getByRole('group', { name: '要設定的位置' }).getByRole('button', { name: '救護車', exact: true }).click();
  await page.getByTestId('map').click({ position: { x: 200, y: 60 } });
  await expect(page.getByText(/距救護車 \d+ 公尺/)).toBeVisible();
  // 短網址說明怎麼改
  await page.getByLabel(/座標、Google/).fill('https://maps.app.goo.gl/abc');
  await btn(page, /^設為/).click();
  await expect(page.getByText(/短網址讀不到座標/)).toBeVisible();
  await noHScroll(page, 'map');

  await btn(page, '產生分享圖片').click();
  const img = page.getByTestId('map-image');
  await expect(img).toBeVisible();
  const size = await img.evaluate((e: HTMLImageElement) => [e.naturalWidth, e.naturalHeight]);
  expect(size[0]).toBe(1080);
  await expect(page.getByText(/塊底圖沒有載入/)).toHaveCount(0);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByText('儲存圖片').click()]);
  expect(dl.suggestedFilename()).toMatch(/^rehab-map-\d{4}\.png$/);
  const line = await page.getByRole('link', { name: 'LINE 傳座標' }).getAttribute('href');
  expect(decodeURIComponent(line!)).toContain('第三面 Rehab 站：https://www.google.com/maps/search/?api=1&query=24.902000,121.034500');
  await tab(page, '總覽');
  await expect(page.getByTestId('home-site')).toContainText('第三面 Rehab 站');
  await page.reload();
  await expect(page.getByTestId('home-site')).toContainText('第三面 Rehab 站');
  expect(errors).toEqual([]);
});

test('圖磚全部失敗時仍可用我的位置設定，並產生圖片', async ({ page }) => {
  await page.route('https://wmts.nlsc.gov.tw/**', (r) => r.abort());
  await start(page);
  await tab(page, '站點');
  await btn(page, '地圖設定').click();
  await expect(page.getByText('底圖無法載入。')).toBeVisible();
  await btn(page, '我的位置').click();
  await expect(page.getByText('24.901200, 121.034500', { exact: true })).toBeVisible();
  await btn(page, '產生分享圖片').click();
  await expect(page.getByTestId('map-image')).toBeVisible();
  await expect(page.getByText(/塊底圖沒有載入/)).toBeVisible();
});

test('開口變更要重新評估站點；維持原位須填理由；人員配置', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Rehab 指揮官').fill('甲');
  await btn(page, '開始', true).click();
  await tab(page, '站點');
  await btn(page, '第一面', true).click();
  await btn(page, /設進攻開口/).click();
  await btn(page, /^第一面/).click();
  await expect(page.getByTestId('station-review')).toHaveCount(0);
  await btn(page, /^第三面/).click();
  await expect(page.getByTestId('station-review')).toContainText('第三面');
  await tab(page, '總覽');
  await page.locator('[data-kind=STATION_REVIEW]').click();
  await expect(btn(page, /維持原位（請先填理由）/)).toBeDisabled();
  await page.getByLabel('維持原位的理由').fill('兩面相通');
  await btn(page, '維持原位', true).click();
  await expect(page.getByTestId('station-review')).toHaveCount(0);

  await page.getByLabel(/補給專責/).fill('甲');
  await expect(page.getByText('Rehab 指揮官不可兼補給')).toBeVisible();
  await page.getByLabel(/補給專責/).fill('乙');
  await btn(page, '儲存補給專責').click();
  await expect(page.getByRole('heading', { name: '人員配置 （缺 4 項）' })).toBeVisible();
  for (let i = 0; i < 3; i++) await btn(page, '步行加 1 分').click();
  await expect(page.getByText(/在開口預置擔架/)).toBeVisible();
});

test('耗材需求：缺的器材自動帶入，LINE 分享並記錄叫補，點收', async ({ page, context }) => {
  await context.route('https://line.me/**', (r) => r.fulfill({ body: 'ok' }));
  await start(page);
  await tab(page, '站點');
  await btn(page, '第三面', true).click();
  await page.getByText(/^環境　/).click();
  await page.getByRole('group', { name: '大風扇' }).getByRole('button', { name: '缺' }).click();
  await btn(page, '把缺的器材列入需求').click();
  for (let i = 0; i < 6; i++) await btn(page, '飲用水增加').click();
  await expect(btn(page, '請填補給負責人')).toBeDisabled();
  await page.getByLabel(/補給負責人/).fill('乙');
  const text = page.getByTestId('demand-text');
  await expect(text).toContainText('送達：第三面 Rehab 站');
  await expect(text).toContainText('1. 飲用水 6 箱');
  await expect(text).toContainText('2. 大風扇 1 組');
  const link = page.getByRole('link', { name: '用 LINE 分享並記錄叫補' });
  expect(decodeURIComponent((await link.getAttribute('href'))!)).toContain('【Rehab 耗材需求】');
  const [popup] = await Promise.all([context.waitForEvent('page'), link.click()]);
  expect(popup.url()).toContain('https://line.me/R/share?text=');
  await popup.close();
  // 同一份內容再複製一次，不重複叫補
  await btn(page, '複製文字並記錄叫補').click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('飲用水 6 箱');
  await tab(page, '物資');
  await expect(page.getByRole('heading', { name: '叫補中 2 筆' })).toBeVisible();
  await btn(page, '到達').first().click();
  await expect(page.getByRole('heading', { name: '叫補中 1 筆' })).toBeVisible();
});

test('物資：兩次盤點算出可撐時間，不足時總覽警示', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-09-10T10:00:00+08:00') });
  await start(page);
  await tab(page, '物資');
  const water = page.locator('[data-supply=飲用水]');
  const count = async (times: number, dir: '增加' | '減少') => {
    await water.getByRole('button', { name: '盤點' }).click();
    for (let i = 0; i < times; i++) await water.getByRole('button', { name: `飲用水${dir}` }).click();
    await water.getByRole('button', { name: /^記錄剩/ }).click();
  };
  await count(2, '增加');
  await expect(water).toContainText('再盤點一次才能算消耗');
  await page.clock.fastForward('30:00');
  await count(1, '減少');
  await expect(water).toContainText('約可撐 30 分');
  await expect(water).toContainText('不足');
  await tab(page, '總覽');
  await expect(page.locator('[data-kind=SUPPLY_RED]')).toContainText('飲用水約剩');
  await page.clock.fastForward('10:00');
  await expect(page.getByTestId('home-supply')).toContainText('飲用水約剩 20 分');
});
