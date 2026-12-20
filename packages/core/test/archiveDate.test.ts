/**
 * An archive folder's date is written by whoever opened the pull request, and
 * the Finished view turns it into a group heading. A shape-only check accepts
 * `2026-02-30`, which `new Date` rolls forward to March 1 — a date shown to a
 * user that is not the one on disk. Rule R7 of this change's threat model.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isRealArchiveDate, loadChange } from '@specsquad/core';
import { mkdtempReal } from '@test/tmp';

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

/** An archive folder with one ticked task, and the loaded change. */
async function archived(folder: string) {
  const root = await mkdtempReal('specsquad-archdate-');
  dirs.push(root);
  const dir = path.join(root, 'openspec/changes/archive', folder);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'proposal.md'), '# a\n');
  await writeFile(path.join(dir, 'tasks.md'), '## 1. A\n- [x] 1.1 Fix typo in docs\n');
  return loadChange(root, dir, true);
}

describe('isRealArchiveDate', () => {
  const today = new Date('2026-12-20T00:00:00Z');

  it('accepts a real, plausible date', () => {
    for (const v of ['2026-01-01', '2000-01-01', '2024-02-29', '2026-12-20', '2026-12-31']) {
      expect(isRealArchiveDate(v, new Date('2026-12-31T00:00:00Z')), v).toBe(true);
    }
  });

  it('refuses a date that is not on the calendar', () => {
    // 2026-02-30 is the dangerous one: the shape matches, and Date rolls it to
    // March 1, so a shape-only check displays a day that is not on disk.
    for (const v of ['2026-02-30', '2026-13-45', '9999-99-99', '0000-00-00', '2023-02-29', '2026-04-31', '2026-00-10', '2026-01-00']) {
      expect(isRealArchiveDate(v, today), v).toBe(false);
    }
  });

  it('gets leap years right', () => {
    expect(isRealArchiveDate('2000-02-29', today)).toBe(true); // divisible by 400
    expect(isRealArchiveDate('2024-02-29', today)).toBe(true);
    expect(isRealArchiveDate('2023-02-29', today)).toBe(false);
    // 2100 is not a leap year, but it is also out of the window either way.
    expect(isRealArchiveDate('2100-02-29', today)).toBe(false);
  });

  it('refuses a date outside the plausible window', () => {
    expect(isRealArchiveDate('2030-01-01', today)).toBe(false);
    expect(isRealArchiveDate('1999-12-31', today)).toBe(false);
    expect(isRealArchiveDate('1970-01-01', today)).toBe(false);
    expect(isRealArchiveDate('2000-01-01', today)).toBe(true);
  });

  it('allows one day of slack, so a repo archived further east is not called a forgery', () => {
    expect(isRealArchiveDate('2026-12-21', today)).toBe(true);
    expect(isRealArchiveDate('2026-12-22', today)).toBe(false);
    // The slack is the same wherever in the day the clock sits.
    for (const h of ['00:00:00.000Z', '12:00:00.000Z', '23:59:59.999Z']) {
      const now = new Date(`2026-12-20T${h}`);
      expect(isRealArchiveDate('2026-12-21', now), h).toBe(true);
      expect(isRealArchiveDate('2026-12-22', now), h).toBe(false);
    }
  });

  it('carries the slack across a year boundary', () => {
    const newYearsEve = new Date('2026-12-31T23:59:59Z');
    expect(isRealArchiveDate('2027-01-01', newYearsEve)).toBe(true);
    expect(isRealArchiveDate('2027-01-02', newYearsEve)).toBe(false);
    expect(isRealArchiveDate('2025-12-31', new Date('2026-01-01T00:00:00Z'))).toBe(true);
  });

  it('refuses anything that is not exactly the YYYY-MM-DD shape', () => {
    for (const v of ['', '2026-1-1', '2026-01-01x', 'x2026-01-01', '20260101', '2026/01/01', '2026-01-01\n', ' 2026-01-01', '+2026-01-01', '2026-01-01T00:00:00Z', '２０２６-０１-０１']) {
      expect(isRealArchiveDate(v, today), JSON.stringify(v)).toBe(false);
    }
  });

  it('works without being handed a clock', () => {
    expect(isRealArchiveDate('2020-06-15')).toBe(true);
    expect(isRealArchiveDate('2026-02-30')).toBe(false);
  });
});

describe('loadChange on an archive folder', () => {
  it('takes the date and the id apart when the date is real', async () => {
    const { change, warnings } = await archived('2026-02-10-ship-it');
    expect(change.id).toBe('ship-it');
    expect(change.archivedAt).toBe('2026-02-10');
    expect(warnings.filter((w) => w.message.includes('real date'))).toEqual([]);
  });

  it('treats an impossible date as undated, keeps the whole folder name, and warns', async () => {
    const { change, warnings } = await archived('2026-02-30-rolled');
    // The whole folder name stays the id, so nothing is lost and the change is
    // still findable by what is actually on disk.
    expect(change.id).toBe('2026-02-30-rolled');
    expect(change.archivedAt).toBeUndefined();
    expect(warnings.filter((w) => w.message.includes('not a real date'))).toHaveLength(1);
  });

  it('treats a far-future date the same way, so it cannot sort above real work', async () => {
    const { change, warnings } = await archived('9999-99-99-future');
    expect(change.id).toBe('9999-99-99-future');
    expect(change.archivedAt).toBeUndefined();
    expect(warnings.some((w) => w.message.includes('not a real date'))).toBe(true);
  });

  it('leaves a folder with no date at all alone, without a warning', async () => {
    const { change, warnings } = await archived('just-a-name');
    expect(change.id).toBe('just-a-name');
    expect(change.archivedAt).toBeUndefined();
    // No date was claimed, so there is nothing to complain about.
    expect(warnings.filter((w) => w.message.includes('real date'))).toEqual([]);
  });
});
