import { splitLines } from './text.js';

const TAG = /^[a-z0-9][a-z0-9_-]{0,39}$/;

function clean(list: string[]): string[] {
  return [...new Set(list.map((t) => t.trim().toLowerCase()).filter((t) => TAG.test(t)))];
}

function splitList(v: string): string[] {
  return v
    .trim()
    .replace(/^\[|\]$/g, '')
    .split(',')
    .map((s) => s.trim().replace(/^["'`]|["'`]$/g, ''));
}

/**
 * Change tags from proposal.md. Two forms are accepted:
 *  - front matter:   ---\ntags: [security, db]\n---   (or a "- item" list)
 *  - a body line:    Tags: security, db   (bold "**Tags:**" also works)
 */
export function parseTags(src: string): string[] {
  const lines = splitLines(src);
  const tags: string[] = [];
  let bodyStart = 0;

  if (lines[0]?.trim() === '---') {
    let i = 1;
    for (; i < lines.length && lines[i]!.trim() !== '---'; i++) {
      const m = /^tags\s*:\s*(.*)$/i.exec(lines[i]!);
      if (!m) continue;
      if (m[1]!.trim()) {
        tags.push(...splitList(m[1]!));
      } else {
        for (let j = i + 1; j < lines.length && /^\s*-\s+/.test(lines[j]!); j++) {
          tags.push(lines[j]!.replace(/^\s*-\s+/, ''));
        }
      }
    }
    bodyStart = i + 1;
  }

  for (let i = bodyStart; i < lines.length; i++) {
    const m = /^\s*(?:\*\*)?tags(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.+)$/i.exec(lines[i]!);
    if (m) tags.push(...splitList(m[1]!));
  }
  return clean(tags);
}
