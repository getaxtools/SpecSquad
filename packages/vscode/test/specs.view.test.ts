/**
 * The Specs view: merged capabilities, their requirements, and what the open
 * changes propose for each. Rule numbers refer to
 * `openspec/changes/finished-work/design.md`.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProject } from '@specsquad/core';
import { MAX_REQUIREMENTS_SENT, noOpenSpecModel, toBoardModel, type BoardModel } from '../src/model.js';
import { MAX_REQUIREMENTS_PER_CAPABILITY } from '@specsquad/core';
import { parseMessage, resolveCapabilityTarget } from '../src/messages.js';

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});
async function repo(): Promise<string> {
  const d = await mkdtemp();
  await mkdir(path.join(d, 'openspec/changes'), { recursive: true });
  return d;
}
async function mkdtemp(): Promise<string> {
  const { mkdtempReal } = await import('@test/tmp');
  const d = await mkdtempReal('specsquad-specsview-');
  dirs.push(d);
  return d;
}
const put = async (root: string, rel: string, text: string) => {
  await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
  await writeFile(path.join(root, rel), text);
};

const AUTH = `# auth

## Requirements

### Requirement: Users sign in with a password
The system SHALL accept a password.

### Requirement: Sessions expire
The system SHALL end a session after an hour.
`;

describe('capabilities on the board model (3.2)', () => {
  it('carries each capability, its label and its requirements', async () => {
    const d = await repo();
    await put(d, 'openspec/specs/auth/spec.md', AUTH);
    const m = toBoardModel(await loadProject(d));
    expect(m.capabilities).toHaveLength(1);
    expect(m.capabilities[0]).toMatchObject({ name: 'auth', label: 'auth', truncated: 0 });
    expect(m.capabilities[0]!.requirements).toEqual([
      { text: 'Users sign in with a password', line: 5 },
      { text: 'Sessions expire', line: 8 },
    ]);
  });

  it('shows a repo whose specs all live in open changes as proposed, without complaint (3.4)', async () => {
    const d = await repo();
    await put(d, 'openspec/changes/add-auth/proposal.md', '# a\n');
    await put(d, 'openspec/changes/add-auth/specs/auth/spec.md', '## ADDED Requirements\n### Requirement: New thing\n');
    const m = toBoardModel(await loadProject(d));
    // Nothing is merged, so nothing is agreed — but the work is real and is
    // shown as proposed rather than as an empty page.
    expect(m.capabilities.map((c) => ({ name: c.name, proposedOnly: c.proposedOnly }))).toEqual([{ name: 'auth', proposedOnly: true }]);
    expect(m.warnings.filter((w) => w.includes('openspec/specs'))).toEqual([]);
  });

  it('says nothing is specified at all when a repo has no specs anywhere', async () => {
    const d = await repo();
    await put(d, 'openspec/changes/idea/proposal.md', '# i\n');
    const m = toBoardModel(await loadProject(d));
    expect(m.capabilities).toEqual([]);
  });

  it('names the deltas each open change proposes per capability (3.3)', async () => {
    const d = await repo();
    await put(d, 'openspec/specs/auth/spec.md', AUTH);
    await put(d, 'openspec/changes/harden-auth/proposal.md', '# h\n');
    await put(d, 'openspec/changes/harden-auth/specs/auth/spec.md', '## ADDED Requirements\n### Requirement: Two factor\n\n## MODIFIED Requirements\n### Requirement: Sessions expire\n');
    const m = toBoardModel(await loadProject(d));
    const auth = m.capabilities.find((c) => c.name === 'auth')!;
    expect(auth.deltas.map((x) => ({ changeId: x.changeId, kind: x.kind, count: x.count })).sort((a, b) => a.kind.localeCompare(b.kind))).toEqual([
      { changeId: 'harden-auth', kind: 'added', count: 1 },
      { changeId: 'harden-auth', kind: 'modified', count: 1 },
    ]);
    // The delta link opens the change's own spec file, which needs its folder.
    expect(auth.deltas[0]!.dir).toBe('openspec/changes/harden-auth');
  });

  it('lists a capability an open change proposes but no merged spec defines', async () => {
    const d = await repo();
    await put(d, 'openspec/specs/auth/spec.md', AUTH);
    await put(d, 'openspec/changes/add-billing/proposal.md', '# b\n');
    await put(d, 'openspec/changes/add-billing/specs/billing/spec.md', '## ADDED Requirements\n### Requirement: Invoices\n');
    const m = toBoardModel(await loadProject(d));
    const billing = m.capabilities.find((c) => c.name === 'billing');
    // Otherwise a brand-new capability is invisible until its change is
    // archived, in the one view meant to say what the system does.
    expect(billing).toBeDefined();
    expect(billing).toMatchObject({ label: 'billing', proposedOnly: true, requirements: [], truncated: 0 });
    expect(billing!.deltas).toEqual([{ changeId: 'add-billing', dir: 'openspec/changes/add-billing', kind: 'added', count: 1 }]);
    // A merged capability is not marked proposed-only.
    expect(m.capabilities.find((c) => c.name === 'auth')!.proposedOnly).toBeUndefined();
  });

  it('does not offer to open a spec.md that does not exist', async () => {
    const d = await repo();
    await put(d, 'openspec/changes/add-billing/proposal.md', '# b\n');
    await put(d, 'openspec/changes/add-billing/specs/billing/spec.md', '## ADDED Requirements\n### Requirement: Invoices\n');
    const m = toBoardModel(await loadProject(d));
    expect(m.capabilities.map((c) => c.name)).toEqual(['billing']);
    // Refused by the host, not merely unlinked in the view: a proposed-only
    // name comes from a change's own specs/ folder, which loadSpecs never
    // validated, so the host must not build a path from it.
    expect(resolveCapabilityTarget(m, { type: 'openCapability', capability: 'billing' })).toBeUndefined();
    expect(m.capabilities[0]!.proposedOnly).toBe(true);
  });

  it('leaves an archived change out of the proposed deltas', async () => {
    const d = await repo();
    await put(d, 'openspec/specs/auth/spec.md', AUTH);
    await put(d, 'openspec/changes/archive/2026-02-10-old/proposal.md', '# o\n');
    await put(d, 'openspec/changes/archive/2026-02-10-old/specs/auth/spec.md', '## ADDED Requirements\n### Requirement: Done already\n');
    const m = toBoardModel(await loadProject(d));
    // Its deltas are already merged into the spec; showing them as proposed
    // would say the finished work is still pending.
    expect(m.capabilities.find((c) => c.name === 'auth')!.deltas).toEqual([]);
  });

  it('reports a capability with no requirements written yet', async () => {
    const d = await repo();
    await put(d, 'openspec/specs/empty/spec.md', '# empty\n\nNothing specified.\n');
    const m = toBoardModel(await loadProject(d));
    expect(m.capabilities[0]).toMatchObject({ name: 'empty', requirements: [], truncated: 0 });
  });

  it('caps requirements across capabilities, by whole capabilities (R4)', async () => {
    const d = await repo();
    // Enough capabilities, each at the per-capability cap, to pass the global
    // one. Both caps are real; this test is about the global one.
    const per = MAX_REQUIREMENTS_PER_CAPABILITY;
    const many = Array.from({ length: per }, (_, i) => `### Requirement: R${i}`).join('\n');
    const n = Math.floor(MAX_REQUIREMENTS_SENT / per) + 1;
    const names = Array.from({ length: n }, (_, i) => `cap${String(i).padStart(2, '0')}`);
    for (const name of names) await put(d, `openspec/specs/${name}/spec.md`, many);
    const m = toBoardModel(await loadProject(d));
    // Every capability is listed, so none disappears from the view.
    expect(m.capabilities.map((c) => c.name)).toEqual(names);
    const sent = m.capabilities.reduce((t, c) => t + c.requirements.length, 0);
    expect(sent).toBeLessThanOrEqual(MAX_REQUIREMENTS_SENT);
    const b = m.capabilities[m.capabilities.length - 1];
    // The one that did not fit says how many it is not showing, rather than
    // appearing to have none.
    expect(b!.requirements).toEqual([]);
    expect(b!.truncated).toBe(per);
  });

  it('an empty model lists no capabilities', () => {
    expect(noOpenSpecModel('p').capabilities).toEqual([]);
    expect(toBoardModel(undefined).capabilities).toEqual([]);
  });
});

describe('opening a merged capability (R1, 5.1)', () => {
  const model = (names: string[]): BoardModel => ({
    ...noOpenSpecModel('p'),
    capabilities: names.map((name) => ({ name, label: name, requirements: [], truncated: 0, deltas: [] })),
  });

  it('resolves a capability the model lists, to its own spec.md', () => {
    expect(resolveCapabilityTarget(model(['auth']), { type: 'openCapability', capability: 'auth' })).toBe('openspec/specs/auth/spec.md');
  });

  it('refuses a capability the model does not list', () => {
    const m = model(['auth']);
    for (const capability of ['routing', '../../../etc/passwd', '..', 'auth/../../x', 'AUTH', '']) {
      expect(resolveCapabilityTarget(m, { type: 'openCapability', capability }), capability).toBeUndefined();
    }
  });

  it('refuses a name that is not a single path segment, whatever the model says', () => {
    // Defence in depth: readdir can never hand back a name containing a
    // separator, so this is unreachable today. It is checked anyway so the
    // invariant holds whatever a later change puts on the model, rather than
    // leaving isPathInside — a backstop, by R1 — as the only control.
    const m: BoardModel = {
      ...noOpenSpecModel('p'),
      capabilities: ['..', '../../../etc/passwd', 'C:', 'a/b', 'a\\b', 'CON'].map((name) => ({
        name,
        label: name,
        requirements: [],
        truncated: 0,
        deltas: [],
      })),
    };
    for (const c of m.capabilities) {
      expect(resolveCapabilityTarget(m, { type: 'openCapability', capability: c.name }), c.name).toBeUndefined();
    }
  });

  it('matches on the on-disk name, not the displayed label', () => {
    // R6: the label is cleaned for display, so a message naming the label must
    // not resolve — only the exact folder name does.
    const m: BoardModel = { ...noOpenSpecModel('p'), capabilities: [{ name: 'au\u200Bth', label: 'auth', requirements: [], truncated: 0, deltas: [] }] };
    expect(resolveCapabilityTarget(m, { type: 'openCapability', capability: 'auth' })).toBeUndefined();
    expect(resolveCapabilityTarget(m, { type: 'openCapability', capability: 'au\u200Bth' })).toBe('openspec/specs/au\u200Bth/spec.md');
  });

  it('validates the message shape before anything looks at it', () => {
    expect(parseMessage({ type: 'openCapability', capability: 'auth' })).toEqual({ type: 'openCapability', capability: 'auth' });
    expect(parseMessage({ type: 'openCapability', capability: 'auth', line: 12 })).toEqual({ type: 'openCapability', capability: 'auth', line: 12 });
    for (const bad of [
      { type: 'openCapability' },
      { type: 'openCapability', capability: '' },
      { type: 'openCapability', capability: 'x'.repeat(301) },
      { type: 'openCapability', capability: 42 },
      { type: 'openCapability', capability: 'auth', line: 0 },
      { type: 'openCapability', capability: 'auth', line: -1 },
      { type: 'openCapability', capability: 'auth', line: 1.5 },
      { type: 'openCapability', capability: 'auth', line: 2_000_000 },
      { type: 'openCapability', capability: 'auth', line: '3' },
    ]) {
      expect(parseMessage(bad), JSON.stringify(bad)).toBeUndefined();
    }
  });
});

describe('the Specs view reaches the host only through the model', () => {
  const src = readFileSync(fileURLToPath(new URL('../webview/board.ts', import.meta.url)), 'utf8');

  it('never posts a path, only a capability name the host looks up', () => {
    // R1: the one promise this view could weaken is "the webview can only ask
    // the host for allow-listed actions". Posting a path would weaken it to
    // "the webview can ask the host to open any file under the plan root".
    const posts = [...src.matchAll(/post\(\{ type: 'openCapability'[^}]*\}/g)].map((m) => m[0]);
    expect(posts.length).toBeGreaterThan(0);
    for (const p of posts) {
      expect(p, p).not.toMatch(/file:|path:|dir:/);
      expect(p, p).toMatch(/capability: c\.name/);
    }
  });

  it('draws the cleaned label and never the on-disk name', () => {
    expect(src).toMatch(/button\(c\.label,/);
    // c.name appears only inside the messages the host resolves.
    const drawn = [...src.matchAll(/el\('[a-z]+', '[^']*', c\.name\)/g)];
    expect(drawn).toEqual([]);
  });
});
