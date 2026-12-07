import { createHash } from 'node:crypto';

/** Split on \n, \r\n or \r. */
export function splitLines(src: string): string[] {
  return src.split(/\r\n|\r|\n/);
}

const TIER_HINT = /\[tier:([a-z][a-z0-9-]{0,31})\]/i;

export function extractTierHint(text: string): { text: string; tierHint?: string } {
  const m = TIER_HINT.exec(text);
  if (!m) return { text };
  const stripped = (text.slice(0, m.index) + text.slice(m.index + m[0].length)).replace(/\s{2,}/g, ' ').trim();
  return { text: stripped, tierHint: m[1]!.toLowerCase() };
}

/**
 * Paths named in markdown: backtick spans that look like a path
 * (contain a slash, or end in a file extension). Bounded, no backtracking risk.
 */
export function extractPaths(src: string): string[] {
  const out = new Set<string>();
  const re = /`([^`\s]{1,200})`/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const candidate = m[1]!;
    if (candidate.includes('://')) continue;
    if (candidate.includes('/') || /\.[A-Za-z0-9]{1,8}$/.test(candidate)) {
      out.add(candidate.replace(/\\/g, '/').replace(/^\.\//, ''));
    }
  }
  return [...out];
}

export function normaliseForKey(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

export function taskKey(changeId: string, text: string, dup: number): string {
  const h = createHash('sha1').update(`${changeId}\n${normaliseForKey(text)}`).digest('hex').slice(0, 10);
  return dup > 0 ? `${changeId}:${h}#${dup}` : `${changeId}:${h}`;
}
