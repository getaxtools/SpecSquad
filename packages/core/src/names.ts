/**
 * Characters that are invisible or reorder text: C0/C1 controls, zero-width and
 * direction marks, bidi embeddings, overrides and isolates, line/paragraph
 * separators and the byte-order mark. A name containing them can look like a
 * different name in the decisions log or a tooltip.
 */
export function isInvisibleChar(c: number): boolean {
  return (
    c <= 0x1f ||
    (c >= 0x7f && c <= 0x9f) ||
    c === 0x061c ||
    (c >= 0x200b && c <= 0x200f) ||
    (c >= 0x2028 && c <= 0x202e) ||
    (c >= 0x2060 && c <= 0x2069) ||
    c === 0xfeff
  );
}

/** A person's name for display or storage: invisible characters removed, at most `max` characters (code points). */
export function cleanName(name: string, max = 100): string {
  return [...name]
    .filter((ch) => !isInvisibleChar(ch.codePointAt(0)!))
    .slice(0, max)
    .join('')
    .trim();
}
