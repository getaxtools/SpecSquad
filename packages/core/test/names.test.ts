import { describe, expect, it } from 'vitest';
import { cleanName, isInvisibleChar } from '../src/names.js';

const cp = (...c: number[]) => String.fromCodePoint(...c);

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
