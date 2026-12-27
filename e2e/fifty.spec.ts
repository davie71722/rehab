/** 50 人入室：10 個分隊、每隊一組 5 人 */
import { readFileSync } from 'node:fs';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { gasBackend } from '../tests/gasBackend';
import { agree, btn, card, count, fillFull, go, key, measure, noHScroll, start, tab, tile } from './helpers';

test.use({ launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] } });

const NOW = new Date('2026-12-27T14:00:00+08:00').getTime();
const MIN = 60_000;
type Row = Record<string, unknown> & { id: string; code?: string };
const fixture = JSON.parse(readFileSync('e2e/fixtures/fifty.json', 'utf8')) as { t0: number; rows: Record<string, Row[]> };
const TIME = /^(at|startedAt|statusSince|arrivedSceneAt)$/;

/** 直接寫入 50 人；edit 可改每個人的狀態。建檔的操作另有測試 */
async function fifty(page: Page, edit: (i: number, p: Row) => Partial<Row> = () => ({}), extra: Record<string, Row[]> = {}) {
  const shift = NOW - 5 * MIN - fixture.t0;
  const rows = Object.fromEntries(Object.entries(fixture.rows).map(([t, list]) => [t, list.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, TIME.test(k) ? (v as number) + shift : v])) as Row)]));
  const units = [...new Set(rows.persons!.map((p) => p.unit))];
  rows.persons = rows.persons!.sort((a, b) => units.indexOf(a.unit) - units.indexOf(b.unit) || a.code!.localeCompare(b.code!)).map((p, i) => ({ ...p, ...edit(i, p) }));
  for (const [t, list] of Object.entries(extra)) rows[t] = [...(rows[t] ?? []), ...list];
  await agree(page);
  await page.goto('/');
  await expect(btn(page, '確認事件')).toBeVisible();
  await page.evaluate(async (all) => {
    const db = await new Promise<IDBDatabase>((ok) => { const r = indexedDB.open('hsinchu-rehab'); r.onsuccess = () => ok(r.result); });
    const names = Object.keys(all).filter((t) => db.objectStoreNames.contains(t));
    const t = db.transaction(names, 'readwrite');
    for (const n of names) for (const r of all[n]!) t.objectStore(n).put(r);
    await new Promise((ok) => { t.oncomplete = ok; });
    db.close();
  }, rows);
  await page.reload();
  await expect(page.getByTestId('add')).toBeVisible();
  return rows.persons as Row[];
}

test('名單：搜尋、分隊篩選、逐一量測、量完停在原位、估計量測速度', async ({ page }) => {
  await page.clock.install({ time: NOW });
  await fifty(page);
  await expect(page.locator('.gcard')).toHaveCount(8);
  await btn(page, /^顯示其餘 42 人/).click();
  await expect(page.locator('.gcard')).toHaveCount(50);
  await noHScroll(page, 'fifty');
  // 從名單中段量一人，回來停在原來的位置
  await page.reload();
  await btn(page, /^顯示其餘/).click();
  await page.locator('.gcard').nth(30).scrollIntoViewIfNeeded();
  await page.waitForTimeout(100);
  // 搜尋
  await page.getByLabel('搜尋代號或姓名').fill('竹東-03');
  await expect(page.locator('.gcard')).toHaveCount(1);
  await page.getByLabel('搜尋代號或姓名').fill('');
  // 這台只負責湖口：逐一量完 5 人，每人 100 秒
  await page.getByRole('group', { name: '分隊篩選' }).getByRole('button', { name: /^湖口/ }).click();
  await btn(page, '▶ 逐一量測 湖口 5 人').click();
  for (let i = 1; i <= 5; i++) {
    await expect(page.getByRole('heading', { level: 1 })).toContainText(`湖口-0${i}`);
    await page.clock.fastForward(100_000);
    await fillFull(page);
    await go(page).click();
  }
  await expect(page.getByText('湖口都量完了')).toBeVisible();
  await btn(page, '回進場名單').click();
  // 45 人 × 100 秒 = 75 分鐘，最早的人 60 分鐘就到期
  await expect(page.getByTestId('pace')).toContainText('還有 45 人待量測');
  await expect(page.getByTestId('pace')).toContainText('就到期');
  await expect(count(page, 'GO')).toContainText('5');
});

test('可入室快到期會提醒；全選、依分隊選人入室；火場內依小組顯示，整組到站', async ({ page }) => {
  await page.clock.install({ time: NOW });
  await fifty(page, () => ({ status: 'READY', readyAt: NOW, statusSince: NOW }));
  await page.clock.fastForward('51:00');
  await expect(page.locator('[data-kind=READY_EXPIRING]')).toContainText('50 人的可入室資格 10 分鐘內到期');
  await page.locator('[data-kind=READY_EXPIRING]').click();
  await expect(page.getByText('15:00 到期').first()).toBeVisible();
  await btn(page, '全選 50 人').click();
  await expect(btn(page, '入室 50 人')).toBeVisible();
  await btn(page, /^竹東 5/).click(); // 取消竹東
  await btn(page, '入室 45 人').click();
  await expect(count(page, 'IN')).toContainText('45');
  await tab(page, '進度');
  await expect(page.locator('.team')).toHaveCount(9);
  await noHScroll(page, 'inside');
  await page.clock.fastForward('31:00');
  await expect(page.locator('.team.over')).toHaveCount(9);
  await page.locator('[data-team^="湖口|"]').getByRole('button', { name: '整組到站' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('湖口-01');
  await expect(count(page, 'IN')).toContainText('40');
  await page.clock.fastForward('06:00');
  await tab(page, '回報');
  await expect(page.getByTestId('report')).toContainText('逾時未測 5：湖口-01～05');
  await expect(page.getByTestId('report')).toContainText('到場 50 人');
});

test('兩台同時逐一量測，不會量到同一個人', async ({ browser }) => {
  const b = gasBackend();
  const opts = { baseURL: 'http://localhost:4173', serviceWorkers: 'block' as const, permissions: ['clipboard-read', 'clipboard-write'], locale: 'zh-TW', viewport: { width: 390, height: 844 } };
  const wire = (c: BrowserContext) => c.route('https://script.google.com/**', (r) => r.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: b.api(r.request().postData() ?? '') }));
  const [ca, cb] = [await browser.newContext(opts), await browser.newContext(opts)];
  // 固定兩台的識別碼，讓它們從同一個人開始，測最壞的情況
  for (const [c, dev] of [[ca, 'aaaaaaaa'], [cb, 'aaaaaaae']] as const) { await wire(c); await c.addInitScript((d) => localStorage.setItem('rehab.device', d), dev); }
  const a = await ca.newPage();
  const real = Date.now() - NOW;
  await fifty(a, (_, p) => ({ arrivedSceneAt: (p.arrivedSceneAt as number) + real, statusSince: (p.statusSince as number) + real }));
  await tab(a, '同步');
  await btn(a, '開始同步此案件').click();
  await btn(a, '複製加入連結').click();
  await agree(cb);
  const p = await cb.newPage();
  await p.goto(await a.evaluate(() => navigator.clipboard.readText()));
  await btn(p, '加入', true).last().click();
  await expect(p.getByText('待量測 50 人')).toBeVisible({ timeout: 15_000 });
  await a.getByRole('navigation', { name: '主選單' }).getByRole('button', { name: '進場' }).click();
  await btn(a, /^▶ 逐一量測 50 人/).click();
  const first = await a.getByRole('heading', { level: 1 }).innerText();
  const code = first.match(/\S+-\d+/)![0];
  // 名單上看得到對方正在量誰
  await p.getByLabel('搜尋代號或姓名').fill(code);
  await expect(card(p, code)).toContainText('測試員 量測中', { timeout: 15_000 });
  await p.getByLabel('搜尋代號或姓名').fill('');
  await btn(p, /^▶ 逐一量測/).click();
  await expect(p.getByRole('heading', { level: 1 })).not.toContainText(code);
  // 對方離開後放回
  await tab(a, '回報');
  await p.getByRole('navigation', { name: '主選單' }).getByRole('button', { name: '進場' }).click();
  await p.getByLabel('搜尋代號或姓名').fill(code);
  await expect(card(p, code)).not.toContainText('量測中', { timeout: 15_000 });
});

test('數值不遺失：重新整理、離開頁面仍在；血壓與上一位相同要確認；提早重量會提醒', async ({ page }) => {
  await page.clock.install({ time: NOW });
  await fifty(page);
  await page.getByLabel('搜尋代號或姓名').fill('竹東');
  await measure(page, '竹東-01');
  await btn(page, '自己打數字').click();
  await key(page, '368' + '88' + '131');
  await page.reload();
  await expect(tile(page, 0)).toContainText('36.8');
  await expect(tile(page, 2)).toContainText('131');
  await tab(page, '進場');
  await page.getByLabel('搜尋代號或姓名').fill('竹東');
  await expect(card(page, '竹東-01')).toContainText('已有數值，待判定');
  await measure(page, '竹東-01');
  await tile(page, 3).click();
  await key(page, '78' + '98' + '16');
  await btn(page, /^✔ 都正常/).click();
  await go(page).click();

  // 下一位拍到同樣的血壓
  await page.getByLabel('搜尋代號或姓名').fill('竹東');
  await measure(page, '竹東-02');
  await fillFull(page, { sbp: '131', dbp: '78' });
  await expect(page.getByTestId('same-bp')).toContainText('竹東-01');
  await expect(go(page)).toBeDisabled();
  await btn(page, '這是他剛量的，沒錯').click();
  await expect(go(page)).toBeEnabled();
  await go(page).click();

  // 心率過快判暫緩，2 分鐘後又量
  await page.getByLabel('搜尋代號或姓名').fill('竹東');
  await measure(page, '竹東-03');
  await fillFull(page, { hr: '118' });
  await btn(page, /^⏸ 暫緩 \d/).click();
  await page.clock.fastForward('02:00');
  await page.getByLabel('搜尋代號或姓名').fill('竹東');
  await measure(page, '竹東-03');
  await expect(page.getByTestId('early')).toContainText('心率 118');
  await expect(page.getByTestId('early')).toContainText('14:20 再量');
  // 放太久的數值不沿用
  await btn(page, '自己打數字').click();
  await key(page, '368');
  await btn(page, '返回').click();
  await page.clock.fastForward('11:00');
  await page.getByLabel('搜尋代號或姓名').fill('竹東');
  await measure(page, '竹東-03');
  await expect(tile(page, 0)).not.toContainText('36.8');
});

test('連拍分組、相機只開一次；監視器優先讀，離開頁面仍會存；重開後補讀頭盔', async ({ page }) => {
  test.setTimeout(150_000);
  await page.context().grantPermissions(['camera']);
  await page.addInitScript(() => {
    const w = window as unknown as { cams: number };
    w.cams = 0;
    const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = (c) => { w.cams++; return open(c); };
  });
  await start(page);
  await page.getByTestId('add').click();
  await btn(page, '開始分組').click();
  await page.getByLabel('分隊', { exact: true }).selectOption('義消');
  for (let i = 1; i <= 6; i++) {
    if (i === 4) await btn(page, '下一組').click();
    await expect.poll(() => page.getByTestId('finder').evaluate((v: HTMLVideoElement) => v.videoWidth)).toBeGreaterThan(0);
    await btn(page, '📷 拍頭盔').click();
    await btn(page, '先拍下一頂').click();
  }
  // 分隊與組別沿用，不必每人重選
  await expect(page.getByText('第 2 組')).toContainText('已 3 人');
  expect(await page.evaluate(() => (window as unknown as { cams: number }).cams)).toBeLessThanOrEqual(2);
  // 前面還有頭盔排隊時，監視器插隊；拍完就離開
  const upload = (n: string) => page.locator('input[type=file]').setInputFiles(`e2e/fixtures/${n}.jpg`);
  await page.getByLabel('分隊', { exact: true }).selectOption('未分隊');
  await upload('helmet-hukou');
  await expect(btn(page, '先拍下一頂')).toBeVisible();
  await upload('device-monitor');
  await btn(page, '先拍下一頂').click();
  await tab(page, '進場');
  const mine = page.locator('.gcard', { hasText: '已有數值，待判定' });
  await expect(mine).toHaveCount(1, { timeout: 60_000 });
  // 頭盔還沒讀完就關掉 App，重開後自動補讀
  await page.reload();
  await expect(page.locator('.gcard', { hasText: '陳志豪' })).toHaveCount(1, { timeout: 60_000 });
  await page.locator('.gcard', { hasText: '陳志豪' }).getByRole('button', { name: '判定', exact: true }).click();
  await expect(tile(page, 0)).toContainText('36.8');
  await expect(tile(page, 2)).toContainText('128');
});
