import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Library } from '../../src/library.ts';
import { BookStorage } from '../../src/book-storage.ts';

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
});
