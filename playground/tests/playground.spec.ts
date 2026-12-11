import { expect, test, type Page } from '@playwright/test';
import type { Harness } from '../src/main';
import type { FeedSubscription } from '../src/api';

declare global { interface Window { __BFEED__?: Harness } }

function makeEntry(index: number) {
  const kind = ['VIDEO', 'AUDIO', 'IMAGE', 'ARTICLE'][index % 4] as 'VIDEO' | 'AUDIO' | 'IMAGE' | 'ARTICLE';
  const mime = kind === 'VIDEO' ? 'video/mp4' : kind === 'AUDIO' ? 'audio/mpeg' : '';
  return {
    id: String(index + 1), title: `文化作品 ${index + 1}`, url: kind === 'VIDEO' ? 'https://youtu.be/abcdefghijk' : `https://example.org/works/${index + 1}`,
    summary: `合成データ ${index + 1}`, publishedAt: '2026-12-01T12:00:00Z',
    status: 'unread' as const, starred: false, tags: ['test'], feedId: 1, feedTitle: 'Example Feed', feedUrl: 'https://example.org/feed.xml',
    channelId: index % 2 ? 2 : 1, channelTitle: index % 2 ? '音楽' : '美術', kind,
    enclosures: mime ? [{ url: kind === 'VIDEO' ? 'https://cdn.example.org/sample.mp4' : 'https://cdn.example.org/sample.mp3', mime_type: mime }] : [],
    thumbnail: null,
  };
}

async function stubApi(page: Page) {
  let lastCategory = '';
  let lastFeed = '';
  let randomFeed = '';
  let lastSearch = '';
  let latest: ReturnType<typeof makeEntry> | undefined;
  let subscriptions: FeedSubscription[] = [
    { id: 1, title: 'Example Feed', feedUrl: 'https://example.org/feed.xml', siteUrl: 'https://example.org/', disabled: false, category: null },
    { id: 2, title: 'Other Feed', feedUrl: 'https://other.example.org/feed.xml', siteUrl: 'https://other.example.org/', disabled: false, category: null },
  ];
  await page.route('**/api/**', async (route) => {
    const request = route.request(); const url = new URL(request.url()); const path = url.pathname;
    if (path === '/api/status') return route.fulfill({ json: { connected: true, username: 'test' } });
    if (path === '/api/channels') return route.fulfill({ json: { channels: [{ id: 1, title: '美術', count: 80 }, { id: 2, title: '音楽', count: 60 }] } });
    if (path === '/api/entries' && request.method() === 'GET') {
      lastCategory = url.searchParams.get('category_id') || ''; lastFeed = url.searchParams.get('feed_id') || ''; lastSearch = url.searchParams.get('search') || '';
      const offset = Number(url.searchParams.get('offset') || 0); const limit = Number(url.searchParams.get('limit') || 80);
      const rows = Array.from({ length: 600 }, (_, index) => makeEntry(index));
      if (latest) rows.unshift(latest);
      const selected = rows.slice(offset, offset + limit);
      return route.fulfill({ json: { items: selected, total: rows.length, offset, limit, hasMore: offset + selected.length < rows.length } });
    }
    if (path === '/api/random') { randomFeed = url.searchParams.get('feed_id') || ''; return route.fulfill({ json: makeEntry(536) }); }
    if (path.endsWith('/read')) return route.fulfill({ json: { ok: true } });
    if (request.method() === 'PATCH' && path.match(/^\/api\/entries\/\d+$/)) return route.fulfill({ json: { ok: true } });
    if (path === '/api/refresh' || path.match(/^\/api\/feeds\/\d+\/refresh$/)) return route.fulfill({ json: { ok: true } });
    if (path === '/api/discover' && request.method() === 'POST') return route.fulfill({ json: { feeds: [{ url: 'https://new.example.org/feed.xml', title: 'Added Feed' }] } });
    if (path === '/api/discord/analyze') return route.fulfill({ json: { messageCount: 1, interestTerms: ['美術', 'animation'], sourceChannels: [{ name: '作品', count: 1 }], candidates: [{ url: 'https://example.org/', host: 'example.org', hits: 2, channel: '美術' }] } });
    if (path === '/api/discover/batch') {
      const body = request.postDataJSON() as { urls: string[] };
      return route.fulfill({ json: { results: body.urls.map((sourceUrl) => ({ sourceUrl, feeds: [{ url: 'https://example.org/feed.xml', title: 'Example Feed' }], error: null })) } });
    }
    if (path === '/api/feeds/bulk') return route.fulfill({ json: { added: 1, results: [{ status: 'added' }] } });
    if (path === '/api/feeds' && request.method() === 'GET') return route.fulfill({ json: subscriptions });
    if (path === '/api/feeds' && request.method() === 'POST') {
      const body = request.postDataJSON() as { url: string; category_id?: number };
      const added = { id: 2, title: 'Added Feed', feedUrl: body.url, siteUrl: 'https://added.example.org/', disabled: false, category: null };
      subscriptions = [...subscriptions, added]; return route.fulfill({ json: added });
    }
    if (path.match(/^\/api\/feeds\/\d+\/disabled$/) && request.method() === 'PUT') {
      const id = Number(path.split('/')[3]); const body = request.postDataJSON() as { disabled: boolean };
      subscriptions = subscriptions.map((feed) => feed.id === id ? { ...feed, disabled: body.disabled } : feed);
      return route.fulfill({ json: subscriptions.find((feed) => feed.id === id) });
    }
    if (path.match(/^\/api\/feeds\/\d+\/category$/) && request.method() === 'PUT') {
      const id = Number(path.split('/')[3]); const body = request.postDataJSON() as { category_id: number };
      const category = [{ id: 1, title: '美術' }, { id: 2, title: '音楽' }].find((item) => item.id === body.category_id) || null;
      subscriptions = subscriptions.map((feed) => feed.id === id ? { ...feed, category } : feed);
      return route.fulfill({ json: subscriptions.find((feed) => feed.id === id) });
    }
    if (path === '/api/categories' && request.method() === 'GET') return route.fulfill({ json: { channels: [{ id: 1, title: '美術', count: 80 }, { id: 2, title: '音楽', count: 60 }] } });
    if (path === '/api/categories' && request.method() === 'POST') return route.fulfill({ json: { id: 3, title: '新チャンネル' } });
    if (path === '/api/opml' && request.method() === 'POST') return route.fulfill({ json: { message: 'ok', created: 1 } });
    if (path === '/api/entries/540/thumbnail') return route.fulfill({ status: 404 });
    return route.fulfill({ status: 404, json: { detail: 'not mocked' } });
  });
  return { category: () => lastCategory, feed: () => lastFeed, randomFeed: () => randomFeed,
    search: () => lastSearch, publish: () => { latest = makeEntry(600); } };
}

test('Minifluxの新着を追加しても、カメラと開いた窓を保持する', async ({ page }) => {
  const api = await stubApi(page);
  await page.clock.install();
  await page.goto('/');
  await expect(page.locator('#object-count')).toContainText('100 / 600');
  await page.evaluate(() => window.__BFEED__!.openMedia(3));
  await expect(page.locator('.player[data-entry-id="4"]')).toBeVisible();
  const before = await page.evaluate(() => window.__BFEED__!.getOrbitState().cameraZ);
  api.publish();
  await page.clock.fastForward(61000);
  await expect(page.locator('#object-count')).toContainText('100 / 601');
  await expect(page.locator('.player[data-entry-id="4"]')).toBeVisible();
  expect(await page.evaluate(() => ({
    first: window.__BFEED__!.getItems()[0].id,
    selected: window.__BFEED__!.getSelectedIds(),
    camera: window.__BFEED__!.getOrbitState().cameraZ,
  }))).toEqual({ first: '601', selected: ['4'], camera: before });
});

test('100件と500件を3D描画し、起動時間とFPSを記録する', async ({ page }) => {
  await stubApi(page);
  const errors: string[] = []; page.on('pageerror', (error) => errors.push(error.message));
  const results: Array<{ count: number; [key: string]: unknown }> = [];
  const cdp = await page.context().newCDPSession(page); await cdp.send('Performance.enable');
  const metric = (list: { name: string; value: number }[], name: string) => list.find((entry) => entry.name === name)?.value || 0;
  const measureWindow = async () => {
    const cpuBefore = await cdp.send('Performance.getMetrics');
    const measured = await page.evaluate(async () => {
      const harness = window.__BFEED__!; const start = performance.now(); const startFrames = harness.getFrameCount(); let last = start; const intervals: number[] = [];
      await new Promise<void>((resolve) => { const tick = (time: number) => { intervals.push(time - last); last = time; if (time - start < 1200) requestAnimationFrame(tick); else resolve(); }; requestAnimationFrame(tick); });
      const elapsed = performance.now() - start; const appFrames = harness.getFrameCount() - startFrames;
      intervals.splice(0, 2); intervals.sort((a, b) => a - b);
      const canvas = document.querySelector<HTMLCanvasElement>('canvas[aria-label="Animated orbital thumbnails"]')!;
      const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
      const debug = gl?.getExtension('WEBGL_debug_renderer_info');
      const renderer = debug && gl ? String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)) : 'unknown';
      const memory = performance as Performance & { memory?: { usedJSHeapSize: number } };
      return { renderer, count: harness.getItems().length, appFps: Math.round(appFrames * 1000 / elapsed), appFrameStats: harness.getFrameStats(), browserRafP95Ms: Math.round((intervals[Math.floor(intervals.length * .95)] || 0) * 100) / 100, drawCalls: harness.getDrawCalls(), gpuGeometries: harness.getRendererMemory(), jsHeapBytes: memory.memory?.usedJSHeapSize || null };
    });
    const cpuAfter = await cdp.send('Performance.getMetrics');
    return {
      ...measured,
      scriptCpuMs: Math.round((metric(cpuAfter.metrics, 'ScriptDuration') - metric(cpuBefore.metrics, 'ScriptDuration')) * 1000),
      taskCpuMs: Math.round((metric(cpuAfter.metrics, 'TaskDuration') - metric(cpuBefore.metrics, 'TaskDuration')) * 1000),
      heapBytes: metric(cpuAfter.metrics, 'JSHeapUsedSize'),
    };
  };
  for (const count of [100, 500]) {
    const started = performance.now(); await page.goto('/?count=' + count);
    await expect(page.locator('canvas[aria-label="Animated orbital thumbnails"]')).toBeVisible();
    await expect(page.locator('#connection-status')).toContainText('test');
    await expect(page.locator('#object-count')).toContainText(String(count));
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const startupMs = Math.round(performance.now() - started);
    const firstWindow = await measureWindow();
    await page.waitForTimeout(1000);
    const warmedWindow = await measureWindow();
    results.push({ startupMs, count, firstWindow, warmedWindow });
  }
  console.log('B-FEED_RSS_PERF', JSON.stringify(results));
  expect(results.map((result) => result.count)).toEqual([100, 500]); expect(errors).toEqual([]);
});

test('チャンネル・検索・ランダム探索とメディア表示を操作できる', async ({ page }) => {
  const requests = await stubApi(page); await page.goto('/');
  await expect(page.locator('#object-count')).toContainText('100');
  await page.getByRole('button', { name: '音楽' }).click(); await expect.poll(requests.category).toBe('2');
  await page.getByRole('combobox', { name: '購読先' }).selectOption('1'); await expect.poll(requests.feed).toBe('1');
  await page.locator('#search').fill('animation'); await page.locator('#search').press('Enter'); await expect.poll(requests.search).toBe('animation');
  await page.getByRole('button', { name: /ランダム探索/ }).click(); await expect(page.locator('#focus-title')).toHaveText('文化作品 537'); await expect.poll(requests.randomFeed).toBe('1');
  const video = await page.evaluate(() => ({ index: window.__BFEED__!.getItems().findIndex((item) => item.kind === 'VIDEO'), id: window.__BFEED__!.getItems().find((item) => item.kind === 'VIDEO')!.id }));
  await page.evaluate((index) => window.__BFEED__!.openMedia(index), video.index);
  let player = page.locator(`.player[data-entry-id="${video.id}"]`);
  await expect(player).toBeVisible(); await expect(player.locator('video')).toBeVisible();
  await player.getByRole('button', { name: /を閉じる/ }).click(); await expect(player).toHaveCount(0);
  await page.evaluate((index) => { window.__BFEED__!.getItems()[index].enclosures = []; window.__BFEED__!.openMedia(index); }, video.index);
  player = page.locator(`.player[data-entry-id="${video.id}"]`);
  await expect(player.locator('iframe')).toBeVisible();
  await player.getByRole('button', { name: /を閉じる/ }).click(); await expect(player).toHaveCount(0);
  const mediaIndices = await page.evaluate(() => ({ audio: window.__BFEED__!.getItems().findIndex((item) => item.kind === 'AUDIO'), image: window.__BFEED__!.getItems().findIndex((item) => item.kind === 'IMAGE') }));
  await page.evaluate((index) => window.__BFEED__!.openMedia(index), mediaIndices.audio); await expect(page.locator('.player audio')).toBeVisible();
  await page.locator('.player').last().getByRole('button', { name: /を閉じる/ }).click();
  await page.evaluate((index) => window.__BFEED__!.openMedia(index), mediaIndices.image); await expect(page.locator('.player img')).toBeVisible();
});

test('追加読み込みで表示枠を広げ、500件後も次の蓄積記事へ進める', async ({ page }) => {
  await stubApi(page); await page.goto('/');
  await expect(page.locator('#object-count')).toContainText('100 / 600');
  for (const count of [200, 300, 400, 500, 500]) {
    await page.getByRole('button', { name: /さらに読み込む/ }).click();
    await expect(page.locator('#object-count')).toContainText(`${count} / 600`);
    await page.waitForTimeout(520);
  }
  await expect.poll(() => page.evaluate(() => window.__BFEED__!.getItems()[0].id)).toBe('101');
});

test('キャンバスのホイールで拡大縮小し、表示数は変えない', async ({ page }) => {
  await stubApi(page); await page.goto('/'); await expect(page.locator('#object-count')).toContainText('100 / 600');
  const before = await page.evaluate(() => window.__BFEED__!.settings.cameraDistance);
  const bounds = await page.locator('#scene canvas').boundingBox(); expect(bounds).not.toBeNull();
  await page.mouse.move(bounds!.x + bounds!.width * .35, bounds!.y + bounds!.height * .7);
  await page.mouse.wheel(0, 120);
  await expect.poll(() => page.evaluate(() => window.__BFEED__!.settings.cameraDistance)).toBeGreaterThan(before);
  const zoomedOut = await page.evaluate(() => window.__BFEED__!.settings.cameraDistance);
  await page.mouse.wheel(0, -120);
  await expect.poll(() => page.evaluate(() => window.__BFEED__!.settings.cameraDistance)).toBeLessThan(zoomedOut);
  expect(await page.evaluate(() => window.__BFEED__!.settings.count)).toBe(100);
  await expect(page.locator('#object-count')).toContainText('100 / 600');
});

test('Discord候補をローカル分析し、Minifluxで検証後に一括登録する', async ({ page }) => {
  await stubApi(page); await page.goto('/');
  await page.getByRole('button', { name: /購読先を発掘/ }).click();
  await page.locator('#discord-file').setInputFiles({ name: 'discord.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ messages: [{ id: '1', timestamp: '2026-12-01T00:00:00Z', content: 'https://example.org/作品' }] })) });
  await page.getByRole('button', { name: '端末内で関心分析' }).click(); await expect(page.locator('#discovery-status')).toContainText('リンク 1件');
  await page.getByRole('button', { name: '購読先を検証' }).click(); await expect(page.locator('#source-list')).toContainText('Example Feed');
  await page.getByRole('button', { name: '選択したフィードを一括登録' }).click(); await expect(page.locator('#discovery-status')).toContainText('1件を登録');
});

test('RSS購読を画面から追加・停止・再開できる', async ({ page }) => {
  await stubApi(page); await page.goto('/');
  await page.getByRole('button', { name: /購読管理/ }).click();
  await expect(page.locator('#subscription-list')).toContainText('Example Feed');
  await page.locator('#subscription-url').fill('https://added.example.org/feed.xml');
  await page.locator('#subscription-form button[type=submit]').click();
  await expect(page.locator('#subscription-list')).toContainText('Added Feed');
  await page.getByRole('combobox', { name: 'チャンネル: Example Feed' }).selectOption('2');
  await expect(page.locator('#subscription-list')).toContainText('音楽');
  await page.getByRole('button', { name: '購読停止: Example Feed' }).click();
  await expect(page.locator('#subscription-list')).toContainText('停止中');
  await page.getByRole('button', { name: '再開: Example Feed' }).click();
  await expect(page.locator('#subscription-list').locator('.subscription-row').first()).toContainText('巡回中');
});

test('横ドラッグは軌道群だけを一軸回転し、誤クリックせず慣性を残す', async ({ page }) => {
  await stubApi(page); await page.goto('/'); await expect(page.locator('#object-count')).toContainText('100');
  const point = await page.evaluate(() => {
    const harness = window.__BFEED__!; const focus = document.querySelector('#focus-card')!.getBoundingClientRect();
    for (let index = 0; index < harness.getItems().length; index++) {
      const candidate = harness.getItemScreenPoint(index); if (candidate && !(candidate.x >= focus.left && candidate.x <= focus.right && candidate.y >= focus.top && candidate.y <= focus.bottom)) return candidate;
    }
    return null;
  });
  expect(point).not.toBeNull();
  const cameraBefore = await page.evaluate(() => window.__BFEED__!.getOrbitState());
  await page.mouse.move(point!.x, point!.y); await page.mouse.down(); await page.mouse.move(point!.x + 90, point!.y, { steps: 5 }); await page.mouse.up();
  await page.waitForTimeout(100); await expect(page.locator('.player')).toHaveCount(0);
  const after = await page.evaluate(() => window.__BFEED__!.getOrbitState());
  expect(after.y).not.toBeCloseTo(cameraBefore.y, 3); expect(after.x).toBe(0); expect(after.cameraX).toBe(cameraBefore.cameraX); expect(after.cameraY).toBe(cameraBefore.cameraY); expect(after.cameraZ).toBe(cameraBefore.cameraZ);
  const clickPoint = await page.evaluate(() => window.__BFEED__!.getItemScreenPoint(0)); expect(clickPoint).not.toBeNull();
  const started = performance.now(); await page.mouse.click(clickPoint!.x, clickPoint!.y); await expect(page.locator('.player')).toHaveCount(1);
  expect(performance.now() - started).toBeLessThan(300);
});

test('非表示時は描画フレームが止まり、表示復帰後に再開する', async ({ page }) => {
  await stubApi(page); await page.goto('/'); await page.waitForTimeout(100);
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, value: true }); document.dispatchEvent(new Event('visibilitychange')); });
  const stoppedAt = await page.evaluate(() => window.__BFEED__!.getFrameCount()); await page.waitForTimeout(180);
  expect(await page.evaluate(() => window.__BFEED__!.getFrameCount())).toBe(stoppedAt);
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, value: false }); document.dispatchEvent(new Event('visibilitychange')); });
  await expect.poll(() => page.evaluate(() => window.__BFEED__!.getFrameCount())).toBeGreaterThan(stoppedAt);
});

test('狭い画面の設定パネルがトップバー下にあり、内部スクロールで全項目へ届く', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 520 }); await stubApi(page); await page.goto('/');
  await page.getByRole('button', { name: 'ORBIT CONTROLS' }).click();
  const bounds = await page.evaluate(() => ({ header: document.querySelector('.masthead')!.getBoundingClientRect(), panel: document.querySelector('#controls')!.getBoundingClientRect(), scroll: document.querySelector('#controls .tp-rotv')! }));
  expect(bounds.panel.top).toBeGreaterThanOrEqual(bounds.header.bottom);
  const scrollState = await page.evaluate(() => { const panel = document.querySelector<HTMLElement>('#controls .tp-rotv')!; const result = { max: panel.scrollHeight - panel.clientHeight }; panel.scrollTop = panel.scrollHeight; return result; });
  expect(scrollState.max).toBeGreaterThan(0);
  await expect(page.getByRole('button', { name: /初期値に戻す/ })).toBeVisible();
});
