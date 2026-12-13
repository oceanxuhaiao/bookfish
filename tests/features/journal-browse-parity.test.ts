import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Library } from '../../src/library.ts';

/**
 * A4 page parity fixture. Every assertion is phrased through the public
 * journalBrowse contract so the same file can run before and after the query
 * extraction. It covers the empty library, cross-book scope, equal timestamps
 * and invalid ranges without reading library internals.
 */
let dir: string;
let now: number;
const stores: Library[] = [];
const TEXT = '序章：海风轻轻吹过岸边，她把信放进抽屉。' + '远处传来潮声。'.repeat(400);

function open(): Library {
  const lib = new Library({ dataDir: dir, now: () => now });
  stores.push(lib);
  lib.open();
  return lib;
}

function seed(lib: Library, title: string, count: number) {
  const slug = [...title].map(character => character.codePointAt(0)!.toString(16)).join('-');
  const book = lib.import({ filename: `${title}.txt`, title, base64: Buffer.from(TEXT).toString('base64') }).book;
  lib.select(book.key);
  const task = lib.readNext();
  if (task.complete) throw new Error('expected a segment');
  lib.finish({
    taskId: task.taskId, bookKey: task.bookKey, segmentId: task.segmentId, understanding: '她读着海边的段落。',
    episode: { trigger: '海风吹过', interpretation: `${title} 第一次感想`, evidence: [{ segmentId: task.segmentId, quote: '海风轻轻吹过岸边' }] },
  });
  for (let index = 1; index < count; index++) {
    lib.reflect({
      bookKey: book.key, requestId: `${slug}-${index}`,
      episode: { trigger: '抽屉里的信', interpretation: `${title} 第 ${index} 次回想`, evidence: [{ segmentId: task.segmentId, quote: '她把信放进抽屉' }] },
    });
  }
  return book;
}

function pageShape(page: ReturnType<Library['journalBrowse']>) {
  return {
    total: page.total,
    position: page.position,
    page: page.page,
    headSequence: page.headSequence,
    tailSequence: page.tailSequence,
    hasPrev: page.hasPrev,
    hasNext: page.hasNext,
    prevCursor: page.prevCursor,
    nextCursor: page.nextCursor,
    sequences: page.items.map(item => item.sequence),
    books: page.items.map(item => [item.bookTitle, item.bookKey]),
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bookfish-a4-parity-'));
  now = Date.parse('2026-11-23T04:00:00Z');
});
afterEach(() => {
  for (const lib of stores.splice(0)) lib.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('A4 footprint page parity', () => {
  it('keeps the empty-library page shape', () => {
    const lib = open();
    expect(pageShape(lib.journalBrowse({}))).toEqual({
      total: 0, position: { start: 0, end: 0 }, page: { count: 0, firstSequence: null, lastSequence: null },
      headSequence: null, tailSequence: null, hasPrev: false, hasNext: false,
      prevCursor: null, nextCursor: null, sequences: [], books: [],
    });
    expect(lib.journalBooks()).toEqual({ total: 0, books: [] });
    expect(lib.journalProbe({})).toEqual({ total: 0, headSequence: null, tailSequence: null, count: 0 });
  });

  it('keeps cross-book pages, scope and cursors stable with identical timestamps', () => {
    const lib = open();
    const first = seed(lib, '甲书', 7);
    const second = seed(lib, '乙书', 8);
    // Every episode shares the same recordedAt; ordering must come from sequence.
    expect(lib.journal(first.key).items.every(item => item.recordedAt === new Date(now).toISOString())).toBe(true);
    expect(lib.journal(second.key).items.every(item => item.recordedAt === new Date(now).toISOString())).toBe(true);

    const pageOne = lib.journalBrowse({ limit: 5 });
    expect(pageShape(pageOne)).toMatchObject({
      total: 15, position: { start: 1, end: 5 }, page: { count: 5, firstSequence: 15, lastSequence: 11 },
      hasPrev: false, hasNext: true, nextCursor: { edge: 'before', sequence: 11 },
      sequences: [15, 14, 13, 12, 11],
    });
    const pageTwo = lib.journalBrowse({ limit: 5, cursor: pageOne.nextCursor! });
    expect(pageShape(pageTwo)).toMatchObject({
      total: 15, position: { start: 6, end: 10 }, hasPrev: true, hasNext: true,
      prevCursor: { edge: 'after', sequence: 10 }, sequences: [10, 9, 8, 7, 6],
    });
    const pageThree = lib.journalBrowse({ limit: 5, cursor: pageTwo.nextCursor! });
    expect(pageShape(pageThree)).toMatchObject({ position: { start: 11, end: 15 }, hasNext: false, sequences: [5, 4, 3, 2, 1] });

    const scoped = lib.journalBrowse({ scope: { bookKey: second.key }, limit: 5 });
    expect(scoped.total).toBe(8);
    expect(scoped.items.every(item => item.bookKey === second.key)).toBe(true);
    expect(scoped.items.every(item => item.bookTitle === '乙书')).toBe(true);

    const asc = lib.journalBrowse({ order: 'asc', limit: 5 });
    expect(asc.items.map(item => item.sequence)).toEqual([1, 2, 3, 4, 5]);
    const ascBack = lib.journalBrowse({ order: 'asc', limit: 5, cursor: asc.nextCursor! });
    expect(ascBack.items.map(item => item.sequence)).toEqual([6, 7, 8, 9, 10]);
    expect(lib.journalBrowse({ order: 'asc', limit: 5, cursor: ascBack.prevCursor! }).items.map(item => item.sequence)).toEqual([1, 2, 3, 4, 5]);
  });

  it('keeps anchor alignment and sequence-gap counts', () => {
    const lib = open();
    seed(lib, '甲书', 12);
    const anchor = lib.journalBrowse({ anchorSequence: 8, limit: 5 });
    expect(anchor.items.map(item => item.sequence)).toEqual([12, 11, 10, 9, 8]);
    expect(anchor.position).toEqual({ start: 1, end: 5 });
    const missing = lib.journalBrowse({ anchorSequence: 5, limit: 5 });
    expect(missing.items.map(item => item.sequence)).toEqual([7, 6, 5, 4, 3]);
    const latest = lib.journalBrowse({ order: 'asc', anchorSequence: 12, limit: 5 });
    expect(latest.items.map(item => item.sequence)).toEqual([11, 12]);
    expect(latest.position).toEqual({ start: 11, end: 12 });

    const middle = seed(lib, '乙书', 5);
    seed(lib, '丙书', 3);
    lib.remove(middle.key);
    const gaps = lib.journalBrowse({ limit: 10 });
    expect(gaps.total).toBe(15);
    expect(gaps.items.map(item => item.sequence)).toEqual([20, 19, 18, 12, 11, 10, 9, 8, 7, 6]);
    expect(gaps.position).toEqual({ start: 1, end: 10 });
    const tail = lib.journalBrowse({ limit: 5, anchorSequence: 1 });
    expect(tail.position).toEqual({ start: 11, end: 15 });
    expect(tail.items.map(item => item.sequence)).toEqual([5, 4, 3, 2, 1]);
  });

  it('keeps the exact invalid-range errors and writes nothing', () => {
    const lib = open();
    seed(lib, '甲书', 3);
    const before = lib.journalBrowse({ limit: 20 }).total;
    expect(() => lib.journalBrowse({ limit: 51 })).toThrow(/limit/);
    expect(() => lib.journalBrowse({ limit: 0 })).toThrow(/limit/);
    expect(() => lib.journalBrowse({ order: 'newest' })).toThrow(/order/);
    expect(() => lib.journalBrowse({ cursor: { edge: 'around', sequence: 3 } })).toThrow(/edge/);
    expect(() => lib.journalBrowse({ cursor: { edge: 'before', sequence: 0 } })).toThrow(/sequence/);
    expect(() => lib.journalBrowse({ cursor: { edge: 'before', sequence: 3 }, anchorSequence: 3 })).toThrow(/mutually exclusive/);
    expect(() => lib.journalBrowse({ scope: { bookKey: 'missing' } })).toThrow(/not in the library/);
    expect(() => lib.journalBrowse({ scope: 'everywhere' })).toThrow(/scope/);
    expect(() => lib.journalBrowse({ query: 'a b c d e f g h i' })).toThrow(/eight/);
    expect(() => lib.journalBrowse({ query: 'x'.repeat(41) })).toThrow(/40/);
    expect(lib.journalBrowse({ limit: 20 }).total).toBe(before);
  });
});
