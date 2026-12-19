import { describe, expect, it } from 'vitest';
import { cleanName, hasInvisibleChars, isInvisibleChar } from '../src/names.js';

const cp = (...c: number[]) => String.fromCodePoint(...c);

describe('hasInvisibleChars', () => {
  it.each([
    ['an ordinary Windows path', 'C:\\plans\\product-specs'],
    ['an ordinary POSIX path', '/home/me/plans'],
    ['a path with a plain space', 'C:\\my plans\\specs'],
    ['an accented name', 'C:\\plänne\\specs'],
    ['an empty string', ''],
  ])('is false for %s', (_n, s) => {
    expect(hasInvisibleChars(s)).toBe(false);
  });

  it.each([
    ['a right-to-left override', `C:\\plans\\${cp(0x202e)}dm.txt`],
    ['a zero-width space', `C:\\pl${cp(0x200b)}ans`],
    ['a soft hyphen', `C:\\pl${cp(0xad)}ans`],
    ['a BOM', `C:\\plans\\${cp(0xfeff)}specs`],
    ['a tab', 'C:\\plans\\a\tb'],
    ['a newline', 'C:\\plans\\a\nb'],
  ])('is true for %s', (_n, s) => {
    expect(hasInvisibleChars(s)).toBe(true);
  });

  it('agrees with isInvisibleChar on every code point it is given', () => {
    for (const c of [0x00, 0x20, 0xad, 0x41, 0x200b, 0x202e, 0x2800, 0xfeff]) {
      expect(hasInvisibleChars(cp(c)), `U+${c.toString(16)}`).toBe(isInvisibleChar(c));
    }
  });

  it('is a test, not a rewrite: the caller refuses rather than cleans', () => {
    // `cleanName` would silently turn this into a different path, which is the
    // reason paths get their own check.
    const sneaky = `C:\\plans\\${cp(0x202e)}specs`;
    expect(hasInvisibleChars(sneaky)).toBe(true);
    expect(cleanName(sneaky)).not.toBe(sneaky);
  });
});

describe('isInvisibleChar', () => {
  it.each([
    ['NUL', 0x00],
    ['DEL', 0x7f],
    ['C1 control', 0x85],
    ['soft hyphen', 0xad],
    ['combining grapheme joiner', 0x34f],
    ['Arabic letter mark', 0x61c],
    ['Hangul choseong filler', 0x115f],
    ['Hangul jungseong filler', 0x1160],
    ['Mongolian vowel separator', 0x180e],
    ['zero-width space', 0x200b],
    ['zero-width joiner', 0x200d],
    ['left-to-right mark', 0x200e],
    ['line separator', 0x2028],
    ['paragraph separator', 0x2029],
    ['right-to-left override', 0x202e],
    ['word joiner', 0x2060],
    ['first strong isolate', 0x2068],
    ['Hangul filler', 0x3164],
    ['variation selector 16', 0xfe0f],
    ['BOM', 0xfeff],
    ['halfwidth Hangul filler', 0xffa0],
    ['interlinear annotation anchor', 0xfff9],
    ['tag latin small a', 0xe0061],
    ['cancel tag', 0xe007f],
    ['variation selector 17', 0xe0100],
  ])('%s (U+%s) is invisible', (_name, c) => {
    expect(isInvisibleChar(c)).toBe(true);
  });

  it.each([
    ['a', 0x61],
    ['space', 0x20],
    ['é', 0xe9],
    ['ü', 0xfc],
    ['Cyrillic а', 0x430],
    ['CJK 名', 0x540d],
    ['Hangul 가', 0xac00],
    ['emoji', 0x1f600],
  ])('%s is visible', (_name, c) => {
    expect(isInvisibleChar(c)).toBe(false);
  });
});

describe('cleanName', () => {
  it('removes bidi, zero-width and BOM characters', () => {
    expect(cleanName(`al${cp(0x202e)}ice${cp(0x200b)}${cp(0xfeff)}`)).toBe('alice');
  });

  it('removes tag characters that smuggle hidden ASCII', () => {
    const hidden = [...'ignore'].map((c) => cp(0xe0000 + c.charCodeAt(0))).join('');
    expect(cleanName(`bob${hidden}`)).toBe('bob');
  });

  it('a name made only of fillers becomes empty', () => {
    expect(cleanName(cp(0x3164, 0x115f, 0xffa0, 0xad))).toBe('');
  });

  it('counts max in code points and never splits a surrogate pair', () => {
    const emoji = cp(0x1f600);
    const cut = cleanName(emoji.repeat(150));
    expect([...cut].length).toBe(100);
    expect(cut).toBe(emoji.repeat(100));
    expect(cleanName('abcdef', 3)).toBe('abc');
  });

  it('trims surrounding spaces after cleaning', () => {
    expect(cleanName(`  ${cp(0x200b)} carol ${cp(0x2060)} `)).toBe('carol');
  });

  it('makes every run of spaces one plain space, so names cannot differ by spacing alone', () => {
    expect(cleanName(`alice${cp(0x2002)}smith`)).toBe('alice smith');
    expect(cleanName(`alice${cp(0xa0, 0x3000)} smith`)).toBe('alice smith');
    expect(cleanName(`${cp(0x2800)}`)).toBe('');
  });

  it('keeps ordinary non-Latin names', () => {
    expect(cleanName('José Müller')).toBe('José Müller');
    expect(cleanName('李小龍')).toBe('李小龍');
  });
});
