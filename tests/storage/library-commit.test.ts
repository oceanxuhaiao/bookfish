import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Library, type LibraryState } from '../../src/library.ts';
import { BookStorage } from '../../src/book-storage.ts';
import type { HistoryRef } from '../../src/history.ts';

type CommitInternals = {
  state: LibraryState;
  historyRef?: HistoryRef;
  history: {
    committed(ref: HistoryRef): void;
    bind(state: LibraryState, ref: HistoryRef): LibraryState;
  };
};
function internals(lib: Library): CommitInternals {
  return lib as unknown as CommitInternals;
}

let dir: string;
let now: number;
const stores: Library[] = [];
const TEXT = '第一章 海风\n\n海边的灯塔亮了起来。' + '风。'.repeat(800) + '\n\n第二章 归来\n' + '归'.repeat(1600);

function input() {
  return { filename: 'commit.md', title: '事务样本', author: '测试', base64: Buffer.from(TEXT).toString('base64') };
}

function open(options: { beforeMetadataCommit?: () => void } = {}): Library {
  const store = new Library({ dataDir: dir, now: () => now, ...options });
  stores.push(store);
  store.open();
  return store;
}

function firstTask(store: Library, text = input()) {
  const book = store.import(text).book;
  store.select(book.key);
  const task = store.readNext();
  if (task.complete) throw new Error('expected a segment');
  return { book, task };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bookfish-b1-commit-'));
  now = 1000000;
});
afterEach(() => {
  for (const store of stores.splice(0)) { try { store.close(); } catch { /* already closed */ } }
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe('B1 library commit failure and reopen', () => {
  it('keeps the previous state when beforeMetadataCommit fails, then retries on the same instance', () => {
    let fail = false;
    const store = open({ beforeMetadataCommit: () => { if (fail) { fail = false; throw new Error('injected metadata commit failure'); } } });
    const { book, task } = firstTask(store);
    const confirmation = { taskId: task.taskId, bookKey: task.bookKey, segmentId: task.segmentId, understanding: '灯塔亮起。' };

    fail = true;
    expect(() => store.finish(confirmation)).toThrow('injected metadata commit failure');
    expect(store.status().current!.confirmedSegments).toBe(0);
    expect(store.status().pending).toMatchObject({ taskId: task.taskId, segmentId: task.segmentId });

    expect(store.finish(confirmation).receipt.frontier).toBe(1);
    expect(store.status().current!.confirmedSegments).toBe(1);
    store.close();
    const reopened = open();
    expect(reopened.list().find(row => row.key === book.key)!.confirmedSegments).toBe(1);
  });

  it('reopens at the old state after a failed commit and can finish the surviving task', () => {
    let fail = false;
    const store = open({ beforeMetadataCommit: () => { if (fail) { fail = false; throw new Error('injected metadata commit failure'); } } });
    const { book, task } = firstTask(store);
    fail = true;
    expect(() => store.finish({ taskId: task.taskId, bookKey: task.bookKey, segmentId: task.segmentId, understanding: '失败前。' })).toThrow('injected metadata commit failure');
    store.close();

    const reopened = open();
    expect(reopened.list().find(row => row.key === book.key)!.confirmedSegments).toBe(0);
    // A remount invalidates in-flight tasks; the uncommitted range is read again.
    expect(reopened.status().pending).toBeNull();
    expect(reopened.journal(book.key).total).toBe(0);
    expect(() => reopened.finish({ taskId: task.taskId, bookKey: task.bookKey, segmentId: task.segmentId, understanding: '旧任务。' })).toThrow(/cancelled or expired/);
    const next = reopened.readNext();
    if (next.complete) throw new Error('expected a fresh range');
    reopened.finish({ taskId: next.taskId, bookKey: next.bookKey, segmentId: next.segmentId, understanding: '重开后确认。' });
    expect(reopened.status().current!.confirmedSegments).toBe(1);
  });

  it('persists progress and episode history across a successful reopen', () => {
    const store = open();
    const { book, task } = firstTask(store);
    store.finish({
      taskId: task.taskId, bookKey: task.bookKey, segmentId: task.segmentId, understanding: '灯塔亮起。',
      episode: { trigger: '灯塔亮了', interpretation: '她记住了这束光', evidence: [{ segmentId: task.segmentId, quote: '海边的灯塔亮了起来' }] },
    });
    store.close();

    const reopened = open();
    expect(reopened.list().find(row => row.key === book.key)!.confirmedSegments).toBe(1);
    const journal = reopened.journal(book.key);
    expect(journal.total).toBe(1);
    expect(journal.items[0]).toMatchObject({ trigger: '灯塔亮了', interpretation: '她记住了这束光' });
  });

  it('treats a blob cleanup failure as post-commit, not a rollback', () => {
    const store = open();
    const { book, task } = firstTask(store);
    vi.spyOn(BookStorage.prototype, 'collect').mockImplementationOnce(() => { throw new Error('injected cleanup failure'); });
    expect(() => store.finish({ taskId: task.taskId, bookKey: task.bookKey, segmentId: task.segmentId, understanding: '清理报错。' })).toThrow('injected cleanup failure');
    // The metadata and history commit already happened; memory must agree with disk.
    expect(store.status().current!.confirmedSegments).toBe(1);
    store.close();
    const reopened = open();
    expect(reopened.list().find(row => row.key === book.key)!.confirmedSegments).toBe(1);
  });

  it('publishes metadata and the new history reference before cleanup, so a cleanup failure cannot roll memory back', () => {
    const store = open();
    const { book } = firstTask(store);
    const intr = internals(store);
    const before = intr.historyRef?.version ?? 0;
    const original = intr.history.committed;
    intr.history.committed = () => { throw new Error('injected history cleanup failure'); };
    try {
      expect(() => store.setPaused(true)).toThrow('injected history cleanup failure');
    } finally {
      intr.history.committed = original;
    }
    expect(intr.state.paused).toBe(true);
    expect(intr.historyRef!.version).toBeGreaterThan(before);
    // An unrelated write must build on the published reference, not the stale one.
    store.setPlanEnabled(false);
    expect(store.status().paused).toBe(true);
    expect(store.planView().enabled).toBe(false);
    store.close();

    const reopened = open();
    expect(reopened.status().paused).toBe(true);
    expect(reopened.planView().enabled).toBe(false);
    expect(reopened.list().find(row => row.key === book.key)!.confirmedSegments).toBe(0);
  });

  it('reopens the committed state after a history cleanup failure even without another write', () => {
    const store = open();
    firstTask(store);
    const intr = internals(store);
    const original = intr.history.committed;
    intr.history.committed = () => { throw new Error('injected history cleanup failure'); };
    try {
      expect(() => store.setPaused(true)).toThrow('injected history cleanup failure');
    } finally {
      intr.history.committed = original;
    }
    store.close();
    const reopened = open();
    expect(reopened.status().paused).toBe(true);
  });

  it('recovers the committed state after binding fails and never writes from the stale snapshot', () => {
    const store = open();
    firstTask(store);
    const intr = internals(store);
    const before = intr.historyRef?.version ?? 0;
    const original = intr.history.bind;
    intr.history.bind = () => { throw new Error('injected bind failure'); };
    try {
      expect(() => store.setPaused(true)).toThrow('injected bind failure');
    } finally {
      intr.history.bind = original;
    }
    expect(intr.historyRef!.version).toBeGreaterThan(before);
    // Metadata committed; the committed state is re-read instead of keeping paused=false.
    expect(intr.state.paused).toBe(true);
    store.setPlanEnabled(false);
    store.close();
    const reopened = open();
    expect(reopened.status().paused).toBe(true);
    expect(reopened.planView().enabled).toBe(false);
  });

  it('reopens directly after a bind failure without requiring another write', () => {
    const store = open();
    firstTask(store);
    const intr = internals(store);
    const original = intr.history.bind;
    intr.history.bind = () => { throw new Error('injected bind failure'); };
    try {
      expect(() => store.setPaused(true)).toThrow('injected bind failure');
    } finally {
      intr.history.bind = original;
    }
    store.close();
    const reopened = open();
    expect(reopened.status().paused).toBe(true);
  });

  it('recovers reading frontier and history after a bind failure during finish', () => {
    const store = open();
    const { book, task } = firstTask(store);
    const intr = internals(store);
    const original = intr.history.bind;
    intr.history.bind = () => { throw new Error('injected bind failure'); };
    try {
      expect(() => store.finish({ taskId: task.taskId, bookKey: task.bookKey, segmentId: task.segmentId, understanding: '绑定失败。' })).toThrow('injected bind failure');
    } finally {
      intr.history.bind = original;
    }
    expect(store.status().current!.confirmedSegments).toBe(1);
    expect(store.timeline(book.key).items).toHaveLength(1);
    expect(store.status().pending).toBeNull();
    store.setPlanEnabled(false);
    store.close();
    const reopened = open();
    expect(reopened.list().find(row => row.key === book.key)!.confirmedSegments).toBe(1);
    expect(reopened.timeline(book.key).items).toHaveLength(1);
    expect(reopened.planView().enabled).toBe(false);
  });

  it('blocks stale writes when the committed state cannot be re-read after a bind failure', () => {
    const store = open();
    firstTask(store);
    const intr = internals(store);
    const original = intr.history.bind;
    intr.history.bind = () => { throw new Error('injected bind failure'); };
    const hydrate = vi.spyOn(BookStorage.prototype, 'hydrate').mockImplementationOnce(() => { throw new Error('cannot hydrate committed state'); });
    try {
      expect(() => store.setPaused(true)).toThrow('injected bind failure');
    } finally {
      intr.history.bind = original;
      hydrate.mockRestore();
    }
    expect(() => store.setPlanEnabled(false)).toThrow(/元数据已提交但内存状态未能恢复|写入已暂停/);
    store.close();
    const reopened = open();
    expect(reopened.status().paused).toBe(true);
  });

  it('keeps the reading receipt, frontier and history aligned when history cleanup fails after finish', () => {
    const store = open();
    const { book, task } = firstTask(store);
    const intr = internals(store);
    const original = intr.history.committed;
    intr.history.committed = () => { throw new Error('injected history cleanup failure'); };
    try {
      expect(() => store.finish({ taskId: task.taskId, bookKey: task.bookKey, segmentId: task.segmentId, understanding: '清理报错。' })).toThrow('injected history cleanup failure');
    } finally {
      intr.history.committed = original;
    }
    expect(store.status().current!.confirmedSegments).toBe(1);
    expect(store.timeline(book.key).items).toHaveLength(1);
    expect(store.status().pending).toBeNull();
    // The next write uses the published snapshot and keeps both changes.
    store.setPlanEnabled(false);
    store.close();

    const reopened = open();
    expect(reopened.list().find(row => row.key === book.key)!.confirmedSegments).toBe(1);
    expect(reopened.timeline(book.key).items).toHaveLength(1);
    expect(reopened.status().pending).toBeNull();
    expect(reopened.planView().enabled).toBe(false);
  });
});
