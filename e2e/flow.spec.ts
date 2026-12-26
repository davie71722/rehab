import { expect, test } from '@playwright/test';
import { add, btn, card, fillFull, key, makeReady, noHScroll, quick, seedWorking, start, tab, Taps } from './helpers';

const T0 = new Date('2026-09-10T10:00:00+08:00');

test('12 人梯次到站並完成快篩，不超過 60 次點擊', async ({ page }) => {
  await start(page);
  await seedWorking(page, '湖口', 12);
  await expect(page.locator('[data-status=WORKING]')).toContainText('12');

  const t = new Taps(page);
  await t.tap('整梯次到站');
  await t.tap(/12 人到站，開始快篩/);
  for (let i = 1; i <= 12; i++) {
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(`湖口-${String(i).padStart(2, '0')}`);
    await t.tap('正常', true);
    await t.temp(i === 5 ? '384' : '370');
    await t.tap('下一步');
    await t.tap(/^以上皆無/);
  }
  await expect(page.getByText('目前沒有待篩檢的人')).toBeVisible();
  console.log(`點擊 ${t.count} 次，體溫數字鍵 ${t.digits} 次`);
  expect(t.count).toBeLessThanOrEqual(60);
  await tab(page, '總覽');
  await expect(page.locator('[data-status=RESTING]')).toContainText('11');
  await expect(page.locator('[data-status=COOLING]')).toContainText('1');
});

test('有人倒下：1 秒內開始計時，之後再補是誰；重新整理後計時正確', async ({ page }) => {
  await start(page);
  await add(page, '湖口', 2);
  await makeReady(page, '湖口-01');
  await card(page, '湖口-01').getByRole('button', { name: '派入' }).click();
  await expect(card(page, '湖口-01')).toContainText('作業中');

  const ms = await page.evaluate(async () => {
    const t0 = performance.now();
    [...document.querySelectorAll('button')].find((b) => b.textContent === '有人倒下')!.click();
    while (!document.querySelector('[data-testid=collapse-timer]')) await new Promise(requestAnimationFrame);
    return performance.now() - t0;
  });
  console.log(`按下到計時出現 ${Math.round(ms)} ms`);
  expect(ms).toBeLessThan(1000);
  await expect(page.getByText('先降溫，再送醫')).toBeVisible();

  await btn(page, '開始冰浴').click();
  await btn(page, /記錄體溫與意識/).click();
  await btn(page, '異常', true).click();
  await btn(page, '耳溫', true).click();
  await page.locator('.tile').first().click();
  await key(page, '385');
  await btn(page, '儲存紀錄').click();
  await expect(page.getByTestId('stop-advice')).toHaveText('耳溫不可作為停止依據');

  await btn(page, /記錄體溫與意識/).click();
  await btn(page, '正常', true).click();
  await btn(page, '肛溫', true).click();
  await key(page, '386');
  await btn(page, '儲存紀錄').click();
  await expect(page.getByTestId('stop-advice')).toContainText('停止冰浴、擦乾、送醫');

  await btn(page, '確認倒下的人是誰').click();
  await page.locator('.overlay').getByRole('button', { name: /湖口-01/ }).click();
  await btn(page, '是 湖口-01').click();
  await expect(page.getByTestId('handover')).toContainText('代號：湖口-01');
  await expect(page.getByTestId('handover')).toContainText('最高體溫：38.6°C（肛溫');

  await page.waitForTimeout(1500);
  await page.reload();
  await expect(page.getByTestId('collapse-timer')).toBeVisible();
  const [m, s] = (await page.getByTestId('collapse-timer').innerText()).split(':').map(Number);
  expect(m! * 60 + s!).toBeGreaterThanOrEqual(2);

  await btn(page, '送醫，結束紅色流程').click();
  await btn(page, '確認送醫').click();
  await tab(page, '人員');
  await expect(card(page, '湖口-01')).toContainText('停止出勤');
  await card(page, '湖口-01').getByRole('button').first().click();
  await expect(page.getByText('曾熱急症，已送醫，本案不可再派')).toBeVisible();
  await expect(btn(page, /評估$|派入|解除/)).toHaveCount(0);
});

test('計時以時間戳計算：可派 60 分鐘到期、司機免量測、作業逾時', async ({ page }) => {
  await page.clock.install({ time: T0 });
  await start(page);
  await add(page, '湖口', 2);
  await add(page, '新豐', 1, '司機／幫浦操作');
  await makeReady(page, '湖口-01');
  await makeReady(page, '湖口-02');
  await card(page, '湖口-02').getByRole('button', { name: '派入' }).click();
  await tab(page, '總覽');
  await expect(page.getByTestId('ready')).toContainText('1 人');

  // 模擬鎖屏：時鐘跳走，期間 interval 不逐次觸發
  await page.clock.fastForward('31:00');
  await expect(page.locator('[data-kind=WORK_OVERTIME]')).toContainText('湖口-02');
  await btn(page, /警報靜音/).click();
  await expect(page.getByText(/已靜音/)).toBeVisible();
  await expect(page.locator('[data-kind=WORK_OVERTIME]')).toBeVisible();

  await page.clock.fastForward('30:00');
  await expect(page.getByTestId('ready')).toContainText('0 人');
  await expect(page.locator('[data-kind=NON_ENTRY_OVERDUE]')).toHaveCount(0);
  await tab(page, '紀錄');
  await expect(page.getByText('湖口-01 可派逾時，退回未評估')).toBeVisible();
  await tab(page, '人員');
  await expect(card(page, '新豐-01')).toContainText('不進火場免量測');
  await expect(card(page, '湖口-02')).toContainText('1:01:');
});

test('放行評估：漏填血壓擋下、不符合顯示原因與重測時間、休息滿 30 分後可放行', async ({ page }) => {
  await page.clock.install({ time: T0 });
  await start(page, ['化學']);
  await add(page, '湖口', 1);
  await makeReady(page, '湖口-01');
  await card(page, '湖口-01').getByRole('button', { name: '派入' }).click();
  await page.clock.fastForward('20:00');
  await tab(page, '總覽');
  await btn(page, '整梯次到站').click();
  await expect(page.getByText(/先除污/)).toBeVisible();
  await btn(page, /1 人到站/).click();
  await quick(page, '372');
  await expect(page.getByText('上一位 湖口-01：綠：休息補水')).toBeVisible();

  await tab(page, '人員');
  await card(page, '湖口-01').getByRole('button', { name: '放行評估' }).click();
  await expect(page.getByText('不符合：休息時間 0 分鐘')).toBeVisible();
  await expect(btn(page, /^尚缺/)).toBeDisabled();
  await page.clock.fastForward('16:00');
  await fillFull(page);
  await page.locator('.tile').nth(3).click();
  await btn(page, '退格', true).click();
  await btn(page, '退格', true).click();
  await expect(btn(page, /^尚缺：血壓/)).toBeDisabled();
  await btn(page, '返回').click();

  await card(page, '湖口-01').getByRole('button', { name: '放行評估' }).click();
  await fillFull(page, { hr: '120', dbp: '101' });
  await btn(page, /記錄不符合，10:56 重測/).click();
  await expect(page.getByText('心率 120（須 ≤ 100／分）')).toBeVisible();
  await expect(page.getByText(/血壓 128\/101（須 收縮壓 100–160/)).toBeVisible();
  await btn(page, '完成', true).click();
  await page.clock.fastForward('15:00');

  await card(page, '湖口-01').getByRole('button', { name: '放行評估' }).click();
  await fillFull(page);
  await expect(page.getByText('符合放行條件', { exact: true })).toBeVisible();
  await expect(page.getByText('安全')).toHaveCount(0);
  await btn(page, '指揮官確認：列入可派').click();
  await expect(card(page, '湖口-01')).toContainText('可派');
});

test('進場前量測：38.5°C 強制轉降溫；環境不適程度', async ({ page }) => {
  await start(page);
  await page.getByTestId('env').click();
  await key(page, '320');
  await btn(page, '濕度', true).click();
  await key(page, '70');
  await expect(page.getByTestId('env-level')).toContainText('不適程度：第三級（危險）');
  await expect(page.getByTestId('env-level')).toContainText('46.0');
  await expect(page.getByTestId('env-level')).toContainText('應啟動後勤照護作業');
  await btn(page, '記錄', true).click();
  await expect(page.getByTestId('env')).toContainText('危險');
  await add(page, '湖口', 1);
  await tab(page, '人員');
  await expect(card(page, '湖口-01').getByRole('button', { name: '派入' })).toHaveCount(0);
  await card(page, '湖口-01').getByRole('button', { name: '評估', exact: true }).click();
  await expect(page.getByText(/氣溫 32.0°C、濕度 70%/)).toBeVisible();
  await page.locator('.tile').first().click();
  await key(page, '385');
  await btn(page, '強制轉主動降溫').click();
  await expect(card(page, '湖口-01')).toContainText('主動降溫');
});

test('解除熱急症：標示保留，先轉醫療評估', async ({ page }) => {
  await start(page);
  await add(page, '湖口', 1);
  await tab(page, '人員');
  await card(page, '湖口-01').getByRole('button').first().click();
  await btn(page, '轉熱急症，啟動紅色流程').click();
  await btn(page, '解除熱急症', true).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '解除熱急症' }).click();
  await expect(page.locator('.overlay')).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('醫療評估');
  await expect(page.getByText(/曾熱急症，.* 解除/)).toBeVisible();
  await btn(page, '記錄生命徵象').click();
  await btn(page, '正常', true).click();
  await btn(page, '儲存紀錄').click();
  await expect(page.getByText(/重測/).first()).toBeVisible();
  await btn(page, '回休息補水').click();
  await expect(page.getByText(/補水至少 450–900 mL/)).toBeVisible();
  await tab(page, '人員');
  await expect(card(page, '湖口-01')).toContainText('曾熱急症');
  await expect(card(page, '湖口-01')).toContainText('須滿 30 分');
});

test('更正與復原', async ({ page }) => {
  await start(page);
  await add(page, '湖口', 1);
  await makeReady(page, '湖口-01');
  await card(page, '湖口-01').getByRole('button', { name: '派入' }).click();
  await btn(page, '復原', true).click();
  await expect(card(page, '湖口-01')).toContainText('可派');
  await card(page, '湖口-01').getByRole('button', { name: '派入' }).click();
  await card(page, '湖口-01').getByRole('button', { name: '到站' }).click();
  await quick(page, '384');
  await btn(page, '復原上一位').click();
  await quick(page, '384');
  await expect(page.getByText('橙：主動降溫')).toBeVisible();
  await tab(page, '人員');
  await card(page, '湖口-01').getByRole('button').first().click();
  await btn(page, '更正', true).first().click();
  await page.locator('.tile').first().click();
  for (let i = 0; i < 3; i++) await btn(page, '退格', true).click();
  await key(page, '374');
  await btn(page, /更正：綠/).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('休息補水');
  await tab(page, '紀錄');
  await expect(page.getByText('湖口-01 更正出場快篩：綠：休息補水')).toBeVisible();
  await expect(page.getByText('湖口-01 出場快篩：橙：主動降溫').first()).toBeVisible();
});

test('飛航模式：離線重新開啟並完成整個流程，網址不含人員資料，無外部連線', async ({ page, context }) => {
  const external: string[] = [];
  page.on('request', (r) => { if (!r.url().startsWith('http://localhost:4173') && !r.url().startsWith('data:')) external.push(r.url()); });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload();
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await context.setOffline(true);

  await start(page);
  await add(page, '尖石', 1);
  await makeReady(page, '尖石-01');
  await card(page, '尖石-01').getByRole('button', { name: '派入' }).click();
  await expect(card(page, '尖石-01')).toContainText('作業中');
  await page.reload();
  await expect(card(page, '尖石-01')).toContainText('作業中');
  await page.close();

  const again = await context.newPage();
  await again.goto('/');
  await tab(again, '人員');
  await card(again, '尖石-01').getByRole('button', { name: '到站' }).click();
  await quick(again, '386');
  await tab(again, '人員');
  await card(again, '尖石-01').getByRole('button', { name: '重測', exact: true }).click();
  await quick(again, '370');
  await expect(card(again, '尖石-01')).toContainText('休息補水');
  await btn(again, '有人倒下').click();
  await expect(again.getByTestId('collapse-timer')).toBeVisible();
  expect(new URL(again.url()).search + new URL(again.url()).hash).toBe('');
  expect(external).toEqual([]);
  expect(errors).toEqual([]);
});

for (const [name, width, height, dark] of [['phone360', 360, 740, false], ['phone360-dark', 360, 740, true], ['tablet', 1180, 820, false]] as const) {
  test(`版面 ${name}：無橫向捲軸、按鈕夠大，並截圖`, async ({ browser }) => {
    const ctx = await browser.newContext({
      baseURL: 'http://localhost:4173', viewport: { width, height }, deviceScaleFactor: 2,
      colorScheme: dark ? 'dark' : 'light', locale: 'zh-TW', timezoneId: 'Asia/Taipei',
    });
    const page = await ctx.newPage();
    await page.clock.install({ time: T0 });
    const shot = async (n: string) => {
      await noHScroll(page, n);
      const small = await page.evaluate(() =>
        [...document.querySelectorAll('button, input')]
          .filter((b) => b.getClientRects().length && b.getBoundingClientRect().height < 55.5)
          .map((b) => b.textContent));
      expect(small, n).toEqual([]);
      await page.screenshot({ path: `test-results/shots/${name}-${n}.png` });
    };
    await page.goto('/');
    await shot('01-incident');
    await start(page, ['工廠']);
    await add(page, '湖口', 5);
    await add(page, '新工（工業）', 1, '司機／幫浦操作');
    for (const c of ['湖口-01', '湖口-02', '湖口-03', '湖口-04']) await makeReady(page, c);
    for (const c of ['湖口-02', '湖口-03', '湖口-04']) await card(page, c).getByRole('button', { name: '派入' }).click();
    await page.clock.fastForward('31:00');
    await card(page, '湖口-03').getByRole('button', { name: '到站' }).click();
    await shot('02-screen-mental');
    await btn(page, '正常', true).click();
    await key(page, '384');
    await shot('03-screen-temp');
    await btn(page, '下一步').click();
    await page.clock.fastForward('00:11'); // 復原提示消失後
    await expect(page.locator('.toast')).toHaveCount(0);
    if (height >= 740 && width === 360) {
      // 所有症狀都要看得到，不能藏在「以上皆無」後面
      const last = await btn(page, '殘壓警報比同梯次早響').boundingBox();
      const foot = await page.locator('.foot').boundingBox();
      expect(last!.y + last!.height).toBeLessThanOrEqual(foot!.y);
    }
    await shot('04-screen-symptoms');
    await btn(page, /^以上皆無/).click();
    await tab(page, '人員');
    await card(page, '湖口-04').getByRole('button', { name: '到站' }).click();
    await quick(page, '370');
    await page.clock.fastForward('16:00');
    await tab(page, '總覽');
    await shot('05-home');
    await page.getByTestId('ready').click();
    await shot('06-dispatch');
    await tab(page, '總覽');
    await page.getByTestId('env').click();
    await key(page, '320');
    await btn(page, '濕度', true).click();
    await key(page, '70');
    await shot('14-env');
    await btn(page, '記錄', true).click();
    await tab(page, '人員');
    await shot('07-people');
    await card(page, '湖口-03').getByRole('button').first().click();
    await shot('08-person');
    await tab(page, '人員');
    await card(page, '湖口-04').getByRole('button', { name: '放行評估' }).click();
    await page.locator('.tile').first().click();
    await shot('09-release');
    await btn(page, '有人倒下').click();
    await page.clock.fastForward('12:00');
    await shot('10-emergency');
    await btn(page, '確認倒下的人是誰').click();
    await shot('11-identify');
    await btn(page, '返回').last().click();
    await btn(page, '回總覽，計時繼續').click();
    await tab(page, '設定');
    await shot('12-settings');
    await tab(page, '紀錄');
    await shot('13-log');
    await tab(page, '站點');
    await btn(page, '第三面', true).click();
    await shot('15-site');
    await tab(page, '物資');
    await shot('16-supply');
    await btn(page, '發布耗材需求到 LINE').click();
    await btn(page, '飲用水增加').click();
    await shot('17-demand');
    await ctx.close();
  });
}
