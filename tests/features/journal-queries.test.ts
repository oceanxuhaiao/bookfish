import { describe, expect, it } from 'vitest';
import { Diagnostics } from '../../src/diagnostics/trace.ts';
import { browseFootprint } from '../../src/features/journal/queries.ts';
import type { FootprintBook, FootprintFilter, FootprintHistoryPort } from '../../src/features/journal/ports.ts';
import { footprintMatches } from '../../src/journal-browse.ts';
import type { ReadingEpisode } from '../../src/journal.ts';

const RECORDED_AT = '2026-11-23T04:00:00.000Z';

function episode(id: string, sequence: number, bookKey: string, trigger = `第 ${sequence} 条`): ReadingEpisode {
  return {
    id, sequence, bookKey, recordedAt: RECORDED_AT, kind: 'reflection',
    content: {
      trigger, interpretation: `${trigger}的感想`, priorJudgment: null, reason: null, mood: null,
      evidence: [{ segmentId: 0, start: 0, end: 10, quote: '海风轻轻吹过岸边' }],
      characters: [], questions: [], relatedEpisodeIds: [],
    },
  };
}

function matches(episodeRow: ReadingEpisode, filter: FootprintFilter, terms: readonly string[]): boolean {
  if (filter.bookKey && episodeRow.bookKey !== filter.bookKey) return false;
  if (filter.before !== undefined && !(episodeRow.sequence < filter.before)) return false;
  if (filter.after !== undefined && !(episodeRow.sequence > filter.after)) return false;
  if (filter.upTo !== undefined && !(episodeRow.sequence <= filter.upTo)) return false;
  if (filter.downTo !== undefined && !(episodeRow.sequence >= filter.downTo)) return false;
  return footprintMatches(episodeRow, terms);
}

function memoryPort(rows: readonly ReadingEpisode[], books: Record<string, FootprintBook>): FootprintHistoryPort {
  return {
    book: key => books[key],
    count: (filter, terms) => rows.filter(row => matches(row, filter, terms)).length,
    extremes: (filter, terms) => {
      const found = rows.filter(row => matches(row, filter, terms));
      return {
        head: found.length ? Math.max(...found.map(row => row.sequence)) : null,
        tail: found.length ? Math.min(...found.map(row => row.sequence)) : null,
      };
    },
    page: (filter, order, limit, terms) => rows
      .filter(row => matches(row, filter, terms))
      .sort((a, b) => order === 'asc' ? a.sequence - b.sequence : b.sequence - a.sequence)
      .slice(0, limit),
  };
}

const books: Record<string, FootprintBook> = {
  b1: { title: '甲书', author: '作者甲', revision: 'r1', chapter: segmentId => segmentId === 0 ? '第一章' : undefined },
  b2: { title: '乙书', author: '作者乙', revision: 'r2', chapter: segmentId => segmentId === 0 ? '序章' : undefined },
};
const rows = [
  episode('e1', 1, 'b1'), episode('e2', 2, 'b1'), episode('e3', 3, 'b2'),
  episode('e4', 4, 'b2'), episode('e5', 5, 'b1'), episode('e6', 6, 'b2'),
];

describe('A4 footprint query without opening a library', () => {
  it('projects an empty page without touching storage', () => {
    const page = browseFootprint({}, memoryPort([], {}));
    expect(page).toEqual({
      scope: { bookKey: null }, order: 'desc', limit: 10, query: [], total: 0,
      position: { start: 0, end: 0 }, page: { count: 0, firstSequence: null, lastSequence: null },
      headSequence: null, tailSequence: null, hasPrev: false, hasNext: false,
      prevCursor: null, nextCursor: null, items: [],
    });
  });

  it('pages equal-timestamp records by sequence and keeps book metadata', () => {
    const first = browseFootprint({ limit: 5 }, memoryPort(rows, books));
    expect(first.items.map(item => item.sequence)).toEqual([6, 5, 4, 3, 2]);
    expect(first.items.map(item => item.bookTitle)).toEqual(['乙书', '甲书', '乙书', '乙书', '甲书']);
    expect(first.position).toEqual({ start: 1, end: 5 });
    expect(first.nextCursor).toEqual({ edge: 'before', sequence: 2 });
    const second = browseFootprint({ limit: 5, cursor: first.nextCursor! }, memoryPort(rows, books));
    expect(second.items.map(item => item.sequence)).toEqual([1]);
    expect(second.position).toEqual({ start: 6, end: 6 });
    const scoped = browseFootprint({ scope: { bookKey: 'b1' }, limit: 10 }, memoryPort(rows, books));
    expect(scoped.total).toBe(3);
    expect(scoped.items.every(item => item.bookKey === 'b1')).toBe(true);
    expect(scoped.items[0]!.chapters).toEqual(['第一章']);
  });

  it('keeps invalid ranges as errors and writes nothing', () => {
    const port = memoryPort(rows, books);
    expect(() => browseFootprint({ limit: 51 }, port)).toThrow(/limit/);
    expect(() => browseFootprint({ order: 'newest' }, port)).toThrow(/order/);
    expect(() => browseFootprint({ cursor: { edge: 'before', sequence: 0 } }, port)).toThrow(/sequence/);
    expect(() => browseFootprint({ scope: { bookKey: 'missing' } }, port)).toThrow(/not in the library/);
    expect(rows).toHaveLength(6);
  });

  it('records the failing step in diagnostics and preserves the original error', () => {
    const diagnostics = new Diagnostics({ debug: true });
    const port = memoryPort(rows, books);
    const failing: FootprintHistoryPort = {
      ...port,
      count: () => { throw new Error('SQLITE history database is closed'); },
    };
    expect(() => browseFootprint({}, failing, diagnostics)).toThrow('SQLITE history database is closed');
    const events = diagnostics.snapshot();
    expect(events.map(event => [event.operation, event.module, event.step, event.outcome, event.code, event.commitState])).toEqual([
      ['journal.browse', 'journal', 'validate', 'ok', undefined, undefined],
      ['journal.browse', 'journal', 'history.count', 'failed', 'history_unavailable', undefined],
    ]);
  });

  it('records a successful trace without changing the page', () => {
    const diagnostics = new Diagnostics({ debug: true });
    const page = browseFootprint({ limit: 5 }, memoryPort(rows, books), diagnostics);
    expect(page.total).toBe(6);
    const events = diagnostics.snapshot();
    expect(events.map(event => event.step)).toEqual(['validate', 'history.count', 'history.page', 'project', 'browse']);
    expect(events.every(event => event.traceId === events[0]!.traceId)).toBe(true);
    expect(events.at(-1)).toMatchObject({ outcome: 'ok' });
    expect(events.at(-1)!.commitState).toBeUndefined();
  });
});
