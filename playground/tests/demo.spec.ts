import { expect, test } from '@playwright/test';
import { existsSync } from 'node:fs';

test('PagesデモはAPIなしで合成コンテンツを探索できる', async ({ page }) => {
  const apiRequests: string[] = []; const errors: string[] = [];
  page.on('request', (request) => { if (/\/api\//.test(request.url())) apiRequests.push(request.url()); });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/b-feed/');
  await expect(page.locator('#connection-status')).toContainText('PUBLIC · LOCAL SAMPLE');
  await expect(page.locator('#object-count')).toContainText('64 / 64');
  const localJapaneseFont = '/mnt/c/Windows/Fonts/YuGothR.ttc';
  if (existsSync(localJapaneseFont)) {
    await page.addStyleTag({ content: `body{font-family:'Trebuchet MS',Arial,'Yu Gothic',sans-serif!important}` });
    await page.evaluate(() => document.fonts.ready);
  }
  await page.waitForTimeout(500);
  await page.screenshot({ path: '../docs/images/b-feed-demo.png' });
  await expect(page.locator('#open-subscriptions')).toBeHidden();
  await page.evaluate(() => window.__BFEED__!.openMedia(1));
  const player = page.locator('.player[data-entry-id="2"]');
  await expect(player).toBeVisible();
  await expect(player.getByRole('heading')).toHaveText('壊れた風景');
  expect(apiRequests).toEqual([]); expect(errors).toEqual([]);
});
