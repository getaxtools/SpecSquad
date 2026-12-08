import { describe, expect, it } from 'vitest';
import { cleanName, isInvisibleChar } from '../src/names.js';

const cp = (...c: number[]) => String.fromCodePoint(...c);

describe('isInvisibleChar: every character the old hand-written ranges stripped is still stripped', () => {
  const old = (c: number) =>
    c <= 0x1f || (c >= 0x7f && c <= 0x9f) || c === 0x061c || (c >= 0x200b && c <= 0x200f) || (c >= 0x2028 && c <= 0x202e) || (c >= 0x2060 && c <= 0x2069) || c === 0xfeff;

  it('no regression over the whole BMP and astral range', () => {
    const lost: number[] = [];
    for (let c = 0; c <= 0x10ffff; c++) {
      if (c >= 0xd800 && c <= 0xdfff) continue;
      if (old(c) && !isInvisibleChar(c)) lost.push(c);
    }
    expect(lost.map((c) => c.toString(16))).toEqual([]);
  });

  it('the old range U+2060..U+2069 is fully stripped, including the reserved U+2065 (default-ignorable)', () => {
    for (let c = 0x2060; c <= 0x2069; c++) expect(isInvisibleChar(c), c.toString(16)).toBe(true);
  });

  it('does not throw on values that are not code points (it used to return a boolean)', () => {
    for (const c of [0x110000, -1, Number.NaN, 1.5]) expect(() => isInvisibleChar(c), String(c)).not.toThrow();
  });

  it('lone surrogates are dropped (they show as a replacement glyph or a blank)', () => {
    expect(isInvisibleChar(0xd800)).toBe(true);
    expect(cleanName(`a${String.fromCharCode(0xd800)}b`)).toBe('ab');
  });
});

describe('isInvisibleChar: other default-ignorable and format characters', () => {
  it.each([
    ['Arabic number sign', 0x600],
    ['Arabic end of ayah', 0x6dd],
    ['Syriac abbreviation mark', 0x70f],
    ['Mongolian vowel separator', 0x180e],
    ['inhibit symmetric swapping', 0x206a],
    ['deprecated activate national digit shapes', 0x206f],
    ['variation selector 1', 0xfe00],
    ['interlinear annotation terminator', 0xfffb],
    ['language tag', 0xe0001],
    ['tag space', 0xe0020],
    ['musical symbol begin beam', 0x1d173],
    ['Braille blank', 0x2800],
    ['private use', 0xe000],
    ['supplementary private use', 0xf0000],
  ])('%s is stripped', (_n, c) => expect(isInvisibleChar(c)).toBe(true));

  it.each([
    ['no-break space (visible gap, trimmed only at the ends)', 0xa0],
    ['ideographic space', 0x3000],
    ['en quad', 0x2000],
    ['object replacement char', 0xfffc],
    ['replacement char', 0xfffd],
    ['combining acute', 0x301],
    ['Devanagari virama', 0x94d],
    ['Arabic fatha', 0x64e],
  ])('%s is kept', (_n, c) => expect(isInvisibleChar(c)).toBe(false));
});

describe('cleanName: legitimate text that contains stripped characters (characterisation, see report)', () => {
  it('Persian half-space (ZWNJ U+200C) is removed: the name is still readable but changes spelling', () => {
    expect(cleanName('نرگس‌خاتون')).toBe('نرگسخاتون');
    expect(cleanName('می‌خواهم')).toBe('میخواهم');
  });

  it('Indic ZWJ/ZWNJ conjunct control is removed (Devanagari, Malayalam)', () => {
    expect(cleanName('क्‍ष')).toBe('क्ष');
    expect(cleanName('ക്‍')).toBe('ക്');
  });

  it('emoji ZWJ sequences fall apart into their parts and VS16 is dropped', () => {
    expect(cleanName(cp(0x1f469, 0x200d, 0x1f4bb))).toBe(cp(0x1f469, 0x1f4bb));
    expect(cleanName(cp(0x2764, 0xfe0f))).toBe(cp(0x2764));
  });

  it('subdivision flags (tag sequences) lose their tags and become a plain black flag', () => {
    const england = cp(0x1f3f4, 0xe0067, 0xe0062, 0xe0065, 0xe006e, 0xe0067, 0xe007f);
    expect(cleanName(england)).toBe(cp(0x1f3f4));
  });

  it('soft hyphen in a double-barrelled name is removed', () => {
    expect(cleanName('Smith­Jones')).toBe('SmithJones');
  });

  it('plain combining marks and scripts are kept', () => {
    expect(cleanName('Zoë')).toBe('Zoë');
    expect(cleanName('Nguyễn Văn')).toBe('Nguyễn Văn');
    expect(cleanName('김민준')).toBe('김민준');
    expect(cleanName('Ольга Иванова')).toBe('Ольга Иванова');
    expect(cleanName('محمد')).toBe('محمد');
  });

  it('inner spaces and tabs: tab (Cc) removed, every run of spaces made one plain space', () => {
    expect(cleanName('a\tb')).toBe('ab');
    expect(cleanName(`a ${cp(0xa0)}b c`)).toBe('a b c');
  });

  it('cleaning happens before the length cap: invisible characters do not use up the limit', () => {
    expect(cleanName('​'.repeat(500) + 'abc', 3)).toBe('abc');
  });

  it('is idempotent', () => {
    const s = 'a‮b‍c️­d' + cp(0xe0041);
    expect(cleanName(cleanName(s))).toBe(cleanName(s));
  });
});
