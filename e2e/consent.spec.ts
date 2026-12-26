import { expect, test } from '@playwright/test';
import { btn, noHScroll, start, tab } from './helpers';

test('使用聲明：要填姓名並勾選才能進入；浮水印與事件紀錄帶操作者', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('保密暨資通安全使用聲明');
  const enter = btn(page, '同意並進入系統');
  await expect(enter).toBeDisabled();
  await page.locator('input[type=checkbox]').check();
  await page.getByLabel(/操作人員真實姓名/).fill('123');
  await expect(page.getByText(/請輸入真實姓名/)).toBeVisible();
  await expect(enter).toBeDisabled();
  await page.getByLabel(/操作人員真實姓名/).fill('王測試');
  await noHScroll(page, 'consent');
  await enter.click();
  await expect(page.getByText('第一次使用？四個步驟')).toBeVisible();
  // 沒選真實或演練、地點之前不能開始
  await expect(btn(page, '確認事件')).toBeDisabled();
  await expect(page.getByText('請先完成案件設定：真實事件或演練、案件名稱、事發地點')).toBeVisible();
  await page.reload();
  await expect(btn(page, '確認事件')).toBeVisible(); // 同一次開啟不重複詢問
  await btn(page, '🚨 真實事件').click();
  await expect(page.getByText('判定數值尚未核定，僅供參考。')).toBeVisible();
  await page.getByLabel('案件名稱').fill('民宅火警');
  await page.getByText('鄉鎮市（概略位置）').click();
  await btn(page, '竹東', true).click();
  await btn(page, '確認事件').click();
  expect(decodeURIComponent((await page.locator('.watermark').getAttribute('style'))!)).toContain('民宅火警 王測試');
  await tab(page, '回報');
  await expect(page.getByTestId('report')).not.toContainText('演練');
  await tab(page, '紀錄');
  await expect(page.locator('.log')).toContainText('開案：民宅火警 王測試');
});

test('日夜間、文字大小、真實與演練切換；重新整理後保留', async ({ page }) => {
  await start(page);
  const html = page.locator('html');
  await expect(html).toHaveAttribute('data-theme', 'night');
  await btn(page, '切換日間或夜間模式').click();
  await btn(page, /文字大小：標準/).click();
  await btn(page, /文字大小：大字/).click();
  await expect(html).toHaveAttribute('data-size', 'xl');
  await noHScroll(page, 'xl');
  await page.reload();
  await expect(html).toHaveAttribute('data-theme', 'day');
  await expect(html).toHaveAttribute('data-size', 'xl');
  await btn(page, '演練', true).click();
  await btn(page, '改為真實？').click();
  await expect(btn(page, '真實', true)).toBeVisible();
  await tab(page, '回報');
  await expect(page.getByTestId('report')).not.toContainText('演練');
});
