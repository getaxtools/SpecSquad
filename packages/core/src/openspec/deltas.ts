import type { DeltaKind, DeltaSummary } from '../types.js';
import { splitLines } from './text.js';

const SECTION = /^##\s+(ADDED|MODIFIED|REMOVED|RENAMED)\s+Requirements\s*$/i;
const OTHER_H2 = /^##\s+/;
const REQUIREMENT = /^###\s+Requirement:/i;
const RENAME = /^\s*-\s*FROM:/i;

/** Count requirements per delta kind in one spec delta file. */
export function parseDeltas(capability: string, src: string): DeltaSummary[] {
  const counts = new Map<DeltaKind, number>();
  let kind: DeltaKind | null = null;
  for (const line of splitLines(src)) {
    const s = SECTION.exec(line);
    if (s) {
      kind = s[1]!.toLowerCase() as DeltaKind;
      if (!counts.has(kind)) counts.set(kind, 0);
      continue;
    }
    if (OTHER_H2.test(line)) {
      kind = null;
      continue;
    }
    if (!kind) continue;
    if (REQUIREMENT.test(line) || (kind === 'renamed' && RENAME.test(line))) {
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
    }
  }
  return [...counts].map(([k, count]) => ({ capability, kind: k, count }));
}
