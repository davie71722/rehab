import { expect, test } from '@playwright/test';
import { add, agree, btn, card, count, fillFull, go, hold, key, makeReady, measure, no, noHScroll, quick, seedWorking, start, tab, Taps, tile } from './helpers';

const T0 = new Date('2026-09-10T10:00:00+08:00');

test('12 人梯次到站並完成快篩，不超過 60 次點擊', async ({ page }) => {
  await start(page);
  await seedWorking(page, '湖口', 12);
  await expect(count(page, 'IN')).toContainText('12');
  await tab(page, '進度');

  const t = new Taps(page);
  await t.tap('🚪 出火場');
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
  await tab(page, '進度');
  await expect(page.locator('[data-status=RESTING]')).toContainText('11');
  await expect(page.locator('[data-status=COOLING]')).toContainText('1');
});

test('有人倒下：1 秒內開始計時，之後再補是誰；重新整理後計時正確', async ({ page }) => {
  await start(page);
  await add(page, '湖口', 2);
  await makeReady(page, '湖口-01');
  await card(page, '湖口-01').getByRole('button', { name: '入室', exact: true }).click();
  await expect(count(page, 'IN')).toContainText('1');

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
  await page.getByLabel('量測方式').selectOption('耳溫');
  await tile(page, 0).click();
  await key(page, '385');
  await btn(page, '儲存紀錄').click();
  await expect(page.getByTestId('stop-advice')).toHaveText('耳溫不可作為停止依據');

  await btn(page, /記錄體溫與意識/).click();
  await btn(page, '正常', true).click();
  await page.getByLabel('量測方式').selectOption('肛溫');
  await tile(page, 0).click();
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
  await tab(page, '進度');
  await expect(card(page, '湖口-01')).toContainText('停止出勤');
  await card(page, '湖口-01').getByRole('button').first().click();
  await expect(page.getByText('曾熱急症，已送醫，本案不可再入室')).toBeVisible();
  await expect(page.locator('.main').getByRole('button', { name: /^量測|入室$|解除/ })).toHaveCount(0);
});

test('計時以時間戳計算：可入室 60 分鐘到期、司機免量測、作業逾時', async ({ page }) => {
  await page.clock.install({ time: T0 });
  await start(page);
  await add(page, '湖口', 2);
  await add(page, '新豐', 1, '司機／幫浦操作');
  await makeReady(page, '湖口-01');
  await makeReady(page, '湖口-02');
  await card(page, '湖口-02').getByRole('button', { name: '入室', exact: true }).click();
  await expect(count(page, 'GO')).toContainText('1');

  // 模擬鎖屏：時鐘跳走，期間 interval 不逐次觸發
  await page.clock.fastForward('31:00');
  await expect(page.locator('[data-kind=WORK_OVERTIME]')).toContainText('湖口-02');
  await btn(page, /警報靜音/).click();
  await expect(page.getByText(/已靜音/)).toBeVisible();
  await expect(page.locator('[data-kind=WORK_OVERTIME]')).toBeVisible();

  await page.clock.fastForward('30:00');
  await expect(count(page, 'GO')).toContainText('0');
  await expect(page.getByTestId('ready')).toHaveCount(0);
  await expect(page.locator('[data-kind=NON_ENTRY_OVERDUE]')).toHaveCount(0);
  await tab(page, '紀錄');
  await expect(page.getByText('湖口-01 可入室逾時，退回未評估')).toBeVisible();
  await tab(page, '進度');
  await expect(card(page, '新豐-01')).toContainText('不進火場免量測');
  await expect(card(page, '湖口-02')).toContainText('1:01:');
});

test('出火場後：休息未滿不能入室、漏填擋下、不符合暫緩並顯示原因、休息滿可入室', async ({ page }) => {
  await page.clock.install({ time: T0 });
  await start(page, ['化學']);
  await add(page, '湖口', 1);
  await makeReady(page, '湖口-01');
  await card(page, '湖口-01').getByRole('button', { name: '入室', exact: true }).click();
  await page.clock.fastForward('20:00');
  await tab(page, '進度');
  await btn(page, '🚪 出火場').click();
  await expect(page.getByText(/先除污/)).toBeVisible();
  await btn(page, /1 人到站/).click();
  await quick(page, '372');
  await expect(page.getByText('上一位 湖口-01：綠：休息補水')).toBeVisible();

  await tab(page, '進場');
  await expect(card(page, '湖口-01')).toHaveAttribute('data-gate', 'HOLD');
  await measure(page, '湖口-01');
  const verdict = page.getByTestId('verdict');
  await expect(verdict).toContainText('休息時間 0 分鐘（須 ≥ 30 分鐘）');
  await expect(go(page)).toBeDisabled();
  await page.clock.fastForward('16:00');
  await fillFull(page, { sbp: '128' });
  await tile(page, 3).click();
  await btn(page, '退格', true).click();
  await btn(page, '退格', true).click();
  await expect(verdict).toContainText('尚缺：血壓');
  await expect(go(page)).toBeDisabled();
  await btn(page, '返回').click();

  // 填到一半離開，回來還在
  await measure(page, '湖口-01');
  await expect(tile(page, 0)).toContainText('36.8');
  await tile(page, 1).click();
  await key(page, '120');
  await tile(page, 3).click();
  await key(page, '101');
  await expect(verdict).toContainText('心率 120（須 ≤ 100／分）');
  await expect(verdict).toContainText('血壓 128/101（須 收縮壓 100–160');
  await expect(go(page)).toBeDisabled();
  await expect(hold(page)).toContainText('10:56 重測');
  await hold(page).click();
  await expect(card(page, '湖口-01')).toContainText('心率 120');
  await page.clock.fastForward('15:00');

  await measure(page, '湖口-01');
  await fillFull(page);
  await expect(verdict).toHaveText('✓ 符合放行條件');
  await expect(page.locator('.page').getByText('安全')).toHaveCount(0);
  await go(page).click();
  await expect(card(page, '湖口-01')).toHaveAttribute('data-gate', 'GO');
});

test('三級判定：✓ ⏸ ✕，指揮官可改判得更嚴，可復原', async ({ page }) => {
  await start(page);
  await add(page, '湖口', 3);
  const open = async (c: string) => { await measure(page, c); await fillFull(page); };
  await open('湖口-01');
  await go(page).click();
  await open('湖口-02');
  await expect(page.getByTestId('verdict')).toHaveAttribute('data-gate', 'GO');
  await hold(page).click();
  await expect(card(page, '湖口-02')).toContainText('指揮官判定暫緩');
  await open('湖口-03');
  await no(page).click();
  await expect(card(page, '湖口-03')).toContainText('醫療評估');
  await expect(count(page, 'GO')).toContainText('1');
  await expect(count(page, 'HOLD')).toContainText('1');
  await expect(count(page, 'NO')).toContainText('1');
  await btn(page, '復原', true).click();
  await expect(card(page, '湖口-03')).toHaveAttribute('data-gate', 'NEW');
  await noHScroll(page, 'gate');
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
  await expect(card(page, '湖口-01').getByRole('button', { name: '入室', exact: true })).toHaveCount(0);
  await measure(page, '湖口-01');
  await tile(page, 0).click();
  await key(page, '385');
  await expect(go(page)).toBeDisabled();
  await expect(hold(page)).toBeDisabled();
  await no(page).click();
  await expect(card(page, '湖口-01')).toContainText('主動降溫');
});

test('解除熱急症：標示保留，先轉醫療評估', async ({ page }) => {
  await start(page);
  await add(page, '湖口', 1);
  await tab(page, '進度');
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
  await tab(page, '進度');
  await expect(card(page, '湖口-01')).toContainText('曾熱急症');
  await expect(card(page, '湖口-01')).toContainText('須滿 30 分');
});

test('更正與復原', async ({ page }) => {
  await start(page);
  await add(page, '湖口', 1);
  await makeReady(page, '湖口-01');
  await card(page, '湖口-01').getByRole('button', { name: '入室', exact: true }).click();
  await btn(page, '復原', true).click();
  await expect(card(page, '湖口-01')).toHaveAttribute('data-gate', 'GO');
  await card(page, '湖口-01').getByRole('button', { name: '入室', exact: true }).click();
  await tab(page, '進度');
  await card(page, '湖口-01').getByRole('button', { name: '到站' }).click();
  await quick(page, '384');
  await btn(page, '復原上一位').click();
  await quick(page, '384');
  await expect(page.getByText('橙：主動降溫')).toBeVisible();
  await tab(page, '進度');
  await card(page, '湖口-01').getByRole('button').first().click();
  await btn(page, '更正', true).first().click();
  await tile(page, 0).click();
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
  page.on('request', (r) => { if (!r.url().startsWith('http://localhost:4173') && !r.url().startsWith('data:') && !r.url().startsWith('https://wmts.nlsc.gov.tw/')) external.push(r.url()); });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await agree(context);
  await page.goto('/');
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload();
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await context.setOffline(true);

  await start(page);
  await add(page, '尖石', 1);
  await makeReady(page, '尖石-01');
  await card(page, '尖石-01').getByRole('button', { name: '入室', exact: true }).click();
  await tab(page, '進度');
  await expect(card(page, '尖石-01')).toContainText('作業中');
  await page.reload();
  await expect(card(page, '尖石-01')).toContainText('作業中');
  await page.close();

  const again = await context.newPage();
  await again.goto('/');
  await tab(again, '進度');
  await card(again, '尖石-01').getByRole('button', { name: '到站' }).click();
  await quick(again, '386');
  await tab(again, '進度');
  await card(again, '尖石-01').getByRole('button', { name: '重測', exact: true }).click();
  await quick(again, '370');
  await expect(card(again, '尖石-01')).toContainText('休息補水');
  await btn(again, '有人倒下').click();
  await expect(again.getByTestId('collapse-timer')).toBeVisible();
  expect(new URL(again.url()).search + new URL(again.url()).hash).toBe('');
  expect(external).toEqual([]);
  expect(errors).toEqual([]);
});

for (const [name, width, height, theme] of [['phone360', 360, 740, 'night'], ['phone360-day', 360, 740, 'day'], ['phone390-xl', 390, 844, 'xl'], ['tablet', 1180, 820, 'night']] as const) {
  test(`版面 ${name}：無橫向捲軸、按鈕夠大，並截圖`, async ({ browser }) => {
    const ctx = await browser.newContext({
      baseURL: 'http://localhost:4173', viewport: { width, height }, deviceScaleFactor: 2,
      locale: 'zh-TW', timezoneId: 'Asia/Taipei',
    });
    const page = await ctx.newPage();
    await page.clock.install({ time: T0 });
    const shot = async (n: string) => {
      await noHScroll(page, n);
      const small = await page.evaluate(() =>
        [...document.querySelectorAll('button, input')]
          // 主要按鈕 56 px；次要按鈕（.sm）與頂部列比照大傷後送小幫手
          .filter((b) => b.getClientRects().length && b.getBoundingClientRect().height < (b.closest('.topbar') || b.matches('.link, .leaflet-control a') ? 43.5 : b.matches('.sm, .pt-set *') ? 47.5 : 55.5))
          .map((b) => b.textContent));
      expect(small, n).toEqual([]);
      await page.screenshot({ path: `test-results/shots/${name}-${n}.png` });
    };
    await agree(page);
    if (theme === 'day') await page.addInitScript(() => localStorage.setItem('rehab.prefs', JSON.stringify({ theme: 'day', size: 'normal' })));
    if (theme === 'xl') await page.addInitScript(() => localStorage.setItem('rehab.prefs', JSON.stringify({ theme: 'night', size: 'xl' })));
    await page.goto('/');
    await expect(btn(page, '確認事件')).toBeVisible();
    await shot('01-event');
    await start(page, ['工廠']);
    await shot('02-gate-empty');
    await add(page, '湖口', 6);
    await add(page, '新工（工業）', 1, '司機／幫浦操作');
    for (const c of ['湖口-01', '湖口-02', '湖口-03', '湖口-04']) await makeReady(page, c);
    await measure(page, '湖口-05');
    await shot('03-measure');
    await fillFull(page, { hr: '118' });
    await shot('04-verdict');
    await hold(page).click();
    await page.clock.fastForward('00:11'); // 復原提示消失後
    await shot('05-gate');
    for (const c of ['湖口-02', '湖口-03', '湖口-04']) await card(page, c).getByRole('button', { name: '入室', exact: true }).click();
    await page.clock.fastForward('31:00');
    await tab(page, '進度');
    await card(page, '湖口-03').getByRole('button', { name: '到站' }).click();
    await shot('06-screen-mental');
    await btn(page, '正常', true).click();
    await key(page, '384');
    await shot('07-screen-temp');
    await btn(page, '下一步').click();
    await page.clock.fastForward('00:11');
    await expect(page.locator('.toast')).toHaveCount(0);
    await shot('08-screen-symptoms');
    await btn(page, /^以上皆無/).click();
    await tab(page, '進度');
    await card(page, '湖口-04').getByRole('button', { name: '到站' }).click();
    await quick(page, '370');
    await page.clock.fastForward('16:00');
    await tab(page, '進度');
    await shot('09-people');
    await tab(page, '進場');
    await page.getByTestId('ready').click();
    await shot('10-dispatch');
    await tab(page, '進場');
    await page.getByTestId('env').click();
    await key(page, '320');
    await btn(page, '濕度', true).click();
    await key(page, '70');
    await shot('11-env');
    await btn(page, '記錄', true).click();
    await tab(page, '進度');
    await card(page, '湖口-03').getByRole('button').first().click();
    await shot('12-person');
    await btn(page, '有人倒下').click();
    await page.clock.fastForward('12:00');
    await shot('13-emergency');
    await btn(page, '確認倒下的人是誰').click();
    await shot('14-identify');
    await btn(page, '返回').last().click();
    await btn(page, '收起，計時繼續').click();
    await tab(page, '站點物資');
    await shot('15-site');
    await tab(page, '耗材');
    await shot('16-supply');
    await btn(page, '發布耗材需求到 LINE').click();
    await btn(page, '飲用水增加').click();
    await shot('17-demand');
    await tab(page, '回報');
    await shot('18-report');
    await tab(page, '紀錄');
    await shot('19-log');
    await ctx.close();
  });
}
