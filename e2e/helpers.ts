import { expect, type Page } from '@playwright/test';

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

export async function start(page: Page, types: string[] = []) {
  await page.goto('/');
  await page.getByLabel('案件名稱').fill('演練 廠房火警');
  for (const t of types) await btn(page, t, true).click();
  await btn(page, '開始', true).click();
  await expect(page.getByTestId('ready')).toBeVisible();
}

export async function add(page: Page, unit: string, count: number, role?: string) {
  await tab(page, '總覽');
  await btn(page, '人員建檔').click();
  await btn(page, unit, true).click();
  if (role) await btn(page, role, true).click();
  for (let i = 1; i < count; i++) await btn(page, '加 1 人').click();
  await btn(page, new RegExp(`^建檔 ${unit}`)).click();
  await expect(page.getByTestId('ready')).toBeVisible();
}

export async function tab(page: Page, name: string) {
  const top = name === '紀錄' || name === '設定' ? '更多' : name;
  await page.getByRole('navigation', { name: '主選單' }).getByRole('button', { name: top, exact: true }).click();
  if (name === '紀錄') await btn(page, '事件紀錄', true).click();
}

export const card = (page: Page, code: string) => page.locator(`[data-code="${code}"]`);

/** 填完整評估，回傳前停在送出按鈕 */
export async function fillFull(page: Page, v: Partial<Record<'temp' | 'hr' | 'sbp' | 'dbp' | 'spo2' | 'rr', string>> = {}) {
  await btn(page, '正常', true).click();
  await page.locator('.tile').first().click();
  const all = { temp: '368', hr: '88', sbp: '128', dbp: '78', spo2: '98', rr: '16', ...v };
  const release = await page.getByRole('heading', { name: /放行評估/ }).count();
  for (const k of ['temp', 'hr', 'sbp', 'dbp', 'spo2', 'rr'] as const) {
    await key(page, all[k]);
    await btn(page, '下一項', true).click();
  }
  await btn(page, '完成', true).click(); // SpCO 未量
  if (release) await btn(page, '已確認恢復').click();
  await btn(page, '無症狀', true).click();
  await btn(page, '已補水', true).click();
}

export async function makeReady(page: Page, code: string) {
  await tab(page, '人員');
  await card(page, code).getByRole('button', { name: /評估/ }).last().click();
  await fillFull(page);
  await btn(page, '指揮官確認：列入可派').click();
  await expect(card(page, code)).toContainText('可派');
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
      .filter((e) => !e.closest('.scroller, .map') && e.getBoundingClientRect().right > w + 0.5)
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
