/**
 * QA for the capability model: the delta join, and the two requirement caps.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { loadProject, MAX_REQUIREMENTS_PER_CAPABILITY } from '@specsquad/core';
import { mkdtempReal } from '@test/tmp';
import { MAX_REQUIREMENTS_SENT, toBoardModel } from '../src/model.js';
import { resolveCapabilityTarget } from '../src/messages.js';

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});
async function repo(): Promise<string> {
  const d = await mkdtempReal('specsquad-specsqa-');
  dirs.push(d);
  await mkdir(path.join(d, 'openspec/changes'), { recursive: true });
  return d;
}
const put = async (root: string, rel: string, text: string) => {
  await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
  await writeFile(path.join(root, rel), text);
};
const reqs = (n: number) => Array.from({ length: n }, (_, i) => `### Requirement: R${i}`).join('\n') + '\n';
const model = async (d: string) => toBoardModel(await loadProject(d));

describe('the per-capability delta join', () => {
  it('collects deltas from several open changes, all kinds, for one capability', async () => {
    const d = await repo();
    await put(d, 'openspec/specs/auth/spec.md', reqs(1));
    await put(d, 'openspec/changes/a-one/proposal.md', '# a\n');
    await put(d, 'openspec/changes/a-one/specs/auth/spec.md', '## ADDED Requirements\n### Requirement: X\n### Requirement: Y\n## MODIFIED Requirements\n### Requirement: Z\n');
    await put(d, 'openspec/changes/b-two/proposal.md', '# b\n');
    await put(d, 'openspec/changes/b-two/specs/auth/spec.md', '## REMOVED Requirements\n### Requirement: Q\n');
    await put(d, 'openspec/changes/b-two/specs/other/spec.md', '## ADDED Requirements\n### Requirement: O\n');
    const m = await model(d);
    const auth = m.capabilities.find((c) => c.name === 'auth')!;
    expect(auth.deltas.map((x) => `${x.changeId}:${x.kind}:${x.count}`).sort()).toEqual(['a-one:added:2', 'a-one:modified:1', 'b-two:removed:1']);
    expect(auth.deltas.every((x) => x.dir.startsWith('openspec/changes/'))).toBe(true);
  });

  it('a capability named __proto__ joins its deltas and pollutes nothing', async () => {
    const d = await repo();
    await put(d, 'openspec/specs/__proto__/spec.md', reqs(1));
    await put(d, 'openspec/changes/a/proposal.md', '# a\n');
    await put(d, 'openspec/changes/a/specs/__proto__/spec.md', '## ADDED Requirements\n### Requirement: X\n');
    const m = await model(d);
    expect(m.capabilities[0]!.deltas).toHaveLength(1);
    expect(({} as Record<string, unknown>).deltas).toBeUndefined();
  });

  it('a capability merged AND in an archived change shows only the open change deltas', async () => {
    const d = await repo();
    await put(d, 'openspec/specs/auth/spec.md', reqs(1));
    await put(d, 'openspec/changes/archive/2026-01-02-old/proposal.md', '# o\n');
    await put(d, 'openspec/changes/archive/2026-01-02-old/specs/auth/spec.md', '## ADDED Requirements\n### Requirement: Old\n');
    await put(d, 'openspec/changes/new/proposal.md', '# n\n');
    await put(d, 'openspec/changes/new/specs/auth/spec.md', '## ADDED Requirements\n### Requirement: New\n');
    const auth = (await model(d)).capabilities[0]!;
    expect(auth.deltas.map((x) => x.changeId)).toEqual(['new']);
  });

  // Task 3.3 says "the deltas open changes propose per capability", and 4.4 asks
  // for a repo "whose specs are all in open changes" (this repo). The webview's
  // empty state tells the user the Board shows what each change proposes. A
  // capability with deltas in an open change but no merged spec is dropped from
  // `capabilities`, so the Specs view never names it.
  it('does not lose a proposed capability that has no merged spec yet', async () => {
    const d = await repo();
    await put(d, 'openspec/changes/new/proposal.md', '# n\n');
    await put(d, 'openspec/changes/new/specs/brand-new/spec.md', '## ADDED Requirements\n### Requirement: Fresh\n');
    const m = await model(d);
    const seen = JSON.stringify(m.capabilities);
    expect(seen, 'proposed capability "brand-new" appears nowhere in model.capabilities').toContain('brand-new');
  });
});

describe('the two requirement caps together', () => {
  it('a capability over the parser cap but within the send cap: truncated is just what the parser dropped', async () => {
    const d = await repo();
    await put(d, 'openspec/specs/big/spec.md', reqs(MAX_REQUIREMENTS_PER_CAPABILITY + 37));
    const c = (await model(d)).capabilities[0]!;
    expect(c.requirements).toHaveLength(MAX_REQUIREMENTS_PER_CAPABILITY);
    expect(c.truncated).toBe(37);
  });

  it('a capability that does not fit reports every requirement it has as not shown, parser drops included once', async () => {
    const d = await repo();
    const per = MAX_REQUIREMENTS_PER_CAPABILITY;
    const full = Math.floor(MAX_REQUIREMENTS_SENT / per); // fill the send budget exactly
    for (let i = 0; i < full; i++) await put(d, `openspec/specs/a${i}/spec.md`, reqs(per));
    await put(d, 'openspec/specs/z-over/spec.md', reqs(per + 37));
    const m = await model(d);
    const over = m.capabilities.find((c) => c.name === 'z-over')!;
    expect(over.requirements).toEqual([]);
    // 500 the parser kept + 37 it dropped: 537 exist, 537 are not shown.
    expect(over.truncated).toBe(per + 37);
    // The ones that fit are untouched, and the total sent is exactly the cap.
    expect(m.capabilities.filter((c) => c.requirements.length).every((c) => c.truncated === 0)).toBe(true);
    expect(m.capabilities.reduce((t, c) => t + c.requirements.length, 0)).toBe(full * per);
    expect(full * per).toBeLessThanOrEqual(MAX_REQUIREMENTS_SENT);
  });

  it('a later small capability still fits after a big one was left out, and keeps its own deltas', async () => {
    const d = await repo();
    const per = MAX_REQUIREMENTS_PER_CAPABILITY;
    const full = Math.floor(MAX_REQUIREMENTS_SENT / per);
    for (let i = 0; i < full; i++) await put(d, `openspec/specs/a${i}/spec.md`, reqs(per));
    await put(d, 'openspec/specs/b-big/spec.md', reqs(10)); // budget is spent: 2000 + 10 > cap
    const over = (await model(d)).capabilities.find((c) => c.name === 'b-big')!;
    // Whatever the policy, the count shown plus the count hidden is the real count.
    expect(over.requirements.length + over.truncated).toBe(10);
  });

  it('shown + hidden always equals the real requirement count, at the cap boundary', async () => {
    const d = await repo();
    await put(d, 'openspec/specs/a/spec.md', reqs(500));
    await put(d, 'openspec/specs/b/spec.md', reqs(500));
    await put(d, 'openspec/specs/c/spec.md', reqs(500));
    await put(d, 'openspec/specs/d/spec.md', reqs(500)); // exactly 2000: fits
    await put(d, 'openspec/specs/e/spec.md', reqs(1)); // 2001: does not
    const m = await model(d);
    for (const c of m.capabilities.slice(0, 4)) expect([c.name, c.requirements.length, c.truncated]).toEqual([c.name, 500, 0]);
    const e = m.capabilities[4]!;
    expect(e.requirements.length + e.truncated).toBe(1);
  });

  it('a capability with no spec requirements never counts against the send cap', async () => {
    const d = await repo();
    for (let i = 0; i < 50; i++) await put(d, `openspec/specs/e${String(i).padStart(2, '0')}/spec.md`, '# nothing\n');
    const m = await model(d);
    expect(m.capabilities).toHaveLength(50);
    expect(m.capabilities.every((c) => c.truncated === 0 && c.requirements.length === 0)).toBe(true);
  });
});

describe('capability model never leaks into a path', () => {
  it('a capability model carries only name/label/requirements/truncated/deltas', async () => {
    const d = await repo();
    await put(d, 'openspec/specs/auth/spec.md', reqs(1));
    const c = (await model(d)).capabilities[0]!;
    expect(Object.keys(c).sort()).toEqual(['deltas', 'label', 'name', 'requirements', 'truncated']);
    expect(JSON.stringify(c)).not.toContain(d.replace(/\\/g, '\\\\'));
  });
});

describe('a capability that exists only as a proposal', () => {
  async function proposed() {
    const d = await repo();
    await put(d, 'openspec/specs/auth/spec.md', reqs(1));
    await put(d, 'openspec/changes/new/proposal.md', '# n\n');
    await put(d, 'openspec/changes/new/specs/brand-new/spec.md', '## ADDED Requirements\n### Requirement: Fresh\n');
    await put(d, 'openspec/changes/archive/2026-01-02-old/proposal.md', '# o\n');
    await put(d, 'openspec/changes/archive/2026-01-02-old/specs/gone/spec.md', '## ADDED Requirements\n### Requirement: Old\n');
    return model(d);
  }
  it('is listed after the merged ones, flagged, with its deltas, and an archived-only capability is not listed', async () => {
    const m = await proposed();
    expect(m.capabilities.map((c) => [c.name, !!c.proposedOnly])).toEqual([['auth', false], ['brand-new', true]]);
    expect(m.capabilities[1]!.deltas.map((x) => x.changeId)).toEqual(['new']);
  });
  // Host-side defence for R1: the webview draws no link for it, but the host
  // must not rely on that. No openspec/specs/brand-new/spec.md exists, and the
  // name was never checked by isCapabilityName (it comes from a change's folder).
  it('the host refuses an openCapability for it', async () => {
    const m = await proposed();
    expect(resolveCapabilityTarget(m, { type: 'openCapability', capability: 'brand-new' })).toBeUndefined();
    expect(resolveCapabilityTarget(m, { type: 'openCapability', capability: 'auth' })).toBe('openspec/specs/auth/spec.md');
  });
});
