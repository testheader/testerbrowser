// Tools panel: paste-and-get-an-answer helpers. Everything runs here in the
// renderer; nothing is sent anywhere or saved.
import {
  compareTexts, pairChangedLines, splitInvisibles, formatJson, compareJson,
  base64Encode, base64Decode, urlEncode, urlDecode, decodeJwt, inspectText, convertTimestamp,
} from './tools-logic.js';
import { escHtml } from './utils.js';

const MAX_LINE_CHARS = 4000;
const MAX_FINDINGS = 500;

const TOOLS = [['compare', 'Compare'], ['json', 'JSON'], ['codec', 'Decode / encode'], ['inspect', 'Inspector'], ['time', 'Timestamp']];
const CODECS = { b64d: base64Decode, b64e: base64Encode, urld: urlDecode, urle: urlEncode };

const area = (id, label, placeholder = '') =>
  `<label class="tool-field"><span>${label}</span><textarea id="${id}" spellcheck="false" placeholder="${placeholder}"></textarea></label>`;
const button = (id, label) => `<button type="button" class="net-chip" id="${id}">${label}</button>`;

const PANES = {
  compare: `<div class="tool-inputs">${area('toolSource', 'Source')}${area('toolActual', 'Actual')}</div>
    <div class="tool-bar">
      <label><input type="checkbox" id="toolIgnoreWs" /> Ignore whitespace</label>
      <label><input type="checkbox" id="toolIgnoreCase" /> Ignore case</label>
    </div>
    <div id="toolCompareResult" aria-live="polite"></div>`,
  json: `<div class="tool-inputs">${area('toolJsonA', 'JSON')}${area('toolJsonB', 'Compare with (optional)')}</div>
    <div id="toolJsonResult" aria-live="polite"></div>`,
  codec: `<div class="tool-inputs">${area('toolCodecInput', 'Input')}</div>
    <div class="tool-bar"><label>Action <select id="toolCodecMode">
      <option value="b64d">Base64 decode</option><option value="b64e">Base64 encode</option>
      <option value="urld">URL decode</option><option value="urle">URL encode</option>
      <option value="jwt">JWT decode</option>
    </select></label></div>
    <div id="toolCodecResult" aria-live="polite"></div>`,
  inspect: `<div class="tool-inputs">${area('toolInspectInput', 'Text')}</div>
    <div id="toolInspectResult" aria-live="polite"></div>`,
  time: `<div class="tool-bar">
      <input type="text" id="toolTimeInput" aria-label="Timestamp or date" placeholder="1700000000 or 2023-11-14T22:13:20Z" spellcheck="false" />
      ${button('toolTimeNow', 'Now')}
    </div>
    <div id="toolTimeResult" aria-live="polite"></div>`,
};

const byId = (id) => document.getElementById(id);
const val = (id) => /** @type {HTMLInputElement} */ (byId(id)).value;
const checked = (id) => /** @type {HTMLInputElement} */ (byId(id)).checked;
const show = (id, html) => { byId(id).innerHTML = html; };

const note = (text, tone = '') => `<div class="tool-note ${tone}">${escHtml(text)}</div>`;
const output = (title, text) => `<div class="tool-out-title">${escHtml(title)}</div><pre class="tool-out" tabindex="0">${escHtml(text)}</pre>`;

// Hidden characters get a visible marker with their name as a tooltip.
function visible(text) {
  return splitInvisibles(text).map((s) => (s.name
    ? `<span class="tool-inv" title="${s.code} ${s.name}">${s.code}</span>`
    : escHtml(s.text))).join('');
}

function lineHtml(l) {
  if (l.type === 'gap') return `<div class="dl dl-gap">⋯ ${l.count} unchanged line${l.count === 1 ? '' : 's'}</div>`;
  const cls = l.type === '+' ? 'dl-add' : l.type === '-' ? 'dl-del' : 'dl-ctx';
  const sign = l.type === '+' ? '+' : l.type === '-' ? '&minus;' : '&nbsp;';
  const cut = (s) => (s.length > MAX_LINE_CHARS ? `${s.slice(0, MAX_LINE_CHARS)}…` : s);
  const body = l.parts && l.text.length <= MAX_LINE_CHARS
    ? `${visible(l.parts.prefix)}${l.parts.mid ? `<mark>${visible(l.parts.mid)}</mark>` : ''}${visible(l.parts.suffix)}`
    : visible(cut(l.text));
  return `<div class="dl ${cls}"><span class="dl-sign" aria-hidden="true">${sign}</span>${body}</div>`;
}

function diffHtml(diff, onlyA, onlyB) {
  if (diff.tooLarge) return note(`Different. Too large to show; the first difference is at line ${diff.firstDiffLine}.`, 'bad');
  const count = (t) => diff.lines.filter((l) => l.type === t).length;
  const n = Math.max(count('-'), count('+'));
  const more = diff.truncated ? '<div class="dl dl-gap">… diff truncated</div>' : '';
  return `${note(`Different: ${n}${diff.truncated ? '+' : ''} line${n === 1 ? '' : 's'} differ.`, 'bad')}
    <div class="tool-legend"><span class="dl-del">&minus; only in ${onlyA}</span> <span class="dl-add">+ only in ${onlyB}</span></div>
    <div class="tool-diff" role="region" aria-label="Differences" tabindex="0">${pairChangedLines(diff.lines).map(lineHtml).join('')}${more}</div>`;
}

function renderCompare() {
  const a = val('toolSource');
  const b = val('toolActual');
  if (!a && !b) return show('toolCompareResult', note('Paste a source and an actual text.'));
  const r = compareTexts(a, b, { ignoreWhitespace: checked('toolIgnoreWs'), ignoreCase: checked('toolIgnoreCase') });
  if (!r.identical) return show('toolCompareResult', diffHtml(r.diff, 'source', 'actual'));
  show('toolCompareResult', note(r.viaOptions ? 'Identical when ignoring what is ticked above.' : 'Identical', 'good'));
}

function jsonError(r, name) {
  const where = r.line ? ` at line ${r.line}, column ${r.column}` : '';
  return note(`${name}: ${r.error}${where}.`, 'bad');
}

function renderJson() {
  const a = val('toolJsonA');
  const b = val('toolJsonB');
  if (!a.trim()) return show('toolJsonResult', note('Paste JSON to validate and format it.'));
  if (!b.trim()) {
    const r = formatJson(a);
    return show('toolJsonResult', r.ok ? note('Valid JSON', 'good') + output('Formatted', r.text) : jsonError(r, 'Invalid JSON'));
  }
  const r = compareJson(a, b);
  if (!r.ok) return show('toolJsonResult', jsonError(r, r.side === 'A' ? 'First input' : 'Second input'));
  show('toolJsonResult', r.identical ? note('Identical (key order and formatting ignored)', 'good') : diffHtml(r.diff, 'first', 'second'));
}

function renderCodec() {
  const input = val('toolCodecInput');
  const mode = val('toolCodecMode');
  if (!input) return show('toolCodecResult', '');
  if (mode !== 'jwt') {
    const r = CODECS[mode](input);
    return show('toolCodecResult', r.ok ? output('Result', r.text) : note(r.error, 'bad'));
  }
  const r = decodeJwt(input);
  if (!r.ok) return show('toolCodecResult', note(r.error, 'bad'));
  const dates = r.dates.map((d) => `${d.claim}: ${d.iso}`).join('\n');
  show('toolCodecResult', note('Signature not verified.')
    + (r.expired ? note('Expired', 'bad') : '')
    + output('Header', r.header) + output('Payload', r.payload) + (dates ? output('Dates', dates) : ''));
}

function renderInspect() {
  const input = val('toolInspectInput');
  const r = inspectText(input);
  const counts = note(`${r.characters} characters · ${r.bytes} bytes (UTF-8) · ${r.words} words · ${r.lines} lines`);
  if (!input) return show('toolInspectResult', counts);
  if (!r.findings.length) return show('toolInspectResult', counts + note('No hidden characters or trailing spaces.', 'good'));
  const list = r.findings.slice(0, MAX_FINDINGS)
    .map((f) => `Line ${f.line}, column ${f.column}: ${f.name} (${f.code})`);
  if (r.findings.length > MAX_FINDINGS) list.push(`… and ${r.findings.length - MAX_FINDINGS} more`);
  show('toolInspectResult', counts + output(`${r.findings.length} found`, list.join('\n')));
}

function renderTime() {
  const input = val('toolTimeInput');
  if (!input.trim()) return show('toolTimeResult', '');
  const r = convertTimestamp(input);
  if (!r.ok) return show('toolTimeResult', note(r.error, 'bad'));
  show('toolTimeResult', output(`Read as ${r.read}`,
    `Epoch seconds       ${r.seconds}\nEpoch milliseconds  ${r.ms}\nISO (UTC)           ${r.iso}\nLocal               ${r.local}`));
}

const RENDERERS = { compare: renderCompare, json: renderJson, codec: renderCodec, inspect: renderInspect, time: renderTime };

let built = false;

export function initTools() {
  if (built) return;
  built = true;
  const panel = byId('toolsPanel');
  panel.innerHTML = `<div class="tool-switch"><div class="seg" role="group" aria-label="Tool">${TOOLS.map(([id, label], i) =>
    `<button type="button" class="seg-btn${i ? '' : ' on'}" data-tool="${id}" aria-pressed="${!i}">${label}</button>`).join('')}</div></div>
    ${TOOLS.map(([id], i) => `<div class="tool-pane" data-pane="${id}"${i ? ' hidden' : ''}>${PANES[id]}</div>`).join('')}`;

  const buttons = /** @type {NodeListOf<HTMLElement>} */ (panel.querySelectorAll('[data-tool]'));
  const panes = /** @type {NodeListOf<HTMLElement>} */ (panel.querySelectorAll('.tool-pane'));
  for (const btn of buttons) {
    btn.addEventListener('click', () => {
      for (const b of buttons) {
        b.classList.toggle('on', b === btn);
        b.setAttribute('aria-pressed', String(b === btn));
      }
      for (const p of panes) p.hidden = p.dataset.pane !== btn.dataset.tool;
    });
  }

  // Typing is debounced: a line diff of two long texts is too slow per keystroke.
  for (const pane of panes) {
    const render = RENDERERS[pane.dataset.pane];
    let timer;
    pane.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(render, 150); });
    pane.addEventListener('change', render);
    render();
  }

  byId('toolTimeNow').addEventListener('click', () => {
    /** @type {HTMLInputElement} */ (byId('toolTimeInput')).value = String(Math.floor(Date.now() / 1000));
    renderTime();
  });
}
