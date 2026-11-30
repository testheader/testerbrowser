/* global testerBrowser */
import { getActiveId } from './tabs.js';
import { escHtml, mergeRecordedSteps } from './utils.js';
import { openImageOverlay } from './image-overlay.js';
import { showStatus } from './status-msg.js';
import { renderEmptyState } from './empty-state.js';
import { beginPageOverlay, endPageOverlay } from './layout.js';

let initialized = false;
let isRecording = false;
let pollInterval = null;
let currentSteps = [];
let savedTests = [];
// The session a recording is actually running on, captured once at Start —
// not re-read from getActiveId() on every poll/stop, so switching tabs
// mid-recording doesn't silently start polling/stopping a different session
// than the one the recording is actually attached to (#224).
let recordingSessionId = null;
// How many of the main process's accumulated steps (pollRecordingSteps'
// return value, which is the *full* list every time, not just new ones)
// have already been merged into currentSteps — see mergeRecordedSteps().
let receivedCount = 0;

// Step-by-step playback: when a run is paused after a step, stepAdvance
// resolves to 'next' or 'stop' via the Next/Stop buttons below.
let stepAdvance = null;
let stepStopped = false;

// #274: a run in progress (Run or Run N×) — mirrors the isRecording disable
// pattern for Start/Stop. Set for the whole runTest() call (repeat runs
// included), not just a single executeTest() pass, so Run/Run N× stay
// disabled across every run of a "Run N×" sequence, not just the first.
let isRunning = false;
// Checked between steps (not mid-playbackStep — a step already dispatched
// to the page can't be safely interrupted) and between repeat runs.
let cancelRequested = false;

export function initRecordPlayback() {
  const panel = document.getElementById('testsPanel');
  if (initialized) { refreshTestList(); return; }
  initialized = true;

  panel.innerHTML = `
    <div class="rp-modebar">
      <div class="seg" id="rpModeSeg" role="group" aria-label="Recorder view">
        <button type="button" class="seg-btn" id="rpModeNewBtn" data-mode="new" aria-pressed="false">New recording</button>
        <button type="button" class="seg-btn" id="rpModeSavedBtn" data-mode="saved" aria-pressed="false">Saved recordings</button>
      </div>
    </div>
    <div class="rp-toolbar" id="rpToolbar">
      <span class="rp-toolbar-status" id="rpToolbarStatus"></span>
      <span class="rp-spacer"></span>
      <span class="rp-toolbar-group" id="rpRecordControls">
        <input class="rp-input rp-name-input" id="rpTestName" type="text" placeholder="Test name…" aria-label="Test name" />
        <span class="status-msg" id="rpFormStatus"></span>
        <button class="net-chip" id="rpAddAssertBtn" type="button" hidden><i class="icon-badge-check" aria-hidden="true"></i>Add assertion</button>
        <button class="net-chip" id="rpDiscardBtn" type="button" hidden><i class="icon-trash-2" aria-hidden="true"></i>Discard</button>
        <button class="tb-btn-primary" id="rpStartBtn" type="button"><i class="icon-circle-dot" aria-hidden="true"></i>Start</button>
        <button class="tb-btn-primary" id="rpStopSaveBtn" type="button" hidden><i class="icon-square" aria-hidden="true"></i>Stop and save</button>
      </span>
      <span class="rp-toolbar-group" id="rpRunControls" hidden>
        <button class="net-chip" id="rpEditBtn" type="button"><i class="icon-pencil" aria-hidden="true"></i>Edit</button>
        <label class="rp-step-mode-toggle" title="Pause after each step instead of running the test straight through — useful for debugging where a script fails. Applies to Run only, not Run N×.">
          <input type="checkbox" id="rpStepModeToggle" /> Step by step
        </label>
        <input class="rp-input rp-repeat-input" id="rpRepeatInput" type="number" min="1" max="500" value="10" title="Number of times to run" aria-label="Number of times to run" />
        <button class="net-chip" id="rpRunManyBtn" type="button"><i class="icon-repeat" aria-hidden="true"></i>Run N×</button>
        <button class="net-chip" id="rpExportBtn" type="button" title="Export this test"><i class="icon-file-down" aria-hidden="true"></i>Export</button>
        <button class="net-chip" id="rpCloseBtn" type="button" title="Close"><i class="icon-x" aria-hidden="true"></i>Close</button>
        <button class="tb-btn-primary" id="rpRunBtn" type="button"><i class="icon-play" aria-hidden="true"></i>Run</button>
      </span>
      <span class="rp-toolbar-group" id="rpEditControls" hidden>
        <button class="net-chip" id="rpEditAddAssertBtn" type="button"><i class="icon-badge-check" aria-hidden="true"></i>Add assertion</button>
        <button class="net-chip" id="rpEditDiscardBtn" type="button"><i class="icon-undo-2" aria-hidden="true"></i>Discard changes</button>
        <button class="tb-btn-primary" id="rpEditSaveBtn" type="button"><i class="icon-save" aria-hidden="true"></i>Save</button>
      </span>
    </div>
    <div class="rp-wrap">
      <div class="rp-col rp-saved-col" id="rpSavedCol">
        <div class="rp-io-row">
          <button class="net-chip" id="rpExportAllBtn" type="button"><i class="icon-file-down" aria-hidden="true"></i>Export all…</button>
          <button class="net-chip" id="rpImportBtn" type="button"><i class="icon-file-up" aria-hidden="true"></i>Import…</button>
          <span class="status-msg" id="rpIoStatus"></span>
        </div>
        <div id="rpTestList" class="rp-test-list"></div>
      </div>

      <div class="rp-splitter" id="rpSplitter2" title="Drag to resize"></div>

      <div class="rp-main" tabindex="0" role="region" aria-label="Test steps">
        <div id="rpLiveSteps" class="rp-live-steps"></div>
        <div id="rpMainSaved">
          <div id="rpTestView" class="rp-test-view" hidden>
            <div id="rpRunView" class="rp-run-view">
              <div class="rp-run-header">
                <span id="rpRunTitle" class="rp-run-title"></span>
                <span class="rp-spacer"></span>
                <div id="rpStepControls" class="rp-step-controls" hidden>
                  <button class="rp-btn rp-btn-sm" id="rpNextStepBtn">Next</button>
                  <button class="rp-btn rp-btn-sm rp-btn-stop" id="rpStopStepBtn">Stop</button>
                </div>
                <button class="rp-btn rp-btn-sm rp-btn-stop" id="rpCancelBtn" hidden>Cancel</button>
              </div>
              <div class="rp-progress-bar"><div class="rp-progress-fill" id="rpProgressFill"></div></div>
              <div id="rpRunStatus" class="rp-run-status"></div>
              <div id="rpStepsList" class="rp-steps-list"></div>
              <div id="rpRepeatResults" class="rp-repeat-results" hidden></div>
            </div>
            <div id="rpEditView" class="rp-edit-view" hidden>
              <div class="rp-run-header">
                <input class="rp-input rp-edit-name" id="rpEditName" type="text" aria-label="Test name" placeholder="Test name…" />
              </div>
              <div id="rpEditSteps" class="rp-saved-steps"></div>
            </div>
          </div>
          <div id="rpRunPlaceholder" class="rp-placeholder">Select a test to run or edit it</div>
        </div>
      </div>
    </div>
  `;

  initColumnResize();

  document.querySelectorAll('#rpModeSeg .seg-btn').forEach((btn) =>
    btn.addEventListener('click', () => setRpMode(/** @type {HTMLElement} */ (btn).dataset.mode)));

  document.getElementById('rpStartBtn').addEventListener('click', () => { if (!isRecording) startRecording(); });
  document.getElementById('rpDiscardBtn').addEventListener('click', discardRecording);
  document.getElementById('rpStopSaveBtn').addEventListener('click', async () => {
    await stopRecording();
    await saveRecordedTest();
  });
  document.getElementById('rpAddAssertBtn').addEventListener('click', (e) => {
    const r = /** @type {HTMLElement} */ (e.currentTarget).getBoundingClientRect();
    showAssertionMenu(currentSteps.length - 1, r.left, r.bottom + 4, liveAssertTarget());
  });
  // Run view (the default for a selected test) and Edit view.
  document.getElementById('rpEditBtn').addEventListener('click', openEdit);
  document.getElementById('rpRunBtn').addEventListener('click', () => { if (selectedTestId) runTest(selectedTestId, 1); });
  const repeatInput = /** @type {HTMLInputElement} */ (document.getElementById('rpRepeatInput'));
  repeatInput.addEventListener('input', () => repeatInput.classList.remove('rp-input-invalid'));
  document.getElementById('rpRunManyBtn').addEventListener('click', () => {
    if (!selectedTestId) return;
    const n = parseInt(repeatInput.value, 10);
    if (!Number.isFinite(n) || n < 1) {
      repeatInput.classList.add('rp-input-invalid');
      repeatInput.focus();
      return;
    }
    repeatInput.classList.remove('rp-input-invalid');
    const clamped = Math.min(n, 500);
    repeatInput.value = String(clamped);
    runTest(selectedTestId, clamped);
  });
  document.getElementById('rpExportBtn').addEventListener('click', async () => {
    if (!selectedTestId) return;
    const result = await testerBrowser.tests.exportTests(selectedTestId);
    if (result.canceled) { showListStatus(''); return; }
    showListStatus(result.ok ? `Exported to ${result.path.split(/[\\/]/).pop()}` : (result.error || 'Export failed'));
  });
  document.getElementById('rpCloseBtn').addEventListener('click', closeTestView);
  document.getElementById('rpEditName').addEventListener('input', (e) => {
    if (editDraft) editDraft.name = /** @type {HTMLInputElement} */ (e.target).value;
  });
  document.getElementById('rpEditAddAssertBtn').addEventListener('click', (e) => {
    if (!editDraft) return;
    const r = /** @type {HTMLElement} */ (e.currentTarget).getBoundingClientRect();
    showAssertionMenu(editDraft.steps.length - 1, r.left, r.bottom + 4, editAssertTarget());
  });
  document.getElementById('rpEditDiscardBtn').addEventListener('click', discardEdit);
  document.getElementById('rpEditSaveBtn').addEventListener('click', saveEdit);
  document.getElementById('rpNextStepBtn').addEventListener('click', () => resolveStepAdvance('next'));
  document.getElementById('rpStopStepBtn').addEventListener('click', () => resolveStepAdvance('stop'));
  document.getElementById('rpCancelBtn').addEventListener('click', requestCancel);

  // #274: export/import a JSON file of saved tests — id/createdAt/updatedAt
  // are never round-tripped (export strips them; import always mints a
  // fresh id, and appends " (imported)" to the name on a collision rather
  // than overwriting an existing saved test). Mirrors Mock rules' export/
  // import (#264).
  document.getElementById('rpExportAllBtn').addEventListener('click', async () => {
    const statusEl = document.getElementById('rpIoStatus');
    const result = await testerBrowser.tests.exportTests();
    if (result.canceled) { statusEl.textContent = ''; return; }
    statusEl.textContent = result.ok
      ? `Exported to ${result.path.split(/[\\/]/).pop()}`
      : (result.error || 'Export failed');
  });
  document.getElementById('rpImportBtn').addEventListener('click', async () => {
    const statusEl = document.getElementById('rpIoStatus');
    const result = await testerBrowser.tests.importTests();
    if (result.canceled) { statusEl.textContent = ''; return; }
    if (!result.ok) { statusEl.textContent = result.error || 'Import failed'; return; }
    statusEl.textContent = result.skipped
      ? `Imported ${result.imported} test(s) (${result.skipped} skipped: ${result.firstSkipReason})`
      : `Imported ${result.imported} test(s)`;
    await refreshTestList();
  });

  renderLiveSteps();
  // Default mode: the saved list when there is one, else the recorder.
  refreshTestList().then(() => { if (rpMode === null) setRpMode(savedTests.length > 0 ? 'saved' : 'new'); });
}

// Saved recordings is two columns: the test list (a % of the panel, default
// 20%) and the selected test's steps. The splitter between them resizes the
// list; the share is saved to settings.json (recordPlaybackListWidthPct), so
// it follows the window's size instead of a fixed pixel width.
const RP_LIST_PCT_DEFAULT = 20;
const RP_LIST_PCT_MIN = 10;
const RP_LIST_PCT_MAX = 60;
const RP_MIN_SAVED = 180; // px floor for the list, however narrow the window
const RP_MIN_MAIN  = 300; // px floor for the steps column

function initColumnResize() {
  const wrap      = /** @type {HTMLElement} */ (document.querySelector('#testsPanel .rp-wrap'));
  const savedCol  = document.getElementById('rpSavedCol');
  const splitter2 = document.getElementById('rpSplitter2');

  let pct = RP_LIST_PCT_DEFAULT;
  const clampPct = (n) => Math.min(RP_LIST_PCT_MAX, Math.max(RP_LIST_PCT_MIN, n));
  const applyWidth = () => { savedCol.style.width = `max(${RP_MIN_SAVED}px, ${pct}%)`; };
  applyWidth();

  testerBrowser.settings.get().then((settings) => {
    const saved = settings?.recordPlaybackListWidthPct;
    if (typeof saved === 'number' && Number.isFinite(saved)) pct = clampPct(saved);
    applyWidth();
  }).catch(() => applyWidth());

  splitter2.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = savedCol.getBoundingClientRect().width;
    splitter2.classList.add('dragging');
    const onMove = (ev) => {
      const total = wrap.getBoundingClientRect().width;
      if (total <= 0) return;
      const maxPx = Math.max(RP_MIN_SAVED, total - RP_MIN_MAIN);
      const px = Math.max(RP_MIN_SAVED, Math.min(startW + (ev.clientX - startX), maxPx));
      pct = clampPct((px / total) * 100);
      applyWidth();
    };
    const onUp = () => {
      splitter2.classList.remove('dragging');
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      pct = Math.round(pct * 10) / 10; // the precision settings.json keeps
      applyWidth();
      testerBrowser.settings.set({ recordPlaybackListWidthPct: pct }).catch(() => {});
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  });
}

// #350: New recording and Saved recordings are two modes of one panel. Only
// the selected mode is shown; a recording or run in progress keeps going
// underneath (nothing here touches isRecording/isRunning).
/** @type {'new' | 'saved' | null} */
let rpMode = null;
function setRpMode(mode) {
  rpMode = mode === 'saved' ? 'saved' : 'new';
  const showSaved = rpMode === 'saved';
  document.getElementById('rpSavedCol').hidden = !showSaved;
  document.getElementById('rpSplitter2').hidden = !showSaved;
  // The right-hand area shows the live steps while recording, and a saved
  // test's editor / run results in Saved recordings.
  document.getElementById('rpLiveSteps').hidden = showSaved;
  document.getElementById('rpMainSaved').hidden = !showSaved;
  updateToolbarGroups();
  document.querySelectorAll('#rpModeSeg .seg-btn').forEach((b) => {
    const on = /** @type {HTMLElement} */ (b).dataset.mode === rpMode;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  });
}

// Inline status pattern used throughout the app (spoofStatus, secStatus,
// rp-run-status) instead of blocking alert()/prompt() dialogs.
function showFormStatus(msg, isError) {
  showStatus('rpFormStatus', msg, isError);
}

// #312: the toolbar is the recorder's only set of controls — Start when idle;
// Add assertion, Discard and Stop and save while recording.
function updateToolbar() {
  const status = document.getElementById('rpToolbarStatus');
  if (!status) return;
  if (isRecording) {
    const n = currentSteps.length;
    status.innerHTML = `<span class="rp-rec-dot" aria-hidden="true"></span><span class="rp-rec-label">Recording \u00b7 ${n} step${n === 1 ? '' : 's'}</span>`;
  } else if (currentSteps.length > 0) {
    status.textContent = `${currentSteps.length} recorded step${currentSteps.length === 1 ? '' : 's'} \u2014 save or discard`;
  } else {
    status.textContent = savedTests.length === 0 ? 'No saved tests' : `${savedTests.length} saved test${savedTests.length === 1 ? '' : 's'}`;
  }
  const hasSteps = isRecording || currentSteps.length > 0;
  document.getElementById('rpStartBtn').hidden = hasSteps;
  document.getElementById('rpStopSaveBtn').hidden = !hasSteps;
  document.getElementById('rpAddAssertBtn').hidden = !hasSteps;
  document.getElementById('rpDiscardBtn').hidden = !hasSteps;
}

// With nothing saved the run area becomes the shared empty state with a
// Start recording call to action; otherwise it keeps the "select a test" hint.
function updatePlaceholder() {
  const el = document.getElementById('rpRunPlaceholder');
  if (!el) return;
  if (savedTests.length === 0) {
    el.className = 'rp-placeholder rp-placeholder-empty';
    el.replaceChildren(renderEmptyState({
      icon: 'circle-dot', tone: 'err', title: 'No recorded tests yet',
      text: 'Clicks, typing and navigation in this tab become replayable steps.',
      actionLabel: 'Start recording',
      onAction: () => { if (!isRecording) startRecording(); },
    }));
  } else {
    el.className = 'rp-placeholder';
    el.textContent = 'Select a test to run or edit it';
  }
}

const STEP_ICONS = {
  navigate: 'globe', click: 'mouse-pointer-click', fill: 'keyboard', check: 'square-check',
  'wait-navigation': 'timer', 'wait-visible': 'timer',
};
function stepIcon(type) {
  return type.startsWith('assert') ? 'badge-check' : (STEP_ICONS[type] || 'circle');
}

// ─── Recording ─────────────────────────────────────────────────────────────

async function startRecording() {
  if (!getActiveId()) { showFormStatus('No active session', true); return; }
  recordingSessionId = getActiveId();
  setRpMode('new');
  isRecording = true;
  currentSteps = [];
  receivedCount = 0;
  setRecordBtns();
  renderLiveSteps();
  await testerBrowser.tests.startRecording(recordingSessionId);
  pollInterval = setInterval(async () => {
    if (!isRecording) return;
    const steps = await testerBrowser.tests.pollRecordingSteps(recordingSessionId) || [];
    currentSteps = mergeRecordedSteps(currentSteps, steps, receivedCount);
    receivedCount = steps.length;
    renderLiveSteps();
  }, 600);
}

async function stopRecording() {
  if (pollInterval) { clearInterval(pollInterval); pollInterval = null; }
  if (!isRecording) return;
  isRecording = false;
  const steps = await testerBrowser.tests.stopRecording(recordingSessionId) || [];
  currentSteps = mergeRecordedSteps(currentSteps, steps, receivedCount);
  receivedCount = steps.length;
  setRecordBtns();
  renderLiveSteps();
}

async function discardRecording() {
  if (pollInterval) { clearInterval(pollInterval); pollInterval = null; }
  const wasRecording = isRecording;
  isRecording = false;
  currentSteps = [];
  receivedCount = 0;
  setRecordBtns();
  renderLiveSteps();
  // Also stop the page-side recorder, or it keeps capturing steps that the
  // next recording on this tab would pick up.
  if (wasRecording && recordingSessionId) {
    try { await testerBrowser.tests.stopRecording(recordingSessionId); } catch {}
  }
}

async function saveRecordedTest() {
  const name = /** @type {HTMLInputElement} */ (document.getElementById('rpTestName')).value.trim() || ('Test ' + new Date().toLocaleString());
  if (currentSteps.length === 0) { showFormStatus('No steps recorded', true); return; }
  const test = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2),
    name,
    steps: currentSteps,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  await testerBrowser.tests.save(test);
  currentSteps = [];
  receivedCount = 0;
  /** @type {HTMLInputElement} */ (document.getElementById('rpTestName')).value = '';
  setRecordBtns();
  renderLiveSteps();
  await refreshTestList();
  setRpMode('saved');
  // Open the new recording straight in Edit view. A run in progress keeps
  // the right-hand side; any other unsaved edit is replaced.
  if (!isRunning) {
    editDraft = null;
    selectedTestId = null;
    selectTest(test.id);
    openEdit();
  }
}

function setRecordBtns() {
  updateToolbar();
}

function renderLiveSteps() {
  const el = document.getElementById('rpLiveSteps');
  if (!el) return;
  updateToolbar();
  if (currentSteps.length === 0) {
    if (isRecording) {
      el.innerHTML = '<div class="rp-hint">Recording… interact with the page</div>';
    } else {
      el.replaceChildren(renderEmptyState({
        icon: 'circle-dot', title: 'No steps yet',
        text: 'Clicks, typing and navigation appear here while you record.',
      }));
    }
    return;
  }
  el.innerHTML = currentSteps.map((s, i) => `
    <div class="rp-live-step" data-idx="${i}" title="Right-click to add assertion after this step">
      <span class="rp-step-num">${i + 1}</span>
      <span class="rp-step-icon${s.type.startsWith('assert') ? ' rp-step-icon-assert' : ''}"><i class="icon-${stepIcon(s.type)}" aria-hidden="true"></i></span>
      ${s.selector ? `<span class="rp-confidence-dot rp-confidence-pending" data-selector-idx="${i}" title="Checking selector…"></span>` : ''}
      ${stepRowFieldsHtml(s, i, false)}
      <button class="rp-del-step" data-idx="${i}" title="Remove step" aria-label="Remove step">×</button>
    </div>
  `).join('');

  el.querySelectorAll('.rp-live-step').forEach(row => {
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      showAssertionMenu(parseInt(row.dataset.idx, 10), /** @type {MouseEvent} */ (e).clientX, /** @type {MouseEvent} */ (e).clientY, liveAssertTarget());
    });
  });
  el.querySelectorAll('.rp-del-step').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const idx = parseInt(btn.dataset.idx, 10);
      currentSteps.splice(idx, 1);
      renderLiveSteps();
    });
  });

  refreshSelectorConfidence();
}

// Shared row content (everything between the step number/confidence dot and
// the delete button) for both the live-recording buffer (read-only spans)
// and a saved test's expanded, editable step list (inputs/select) — so the
// two views of the same TestStep object stay visually consistent instead of
// drifting into separate markup. `editable` false renders the original
// read-only spans (.rp-step-type / .rp-step-desc / .rp-step-val) unchanged;
// `editable` true renders a type <select> plus selector/url/attr/value
// <input>s, constrained to the fields sessionManager's buildPlaybackScript
// actually understands for that step's type (STEP_TYPE_DEFS).
function stepRowFieldsHtml(step, idx, editable) {
  const isAssertType = step.type.startsWith('assert');
  const isCheckType = step.type === 'check';
  if (!editable) {
    const typeLabel = isCheckType ? (step.value ? 'check ☑' : 'uncheck ☐') : step.type;
    return `
      <span class="rp-step-type ${isAssertType ? 'rp-type-assert' : ''}">${escHtml(typeLabel)}</span>
      <span class="rp-step-desc">${escHtml(step.selector || step.url || step.description || '')}</span>
      ${step.value && !step.sensitive && !isCheckType ? `<span class="rp-step-val">${escHtml(String(step.value).slice(0, 40))}</span>` : ''}
      ${step.sensitive ? '<span class="rp-step-val">[hidden]</span>' : ''}
    `;
  }
  const def = STEP_TYPE_DEFS[step.type] || {};
  const typeOptions = Object.keys(STEP_TYPE_DEFS)
    .map(t => `<option value="${t}" ${t === step.type ? 'selected' : ''}>${t}</option>`)
    .join('');
  const showSelectorInput = def.needsSelector || def.needsUrl;
  const selectorField = def.needsUrl ? 'url' : 'selector';
  const selectorValue = def.needsUrl ? (step.url || '') : (step.selector || '');
  return `
    <select class="rp-input rp-step-type rp-step-field" data-step-idx="${idx}" data-field="type">${typeOptions}</select>
    ${showSelectorInput
      ? `<input class="rp-input rp-step-desc rp-step-field" data-step-idx="${idx}" data-field="${selectorField}" value="${escHtml(selectorValue)}" placeholder="${def.needsUrl ? 'URL' : 'CSS selector'}" />`
      : '<span class="rp-step-desc"></span>'}
    ${def.needsAttr
      ? `<input class="rp-input rp-step-val rp-step-field" data-step-idx="${idx}" data-field="attr" value="${escHtml(step.attr || '')}" placeholder="Attribute" />`
      : ''}
    ${isCheckType
      ? `<label class="rp-step-check-editor"><input type="checkbox" class="rp-step-field" data-step-idx="${idx}" data-field="value" ${step.value ? 'checked' : ''} /> checked</label>`
      : def.needsValue
        ? `<input class="rp-input rp-step-val rp-step-field" data-step-idx="${idx}" data-field="value" value="${step.sensitive ? '' : escHtml(step.value || '')}" placeholder="${step.sensitive ? '[hidden] — type to replace' : (def.valuePlaceholder || 'Value')}" />`
        : ''}
    <button class="rp-saved-step-del" data-step-idx="${idx}" title="Delete step" aria-label="Delete step">×</button>
  `;
}

// ─── Selector confidence ────────────────────────────────────────────────────
// For each live-recorded step with a selector, queries how many elements on
// the current page it matches, so a fragile selector (0 = broken, 2+ =
// ambiguous) is visible while recording rather than discovered later at
// playback time. Exported so ipc-events.js's session:navigated handler (the
// one place allowed to call testerBrowser.sessions.onNavigated — it's a
// single-listener IPC binding) can trigger a re-check after navigation.
export async function refreshSelectorConfidence() {
  const el = document.getElementById('rpLiveSteps');
  if (!el || !getActiveId()) return;
  const dots = [.../** @type {NodeListOf<HTMLElement>} */ (el.querySelectorAll('.rp-confidence-dot'))];
  for (const dot of dots) {
    const idx = parseInt(dot.dataset.selectorIdx, 10);
    const step = currentSteps[idx];
    if (!step?.selector) continue;
    const count = await testerBrowser.tests.countSelectorMatches(getActiveId(), step.selector).catch(() => -1);
    // The steps list (and thus the DOM) may have changed while this awaited.
    if (!document.body.contains(dot)) continue;
    dot.classList.remove('rp-confidence-pending');
    if (count === 1) {
      dot.classList.add('rp-confidence-green');
      dot.title = '1 match — unique and reliable';
    } else if (count >= 2 && count <= 5) {
      dot.classList.add('rp-confidence-yellow');
      dot.title = `${count} matches — ambiguous, may click the wrong element`;
    } else {
      dot.classList.add('rp-confidence-red');
      dot.title = count === 0 ? '0 matches — selector is broken on this page'
        : count > 5 ? `${count} matches — too broad`
        : 'Invalid selector or page unavailable';
    }
  }
}

// ─── Assertion insertion ─────────────────────────────────────────────────────

const ASSERT_TYPES = [
  { type: 'assert-visible',     label: 'Assert: element visible',      needsSelector: true,  needsValue: false },
  { type: 'assert-not-visible', label: 'Assert: element not visible',  needsSelector: true,  needsValue: false },
  { type: 'assert-text',        label: 'Assert: element contains text', needsSelector: true,  needsValue: true,  valuePlaceholder: 'Expected text' },
  { type: 'assert-value',       label: 'Assert: input has value',      needsSelector: true,  needsValue: true,  valuePlaceholder: 'Expected value' },
  { type: 'assert-url',         label: 'Assert: URL contains',         needsSelector: false, needsValue: true,  valuePlaceholder: 'URL substring' },
  { type: 'assert-enabled',     label: 'Assert: element enabled',      needsSelector: true,  needsValue: false },
  { type: 'assert-attr',        label: 'Assert: attribute equals',     needsSelector: true,  needsValue: true,  needsAttr: true, valuePlaceholder: 'Expected value' },
  { type: 'wait-visible',       label: 'Wait: element visible',        needsSelector: true,  needsValue: false },
];

// The full set of step types the playback engine (sessionManager's
// buildPlaybackScript) actually understands, for the saved-test step editor's
// type dropdown — a constrained choice rather than free text that would fail
// at run time. Built from ASSERT_TYPES plus the non-assertion action types.
const STEP_TYPE_DEFS = {
  navigate: { needsSelector: false, needsUrl: true, needsValue: false },
  click:    { needsSelector: true,  needsValue: false },
  fill:     { needsSelector: true,  needsValue: true, valuePlaceholder: 'Value to type' },
  check:    { needsSelector: true,  needsValue: true },
  ...Object.fromEntries(ASSERT_TYPES.map(a => [a.type, { needsSelector: a.needsSelector, needsValue: a.needsValue, needsAttr: a.needsAttr, valuePlaceholder: a.valuePlaceholder }])),
  'wait-navigation': { needsSelector: false, needsValue: false },
};

let assertMenuInsertIdx = -1;

// The page is a native view painted above this HTML, so the assertion menu,
// the assertion dialog and the password prompt would sit under it wherever
// they overlap the page. While any of them is open the view is swapped for a
// snapshot (layout.js's page overlay, as the app menu does). Released on the
// next tick so the menu → dialog hand-off doesn't flash the page back.
const RP_OVERLAY_IDS = ['rpAssertMenu', 'rpAssertDlg', 'rpSensitiveDlg'];
let rpOverlayHeld = false;
function holdPageOverlay() {
  if (rpOverlayHeld) return;
  rpOverlayHeld = true;
  beginPageOverlay();
}
function releasePageOverlaySoon() {
  setTimeout(() => {
    if (!rpOverlayHeld || RP_OVERLAY_IDS.some((id) => document.getElementById(id))) return;
    rpOverlayHeld = false;
    endPageOverlay();
  }, 0);
}

/**
 * Where a new assertion goes: the live recording or a saved test being
 * edited. `getSteps` is read when the assertion is added (not when the menu
 * opens) because a recording poll replaces the currentSteps array.
 * @typedef {{ getSteps: () => any[], onChange: () => void | Promise<void> }} AssertTarget
 */
/** @type {AssertTarget | null} */
let assertTarget = null;

/** @returns {AssertTarget} */
function liveAssertTarget() {
  return { getSteps: () => currentSteps, onChange: renderLiveSteps };
}

/** @returns {AssertTarget} */
function editAssertTarget() {
  return { getSteps: () => editDraft?.steps || [], onChange: renderEditView };
}

function showAssertionMenu(afterIdx, x, y, target) {
  removeAssertionMenu();
  assertMenuInsertIdx = afterIdx;
  assertTarget = target;

  const menu = document.createElement('div');
  menu.id = 'rpAssertMenu';
  menu.className = 'rp-assert-menu';
  menu.style.cssText = `position:fixed;left:${x}px;top:${y}px;z-index:9999`;
  menu.innerHTML = `
    <div class="rp-assert-menu-title">Add assertion after step ${afterIdx + 1}</div>
    ${ASSERT_TYPES.map((a, i) => `<div class="rp-assert-menu-item" data-i="${i}">${a.label}</div>`).join('')}
  `;
  document.body.appendChild(menu);
  holdPageOverlay();
  // The Record panel sits at the bottom of the window, so a menu opened below
  // a button there would run off-screen — keep it inside the viewport.
  const mr = menu.getBoundingClientRect();
  const margin = 4;
  if (mr.bottom > window.innerHeight - margin) menu.style.top = `${Math.max(margin, window.innerHeight - mr.height - margin)}px`;
  if (mr.right > window.innerWidth - margin) menu.style.left = `${Math.max(margin, window.innerWidth - mr.width - margin)}px`;

  menu.querySelectorAll('.rp-assert-menu-item').forEach(item => {
    item.addEventListener('click', () => {
      const def = ASSERT_TYPES[parseInt(item.dataset.i, 10)];
      removeAssertionMenu();
      showAssertionDialog(assertMenuInsertIdx, def);
    });
  });

  setTimeout(() => document.addEventListener('click', removeAssertionMenu, { once: true }), 0);
}

function removeAssertionMenu() {
  document.getElementById('rpAssertMenu')?.remove();
  releasePageOverlaySoon();
}

function showAssertionDialog(afterIdx, def) {
  removeAssertionDialog();
  const dlg = document.createElement('div');
  dlg.id = 'rpAssertDlg';
  dlg.className = 'rp-assert-dlg';
  dlg.innerHTML = `
    <div class="rp-assert-dlg-inner">
      <div class="rp-assert-dlg-title">${def.label}</div>
      ${def.needsSelector ? `<input class="rp-input" id="rpAssertSel" placeholder="CSS selector" />` : ''}
      ${def.needsAttr     ? `<input class="rp-input" id="rpAssertAttr" placeholder="Attribute name" />` : ''}
      ${def.needsValue    ? `<input class="rp-input" id="rpAssertVal" placeholder="${def.valuePlaceholder || 'Value'}" />` : ''}
      <span class="rp-assert-dlg-status" id="rpAssertDlgStatus"></span>
      <div class="rp-assert-dlg-btns">
        <button class="rp-btn" id="rpAssertOk">Add</button>
        <button class="rp-btn" id="rpAssertCancel">Cancel</button>
      </div>
    </div>
  `;
  document.body.appendChild(dlg);
  holdPageOverlay();

  document.getElementById('rpAssertOk').addEventListener('click', () => {
    const selector  = def.needsSelector ? (/** @type {HTMLInputElement} */ (document.getElementById('rpAssertSel'))?.value.trim() || '') : undefined;
    const attr      = def.needsAttr     ? (/** @type {HTMLInputElement} */ (document.getElementById('rpAssertAttr'))?.value.trim() || '') : undefined;
    const value     = def.needsValue    ? (/** @type {HTMLInputElement} */ (document.getElementById('rpAssertVal'))?.value.trim() || '') : undefined;
    const dlgStatus = document.getElementById('rpAssertDlgStatus');
    if (def.needsSelector && !selector) { dlgStatus.textContent = 'Selector required'; return; }
    if (def.needsValue    && !value)    { dlgStatus.textContent = 'Value required'; return; }

    const step = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2),
      type: def.type,
      selector,
      value,
      attr,
      timestamp: Date.now(),
      description: def.label,
    };
    const target = assertTarget || liveAssertTarget();
    target.getSteps().splice(afterIdx + 1, 0, step);
    removeAssertionDialog();
    target.onChange();
  });

  document.getElementById('rpAssertCancel').addEventListener('click', removeAssertionDialog);
  /** @type {HTMLInputElement} */ (document.getElementById('rpAssertSel'))?.focus();
}

function removeAssertionDialog() {
  document.getElementById('rpAssertDlg')?.remove();
  releasePageOverlaySoon();
}

// ─── Test list ──────────────────────────────────────────────────────────────

// The saved test shown on the right (Run view by default), and — while Edit
// view is open — an unsaved working copy of it. Nothing is written until Save.
let selectedTestId = null;
/** @type {{ testId: string, name: string, steps: any[] } | null} */
let editDraft = null;
// Whether the Run view's step list holds results of a run (as opposed to the
// plain list of the selected test's steps).
let hasRunResults = false;

async function refreshTestList() {
  try { savedTests = (await testerBrowser.tests.list()) || []; } catch { savedTests = []; }
  if (selectedTestId && !savedTests.some(t => t.id === selectedTestId)) {
    selectedTestId = null;
    editDraft = null;
  }
  renderTestList();
  renderTestView();
  updateToolbar();
  updatePlaceholder();
}

function showListStatus(msg) {
  const el = document.getElementById('rpIoStatus');
  if (el) el.textContent = msg;
}

function renderTestList() {
  const el = document.getElementById('rpTestList');
  if (!el) return;
  if (savedTests.length === 0) {
    el.innerHTML = '';
    return;
  }
  el.innerHTML = savedTests.map(t => `
    <div class="rp-test-item${t.id === selectedTestId ? ' selected' : ''}" data-id="${t.id}">
      <button type="button" class="rp-test-select" data-id="${t.id}" aria-pressed="${t.id === selectedTestId}">
        <span class="rp-test-name">${escHtml(t.name)}</span>
        <span class="rp-test-meta">${t.steps.length} steps</span>
      </button>
      <button class="rp-btn rp-btn-sm rp-btn-del" data-id="${t.id}" title="Delete test" aria-label="Delete test" ${isRunning ? 'disabled' : ''}>&#10005;</button>
    </div>
  `).join('');

  el.querySelectorAll('.rp-test-select').forEach(btn => {
    btn.addEventListener('click', () => selectTest(/** @type {HTMLElement} */ (btn).dataset.id));
  });
  el.querySelectorAll('.rp-btn-del').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = /** @type {HTMLElement} */ (btn).dataset.id;
      if (editDraft?.testId === id) editDraft = null;
      if (selectedTestId === id) selectedTestId = null;
      await testerBrowser.tests.delete(id);
      await refreshTestList();
    });
  });
}

// Selecting a test shows it in Run view. Blocked while a run is going or an
// edit is unsaved, so neither is lost by a stray click.
function selectTest(testId) {
  if (testId === selectedTestId) return;
  if (isRunning) { showListStatus('Wait for the run to finish, or cancel it'); return; }
  if (editDraft) { showListStatus('Save or discard your changes first'); return; }
  showListStatus('');
  selectedTestId = testId;
  resetRunResults();
  renderTestList();
  renderTestView();
}

function closeTestView() {
  if (isRunning || editDraft) return;
  selectedTestId = null;
  renderTestList();
  renderTestView();
}

function resetRunResults() {
  hasRunResults = false;
  document.getElementById('rpRunStatus').textContent = '';
  document.getElementById('rpProgressFill').style.width = '0%';
  document.getElementById('rpRepeatResults').hidden = true;
  document.getElementById('rpStepControls').hidden = true;
}

// The top toolbar shows the recorder's controls in New recording, and the
// selected test's Run view or Edit view controls in Saved recordings.
function updateToolbarGroups() {
  const record = document.getElementById('rpRecordControls');
  if (!record) return;
  const saved = rpMode === 'saved';
  const hasTest = saved && savedTests.some(t => t.id === selectedTestId);
  const editing = hasTest && !!editDraft && editDraft.testId === selectedTestId;
  record.hidden = saved;
  document.getElementById('rpRunControls').hidden = !hasTest || editing;
  document.getElementById('rpEditControls').hidden = !editing;
}

function renderTestView() {
  const view = document.getElementById('rpTestView');
  if (!view) return;
  const test = savedTests.find(t => t.id === selectedTestId);
  view.hidden = !test;
  document.getElementById('rpRunPlaceholder').hidden = !!test;
  updateToolbarGroups();
  if (!test) { editDraft = null; updateToolbarGroups(); return; }
  const editing = !!editDraft && editDraft.testId === test.id;
  document.getElementById('rpRunView').hidden = editing;
  document.getElementById('rpEditView').hidden = !editing;
  if (editing) {
    renderEditView();
  } else {
    // The closed editor's rows would otherwise linger as hidden .rp-live-step rows.
    document.getElementById('rpEditSteps').replaceChildren();
    renderRunView(test);
  }
}

function renderRunView(test) {
  if (!isRunning) document.getElementById('rpRunTitle').textContent = test.name;
  if (!hasRunResults) {
    const list = document.getElementById('rpStepsList');
    list.innerHTML = test.steps.length === 0
      ? '<div class="rp-hint">No steps.</div>'
      : test.steps.map((step, i) => `<div class="rp-step-row rp-step-preview"><span class="rp-step-num">${i + 1}</span><span class="rp-step-type">${escHtml(step.type)}</span><span class="rp-step-desc">${escHtml(step.selector || step.url || step.description || '')}</span></div>`).join('');
  }
  updateRunButtons();
}

function updateRunButtons() {
  for (const id of ['rpEditBtn', 'rpRunBtn', 'rpRunManyBtn', 'rpRepeatInput', 'rpCloseBtn']) {
    const el = /** @type {HTMLButtonElement | HTMLInputElement | null} */ (document.getElementById(id));
    if (el) el.disabled = isRunning;
  }
  const cancel = document.getElementById('rpCancelBtn');
  if (cancel) cancel.hidden = !isRunning;
}

// ─── Edit view ──────────────────────────────────────────────────────────────

function openEdit() {
  const test = savedTests.find(t => t.id === selectedTestId);
  if (!test || isRunning) return;
  editDraft = { testId: test.id, name: test.name, steps: JSON.parse(JSON.stringify(test.steps)) };
  /** @type {HTMLInputElement} */ (document.getElementById('rpEditName')).value = test.name;
  showListStatus('');
  renderTestView();
}

function discardEdit() {
  editDraft = null;
  showListStatus('');
  renderTestView();
}

async function saveEdit() {
  if (!editDraft) return;
  const test = savedTests.find(t => t.id === editDraft.testId);
  if (!test) { editDraft = null; renderTestView(); return; }
  const updated = {
    ...test,
    name: editDraft.name.trim() || test.name,
    steps: editDraft.steps,
    updatedAt: Date.now(),
  };
  await testerBrowser.tests.save(updated);
  editDraft = null;
  hasRunResults = false;
  showListStatus('');
  await refreshTestList();
}

// Renders the draft's steps as editable rows (reusing the shared .rp-live-step
// row shell and stepRowFieldsHtml's editable branch), with a per-step delete
// button distinct from both the live-recording buffer's .rp-del-step and the
// whole-test .rp-btn-del, to avoid any class collision between the three.
function renderSavedStepsHtml(test) {
  if (test.steps.length === 0) return '<div class="rp-hint">No steps.</div>';
  return test.steps.map((s, i) => `
    <div class="rp-live-step" data-step-idx="${i}" title="Right-click to add assertion after this step">
      <span class="rp-step-num">${i + 1}</span>
      ${stepRowFieldsHtml(s, i, true)}
    </div>
  `).join('');
}

function renderEditView() {
  const container = document.getElementById('rpEditSteps');
  if (!editDraft || !container) return;
  container.innerHTML = renderSavedStepsHtml(editDraft);
  container.querySelectorAll('.rp-live-step').forEach(row => {
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      showAssertionMenu(parseInt(/** @type {HTMLElement} */ (row).dataset.stepIdx, 10), /** @type {MouseEvent} */ (e).clientX, /** @type {MouseEvent} */ (e).clientY, editAssertTarget());
    });
  });
  wireSavedStepEditors(editDraft, container);
}

function wireSavedStepEditors(draft, container) {
  container.querySelectorAll('.rp-step-field').forEach(field => {
    field.addEventListener('change', () => handleSavedStepFieldChange(draft, field));
  });
  container.querySelectorAll('.rp-saved-step-del').forEach(btn => {
    btn.addEventListener('click', () => handleSavedStepDelete(draft, parseInt(btn.dataset.stepIdx, 10)));
  });
}

function handleSavedStepFieldChange(draft, field) {
  const idx = parseInt(field.dataset.stepIdx, 10);
  const step = draft.steps[idx];
  if (!step) return;

  if (field.dataset.field === 'type') {
    step.type = field.value;
    // Clear whichever fields the new type doesn't use, so a stale selector
    // from before a type change (e.g. click → assert-url) doesn't silently
    // linger unused, or worse, get re-used if the type is changed back.
    const def = STEP_TYPE_DEFS[step.type] || {};
    if (!def.needsSelector) delete step.selector;
    if (!def.needsUrl) delete step.url;
    if (!def.needsAttr) delete step.attr;
    if (!def.needsValue) { delete step.value; step.sensitive = false; }
    // A leftover string value from before the switch (e.g. from 'fill')
    // would otherwise render as a misleadingly truthy checkbox state.
    if (step.type === 'check') step.value = typeof step.value === 'boolean' ? step.value : false;
  } else if (field.dataset.field === 'value') {
    if (field.type === 'checkbox') {
      step.value = field.checked;
    } else if (step.sensitive && field.value === '') {
      // A sensitive step's value field is rendered empty (masked); leaving
      // it empty and blurring away must not overwrite the real value with
      // '' — only a non-empty edit replaces it, and it stays sensitive/masked.
    } else {
      step.value = field.value;
    }
  } else {
    step[field.dataset.field] = field.value;
  }
  renderEditView();
}

function handleSavedStepDelete(draft, idx) {
  draft.steps.splice(idx, 1);
  renderEditView();
}

// ─── Playback ───────────────────────────────────────────────────────────────

function waitForStepAdvance() {
  document.getElementById('rpStepControls').hidden = false;
  return new Promise((resolve) => { stepAdvance = resolve; });
}

function resolveStepAdvance(action) {
  if (!stepAdvance) return;
  document.getElementById('rpStepControls').hidden = true;
  const resolve = stepAdvance;
  stepAdvance = null;
  if (action === 'stop') stepStopped = true;
  resolve(action);
}

// #242: a password 'fill' step's saved value is always the literal
// placeholder '[hidden]' — nothing is stored anywhere. Every Run (including
// each repeat of a Run N×, which all reuse the one value typed here) needs
// the tester to supply the real value up front rather than have the
// recorded run type '[hidden]' into the field. Resolves a Map<stepId,
// string> of the values typed, or null if the tester cancelled the run
// entirely. Resolves an empty Map immediately when the test has no
// sensitive steps, without showing anything.
function promptForSensitiveValues(steps) {
  const sensitiveSteps = steps.filter(s => s.sensitive);
  if (sensitiveSteps.length === 0) return Promise.resolve(new Map());

  return new Promise((resolve) => {
    const dlg = document.createElement('div');
    dlg.id = 'rpSensitiveDlg';
    dlg.className = 'rp-assert-dlg';
    dlg.innerHTML = `
      <div class="rp-assert-dlg-inner">
        <div class="rp-assert-dlg-title">This test types into ${sensitiveSteps.length} password field${sensitiveSteps.length === 1 ? '' : 's'}</div>
        <div class="rp-hint">Nothing is saved with the test — type the real value${sensitiveSteps.length === 1 ? '' : 's'} for this run.</div>
        ${sensitiveSteps.map((s, i) => `
          <label class="rp-step-desc" for="rpSensitiveInput-${i}">${escHtml(s.selector || 'password field')}</label>
          <input class="rp-input" type="password" id="rpSensitiveInput-${i}" data-step-id="${escHtml(s.id)}" autocomplete="off" />
        `).join('')}
        <div class="rp-assert-dlg-btns">
          <button class="rp-btn" id="rpSensitiveContinue">Continue</button>
          <button class="rp-btn" id="rpSensitiveCancel">Cancel</button>
        </div>
      </div>
    `;
    document.body.appendChild(dlg);
    holdPageOverlay();

    const cleanup = () => { dlg.remove(); releasePageOverlaySoon(); };
    document.getElementById('rpSensitiveContinue').addEventListener('click', () => {
      const values = new Map();
      dlg.querySelectorAll('input[data-step-id]').forEach((/** @type {HTMLInputElement} */ input) => {
        values.set(input.dataset.stepId, input.value);
      });
      cleanup();
      resolve(values);
    });
    document.getElementById('rpSensitiveCancel').addEventListener('click', () => {
      cleanup();
      resolve(null);
    });
    dlg.querySelector('input')?.focus();
  });
}

// #274: resolved between steps/runs, never mid-playbackStep — a step
// already dispatched to the page can't be safely interrupted.
function requestCancel() {
  if (!isRunning) return;
  cancelRequested = true;
}

async function runTest(testId, runCount) {
  // Run/Run N× are disabled in the DOM while a run is in progress, but this
  // guards the same invariant at the call site — e.g. against a click that
  // slipped in before the disabled attribute's re-render landed.
  if (isRunning) return;
  const test = savedTests.find(t => t.id === testId);
  if (!test) return;
  const sessionId = getActiveId();
  if (!sessionId) { showFormStatus('No active session', true); return; }

  const sensitiveValues = await promptForSensitiveValues(test.steps);
  if (sensitiveValues === null) return; // tester cancelled the run

  isRunning = true;
  cancelRequested = false;
  renderTestList(); // disables delete while this run is active
  updateRunButtons();

  // #259: the main process has no other signal marking a run's start/end (a
  // run is just a sequence of individual session:playbackStep calls) but
  // needs one to avoid auto-installing an update mid-run — always cleared,
  // even if a step throws, so a failed run can't wedge isBusy() permanently.
  await testerBrowser.tests.setPlaybackActive(sessionId, true);
  try {
    await runTestSteps(test, runCount, sensitiveValues);
  } finally {
    await testerBrowser.tests.setPlaybackActive(sessionId, false);
    isRunning = false;
    cancelRequested = false;
    renderTestList();
    updateRunButtons();
  }
}

async function runTestSteps(test, runCount, sensitiveValues) {
  setRpMode('saved');
  hasRunResults = true;

  document.getElementById('rpRunTitle').textContent = test.name + (runCount > 1 ? ` (0/${runCount})` : '');
  document.getElementById('rpRunStatus').textContent = 'Starting…';
  document.getElementById('rpProgressFill').style.width = '0%';
  document.getElementById('rpStepsList').innerHTML = '';
  document.getElementById('rpRepeatResults').hidden = true;
  document.getElementById('rpStepControls').hidden = true;

  // Step-by-step only makes sense for a single run — Run N× is for flake
  // detection and always executes straight through regardless of the toggle.
  const stepByStep = runCount === 1 && /** @type {HTMLInputElement} */ (document.getElementById('rpStepModeToggle')).checked;
  stepStopped = false;

  const allRunResults = [];
  let passed = 0;
  let failed = 0;
  let cancelled = false;

  for (let run = 0; run < runCount; run++) {
    if (cancelRequested) {
      cancelled = true;
      document.getElementById('rpRunStatus').textContent = `Cancelled after step 0/${test.steps.length}`;
      break;
    }
    if (runCount > 1) {
      document.getElementById('rpRunTitle').textContent = `${test.name} (${run + 1}/${runCount})`;
    }
    // Repeat runs otherwise execute back-to-back with no reset in between —
    // if the test's own first step isn't a navigate, run 2..N would run
    // against whatever DOM state the previous run left behind, producing
    // false FLAKY verdicts that are really state bleed, not real flakiness.
    // This reloads whatever URL is *currently* active, not necessarily the
    // test's original recorded start URL, so a multi-page test won't be
    // fully reset by a plain reload — an accepted scope limit for now.
    if (run > 0 && test.steps[0]?.type !== 'navigate') {
      await testerBrowser.sessions.reload(getActiveId());
    }
    const result = await executeTest(test, runCount > 1, stepByStep, sensitiveValues);
    allRunResults.push(result);
    if (result.passed) passed++; else failed++;
    if (runCount > 1) {
      document.getElementById('rpProgressFill').style.width = `${Math.round((run + 1) / runCount * 100)}%`;
    }
    if (result.cancelled) { cancelled = true; break; }
  }

  // A cancellation's own "Cancelled after step N/M" status (set inside
  // executeTest, or by the between-runs check above) is the final word on
  // this run — a repeat-count summary showing partial pass/fail counts
  // would read as if the run completed normally instead of being stopped.
  if (runCount > 1 && !cancelled) {
    showRepeatResults(test, allRunResults, passed, failed, runCount);
  }
}

// A sensitive step's stored value is always the placeholder '[hidden]' — for
// actual playback, substitute the real value the tester typed into the
// pre-run prompt onto a *copy* of the step, never mutating (and so never
// persisting) the saved test's own step object.
function stepForPlayback(step, sensitiveValues) {
  if (!step.sensitive) return step;
  return { ...step, value: sensitiveValues?.get(step.id) ?? '' };
}

async function executeTest(test, silent, stepByStep = false, sensitiveValues = new Map()) {
  const sessionId = getActiveId();
  const stepEls = document.getElementById('rpStepsList');
  if (!silent) stepEls.innerHTML = '';

  const stepResults = [];
  let failed = false;
  let stopped = false;
  let cancelled = false;
  let currentRow = null;

  for (let i = 0; i < test.steps.length; i++) {
    // Checked between steps only — a step already dispatched via
    // playbackStep can't be safely interrupted mid-flight (#274).
    if (cancelRequested) {
      cancelled = true;
      document.getElementById('rpRunStatus').textContent = `Cancelled after step ${i}/${test.steps.length}`;
      break;
    }
    const step = test.steps[i];
    const pct = Math.round((i / test.steps.length) * 100);
    document.getElementById('rpProgressFill').style.width = `${pct}%`;
    document.getElementById('rpRunStatus').textContent = `Step ${i + 1}/${test.steps.length}: ${step.type} ${step.selector || step.url || ''}`;

    if (!silent) {
      const row = document.createElement('div');
      row.className = 'rp-step-row rp-step-running';
      row.innerHTML = `<span class="rp-step-num">${i + 1}</span><span class="rp-step-type">${step.type}</span><span class="rp-step-desc">${escHtml(step.selector || step.url || step.description || '')}</span><span class="rp-step-status">…</span>`;
      stepEls.appendChild(row);
      stepEls.scrollTop = stepEls.scrollHeight;

      const result = await testerBrowser.tests.playbackStep(sessionId, stepForPlayback(step, sensitiveValues));
      row.classList.remove('rp-step-running');
      row.classList.add(result.success ? 'rp-step-pass' : 'rp-step-fail');
      // The full error (and which selector it was) gets its own readable
      // line below the row instead — this stays a short, fixed-width glyph
      // so it doesn't crowd the row.
      row.querySelector('.rp-step-status').textContent = result.success ? '✓' : '✗';

      currentRow?.classList.remove('rp-step-current');
      row.classList.add('rp-step-current');
      currentRow = row;

      stepResults.push({ step: i + 1, type: step.type, selector: step.selector, success: result.success, error: result.error });
      if (!result.success) {
        failed = true;
        document.getElementById('rpRunStatus').textContent = `Failed at step ${i + 1}: ${result.error || ''}`;
        document.getElementById('rpProgressFill').style.width = '100%';

        const errorLine = document.createElement('div');
        errorLine.className = 'rp-step-error';
        errorLine.textContent = step.selector
          ? `${result.error || 'Step failed'} (selector: ${step.selector})`
          : (result.error || 'Step failed');
        stepEls.appendChild(errorLine);

        // Bounded thumbnail (see .rp-failure-shot) — click to enlarge. The
        // base64 data lives on the <img> itself so re-clicking later (the
        // page has long since moved on) still opens the exact same shot.
        const shot = await testerBrowser.tests.captureScreenshot(sessionId);
        if (shot) {
          const img = document.createElement('img');
          img.src = `data:image/png;base64,${shot}`;
          img.className = 'rp-failure-shot';
          img.alt = `Screenshot at step ${i + 1} failure`;
          img.title = 'Click to enlarge';
          img.addEventListener('click', () => openImageOverlay(img.src));
          stepEls.appendChild(img);
        }
        break;
      }

      // Pause after every step but the last — nothing left to advance to
      // once the final step has already run.
      if (stepByStep && i < test.steps.length - 1) {
        document.getElementById('rpRunStatus').textContent =
          `Paused after step ${i + 1}/${test.steps.length} — click Next to continue`;
        const action = await waitForStepAdvance();
        if (action === 'stop' || stepStopped) { stopped = true; break; }
      }
    } else {
      const result = await testerBrowser.tests.playbackStep(sessionId, stepForPlayback(step, sensitiveValues));
      stepResults.push({ step: i + 1, type: step.type, selector: step.selector, success: result.success, error: result.error });
      if (!result.success) { failed = true; break; }
    }
  }

  if (cancelled) {
    // rpRunStatus already shows "Cancelled after step N/M" from the check above.
  } else if (stopped) {
    document.getElementById('rpRunStatus').textContent = `Stopped after step ${stepResults.length}/${test.steps.length}`;
  } else if (!failed && !silent) {
    document.getElementById('rpProgressFill').style.width = '100%';
    document.getElementById('rpRunStatus').textContent = 'All steps passed ✓';
  }

  return { passed: !failed && !stopped && !cancelled, stepResults, stopped, cancelled };
}

function showRepeatResults(test, allRunResults, passed, failed, total) {
  const pct = Math.round((passed / total) * 100);
  const isFlaky = passed < total && passed > 0;
  const status = passed === total ? 'STABLE' : (passed === 0 ? 'FAILING' : 'FLAKY');

  const stepFailMap = {};
  for (const run of allRunResults) {
    for (const sr of run.stepResults) {
      if (!sr.success) {
        const key = `Step ${sr.step} (${sr.type}${sr.selector ? ' ' + sr.selector : ''})`;
        if (!stepFailMap[key]) stepFailMap[key] = { count: 0, errors: [] };
        stepFailMap[key].count++;
        if (sr.error) stepFailMap[key].errors.push(sr.error);
      }
    }
  }

  const failedRunIndices = allRunResults.map((r, i) => r.passed ? null : i + 1).filter(x => x !== null);

  const el = document.getElementById('rpRepeatResults');
  el.hidden = false;
  el.innerHTML = `
    <div class="rp-repeat-header ${isFlaky ? 'rp-flaky' : (passed === total ? 'rp-stable' : 'rp-failing')}">
      ${escHtml(test.name)} — ${status}
    </div>
    <div class="rp-repeat-summary">
      <span>Runs: <b>${total}</b></span>
      <span>Passed: <b>${passed}</b></span>
      <span>Failed: <b>${failed}</b></span>
      <span>Pass rate: <b>${pct}%</b></span>
    </div>
    ${Object.keys(stepFailMap).length > 0 ? `
      <table class="rp-fail-table">
        <thead><tr><th>Step</th><th>Failures</th><th>Sample error</th></tr></thead>
        <tbody>
          ${Object.entries(stepFailMap).map(([k, v]) => `
            <tr><td>${escHtml(k)}</td><td>${v.count}</td><td>${escHtml((v.errors[0] || '').slice(0, 80))}</td></tr>
          `).join('')}
        </tbody>
      </table>
    ` : ''}
    ${failedRunIndices.length > 0 ? `
      <div class="rp-failed-runs">Failed runs: ${failedRunIndices.join(', ')}
        <button class="rp-btn rp-btn-sm" id="rpReplayFailed">Run again</button>
      </div>
    ` : ''}
  `;

  document.getElementById('rpRunStatus').textContent = `${status}: ${passed}/${total} passed (${pct}%)`;
  document.getElementById('rpProgressFill').style.width = '100%';

  const replayBtn = document.getElementById('rpReplayFailed');
  if (replayBtn) {
    replayBtn.addEventListener('click', () => { runTest(test.id, 1); });
  }
}

// ─── Utility ────────────────────────────────────────────────────────────────

