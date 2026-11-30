import fs from 'fs';
import os from 'os';
import path from 'path';
import { test, expect, _electron as electron } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { getMainWindow, getTabPage, launchApp, MAIN_PATH, wrapCloseForCleanup } from './helpers';
import { startFixtureServer, FixtureServer } from './fixtures/server';

let app: ElectronApplication;
let window: Page;
let fixtures: FixtureServer;

test.beforeAll(async () => {
  fixtures = await startFixtureServer();
  app = await launchApp(MAIN_PATH);
  window = await getMainWindow(app);
  await window.waitForLoadState('domcontentloaded');

  // Record Playback used to validate with alert()/prompt() — a native dialog
  // this harness never dismisses would hang any test that hits one. Guarding
  // the whole file, not just one test, proves the inline-status refactor
  // reaches every call site (#150).
  window.on('dialog', () => { throw new Error('Unexpected native dialog opened'); });
});

test.afterAll(async () => {
  await app.close();
  await fixtures.close();
});

// ── #312: empty state and recording toolbar ─────────────────────────────────

test('with no saved tests the Record tab shows the empty state, and recording shows a live toolbar (#312)', async () => {
  const urlPath = '/record/target.html';
  await window.click('#urlbar');
  await window.fill('#urlbar', fixtures.url(urlPath));
  await window.press('#urlbar', 'Enter');
  const tab = await getTabPage(app, urlPath);

  await window.click('#consoleTabTests');
  // The empty state lives in the Saved recordings view; with nothing saved the
  // tab opens on New recording, so switch to Saved to reach it.
  await window.click('#rpModeSavedBtn');
  await expect(window.locator('#rpToolbarStatus')).toHaveText('No saved tests');
  await expect(window.locator('#rpRunPlaceholder .empty-state-title')).toHaveText('No recorded tests yet');
  await expect(window.locator('#rpStopSaveBtn')).toBeHidden();

  await window.click('#rpRunPlaceholder .empty-state-btn');
  await expect(window.locator('#rpToolbarStatus')).toContainText('Recording · 0 steps');
  await expect(window.locator('#rpStopSaveBtn')).toBeVisible();
  await expect(window.locator('#rpAddAssertBtn')).toBeVisible();

  await tab.click('[data-testid="rp-btn"]');
  await expect(window.locator('#rpToolbarStatus')).toContainText('Recording · 1 step', { timeout: 5_000 });

  await window.click('#rpModeNewBtn');
  await window.fill('#rpTestName', 'toolbar save');
  await window.click('#rpStopSaveBtn');
  await window.click('#rpEditDiscardBtn'); // Stop and save opens the new test in Edit view
  await expect(window.locator('.rp-test-item', { hasText: 'toolbar save' })).toBeVisible();
  await expect(window.locator('#rpToolbarStatus')).toHaveText('1 saved test');
  await window.click('.rp-test-item:has-text("toolbar save") .rp-btn-del');
  await expect(window.locator('#rpToolbarStatus')).toHaveText('No saved tests');
});

// ── Real record → save → run cycle ──────────────────────────────────────────

test('recording a fill + click and running it back actually replays successfully', async () => {
  const urlPath = '/record/target.html';
  await window.click('#urlbar');
  await window.fill('#urlbar', fixtures.url(urlPath));
  await window.press('#urlbar', 'Enter');
  const tab = await getTabPage(app, urlPath);

  await window.click('#consoleTabTests');
  await window.click('#rpModeNewBtn');
  await window.fill('#rpTestName', 'fill and click');
  await window.click('#rpStartBtn');

  // Interact on the tab's own page — the recorder captures real DOM events,
  // not synthetic ones injected from the chrome side.
  await tab.fill('[data-testid="rp-input"]', 'Ada');
  await tab.click('[data-testid="rp-btn"]');

  await window.click('#rpStopSaveBtn');
  await window.click('#rpEditDiscardBtn'); // Stop and save opens the new test in Edit view

  const testItem = window.locator('.rp-test-item', { hasText: 'fill and click' });
  await expect(testItem).toBeVisible();
  // One fill + one click — consecutive keystrokes on the same field coalesce
  // into a single step, so this should be exactly 2, not one-per-keystroke.
  await expect(testItem.locator('.rp-test-meta')).toHaveText('2 steps');

  await testItem.locator('.rp-test-select').click();
  await window.click('#rpRunBtn');
  await expect(window.locator('#rpRunStatus')).toHaveText('All steps passed ✓', { timeout: 10_000 });
});

// ── #242: genSel names whichever data-* attribute actually matched ─────────

test('a click on a data-cy element records the selector [data-cy="..."], not [data-testid="..."] (#242)', async () => {
  const urlPath = '/record/target.html';
  await window.click('#urlbar');
  await window.fill('#urlbar', fixtures.url(urlPath));
  await window.press('#urlbar', 'Enter');
  const tab = await getTabPage(app, urlPath);

  await window.click('#consoleTabTests');
  await window.click('#rpModeNewBtn');
  await window.fill('#rpTestName', 'data-cy selector');
  await window.click('#rpStartBtn');

  await tab.click('[data-cy="submit"]');

  await expect(window.locator('#rpLiveSteps .rp-step-desc')).toHaveText('[data-cy="submit"]');

  await window.click('#rpStopSaveBtn');
  await window.click('#rpEditDiscardBtn'); // Stop and save opens the new test in Edit view
  const testItem = window.locator('.rp-test-item', { hasText: 'data-cy selector' });
  await testItem.locator('.rp-test-select').click();
  await window.click('#rpEditBtn');
  await expect(window.locator('#rpEditSteps .rp-step-desc')).toHaveValue('[data-cy="submit"]');
  await window.click('#rpEditDiscardBtn');
});

// ── #242: checkboxes/radios record as a boolean 'check' step, not 'fill' ───

test('recording check then uncheck replays back to the unchecked state, not "on" typed anywhere (#242)', async () => {
  const urlPath = '/record/target.html';
  await window.click('#urlbar');
  await window.fill('#urlbar', fixtures.url(urlPath));
  await window.press('#urlbar', 'Enter');
  const tab = await getTabPage(app, urlPath);

  await window.click('#consoleTabTests');
  await window.click('#rpModeNewBtn');
  await window.fill('#rpTestName', 'check uncheck');
  await window.click('#rpStartBtn');

  await tab.check('[data-testid="rp-checkbox"]');
  await tab.uncheck('[data-testid="rp-checkbox"]');


  // Each check()/uncheck() is its own real click, so — unlike fill's
  // keystroke coalescing — this records click, check(true), click,
  // check(false): 4 steps, not 1 (checked live, while still recording). What matters here is the *type* and
  // *value* the last one recorded, not a step count.
  const liveSteps = window.locator('#rpLiveSteps .rp-live-step');
  await expect(liveSteps).toHaveCount(4);
  await expect(liveSteps.last().locator('.rp-step-type')).toHaveText('uncheck ☐');

  await window.click('#rpStopSaveBtn');
  await window.click('#rpEditDiscardBtn'); // Stop and save opens the new test in Edit view

  // Leave the checkbox checked before Run, so playback replaying "unchecked"
  // is a real, observable state change — not a no-op against the default.
  await tab.check('[data-testid="rp-checkbox"]');
  await expect(tab.locator('[data-testid="rp-checkbox"]')).toBeChecked();

  const testItem = window.locator('.rp-test-item', { hasText: 'check uncheck' });
  await testItem.locator('.rp-test-select').click();
  await window.click('#rpRunBtn');
  await expect(window.locator('#rpRunStatus')).toHaveText('All steps passed ✓', { timeout: 10_000 });
  await expect(tab.locator('[data-testid="rp-checkbox"]')).not.toBeChecked();
});

// ── Radios sharing id + name are recorded and replayed by value ────────────

test('recording a radio that shares its id and name with another replays the same option, by value', async () => {
  const urlPath = '/record/target.html';
  await window.click('#urlbar');
  await window.fill('#urlbar', fixtures.url(urlPath));
  await window.press('#urlbar', 'Enter');
  const tab = await getTabPage(app, urlPath);

  await window.click('#consoleTabTests');
  await window.click('#rpModeNewBtn');
  await window.fill('#rpTestName', 'duplicate radio');
  await window.click('#rpStartBtn');

  await tab.check('input[value="False"]#rp_dup_radio');

  const liveSteps = window.locator('#rpLiveSteps .rp-live-step');
  await expect(liveSteps.last().locator('.rp-step-desc')).toHaveText('#rp_dup_radio[value="False"]');

  await window.click('#rpStopSaveBtn');
  await window.click('#rpEditDiscardBtn'); // Stop and save opens the new test in Edit view

  // Select the *other* option first so replaying "Nee" is an observable change.
  await tab.check('input[value="True"]#rp_dup_radio');

  const testItem = window.locator('.rp-test-item', { hasText: 'duplicate radio' });
  await testItem.locator('.rp-test-select').click();
  await window.click('#rpRunBtn');
  await expect(window.locator('#rpRunStatus')).toHaveText('All steps passed ✓', { timeout: 10_000 });
  await expect(tab.locator('input[value="False"]#rp_dup_radio')).toBeChecked();
  await expect(tab.locator('input[value="True"]#rp_dup_radio')).not.toBeChecked();
});

// ── #242: a password field's saved value is never typed literally ──────────

test('recording a password field masks the saved step, and Run prompts for the real value instead of typing "[hidden]" (#242)', async () => {
  const urlPath = '/record/target.html';
  await window.click('#urlbar');
  await window.fill('#urlbar', fixtures.url(urlPath));
  await window.press('#urlbar', 'Enter');
  const tab = await getTabPage(app, urlPath);

  await window.click('#consoleTabTests');
  await window.click('#rpModeNewBtn');
  await window.fill('#rpTestName', 'password field');
  await window.click('#rpStartBtn');

  await tab.fill('[data-testid="rp-password"]', 'super-secret-value');

  await expect(window.locator('#rpLiveSteps .rp-step-val')).toHaveText('[hidden]');

  await window.click('#rpStopSaveBtn');
  await window.click('#rpEditDiscardBtn'); // Stop and save opens the new test in Edit view
  const testItem = window.locator('.rp-test-item', { hasText: 'password field' });
  await testItem.locator('.rp-test-select').click();
  await window.click('#rpEditBtn');
  // The saved step's editable value field also never shows the real value —
  // rendered empty (masked), not the literal '[hidden]' text either.
  await expect(window.locator('#rpEditSteps input[placeholder*="hidden"]')).toHaveValue('');
  await window.click('#rpEditDiscardBtn');

  await testItem.locator('.rp-test-select').click();
  await window.click('#rpRunBtn');

  // Run pauses on an inline prompt for the real value instead of running
  // straight through and typing the placeholder into the field.
  const dlg = window.locator('#rpSensitiveDlg');
  await expect(dlg).toBeVisible();
  await dlg.locator('input[type="password"]').fill('the-real-value');
  await dlg.locator('#rpSensitiveContinue').click();
  await expect(dlg).toBeHidden();

  await expect(window.locator('#rpRunStatus')).toHaveText('All steps passed ✓', { timeout: 10_000 });
  await expect(tab.locator('[data-testid="rp-password"]')).toHaveValue('the-real-value');
});

// ── #224: the 600ms poll must merge, not replace, currentSteps ─────────────

test('deleting a step mid-recording keeps it removed as new steps keep arriving (#224)', async () => {
  const urlPath = '/record/target.html';
  await window.click('#urlbar');
  await window.fill('#urlbar', fixtures.url(urlPath));
  await window.press('#urlbar', 'Enter');
  const tab = await getTabPage(app, urlPath);

  await window.click('#consoleTabTests');
  await window.click('#rpModeNewBtn');
  await window.fill('#rpTestName', 'merge test');
  await window.click('#rpStartBtn');

  // Three distinct actions: fill, click, fill again — a click in between
  // keeps the two fills from coalescing into one step.
  await tab.fill('[data-testid="rp-input"]', 'Ada');
  await tab.click('[data-testid="rp-btn"]');
  await tab.fill('[data-testid="rp-input"]', 'Bob');

  const liveSteps = window.locator('.rp-live-step');
  await expect.poll(() => liveSteps.count(), { timeout: 5_000 }).toBe(3);

  // Delete step index 1 — the click — leaving the two fills.
  await window.locator('.rp-del-step[data-idx="1"]').click();
  await expect(liveSteps).toHaveCount(2);
  const typesAfterDelete = await liveSteps.locator('.rp-step-type').allTextContents();
  expect(typesAfterDelete).toEqual(['fill', 'fill']);

  // One more action while still recording — the next poll tick must append
  // only this new step, not resurrect the deleted click by replacing
  // currentSteps wholesale with the main process's full (still 3-item, now
  // 4-item) buffer.
  await tab.click('[data-testid="rp-btn"]');
  await expect.poll(() => liveSteps.count(), { timeout: 5_000 }).toBe(3);

  const typesFinal = await liveSteps.locator('.rp-step-type').allTextContents();
  expect(typesFinal).toEqual(['fill', 'fill', 'click']);

  await window.click('#rpDiscardBtn');
});

test('a recording started on one tab keeps polling and stops on that tab, even if another tab is active at Stop (#224)', async () => {
  const urlPath = '/record/target.html';
  await window.click('#urlbar');
  await window.fill('#urlbar', fixtures.url(urlPath));
  await window.press('#urlbar', 'Enter');
  const tabA = await getTabPage(app, urlPath);

  const tabAId = await window.locator('.tab.active').getAttribute('data-id');

  await window.click('#consoleTabTests');
  await window.click('#rpModeNewBtn');
  await window.fill('#rpTestName', 'wrong tab test');
  await window.click('#rpStartBtn');

  await tabA.fill('[data-testid="rp-input"]', 'FromTabA');
  await tabA.click('[data-testid="rp-btn"]');
  await expect.poll(() => window.locator('.rp-live-step').count(), { timeout: 5_000 }).toBe(2);

  // Switch to a different tab (tab B) while the recording keeps running.
  await window.keyboard.press('Control+t');
  await expect(window.locator('.tab.active')).not.toHaveAttribute('data-id', tabAId as string);
  const tabBId = await window.locator('.tab.active').getAttribute('data-id');

  // One more real action on tab A — proves the poll is still tracking A,
  // not silently stuck because getActiveId() now points at B.
  await tabA.fill('[data-testid="rp-input"]', 'StillTabA');
  await expect.poll(() => window.locator('.rp-live-step').count(), { timeout: 5_000 }).toBe(3);

  const finalSteps = window.locator('.rp-live-step');
  await expect(finalSteps.locator('.rp-step-val')).toHaveText(['FromTabA', 'StillTabA'], { timeout: 5_000 });

  // Discard stops the recording on tab A (where it started), not the active tab B.
  await window.click('#rpDiscardBtn');
  await expect(window.locator('#rpStartBtn')).toBeVisible();

  // Close tab B and restore tab A as active — otherwise this test leaves an
  // extra tab open (and B, not A, active), which makes getTabPage's
  // URL-substring match ambiguous for every test after this one in the file.
  await window.locator(`.tab[data-id="${tabBId}"]`).click();
  await window.keyboard.press('Control+w');
  await window.locator(`.tab[data-id="${tabAId}"]`).click();
});

// ── assert-attr: field-name bug (step.attrValue vs step.value) ──────────────

// Dispatches a synthetic contextmenu event at a fixed, known-on-screen
// position rather than a real right-click at the row's own coordinates —
// showAssertionMenu() positions the popup at event.clientX/clientY with no
// viewport-bounds clamping, so right-clicking a row lower in the list can
// place the menu partly off-screen and unclickable in a small test window.
async function openAssertionMenu(rowIdx: number) {
  const row = window.locator(`.rp-live-step[data-idx="${rowIdx}"]`);
  await row.dispatchEvent('contextmenu', { clientX: 60, clientY: 60, bubbles: true });
}

async function addAssertAttrStep(afterStepIdx: number, selector: string, attr: string, value: string) {
  await openAssertionMenu(afterStepIdx);
  await window.locator('.rp-assert-menu-item', { hasText: 'Assert: attribute equals' }).click();
  await window.fill('#rpAssertSel', selector);
  await window.fill('#rpAssertAttr', attr);
  await window.fill('#rpAssertVal', value);
  await window.click('#rpAssertOk');
}

test('assert-attr passes when the expected value matches the live attribute', async () => {
  const urlPath = '/record/target.html';
  await window.click('#urlbar');
  await window.fill('#urlbar', fixtures.url(urlPath));
  await window.press('#urlbar', 'Enter');
  const tab = await getTabPage(app, urlPath);

  await window.click('#consoleTabTests');
  await window.click('#rpModeNewBtn');
  await window.fill('#rpTestName', 'assert-attr passes');
  await window.click('#rpStartBtn');
  await tab.fill('[data-testid="rp-input"]', 'Ada');
  await tab.click('[data-testid="rp-btn"]');

  // The click handler sets data-status="clicked" on #rp-result — a real,
  // known attribute value to assert against.
  await addAssertAttrStep(1, '[data-testid="rp-result"]', 'data-status', 'clicked');
  await expect(window.locator('.rp-live-step[data-idx="2"]')).toContainText('assert-attr');

  await window.click('#rpStopSaveBtn');
  await window.click('#rpEditDiscardBtn'); // Stop and save opens the new test in Edit view
  const testItem = window.locator('.rp-test-item', { hasText: 'assert-attr passes' });
  await testItem.locator('.rp-test-select').click();
  await window.click('#rpRunBtn');
  await expect(window.locator('#rpRunStatus')).toHaveText('All steps passed ✓', { timeout: 10_000 });
});

test('assert-attr fails when the expected value does not match', async () => {
  const urlPath = '/record/target.html';
  await window.click('#urlbar');
  await window.fill('#urlbar', fixtures.url(urlPath));
  await window.press('#urlbar', 'Enter');
  const tab = await getTabPage(app, urlPath);

  await window.click('#consoleTabTests');
  await window.click('#rpModeNewBtn');
  await window.fill('#rpTestName', 'assert-attr fails');
  await window.click('#rpStartBtn');
  await tab.fill('[data-testid="rp-input"]', 'Ada');
  await tab.click('[data-testid="rp-btn"]');

  await addAssertAttrStep(1, '[data-testid="rp-result"]', 'data-status', 'not-the-real-value');
  await expect(window.locator('.rp-live-step[data-idx="2"]')).toContainText('assert-attr');
  await window.click('#rpStopSaveBtn');
  await window.click('#rpEditDiscardBtn'); // Stop and save opens the new test in Edit view

  const testItem = window.locator('.rp-test-item', { hasText: 'assert-attr fails' });
  await testItem.locator('.rp-test-select').click();
  await window.click('#rpRunBtn');
  await expect(window.locator('#rpRunStatus')).toContainText('Failed at step 3', { timeout: 10_000 });
});

// ── "Run N×" inline input ────────────────────────────────────────────────────

test('"Run N×" uses an inline number input with inline validation, not an OS prompt', async () => {
  const urlPath = '/record/target.html';
  await window.click('#urlbar');
  await window.fill('#urlbar', fixtures.url(urlPath));
  await window.press('#urlbar', 'Enter');
  await getTabPage(app, urlPath);

  await window.click('#consoleTabTests');
  await window.click('#rpModeSavedBtn');
  const testItem = window.locator('.rp-test-item', { hasText: 'fill and click' });
  await testItem.locator('.rp-test-select').click();
  const repeatInput = window.locator('#rpRepeatInput');
  await expect(repeatInput).toHaveValue('10');

  await repeatInput.fill('0');
  await window.locator('#rpRunManyBtn').click();
  await expect(repeatInput).toHaveClass(/rp-input-invalid/);
  // No native dialog fired (the listener above would have thrown) and the
  // invalid class is the only observable effect — runTest() was never called.

  await repeatInput.fill('3');
  await window.locator('#rpRunManyBtn').click();
  await expect(repeatInput).not.toHaveClass(/rp-input-invalid/);
  await expect(window.locator('.rp-repeat-header')).toContainText('STABLE', { timeout: 15_000 });
  await expect(window.locator('.rp-repeat-summary')).toContainText('Runs: 3');
  await expect(window.locator('.rp-repeat-summary')).toContainText('Passed: 3');
});

// ── Repeat runs reset state between iterations (#145 fix 3) ─────────────────

test('a repeated run resets page state between iterations instead of accumulating it', async () => {
  const urlPath = '/record/target.html';
  await window.click('#urlbar');
  await window.fill('#urlbar', fixtures.url(urlPath));
  await window.press('#urlbar', 'Enter');
  const tab = await getTabPage(app, urlPath);

  await window.click('#consoleTabTests');
  await window.click('#rpModeNewBtn');
  await window.fill('#rpTestName', 'counter reset');
  await window.click('#rpStartBtn');
  await tab.click('[data-testid="rp-btn"]'); // first step is a click, not a navigate

  // #rp-counter increments on every click and never resets itself — without
  // reloading between repeat runs, run 2 would see "2" and run 3 "3", both
  // failing an assert-text expecting "1".
  await openAssertionMenu(0);
  await window.locator('.rp-assert-menu-item', { hasText: 'Assert: element contains text' }).click();
  await window.fill('#rpAssertSel', '[data-testid="rp-counter"]');
  await window.fill('#rpAssertVal', '1');
  await window.click('#rpAssertOk');

  await window.click('#rpStopSaveBtn');
  await window.click('#rpEditDiscardBtn'); // Stop and save opens the new test in Edit view

  const testItem = window.locator('.rp-test-item', { hasText: 'counter reset' });
  await testItem.locator('.rp-test-select').click();
  await window.locator('#rpRepeatInput').fill('3');
  await window.locator('#rpRunManyBtn').click();

  await expect(window.locator('.rp-repeat-header')).toContainText('STABLE', { timeout: 15_000 });
  await expect(window.locator('.rp-repeat-summary')).toContainText('Passed: 3');
  await expect(window.locator('.rp-repeat-summary')).toContainText('Failed: 0');
});

// ── Remaining alert()/prompt() dialogs replaced with inline status (#150) ───
// ("No active session"/"No steps recorded" guard branches in startRecording/
// saveRecordedTest/runTest are unreachable from the real UI — the buttons
// that call them are disabled whenever those conditions hold — so only the
// assertion dialog's validation, which real user input can actually trigger,
// has a meaningful UI-driven test here.)

test('the assertion dialog shows inline validation instead of alert() for a missing selector/value', async () => {
  const urlPath = '/record/target.html';
  await window.click('#urlbar');
  await window.fill('#urlbar', fixtures.url(urlPath));
  await window.press('#urlbar', 'Enter');
  const tab = await getTabPage(app, urlPath);

  await window.click('#consoleTabTests');
  await window.click('#rpModeNewBtn');
  await window.fill('#rpTestName', 'assertion validation');
  await window.click('#rpStartBtn');
  await tab.click('[data-testid="rp-btn"]');

  await openAssertionMenu(0);
  await window.locator('.rp-assert-menu-item', { hasText: 'Assert: element contains text' }).click();
  // Leave both the selector and value fields empty.
  await window.click('#rpAssertOk');
  await expect(window.locator('#rpAssertDlgStatus')).toHaveText('Selector required');
  await expect(window.locator('#rpAssertDlg')).toBeVisible(); // dialog stays open, unlike a dismissed alert()

  await window.fill('#rpAssertSel', '[data-testid="rp-result"]');
  await window.click('#rpAssertOk');
  await expect(window.locator('#rpAssertDlgStatus')).toHaveText('Value required');
  await expect(window.locator('#rpAssertDlg')).toBeVisible();

  await window.fill('#rpAssertVal', 'anything');
  await window.click('#rpAssertOk');
  await expect(window.locator('#rpAssertDlg')).toHaveCount(0);

  await window.click('#rpDiscardBtn');
});

// ── Step-by-step playback mode (#158) ────────────────────────────────────────

test('step-by-step mode pauses after each step, highlights it, and Next advances', async () => {
  await window.click('#consoleTabTests');
  await window.click('#rpModeSavedBtn');
  const testItem = window.locator('.rp-test-item', { hasText: 'fill and click' });
  await expect(testItem).toBeVisible();
  await expect(testItem.locator('.rp-test-meta')).toHaveText('2 steps');

  await window.check('#rpStepModeToggle');
  await testItem.locator('.rp-test-select').click();
  await window.click('#rpRunBtn');

  // First step runs immediately on Run, then pauses — Next/Stop appear and
  // the just-run step is highlighted as current.
  await expect(window.locator('#rpRunStatus')).toHaveText('Paused after step 1/2 — click Next to continue', { timeout: 10_000 });
  await expect(window.locator('#rpStepControls')).toBeVisible();
  const firstRow = window.locator('.rp-step-row').nth(0);
  await expect(firstRow).toHaveClass(/rp-step-current/);
  await expect(firstRow).toHaveClass(/rp-step-pass/);
  // The second (final) step hasn't run yet.
  await expect(window.locator('.rp-step-row')).toHaveCount(1);

  await window.click('#rpNextStepBtn');

  await expect(window.locator('#rpRunStatus')).toHaveText('All steps passed ✓', { timeout: 10_000 });
  await expect(window.locator('#rpStepControls')).toBeHidden();
  await expect(window.locator('.rp-step-row')).toHaveCount(2);
  const secondRow = window.locator('.rp-step-row').nth(1);
  await expect(secondRow).toHaveClass(/rp-step-current/);

  await window.uncheck('#rpStepModeToggle');
});

test('Stop ends step-by-step playback cleanly without running the remaining steps', async () => {
  await window.click('#consoleTabTests');
  await window.click('#rpModeSavedBtn');
  const testItem = window.locator('.rp-test-item', { hasText: 'fill and click' });

  await window.check('#rpStepModeToggle');
  await testItem.locator('.rp-test-select').click();
  await window.click('#rpRunBtn');

  await expect(window.locator('#rpRunStatus')).toHaveText('Paused after step 1/2 — click Next to continue', { timeout: 10_000 });
  await window.click('#rpStopStepBtn');

  await expect(window.locator('#rpRunStatus')).toHaveText('Stopped after step 1/2');
  await expect(window.locator('#rpStepControls')).toBeHidden();
  // The second step never ran.
  await expect(window.locator('.rp-step-row')).toHaveCount(1);

  await window.uncheck('#rpStepModeToggle');
});

test('step-by-step toggle has no effect on "Run N×" — repeat runs stay continuous', async () => {
  await window.click('#consoleTabTests');
  await window.click('#rpModeSavedBtn');
  const testItem = window.locator('.rp-test-item', { hasText: 'fill and click' });

  await window.check('#rpStepModeToggle');
  await testItem.locator('.rp-test-select').click();
  await window.locator('#rpRepeatInput').fill('2');
  await window.locator('#rpRunManyBtn').click();

  await expect(window.locator('.rp-repeat-header')).toContainText('STABLE', { timeout: 15_000 });
  await expect(window.locator('#rpStepControls')).toBeHidden();

  await window.uncheck('#rpStepModeToggle');
});

// ── Selector confidence indicator (#160) ─────────────────────────────────────

test('recorded steps show a confidence dot that turns red after navigating away, since the selectors no longer match', async () => {
  const urlPath = '/record/target.html';
  await window.click('#urlbar');
  await window.fill('#urlbar', fixtures.url(urlPath));
  await window.press('#urlbar', 'Enter');
  const tab = await getTabPage(app, urlPath);

  await window.click('#consoleTabTests');
  await window.click('#rpModeNewBtn');
  await window.click('#rpStartBtn');
  await tab.fill('[data-testid="rp-input"]', 'Ada');
  await tab.click('[data-testid="rp-btn"]');

  // Both recorded selectors ([data-testid="rp-input"] and [...="rp-btn"]) are
  // unique on the page they were recorded against.
  const dots = window.locator('#rpLiveSteps .rp-confidence-dot');
  await expect(dots).toHaveCount(2, { timeout: 5_000 });
  await expect(dots.nth(0)).toHaveClass(/rp-confidence-green/, { timeout: 5_000 });
  await expect(dots.nth(1)).toHaveClass(/rp-confidence-green/);
  await expect(dots.nth(0)).toHaveAttribute('title', /unique and reliable/);

  // Navigating the same tab elsewhere leaves those selectors matching
  // nothing — the indicator should catch that without needing a re-run.
  await window.click('#urlbar');
  await window.fill('#urlbar', fixtures.url('/console/logs.html'));
  await window.press('#urlbar', 'Enter');
  await (await getTabPage(app, '/console/logs.html')).waitForLoadState('load');

  await expect(dots.nth(0)).toHaveClass(/rp-confidence-red/, { timeout: 5_000 });
  await expect(dots.nth(1)).toHaveClass(/rp-confidence-red/);
  await expect(dots.nth(0)).toHaveAttribute('title', /broken/);

  await window.click('#rpDiscardBtn');
});

// ── Editing and deleting steps of a saved test (#162) ───────────────────────

test('selecting a saved test shows it in Run view, and Edit opens its steps with type, selector and value', async () => {
  const urlPath = '/record/target.html';
  await window.click('#urlbar');
  await window.fill('#urlbar', fixtures.url(urlPath));
  await window.press('#urlbar', 'Enter');
  const tab = await getTabPage(app, urlPath);

  await window.click('#consoleTabTests');
  await window.click('#rpModeNewBtn');
  await window.fill('#rpTestName', 'editable steps target');
  await window.click('#rpStartBtn');
  await tab.fill('[data-testid="rp-input"]', 'Ada');
  await tab.click('[data-testid="rp-btn"]');
  await window.click('#rpStopSaveBtn');
  await window.click('#rpEditDiscardBtn'); // Stop and save opens the new test in Edit view

  const testItem = window.locator('.rp-test-item', { hasText: 'editable steps target' });
  await expect(testItem).toBeVisible();
  await expect(window.locator('#rpEditView')).toBeHidden();
  await expect(window.locator('#rpRunView')).toBeVisible();
  await expect(window.locator('#rpStepsList .rp-step-row')).toHaveCount(2);
  // In Saved recordings the top toolbar holds the selected test's controls, not Start.
  await expect(window.locator('#rpStartBtn')).toBeHidden();
  await expect(window.locator('#rpRunControls')).toBeVisible();
  await expect(window.locator('#rpEditControls')).toBeHidden();

  await window.click('#rpEditBtn');
  await expect(window.locator('#rpEditView')).toBeVisible();
  await expect(window.locator('#rpRunView')).toBeHidden();
  await expect(window.locator('#rpRunControls')).toBeHidden();
  await expect(window.locator('#rpEditControls')).toBeVisible();
  await expect(window.locator('#rpEditName')).toHaveValue('editable steps target');
  // The editor sits in the right-hand area, beside the saved list.
  const listBox = (await window.locator('#rpSavedCol').boundingBox())!;
  const editBox = (await window.locator('#rpEditView').boundingBox())!;
  expect(editBox.x).toBeGreaterThan(listBox.x + listBox.width - 1);
  const rows = window.locator('#rpEditSteps .rp-live-step');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0).locator('.rp-step-type')).toHaveValue('fill');
  await expect(rows.nth(0).locator('.rp-step-desc')).toHaveValue('[data-testid="rp-input"]');
  await expect(rows.nth(0).locator('.rp-step-val')).toHaveValue('Ada');
  await expect(rows.nth(1).locator('.rp-step-type')).toHaveValue('click');
  await expect(rows.nth(1).locator('.rp-step-desc')).toHaveValue('[data-testid="rp-btn"]');
  await window.click('#rpEditDiscardBtn');
});

test('editing a step\'s selector inline breaks the run, and correcting it fixes the run — without duplicating the saved test', async () => {
  await window.click('#consoleTabTests');
  await window.click('#rpModeSavedBtn');
  const testItem = window.locator('.rp-test-item', { hasText: 'editable steps target' });
  const selectorInput = window.locator('#rpEditSteps .rp-live-step').nth(0).locator('.rp-step-desc');

  await testItem.locator('.rp-test-select').click();
  await window.click('#rpEditBtn');
  await selectorInput.fill('[data-testid="does-not-exist"]');
  await selectorInput.blur();
  await window.click('#rpEditSaveBtn');

  await testItem.locator('.rp-test-select').click();
  await window.click('#rpRunBtn');
  await expect(window.locator('#rpRunStatus')).toContainText('Failed at step 1', { timeout: 15_000 });
  // Running swaps the editor for the run results.
  await expect(window.locator('#rpEditView')).toBeHidden();

  // Editing in place must not create a second entry for the same test.
  await expect(window.locator('.rp-test-item', { hasText: 'editable steps target' })).toHaveCount(1);

  await testItem.locator('.rp-test-select').click();
  await window.click('#rpEditBtn');
  await selectorInput.fill('[data-testid="rp-input"]');
  await selectorInput.blur();
  await window.click('#rpEditSaveBtn');

  await testItem.locator('.rp-test-select').click();
  await window.click('#rpRunBtn');
  await expect(window.locator('#rpRunStatus')).toHaveText('All steps passed ✓', { timeout: 10_000 });
});

test('a failed step renders a click-to-enlarge thumbnail and a readable error line naming the selector (#185)', async () => {
  await window.click('#consoleTabTests');
  await window.click('#rpModeSavedBtn');
  const testItem = window.locator('.rp-test-item', { hasText: 'editable steps target' });
  const selectorInput = window.locator('#rpEditSteps .rp-live-step').nth(0).locator('.rp-step-desc');

  await testItem.locator('.rp-test-select').click();
  await window.click('#rpEditBtn');
  await selectorInput.fill('[data-testid="does-not-exist"]');
  await selectorInput.blur();
  await window.click('#rpEditSaveBtn');

  await testItem.locator('.rp-test-select').click();
  await window.click('#rpRunBtn');
  await expect(window.locator('#rpRunStatus')).toContainText('Failed at step 1', { timeout: 15_000 });

  // The error is its own readable line, not just squeezed into the status
  // cell, and names the selector that couldn't be found.
  const errorLine = window.locator('.rp-step-error');
  await expect(errorLine).toBeVisible();
  await expect(errorLine).toContainText('[data-testid="does-not-exist"]');

  // Bounded thumbnail, not the whole run column's width.
  const shot = window.locator('.rp-failure-shot');
  await expect(shot).toBeVisible();
  const shotBox = (await shot.boundingBox())!;
  expect(shotBox.height).toBeLessThanOrEqual(140);

  // Click to enlarge: the overlay opens with that exact image, not a blank
  // or re-captured one (the page has moved on by the time this fires).
  await shot.click();
  await expect(window.locator('#imageOverlay')).toHaveClass(/open/);
  const overlayImg = window.locator('#imageOverlayImg');
  await expect(overlayImg).toBeVisible();
  const src = await overlayImg.getAttribute('src');
  expect(src).toMatch(/^data:image\/png;base64,.+/);

  await window.keyboard.press('Escape');
  await expect(window.locator('#imageOverlay')).not.toHaveClass(/open/);

  // Restore the step — later tests reuse this same saved test.
  await testItem.locator('.rp-test-select').click();
  await window.click('#rpEditBtn');
  await selectorInput.fill('[data-testid="rp-input"]');
  await selectorInput.blur();
  await window.click('#rpEditSaveBtn');
});

test('deleting a step from a saved test updates the step count and the removed action no longer executes', async () => {
  // Fresh navigation resets the fixture's DOM state so a stale #rp-result
  // from an earlier run in this file can't be mistaken for the click step
  // actually having fired here.
  const urlPath = '/record/target.html';
  await window.click('#urlbar');
  await window.fill('#urlbar', fixtures.url(urlPath));
  await window.press('#urlbar', 'Enter');
  const tab = await getTabPage(app, urlPath);
  await tab.waitForLoadState('load');
  await expect(tab.locator('[data-testid="rp-result"]')).toHaveAttribute('data-status', 'idle');

  await window.click('#consoleTabTests');
  await window.click('#rpModeSavedBtn');
  const testItem = window.locator('.rp-test-item', { hasText: 'editable steps target' });
  await expect(testItem.locator('.rp-test-meta')).toHaveText('2 steps');

  await testItem.locator('.rp-test-select').click();
  await window.click('#rpEditBtn');
  const clickStepRow = window.locator('#rpEditSteps .rp-live-step').nth(1);
  await clickStepRow.locator('.rp-saved-step-del').click();
  await expect(window.locator('#rpEditSteps .rp-live-step')).toHaveCount(1);
  // Nothing is written until Save.
  await expect(testItem.locator('.rp-test-meta')).toHaveText('2 steps');
  await window.click('#rpEditSaveBtn');

  await expect(testItem.locator('.rp-test-meta')).toHaveText('1 steps');
  await expect(window.locator('#rpStepsList .rp-step-row')).toHaveCount(1);

  await testItem.locator('.rp-test-select').click();
  await window.click('#rpRunBtn');
  await expect(window.locator('#rpRunStatus')).toHaveText('All steps passed ✓', { timeout: 10_000 });

  // The fill step still ran (the input carries the recorded value)...
  await expect(tab.locator('[data-testid="rp-input"]')).toHaveValue('Ada');
  // ...but the deleted click step did not: the page's own click handler
  // never fired, so its side effects never happened.
  await expect(tab.locator('[data-testid="rp-result"]')).toHaveAttribute('data-status', 'idle');
  await expect(tab.locator('[data-testid="rp-counter"]')).toHaveText('0');
});

// ── Column layout (#183) ────────────────────────────────────────────────────

test('the panel fills the console width: New recording is the live steps full width, Saved recordings is a ~20% list beside the steps (#350)', async () => {
  await window.click('#consoleTabTests');
  await expect(window.locator('#rpModeSeg .seg-btn')).toHaveText(['New recording', 'Saved recordings']);

  await window.click('#rpModeNewBtn');
  await expect(window.locator('#rpModeNewBtn')).toHaveAttribute('aria-pressed', 'true');
  await expect(window.locator('#rpSavedCol')).toBeHidden();
  await expect(window.locator('#rpTestName')).toBeVisible(); // the name lives in the toolbar
  await expect(window.locator('#rpLiveSteps')).toBeVisible();
  const consoleBox = (await window.locator('#consolePanel').boundingBox())!;
  const panelBox   = (await window.locator('#testsPanel').boundingBox())!;
  expect(panelBox.width).toBeGreaterThan(consoleBox.width * 0.95);
  const liveBox = (await window.locator('#rpLiveSteps').boundingBox())!;
  expect(liveBox.width).toBeGreaterThan(panelBox.width * 0.9);

  await window.click('#rpModeSavedBtn');
  await expect(window.locator('#rpTestName')).toBeHidden();
  await expect(window.locator('#rpLiveSteps')).toBeHidden();
  const savedBox = (await window.locator('#rpSavedCol').boundingBox())!;
  const mainBox  = (await window.locator('.rp-main').boundingBox())!;
  expect(savedBox.x).toBeLessThan(mainBox.x);
  expect(savedBox.width).toBeGreaterThan(panelBox.width * 0.15);
  expect(savedBox.width).toBeLessThan(panelBox.width * 0.25);
  expect(mainBox.x + mainBox.width).toBeGreaterThan(panelBox.x + panelBox.width - 2);
  await expect(window.locator('#rpSplitter1')).toHaveCount(0);
});

test('dragging the splitter resizes the Replay tests column, clamped at its minimum when dragged far past it', async () => {
  // Opens the tab itself, so a retry in a fresh app instance still works.
  await window.click('#consoleTabTests');
  await window.click('#rpModeSavedBtn');
  const savedCol  = window.locator('#rpSavedCol');
  const splitter2 = window.locator('#rpSplitter2');

  const before = (await savedCol.boundingBox())!;
  const handle = (await splitter2.boundingBox())!;
  const y = handle.y + handle.height / 2;

  // Widen rather than shrink: the list starts at 20% of the panel, which on a
  // narrow window (CI's runner caps it near 1024px) is already close to the
  // 180px minimum, so a fixed shrink would stop at the floor.
  await window.mouse.move(handle.x + handle.width / 2, y);
  await window.mouse.down();
  await window.mouse.move(handle.x + handle.width / 2 + 60, y, { steps: 5 });
  await window.mouse.up();

  const afterGrow = (await savedCol.boundingBox())!;
  // Within a couple of px: the width is stored as a % rounded to 0.1.
  expect(Math.abs(afterGrow.width - (before.width + 60))).toBeLessThan(2);

  // Drag it far past the minimum — clamps there instead of shrinking further
  // (or, worse, going to zero/negative).
  const handle2 = (await splitter2.boundingBox())!;
  await window.mouse.move(handle2.x + handle2.width / 2, y);
  await window.mouse.down();
  await window.mouse.move(handle2.x - 2000, y, { steps: 5 });
  await window.mouse.up();

  const clamped = (await savedCol.boundingBox())!;
  expect(clamped.width).toBeGreaterThanOrEqual(179);
  expect(clamped.width).toBeLessThan(afterGrow.width);
});

test('column widths persist across a restart', async () => {
  // A dedicated instance sharing one profile dir across two sequential
  // launches — unlike the file's shared `app`/`window`, which uses its own
  // isolated profile and would otherwise carry settings between test files.
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'testerbrowser-e2e-rp-'));

  const app1 = await electron.launch({ args: [`--user-data-dir=${userDataDir}`, MAIN_PATH] });
  const win1 = await getMainWindow(app1);
  await win1.waitForLoadState('load');
  await win1.click('#consoleTabTests');
  await win1.click('#rpModeSavedBtn');

  const handle = (await win1.locator('#rpSplitter2').boundingBox())!;
  const y = handle.y + handle.height / 2;
  await win1.mouse.move(handle.x + handle.width / 2, y);
  await win1.mouse.down();
  await win1.mouse.move(handle.x + handle.width / 2 + 50, y, { steps: 5 });
  await win1.mouse.up();

  const resizedWidth = (await win1.locator('#rpSavedCol').boundingBox())!.width;
  // The width write is an async settings:set IPC round-trip, not something
  // mouseup itself waits for, and a restart below reads only from the
  // persisted settings.json — poll that file directly until the write has
  // actually landed, instead of guessing how long the round-trip takes.
  const settingsPath = path.join(userDataDir, 'settings.json');
  await expect.poll(() => {
    try {
      const raw = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
      return raw?.recordPlaybackListWidthPct;
    } catch {
      return undefined;
    }
  }, { timeout: 5_000 }).toBeGreaterThan(20); // dragged wider than the 20% default
  await app1.close();

  const app2 = await electron.launch({ args: [`--user-data-dir=${userDataDir}`, MAIN_PATH] });
  // Only the second (last) launch's close should remove the shared profile
  // dir — app1's own close above must leave it in place for app2 to reuse.
  wrapCloseForCleanup(app2, [userDataDir]);
  const win2 = await getMainWindow(app2);
  await win2.waitForLoadState('load');
  await win2.click('#consoleTabTests');
  await win2.click('#rpModeSavedBtn');

  const restoredWidth = (await win2.locator('#rpSavedCol').boundingBox())!.width;
  expect(restoredWidth).toBeCloseTo(resizedWidth, 0);

  await app2.close();
});

// ── Playback 'fill' uses the native setter, not el.value= (#272) ───────────

test('playback of a fill step reaches a React-style controlled input, not just the raw DOM value (#272)', async () => {
  const urlPath = '/forms/controlled-input.html';
  await window.click('#urlbar');
  await window.fill('#urlbar', fixtures.url(urlPath));
  await window.press('#urlbar', 'Enter');
  const tab = await getTabPage(app, urlPath);
  await tab.waitForLoadState('load');

  await window.click('#consoleTabTests');
  await window.click('#rpModeNewBtn');
  await window.fill('#rpTestName', 'controlled input fill');
  await window.click('#rpStartBtn');
  await tab.fill('#controlledInput', 'Grace');
  await window.click('#rpStopSaveBtn');
  await window.click('#rpEditDiscardBtn'); // Stop and save opens the new test in Edit view

  // Reset the field (a raw DOM assignment, bypassing the tracked setter, so
  // this reset itself doesn't count as an onChange) before replaying.
  await tab.evaluate(() => {
    const el = document.getElementById('controlledInput') as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, '');
  });

  const testItem = window.locator('.rp-test-item', { hasText: 'controlled input fill' });
  await testItem.locator('.rp-test-select').click();
  await window.click('#rpRunBtn');
  await expect(window.locator('#rpRunStatus')).toHaveText('All steps passed ✓', { timeout: 10_000 });

  // The naive `el.value = x` playback used to leave the DOM showing the new
  // text while the page's own tracked setter never saw the assignment, so
  // "Last value seen by onChange" stayed blank — this must now show the
  // played-back value, proving the native prototype setter was used.
  await expect(tab.locator('#lastSeenValue')).toHaveText('Grace');
});

// ── Recording survives a fast navigation (#273) ─────────────────────────────

test('a click that fires immediately on a fast-loading page right after navigation is still recorded (#273)', async () => {
  const sourcePath = '/record/nav-source.html';
  await window.click('#urlbar');
  await window.fill('#urlbar', fixtures.url(sourcePath));
  await window.press('#urlbar', 'Enter');
  const tab = await getTabPage(app, sourcePath);
  await tab.waitForLoadState('load');

  await window.click('#consoleTabTests');
  await window.click('#rpModeNewBtn');
  await window.fill('#rpTestName', 'fast navigation');
  await window.click('#rpStartBtn');

  // nav-target.html clicks its own button synchronously, as the very first
  // thing its own inline script does — the tightest possible version of the
  // "interaction right after navigation" race described in #273. The old
  // reactive re-injection (executeJavaScript after did-navigate) could never
  // win this; the CDP-registered script can, since it's guaranteed to run
  // before any script the new document owns.
  await tab.click('[data-testid="nav-go-btn"]');
  await tab.waitForURL(/nav-target\.html/);
  await expect(tab.locator('[data-testid="nav-target-result"]')).toHaveAttribute('data-status', 'clicked');

  // Two clicks: the nav-triggering click on the source page, and the
  // self-fired click on the target page — nothing lost in between.
  const liveSteps = window.locator('#rpLiveSteps .rp-live-step');
  await expect(liveSteps).toHaveCount(2, { timeout: 5_000 });
  await expect(liveSteps.nth(1).locator('.rp-step-desc')).toHaveText('[data-testid="nav-target-btn"]');

  await window.click('#rpStopSaveBtn');
  await window.click('#rpEditDiscardBtn'); // Stop and save opens the new test in Edit view

  // Reset the target's observable state and replay from the top (source
  // page) so a pass is a real effect of Run, not a leftover from recording.
  await window.click('#urlbar');
  await window.fill('#urlbar', fixtures.url(sourcePath));
  await window.press('#urlbar', 'Enter');
  await tab.waitForURL(new RegExp(sourcePath.replace('/', '\\/')));

  const testItem = window.locator('.rp-test-item', { hasText: 'fast navigation' });
  await testItem.locator('.rp-test-select').click();
  await window.click('#rpRunBtn');
  await expect(window.locator('#rpRunStatus')).toHaveText('All steps passed ✓', { timeout: 10_000 });
});

// ── Recording captures interactions inside a same-origin iframe (#273) ─────

test('a click inside a same-origin iframe is recorded with frame context and replays against that frame (#273)', async () => {
  const urlPath = '/record/iframe-host.html';
  await window.click('#urlbar');
  await window.fill('#urlbar', fixtures.url(urlPath));
  await window.press('#urlbar', 'Enter');
  const tab = await getTabPage(app, urlPath);
  await tab.waitForLoadState('load');
  const iframe = tab.frameLocator('[data-testid="rp-iframe"]');
  await iframe.locator('[data-testid="rp-iframe-btn"]').waitFor();

  await window.click('#consoleTabTests');
  await window.click('#rpModeNewBtn');
  await window.fill('#rpTestName', 'iframe click');
  await window.click('#rpStartBtn');

  await iframe.locator('[data-testid="rp-iframe-btn"]').click();

  await expect(window.locator('#rpLiveSteps .rp-live-step')).toHaveCount(1, { timeout: 5_000 });

  await window.click('#rpStopSaveBtn');
  await window.click('#rpEditDiscardBtn'); // Stop and save opens the new test in Edit view

  // Reload the host page so the iframe's observable state is back to idle —
  // a pass below is only meaningful if Run genuinely re-fires the click.
  await window.click('#urlbar');
  await window.fill('#urlbar', fixtures.url(urlPath));
  await window.press('#urlbar', 'Enter');
  await tab.waitForLoadState('load');
  await expect(iframe.locator('[data-testid="rp-iframe-result"]')).toHaveAttribute('data-status', 'idle');

  const testItem = window.locator('.rp-test-item', { hasText: 'iframe click' });
  await testItem.locator('.rp-test-select').click();
  await window.click('#rpRunBtn');
  // A frame-unaware playback would run buildPlaybackScript's generated JS
  // against the main frame, where [data-testid="rp-iframe-btn"] doesn't
  // exist at all — that would fail with "Element not found", not silently
  // pass, so a genuine pass here proves both that the iframe click was
  // recorded and that playback located the right frame to replay it in.
  await expect(window.locator('#rpRunStatus')).toHaveText('All steps passed ✓', { timeout: 10_000 });
  await expect(iframe.locator('[data-testid="rp-iframe-result"]')).toHaveAttribute('data-status', 'clicked');
});

// ── Cancellable runs, concurrent-run guard, export/import (#274) ───────────

test('Cancel stops a run in progress between runs, and the Run buttons re-enable afterward (#274)', async () => {
  const testPath = '/record/slow-step.html?ms=800';
  await window.click('#urlbar');
  await window.fill('#urlbar', fixtures.url(testPath));
  await window.press('#urlbar', 'Enter');
  const tab = await getTabPage(app, testPath);
  await tab.waitForLoadState('load');

  await window.click('#consoleTabTests');

  // Constructed directly via the exposed API rather than recorded live —
  // this test is about Cancel's behaviour, not the recorder — with a real
  // per-run network delay (the fixture server's /network/slow route) so a
  // "Run 15×" definitely has a couple of runs still going when Cancel lands.
  const navigateUrl = fixtures.url(testPath);
  await window.evaluate(async (url) => {
    await testerBrowser.tests.save({
      id: 'cancel-test-274',
      name: 'cancel test 274',
      steps: [
        { id: 's1', type: 'navigate', url },
        { id: 's2', type: 'click', selector: '[data-testid="rp-slow-btn"]' },
        { id: 's3', type: 'wait-visible', selector: '[data-testid="rp-slow-done"]' },
      ],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
  }, navigateUrl);
  await window.click('#consoleTabTests'); // re-clicking refreshes the list from the store

  await window.click('#rpModeSavedBtn');
  const testItem = window.locator('.rp-test-item', { hasText: 'cancel test 274' });
  await expect(testItem).toBeVisible();
  await testItem.locator('.rp-test-select').click();
  await window.locator('#rpRepeatInput').fill('15');
  await window.locator('#rpRunManyBtn').click();

  // Each run takes ~800ms+ (navigate + click + wait for the delayed fetch) —
  // long enough that a couple of runs are still ahead of this.
  await window.waitForTimeout(1800);
  await expect(window.locator('#rpRunBtn')).toBeDisabled();
  await window.click('#rpCancelBtn');

  await expect(window.locator('#rpRunStatus')).toContainText('Cancelled', { timeout: 10_000 });
  await expect(window.locator('#rpCancelBtn')).toBeHidden();
  await expect(window.locator('#rpRunBtn')).toBeEnabled();
  await expect(window.locator('#rpRunManyBtn')).toBeEnabled();
});

test('clicking Run twice quickly only starts one run — Run/Run N× stay disabled for its duration (#274)', async () => {
  await window.click('#consoleTabTests');
  await window.click('#rpModeSavedBtn');
  const testItem = window.locator('.rp-test-item', { hasText: 'cancel test 274' });
  await expect(testItem).toBeVisible();

  await testItem.locator('.rp-test-select').click();
  const runBtn = window.locator('#rpRunBtn');
  const runManyBtn = window.locator('#rpRunManyBtn');
  await runBtn.click();

  // Still mid-run (the fixture's own fetch delay keeps a single run above
  // ~800ms) — both buttons disabled, not just the one that was clicked.
  await expect(runBtn).toBeDisabled();
  await expect(runManyBtn).toBeDisabled();

  await expect(window.locator('#rpRunStatus')).toHaveText('All steps passed ✓', { timeout: 10_000 });
  await expect(runBtn).toBeEnabled();
  await expect(runManyBtn).toBeEnabled();

  // Exactly one run's worth of step rows in the log (3 steps) — a second,
  // concurrent run would have interleaved its own rows into the same view.
  await expect(window.locator('#rpStepsList .rp-step-row')).toHaveCount(3);
});

test('exporting a saved test and importing it back round-trips its steps (#274)', async () => {
  await window.click('#consoleTabTests');
  await window.click('#rpModeSavedBtn');
  const testItem = window.locator('.rp-test-item', { hasText: 'fill and click' });
  await expect(testItem).toBeVisible();

  const tmpPath = path.join(os.tmpdir(), `testerbrowser-e2e-tests-export-${Date.now()}.json`);
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath });
  }, tmpPath);
  await testItem.locator('.rp-test-select').click();
  await window.click('#rpExportBtn');
  await expect.poll(() => fs.existsSync(tmpPath), { timeout: 5_000 }).toBe(true);

  const exported = JSON.parse(fs.readFileSync(tmpPath, 'utf-8'));
  expect(exported.testerBrowserTests).toBe(1);
  expect(exported.tests).toHaveLength(1);
  expect(exported.tests[0].name).toBe('fill and click');
  expect(exported.tests[0].steps).toHaveLength(2);
  expect(exported.tests[0].id).toBeUndefined();
  expect(exported.tests[0].createdAt).toBeUndefined();

  await app.evaluate(({ dialog }, filePath) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [filePath] });
  }, tmpPath);
  await window.click('#rpImportBtn');

  await expect(window.locator('#rpIoStatus')).toHaveText('Imported 1 test(s)');
  // Name collision with the still-present original 'fill and click' test —
  // appended, not silently overwritten.
  await expect(window.locator('.rp-test-item', { hasText: 'fill and click (imported)' })).toBeVisible();

  fs.rmSync(tmpPath, { force: true });
});

test('importing a file with an invalid test alongside a valid one imports the valid one and reports the skip (#274)', async () => {
  const tmpPath = path.join(os.tmpdir(), `testerbrowser-e2e-tests-import-invalid-${Date.now()}.json`);
  fs.writeFileSync(tmpPath, JSON.stringify({
    testerBrowserTests: 1,
    tests: [
      { name: 'valid imported test', steps: [{ type: 'click', selector: '#x' }] },
      { name: '', steps: [] },
    ],
  }));

  await window.click('#consoleTabTests');
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [filePath] });
  }, tmpPath);
  await window.click('#rpModeSavedBtn');
  await window.click('#rpImportBtn');

  await expect(window.locator('#rpIoStatus')).toContainText('Imported 1 test(s)');
  await expect(window.locator('#rpIoStatus')).toContainText('1 skipped');
  await expect(window.locator('.rp-test-item', { hasText: 'valid imported test' })).toBeVisible();

  fs.rmSync(tmpPath, { force: true });
});

// #350: Start switches to New recording; switching tabs mid-recording keeps the recording running.
test('Start switches to New recording and a recording survives switching modes (#350)', async () => {
  await window.click('#consoleTabTests');
  await window.click('#rpModeSavedBtn');
  await expect(window.locator('#rpRecordCol')).toBeHidden();
  await window.click('#rpModeNewBtn');
  await window.click('#rpStartBtn');
  await expect(window.locator('#rpStopSaveBtn')).toBeVisible();
  await window.click('#rpModeSavedBtn');
  await expect(window.locator('#rpToolbarStatus')).toContainText('Recording');
  await window.click('#rpModeNewBtn');
  await expect(window.locator('#rpStopSaveBtn')).toBeVisible();
  await window.click('#rpDiscardBtn');
});

// The toolbar under the New/Saved switch is the recorder's only set of controls.
test('the toolbar sits under the mode switch and swaps Start for Add assertion, Discard and Stop and save while recording', async () => {
  await window.click('#consoleTabTests');
  await window.click('#rpModeNewBtn');
  await expect(window.locator('#rpFlowSteps')).toHaveCount(0);
  const modeBox = (await window.locator('#rpModeSeg').boundingBox())!;
  const barBox  = (await window.locator('#rpToolbar').boundingBox())!;
  expect(barBox.y).toBeGreaterThanOrEqual(modeBox.y + modeBox.height - 1);

  await expect(window.locator('#rpStartBtn')).toBeVisible();
  await expect(window.locator('#rpAddAssertBtn')).toBeHidden();
  await expect(window.locator('#rpDiscardBtn')).toBeHidden();
  await expect(window.locator('#rpStopSaveBtn')).toBeHidden();

  await window.click('#rpStartBtn');
  await expect(window.locator('#rpStartBtn')).toBeHidden();
  await expect(window.locator('#rpAddAssertBtn')).toBeVisible();
  await expect(window.locator('#rpDiscardBtn')).toBeVisible();
  await expect(window.locator('#rpStopSaveBtn')).toBeVisible();

  await window.click('#rpDiscardBtn');
  await expect(window.locator('#rpStartBtn')).toBeVisible();
  await expect(window.locator('#rpStopSaveBtn')).toBeHidden();
  await expect(window.locator('#rpToolbarStatus')).not.toContainText('Recording');
});

test('Stop and save opens the new test in Edit view; Discard changes drops edits and Save keeps them', async () => {
  const urlPath = '/record/target.html';
  await window.click('#urlbar');
  await window.fill('#urlbar', fixtures.url(urlPath));
  await window.press('#urlbar', 'Enter');
  const tab = await getTabPage(app, urlPath);

  await window.click('#consoleTabTests');
  await window.click('#rpStartBtn');
  await window.fill('#rpTestName', 'edit view assertion');
  await tab.click('[data-testid="rp-btn"]');
  await expect(window.locator('#rpLiveSteps .rp-live-step')).toHaveCount(1, { timeout: 5_000 });
  await window.click('#rpStopSaveBtn');

  // Straight into Edit view for the test just saved, selected in the list.
  const testItem = window.locator('.rp-test-item', { hasText: 'edit view assertion' });
  await expect(window.locator('#rpEditView')).toBeVisible();
  await expect(window.locator('#rpEditName')).toHaveValue('edit view assertion');
  await expect(testItem.locator('.rp-test-select')).toHaveAttribute('aria-pressed', 'true');
  await expect(window.locator('#rpEditSteps .rp-live-step')).toHaveCount(1);

  const addAssertion = async () => {
    await window.click('#rpEditAddAssertBtn');
    // The page view paints above the app's own HTML, so while the menu and
    // dialog are open it is swapped for a snapshot — otherwise they'd sit
    // under the page wherever they overlap it.
    await expect(window.locator('#pageSnapshot')).toBeVisible();
    await window.locator('.rp-assert-menu-item', { hasText: 'Assert: element contains text' }).click();
    await expect(window.locator('#pageSnapshot')).toBeVisible();
    await window.fill('#rpAssertSel', '[data-testid="rp-counter"]');
    await window.fill('#rpAssertVal', '1');
    await window.click('#rpAssertOk');
    await expect(window.locator('#rpEditSteps .rp-live-step')).toHaveCount(2);
    await expect(window.locator('#pageSnapshot')).toBeHidden();
  };

  // While editing, picking another test is blocked rather than losing the edit.
  await addAssertion();
  const other = window.locator('.rp-test-item', { hasText: 'fill and click' }).first();
  await other.locator('.rp-test-select').click();
  await expect(window.locator('#rpIoStatus')).toHaveText('Save or discard your changes first');
  await expect(window.locator('#rpEditView')).toBeVisible();

  // Discard changes: back to Run view, nothing saved.
  await window.click('#rpEditDiscardBtn');
  await expect(window.locator('#rpEditView')).toBeHidden();
  await expect(window.locator('#rpRunView')).toBeVisible();
  await expect(testItem.locator('.rp-test-meta')).toHaveText('1 steps');
  await expect(window.locator('#rpStepsList .rp-step-row')).toHaveCount(1);

  // Edit → add → Save: persisted and shown in Run view.
  await window.click('#rpEditBtn');
  await addAssertion();
  await expect(window.locator('#rpEditSteps .rp-live-step').nth(1).locator('.rp-step-type')).toHaveValue('assert-text');
  await window.fill('#rpEditName', 'edit view assertion renamed');
  await window.click('#rpEditSaveBtn');
  await expect(window.locator('#rpRunView')).toBeVisible();
  const renamed = window.locator('.rp-test-item', { hasText: 'edit view assertion renamed' });
  await expect(renamed.locator('.rp-test-meta')).toHaveText('2 steps');
  await expect(window.locator('#rpRunTitle')).toHaveText('edit view assertion renamed');
  await expect(window.locator('#rpStepsList .rp-step-row')).toHaveCount(2);

  // Close returns to the placeholder and clears the selection.
  await window.click('#rpCloseBtn');
  await expect(window.locator('#rpTestView')).toBeHidden();
  await expect(window.locator('#rpRunPlaceholder')).toBeVisible();
  await expect(window.locator('#rpRunControls')).toBeHidden();
  await expect(window.locator('#rpStartBtn')).toBeHidden();
  await window.click('#rpModeNewBtn');
  await expect(window.locator('#rpStartBtn')).toBeVisible();
  await expect(renamed.locator('.rp-test-select')).toHaveAttribute('aria-pressed', 'false');
});
