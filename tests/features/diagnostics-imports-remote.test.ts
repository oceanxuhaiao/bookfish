import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Library } from '../../src/library.ts';
import { BookTransfers } from '../../src/transfers.ts';
import { Diagnostics } from '../../src/diagnostics/trace.ts';
import { NovelFetches, type NovelEngineLike, type NovelImporter } from '../../src/novel-fetch.ts';

let dir: string;
let diagnostics: Diagnostics;
const stores: Library[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bookfish-r3-import-diag-'));
  diagnostics = new Diagnostics({ debug: true });
});
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  rmSync(dir, { recursive: true, force: true });
});

function openLibrary(): Library {
  const store = new Library({ dataDir: dir, diagnostics, now: () => 1_000_000 });
  stores.push(store);
  store.open();
  return store;
}

describe('R3 batch/worker/remote diagnostics', () => {
  it('traces queue start, worker launch/settle and a missing batch failure', async () => {
    const store = openLibrary();
    const transfers = new BookTransfers(store, () => 1_000_000, diagnostics);
    const batch = transfers.batches.create({ source: 'files' });
    const text = '第一章 海风\n\n' + '风。'.repeat(300);
    const bytes = Buffer.from(text);
    const added = transfers.batches.addItems(batch.id, [{ name: 'diag.txt', size: bytes.length, title: '诊断导入' }]) as { added: Array<{ id: string }> };
    const itemId = added.added[0]!.id;
    transfers.batches.stage(batch.id, itemId, 0, bytes.toString('base64'));
    transfers.batches.start(batch.id);
    for (let attempt = 0; attempt < 200; attempt++) {
      const item = transfers.batches.list().find(row => row.id === batch.id)?.items[0];
      if (item && !['pending', 'importing', 'processing', 'validating'].includes(item.status)) break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    const events = diagnostics.snapshot();
    expect(events).toContainEqual(expect.objectContaining({ operation: 'import.batch.start', module: 'imports', outcome: 'ok' }));
    expect(events).toContainEqual(expect.objectContaining({ operation: 'import.worker.launch', module: 'imports', outcome: 'ok' }));
    expect(events).toContainEqual(expect.objectContaining({ operation: 'import.worker.settle', module: 'imports', outcome: 'ok' }));

    expect(() => transfers.batches.start(randomUUID())).toThrow(/not found|Invalid batch/);
    expect(diagnostics.snapshot().at(-1)).toMatchObject({ operation: 'import.batch.start', module: 'imports', outcome: 'failed' });
    await transfers.shutdown();
  });

  it('traces remote search, fetch and cancel failures', async () => {
    const engine: NovelEngineLike = {
      availability: () => ({ available: false, reason: 'offline', engineDir: '', version: null, bridge: 'missing' as const }),
      search: async () => [],
      toc: async () => [],
      download: async () => { throw new Error('unused'); },
      preflight: () => ({ complete: false, issues: [] }),
    };
    const importer: NovelImporter = () => { throw new Error('unused'); };
    const fetches = new NovelFetches(engine, importer, { workDir: join(dir, 'novel'), diagnostics, now: () => 1_000_000 });
    expect(() => fetches.startSearch('t', '')).toThrow(/unavailable/);
    expect(diagnostics.snapshot().at(-1)).toMatchObject({ operation: 'novel.search', module: 'acquisition', outcome: 'failed' });
    expect(() => fetches.start({})).toThrow(/unavailable/);
    expect(diagnostics.snapshot().at(-1)).toMatchObject({ operation: 'novel.fetch', module: 'acquisition', outcome: 'failed' });
    expect(() => fetches.cancel('missing')).toThrow(/not found/);
    expect(diagnostics.snapshot().at(-1)).toMatchObject({ operation: 'novel.cancel', module: 'acquisition', outcome: 'failed' });
    await fetches.stop();
  });

  it('links concurrent worker results to their own launches and batches', async () => {
    const transfers = new BookTransfers(openLibrary(), () => 1_000_000, diagnostics);
    const queue = transfers.batches;
    try {
      for (const name of ['alpha', 'beta']) {
        const batch = queue.create({ source: 'files' });
        for (const suffix of ['ok', 'bad']) {
          const bytes = Buffer.from(suffix === 'ok' ? (name + '海风。').repeat(500) : '\0'.repeat(500));
          const added = queue.addItems(batch.id, [{ name: name + suffix + '.txt', size: bytes.length, title: name + suffix }]) as { added: Array<{ id: string }> };
          queue.stage(batch.id, added.added[0]!.id, 0, bytes.toString('base64'));
        }
        queue.start(batch.id);
      }
      await vi.waitFor(() => expect(diagnostics.snapshot().filter(e => e.operation === 'import.worker.settle')).toHaveLength(4), { timeout: 20000 });
      const events = diagnostics.snapshot();
      const starts = events.filter(e => e.operation === 'import.batch.start');
      expect(starts).toHaveLength(2);
      for (const start of starts) {
        const launches = events.filter(e => e.operation === 'import.worker.launch' && e.parentId === start.traceId);
        expect(launches).toHaveLength(2);
        const outcomes = launches.map(l => events.find(e => e.operation === 'import.worker.settle' && e.parentId === l.traceId)?.outcome);
        expect(outcomes.sort()).toEqual(['failed', 'ok']);
      }
    } finally { await transfers.shutdown(); }
  }, 30000);
});
