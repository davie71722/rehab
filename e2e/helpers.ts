import { expect, type BrowserContext, type Page } from '@playwright/test';

/** 計算點擊次數；體溫數字鍵另計（§11 操作驗收） */
export class Taps {
  count = 0;
  digits = 0;
  constructor(readonly page: Page) {}
  async tap(name: string | RegExp, exact = false) {
    await this.page.getByRole('button', { name, exact }).first().click();
    this.count++;
  }
  async temp(d: string) {
    await key(this.page, d);
    this.digits += d.length;
  }
}

export async function key(page: Page, digits: string) {
  const pad = page.getByRole('group', { name: '數字鍵盤' });
  for (const d of digits) await pad.getByRole('button', { name: d, exact: true }).click();
}

export const btn = (page: Page, name: string | RegExp, exact = false) => page.getByRole('button', { name, exact });

/** 已同意使用聲明。聲明本身另有測試 */
export const agree = (t: Page | BrowserContext) => t.addInitScript(() => sessionStorage.setItem('rehab.agreed', '測試員'));

export async function start(page: Page, types: string[] = []) {
  await agree(page);
  await page.goto('/');
  await btn(page, '🧪 演練').click();
  await page.getByLabel('案件名稱').fill('廠房火警');
  await page.getByText('鄉鎮市（概略位置）').click();
  await btn(page, '湖口', true).click();
  for (const t of types) await btn(page, t, true).click();
  await btn(page, '確認事件').click();
  await expect(page.getByTestId('add')).toBeVisible();
}

export async function other(page: Page, name: string) {
  await tab(page, '進場');
  await page.getByText('其他方式').click();
  await btn(page, name).click();
}

export async function add(page: Page, unit: string, count: number, role?: string) {
  await other(page, '人員建檔');
  await btn(page, unit, true).click();
  if (role) await btn(page, role, true).click();
  for (let i = 1; i < count; i++) await btn(page, '加 1 人').click();
  await btn(page, new RegExp(`^建檔 ${unit}`)).click();
  await expect(page.getByTestId('add')).toBeVisible();
}

/** 分頁；「紀錄」「同步」在回報頁內，「耗材」在站點物資頁內 */
export async function tab(page: Page, name: string) {
  const inner: Record<string, [string, string]> = { 紀錄: ['回報', '事件紀錄'], 同步: ['回報', '多裝置同步'], 耗材: ['站點物資', '📦 耗材'] };
  const [top, sub] = inner[name] ?? [name];
  await page.getByRole('navigation', { name: '主選單' }).getByRole('button', { name: top }).click();
  if (sub) await btn(page, sub, true).click();
}

export const card = (page: Page, code: string) => page.locator(`[data-code="${code}"]`);
export const count = (page: Page, k: 'GO' | 'HOLD' | 'NO' | 'IN') => page.locator(`[data-count=${k}]`);
export const tile = (page: Page, i: number) => page.locator('.tile').nth(i);

/** 每人給不同的血壓：和上一位完全相同時，App 會要求確認 */
let serial = 0;
export const nextSbp = () => String(112 + (serial++ % 36));

/** 自己打完整一套，停在判定按鈕 */
export async function fillFull(page: Page, v: Partial<Record<'temp' | 'hr' | 'sbp' | 'dbp' | 'spo2' | 'rr', string>> = {}) {
  const all = { temp: '368', hr: '88', sbp: nextSbp(), dbp: '78', spo2: '98', rr: '16', ...v };
  await btn(page, '自己打數字').click();
  // 每格位數足夠會自動跳下一格
  for (const k of ['temp', 'hr', 'sbp', 'dbp', 'spo2', 'rr'] as const) await key(page, all[k]);
  await btn(page, /^✔ 都正常/).click();
  const medic = btn(page, '已確認恢復');
  if (await medic.count()) await medic.click();
}

export const go = (page: Page) => btn(page, /^✓ 可入室 列入/);
export const hold = (page: Page) => btn(page, /^⏸ 暫緩 \d/);
export const no = (page: Page) => btn(page, /^✕ 不可入室/);

/** 名單卡片上的「量測」（卡片本身也是按鈕） */
export const measure = (page: Page, code: string) => card(page, code).getByRole('button', { name: /^(量測|判定)$/ }).click();

export async function makeReady(page: Page, code: string) {
  await tab(page, '進場');
  await measure(page, code);
  await fillFull(page);
  await go(page).click();
  await expect(card(page, code)).toHaveAttribute('data-gate', 'GO');
}

/** 對方已在待篩檢畫面；體溫為三位數字 */
export async function quick(page: Page, temp: string) {
  await btn(page, '正常', true).click();
  await key(page, temp);
  await btn(page, '下一步').click();
  await btn(page, /^以上皆無/).click();
}

export const noHScroll = async (page: Page, where: string) => {
  const over = await page.evaluate(() => {
    const w = document.documentElement.clientWidth;
    return [...document.querySelectorAll('body *')]
      .filter((e) => !e.closest('.scroller, .map, .sheet') && e.getBoundingClientRect().right > w + 0.5)
      .map((e) => `${e.tagName}.${e.className}`)
      .concat([...document.querySelectorAll('.main, .overlay, html')].filter((e) => e.scrollWidth > e.clientWidth).map((e) => `捲軸 ${e.className}`));
  });
  expect(over, where).toEqual([]);
};

/** 前置資料：直接寫入 n 位作業中的人。建檔、評估、派入的 UI 由其他測試涵蓋。 */
export async function seedWorking(page: Page, unit: string, n: number) {
  await page.evaluate(async ([u, count]) => {
    const db = await new Promise<IDBDatabase>((ok, no) => {
      const r = indexedDB.open('hsinchu-rehab');
      r.onsuccess = () => ok(r.result);
      r.onerror = () => no(r.error);
    });
    const t = db.transaction(['incidents', 'persons', 'rounds'], 'readwrite');
    const [incident] = await new Promise<{ id: string }[]>((ok) => {
      const r = t.objectStore('incidents').getAll();
      r.onsuccess = () => ok(r.result);
    });
    const at = Date.now() - 1000;
    for (let i = 1; i <= count; i++) {
      const id = `seed-${i}`;
      t.objectStore('persons').put({
        id, incidentId: incident!.id, code: `${u}-${String(i).padStart(2, '0')}`, unit: u, role: '入室人員',
        status: 'WORKING', statusSince: at, arrivedSceneAt: at, hadEmergency: false, coolingFails: 0,
      });
      t.objectStore('rounds').put({ id: `${id}-r`, incidentId: incident!.id, personId: id, no: 1, inAt: at });
    }
    await new Promise((ok) => { t.oncomplete = ok; });
    db.close();
  }, [unit, n] as const);
  await page.reload();
}
