import type { MemoryBudgetVisitor } from '../gpu-memory-budget';
import { describe, expect, it } from 'vitest';
import { GpuMemoryBudget } from '../gpu-memory-budget';

type Report = Array<[key: string, bytes: number, pinned: boolean]>;

function update(budget: GpuMemoryBudget, report: Report): string[] {
  return budget.update((visit: MemoryBudgetVisitor) => {
    for (const [key, bytes, pinned] of report)
      visit(key, bytes, pinned);
  });
}

describe('gPU memory budget', () => {
  it('evicts retired entries by last live frame under pressure and never evicts pinned entries', () => {
    const budget = new GpuMemoryBudget(100);
    expect(update(budget, [
      ['a', 40, true],
      ['b', 40, true],
    ])).toEqual([]);
    // `b` retires first; `a` stays live one frame longer.
    expect(update(budget, [
      ['b', 40, false],
      ['a', 40, true],
    ])).toEqual([]);
    // Over budget by 60: the longest-retired entries go first, the live ones stay.
    expect(update(budget, [
      ['b', 40, false],
      ['a', 40, false],
      ['c', 40, true],
      ['d', 40, true],
    ])).toEqual(['b', 'a']);
    expect(['a', 'b', 'c', 'd'].map(key => budget.has(key))).toEqual([false, false, true, true]);
    expect(budget.stats()).toMatchObject({ totalBytes: 80, entries: 2, evictions: 2 });
    // Unreported keys were destroyed elsewhere: they leave without counting as evictions.
    expect(update(budget, [
      ['d', 40, true],
    ])).toEqual([]);
    expect(budget.stats()).toMatchObject({ totalBytes: 40, entries: 1, evictions: 2 });
    // Shrinking the budget below the live set still keeps pinned entries.
    budget.setMaxBytes(10);
    expect(update(budget, [
      ['d', 40, true],
    ])).toEqual([]);
    expect(budget.has('d')).toBe(true);
  });
});
