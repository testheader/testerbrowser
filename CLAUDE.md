# TesterBrowser — project context for Claude

> **Agents:** operational context (commands, test placement, CI job graph,
> ticket workflow) lives in `.github/copilot-instructions.md` and is loaded
> automatically. This file holds the deeper reference material: the IPC channel
> table, renderer panel behaviour and keyboard shortcuts.

## What this is

Electron desktop app purpose-built for software testers. Two core features:
1. **Isolated sessions** — each tab is its own Electron `session` partition (own cookies, localStorage, cache). Sessions can be persistent or in-memory, and cloned.
2. **Always-on recording** — CDP Network + Console + Log events captured to a per-session SQLite ring buffer the moment a session is created, regardless of whether any UI panel is open.

**GitHub repo:** https://github.com/testheader/testerbrowser (public)
**Stack:** Electron, TypeScript (main + preload), plain ESM JavaScript (renderer), better-sqlite3, electron-updater, electron-builder
**Version:** see `package.json` — CI bumps it on every push, so it is never quoted here

---

## File map

```
src/main/index.ts          Main process bootstrap: app menu, autoUpdater, crash detection, and
                           the WindowRegistry (one BrowserWindow + SessionManager per window).
                           Builds the shared AppDeps bundle (getters that resolve the calling
                           window from the IPC event's sender, plus shared helpers) and calls
                           each src/main/ipc/*.ts module's register() to wire up IPC — the
                           ipcMain.handle() calls themselves no longer live here.
src/main/windowContext.ts  WindowContext ({ id, win, sessionManager, visualRegressionStore }) and
                           WindowRegistry: create / all / focused / forWebContents (a window's
                           chrome renderer or any of its tabs) / remove.
src/main/partitionState.ts State keyed by session *partition*, shared by every window's
                           SessionManager: Rules, Spoof overrides, the
                           permission store, the per-session webRequest hook set and the
                           live-tab count per partition.
src/main/sessionPersistence.ts  open-sessions.json: buildSessionsFile / parseSessionsFile. One
                           `windows[]` entry per window; notes, emulation and rules are shared
                           at the top level; a flat `sessions` array is kept for older builds;
                           the pre-multi-window shape reads as one window.
src/main/ipc/              One file per feature area, each exporting register(deps) (or
                           register(deps, extraStores) for modules with their own JsonStore),
                           registering that area's ipcMain.handle() channels. deps.ts holds the
                           shared AppDeps interface + a few cross-module store type aliases
                           (Bookmark/SavedTest/etc). sessions.ts, recording.ts, a11y.ts, rules.ts,
                           throttle.ts, emulation.ts, visualRegression.ts, downloads.ts,
                           permissions.ts, bookmarks.ts, layout.ts, settings.ts, app.ts,
                           applog.ts, jira.ts, bugreport.ts, tests.ts — grouped to match the
                           sessionManager.ts manager split below. Adding a channel: add the
                           ipcMain.handle() call to the matching module (or a new one +
                           register call in index.ts), update the IPC table below, and add the
                           matching window.testerBrowser method in src/preload/index.ts.
src/main/ipcGuard.ts       Default-deny IPC sender check, installed in index.ts before any
                           register*Ipc() call: wraps ipcMain.handle/handleOnce so every channel
                           answers only the chrome window's top frame, plus NEWTAB_CHANNELS for
                           the bundled new-tab page. Everything else (sites under test) throws.
src/main/sessionManager.ts BrowserView lifecycle, tab mgmt, CDP dispatch (Fetch.requestPaused,
                           Runtime.bindingCalled). Composes narrower manager classes — each
                           owns one feature area's state/logic and is constructed with a
                           getSession callback (resolving just enough of TestSession) rather
                           than the whole sessions Map: rulesManager.ts (storage/order of the
                           Rules list; the pure model, matching, mock/fail/rewrite builders, cookie
                           header and import validation are in rules.ts; + urlGlob.ts), snapshotManager.ts, emulationManager.ts,
                           recordingManager.ts, followAlongManager.ts, raceGate.ts (barrier behind `race` rules, shared via partitionState), a11yService.ts (methods
                           take Electron.WebContents directly, no session lookup).
                           SessionManager itself keeps only shared CDP plumbing and thin
                           id-resolving delegate methods to each manager.
src/main/*.ts (other)      Small pure/leaf modules with unit tests in __tests__/: permissionManager.ts
                           (persisted grants), deviceEmulation.ts (Spoof presets/validation),
                           networkConditions.ts, har.ts, jira.ts, testdata.ts, snapshotScripts.ts,
                           visualRegressionStore.ts, downloadManager.ts, settingsPatch.ts, jsonFile.ts
                           (JsonStore), errorLog.ts/debugLogStore.ts, idleInstall.ts, singleInstance.ts.
src/main/recorder.ts       CDP debugger → SQLite ring buffer (20 000 events/session cap)
src/main/appLogger.ts      Central app logger: log.error/warn/info/debug() fan out to the
                           in-memory ring + app-errors.json, DebugLogStore, and a rotating
                           plain-text userData/logs/main.log. Redacts URLs/tokens/sensitive
                           headers before anything is written. recordAppError() in index.ts
                           is a thin wrapper over it.
src/main/logTail.ts        Pure helpers behind the crash log's/bug report's "App log" tail:
                           readLogTail (main.log + main.log.1), capLogBlock (30k-char cap,
                           drops oldest lines), capIssueBody (60k-char issue body cap).
src/preload/index.ts       contextBridge → window.testerBrowser (full API surface); exports its
                           type as TesterBrowserApi, which types/renderer-globals.d.ts uses to
                           type the renderer's testerBrowser global
renderer/index.html        HTML shell; renderer/style.css holds the styling and the --tb-* theme tokens
renderer/newtab.{html,css,js}  Speed Dial new-tab page. Own CSP (script/style 'self', no 'unsafe-inline'); newtab.css
                           copies the --tb-* token block (newtab-csp.test.ts keeps it in sync); newtab.js is
                           not type-checked (talks to the globals src/preload/newtab.ts exposes)
renderer/*.js              Renderer logic, split into ES modules (main.js is the entry point):
                           tabs, URL bar, find, bookmarks, downloads, timeline, storage, …
test-pages/                Static HTML fixtures for testing TesterBrowser itself (cookies,
                           console/errors, network, downloads, popups, permissions, perf).
                           Dev/CI only — excluded from the packaged build automatically by
                           build.files in package.json. See test-pages/README.md.
e2e/fixtures/server.ts     Shared HTTP server serving test-pages/ + dynamic routes (status
                           codes, delay, redirects, generated downloads) for e2e tests.
.github/workflows/build.yml  CI: {typecheck,lint,unit-test} → bump-version → build-windows,
                           e2e (2 shards, starts immediately) → build-status → publish-release
scripts/release-notes.js   Changelog + release-notes generator for CI (bump-version writes CHANGELOG.md; build-status records results). Tests in scripts/__tests__/
CHANGELOG.md              One section per released version, newest first; generated by the bump-version job
```

---

## Architecture

```
Main process (Node.js / Electron)
  SessionManager
    per session: WebContentsView + Electron session partition + SessionRecorder
      SessionRecorder: CDP debugger attach → better-sqlite3 WAL writes
  IPC handlers (ipcMain.handle)

Renderer (contextIsolation: true, nodeIntegration: false)
  window.testerBrowser (contextBridge)
  Tab state: tabOrder[], mruStack[], tabFavicons{}, tabTitles{}, navState{}
  Console panel
    Network tab  — one table row per request, chips (Errors/Mock/Resilience), method + duration filters, HAR export
    Console tab  — console/log/exception rows, All/Errors/Warnings/Info/Debug level filter
    Storage tab  — cookies, localStorage, sessionStorage, IndexedDB (read-only), client-filtered
                   in-memory once fetched, optional 2 s auto-refresh while the tab is visible
  App menu (logo) — new temp tab, test data, console panel + bookmarks bar toggles, DevTools, Settings, Report bug
  pollTimeline() — 1 s interval, fetches events since lastTs
```

---

## IPC channels

| Channel | Direction | What it does |
|---|---|---|
| `sessions:list` | R→M | list metadata for all sessions |
| `sessions:create` | R→M | create WebContentsView + partition + recorder |
| `sessions:switch` | R→M | show session view in window |
| `sessions:navigate` | R→M | loadURL (auto-prepends https://) |
| `sessions:clone` | R→M | copy cookies into new session |
| `sessions:destroy` | R→M | destroy view, close SQLite |
| `sessions:rename` | R→M | rename session |
| `sessions:pin` | R→M | pin/unpin session |
| `sessions:reopen` | R→M | recreate a closed session by partition, restoring pin/notes/emulation |
| `sessions:back/forward/reload/stop` | R→M | navigation controls |
| `sessions:setZoom/resetZoom/getZoom` | R→M | zoom factor |
| `sessions:getCookies` | R→M | `session.cookies.get({})` for session partition |
| `sessions:getLocalStorage` | R→M | `executeJavaScript('JSON.stringify(localStorage)')` in active page |
| `sessions:getSessionStorage` | R→M | same, for `sessionStorage` |
| `sessions:getIndexedDB` | R→M | `executeJavaScript` runs the shared IndexedDB collector (`snapshotScripts.ts`'s `COLLECT_INDEXEDDB_SCRIPT`) in active page |
| `sessions:notes:get/set` | R→M | per-session scratch notes |
| `sessions:contextMenu` | R→M | show tab right-click menu |
| `devtools:toggle` | R→M | open/close DevTools for session |
| `find:start/stop` | R→M | findInPage / stopFindInPage |
| `recording:timeline` | R→M | query events (optional `sinceId` id cursor, `beforeId` cursor for "Load older events", `since` timestamp, `limit`) |
| `recording:status` | R→M | `{ cap, evictedAt, evictedCount }` — recorder ring-buffer cap/eviction state |
| `recording:oldestId` | R→M | lowest event id still stored for the session (`null` if empty) — lets the timeline know it's reached the beginning |
| `recording:exportHar` | R→M | build a HAR 1.2 from every stored network-* row, `dialog.showSaveDialog`, write it — `{ ok, path?, canceled?, error? }` |
| `recording:getRequestPostData` | R→M | `Network.getRequestPostData` for a request whose body CDP omitted inline (`hasPostData` without `postData`) — `{ postData? }`, undefined if the request is no longer tracked |
| `rules:moveRule` / `rules:reorderRule` | R→M | reorder a rule: one step (`'up' \| 'down'`) or drag-and-drop to an index. The list is matched in this order and the first enabled rule whose probability roll succeeds wins — always one winner |
| `rules:exportRules` | R→M | `dialog.showSaveDialog`, write `{ testerBrowserRules: 1, rules: [...] }` (no `id`/`hitCount`/`lastHitAt`, and a rewrite's cookie source session is left out — it only means something on this machine) — `{ ok, path?, canceled?, error? }` |
| `rules:importRules` | R→M | `dialog.showOpenDialog`, validate (`validateImportedRules`) and append rules with fresh ids to the active tab's partition — `{ ok, imported?, skipped?, firstSkipReason?, canceled?, error? }`. A file in the old `testerBrowserMocks` format is rejected |
| `tests:exportTests` | R→M | `dialog.showSaveDialog`, write `{ testerBrowserTests: 1, tests: [...] }` (no `id`/`createdAt`/`updatedAt`) — one saved test when a test id is passed, every saved test when omitted — `{ ok, path?, canceled?, error? }` |
| `tests:importTests` | R→M | `dialog.showOpenDialog`, validate and append tests with fresh ids (name collision appends " (imported)" rather than overwriting) — `{ ok, imported?, skipped?, firstSkipReason?, canceled?, error? }` |
| `visualRegression:listBaselines` | R→M | every saved UI-diff baseline (`userData/baselines/*.png` + sidecar JSON), newest first |
| `visualRegression:getBaseline` | R→M | one saved baseline's metadata + base64 PNG, by id |
| `visualRegression:saveBaseline` | R→M | `(name, url, base64Png)` — writes the PNG + a sidecar JSON (name/url/capture date/dimensions read from the PNG itself/empty ignoreRegions); `null` if the PNG doesn't decode |
| `visualRegression:setIgnoreRegions` | R→M | overwrite a saved baseline's `ignoreRegions` (image-pixel `{x,y,w,h}` rectangles) |
| `visualRegression:deleteBaseline` | R→M | remove a saved baseline's PNG + sidecar |
| `visualRegression:exportBaseline` | R→M | `dialog.showSaveDialog` for the PNG path, write it plus a same-basename sidecar JSON (no `id`) next to it — `{ ok, path?, canceled?, error? }` |
| `visualRegression:importBaseline` | R→M | `dialog.showOpenDialog` for a PNG, requires a same-basename sidecar JSON next to it, validates and copies both in under a fresh id — `{ ok, imported?, canceled?, error? }` |
| `visualRegression:exportDiff` | R→M | `dialog.showSaveDialog` for a PNG, write the diff image on its own (no sidecar) for a bug report — `(pngB64, suggestedName)` → `{ ok, path?, canceled?, error? }` |
| `resilience:setConditions` | R→M | per-tab `Network.emulateNetworkConditions` + `Emulation.setCPUThrottlingRate`; re-applied on `did-navigate` in case of a process swap |
| `resilience:getConditions` | R→M | the active tab's current `{ network, cpuRate }`, or `null` if never touched (unthrottled) |
| `security:pageState` | R→M | cert/connection details + mixed-content URLs for a tab's current main-frame document — `{ protocol, keyExchange, cipher, subjectName, issuer, validFrom, validTo, mixedContentUrls }`, or `null` for a scheme the lock-icon popover doesn't cover (file:, the new-tab page, …) |
| `layout:setConsoleHeight` | R→M | resize BrowserView; pass 0 to fully hide console |
| `layout:setTopBarHeight` | R→M | resize BrowserView top offset |
| `layout:setViewerVisible` | R→M | show/hide BrowserView (used by modals) |
| `layout:beginPageOverlay` | R→M | snapshot + detach the view so a dropdown (app menu, ⋯ menu) can float over the page; returns `{ dataUrl, bounds }` |
| `layout:endPageOverlay` | R→M | reattach the view once the dropdown closes |
| `download:list/open/reveal/cancel/clear` | R→M | download management |
| `permission:respond` | R→M | grant/deny browser permission request — persisted (`permissions.json`, keyed by partition+origin+permission), so a remembered grant *or* denial answers a later request without re-prompting. Exception: `openExternal` is never persisted — each request prompts with the target URL, and schemes other than mailto:/tel:/https: are denied without a prompt |
| `permission:list` | R→M | every persisted grant/denial for the active tab's partition, newest first — backs the Storage tab's Permissions section |
| `permission:revoke` | R→M | remove one persisted grant/denial (`origin`, `permission`) — reverts to "will prompt again next time" |
| `applog:tail` | R→M | last N (max 500) lines of `main.log` |
| `applog:revealFolder` | R→M | `shell.showItemInFolder()` on `main.log` |
| `bookmarks:list/add/remove` | R→M | bookmark persistence |
| `urlHistory:get/add` | R→M | URL autocomplete history |
| `app:versionInfo` | R→M | current + latest version + update status |
| `app:checkForUpdates` | R→M | trigger autoUpdater |
| `app:restartAndInstall` | R→M | quitAndInstall |
| `app:openExternal` | R→M | open a URL in the OS browser |
| `app:reportError` / `app:debugLog` / `app:getUpdateLog` | R→M | renderer error → app logger; debug-log entries (optional `afterId` cursor); updater log |
| `app:captureScreenshot` / `session:captureScreenshot` | R→M | screenshot of the app window / of a tab (`{ fullPage? }`) |
| `crash:check` / `crash:clear` | R→M | read / dismiss the previous-run crash report |
| `clipboard:write` | R→M | write text to the OS clipboard |
| `window:minimize/maximize/close/isMaximized` | R→M | custom title-bar controls — act on the sender's window |
| `window:new` | R→M | open another full TesterBrowser window (Ctrl+N, File ▸ New window, app menu) |
| `settings:get/set` | R→M | app settings (`set` takes a validated patch — `settingsPatch.ts`) |
| `theme:get/set` | R→M | colour scheme |
| `speeddial:get/set` | R→M | new-tab page tiles |
| `favicons:get` | R→M | `(urls)` → `{ [origin]: dataUrl }` — site icons cached by `faviconCache.ts` (`userData/favicons.json`, saved from persistent tabs' `page-favicon-updated`); a new-tab channel. Tiles fall back to an initial-letter tile, so the page never asks google.com |
| `bookmarks:createFolder/listFolders/move/rename/renameFolder/removeFolder` | R→M | bookmark folders (plain add/list/remove are above) |
| `sessions:setTabOrder` / `sessions:getHistory` / `sessions:getLoadedDomains` | R→M | persist tab order; per-tab navigation history; domains loaded by the tab |
| `sessions:setCookie/deleteCookie/clearCookies` | R→M | cookie editing (Storage tab) |
| `sessions:setLocalStorageKey/deleteLocalStorageKey/clearLocalStorage` | R→M | localStorage editing (Storage tab) |
| `session:setEmulation` / `session:getEmulation` | R→M | Spoof tab: device metrics, UA, geolocation, timezone, locale — per tab (`emulationManager.ts`) |
| `rules:getRules/addRule/updateRule/removeRule/toggleRule` | R→M | Rules CRUD, scoped to the tab's partition. A rule is `match` (method + URL glob + `probability` 0–1) + optional `delayMs` + one `action`: `mock` (status/body/headers/CORS), `fail` (500 / 504 / 404 / offline / garbled body), `delay`, `hang` (`failAfterMs`), `race` (`batchSize`, `giveUpAfterMs` — the **Race gate**: parks matching requests at the CDP Fetch pause until `batchSize` (2–50) have arrived from any tab on the partition, in any window, then releases them in one synchronous pass (`raceGate.ts`); `giveUpAfterMs` defaults to 10 s, max 120 s, so it can never hang the page; removing/disabling/editing the rule, or closing a tab, releases or drops what is parked; each release is its own CDP command, so expect a ~ms spread) or `rewrite` (see below). `delayMs` applies to every action except `hang`/`race`. `getRules` never sends a rewrite's cookie snapshot, only `snapshotCount`; `updateRule` returns `false` if the rule or tab is gone |
| (rewrite action) | — | `Fetch.continueRequest` with overrides: optional `url`/`method`, `headers` set on top of the original (an empty value removes one **the page set**; headers Chromium adds after the pause, such as `Accept-Language`, can be changed but not removed), `body` (undefined = keep, any string incl. `''` = full replace; the stale `Content-Length` is dropped), and `cookies`: the `Cookie` header is built from `sourcePartition`'s jar read **live at request time** (filtered to the target URL by `cookieMatchesUrl`) plus `extra` cookies on top, and **replaces the tab's own cookies entirely**. "No cookies" is sent as an explicit empty `Cookie` header — omitting it makes Chromium add the tab's jar back. When the source's last tab closes its jar is snapshotted and used from then on; the snapshot is memory-only and never written to `open-sessions.json`. What was actually sent is recorded on the request's rows as `sent` and shown in the detail pane |
| `resilience:setConditions/getConditions` | R→M | per-tab network + CPU throttling; the controls (`#resNetworkSelect`, `#resCpuSelect`, custom fields) live in Spoof › Advanced and apply immediately |
| `recording:replay` | R→M | re-issue a recorded request from the page context |
| `tests:list/save/load/delete` | R→M | saved Record/Playback tests (import/export are above) |
| `session:startRecording/stopRecording/pollRecordingSteps/getEvidenceSteps` | R→M | Record/Playback step capture |
| `session:playbackStep` / `session:setPlaybackActive` / `session:countSelectorMatches` | R→M | run one step / suppress recording during playback / count selector matches |
| `testdata:apply` | R→M | fill the page's form fields from a Test Data template |
| `followalong:start/stop/setMirrorNavigation/list` | R→M | leader→follower tab mirroring (`followAlongManager.ts`) |
| `jira:getSettings/saveSettings/fetchTicket/createIssue/addComment` | R→M | Jira integration (token never returned to the renderer; base URL must be https, and a stored token is cleared when the base URL's origin changes). `createIssue` with `linkTo` files the bug as a **subtask** of that ticket (parent's project, the project's own subtask type); if the parent is itself a subtask or has no subtask type it falls back to a standalone bug + "Relates" link. Writes send `X-Atlassian-Token: no-check` and a non-browser `User-Agent` — without both Jira answers `403 XSRF check failed`. `fetchTicket`'s payload also feeds the card's comments (latest 3) and attachments; `addComment(key, text)` posts a comment |
| `bugreport:startOAuth/signOut/hasToken/checkToken/saveToken/getDiagnostics/submit/revealScreenshot` | R→M | in-app GitHub bug reporting |
| `layout:setRightPanelWidth` | R→M | resize the right-hand detail panel |
| `session:navigated` | M→R | fired on did-navigate / did-navigate-in-page |
| `session:navState` | M→R | canBack / canForward |
| `session:titleUpdated` | M→R | page title changed |
| `session:faviconUpdated` | M→R | new favicon URL |
| `session:loading` | M→R | loading started/stopped |
| `session:loadFailed` | M→R | main-frame load failure |
| `session:zoomChanged` | M→R | zoom factor changed |
| `session:newTab` | M→R | new tab created (from window.open or middle-click) |
| `tabs:cycle` | M→R | Ctrl+Tab intercepted in BrowserView |
| `tab:action` | M→R | rename / close / notes / refresh from context menu |
| `find:result` | M→R | findInPage result (matches, activeMatch) |
| `app:shortcut` | M→R | keyboard shortcut forwarded from BrowserView |
| `update:status` | M→R | autoUpdater status |
| `show:settings` | M→R | open settings modal (from Help menu) |
| `app:broadcast` | M→R | `{ kind: 'theme' \| 'settings' \| 'bookmarks' }` — another window changed app-wide state; sent to every chrome window except the sender, which re-reads what it shows (`renderer/app-broadcast.js`) |
| `download:update` | M→R | download progress/state |
| `download:cleared` | M→R | completed downloads cleared |
| `permission:request` | M→R | browser permission prompt needed — carries `sessionId` so the prompt can name its tab (and `externalUrl` for `openExternal`), auto-denies after 60s unanswered |
| `permission:dismiss` | M→R | a pending prompt was auto-dismissed (timeout, or its tab closed) — remove it if still showing |

---

## Keyboard shortcuts

Canonical key-combo → action mapping lives in `renderer/shortcut-table.js`
(mirrored in `src/main/shortcutTable.ts` — the renderer is unbundled ESM and
can't import a TS-compiled module from `src/`, so the two can't literally
share one file; `src/main/__tests__/shortcutTableSync.test.ts` keeps them
from drifting apart). Ctrl+Tab and Ctrl+1–9 aren't flat key matches (they
carry extra data) and stay as their own branches in both
`sessionManager.ts`'s `before-input-event` handler and `renderer/shortcuts.js`.

| Keys | Behaviour |
|---|---|
| `Ctrl+T` | New tab |
| `Ctrl+N` | New window |
| `Ctrl+W` | Close tab (pinned tabs protected) |
| `Ctrl+Shift+T` | Reopen last closed tab |
| `Ctrl+Tab / Ctrl+Shift+Tab` | Cycle tabs by MRU |
| `Ctrl+1–9` | Switch to tab by position (9 = last) |
| `Ctrl+L` | Focus URL bar |
| `Ctrl+F` | Toggle find bar |
| `Ctrl+D` | Bookmark / unbookmark current page |
| `Ctrl+Shift+B` | Toggle bookmarks bar |
| `F5 / Ctrl+R` | Reload |
| `Esc` | Stop loading / close find bar |
| `F3 / Shift+F3` | Find next / previous |
| `F12` | Toggle DevTools |
| `Alt+← / Alt+→` | Back / Forward |
| `Ctrl++ / Ctrl+-` | Zoom in / out |
| `Ctrl+0` | Reset zoom |
| `Middle-click tab` | Close tab (pinned tabs protected) |
| `Middle-click link` | Open in new tab, same session partition + colour |
| `Right-click link` | Context menu: open in new tab / new window (both keep the tab's partition + colour), copy link address |
| `Right-click tab` | Context menu: rename, pin, clone, notes, close |
| `Double-click tab name` | Inline rename |
| `Drag tab` | Reorder tabs |

---

## Renderer: console panel

The console panel sits fixed at the bottom of the window. Height is drag-resizable. `layout:setConsoleHeight(0)` tells the main process to give the BrowserView the full height (console hidden).

**Tab strip** — 14 tabs in five groups (Inspect: Network, Console, Storage, A11y, Security · Compare: Network diff `#consoleTabDiff`, UI diff `#consoleTabVR`, Tools `#consoleTabTools` · Simulate: Rules, Spoof · Automate: Record `#consoleTabTests`, Follow · Connect: Jira, Debug log). Tab IDs are unchanged from before the redesign; labels are sentence case. Which tabs show is set in Settings → Tools (`consoleTabToggle-*`; Network and Console are locked on). Console, A11y and Security carry a count badge (`tab-badges.js`).

**Tools panel** (`tools.js`, `tools-logic.js`, `#toolsPanel`) — Compare, JSON, Decode / encode, Inspector and Timestamp behind one switcher. Renderer only: no IPC, nothing saved. Compare reuses `lineDiff` (its `key` option backs the ignore toggles). JSON is a validator and tree inspector (no compare) with its own parser, so large numbers are not rounded, duplicate keys are seen and errors have a line and column. Base64 decode shows images (type read from the bytes, rendered from a `data:` URL).

**Collapse** — the chevron at the right of the tab strip (`#consolePanelMinBtn`) collapses the panel to just the 39px tab strip (`layout.js`'s `applyMinimized()`, persisted in localStorage); clicking any tab while collapsed expands it. There is no panel-wide help button and panels carry no in-panel explanation text; an empty panel uses the shared `renderEmptyState()` (`empty-state.js`) with one call to action.

**Step flows** — multi-step features show a compact stepper (`flow-steps.js`'s `renderFlowSteps`) instead of explanatory text: short step labels, a tick on finished steps, and one button on the current step that reuses the feature's own handler. The current step is derived from state the feature already holds (`flow-logic.js`), so nothing is persisted or dismissed. Rules has its own guided add-rule flow (`rules-logic.js`), and UI diff's capture → compare guide keeps `vr-logic.js`'s `guideSteps`.

**Rules panel** (`rules.js`, `rules-logic.js`, `#rulesPanel`) — Mock, Fail, Delay, Hang, Race and Rewrite are one ordered list per session partition (they used to be separate Mock and Resilience tabs). A toolbar with a primary button and Export/Import, a hidden inline form (`#ruleForm`) that "New rule", a row's edit button or the **Rule** button on a request (`openRuleFromRequest`; a call with a response starts as a Mock prefilled from it, one without starts as a Fail) opens, and a table whose rows dim to 55% when disabled. The form is three steps — **Match** (method, URL pattern, "Applies to" %), **Action** (one chip per action plus that action's own settings; "Delay first" for all but hang/race), **Details** (the mock response, or what a rewrite changes) — and an action with nothing left to configure (fail, delay, hang, race) is two steps. Rows are matched top to bottom and the first rule that applies wins, so the order is the priority: drag a row by its handle (or use ▲▼) to change it. Rewrite's cookie picker lists the open sessions by name, and a rule whose source session has closed shows a "source closed" badge. Record keeps its own toolbar/form/table pattern.

**Record panel** (`record-playback.js`, `#testsPanel`) — a New recording / Saved recordings switch, then one toolbar that holds every recorder control: **Start** when idle; **Add assertion**, **Discard** and **Stop and save** while recording. In New recording the test name sits in that toolbar and the live steps fill the panel. Saved recordings is two columns: the test list (a % of the panel, default 20%, drag the splitter; saved as `recordPlaybackListWidthPct`) and the selected test's steps. Toolbar buttons use the shared `net-chip` / `tb-btn-primary` styles. Stop and save opens the new test in Edit view. In Saved recordings, clicking a test in the list shows it on the right in **Run view** (default: its steps or the last run's results) or **Edit view** (an unsaved copy — change type/selector/value, delete, add assertions; **Save** writes it, **Discard changes** drops it; both return to Run view). In Saved recordings the top toolbar holds the selected test's controls instead of Start: Edit / Run / Run N× / Step by step / Export / Close in Run view, Add assertion / Discard changes / Save in Edit view. Selecting another test is blocked while an edit is unsaved or a run is going.

**Network tab** — streams timeline events polled every 1 s via `recording:timeline`, merged into one table row per request (`network-rows.js`). Chips (Errors, Altered) are independent toggles combined with AND; a search box matches URL, headers and body; a method filter and minimum-duration filter narrow further. Selecting a row opens the detail pane (`detail-panel.js`: Headers / Response / Timing / Cookies). HAR export and clear buttons sit on the right of the toolbar.

**Console tab** — the same polled events filtered to console/log/exception rows, with an All / Errors / Warnings / Info / Debug segmented level filter, a search box and a clear button.

**Storage tab** — fetches cookies, localStorage, sessionStorage, IndexedDB and Permissions once per real refresh trigger (refresh button, tab switch, session switch, or an auto-refresh tick), then keeps that snapshot in memory: the filter input re-renders from it with no further IPC calls. Cookies have a full add/edit form (domain/name/value/path/SameSite/expiry/Secure/HttpOnly); an edit calls `setCookie` first and only removes the old cookie if its identity (name/domain/path) changed, so a failed edit never loses the original. localStorage is editable the same way it always was; sessionStorage and IndexedDB (database → object store → records, expandable) are read-only diagnostic views, reusing `snapshotScripts.ts`'s IndexedDB collector. Permissions (#276) lists every grant/denial persisted for the active tab's partition with a Revoke button per entry. An "Auto-refresh" toggle (default off) polls all five sections every 2 s, but only while the Storage tab is active and the console panel is visible. `getLocalStorage`/`getSessionStorage`/`getIndexedDB` all run `executeJavaScript` in the active page — empty for pages with no content, and scoped to whatever page is currently loaded (see Gotchas).

---

## Renderer: app menu

The logo button at the left of the title bar (`#appName`, `app-menu.js`) opens the one app menu, in three groups: **Tabs** (New temporary tab, Fill with test data), **View** (Console panel and Bookmarks bar toggles, DevTools) and **App** (Settings, Report bug). There is no separate ⋯ menu. Opening it snapshots and detaches the page view (`beginPageOverlay`); it closes on any outside click or Esc.

---

## Session colours

Each session is assigned a colour from `TAB_COLORS` in `sessionManager.ts` (10 colours, cycling). New tabs opened via middle-click or window.open inherit the **same colour** as the parent session to make session grouping visually obvious.

---

## CI / CD pipeline

Every push (by a non-bot actor) runs:

1. **typecheck**, **lint**, **unit-test** — `npm run typecheck` / `npm run lint` / `npm run test`, three separate jobs in parallel. All three must pass.
2. **bump-version** (main only, needs all three above) — parses commit message, runs `npm version [patch|minor|major]`, writes the version's section to `CHANGELOG.md` (`scripts/release-notes.js`), pushes the bump commit and a draft release whose notes are that section.
   - `feat:` → minor | `feat!:` / `BREAKING CHANGE` → major | anything else → patch
3. **build-windows** / **build-linux** — build the NSIS installer / the AppImage (with a generated `latest-linux.yml` update feed) and upload them to the draft release.
4. **e2e** — Playwright against the built app on Windows, sharded 2-way (`--shard=N/2`, `fail-fast: false`); starts immediately rather than waiting on `bump-version`, since no spec reads `package.json`'s version. A failing shard uploads its `playwright-report/`/`test-results/` (trace included) as a shard-numbered artifact.
5. **build-status** — runs after `bump-version`, `build-windows`, `build-linux` and `e2e` whatever their result, and rewrites the build-status block in the release notes with each job's result and a link to the run.
6. **publish-release** — promotes the draft to a prerelease once `bump-version`, `build-windows`, `build-linux` and every `e2e` shard are green.

`actions/setup-node` caches npm's own store (`cache: npm`) in every job that runs `npm ci`. `build-windows` and `e2e` additionally cache Electron's own binary download (`actions/cache` on `%LOCALAPPDATA%\electron\Cache`, keyed on the lockfile hash) — under `--ignore-scripts` that download happens lazily the first time `node_modules/electron` is required (by `electron-rebuild` or Playwright's `_electron.launch()`), not at `npm ci` time, so it isn't covered by npm's own cache.

---

## Development commands

```bash
npm install               # Install deps (runs electron-rebuild for better-sqlite3)
npm run typecheck         # Type-check src/ (tsconfig.json + tsconfig.tests.json) and renderer/*.js (tsconfig.renderer.json) — no output
npm run lint              # ESLint over renderer/*.js
npm test                  # Jest unit tests (src/**/__tests__/*.test.ts)
npm run test:e2e          # build + Playwright e2e
npm run build             # Compile TypeScript → dist/
npm run dev               # build + launch Electron (no auto-update, no publish)
npm run dist:win          # Full Windows installer build + publish
```

---

## Auto-update

`electron-updater` runs on startup and then every 15 minutes (packaged builds only; `updateCheck.ts`). Fetches `latest.yml` from GitHub releases and downloads in background. Once downloaded, the update installs silently when idle (`autoInstallWhenIdle`, on by default) or straight away via the About pane's "Install now". Periodic re-checks are skipped while a download is in flight or ready, so they can't reset the `downloaded` status the idle timer needs. The bump-version CI job ensures every release has a unique version number.

---

## Gotchas learned the hard way

- **`prompt()` is blocked** in Electron renderers with `contextIsolation: true` — returns null silently. Use auto-naming or inline HTML input.
- **BrowserView swallows all keyboard events** — `document.keydown` in the renderer doesn't fire when a WebContentsView has focus. Use `webContents.on('before-input-event')` to intercept and forward via IPC.
- **electron-builder defaults to draft releases** — `electron-updater` ignores drafts. Set `"releaseType": "prerelease"`.
- **electron-builder needs `GH_TOKEN`** in CI even with `--publish always` — pass as env on the npm step.
- **Calling `electron-builder` directly in workflow steps fails** — always invoke via `npm run dist:*` (or `npx electron-builder` as the workflow now does).
- **Every IPC channel is sender-checked centrally** (`src/main/ipcGuard.ts`) — handlers don't check the sender themselves. Register with `ipcMain.handle()` only (`ipcMain.on`/`once` aren't guarded, and `ipcGuard.test.ts` fails if they appear). A channel the new-tab page needs must be added to both `src/preload/newtab.ts` and `NEWTAB_CHANNELS`; the test fails if they differ.
- **Renderer JS is type-checked, and must have no `.d.ts` siblings** — `tsconfig.renderer.json` runs checkJs over `renderer/*.js` (non-strict). A `renderer/foo.d.ts` next to `foo.js` would shadow the real JS for both the checker and the unit tests (which read renderer types straight from the JS via `tsconfig.tests.json`'s `allowJs`), so document shapes with JSDoc instead. Cast DOM lookups when you use element-specific properties: `/** @type {HTMLInputElement} */ (document.getElementById('x')).value`.
- **Unit tests must live in `src/**/__tests__/`** — `jest.config.js` matches nothing else, so a stray `*.test.ts` is silently never run.
- **E2E launches need an isolated profile** — use `launchApp()` from `e2e/helpers.ts`; a shared user-data dir leaks tab state between spec files and causes run-order-dependent failures.
- **Infinite bump loop prevention** — `if: github.actor != 'github-actions[bot]'` on bump-version.
- **Build jobs must `ref: main`** after bump-version pushes — without it they'd checkout the pre-bump SHA.
- **`setConsoleHeight(0)` is special** — the method clamps to min 80px for drag-resize, but explicitly accepts 0 to fully hide the console (BrowserView fills the window).
- **`getLocalStorage`/`getSessionStorage`/`getIndexedDB` are page-scoped** — `executeJavaScript` runs in the currently loaded page's origin. Navigating to a new page changes what's visible.
- **Session colour inheritance** — when `setWindowOpenHandler` fires (window.open or middle-click), the new session is created with the parent session's `color` captured in the `createSession` closure. Context-menu "Open link in new tab" does the same.
- **Session snapshot export/import cannot restore in-memory JS/React state** — "Export snapshot…" / "Import snapshot…" (tab context menu, `sessionManager.ts`) capture cookies, localStorage, sessionStorage, IndexedDB, form field values, scroll position and `history.state`, per-frame (main frame + same-page iframes, via `WebFrameMain.framesInSubtree`). React (or any framework) component state that never gets persisted to storage is *not* restorable — there's no supported API to feed state back into arbitrary components. `snapshotScripts.ts`'s `COLLECT_FRAME_SCRIPT` will, best-effort, dump React state through the `__REACT_DEVTOOLS_GLOBAL_HOOK__` when present, but that dump is diagnostic-only (`reactState` field) and is never applied on import. Snapshot files are versioned (`version: 2`); v1 files (single implicit frame, storage inline) still import via a compatibility path in `restoreSnapshot`.
- **Rules: one winner, and `Cookie` is special** (#370) — `Fetch.requestPaused` resolves a request through exactly one rule (`pickRule`: first enabled match whose probability roll succeeds; a failed roll falls through to the next). A rewrite that means "these cookies and nothing else" must send an **explicit empty `Cookie` header** (verified in Electron: omitting it makes the network stack add the tab's own jar back, i.e. the wrong identity); overriding it with a value replaces the jar entirely. A rewrite's cookie snapshot (`RewriteCookies.snapshot`) is memory-only — keep it out of anything persisted or sent to the renderer (`stripSnapshots`). `rules:*` replaced `mock:*` / `resilience:*` rules channels with no compatibility layer; `resilience:setConditions/getConditions` (throttling) kept their names.
- **Several windows, one Electron `session` per partition** (#367) — each window has its own `SessionManager`, but an Electron session (and its `will-download`, permission and `webRequest` hooks, which allow one handler each) is shared by every tab on that partition, in any window. So those hooks are installed once per session (module-level `WeakSet`s in `downloadManager.ts`/`permissionManager.ts`, `shared.hookedPartitions` for `webRequest`) and route to the manager whose window owns the requesting `webContents`. A new session-wide hook must do the same; installing it per manager makes the last window win. Download `sessionId` is now the tab that started it (from the `will-download` `webContents`).
- **IPC handlers must resolve their window from the event** (#367) — use `getWin(e)` / `getSessionManager(e)` / `getVisualRegressionStore(e)` with the invoke event, never a module-level window. Menus, the updater and `second-instance` use `getFocusedWin()` / `registry.focused()`. A save must go through `saveAllSessions()` (`SessionManager.saveAll`), not one manager's own `saveSessions()`, or it overwrites the other windows' tabs; a closed window's tabs stay in `open-sessions.json` until quit (`closedWindowStates`).
- **`window.open` routing is by Electron's `disposition`** (#367) — no features string (`target=_blank`, `window.open(url)`, middle-click) is a tab: deny and recreate it. A features string (`'width=…'`) is a popup: `setWindowOpenHandler` returns `action: 'allow'` with `overrideBrowserWindowOptions` (opener's partition, tab preload) and a `createWindow` that opens a full window whose first tab *adopts* `options.webContents` (`createSession({ adoptView })`). Electron requires the window to be built around exactly that `webContents` (otherwise it throws "Invalid webContents"), and loads the URL itself, so the tab keeps `window.opener`. There is no "Allow real popups" setting any more.
- **Every IPC call is traced by the guard** — `installIpcGuard`'s `onCall` hook (wired in `index.ts`) logs source `ipc`: `error` when a handler throws/rejects, `warn` when it returns `{ ok: false, error }` or takes ≥ 2 s, and `debug` (only with debug mode on) for every other call, never with arguments or results. A new polled/high-frequency channel should be added to `NOISY_IPC_CHANNELS` in `index.ts`. Handlers still log their own domain context (`log.*('mock', …)`); don't duplicate the failure line the guard already writes.
- **Stalls and crashes leave a trace in `main.log`** (#210) — the main-process event-loop watchdog (`stallWatchdog.ts`), `child-process-gone`, tab `render-process-gone`/`unresponsive`/`responsive` and CDP debugger `detach` are logged. Don't `log.*` once per request or per rule hit: each call is a synchronous file rewrite, SQLite insert and file append on the main thread (`HitLogThrottle` rate-limits the Resilience hit line).

---

## Roadmap

Not tracked here — it drifts. The board is the single source of planned work:
https://github.com/users/testheader/projects/3

The visual-regression, accessibility, network-mocking, environment-diffing and
test-data panels listed here previously have all shipped
(`renderer/visual-regression.js`, `a11y.js`, `rules.js`, `diff.js`,
`testdata.js`), as have renderer ESLint and the Playwright e2e harness. Check
the board and `renderer/` before assuming a feature is missing.
