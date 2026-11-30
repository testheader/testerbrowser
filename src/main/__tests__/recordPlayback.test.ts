import { buildPlaybackScript, dataAttrSelector, qualifyChoiceSelector } from '../recordingManager';
import type { TestStep } from '../recordingManager';

function makeStep(overrides: Partial<TestStep> = {}): TestStep {
  return {
    id: 's1',
    type: 'click',
    selector: '#target',
    ...overrides,
  };
}

describe('dataAttrSelector (#242 — genSel names the attribute that actually matched)', () => {
  it('returns a data-testid selector when that attribute is present', () => {
    const attrs: Record<string, string> = { 'data-testid': 'submit' };
    expect(dataAttrSelector((name) => attrs[name] ?? null)).toBe('[data-testid="submit"]');
  });

  it('returns a data-cy selector when only data-cy is present — not data-testid', () => {
    const attrs: Record<string, string> = { 'data-cy': 'submit' };
    expect(dataAttrSelector((name) => attrs[name] ?? null)).toBe('[data-cy="submit"]');
  });

  it('returns a data-test selector when only data-test is present', () => {
    const attrs: Record<string, string> = { 'data-test': 'submit' };
    expect(dataAttrSelector((name) => attrs[name] ?? null)).toBe('[data-test="submit"]');
  });

  it('returns a data-qa selector when only data-qa is present', () => {
    const attrs: Record<string, string> = { 'data-qa': 'submit' };
    expect(dataAttrSelector((name) => attrs[name] ?? null)).toBe('[data-qa="submit"]');
  });

  it('respects priority order when more than one is present', () => {
    const attrs: Record<string, string> = { 'data-cy': 'cy-value', 'data-testid': 'testid-value' };
    expect(dataAttrSelector((name) => attrs[name] ?? null)).toBe('[data-testid="testid-value"]');
  });

  it('escapes backslashes and double quotes in the attribute value', () => {
    const attrs: Record<string, string> = { 'data-cy': 'a"b\\c' };
    expect(dataAttrSelector((name) => attrs[name] ?? null)).toBe('[data-cy="a\\"b\\\\c"]');
  });

  it('returns null when none of the four attributes are present', () => {
    expect(dataAttrSelector(() => null)).toBeNull();
  });
});

describe('qualifyChoiceSelector (radios sharing id/name are told apart by value)', () => {
  const base = '#Entity_RegistrationContact_0__RECO_CARE_RCV_CDE_FLG';

  it('appends the value when the base selector matches several radios', () => {
    expect(qualifyChoiceSelector(base, 'radio', 'False', 2)).toBe(`${base}[value="False"]`);
  });

  it('appends the value for an ambiguous checkbox too', () => {
    expect(qualifyChoiceSelector('input[name="opts"]', 'checkbox', 'b', 3)).toBe('input[name="opts"][value="b"]');
  });

  it('leaves an already-unique selector unchanged', () => {
    expect(qualifyChoiceSelector('#yes', 'radio', 'True', 1)).toBe('#yes');
  });

  it('leaves non-choice inputs unchanged', () => {
    expect(qualifyChoiceSelector('input[name="q"]', 'text', 'x', 2)).toBe('input[name="q"]');
  });

  it('leaves the selector unchanged when the radio has no value attribute', () => {
    expect(qualifyChoiceSelector('input[name="r"]', 'radio', null, 2)).toBe('input[name="r"]');
  });

  it('escapes quotes and backslashes in the value', () => {
    expect(qualifyChoiceSelector('input[name="r"]', 'radio', 'a"b\\c', 2)).toBe('input[name="r"][value="a\\"b\\\\c"]');
  });
});

describe('buildPlaybackScript — sensitive fill steps never type the literal placeholder (#242)', () => {
  it('fails loudly instead of typing "[hidden]" when a sensitive step reaches playback un-substituted', () => {
    const script = buildPlaybackScript(makeStep({ type: 'fill', sensitive: true, value: '[hidden]' }));
    expect(script).not.toContain('[hidden]');
    expect(script).toContain('should have been substituted before playback');
  });

  it('fails loudly when a sensitive step has no value at all', () => {
    const script = buildPlaybackScript(makeStep({ type: 'fill', sensitive: true }));
    expect(script).toContain('should have been substituted before playback');
  });

  it('types the real value once the caller has substituted it onto a copy of the step', () => {
    const script = buildPlaybackScript(makeStep({ type: 'fill', sensitive: true, value: 'correct-horse-battery-staple' }));
    expect(script).toContain('correct-horse-battery-staple');
    expect(script).not.toContain('should have been substituted');
  });

  // #272: a plain `el.value=` assignment is invisible to a React-controlled
  // input — its own shadowed setter would intercept the assignment and keep
  // its internal tracker in lockstep, so the framework never sees a real
  // change. Playback must go through the native prototype setter instead
  // (see __tbSetNativeValue in sessionManager.ts), bypassing any such
  // override the same way real typing does.
  it('a non-sensitive fill types its value normally, via the native setter (#272)', () => {
    const script = buildPlaybackScript(makeStep({ type: 'fill', value: 'Ada' }));
    expect(script).not.toContain('el.value=');
    expect(script).toContain('__tbSetNativeValue(el,"Ada")');
  });
});

describe('buildPlaybackScript — check step type (#242)', () => {
  // #272: same native-setter requirement as 'fill', for the 'checked'
  // property.
  it('sets checked = true for a checked step, via the native setter (#272)', () => {
    const script = buildPlaybackScript(makeStep({ type: 'check', value: true }));
    expect(script).not.toContain('el.checked=');
    expect(script).toContain('__tbSetNativeChecked(el,true)');
  });

  it('sets checked = false for an unchecked step, via the native setter (#272)', () => {
    const script = buildPlaybackScript(makeStep({ type: 'check', value: false }));
    expect(script).not.toContain('el.checked=');
    expect(script).toContain('__tbSetNativeChecked(el,false)');
  });

  it('dispatches input and change events, matching the fill case\'s pattern', () => {
    const script = buildPlaybackScript(makeStep({ type: 'check', value: true }));
    expect(script).toContain("new Event('input'");
    expect(script).toContain("new Event('change'");
  });
});
