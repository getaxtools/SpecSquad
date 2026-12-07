import { promises as fs } from 'node:fs';
import path from 'node:path';
import { LineCounter, isNode, parseDocument } from 'yaml';
import { policySchema, type Policy } from './schema.js';

export const POLICY_PATH = '.specsquad/routing.yaml';
const MAX_POLICY_BYTES = 256 * 1024;

export const DEFAULT_POLICY_YAML = `# SpecSquad routing policy. Docs: docs/policy-reference.md
version: 1
default: standard
tiers:
  light:    { model: haiku,  effort: low }
  standard: { model: sonnet, effort: medium }
  heavy:    { model: opus,   effort: high }
  critical: { model: opus,   effort: xhigh }
rules:
  - tier: critical
    when: { text_any: [auth, payment, secret, permission] }
  - tier: heavy
    when: { paths_any: ["db/migrations/**", "src/core/**"] }
  - tier: light
    when: { text_any: [docs, readme, rename, typo] }
review:
  after_tiers: [heavy, critical]
  reviewer: critical
limits:
  max_parallel: 3
`;

export interface PolicyIssue {
  path: string;
  line?: number;
  message: string;
  severity: 'error' | 'warning';
}

export interface PolicyResult {
  policy?: Policy;
  issues: PolicyIssue[];
  /** 'file' when read from disk, 'builtin' when no file exists. */
  source: 'file' | 'builtin';
}

/** Parse and validate policy YAML text. Never throws on bad input. */
export function parsePolicy(src: string): Omit<PolicyResult, 'source'> {
  const issues: PolicyIssue[] = [];
  if (src.length > MAX_POLICY_BYTES) {
    return { issues: [{ path: '', message: `policy file is larger than ${MAX_POLICY_BYTES} bytes`, severity: 'error' }] };
  }
  const lc = new LineCounter();
  const doc = parseDocument(src, { lineCounter: lc, prettyErrors: false, uniqueKeys: true, customTags: [] });
  for (const e of doc.errors) {
    const line = e.linePos?.[0]?.line ?? (typeof e.pos?.[0] === 'number' ? lc.linePos(e.pos[0]).line : undefined);
    issues.push({ path: '', ...(line ? { line } : {}), message: e.message.split('\n')[0]!, severity: 'error' });
  }
  if (issues.length) return { issues };

  let raw: unknown;
  try {
    raw = doc.toJS({ maxAliasCount: 20 });
  } catch (e) {
    return { issues: [{ path: '', message: (e as Error).message, severity: 'error' }] };
  }

  const parsed = policySchema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const p = issue.path.map(String);
      const node = doc.getIn(issue.path as (string | number)[], true);
      let line: number | undefined;
      if (isNode(node) && node.range) line = lc.linePos(node.range[0]).line;
      else if (p.length > 1) {
        const parent = doc.getIn(issue.path.slice(0, -1) as (string | number)[], true);
        if (isNode(parent) && parent.range) line = lc.linePos(parent.range[0]).line;
      }
      issues.push({ path: p.join('.'), ...(line ? { line } : {}), message: issue.message, severity: 'error' });
    }
    return { issues };
  }

  issues.push(...compatibilityWarnings(parsed.data));
  return { policy: parsed.data, issues };
}

/** Model/effort pairs Claude Code is documented not to honour. */
export function compatibilityWarnings(policy: Policy): PolicyIssue[] {
  const out: PolicyIssue[] = [];
  for (const [name, t] of Object.entries(policy.tiers)) {
    const at = `tiers.${name}`;
    if (t.effort === 'xhigh' && /^claude-(opus|sonnet)-4-6/.test(t.model)) {
      out.push({ path: at, message: `${t.model} has no xhigh effort; it runs as high`, severity: 'warning' });
    }
    if (/^claude-[a-z]+-4-[0-5]\b|^claude-3/.test(t.model)) {
      out.push({ path: at, message: `${t.model} may not support effort levels; effort will be ignored`, severity: 'warning' });
    }
    if (t.effort === 'max') {
      out.push({ path: at, message: 'effort "max" may not be honoured outside an interactive session; prefer xhigh', severity: 'warning' });
    }
    if (t.model === 'inherit') {
      out.push({ path: at, message: 'model "inherit" uses whatever model the session runs; routing will not change the model', severity: 'warning' });
    }
  }
  return out;
}

/** Load <root>/.specsquad/routing.yaml, or the built-in default if it does not exist. */
export async function loadPolicy(root: string): Promise<PolicyResult> {
  const file = path.join(root, POLICY_PATH);
  let src: string;
  try {
    const st = await fs.lstat(file);
    if (!st.isFile()) {
      return { source: 'file', issues: [{ path: '', message: `${POLICY_PATH} is not a regular file`, severity: 'error' }] };
    }
    src = await fs.readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      return { ...parsePolicy(DEFAULT_POLICY_YAML), source: 'builtin' };
    }
    throw e;
  }
  return { ...parsePolicy(src), source: 'file' };
}
