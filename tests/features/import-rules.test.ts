import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { batchBudgetError, chunkPosition, isActiveItemStatus, isTerminalItemStatus } from '../../src/features/imports/rules.ts';
import { addBatchItems, cancelBatch, newBatch, retryItem, setItemStatus } from '../../src/import-batch.ts';

const NOW = Date.parse('2026-12-13T04:00:00Z');

describe('C1 chunk, budget and terminal rules', () => {
  it('accepts only append or identical replay positions', () => {
    expect(chunkPosition({ offset: 0, byteLength: 4, declaredSize: 10, written: 0 })).toBe('write');
    expect(chunkPosition({ offset: 4, byteLength: 4, declaredSize: 10, written: 4 })).toBe('write');
    expect(chunkPosition({ offset: 2, byteLength: 2, declaredSize: 10, written: 6 })).toBe('replay');
    expect(chunkPosition({ offset: 4, byteLength: 4, declaredSize: 10, written: 6 })).toBe('overlap');
    expect(chunkPosition({ offset: 8, byteLength: 1, declaredSize: 10, written: 4 })).toBe('skipped');
    expect(chunkPosition({ offset: 8, byteLength: 3, declaredSize: 10, written: 8 })).toBe('exceeds_declared');
  });

  it('keeps the batch and per-file budget messages', () => {
    expect(batchBudgetError({ declaredBytes: 1025, batchBytes: 1024, itemSize: 10, fileBytes: 100 })).toBe('Import batch exceeds the 1 GiB disk budget');
    expect(batchBudgetError({ declaredBytes: 1024, batchBytes: 1024, itemSize: 101, fileBytes: 100 })).toBe('A single novel must be at most 100 MiB');
    expect(batchBudgetError({ declaredBytes: 1024, batchBytes: 1024, itemSize: 100, fileBytes: 100 })).toBeNull();
  });

  it('classifies active and terminal item states', () => {
    for (const status of ['importing', 'processing', 'validating']) expect(isActiveItemStatus(status)).toBe(true);
    for (const status of ['pending', 'completed', 'failed', 'cancelled', 'needs_reselect']) expect(isActiveItemStatus(status)).toBe(false);
    for (const status of ['completed', 'failed', 'cancelled', 'needs_reselect']) expect(isTerminalItemStatus(status)).toBe(true);
    for (const status of ['pending', 'importing', 'processing', 'validating']) expect(isTerminalItemStatus(status)).toBe(false);
  });

  it('never reopens a terminal item and keeps cancel/retry semantics', () => {
    const batch = newBatch({ id: randomUUID(), source: 'files' }, NOW);
    const added = addBatchItems(batch, [
      { id: randomUUID(), name: 'a.txt', size: 10, title: 'A' },
      { id: randomUUID(), name: 'b.txt', size: 10, title: 'B' },
    ], NOW);
    const first = added.added[0]!;
    setItemStatus(batch, first.id, 'completed', { bookKey: 'book-a' }, NOW);
    expect(isTerminalItemStatus(first.status)).toBe(true);
    expect(() => setItemStatus(batch, first.id, 'pending', {}, NOW)).toThrow('Import item already finished');
    expect(() => retryItem(batch, first.id, NOW)).toThrow('Item already imported');

    const second = added.added[1]!;
    setItemStatus(batch, second.id, 'importing', {}, NOW);
    expect(cancelBatch(batch, NOW)).toEqual([second.id]); // only the live item is reported as stopped
    expect(batch.status).toBe('cancelled');
    expect(second.status).toBe('cancelled');
    expect(retryItem(batch, second.id, NOW).status).toBe('pending');
    expect(batch.status).toBe('running');
  });
});
