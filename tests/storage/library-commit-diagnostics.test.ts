import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Library, type LibraryState } from '../../src/library.ts';
import { BookStorage } from '../../src/book-storage.ts';
import { Diagnostics } from '../../src/diagnostics/trace.ts';
import type { HistoryRef } from '../../src/history.ts';

let dir: string;
let now: number;
let diagnostics: Diagnostics;
const stores: Library[] = [];
const TEXT = '第一章 海风\n\n海边的灯塔亮了起来。' + '风。'.repeat(1200) + '\n第二章 归来\n' + '归'.repeat(1600);

type Internals = {
  history: { bind(state: LibraryState, ref: HistoryRef): LibraryState; committed(ref: HistoryRef): void };
  state: LibraryState;
  historyRef?: HistoryRef;
};
function internals(lib: Library): Internals { return lib as unknown as Internals; }

function open(options: { beforeMetadataCommit?: () => void } = {}): Library {
  const store = new Library({ dataDir: dir, now: () => now, diagnostics, ...options });
  stores.push(store);
  store.open();
  return store;
}

function seed(store: Library) {
  const book = store.import({ filename: 'commit.md', title: '诊断样本', author: '测试', base64: Buffer.from(TEXT).toString('base64') }).book;
  store.select(book.key);
  const task = store.readNext();
  if (task.complete) throw new Error('expected a segment');
  return { book, task };
}

function lastEvent() { return diagnostics.snapshot().at(-1)!; }

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bookfish-r2-diag-phase-'));
  now = 1_000_000;
  diagnostics = new Diagnostics({ debug: true });
});
afterEach(() => {
  for (const store of stores.splice(0)) { try { store.close(); } catch { /* already closed */ } vi.restoreAllMocks(); }
  rmSync(dir, { recursive: true, force: true });
});

describe('R2 transaction phase in diagnostics', () => {
  it('does not inherit a previous operation\'s after state for local validation failures', () => {
    const store = open();
    seed(store); // successful readNext leaves an after event in the buffer
    expect(() => store.readNext(0)).toThrow();
    expect(lastEvent()).toMatchObject({ operation: 'reading.next', step: 'validate', outcome: 'failed', commitState: 'before' });
    expect(() => store.finishMany([])).toThrow();
    expect(lastEvent()).toMatchObject({ operation: 'reading.finish_batch', outcome: 'failed', commitState: 'before' });
  });

  it('keeps a write-blocked operation at before instead of the previous success', () => {
    const store = open();
    const { task } = seed(store);
    const intr = internals(store);
    const original = intr.history.bind;
    intr.history.bind = () => { throw new Error('injected bind'); };
    const hydrate = vi.spyOn(BookStorage.prototype, 'hydrate').mockImplementationOnce(() => { throw new Error('cannot hydrate'); });
    try { expect(() => store.setPaused(true)).toThrow('injected bind'); }
    finally { intr.history.bind = original; hydrate.mockRestore(); }
    expect(() => store.setPaused(false)).toThrow(/元数据已提交但内存状态未能恢复|写入已暂停/);
    expect(() => store.finish({ taskId: task.taskId, bookKey: task.bookKey, segmentId: task.segmentId, understanding: '' })).toThrow(/元数据已提交但内存状态未能恢复|写入已暂停/);
    expect(lastEvent()).toMatchObject({ operation: 'reading.finish', outcome: 'failed', commitState: 'before' });
  });

  it('distinguishes a confirmed prefix from the failing item in one batch', () => {
    const store = open();
    const book = store.import({ filename: 'prefix.md', title: '前缀', base64: Buffer.from(TEXT).toString('base64') }).book;
    store.select(book.key);
    const read = store.readNext(2);
    if (read.complete) throw new Error('expected two segments');
    const items = read.segments.map((segment, index) => ({ taskId: segment.taskId, segmentId: segment.segmentId,
      understanding: index === 1 ? 'x'.repeat(601) : '' }));
    const result = store.finishMany(items);
    expect(result.confirmed).toBe(1);
    expect(result.stoppedAt?.index).toBe(1);
    expect(lastEvent()).toMatchObject({ operation: 'reading.finish_batch', outcome: 'failed', commitState: 'before' });
    store.close();
    const reopened = open();
    expect(reopened.list().find(row => row.key === book.key)!.confirmedSegments).toBe(1);
  });

  it('reports unknown when the second batch item fails after its metadata write', () => {
    const store = open();
    const book = store.import({ filename: 'bind2.md', title: '第二项绑定', base64: Buffer.from(TEXT).toString('base64') }).book;
    store.select(book.key);
    const read = store.readNext(2);
    if (read.complete) throw new Error('expected two segments');
    const items = read.segments.map(segment => ({ taskId: segment.taskId, segmentId: segment.segmentId, understanding: '' }));
    const intr = internals(store);
    const original = intr.history.bind;
    let calls = 0;
    intr.history.bind = (state, ref) => { calls++; if (calls === 2) throw new Error('injected second bind'); return original.call(intr.history, state, ref); };
    let result: ReturnType<Library['finishMany']>;
    try { result = store.finishMany(items); }
    finally { intr.history.bind = original; }
    expect(result.confirmed).toBe(1);
    expect(result.stoppedAt?.index).toBe(1);
    expect(lastEvent()).toMatchObject({ operation: 'reading.finish_batch', outcome: 'failed', commitState: 'unknown' });
    store.close();
    const reopened = open();
    expect(reopened.list().find(row => row.key === book.key)!.confirmedSegments).toBe(2);
  });
  it('reports validation failures as before and leaves the frontier unchanged', () => {
    const store = open(); seed(store);
    expect(() => store.finish({ taskId: 'missing', bookKey: 'missing', segmentId: 0, understanding: '' })).toThrow();
    expect(lastEvent()).toMatchObject({ operation: 'reading.finish', module: 'reading', outcome: 'failed', commitState: 'before' });
    store.close();
    const reopened = open();
    expect(reopened.list()[0]!.confirmedSegments).toBe(0);
  });

  it('reports a pre-metadata failure as before', () => {
    let fail = false;
    const store = open({ beforeMetadataCommit: () => { if (fail) throw new Error('injected before metadata'); } });
    const { task } = seed(store);
    fail = true;
    expect(() => store.finish({ taskId: task.taskId, bookKey: task.bookKey, segmentId: task.segmentId, understanding: '' })).toThrow('injected before metadata');
    expect(lastEvent()).toMatchObject({ operation: 'reading.finish', outcome: 'failed', commitState: 'before' });
    store.close();
    const reopened = open();
    expect(reopened.list()[0]!.confirmedSegments).toBe(0);
  });

  it('reports a bind failure as unknown because metadata may already be committed', () => {
    const store = open();
    const { task } = seed(store);
    const intr = internals(store);
    const original = intr.history.bind;
    intr.history.bind = () => { throw new Error('injected bind'); };
    try { expect(() => store.finish({ taskId: task.taskId, bookKey: task.bookKey, segmentId: task.segmentId, understanding: '' })).toThrow('injected bind'); }
    finally { intr.history.bind = original; }
    expect(lastEvent()).toMatchObject({ operation: 'reading.finish', outcome: 'failed', commitState: 'unknown' });
    expect(intr.state.paused).toBe(false);
    store.close();
    const reopened = open();
    expect(reopened.list()[0]!.confirmedSegments).toBe(1);
  });

  it('reports a history cleanup failure as after and keeps the committed frontier', () => {
    const store = open();
    const { book, task } = seed(store);
    const intr = internals(store);
    const original = intr.history.committed;
    intr.history.committed = () => { throw new Error('injected cleanup'); };
    try { expect(() => store.finish({ taskId: task.taskId, bookKey: task.bookKey, segmentId: task.segmentId, understanding: '' })).toThrow('injected cleanup'); }
    finally { intr.history.committed = original; }
    expect(lastEvent()).toMatchObject({ operation: 'reading.finish', outcome: 'failed', commitState: 'after' });
    expect(store.status().current!.confirmedSegments).toBe(1);
    store.close();
    const reopened = open();
    expect(reopened.list().find(row => row.key === book.key)!.confirmedSegments).toBe(1);
  });

  it('reports a body cleanup failure as after', () => {
    const store = open();
    const { task } = seed(store);
    vi.spyOn(BookStorage.prototype, 'collect').mockImplementationOnce(() => { throw new Error('injected collect'); });
    expect(() => store.finish({ taskId: task.taskId, bookKey: task.bookKey, segmentId: task.segmentId, understanding: '' })).toThrow('injected collect');
    expect(lastEvent()).toMatchObject({ operation: 'reading.finish', outcome: 'failed', commitState: 'after' });
    expect(store.status().current!.confirmedSegments).toBe(1);
  });

  it('reports batch bind/cleanup phases and preserves the committed batch on reopen', () => {
    let store = open();
    const book = store.import({ filename: 'batch.md', title: '批量诊断', base64: Buffer.from(TEXT).toString('base64') }).book;
    store.select(book.key);
    const read = store.readNext(2);
    if (read.complete) throw new Error('expected a batch');
    const items = read.segments.map(segment => ({ taskId: segment.taskId, segmentId: segment.segmentId, understanding: '' }));
    const intr = internals(store);
    const originalBind = intr.history.bind;
    intr.history.bind = () => { throw new Error('injected batch bind'); };
    let batchResult: ReturnType<Library['finishMany']>;
    try { batchResult = store.finishMany(items); }
    finally { intr.history.bind = originalBind; }
    expect(batchResult.stoppedAt).toBeDefined();
    expect(lastEvent()).toMatchObject({ operation: 'reading.finish_batch', outcome: 'failed', commitState: 'unknown' });
    store.close();
    store = open();
    // The first item's metadata committed before its bind failed and is recovered.
    expect(store.list().find(row => row.key === book.key)!.confirmedSegments).toBe(1);

    const second = store.readNext(2);
    if (second.complete) throw new Error('expected a second batch');
    const secondItems = second.segments.map(segment => ({ taskId: segment.taskId, segmentId: segment.segmentId, understanding: '' }));
    const intr2 = internals(store);
    const originalCommitted = intr2.history.committed;
    intr2.history.committed = () => { throw new Error('injected batch cleanup'); };
    let secondResult: ReturnType<Library['finishMany']>;
    try { secondResult = store.finishMany(secondItems); }
    finally { intr2.history.committed = originalCommitted; }
    expect(secondResult.stoppedAt).toBeDefined();
    expect(lastEvent()).toMatchObject({ operation: 'reading.finish_batch', outcome: 'failed', commitState: 'after' });
    store.close();
    const reopened = open();
    expect(reopened.list().find(row => row.key === book.key)!.confirmedSegments).toBe(2);
  });
});
