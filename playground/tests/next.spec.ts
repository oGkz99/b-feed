import { expect, test } from '@playwright/test';
import type { Harness } from '../src/main';

declare global { interface Window { __BFEED__?: Harness } }

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/b-feed/');
  await expect(page.locator('#object-count')).toContainText('64 / 64');
});

test('ドラッグ後も記事面は同じ向きを保ち、カメラは固定される', async ({ page }) => {
  const before = await page.evaluate(() => ({ state: window.__BFEED__!.getOrbitState(), pose: window.__BFEED__!.getCardWorldQuaternion(0) }));
  const scene = await page.locator('#scene canvas').boundingBox();
  if (!scene) throw new Error('探索キャンバスが見つかりません');
  await page.mouse.move(scene.x + 90, scene.y + 170); await page.mouse.down();
  await page.mouse.move(scene.x + 210, scene.y + 170, { steps: 6 }); await page.mouse.up();
  await page.waitForTimeout(160);
  const after = await page.evaluate(() => ({ state: window.__BFEED__!.getOrbitState(), pose: window.__BFEED__!.getCardWorldQuaternion(0) }));
  expect(after.state.y).not.toBeCloseTo(before.state.y, 3);
  expect(after.state.x).toBe(0);
  expect(after.state.cameraX).toBe(before.state.cameraX);
  expect(after.state.cameraY).toBe(before.state.cameraY);
  expect(after.state.cameraZ).toBe(before.state.cameraZ);
  expect(after.pose).toEqual(before.pose);
});

test('表示形状の外接矩形でも選択できる', async ({ page }) => {
  const target = await page.evaluate(() => {
    const harness = window.__BFEED__!; const items = harness.getItems();
    for (let index = 0; index < items.length; index++) {
      if (items[index].kind !== 'AUDIO') continue;
      const bounds = harness.getItemBounds(index); if (!bounds) continue;
      const x = bounds.right - 2; const y = bounds.top + 2;
      if (x < 10 || y < 80 || x > innerWidth - 10 || y > innerHeight - 10) continue;
      const conflicts = items.some((_, other) => {
        if (other === index) return false;
        const b = harness.getItemBounds(other); if (!b) return false;
        const width = Math.max(44, b.right - b.left + 12); const height = Math.max(44, b.bottom - b.top + 12);
        return Math.abs(x - (b.left + b.right) / 2) <= width / 2 && Math.abs(y - (b.top + b.bottom) / 2) <= height / 2;
      });
      if (!conflicts) return { index, id: items[index].id, x, y };
    }
    return null;
  });
  expect(target).not.toBeNull();
  await page.mouse.click(target!.x, target!.y);
  await expect(page.locator(`.player[data-entry-id="${target!.id}"]`)).toBeVisible();
});

test('三つの詳細窓を並べ、前面化・移動・個別終了と選択表示を保つ', async ({ page }) => {
  const open = (index: number) => page.evaluate((value) => window.__BFEED__!.openMedia(value), index);
  await open(3); await open(7); await open(11);
  const windows = page.locator('.player[role="dialog"]'); await expect(windows).toHaveCount(3);
  const rects = await windows.evaluateAll((panels) => panels.map((panel) => {
    const { left, top, right, bottom } = panel.getBoundingClientRect(); return { left, top, right, bottom };
  }));
  for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
    const separated = rects[i].right <= rects[j].left + 1 || rects[j].right <= rects[i].left + 1 || rects[i].bottom <= rects[j].top + 1 || rects[j].bottom <= rects[i].top + 1;
    expect(separated).toBe(true);
  }
  const ids = await page.evaluate(() => window.__BFEED__!.getItems().filter((_, index) => [3, 7, 11].includes(index)).map((item) => item.id));
  expect((await page.evaluate(() => window.__BFEED__!.getSelectedIds())).sort()).toEqual([...ids].sort());

  const first = page.locator(`.player[data-entry-id="${ids[0]}"]`);
  const second = page.locator(`.player[data-entry-id="${ids[1]}"]`);
  expect(await page.evaluate((id) => { const h = window.__BFEED__!; return h.getSelectionFlag(h.getItems().findIndex((item) => item.id === id)); }, ids[0])).toBe(1);
  const oldZ = Number(await second.evaluate((panel) => getComputedStyle(panel).zIndex));
  await open(7);
  expect(Number(await second.evaluate((panel) => getComputedStyle(panel).zIndex))).toBeGreaterThan(oldZ);
  const heading = first.locator('.player-drag-handle'); const start = await heading.boundingBox();
  if (!start) throw new Error('タイトルバーが見つかりません');
  await page.mouse.move(start.x + 30, start.y + 20); await page.mouse.down();
  await page.mouse.move(start.x + 90, start.y + 55, { steps: 5 }); await page.mouse.up();
  await expect.poll(async () => (await first.boundingBox())!.x).toBeGreaterThan(start.x + 30);
  await first.getByRole('button', { name: /を閉じる/ }).click(); await expect(first).toHaveCount(0);
  await expect(windows).toHaveCount(2);
  expect(await page.evaluate((id) => { const h = window.__BFEED__!; return h.getSelectionFlag(h.getItems().findIndex((item) => item.id === id)); }, ids[0])).toBe(0);
  expect(await page.evaluate(() => window.__BFEED__!.getSelectedIds())).toEqual(expect.arrayContaining(ids.slice(1)));
  expect(await page.evaluate(() => window.__BFEED__!.getSelectedIds())).not.toContain(ids[0]);
});

test('ホイールズームは描画画像を拡大し、表示内容と選択を保つ', async ({ page }) => {
  await page.evaluate(() => {
    const settings = window.__BFEED__!.settings;
    settings.speed = 0; settings.float = 0; settings.mouseTilt = 0;
    window.dispatchEvent(new Event('focus'));
  });
  await page.waitForTimeout(500);
  const canvas = page.locator('#scene canvas');
  const wheelPoint = await page.evaluate(() => {
    const harness = window.__BFEED__!; const canvasElement = document.querySelector('#scene canvas')!; const canvasRect = canvasElement.getBoundingClientRect();
    const focus = document.querySelector('#focus-card')!.getBoundingClientRect(); const controls = document.querySelector('#controls')!.getBoundingClientRect();
    for (let y = canvasRect.top + 36; y < canvasRect.bottom - 36; y += 32) for (let x = canvasRect.left + 24; x < canvasRect.right - 24; x += 32) {
      if (document.elementFromPoint(x, y) !== canvasElement) continue;
      if ((x >= focus.left && x <= focus.right && y >= focus.top && y <= focus.bottom) || (x >= controls.left && x <= controls.right && y >= controls.top && y <= controls.bottom)) continue;
      const occupied = harness.getItems().some((_, index) => {
        const b = harness.getItemBounds(index); if (!b) return false;
        const halfWidth = Math.max(44, b.right - b.left + 12) / 2; const halfHeight = Math.max(44, b.bottom - b.top + 12) / 2;
        return Math.abs(x - (b.left + b.right) / 2) <= halfWidth && Math.abs(y - (b.top + b.bottom) / 2) <= halfHeight;
      });
      if (!occupied) return { x, y };
    }
    return null;
  });
  expect(wheelPoint).not.toBeNull();
  await page.mouse.move(wheelPoint!.x, wheelPoint!.y); await page.waitForTimeout(100);
  const beforeImage = await canvas.screenshot();
  const before = await page.evaluate(() => ({ distance: window.__BFEED__!.settings.cameraDistance, z: window.__BFEED__!.getOrbitState().cameraZ, items: window.__BFEED__!.getItems().map((item) => [item.id, item.phase, item.orbit, item.height, item.spin]), count: window.__BFEED__!.settings.count }));
  await page.mouse.wheel(0, -120);
  await expect.poll(() => page.evaluate(() => window.__BFEED__!.settings.cameraDistance)).toBeLessThan(before.distance);
  await expect.poll(() => page.evaluate(() => window.__BFEED__!.getOrbitState().cameraZ)).toBeLessThan(before.z);
  await page.waitForTimeout(300);
  const afterImage = await canvas.screenshot();
  expect(Buffer.compare(beforeImage, afterImage)).not.toBe(0);
  const after = await page.evaluate(() => ({ items: window.__BFEED__!.getItems().map((item) => [item.id, item.phase, item.orbit, item.height, item.spin]), count: window.__BFEED__!.settings.count }));
  expect(after.items).toEqual(before.items); expect(after.count).toBe(before.count);
  const inwardZ = await page.evaluate(() => window.__BFEED__!.getOrbitState().cameraZ);
  await page.locator('#scene canvas').dispatchEvent('wheel', { deltaY: 120, deltaMode: 0 });
  await expect.poll(() => page.evaluate(() => window.__BFEED__!.getOrbitState().cameraZ)).toBeGreaterThan(inwardZ);

  await page.locator('#scene canvas').dispatchEvent('wheel', { deltaY: -480, deltaMode: 0 });
  await expect.poll(() => page.evaluate(() => window.__BFEED__!.settings.cameraDistance)).toBeGreaterThanOrEqual(6);
  for (let i = 0; i < 10; i++) await page.locator('#scene canvas').dispatchEvent('wheel', { deltaY: -480, deltaMode: 0 });
  await expect.poll(() => page.evaluate(() => window.__BFEED__!.settings.cameraDistance)).toBe(6);
  for (let i = 0; i < 20; i++) await page.locator('#scene canvas').dispatchEvent('wheel', { deltaY: 480, deltaMode: 0 });
  await expect.poll(() => page.evaluate(() => window.__BFEED__!.settings.cameraDistance)).toBe(80);
});

test('選択輪郭は実際の描画に現れ、別の窓・ズーム・軌道再構築後も残る', async ({ page }) => {
  await page.evaluate(() => {
    const settings = window.__BFEED__!.settings;
    settings.speed = 0; settings.float = 0; settings.mouseTilt = 0;
    window.dispatchEvent(new Event('focus'));
  });
  await page.waitForTimeout(500);
  const canvas = page.locator('#scene canvas');
  const selectedIndex = await page.evaluate(() => {
    const harness = window.__BFEED__!; const focus = document.querySelector('#focus-card')!.getBoundingClientRect(); const controls = document.querySelector('#controls')!.getBoundingClientRect();
    return harness.getItems().findIndex((_, index) => {
      const bounds = harness.getItemBounds(index); if (!bounds) return false;
      const centerX = (bounds.left + bounds.right) / 2; const centerY = (bounds.top + bounds.bottom) / 2;
      return centerX >= 0 && centerX <= innerWidth && centerY >= 80 && centerY <= innerHeight - 30 &&
        !(centerX >= focus.left && centerX <= focus.right && centerY >= focus.top && centerY <= focus.bottom) &&
        !(centerX >= controls.left && centerX <= controls.right && centerY >= controls.top && centerY <= controls.bottom);
    });
  });
  expect(selectedIndex).toBeGreaterThanOrEqual(0);
  await page.locator('#focus-card').evaluate((card) => { (card as HTMLElement).style.visibility = 'hidden'; });
  const plain = await canvas.screenshot();
  await page.evaluate((index) => window.__BFEED__!.openMedia(index), selectedIndex);
  await expect.poll(() => page.evaluate((index) => window.__BFEED__!.getSelectionFlag(index), selectedIndex)).toBe(1);
  await page.locator('#focus-card').evaluate((card) => { (card as HTMLElement).style.visibility = 'hidden'; });
  await page.locator('.player').evaluate((panel) => { (panel as HTMLElement).style.visibility = 'hidden'; });
  await page.waitForTimeout(100);
  const outlined = await canvas.screenshot();
  expect(Buffer.compare(plain, outlined)).not.toBe(0);
  await page.locator('#focus-card').evaluate((card) => { (card as HTMLElement).style.visibility = ''; });
  await page.locator('.player').evaluate((panel) => { (panel as HTMLElement).style.visibility = ''; });
  const additionalIndices = await page.evaluate((index) => [(index + 1) % window.__BFEED__!.getItems().length, (index + 2) % window.__BFEED__!.getItems().length], selectedIndex);
  await page.evaluate((indices) => indices.forEach((index) => window.__BFEED__!.openMedia(index)), additionalIndices);
  await page.locator('#scene canvas').dispatchEvent('wheel', { deltaY: 120, deltaMode: 0 });
  await page.locator('#shuffle').click();
  const selectedIndices = [selectedIndex, ...additionalIndices];
  expect(await page.evaluate((indices) => indices.map((index) => window.__BFEED__!.getSelectionFlag(index)), selectedIndices)).toEqual([1, 1, 1]);
  const selectedId = await page.evaluate((index) => window.__BFEED__!.getItems()[index].id, selectedIndex);
  await page.locator(`.player[data-entry-id="${selectedId}"] .close-button`).click();
  await expect.poll(() => page.evaluate((index) => window.__BFEED__!.getSelectionFlag(index), selectedIndex)).toBe(0);
  expect(await page.evaluate((indices) => indices.slice(1).map((index) => window.__BFEED__!.getSelectionFlag(index)), selectedIndices)).toEqual([1, 1]);
});

test('中央のフォーカスカードを約3倍にし、詳細窓は従来サイズを保つ', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const focus = await page.locator('#focus-card').boundingBox(); if (!focus) throw new Error('中央のフォーカスカードが見つかりません');
  expect(focus.width * focus.height).toBeGreaterThanOrEqual(3 * 190 * 162);
  expect(focus.x).toBeGreaterThanOrEqual(0); expect(focus.y).toBeGreaterThanOrEqual(0);
  expect(focus.x + focus.width).toBeLessThanOrEqual(1920); expect(focus.y + focus.height).toBeLessThanOrEqual(1080);
  await page.evaluate(() => window.__BFEED__!.openMedia(0));
  await expect(page.locator('.player-opening')).toHaveCount(0);
  const rect = await page.locator('.player').evaluate((panel) => {
    const { left, top, right, bottom, width, height } = panel.getBoundingClientRect();
    return { left, top, right, bottom, width, height, viewportWidth: innerWidth, viewportHeight: innerHeight };
  });
  expect(rect.width).toBe(840); expect(rect.height).toBe(680);
  expect(rect.left).toBeGreaterThanOrEqual(0); expect(rect.top).toBeGreaterThanOrEqual(0);
  expect(rect.right).toBeLessThanOrEqual(rect.viewportWidth); expect(rect.bottom).toBeLessThanOrEqual(rect.viewportHeight);
  const handle = await page.locator('.player-drag-handle').boundingBox(); if (!handle) throw new Error('詳細窓のタイトルバーが見つかりません');
  await page.mouse.move(handle.x + 25, handle.y + 20); await page.mouse.down();
  await page.mouse.move(handle.x + 1400, handle.y + 900); await page.mouse.up();
  const dragged = await page.locator('.player').boundingBox(); if (!dragged) throw new Error('詳細窓が見つかりません');
  expect(dragged.x).toBeGreaterThanOrEqual(0); expect(dragged.y).toBeGreaterThanOrEqual(0);
  expect(dragged.x + dragged.width).toBeLessThanOrEqual(1920); expect(dragged.y + dragged.height).toBeLessThanOrEqual(1080);
  await page.locator('.player .close-button').click();
  await page.setViewportSize({ width: 390, height: 720 });
  const mobileFocus = await page.locator('#focus-card').boundingBox(); if (!mobileFocus) throw new Error('モバイルのフォーカスカードが見つかりません');
  expect(mobileFocus.width * mobileFocus.height).toBeGreaterThanOrEqual(3 * 142 * 128);
  expect(mobileFocus.x).toBeGreaterThanOrEqual(0); expect(mobileFocus.y).toBeGreaterThanOrEqual(0);
  expect(mobileFocus.x + mobileFocus.width).toBeLessThanOrEqual(390); expect(mobileFocus.y + mobileFocus.height).toBeLessThanOrEqual(720);
});

test('注目カードを軌道の中央に置き、リサイズ後も手動ズームを維持する', async ({ page }) => {
  await page.locator('#scene canvas').dispatchEvent('wheel', { deltaY: -120, deltaMode: 0 });
  const distance = await page.evaluate(() => window.__BFEED__!.settings.cameraDistance);
  expect(distance).toBeLessThan(24.2);
  for (const [width, height] of [[1280, 720], [390, 720], [390, 520]]) {
    await page.setViewportSize({ width, height });
    const card = await page.locator('#focus-card').boundingBox();
    const canvas = await page.locator('#scene canvas').boundingBox();
    expect(card && canvas).toBeTruthy();
    expect(Math.abs((card!.y + card!.height / 2) - (canvas!.y + canvas!.height / 2))).toBeLessThanOrEqual(2);
    expect(canvas!.height).toBeGreaterThan(100);
    expect(canvas!.y + canvas!.height).toBeLessThanOrEqual(height);
    expect(await page.evaluate(() => window.__BFEED__!.settings.cameraDistance)).toBe(distance);
  }
});

test('銀河全景から惑星系に接近し、全景と従来表示に戻れる', async ({ page }) => {
  await page.getByRole('button', { name: '銀河全体' }).click();
  await expect(page.locator('#galaxy-location')).toHaveText('銀河全体');
  const destination = page.getByRole('combobox', { name: '惑星系へ移動' });
  await expect(destination.locator('option')).toHaveCount(9);
  await destination.selectOption({ label: '美術' });
  await expect(page.locator('#galaxy-location')).toHaveText('美術');
  await expect(page.locator('#focus-card')).toBeVisible();
  await page.getByRole('button', { name: '銀河全体' }).click();
  await page.getByRole('button', { name: '従来の惑星系', exact: true }).click();
  await expect(page.locator('#object-count')).toContainText('64 / 64');
});

test('地図のホイールで中央の惑星系まで連続して接近できる', async ({ page }) => {
  await page.evaluate(() => {
    localStorage.setItem('bfeed-demo-galaxy', JSON.stringify({ revision: 1, systems: [] }));
    localStorage.setItem('bfeed-galaxy-location', JSON.stringify({
      systemId: null, map: { x: 0, y: 0, distance: 22 }, zoom: 24.2, angle: 0, search: '', status: 'unread',
    }));
  });
  await page.reload();
  await expect(page.locator('#galaxy-location')).toHaveText('銀河全体');
  const bounds = await page.locator('#scene canvas').boundingBox();
  expect(bounds).not.toBeNull();
  await page.mouse.move(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2);
  for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -120);
  await expect(page.locator('#galaxy-location')).toHaveText('従来の惑星系');
  await expect(page.locator('#object-count')).toContainText('64 / 64');
});

test('惑星系を作成して星座に追加し、再読込して探索できる', async ({ page }) => {
  await page.getByRole('button', { name: '銀河全体' }).click();
  await page.getByRole('button', { name: '惑星系を管理' }).click();
  const editor = page.getByRole('dialog', { name: '惑星系の管理' });
  await editor.getByLabel('名前').fill('試験観測所');
  await editor.getByLabel('X座標').fill('18');
  await editor.getByLabel('星座').fill('試験星座');
  await editor.getByLabel('購読先').selectOption('1');
  await editor.getByRole('button', { name: '保存', exact: true }).click();
  await expect(editor.getByRole('status')).toHaveText('銀河の配置を保存しました。');
  await page.reload();
  await expect(page.locator('#galaxy-location')).toHaveText('銀河全体');
  await expect(page.locator('#galaxy-destination optgroup[label="試験星座"]')).toHaveText('試験観測所');
  await page.getByRole('combobox', { name: '惑星系へ移動' }).selectOption({ label: '試験観測所' });
  await expect(page.locator('#galaxy-location')).toHaveText('試験観測所');
  await expect(page.locator('#object-count')).toContainText('64 / 64');
});

test('5・20・50・100惑星系の全景で記事画像を取得せず、立体描画呼び出しを上限内に保つ', async ({ page }) => {
  for (const count of [5, 20, 50, 100]) {
    await page.evaluate((size) => {
      const systems = Array.from({ length: size - 2 }, (_, index) => ({
        id: `sample-${index}`, name: `合成 ${index}`, color: '#a0b4ff',
        x: (index % 10 - 5) * 11, y: (Math.floor(index / 10) - 5) * 11,
        feedIds: [1], orbitCount: 5,
      }));
      localStorage.setItem('bfeed-demo-galaxy', JSON.stringify({ revision: 1, systems }));
      localStorage.setItem('bfeed-galaxy-location', JSON.stringify({
        systemId: null, map: { x: 0, y: 0, distance: 180 }, zoom: 24.2, angle: 0, search: '', status: 'unread',
      }));
    }, count);
    await page.reload();
    await expect(page.locator('#galaxy-location')).toHaveText('銀河全体');
    await expect(page.locator('#galaxy-destination option')).toHaveCount(count + 1);
    await expect.poll(() => page.evaluate(() => window.__BFEED__!.getDrawCalls())).toBeGreaterThan(0);
    const results = await page.evaluate(() => ({
      items: window.__BFEED__!.getItems().length,
      drawCalls: window.__BFEED__!.getDrawCalls(),
      textures: window.__BFEED__!.getRendererMemory().textures,
    }));
    expect(results.items).toBe(0);
    expect(results.drawCalls).toBeLessThanOrEqual(20);
    expect(results.textures).toBe(0);
    console.log('BFEED_GALAXY', JSON.stringify({ systems: count, ...results }));
  }
});

test('銀河を4・10・30系で視覚確認し、接近から系内へ移動できる', async ({ page }) => {
  for (const count of [4, 10, 30]) {
    const systems = Array.from({ length: count - 2 }, (_, index) => {
      const angle = index * 2.399963;
      const radius = 10 + Math.sqrt(index + 1) * 5.5;
      return {
        id: `design-${count}-${index}`, name: ['電波庭園', '紙の月', '深海アーカイブ', 'ネオン標本室'][index % 4],
        color: ['#edff72', '#7deaff', '#ef8da9', '#d6a8ff'][index % 4],
        x: Math.cos(angle) * radius, y: Math.sin(angle) * radius,
        feedIds: [index + 1], orbitCount: 3 + index % 5, constellation: index % 3 === 0 ? '夜の図書館' : undefined,
      };
    });
    await page.evaluate((layout) => {
      localStorage.setItem('bfeed-demo-galaxy', JSON.stringify({ revision: layout.count, systems: layout.systems }));
      localStorage.removeItem('bfeed-galaxy-location');
    }, { count, systems });
    await page.reload();
    await expect(page.locator('#galaxy-destination option')).toHaveCount(count + 1);
    await page.locator('#galaxy-toggle').click();
    await expect(page.locator('#galaxy-location')).toHaveText('銀河全体');
    await expect(page.locator('.galaxy-destination')).toHaveCount(count);
    await page.waitForTimeout(700);
    const drawCalls = await page.evaluate(() => window.__BFEED__!.getDrawCalls());
    console.log('銀河表示 drawcalls', count, drawCalls);
    expect(drawCalls).toBeLessThanOrEqual(20);
    const models = await page.evaluate(() => window.__BFEED__!.getGalaxyStats());
    expect(models.systems).toBe(count);
    expect(models.platforms).toBe(count);
    expect(models.platformBases).toBe(count);
    expect(models.nuclei).toBe(count);
    expect(models.planets).toBeGreaterThanOrEqual(count * 2);
    await page.screenshot({ path: `/tmp/bfeed-galaxy-${count}.png` });

    if (count === 4) {
      const label = page.locator('.galaxy-destination').filter({ hasText: '電波庭園' }).first();
      const box = await label.boundingBox(); if (!box) throw new Error('惑星系ラベルが画面にありません');
      const hit = { x: box.x + box.width / 2, y: box.y - 18 };
      await page.mouse.move(hit.x, hit.y);
      await expect.poll(() => label.evaluate((element) => element.classList.contains('is-hovered'))).toBe(true);
      await page.mouse.click(hit.x, hit.y);
      await expect(page.locator('#galaxy-location')).toHaveText('電波庭園');
    }

    if (count === 10) {
      await page.mouse.move(640, 430);
      await page.mouse.wheel(0, -480);
      await page.waitForTimeout(450);
      await page.mouse.wheel(0, -480);
      await page.waitForTimeout(600);
      await page.screenshot({ path: '/tmp/bfeed-galaxy-approach.png' });
      await page.locator('#galaxy-destination').selectOption({ label: '電波庭園' });
      await expect(page.locator('#galaxy-location')).toHaveText('電波庭園');
      await expect(page.locator('#object-count')).toBeVisible();
      await page.waitForTimeout(500);
      await page.screenshot({ path: '/tmp/bfeed-galaxy-system.png' });
    }
  }
});

test('ミニマップ、探索履歴、観測地点、漂流停止を使える', async ({ page }) => {
  await page.locator('#galaxy-toggle').click();
  await page.locator('#galaxy-minimap').getByRole('button', { name: '美術へ移動' }).click();
  await expect(page.locator('#galaxy-location')).toHaveText('美術');
  await page.getByRole('button', { name: '観測地点を保存' }).click();
  await page.getByRole('button', { name: '探索履歴を戻る' }).click();
  await expect(page.locator('#galaxy-location')).toHaveText('銀河全体');
  await page.getByRole('button', { name: '探索履歴を進む' }).click();
  await expect(page.locator('#galaxy-location')).toHaveText('美術');
  await page.locator('#galaxy-toggle').click();
  await page.getByRole('combobox', { name: '保存した観測地点' }).selectOption('0');
  await expect(page.locator('#galaxy-location')).toHaveText('美術');
  await page.getByRole('button', { name: '漂流', exact: true }).click();
  await expect(page.getByRole('button', { name: '漂流を停止' })).toBeVisible();
  await page.locator('#connection-status').click();
  await expect(page.getByRole('button', { name: '漂流', exact: true })).toBeVisible();
  await expect(page.locator('.player')).toHaveCount(0);
});

test('詳細窓は83msの段階的な開閉アニメーションを使う', async ({ page }) => {
  const opening = await page.evaluate(() => {
    const harness = window.__BFEED__!;
    harness.openMedia(0);
    const panel = document.querySelector<HTMLElement>('.player');
    if (!panel) throw new Error('詳細ウィンドウが作成されませんでした');
    return { duration: getComputedStyle(panel).animationDuration, steps: getComputedStyle(panel).animationTimingFunction };
  });
  expect(opening.duration).toBe('0.083s');
  expect(opening.steps).toContain('steps');
  await expect(page.locator('.player-opening')).toHaveCount(0);
  const closing = await page.evaluate(() => {
    const harness = window.__BFEED__!;
    const panel = document.querySelector<HTMLElement>('.player');
    if (!panel) throw new Error('詳細ウィンドウが開いたままになりませんでした');
    const id = panel.dataset.entryId!;
    harness.closeMedia(id);
    return { duration: getComputedStyle(panel).animationDuration, steps: getComputedStyle(panel).animationTimingFunction };
  });
  expect(closing.duration).toBe('0.083s');
  expect(closing.steps).toContain('steps');
  await expect(page.locator('.player')).toHaveCount(0);
});

test('詳細窓内のホイールは記事をスクロールし、3Dカメラを動かさない', async ({ page }) => {
  const id = await page.evaluate(() => {
    const harness = window.__BFEED__!;
    const index = harness.getItems().findIndex((item) => item.kind === 'ARTICLE');
    harness.getItems()[index].summary = `${'記事本文のスクロール確認。'.repeat(500)}\n最後の行`;
    harness.openMedia(index);
    return harness.getItems()[index].id;
  });
  const player = page.locator(`.player[data-entry-id="${id}"]`);
  const preview = player.locator('.article-preview');
  await expect(preview).toBeVisible();
  const beforeCameraZ = await page.evaluate(() => window.__BFEED__!.getOrbitState().cameraZ);
  const bounds = await preview.boundingBox(); if (!bounds) throw new Error('記事プレビューが見つかりません');
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.wheel(0, 600);
  await expect.poll(() => preview.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.__BFEED__!.getOrbitState().cameraZ)).toBe(beforeCameraZ);
});

test('一覧表示は3D描画を止め、お気に入りと既読フィルターを使える', async ({ page }) => {
  await page.getByRole('button', { name: '一覧表示' }).click();
  await expect(page.locator('#entries-list')).toBeVisible();
  expect(await page.evaluate(() => window.__BFEED__!.getViewMode())).toBe('list');
  const frameCount = await page.evaluate(() => window.__BFEED__!.getFrameCount());
  await page.waitForTimeout(250);
  expect(await page.evaluate(() => window.__BFEED__!.getFrameCount())).toBe(frameCount);
  const firstRow = page.locator('.entry-list-row').first();
  await firstRow.getByRole('button', { name: /お気に入りにする/ }).click();
  await expect(firstRow.getByRole('button', { name: /お気に入りを外す/ })).toBeVisible();
  await page.locator('#entry-status').selectOption('starred');
  await expect(page.locator('.entry-list-row')).toHaveCount(1);
  await page.getByRole('button', { name: '3Dで探索' }).click();
  expect(await page.evaluate(() => window.__BFEED__!.getViewMode())).toBe('orbit');
  await expect.poll(() => page.evaluate(() => window.__BFEED__!.getFrameCount())).toBeGreaterThan(frameCount);
});

test('選択を閉じると強調を解除し、メディア資源を片付ける', async ({ page }) => {
  const index = await page.evaluate(() => window.__BFEED__!.getItems().findIndex((item) => item.kind === 'AUDIO'));
  expect(index).toBeGreaterThanOrEqual(0);
  await page.evaluate((value) => window.__BFEED__!.openMedia(value), index);
  const id = await page.evaluate((value) => window.__BFEED__!.getItems()[value].id, index);
  await expect(page.locator(`.player[data-entry-id="${id}"] audio`)).toBeVisible();
  expect(await page.evaluate(() => window.__BFEED__!.getSelectedIds())).toContain(id);
  await page.locator(`.player[data-entry-id="${id}"]`).getByRole('button', { name: /を閉じる/ }).click();
  await expect(page.locator(`.player[data-entry-id="${id}"]`)).toHaveCount(0);
  expect(await page.evaluate(() => window.__BFEED__!.getSelectedIds())).not.toContain(id);
  expect(await page.locator('audio').count()).toBe(0);
});

test('フィード由来の要約をHTMLとして実行しない', async ({ page }) => {
  const index = await page.evaluate(() => {
    const h = window.__BFEED__!; const article = h.getItems().findIndex((item) => item.kind === 'ARTICLE');
    h.getItems()[article].summary = '<img src=x onerror="window.__bfeedXss = true"> <script>window.__bfeedXss = true</script>';
    h.openMedia(article); return article;
  });
  const preview = page.locator(`.player[data-entry-id="${await page.evaluate((value) => window.__BFEED__!.getItems()[value].id, index)}"] .article-preview`);
  await expect(preview).toContainText('onerror');
  await expect(preview.locator('img,script')).toHaveCount(0);
  expect(await page.evaluate(() => (window as Window & { __bfeedXss?: boolean }).__bfeedXss)).not.toBe(true);
});

test('内部ネットワークの音声URLは記事を開いても読み込まない', async ({ page }) => {
  const index = await page.evaluate(() => {
    const harness = window.__BFEED__!;
    const audio = harness.getItems().findIndex((item) => item.kind === 'AUDIO');
    harness.getItems()[audio].enclosures = [{ url: 'http://127.0.0.1:9/private.mp3', mime_type: 'audio/mpeg' }];
    harness.openMedia(audio);
    return audio;
  });
  expect(index).toBeGreaterThanOrEqual(0);
  const id = await page.evaluate((value) => window.__BFEED__!.getItems()[value].id, index);
  const content = page.locator(`.player[data-entry-id="${id}"] .player-content`);
  await expect(content).toBeVisible();
  await expect(content.locator('audio,video,iframe')).toHaveCount(0);
});

test('静止設定では描画を停止し、低負荷設定と操作で再開する', async ({ page }) => {
  await page.evaluate(() => {
    const settings = window.__BFEED__!.settings; settings.speed = 0; settings.float = 0;
    window.dispatchEvent(new Event('focus'));
  });
  await page.waitForTimeout(500);
  const settled = await page.evaluate(() => window.__BFEED__!.getFrameCount());
  await page.waitForTimeout(250);
  expect(await page.evaluate(() => window.__BFEED__!.getFrameCount())).toBe(settled);
  await page.getByRole('button', { name: /低負荷モード/ }).click();
  const lowPower = await page.evaluate(() => ({ fps: window.__BFEED__!.settings.fpsCap, scale: window.__BFEED__!.settings.renderScale }));
  expect(lowPower.fps).toBe(10); expect(lowPower.scale).toBeCloseTo(.35, 2);
  await page.evaluate(() => { window.__BFEED__!.settings.speed = .22; window.dispatchEvent(new Event('focus')); });
  await expect.poll(() => page.evaluate(() => window.__BFEED__!.getFrameCount())).toBeGreaterThan(settled);
});

test('ブラウザウィンドウが非フォーカスなら描画を止め、復帰時に再開する', async ({ page }) => {
  await page.evaluate(() => {
    Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => false });
    window.dispatchEvent(new Event('blur'));
  });
  await page.waitForTimeout(120);
  const stopped = await page.evaluate(() => window.__BFEED__!.getFrameCount());
  await page.waitForTimeout(250);
  expect(await page.evaluate(() => window.__BFEED__!.getFrameCount())).toBe(stopped);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => true });
    window.dispatchEvent(new Event('focus'));
  });
  await expect.poll(() => page.evaluate(() => window.__BFEED__!.getFrameCount())).toBeGreaterThan(stopped);
});
