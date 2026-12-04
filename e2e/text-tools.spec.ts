import { test, expect, type ElectronApplication, type Page } from '@playwright/test';
import { getMainWindow, launchApp, MAIN_PATH } from './helpers';

let app: ElectronApplication;
let window: Page;

test.beforeAll(async () => {
  app = await launchApp(MAIN_PATH);
  window = await getMainWindow(app);
  await window.waitForLoadState('load');
  await window.click('#consoleTabTools');
});

test.afterAll(async () => { await app.close(); });

test('compare reports identical, then shows a hidden-character difference', async () => {
  const result = window.locator('#toolCompareResult');
  await window.fill('#toolSource', 'Order your item');
  await window.fill('#toolActual', 'Order your item');
  await expect(result).toHaveText('Identical');

  await window.fill('#toolActual', 'Order your item');
  await expect(result).toContainText('Different: 1 line differ');
  await expect(result.locator('.tool-inv')).toHaveText('U+00A0');

  await window.check('#toolIgnoreWs');
  await expect(result).toContainText('Identical when ignoring');
});

test('the other tools answer, and inputs survive switching', async () => {
  await window.click('[data-tool="json"]');
  await window.fill('#toolJsonA', '{"user":{"name":"x"}}');
  await expect(window.locator('#toolJsonResult')).toContainText('Valid JSON');
  await window.locator('#toolJsonTree summary', { hasText: 'user' }).locator('.tool-meta').click();
  await window.locator('#toolJsonTree .tool-key', { hasText: 'name' }).click();
  await expect(window.locator('#toolJsonPath')).toHaveText('$.user.name');

  await window.click('[data-tool="codec"]');
  await window.fill('#toolCodecInput', 'aGVsbG8=');
  await expect(window.locator('#toolCodecResult pre')).toHaveText('hello');
  // 1×1 PNG: the dimensions only appear if the image really rendered under the CSP.
  await window.fill('#toolCodecInput', 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==');
  await expect(window.locator('#toolCodecResult')).toContainText('image/png');
  await expect(window.locator('#toolImageInfo')).toContainText('1 × 1 px');

  await window.click('[data-tool="inspect"]');
  await window.fill('#toolInspectInput', 'a​b');
  await expect(window.locator('#toolInspectResult')).toContainText('zero-width space');

  await window.click('[data-tool="time"]');
  await window.fill('#toolTimeInput', '1700000000');
  await expect(window.locator('#toolTimeResult')).toContainText('2023-11-14T22:13:20.000Z');

  await window.click('#consoleTabConsole');
  await window.click('#consoleTabTools');
  await window.click('[data-tool="compare"]');
  await expect(window.locator('#toolSource')).toHaveValue('Order your item');
});

test('the Tools tab can be hidden in Settings', async () => {
  await window.click('#appName');
  await window.click('#appMenuSettings');
  await window.click('.settings-nav-btn[data-pane="features"]');
  await window.locator('#consoleTabToggle-tools + .toggle-slider').click();
  await expect(window.locator('#consoleTabTools')).toBeHidden();
  await expect.poll(() => window.evaluate(async () =>
    (await (globalThis as any).testerBrowser.settings.get()).disabledConsoleTabs)).toContain('tools');
});
