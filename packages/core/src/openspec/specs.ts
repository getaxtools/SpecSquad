/**
 * Merged specs: `openspec/specs/<capability>/spec.md`.
 *
 * What a change's `specs/` folder proposes, `deltas.ts` counts. This reads what
 * is already agreed — the requirements a capability has today — so the product
 * can answer "what does this system do?" and not only "what is in flight?".
 *
 * Every rule here comes from this change's design review; the letters are its
 * rule numbers, and `openspec/changes/finished-work/design.md` says why each
 * one exists.
 */
import path from 'node:path';
import type { Capability, ParseWarning, Requirement } from '../types.js';
import { MAX_CAPABILITIES, MAX_REQUIREMENTS_PER_CAPABILITY } from '../fs/limits.js';
import { cleanName } from '../names.js';
import { splitLines } from './text.js';

export interface SpecsResult {
  capabilities: Capability[];
  /** Capability directories dropped at `MAX_CAPABILITIES` (R4). */
  truncated: number;
  warnings: ParseWarning[];
}

/**
 * Greedy to end of line, then trimmed in code.
 *
 * Linear: one unbounded quantifier, and nothing after it to backtrack into.
 * `/^###\s+Requirement:\s*(.*?)\s*$/` is the shape that stalled the task parser
 * on a long line — three adjacent quantifiers over the same input (R5).
 */
const REQUIREMENT = /^###[ \t]+Requirement:(.*)$/i;

/**
 * A fence opener or closer: three or more backticks or tildes, optionally
 * indented. Anchored, one unbounded quantifier, nothing after it (R5).
 */
const FENCE = /^[ \t]*(`{3,}|~{3,})/;

/**
 * Windows refuses these as file names whatever the extension (R2).
 *
 * `CONIN$`/`CONOUT$` and the superscript-digit forms (`COM²`) are included:
 * Win32 resolves those to devices too, and the list in most guides is short by
 * exactly those.
 *
 * This is the one pattern here with two adjacent quantifiers, which R5 forbids
 * in general. It is measured rather than argued: `con` plus a million spaces
 * runs in 5 ms, linear in the input, and a directory name is at most 255 bytes
 * in any case.
 */
const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[1-9\u00b2\u00b3\u00b9])[ \t]*(\..*)?$/i;

/** Trim spaces and tabs from both ends without a regex quantifier (R5). */
function trim(s: string): string {
  let start = 0;
  let end = s.length;
  const isSpace = (c: string | undefined) => c === ' ' || c === '\t';
  while (start < end && isSpace(s[start])) start++;
  while (end > start && isSpace(s[end - 1])) end--;
  return s.slice(start, end);
}

/**
 * Is `name` usable as one path segment of a capability folder? (R2)
 *
 * A name that is not is not a capability: it is skipped and reported, never
 * parsed and never linked. The check is on the name the filesystem gave us, so
 * a traversing or absolute name cannot become part of a path later.
 */
export function isCapabilityName(name: string): boolean {
  if (!name || name === '.' || name === '..') return false;
  // `basename` collapses a separator, so a name carrying one is not one segment.
  if (path.basename(name) !== name) return false;
  if (/[/\\:\0]/.test(name)) return false;
  if (RESERVED.test(name)) return false;
  // A trailing dot or space is allowed. Win32 is documented as stripping them,
  // which would make `auth.` and `auth` one folder with two names — but
  // measured on Windows 11 with Node 24, each is created, listed and read back
  // under the exact name given, so refusing them would reject folders that work.
  return true;
}

/** Requirements in one merged spec.md, with the line each is written on. */
export function parseRequirements(src: string): { requirements: Requirement[]; truncated: number } {
  const requirements: Requirement[] = [];
  let truncated = 0;
  const lines = splitLines(src);
  // A heading inside a fenced code block is an example of a requirement, not
  // one. A spec that documents its own format would otherwise count its own
  // examples, and open the reader at the wrong line.
  let fence: string | undefined;
  for (let i = 0; i < lines.length; i++) {
    const f = FENCE.exec(lines[i]!);
    if (f) {
      const marker = f[1]!;
      if (fence === undefined) fence = marker[0];
      // Closed only by the same character: a ``` block is not ended by a ~~~.
      else if (marker[0] === fence) fence = undefined;
      continue;
    }
    if (fence !== undefined) continue;
    const m = REQUIREMENT.exec(lines[i]!);
    if (!m) continue;
    if (requirements.length >= MAX_REQUIREMENTS_PER_CAPABILITY) {
      truncated++;
      continue;
    }
    requirements.push({ text: trim(m[1]!), line: i + 1 });
  }
  return { requirements, truncated };
}

/** What `loadSpecs` needs from the filesystem, so it can be read without one in tests. */
export interface SpecsReader {
  /**
   * Directory names directly under `dir`, excluding anything that is not a real
   * directory. Must not follow a symlink or a Windows junction (R3).
   */
  listDirs(dir: string): Promise<string[]>;
  /** The file's text, or undefined when it is missing, too big, or not a plain file (R3). */
  readIfExists(file: string, warnings: ParseWarning[]): Promise<string | undefined>;
}

/**
 * Read `openspec/specs/` into capabilities and their requirements.
 *
 * Only one level deep: `specs/<capability>/spec.md` and no recursion (R4), so a
 * nested directory cannot cost unbounded work.
 */
export async function loadSpecs(root: string, reader: SpecsReader): Promise<SpecsResult> {
  const warnings: ParseWarning[] = [];
  const specsDir = path.join(root, 'openspec', 'specs');
  const names = await reader.listDirs(specsDir);

  const capabilities: Capability[] = [];
  let truncated = 0;
  // Keyed by the cleaned label, only to report a collision. A Map, never an
  // object literal: a directory may be called `__proto__` (R9).
  const seenLabels = new Map<string, string>();

  for (const name of names) {
    if (!isCapabilityName(name)) {
      warnings.push({ file: 'openspec/specs', message: `skipped a capability folder whose name is not a single path segment: ${cleanName(name, 60)}` });
      continue;
    }
    if (capabilities.length >= MAX_CAPABILITIES) {
      truncated++;
      continue;
    }
    const file = path.join(specsDir, name, 'spec.md');
    const src = await reader.readIfExists(file, warnings);
    if (src === undefined) continue;

    const label = cleanName(name, 80) || name.slice(0, 80);
    const clash = seenLabels.get(label);
    if (clash !== undefined && clash !== name) {
      // Both are kept, each linking to its own folder. Neither silently
      // captures the other's link, and the warning says they look alike (R6).
      warnings.push({ file: `openspec/specs/${name}`, message: `two capability folders look the same on screen: ${label}` });
    } else {
      seenLabels.set(label, name);
    }

    const { requirements, truncated: dropped } = parseRequirements(src);
    if (dropped) {
      warnings.push({ file: `openspec/specs/${name}/spec.md`, message: `showing the first ${MAX_REQUIREMENTS_PER_CAPABILITY} requirements; ${dropped} more are not shown` });
    }
    capabilities.push({ name, label, file: `openspec/specs/${name}/spec.md`, requirements, truncated: dropped });
  }

  if (truncated) {
    warnings.push({ file: 'openspec/specs', message: `showing the first ${MAX_CAPABILITIES} capabilities; ${truncated} more are not shown` });
  }
  return { capabilities, truncated, warnings };
}
