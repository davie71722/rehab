import { expect, test, type Page } from '@playwright/test';
import { agree, btn, count, noHScroll, start, tab } from './helpers';

/** 1×1 圖磚，避免測試依賴外部服務 */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const tiles = (page: Page) =>
  page.route('https://wmts.nlsc.gov.tw/**', (r) => r.fulfill({ contentType: 'image/png', body: PNG, headers: { 'access-control-allow-origin': '*' } }));
/** 地標搜尋與查地址：查座標回傳門牌，查文字回傳地標 */
const places = async (page: Page, hits?: object[]) => {
  await page.route('https://nominatim.openstreetmap.org/**', (r) => r.abort());
  await page.route('https://script.google.com/**', (r) => {
    const q = (JSON.parse(r.request().postData() ?? '{}') as { search?: string }).search ?? '';
    const body = /^24\./.test(q) ? [{ name: q, address: '303台灣新竹縣湖口鄉光復路12號', lat: 24.9, lng: 121 }] : hits ?? [];
    return r.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ places: body }) });
  });
};
const offline = async (page: Page) => { for (const u of ['https://script.google.com/**', 'https://nominatim.openstreetmap.org/**']) await page.route(u, (r) => r.abort()); };

test.use({ serviceWorkers: 'block', permissions: ['geolocation', 'clipboard-read', 'clipboard-write'], geolocation: { latitude: 24.9012, longitude: 121.0345 } });

const tools = (page: Page) => page.getByRole('group', { name: '要設定的位置' });
async function set(page: Page, tool: string, coords: string) {
  await tools(page).getByRole('button', { name: tool }).click();
  await page.getByLabel(/的座標、地標或地圖連結$/).fill(coords);
  await btn(page, '定位', true).click();
  await expect(tools(page).locator('[aria-pressed=true]')).toHaveCount(0);
}
const point = (page: Page, k: string) => page.locator(`[data-point=${k}]`);

test('事件頁：地標搜尋、點地圖確認，選定事發地點', async ({ page }) => {
  await tiles(page);
  await places(page, [
    { name: '湖口工業區', address: '303台灣新竹縣湖口鄉光復路', lat: 24.876, lng: 121.02 },
    { name: '湖口', address: '台灣新竹縣湖口鄉', lat: 24.9, lng: 121.04, approximate: true },
  ]);
  await agree(page);
  await page.goto('/');
  await page.getByLabel(/^事發地點的座標/).fill('湖口工業區');
  await btn(page, '定位', true).click();
  await expect(page.getByText('概略位置：建議在 Google 地圖長按取座標')).toBeVisible();
  await btn(page, /^湖口工業區/).click();
  await expect(page.getByTestId('place')).toContainText('新竹縣湖口鄉光復路');
  await page.getByTestId('map').click({ position: { x: 150, y: 90 } });
  await btn(page, '✔ 設為事發地點').click();
  await expect(page.getByTestId('place')).toContainText('新竹縣湖口鄉光復路12號');
  await btn(page, '📍 GPS').click();
  await expect(page.getByText(/GPS 誤差約/)).toBeVisible();
  await noHScroll(page, 'event');
});

test('地圖：Google 座標設定火場、四面與 Rehab 站，並產生分享圖片', async ({ page }) => {
  await tiles(page);
  await places(page);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await start(page, ['化學']);
  await tab(page, '站點物資');
  await set(page, '事發地點', 'https://www.google.com/maps/@24.9012,121.0345,17z');
  // 第一面朝南（點火場南側）
  await set(page, '第一面方向', '24.9002, 121.0345');
  await page.getByText('火場四面、建物大小').click();
  await expect(page.getByText('180°')).toBeVisible();
  // Rehab 站在北側 → 第三面，並自動帶出地址
  await set(page, 'Rehab 站', '24.9020, 121.0345');
  await expect(page.getByTestId('site-name')).toHaveText('第三面 Rehab 站');
  await expect(page.getByText('新竹縣湖口鄉光復路12號', { exact: true })).toBeVisible();
  await btn(page, '南', true).click();
  await expect(page.getByText('Rehab 站在下風側，請改設上風處')).toBeVisible();
  await expect(page.getByText('尚未標示除污區', { exact: false })).toBeVisible();
  await btn(page, '北', true).click();
  await expect(page.getByText('Rehab 站在上風側')).toBeVisible();
  // 點地圖也能設定；清除要按兩下
  await point(page, 'ambulance').getByRole('button', { name: '地圖點選' }).click();
  await page.getByTestId('map').click({ position: { x: 200, y: 60 } });
  await expect(page.getByText(/距救護車 \d+ 公尺/)).toBeVisible();
  await point(page, 'ambulance').getByLabel('救護車位置說明').fill('側門');
  await point(page, 'ambulance').getByLabel('救護車位置說明').blur();
  await point(page, 'command').getByRole('button', { name: /GPS/ }).click();
  await expect(point(page, 'command')).toContainText('24.901200, 121.034500');
  await point(page, 'command').getByRole('button', { name: '清除' }).click();
  await expect(point(page, 'command')).toContainText('24.901200');
  await point(page, 'command').getByRole('button', { name: '再按清除' }).click();
  await expect(point(page, 'command')).not.toContainText('24.901200');
  await noHScroll(page, 'map');

  await btn(page, '分享位置圖').click();
  const img = page.getByTestId('map-image');
  await expect(img).toBeVisible();
  const size = await img.evaluate((e: HTMLImageElement) => [e.naturalWidth, e.naturalHeight]);
  expect(size[0]).toBe(1080);
  await expect(page.getByText(/塊底圖沒有載入/)).toHaveCount(0);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByText('儲存圖片').click()]);
  expect(dl.suggestedFilename()).toMatch(/^rehab-map-\d{4}\.png$/);
  const line = decodeURIComponent((await page.getByRole('link', { name: 'LINE 傳座標' }).getAttribute('href'))!);
  expect(line).toContain('第三面 Rehab 站：https://www.google.com/maps/search/?api=1&query=24.902000,121.034500');
  expect(line).toContain('救護車（側門）：');
  await page.reload();
  await tab(page, '站點物資');
  await expect(page.getByTestId('site-name')).toHaveText('第三面 Rehab 站');
  expect(errors).toEqual([]);
});

test('圖磚與網路都失敗時，仍可用 GPS 設定並產生圖片', async ({ page }) => {
  await page.route('https://wmts.nlsc.gov.tw/**', (r) => r.abort());
  await offline(page);
  await start(page);
  await tab(page, '站點物資');
  await expect(page.getByText('底圖無法載入（可能離線）', { exact: false })).toBeVisible();
  await point(page, 'rehab').getByRole('button', { name: /GPS/ }).click();
  await expect(point(page, 'rehab')).toContainText('24.901200, 121.034500');
  await btn(page, '分享位置圖').click();
  await expect(page.getByTestId('map-image')).toBeVisible();
  await expect(page.getByText(/塊底圖沒有載入/)).toBeVisible();
});

test('開口變更要重新評估站點；維持原位須填理由；人員配置', async ({ page }) => {
  await tiles(page);
  await start(page);
  await tab(page, '站點物資');
  await page.getByText('火場四面、建物大小').click();
  await btn(page, '第一面', true).click();
  await btn(page, /設進攻開口/).click();
  await btn(page, /^第一面$/).or(btn(page, /^第一面 ?R$/)).first().click();
  await expect(page.getByTestId('station-review')).toHaveCount(0);
  await btn(page, /^第三面/).click();
  await expect(page.getByTestId('station-review')).toContainText('第三面');
  await tab(page, '進場');
  await page.locator('[data-kind=STATION_REVIEW]').click();
  await expect(btn(page, /維持原位（請先填理由）/)).toBeDisabled();
  await page.getByLabel('維持原位的理由').fill('兩面相通');
  await btn(page, '維持原位', true).click();
  await expect(page.getByTestId('station-review')).toHaveCount(0);

  await page.getByText(/^人員配置/).click();
  await page.getByLabel('Rehab 指揮官').fill('甲');
  await page.getByLabel('Rehab 指揮官').blur();
  await page.getByLabel(/補給專責/).fill('甲');
  await expect(page.getByText('Rehab 指揮官不可兼補給')).toBeVisible();
  await page.getByLabel(/補給專責/).fill('乙');
  await btn(page, '儲存補給專責').click();
  await expect(page.getByText('人員配置　缺 4 項')).toBeVisible();
  await page.getByText('火場四面、建物大小').click();
  for (let i = 0; i < 3; i++) await btn(page, '走到進攻開口增加').click();
  await expect(page.getByText(/在開口預置擔架/)).toBeVisible();
});

test('耗材需求：附送達地址與位置連結，缺的器材自動帶入，LINE 分享並記錄叫補', async ({ page, context }) => {
  await context.route('https://line.me/**', (r) => r.fulfill({ body: 'ok' }));
  await tiles(page);
  await places(page);
  await start(page);
  await tab(page, '站點物資');
  await set(page, '事發地點', '24.9012, 121.0345');
  await set(page, 'Rehab 站', '24.9020, 121.0345');
  await page.getByText(/^環境與器材/).click();
  await page.getByRole('group', { name: '大風扇' }).getByRole('button', { name: '缺' }).click();
  await btn(page, '把缺的器材列入需求').click();
  for (let i = 0; i < 6; i++) await btn(page, '飲用水增加').click();
  // 地址由座標自動帶出，可以改；清空就不能送
  const address = page.getByLabel('送達地址');
  await expect(address).toHaveValue('新竹縣湖口鄉光復路12號');
  await address.fill('');
  await expect(btn(page, '請填送達地址')).toBeDisabled();
  await address.fill('湖口鄉光復路 12 號，側門');
  await expect(btn(page, '請填補給負責人')).toBeDisabled();
  await page.getByLabel(/補給負責人/).fill('乙');
  const text = page.getByTestId('demand-text');
  for (const x of ['送達：第三面 Rehab 站', '地址：湖口鄉光復路 12 號，側門', 'query=24.902000,121.034500', '1. 飲用水 6 箱', '2. 大風扇 1 組']) await expect(text).toContainText(x);
  const link = page.getByRole('link', { name: '用 LINE 分享並記錄叫補' });
  expect(decodeURIComponent((await link.getAttribute('href'))!)).toContain('【Rehab 耗材需求】');
  const [popup] = await Promise.all([context.waitForEvent('page'), link.click()]);
  expect(popup.url()).toContain('https://line.me/R/share?text=');
  await popup.close();
  // 同一份內容再複製一次，不重複叫補
  await btn(page, '複製文字並記錄叫補').click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('地址：湖口鄉光復路 12 號，側門');
  await tab(page, '耗材');
  await expect(page.getByRole('heading', { name: '叫補中 2 筆' })).toBeVisible();
  await btn(page, '到達').first().click();
  await expect(page.getByRole('heading', { name: '叫補中 1 筆' })).toBeVisible();
  // 下次自動帶入確認過的地址
  await btn(page, '發布耗材需求到 LINE').click();
  await expect(page.getByLabel('送達地址')).toHaveValue('湖口鄉光復路 12 號，側門');
});

test('物資：兩次盤點算出可撐時間，不足時警示', async ({ page }) => {
  await tiles(page);
  await page.clock.install({ time: new Date('2026-09-10T10:00:00+08:00') });
  await start(page);
  await tab(page, '耗材');
  const water = page.locator('[data-supply=飲用水]');
  const tally = async (times: number, dir: '增加' | '減少') => {
    await water.getByRole('button', { name: '盤點' }).click();
    for (let i = 0; i < times; i++) await water.getByRole('button', { name: `飲用水${dir}` }).click();
    await water.getByRole('button', { name: /^記錄剩/ }).click();
  };
  await tally(2, '增加');
  await expect(water).toContainText('再盤點一次才能算消耗');
  await page.clock.fastForward('30:00');
  await tally(1, '減少');
  await expect(water).toContainText('約可撐 30 分');
  await expect(water).toContainText('不足');
  await tab(page, '進場');
  await expect(page.locator('[data-kind=SUPPLY_RED]')).toContainText('飲用水約剩');
  await expect(count(page, 'GO')).toContainText('0');
});
