// Pure logic behind the Tools panel (tools.js). Nothing here touches the DOM.
import { lineDiff, splitChange } from './diff-logic.js';

const DIFF_OPTIONS = { context: 3, maxLines: 2000 };

const unixLines = (s) => String(s).replace(/\r\n?/g, '\n');

// ---- Text compare -----------------------------------------------------------

export function compareTexts(source, actual, { ignoreWhitespace = false, ignoreCase = false } = {}) {
  const a = unixLines(source);
  const b = unixLines(actual);
  if (a === b) return { identical: true, viaOptions: false, diff: null };
  const key = (line) => {
    let k = ignoreWhitespace ? line.replace(/\s+/g, ' ').trim() : line;
    if (ignoreCase) k = k.toLowerCase();
    return k;
  };
  const diff = lineDiff(a, b, { ...DIFF_OPTIONS, key });
  return diff.identical
    ? { identical: true, viaOptions: true, diff: null }
    : { identical: false, viaOptions: false, diff };
}

// In each block of removed lines followed by added lines, pairs them up and
// records which part of each line changed.
export function pairChangedLines(lines) {
  const out = lines.map((l) => ({ ...l }));
  let i = 0;
  while (i < out.length) {
    let d = i;
    while (d < out.length && out[d].type === '-') d++;
    let a = d;
    while (a < out.length && out[a].type === '+') a++;
    for (let k = 0; k < Math.min(d - i, a - d); k++) {
      const { prefix, midA, midB, suffix } = splitChange(out[i + k].text, out[d + k].text);
      out[i + k].parts = { prefix, mid: midA, suffix };
      out[d + k].parts = { prefix, mid: midB, suffix };
    }
    i = Math.max(a, i + 1);
  }
  return out;
}

// ---- Hidden characters ------------------------------------------------------

const NAMED = {
  0x09: 'tab', 0x0d: 'carriage return', 0xa0: 'no-break space', 0xad: 'soft hyphen',
  0x2009: 'thin space', 0x200b: 'zero-width space', 0x200c: 'zero-width non-joiner',
  0x200d: 'zero-width joiner', 0x200e: 'left-to-right mark', 0x200f: 'right-to-left mark',
  0x202f: 'narrow no-break space', 0x2060: 'word joiner', 0x3000: 'ideographic space', 0xfeff: 'byte order mark',
};

function hiddenName(ch) {
  const c = ch.codePointAt(0);
  if (NAMED[c]) return NAMED[c];
  if (c !== 0x0a && (c < 0x20 || (c >= 0x7f && c <= 0x9f))) return 'control character';
  if ((c >= 0x2000 && c <= 0x200a) || c === 0x1680 || c === 0x205f) return 'unusual space';
  if ((c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069)) return 'direction control';
  return null;
}

const codeLabel = (ch) => `U+${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`;

/** @returns {{ text: string, name?: string, code?: string }[]} */
export function splitInvisibles(text) {
  const out = [];
  let plain = '';
  for (const ch of String(text)) {
    const name = hiddenName(ch);
    if (!name) { plain += ch; continue; }
    if (plain) { out.push({ text: plain }); plain = ''; }
    out.push({ text: ch, name, code: codeLabel(ch) });
  }
  if (plain) out.push({ text: plain });
  return out;
}

export function inspectText(input) {
  const text = unixLines(input);
  const rows = text.split('\n');
  const findings = [];
  rows.forEach((row, i) => {
    const chars = [...row];
    let trailing = chars.length;
    while (trailing > 0 && chars[trailing - 1] === ' ') trailing--;
    chars.forEach((ch, col) => {
      const name = hiddenName(ch) || (col === trailing ? 'trailing space' : null);
      if (name) findings.push({ line: i + 1, column: col + 1, name, code: codeLabel(ch) });
    });
  });
  return {
    characters: [...text].length,
    bytes: new TextEncoder().encode(text).length,
    words: text.split(/\s+/).filter(Boolean).length,
    lines: text === '' ? 0 : rows.length,
    findings,
  };
}

// ---- JSON -------------------------------------------------------------------

// A small parser rather than JSON.parse: it keeps number text as written (large
// ids would otherwise be rounded, and compare as identical) and it always knows
// where an error is.
const TOKEN = /\s*(?:([{}[\]:,])|("(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*")|(-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null))/y;

function parseJson(text) {
  let pos = 0;
  const fail = (at, message) => { throw Object.assign(new Error(message), { at }); };
  const next = () => {
    while (/[ \t\r\n]/.test(text[pos] ?? '')) pos++;
    const at = pos;
    TOKEN.lastIndex = pos;
    const m = TOKEN.exec(text);
    if (!m) fail(at, at >= text.length ? 'Unexpected end of input' : 'Unexpected character');
    pos = TOKEN.lastIndex;
    return { at, punct: m[1], string: m[2], literal: m[3] };
  };
  const value = (t, depth) => {
    if (depth > 500) fail(t.at, 'Nested too deeply');
    if (t.string) return { raw: JSON.stringify(JSON.parse(t.string)) };
    if (t.literal) return { raw: t.literal };
    if (t.punct === '[') {
      const items = [];
      let n = next();
      while (n.punct !== ']') {
        items.push(value(n, depth + 1));
        n = next();
        if (n.punct === ']') break;
        if (n.punct !== ',') fail(n.at, 'Expected , or ]');
        n = next();
        if (n.punct === ']') fail(n.at, 'Trailing comma');
      }
      return { items };
    }
    if (t.punct === '{') {
      const entries = [];
      let n = next();
      while (n.punct !== '}') {
        if (!n.string) fail(n.at, 'Expected a property name in double quotes');
        const name = JSON.stringify(JSON.parse(n.string));
        const colon = next();
        if (colon.punct !== ':') fail(colon.at, 'Expected :');
        entries.push([name, value(next(), depth + 1)]);
        n = next();
        if (n.punct === '}') break;
        if (n.punct !== ',') fail(n.at, 'Expected , or }');
        n = next();
        if (n.punct === '}') fail(n.at, 'Trailing comma');
      }
      return { entries };
    }
    return fail(t.at, 'Expected a value');
  };
  const root = value(next(), 0);
  while (/[ \t\r\n]/.test(text[pos] ?? '')) pos++;
  if (pos < text.length) fail(pos, 'Unexpected text after the JSON value');
  return root;
}

function printJson(node, sortKeys, indent = '') {
  if (node.raw !== undefined) return node.raw;
  const inner = `${indent}  `;
  const isArray = !!node.items;
  const [open, close] = isArray ? ['[', ']'] : ['{', '}'];
  let parts;
  if (isArray) {
    parts = node.items.map((n) => printJson(n, sortKeys, inner));
  } else {
    const entries = sortKeys ? [...node.entries].sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0)) : node.entries;
    parts = entries.map(([k, v]) => `${k}: ${printJson(v, sortKeys, inner)}`);
  }
  if (!parts.length) return open + close;
  return `${open}\n${parts.map((p) => inner + p).join(',\n')}\n${indent}${close}`;
}

/** @returns {{ ok: boolean, text?: string, error?: string, line?: number, column?: number }} */
export function formatJson(input, { sortKeys = false } = {}) {
  const text = String(input);
  try {
    return { ok: true, text: printJson(parseJson(text), sortKeys) };
  } catch (e) {
    if (e.at === undefined) return { ok: false, error: e.message };
    const before = text.slice(0, e.at).split('\n');
    return { ok: false, error: e.message, line: before.length, column: before[before.length - 1].length + 1 };
  }
}

/** @returns {{ ok: boolean, side?: string, error?: string, line?: number, column?: number, identical?: boolean, diff?: any }} */
export function compareJson(a, b) {
  const left = formatJson(a, { sortKeys: true });
  if (!left.ok) return { ...left, side: 'A' };
  const right = formatJson(b, { sortKeys: true });
  if (!right.ok) return { ...right, side: 'B' };
  if (left.text === right.text) return { ok: true, identical: true, diff: null };
  return { ok: true, identical: false, diff: lineDiff(left.text, right.text, DIFF_OPTIONS) };
}

// ---- Decode / encode --------------------------------------------------------

/** @typedef {{ ok: boolean, text?: string, error?: string }} CodecResult */

function codec(fn, error) {
  return /** @returns {CodecResult} */ (input) => {
    try { return { ok: true, text: fn(String(input)) }; } catch { return { ok: false, error }; }
  };
}

function bytesFromBase64(s) {
  const clean = s.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(clean), (c) => c.charCodeAt(0));
}

const utf8 = (bytes) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);

export const base64Encode = codec(
  (s) => btoa(Array.from(new TextEncoder().encode(s), (b) => String.fromCharCode(b)).join('')),
  'Could not encode this text.',
);
export const base64Decode = codec((s) => utf8(bytesFromBase64(s)), 'Not Base64, or it does not decode to text.');
export const urlEncode = codec((s) => encodeURIComponent(s), 'Could not encode this text.');
export const urlDecode = codec((s) => decodeURIComponent(s), 'Not a valid URL-encoded string.');

/** @returns {{ ok: boolean, error?: string, header?: string, payload?: string, dates?: { claim: string, iso: string }[], expired?: boolean }} */
export function decodeJwt(token, now = Date.now()) {
  const parts = String(token).trim().replace(/^Bearer\s+/i, '').split('.');
  const bad = { ok: false, error: 'Not a JWT: expected header.payload.signature.' };
  if (parts.length !== 3) return bad;
  try {
    const [header, payload] = parts.slice(0, 2).map((p) => utf8(bytesFromBase64(p)));
    const h = formatJson(header);
    const p = formatJson(payload);
    if (!h.ok || !p.ok) return bad;
    const claims = JSON.parse(payload);
    const dates = ['iat', 'nbf', 'exp']
      .filter((c) => typeof claims?.[c] === 'number' && Math.abs(claims[c]) < 8.64e12)
      .map((claim) => ({ claim, iso: new Date(claims[claim] * 1000).toISOString() }));
    return {
      ok: true, header: h.text, payload: p.text, dates,
      expired: typeof claims?.exp === 'number' && claims.exp * 1000 <= now,
    };
  } catch {
    return bad;
  }
}

// ---- Timestamp --------------------------------------------------------------

/** @returns {{ ok: boolean, error?: string, read?: string, seconds?: number, ms?: number, iso?: string, local?: string }} */
export function convertTimestamp(input) {
  const s = String(input).trim();
  let ms = NaN;
  let read = 'date';
  if (/^-?\d+(\.\d+)?$/.test(s)) {
    // 1e11 seconds is the year 5138, and 1e11 ms is 1973.
    const inMs = Math.abs(Number(s)) >= 1e11;
    read = inMs ? 'milliseconds' : 'seconds';
    ms = Number(s) * (inMs ? 1 : 1000);
  } else if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    ms = Date.parse(s);
  }
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) {
    return { ok: false, error: 'Enter epoch seconds, epoch milliseconds or an ISO date (YYYY-MM-DD…).' };
  }
  return {
    ok: true, read,
    seconds: Math.floor(date.getTime() / 1000), ms: date.getTime(),
    iso: date.toISOString(), local: date.toString(),
  };
}
