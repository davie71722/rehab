import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { gasBackend } from '../tests/gasBackend';
import { add, btn, card, makeReady, quick, start, tab } from './helpers';

/** 後端跑真正的 gas/Code.gs；攔截 Google 網址，兩台裝置共用同一個後端 */
const URL_ = 'https://script.google.com/macros/s/TEST-deploy_1/exec';
const wire = (ctx: BrowserContext, b: ReturnType<typeof gasBackend>, seen: string[], net: { up: boolean }) =>
  ctx.route('https://script.google.com/**', (r) => {
    if (!net.up) return r.abort();
    const body = r.request().postData() ?? '';
    seen.push(body);
    return r.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: b.api(body) });
  });

async function invite(page: Page, role: '可操作' | '唯讀') {
  await tab(page, '更多');
  await btn(page, '多裝置同步').click();
  await btn(page, role, true).click();
  await expect(page.getByTestId('qr')).toBeVisible();
  await btn(page, '複製加入連結').click();
  return page.evaluate(() => navigator.clipboard.readText());
}

test('兩台裝置同步人員、站點與熱急症；斷線後合併；結束後清除', async ({ browser }) => {
  const b = gasBackend();
  const seen: string[] = [];
  const [na, nb] = [{ up: true }, { up: true }];
  const opts = { baseURL: 'http://localhost:4173', serviceWorkers: 'block' as const, permissions: ['clipboard-read', 'clipboard-write'], locale: 'zh-TW', timezoneId: 'Asia/Taipei' };
  const [ca, cb] = [await browser.newContext({ ...opts, viewport: { width: 390, height: 844 } }), await browser.newContext({ ...opts, viewport: { width: 1180, height: 820 } })];
  await wire(ca, b, seen, na);
  await wire(cb, b, seen, nb);
  const a = await ca.newPage();
  await start(a);
  await add(a, '湖口', 2);
  await makeReady(a, '湖口-01');
  await tab(a, '更多');
  await btn(a, '多裝置同步').click();
  await a.getByLabel('Google Apps Script 網址').fill(URL_);
  await btn(a, '儲存網址').click();
  await btn(a, '開始同步此案件').click();
  await expect(a.locator('.top')).toContainText('同步中');

  // 平板掃連結加入
  const link = await invite(a, '可操作');
  const p = await cb.newPage();
  await p.goto(link);
  await btn(p, '加入', true).last().click();
  await expect(p.getByTestId('ready')).toContainText('1 人');
  expect(p.url()).not.toContain('#');
  await tab(p, '人員');
  await expect(card(p, '湖口-01')).toContainText('可派');

  // 平板派入 → 手機看到作業中
  await card(p, '湖口-01').getByRole('button', { name: '派入' }).click();
  await tab(a, '人員');
  await expect(card(a, '湖口-01')).toContainText('作業中', { timeout: 10_000 });

  // 平板斷線：平板標熱急症，手機同時設站點與到站
  nb.up = false;
  await btn(p, '有人倒下').click();
  await btn(p, '確認倒下的人是誰').click();
  await p.locator('.overlay').getByRole('button', { name: /湖口-01/ }).click();
  await btn(p, '是 湖口-01').click();
  await card(a, '湖口-01').getByRole('button', { name: '到站' }).click();
  await quick(a, '370');
  await tab(a, '站點');
  await btn(a, '第三面', true).click();
  nb.up = true;
  await tab(a, '人員');
  await expect(card(a, '湖口-01')).toContainText('熱急症', { timeout: 15_000 });
  await btn(p, '回總覽，計時繼續').click();
  await tab(p, '總覽');
  await expect(p.getByTestId('home-site')).toContainText('第三面 Rehab 站', { timeout: 15_000 });

  // 後端快取提早被清掉：自動重建，連結仍有效
  b.store.clear();
  await add(a, '新豐', 1);
  await tab(p, '人員');
  await expect(card(p, '新豐-01')).toBeVisible({ timeout: 15_000 });
  await expect(card(p, '湖口-01')).toContainText('熱急症');

  // 傳輸內容只有密文
  expect(seen.length).toBeGreaterThan(5);
  for (const t of seen) expect(t).not.toMatch(/湖口|EMERGENCY|"hr"/);

  // 結束同步 → 平板清除
  await tab(a, '更多');
  await btn(a, '多裝置同步').click();
  await btn(a, '結束所有裝置的同步').click();
  await btn(a, '結束同步', true).click();
  await expect(p.getByText('同步已結束')).toBeVisible({ timeout: 15_000 });
  await btn(p, '清除', true).click();
  await expect(p.getByRole('heading', { name: '開案' })).toBeVisible();
  const left = await p.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((ok) => { const r = indexedDB.open('hsinchu-rehab'); r.onsuccess = () => ok(r.result); });
    const n = await Promise.all([...db.objectStoreNames].map((s) => new Promise<number>((ok) => { const r = db.transaction(s).objectStore(s).count(); r.onsuccess = () => ok(r.result); })));
    return n.reduce((x, y) => x + y, 0);
  });
  expect(left).toBe(0);
  await tab(a, '人員');
  await expect(card(a, '湖口-01')).toContainText('熱急症');
});

test('唯讀裝置看得到、改不了', async ({ browser }) => {
  const b = gasBackend();
  const opts = { baseURL: 'http://localhost:4173', serviceWorkers: 'block' as const, permissions: ['clipboard-read', 'clipboard-write'], viewport: { width: 390, height: 844 } };
  const [ca, cb] = [await browser.newContext(opts), await browser.newContext(opts)];
  for (const c of [ca, cb]) await wire(c, b, [], { up: true });
  const a = await ca.newPage();
  await a.addInitScript((u) => localStorage.setItem('rehab.syncUrl', u), URL_);
  await start(a);
  await add(a, '竹北', 1);
  await tab(a, '更多');
  await btn(a, '多裝置同步').click();
  await btn(a, '開始同步此案件').click();
  const link = await invite(a, '唯讀');
  const v = await cb.newPage();
  await v.goto(link);
  await btn(v, '加入', true).last().click();
  await expect(v.locator('.top')).toContainText('唯讀，同步中');
  await btn(v, '有人倒下').click();
  await expect(v.getByText('這台是唯讀，不能修改')).toBeVisible();
  await add(a, '竹東', 1);
  await tab(v, '人員');
  await expect(card(v, '竹東-01')).toBeVisible({ timeout: 10_000 });
  await tab(v, '更多');
  await btn(v, '多裝置同步').click();
  await expect(v.getByTestId('qr')).toHaveCount(0);
});
