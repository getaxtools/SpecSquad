import type { Task } from '../types.js';
import { extractPaths, extractTierHint, normaliseForKey, splitLines, taskKey } from './text.js';

const CHECKBOX = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/;
/**
 * A heading line, captured whole; the closing hashes are trimmed in code.
 *
 * Not `/^#{1,6}\s+(.*?)\s*#*\s*$/`. That had three adjacent quantifiers over
 * overlapping sets, so a line of many `#` ending in one other character made
 * the engine re-split at every boundary: measured 450 ms at 20k hashes, 1.8 s
 * at 40k, and `tasks.md` is read up to MAX_FILE_BYTES, all of which can be one
 * line. Anyone who can add a file to a repo could wedge the board or the CLI
 * with no error. Greedy capture plus `trimHeading` is linear — 2 MB in 2 ms —
 * and accepts and trims exactly what the old pattern did.
 */
const HEADING = /^#{1,6}[ \t]+(.*)$/;

/** Drop a heading's closing hashes and the spaces either side, without a regex. */
function trimHeading(s: string): string {
  let end = s.length;
  const isSpace = (c: string) => c === ' ' || c === '\t';
  while (end > 0 && isSpace(s[end - 1]!)) end--;
  while (end > 0 && s[end - 1] === '#') end--;
  while (end > 0 && isSpace(s[end - 1]!)) end--;
  return s.slice(0, end);
}
const NUMBER = /^(\d+(?:\.\d+)*)\.?\s+/;

/** Parse an OpenSpec tasks.md into tasks, in file order. */
export function parseTasks(changeId: string, src: string): Task[] {
  const tasks: Task[] = [];
  const seen = new Map<string, number>();
  let section = '';
  const lines = splitLines(src);
  let inFence = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const h = HEADING.exec(line);
    if (h) {
      section = trimHeading(h[1]!);
      continue;
    }
    const c = CHECKBOX.exec(line);
    if (!c) continue;

    let body = c[2]!.trim();
    let number = '';
    const n = NUMBER.exec(body);
    if (n) {
      number = n[1]!;
      body = body.slice(n[0].length);
    }
    const { text, tierHint } = extractTierHint(body);
    const norm = normaliseForKey(text);
    const dup = seen.get(norm) ?? 0;
    seen.set(norm, dup + 1);

    const task: Task = {
      key: taskKey(changeId, text, dup),
      changeId,
      number,
      section,
      text,
      done: c[1] !== ' ',
      line: i + 1,
      paths: extractPaths(text),
    };
    if (tierHint) task.tierHint = tierHint;
    tasks.push(task);
  }
  return tasks;
}
