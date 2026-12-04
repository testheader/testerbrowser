import {
  compareTexts, pairChangedLines, splitInvisibles, analyzeJson, jsonChildPath, decodeBase64Content,
  base64Encode, urlDecode, decodeJwt, inspectText, convertTimestamp,
} from '../../renderer/tools-logic.js';

const NBSP = ' ';
const ZWSP = '​';

describe('compareTexts', () => {
  it('reports identical texts', () => {
    expect(compareTexts('a\nb', 'a\nb')).toMatchObject({ identical: true, viaOptions: false });
  });

  it('does not count line endings as a difference', () => {
    expect(compareTexts('a\r\nb', 'a\nb').identical).toBe(true);
  });

  it('treats a no-break space as different from a space', () => {
    expect(compareTexts('your item', `your${NBSP}item`).identical).toBe(false);
  });

  it('says when a match needs a toggle', () => {
    expect(compareTexts('Your  Item ', 'your item', { ignoreWhitespace: true, ignoreCase: true }))
      .toMatchObject({ identical: true, viaOptions: true });
    expect(compareTexts('A', 'a', { ignoreWhitespace: true }).identical).toBe(false);
  });

  it('keeps the original text in diff lines when a toggle is on', () => {
    const r = compareTexts('Same Line\nold', 'same line\nnew', { ignoreCase: true });
    expect(r.diff?.lines.map((l: { type: string; text?: string }) => [l.type, l.text]))
      .toEqual([[' ', 'Same Line'], ['-', 'old'], ['+', 'new']]);
  });
});

describe('pairChangedLines', () => {
  it('marks only the changed part of a removed/added pair', () => {
    const [del, add] = pairChangedLines([{ type: '-', text: 'price 10 EUR' }, { type: '+', text: 'price 12 EUR' }]);
    expect(del.parts).toEqual({ prefix: 'price 1', mid: '0', suffix: ' EUR' });
    expect(add.parts).toEqual({ prefix: 'price 1', mid: '2', suffix: ' EUR' });
  });
});

describe('splitInvisibles', () => {
  it('names hidden characters', () => {
    expect(splitInvisibles(`a${NBSP}b${ZWSP}\t`).filter((s: { name?: string }) => s.name).map((s: { name?: string }) => s.name))
      .toEqual(['no-break space', 'zero-width space', 'tab']);
  });
});

describe('JSON', () => {
  it('pretty-prints without losing big numbers', () => {
    expect(analyzeJson('{"id":12345678901234567890,"a":[]}').text)
      .toBe('{\n  "id": 12345678901234567890,\n  "a": []\n}');
  });

  it('points at the error', () => {
    expect(analyzeJson('{\n  "a": 1,\n}')).toMatchObject({ ok: false, line: 3, column: 1 });
    expect(analyzeJson('[1] x')).toMatchObject({ ok: false, line: 1, column: 5 });
  });

  it('summarises the structure and finds duplicate keys', () => {
    const r = analyzeJson('{"a":[1,{"b":null}],"a":"x"}');
    expect(r.stats).toEqual({ objects: 2, arrays: 1, values: 3, depth: 4 });
    expect(r.duplicates).toEqual(['$.a']);
  });

  it('builds paths that can be pasted into code', () => {
    expect(jsonChildPath('$', 0)).toBe('$[0]');
    expect(jsonChildPath('$.a', 'b_1')).toBe('$.a.b_1');
    expect(jsonChildPath('$', 'content type')).toBe('$["content type"]');
  });
});

describe('decodeBase64Content', () => {
  const b64 = (bytes: number[] | string) => Buffer.from(bytes as string).toString('base64');
  const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0];

  it('recognises images from their bytes', () => {
    expect(decodeBase64Content(b64(PNG))).toMatchObject({ ok: true, kind: 'image', mime: 'image/png', bytes: 10 });
    expect(decodeBase64Content(b64([0xff, 0xd8, 0xff, 0xe0]))).toMatchObject({ mime: 'image/jpeg' });
    expect(decodeBase64Content(b64('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toMatchObject({ mime: 'image/svg+xml' });
  });

  it('accepts a data: URL and trusts the bytes over its label', () => {
    const r = decodeBase64Content(`data:image/jpeg;base64,${b64(PNG)}`);
    expect(r).toMatchObject({ kind: 'image', mime: 'image/png', dataUrl: `data:image/png;base64,${b64(PNG)}` });
  });

  it('still decodes text, and rejects other binary data', () => {
    expect(decodeBase64Content(b64('hello'))).toMatchObject({ ok: true, kind: 'text', text: 'hello' });
    expect(decodeBase64Content(b64([0xc3, 0x28, 0, 1])).ok).toBe(false);
  });
});

describe('decode / encode', () => {
  it('round-trips UTF-8 through Base64', () => {
    expect(decodeBase64Content(base64Encode('héllo ✓').text as string).text).toBe('héllo ✓');
  });

  it('rejects input that is not Base64 text', () => {
    expect(decodeBase64Content('%%%').ok).toBe(false);
    expect(urlDecode('%E0%A4%A').ok).toBe(false);
  });

  it('decodes a JWT and flags expiry', () => {
    const part = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const token = `${part({ alg: 'HS256' })}.${part({ sub: 'x', exp: 1000 })}.sig`;
    const r = decodeJwt(token, 2_000_000);
    expect(r).toMatchObject({ ok: true, expired: true });
    expect(r.dates).toEqual([{ claim: 'exp', iso: '1970-01-01T00:16:40.000Z' }]);
    expect(decodeJwt('abc').ok).toBe(false);
  });
});

describe('inspectText', () => {
  it('counts characters, bytes, words and lines', () => {
    expect(inspectText('é 😀\nx')).toMatchObject({ characters: 5, bytes: 9, words: 3, lines: 2 });
  });

  it('locates hidden characters and trailing spaces', () => {
    expect(inspectText(`ok\na${ZWSP}b  `).findings).toEqual([
      { line: 2, column: 2, name: 'zero-width space', code: 'U+200B' },
      { line: 2, column: 4, name: 'trailing space', code: 'U+0020' },
    ]);
  });
});

describe('convertTimestamp', () => {
  it('detects seconds and milliseconds', () => {
    expect(convertTimestamp('1700000000').iso).toBe('2023-11-14T22:13:20.000Z');
    expect(convertTimestamp('1700000000000')).toMatchObject({ seconds: 1700000000, ms: 1700000000000, read: 'milliseconds' });
  });

  it('reads ISO input and rejects other text', () => {
    expect(convertTimestamp('2023-11-14T22:13:20Z').seconds).toBe(1700000000);
    expect(convertTimestamp('yesterday').ok).toBe(false);
  });
});
