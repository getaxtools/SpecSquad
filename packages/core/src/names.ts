/**
 * Code points that render as nothing (or nearly nothing) or reorder text: controls (Cc), format
 * characters (Cf: zero-width, bidi marks/embeddings/overrides/isolates, BOM, interlinear
 * annotation, tag characters), line/paragraph separators (Zl, Zp), and every Unicode
 * Default_Ignorable_Code_Point (soft hyphen, combining grapheme joiner, Hangul fillers, variation
 * selectors, and the unassigned ignorable ranges such as U+2065). Lone surrogates (Cs),
 * private-use characters (Co) and the Braille blank (U+2800) are included too: they show as a
 * blank or a replacement glyph depending on the font. A name containing any of them can look like
 * a different name, or hide text, in the decisions log or a tooltip.
 *
 * Written with property escapes and numbers only: a guard against invisible characters must not contain any.
 */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;

const BRAILLE_BLANK = 0x2800;

/** Runs of any space character (no-break, en/em, ideographic ...): shown as one plain space. */
const SPACES = /\p{Zs}+/gu;

/** True for an invisible or reordering code point; false for anything that is not a code point. */
export function isInvisibleChar(c: number): boolean {
  if (!Number.isInteger(c) || c < 0 || c > 0x10ffff) return false;
  return c === BRAILLE_BLANK || INVISIBLE.test(String.fromCodePoint(c));
}

/**
 * True when any code point of `s` is invisible or reorders what follows it.
 *
 * For text that must be shown as-is rather than cleaned: a filesystem path, say.
 * `cleanName` would strip the characters, which is right for a name but wrong
 * for a path, where the cleaned string names a different folder than the one
 * that would be used. Such a path is refused, and this is the test for it.
 */
export function hasInvisibleChars(s: string): boolean {
  return [...s].some((ch) => isInvisibleChar(ch.codePointAt(0) ?? 0));
}

/**
 * A person's name for display or storage: invisible characters removed, every run of spaces made
 * one plain space (so two names cannot differ by spacing alone), trimmed, at most `max` characters
 * (code points).
 */
export function cleanName(name: string, max = 100): string {
  const visible = [...name].filter((ch) => !isInvisibleChar(ch.codePointAt(0) ?? 0)).join('');
  return [...visible.replace(SPACES, ' ').trim()].slice(0, max).join('').trim();
}
