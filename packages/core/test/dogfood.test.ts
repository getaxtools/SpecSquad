/**
 * SpecSquad reads its own repo.
 *
 * Every other test runs against a fixture built for the test. This one points the
 * parser at `openspec/` at the repo root: a real plan, edited by hand as the work
 * moves, with no guarantee it stays tidy. It is here to catch the case where the
 * parser is fine on fixtures and wrong on a repo someone actually maintains.
 *
 * If it fails after you edit `openspec/`, the assertion message names the file:
 * a parse warning here is a real signal, not test noise. The tier expectations
 * assume the built-in policy, which is why the first test pins `policySource` -
 * a stray `specsquad init` at the repo root would otherwise quietly change what
 * this file tests (`.gitignore` keeps that file out of git).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadProject, type Project } from '@specsquad/core';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../../..', import.meta.url));

describe('SpecSquad on its own repo', () => {
  let p: Project;
  beforeAll(async () => {
    p = await loadProject(REPO);
  });

  it('parses openspec/ with no warnings and no orphaned overrides', () => {
    expect(p.warnings).toEqual([]);
    expect(p.orphans).toEqual([]);
    expect(p.changes.length).toBeGreaterThan(0);
    // The tier checks below only mean anything against the built-in policy.
    expect(p.policySource).toBe('builtin');
  });

  it('every change has a proposal, and every open change has tasks', () => {
    for (const c of p.changes) {
      expect(c.hasProposal, `${c.id} proposal.md`).toBe(true);
      if (c.status !== 'proposed' && c.status !== 'archived') {
        expect(c.tasks.length, `${c.id} tasks.md`).toBeGreaterThan(0);
      }
    }
  });

  it('every change records what it changes as spec deltas', () => {
    // A change that ships behaviour and writes no requirement leaves the specs
    // telling only half the story: the tasks say what was done, nothing says
    // what the result has to keep doing. Caught here rather than at review,
    // because this repo's own plan is the one nobody is reviewing.
    for (const c of p.changes) {
      const total = c.deltas.reduce((n, d) => n + d.count, 0);
      expect(total, `${c.id} specs/*/spec.md`).toBeGreaterThan(0);
    }
  });

  it('every task gets a tier, a model and a reason', () => {
    const tasks = p.changes.flatMap((c) => c.tasks);
    expect(tasks.length).toBeGreaterThan(0);
    for (const t of tasks) {
      expect(Object.keys(p.policy.tiers), t.key).toContain(t.routing.tier);
      expect(t.routing.model, t.key).toBeTruthy();
      expect(t.routing.reason, t.key).toBeTruthy();
    }
  });

  it('task keys are unique, so an override cannot land on two tasks', () => {
    const keys = p.changes.flatMap((c) => c.tasks).map((t) => t.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('the queue only offers work that is not done', () => {
    for (const e of p.queue) expect(e.task.done, e.task.key).toBe(false);
  });
});
