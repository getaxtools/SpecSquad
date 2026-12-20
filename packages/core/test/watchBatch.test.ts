import { describe, expect, it, vi } from 'vitest';
import { Batcher, MAX_BATCH, StormDetector, WATCH_DIRS, isRootSignal, toRepoPath } from '@specsquad/core';

describe('toRepoPath', () => {
  it('rejects . and .. segments', () => {
    for (const f of ['..', '../..', 'add-x/../../..', './..', '..\\..', 'a/./b/../..', '.']) {
      expect(toRepoPath('openspec/changes', f), f).toBeUndefined();
    }
  });

  it('rejects absolute, drive-letter and extended-length filenames', () => {
    for (const f of ['\\\\?\\C:\\repo\\openspec\\changes', 'C:\\repo\\x', '/etc/passwd', '\\\\?\\UNC\\s\\share\\x', '\\\\.\\pipe\\x']) {
      expect(toRepoPath('openspec/changes', f), f).toBeUndefined();
    }
  });

  it('rejects missing, empty and NUL-bearing filenames', () => {
    expect(toRepoPath('openspec/changes', null)).toBeUndefined();
    expect(toRepoPath('openspec/changes', undefined)).toBeUndefined();
    expect(toRepoPath('openspec/changes', '')).toBeUndefined();
    expect(toRepoPath('openspec/changes', 'a\0b')).toBeUndefined();
  });

  it('maps plain names to repo-relative slash paths', () => {
    expect(toRepoPath('openspec/changes', 'add-x\\tasks.md')).toBe('openspec/changes/add-x/tasks.md');
    expect(toRepoPath('openspec/changes', 'add-x/tasks.md')).toBe('openspec/changes/add-x/tasks.md');
    expect(toRepoPath('openspec/changes', 'archive/2026-01-01-y/tasks.md')).toBe('openspec/changes/archive/2026-01-01-y/tasks.md');
    expect(toRepoPath('.specsquad', 'routing.yaml')).toBe('.specsquad/routing.yaml');
  });

  it('watches the folders the extension watches', () => {
    // openspec/specs too: merged specs are read into capabilities, so an edit
    // there changes what the product shows.
    expect([...WATCH_DIRS]).toEqual(['openspec/changes', 'openspec/specs', '.specsquad']);
  });
});

describe('isRootSignal', () => {
  it('flags absolute/extended-length names and the watched folder itself', () => {
    expect(isRootSignal('openspec/changes', '\\\\?\\C:\\r\\openspec\\changes')).toBe(true);
    expect(isRootSignal('openspec/changes', 'changes')).toBe(true);
    expect(isRootSignal('openspec/changes', 'C:\\r\\x')).toBe(true);
  });
  it('does not flag ordinary paths inside the folder', () => {
    expect(isRootSignal('openspec/changes', 'add-x/tasks.md')).toBe(false);
    expect(isRootSignal('openspec/changes', null)).toBe(false);
  });
});

describe('Batcher', () => {
  it('flushes under a continuous stream instead of starving', async () => {
    vi.useFakeTimers();
    try {
      const flushes: string[][] = [];
      const b = new Batcher(async (f) => void flushes.push(f.paths));
      // An event every 10ms for 2s: a reset-only debounce would never fire.
      for (let i = 0; i < 200; i++) {
        b.add(`openspec/changes/c${i}/tasks.md`);
        await vi.advanceTimersByTimeAsync(10);
      }
      expect(flushes.length).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('flushes after the idle delay, with duplicates collapsed', async () => {
    vi.useFakeTimers();
    try {
      const flushes: string[][] = [];
      const b = new Batcher(async (f) => void flushes.push(f.paths));
      b.add('openspec/changes/a/tasks.md');
      b.add('openspec/changes/a/tasks.md');
      await vi.advanceTimersByTimeAsync(300);
      expect(flushes).toEqual([['openspec/changes/a/tasks.md']]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('caps the pending batch and degrades to a full reload', async () => {
    vi.useFakeTimers();
    try {
      const seen: boolean[] = [];
      const b = new Batcher(async (f) => void seen.push(f.full));
      for (let i = 0; i < MAX_BATCH + 500; i++) b.add(`openspec/changes/c${i}/tasks.md`);
      expect(b.size).toBeLessThanOrEqual(MAX_BATCH);
      await vi.advanceTimersByTimeAsync(2000);
      expect(seen).toContain(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks for a full reload on addFull', async () => {
    vi.useFakeTimers();
    try {
      const seen: { paths: string[]; full: boolean }[] = [];
      const b = new Batcher(async (f) => void seen.push(f));
      b.add('openspec/changes/a/tasks.md');
      b.addFull();
      await vi.advanceTimersByTimeAsync(300);
      expect(seen).toEqual([{ paths: [], full: true }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never runs two flushes at once', async () => {
    vi.useFakeTimers();
    try {
      let active = 0;
      let peak = 0;
      const b = new Batcher(async () => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 200));
        active--;
      });
      for (let i = 0; i < 40; i++) {
        b.add(`openspec/changes/c${i}/tasks.md`);
        await vi.advanceTimersByTimeAsync(50);
      }
      await vi.advanceTimersByTimeAsync(2000);
      expect(peak).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops delivering after stop()', async () => {
    vi.useFakeTimers();
    try {
      let n = 0;
      const b = new Batcher(async () => void n++);
      b.add('openspec/changes/a/tasks.md');
      b.stop();
      await vi.advanceTimersByTimeAsync(2000);
      expect(n).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('StormDetector', () => {
  it('fires once the limit is passed inside one second', () => {
    const t = 1000;
    const d = new StormDetector(10, () => t);
    for (let i = 0; i < 10; i++) expect(d.hit()).toBe(false);
    expect(d.hit()).toBe(true);
  });
  it('resets when the second rolls over', () => {
    let t = 1000;
    const d = new StormDetector(5, () => t);
    for (let i = 0; i < 5; i++) d.hit();
    t += 1100;
    expect(d.hit()).toBe(false);
  });
});
