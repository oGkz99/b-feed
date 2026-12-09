// Windows版Chromium系ブラウザの実GPUを合成フィードで測る。ユーザープロファイルとRSSデータは使わない。
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require(process.env.BFEED_PLAYWRIGHT_PACKAGE || '@playwright/test');

async function main() {
  const browser = await chromium.connectOverCDP(process.env.BFEED_CDP_URL || 'http://127.0.0.1:9224', { timeout: 10000 });
  const context = browser.contexts()[0]; const cdp = await browser.newBrowserCDPSession();
  const page = context.pages()[0] || await context.newPage(); const results = [];
  await page.route('**/api/**', async (route) => {
    const request = route.request(); const url = new URL(request.url()); const path = url.pathname;
    if (path.endsWith('/status')) return route.fulfill({ json: { connected: true, username: 'Synthetic' } });
    if (path.endsWith('/channels')) return route.fulfill({ json: { channels: [] } });
    if (path.endsWith('/entries') && request.method() === 'GET') {
      const offset = Number(url.searchParams.get('offset') || 0); const limit = Number(url.searchParams.get('limit') || 80);
      const items = Array.from({ length: Math.min(limit, 500 - offset) }, (_, index) => ({
        id: String(offset + index + 1), title: `Synthetic ${offset + index + 1}`, url: `https://example.invalid/${offset + index}`,
        summary: 'Synthetic fixture', publishedAt: '2026-01-01', status: 'unread', starred: false, tags: [],
        feedId: 1, feedTitle: 'Synthetic', channelId: 1, channelTitle: 'Synthetic',
        kind: ['ARTICLE', 'IMAGE', 'VIDEO', 'AUDIO'][(offset + index) % 4], enclosures: [], thumbnail: `/img/${offset + index}`,
      }));
      return route.fulfill({ json: { offset, limit, items, total: 500, hasMore: offset + items.length < 500 } });
    }
    if (request.method() === 'PATCH' || path.endsWith('/read')) return route.fulfill({ json: { ok: true } });
    return route.fulfill({ status: 404, json: { detail: 'Synthetic endpoint' } });
  });
  await page.route('**/img/**', async (route) => {
    await delay(10);
    return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="120"><rect width="160" height="120" fill="#7183bb"/></svg>' });
  });
  await page.setViewportSize({ width: 1280, height: 720 });
  for (const count of [100, 500]) {
    await page.goto(`${process.env.BFEED_URL || 'http://127.0.0.1:5173'}/?count=${count}`);
    await page.bringToFront();
    await page.waitForFunction(() => document.hasFocus(), null, { timeout: 10000 });
    await page.waitForFunction((expected) => window.__BFEED__?.getItems().length === expected, count, { timeout: 20000 });
    await delay(1000);
    for (const fps of [30, 15]) {
      await page.evaluate((value) => { window.__BFEED__.settings.fpsCap = value; window.dispatchEvent(new Event('focus')); }, fps);
      const before = await cdp.send('SystemInfo.getProcessInfo'); const frames = await page.evaluate(() => window.__BFEED__.getFrameCount());
      await delay(2000);
      const frameCount = await page.evaluate(() => window.__BFEED__.getFrameCount()); const after = await cdp.send('SystemInfo.getProcessInfo'); const cpu = {};
      const frameStats = await page.evaluate(() => window.__BFEED__.getFrameStats());
      for (const process of after.processInfo) {
        const previous = before.processInfo.find((row) => row.id === process.id);
        if (previous) cpu[process.type] = Math.round((process.cpuTime - previous.cpuTime) / 2.05 * 100);
      }
      const renderer = await page.evaluate(() => {
        const gl = document.querySelector('#scene canvas').getContext('webgl2');
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
      });
      const focus = await page.evaluate(() => ({ focused: document.hasFocus(), hidden: document.hidden }));
      results.push({ count, fpsCap: fps, appFps: +((frameCount - frames) / 2.05).toFixed(1), frameStats, ...focus, cpu, renderer });
    }
  }
  console.log(JSON.stringify({ browser: browser.version(), viewport: [1280, 720], results }, null, 2));
  await browser.close();
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
