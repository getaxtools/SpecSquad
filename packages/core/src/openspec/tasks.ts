import type { Task } from '../types.js';
import { extractPaths, extractTierHint, normaliseForKey, splitLines, taskKey } from './text.js';

const CHECKBOX = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/;
const HEADING = /^#{1,6}\s+(.*?)\s*#*\s*$/;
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
      section = h[1]!;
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
