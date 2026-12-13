import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Library } from '../../src/library.ts';
import { digest } from '../../src/books.ts';
import { serialCatalogHash, type SerialRecord } from '../../src/serial-types.ts';
import type { CachedChapter, ChapterLink, SourceCatalog } from '../../src/source-types.ts';

/**
 * B2 behavior fixture for the reading path. It fixes the returned model input,
 * frontier, history and duplicate receipts through public Library methods so the
 * same file runs before and after the segment-selection extraction.
 */
let dir: string;
let now: number;
const stores: Library[] = [];
const TEXT = '海边有鱼。'.repeat(5000);
const SHORT = '海边有鱼。'.repeat(300);

function open(): Library {
  const lib = new Library({ dataDir: dir, now: () => now });
  stores.push(lib);
  lib.open();
  return lib;
}

function importBook(lib: Library, text = TEXT, title = '合成阅读') {
  const book = lib.import({ filename: `${title}.txt`, title, base64: Buffer.from(text).toString('base64') }).book;
  lib.select(book.key);
  return book;
}

function finishTask(lib: Library, task: { taskId: string; bookKey: string; segmentId: number }, understanding = '') {
  return lib.finish({ taskId: task.taskId, bookKey: task.bookKey, segmentId: task.segmentId, understanding });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bookfish-b2-'));
  now = Date.parse('2026-11-07T02:00:00Z');
});
afterEach(() => {
  for (const lib of stores.splice(0)) lib.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('B2 reading behavior parity', () => {
  it('rejects 0 and 5 segments without touching the frontier', () => {
    const lib = open();
    importBook(lib);
    expect(() => lib.readNext(0)).toThrow(/1–4/);
    expect(() => lib.readNext(5)).toThrow(/1–4/);
    expect(lib.status().current!.confirmedSegments).toBe(0);
    expect(lib.status().pending).toBeNull();
  });

  it('supplies exactly one segment, keeps progress at 0 until confirmed, and replays one receipt', () => {
    const lib = open();
    const book = importBook(lib);
    const read = lib.readNext(1);
    if (read.complete) throw new Error('expected text');
    expect(read.segments.map(segment => segment.segmentId)).toEqual([0]);
    expect(read.batch).toEqual({ count: 1, chars: 1200 });
    expect(read.segments[0]!.segment.text).toBe(TEXT.slice(0, 1200));
    expect(digest(read.segments[0]!.segment.text)).toBe(digest(TEXT.slice(0, 1200)));
    expect(lib.status().current!.confirmedSegments).toBe(0);
    expect(lib.status().pending).toMatchObject({ segmentId: 0 });

    const first = finishTask(lib, { ...read.segments[0]!, bookKey: read.bookKey }, '第一条回执。');
    expect(first.duplicate).toBe(false);
    expect(first.receipt.frontier).toBe(1);
    expect(lib.status().current!.confirmedSegments).toBe(1);
    expect(lib.timeline(book.key).items).toHaveLength(1);
    expect(lib.journal(book.key).total).toBe(0);

    const replay = finishTask(lib, { ...read.segments[0]!, bookKey: read.bookKey }, '第一条回执。');
    expect(replay.duplicate).toBe(true);
    expect(replay.receipt.frontier).toBe(1);
    expect(lib.status().current!.confirmedSegments).toBe(1);
    expect(lib.timeline(book.key).items).toHaveLength(1);
  });

  it('supplies four contiguous segments and records all of them once', () => {
    const lib = open();
    const book = importBook(lib);
    const read = lib.readNext(4);
    if (read.complete) throw new Error('expected text');
    expect(read.segments.map(segment => segment.segmentId)).toEqual([0, 1, 2, 3]);
    expect(read.batch.count).toBe(4);
    expect(read.segments.map(segment => segment.segment.text)).toEqual([0, 1, 2, 3].map(index => TEXT.slice(index * 1200, (index + 1) * 1200)));
    const result = lib.finishMany(read.segments.map(segment => ({ taskId: segment.taskId, segmentId: segment.segmentId, understanding: '' })));
    expect(result.confirmed).toBe(4);
    expect(result.frontier).toBe(4);
    expect(lib.status().current!.confirmedSegments).toBe(4);
    expect(lib.timeline(book.key).items).toHaveLength(4);
    const replay = lib.finishMany(read.segments.map(segment => ({ taskId: segment.taskId, segmentId: segment.segmentId, understanding: '' })));
    expect(replay.confirmed).toBe(4);
    expect(lib.status().current!.confirmedSegments).toBe(4);
    expect(lib.timeline(book.key).items).toHaveLength(4);
  });

  it('pauses without advancing and resumes at the same frontier', () => {
    const lib = open();
    importBook(lib);
    lib.setPaused(true);
    expect(() => lib.readNext()).toThrow('Reading is paused');
    expect(lib.status().current!.confirmedSegments).toBe(0);
    expect(lib.status().pending).toBeNull();
    lib.setPaused(false);
    const read = lib.readNext(1);
    if (read.complete) throw new Error('expected text');
    expect(read.segments.map(segment => segment.segmentId)).toEqual([0]);
  });

  it('returns the final short batch, then reports completion without inventing text', () => {
    const lib = open();
    const book = importBook(lib, SHORT, '短篇');
    const read = lib.readNext(4);
    if (read.complete) throw new Error('expected text');
    expect(read.segments.map(segment => segment.segmentId)).toEqual([0, 1]);
    expect(read.segments[1]!.segment.text).toBe(SHORT.slice(1200));
    lib.finishMany(read.segments.map(segment => ({ taskId: segment.taskId, segmentId: segment.segmentId, understanding: '' })));
    expect(lib.status().current!.complete).toBe(true);
    expect(lib.readNext()).toEqual({ complete: true, bookKey: book.key });
    expect(lib.status().current!.confirmedSegments).toBe(2);
    expect(lib.timeline(book.key).items).toHaveLength(2);
  });

  it('waits for serial content instead of skipping an uncached chapter', () => {
    const lib = open();
    const bookUrl = 'https://serial.test/book/1/';
    const link = (id: string, order: number): ChapterLink => ({ id, title: `第${order}章`, url: `${bookUrl}${order}/` });
    const links = [link('c1', 1), link('c2', 2), link('c3', 3)];
    const catalog: SourceCatalog = { adapter: 'controlled-serial-v1', bookUrl, title: '受控连载', author: '测试作者', declaredTotal: 3,
      chapters: links, publicationStatus: 'ongoing', fetchedAt: new Date(now).toISOString(), hash: '', complete: true, pageCount: 1 };
    catalog.hash = serialCatalogHash(catalog);
    const body = (index: number, text: string): CachedChapter => ({ index, text, hash: digest(text), fetchedAt: new Date(now).toISOString(), pages: [{ url: `${bookUrl}${index + 1}/`, hash: digest(`page-${index}`) }] });
    const serial: SerialRecord = { serialId: randomUUID(), editionEpoch: 1, contentVersion: 1, subscriptionRevision: 1,
      sourceId: 'controlled-serial-v1', sourceBookId: 'book/1', bookUrl,
      capabilities: { catalog: true, chapterContent: true, stableChapterId: true, chapterRevision: false, publicationStatus: true, cancellation: true, conditionalRequest: false, rateLimit: 'observed' },
      authorization: 'unknown', authorizationNote: '受控原创源', publicationEvidence: { status: 'ongoing', source: 'fixture', observedAt: new Date(now).toISOString(), note: '' },
      subscription: { enabled: true, intervalMinutes: 60, nextCheckAt: null, lastAttemptAt: null, lastSuccessfulCheckAt: null, failures: 0, backoffUntil: null },
      receipts: [], layout: [], lastCheck: null };
    const created = lib.createSerial({ catalog, serial, chapters: [body(0, '海风把灯吹灭。'.repeat(1500))] }, lib.generation());
    lib.select(created.book.key);
    let guard = 0;
    while (lib.status().current!.confirmedSegments < lib.status().current!.totalSegments) {
      const task = lib.readNext();
      if (task.complete) throw new Error('unexpected completion');
      finishTask(lib, task);
      if (++guard > 50) throw new Error('too many cached segments');
    }
    expect(lib.status().current!.confirmedSegments).toBe(lib.status().current!.totalSegments);
    expect(() => lib.readNext()).toThrow('目录已发现 3 章，正文已同步 1 章，等待后续正文。');
    expect(lib.status().current!.readiness).toBe('waiting_content');
    expect(lib.status().current!.complete).toBe(false);
  });
});
