import { expect, test } from '@playwright/test';
import { add, btn, card, fillFull, key, noHScroll, quick, start, tab, Taps } from './helpers';

/** 資深教官情境：站點晚開、整組進出、休息時間到、有人倒下 */
test('教官演練', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-09-27T14:00:00+08:00') });
  await start(page);

  // 開站時已在火場內：補登，作業計時從進場起算
  await btn(page, '人員建檔').click();
  await btn(page, '竹東', true).click();
  await btn(page, '加 1 人').click();
  await btn(page, '已在火場內').click();
  await page.getByLabel('進場時間').fill('13:25');
  await btn(page, /^建檔 竹東/).click();
  await expect(page.locator('[data-kind=WORK_OVERTIME]')).toContainText('2 人作業逾時');
  await tab(page, '人員');
  await expect(card(page, '竹東-01')).toContainText('未經進場前評估');
  await card(page, '竹東-01').getByRole('button', { name: '到站' }).click();
  await quick(page, '371');

  // 一組 3 人連續評估：做完自動跳下一位
  await tab(page, '總覽');
  await btn(page, '人員建檔').click();
  await btn(page, '湖口', true).click();
  await btn(page, '每組 3 人', true).click();
  await btn(page, '4 人', true).click();
  await btn(page, /^建檔 湖口 4 人/).click();
  await btn(page, '評估 4 人', true).click();
  const t = new Taps(page);
  for (let i = 1; i <= 4; i++) {
    await expect(page.getByRole('heading', { level: 1 })).toContainText(`湖口-0${i}`);
    await t.tap('正常', true);
    for (const d of ['368', '105', '128', '78', '98', '16']) await t.temp(d);
    await t.tap('無症狀', true);
    await t.tap('已補水', true);
    await t.tap('指揮官確認：列入可派');
  }
  console.log(`進場前評估每人：按鈕 ${t.count / 4} 次、數字 ${t.digits / 4} 次`);
  expect((t.count + t.digits) / 4).toBeLessThanOrEqual(20);
  await expect(page.getByText('名單已評估完')).toBeVisible();

  // 整組派入；湖口第 2 組只有 1 人
  await tab(page, '總覽');
  await page.getByTestId('ready').click();
  await btn(page, /湖口 第 1 組 3 人，全員可派/).click();
  await btn(page, '派入 3 人').click();
  await page.clock.fastForward('20:00');
  await tab(page, '總覽');
  await btn(page, '整梯次到站').click();
  await btn(page, /^湖口 3 人/).click();
  await btn(page, /3 人到站/).click();
  for (let i = 0; i < 3; i++) await quick(page, '370');

  // 休息時間到：總覽一定要提醒，點下去直接開始評估
  await page.clock.fastForward('30:30');
  await tab(page, '總覽');
  await expect(page.locator('[data-kind=ASSESS_DUE]')).toContainText('4 人時間到');
  await page.locator('[data-kind=ASSESS_DUE]').click();
  await expect(page.getByText('待評估 4 人')).toBeVisible();
  for (const code of ['竹東-01', '湖口-01']) {
    await expect(page.getByRole('heading', { level: 1 })).toContainText(code);
    await fillFull(page);
    await btn(page, '指揮官確認：列入可派').click();
    await expect(page.getByText(`上一位 ${code} 已列入可派`)).toBeVisible();
  }
  await tab(page, '總覽');
  await page.getByTestId('ready').click();
  await expect(btn(page, /湖口 第 1 組 3 人，還差/)).toBeDisabled();

  // 姓名、搜尋、回報
  await tab(page, '人員');
  await btn(page, '編組姓名').click();
  await btn(page, '湖口', true).click();
  await page.getByLabel('湖口-02', { exact: true }).fill('阿明');
  await page.getByLabel('湖口-02', { exact: true }).press('Enter');
  await noHScroll(page, 'roster');
  await tab(page, '人員');
  await page.getByLabel('搜尋代號或姓名').fill('阿明');
  await expect(page.locator('.pcard')).toHaveCount(1);
  await page.getByLabel('搜尋代號或姓名').fill('2');
  await expect(page.locator('.pcard')).toHaveCount(2);
  await tab(page, '總覽');
  await btn(page, '回報指揮官').click();
  await expect(page.getByTestId('report')).toContainText('作業逾時 1：竹東-02');
  await expect(page.getByTestId('report')).not.toContainText('阿明');

  // 有人倒下：計時與冰浴在第一屏；從長名單指認後仍在第一屏
  await tab(page, '總覽');
  await add(page, '新埔', 20);
  await btn(page, '有人倒下').click();
  const inView = async () => {
    for (const l of [page.getByTestId('collapse-timer'), btn(page, '開始冰浴')]) {
      const b = (await l.boundingBox())!;
      expect(b.y).toBeGreaterThan(100);
      expect(b.y + b.height).toBeLessThan(700);
    }
  };
  await inView();
  await btn(page, '確認倒下的人是誰').click();
  await page.locator('.overlay').getByRole('button', { name: /新埔-20/ }).click();
  await btn(page, '是 新埔-20').click();
  await expect(page.locator('.overlay')).toContainText('新埔-20');
  await inView();
});

test('自動跳格：打錯可退回，重點格子直接取代', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await start(page);
  await add(page, '湖口', 1);
  await tab(page, '人員');
  await card(page, '湖口-01').getByRole('button', { name: '評估', exact: true }).click();
  await btn(page, '正常', true).click();
  // 小手機上鍵盤要完整露出，不能壓在底部按鈕下面
  const zero = (await page.getByRole('group', { name: '數字鍵盤' }).getByRole('button', { name: '0', exact: true }).boundingBox())!;
  const foot = (await page.locator('.foot').boundingBox())!;
  expect(zero.y + zero.height).toBeLessThanOrEqual(foot.y);
  await key(page, '36888'); // 體溫 36.8 → 自動跳心率 88 → 跳收縮壓
  const tile = (i: number) => page.locator('.tile').nth(i);
  await expect(tile(0)).toContainText('36.8');
  await expect(tile(1)).toContainText('88');
  await expect(tile(2)).toHaveAttribute('aria-pressed', 'true');
  await btn(page, '退格', true).click(); // 空格退回上一格
  await expect(tile(1)).toHaveAttribute('aria-pressed', 'true');
  await key(page, '92'); // 直接取代
  await expect(tile(1)).toContainText('92');
});
