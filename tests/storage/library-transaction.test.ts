import { describe, expect, it } from 'vitest';
import type { HistoryRef } from '../../src/history.ts';
import { commitLibraryState, createLibraryDraft, finalizeTransactionResult } from '../../src/storage/library-transaction.ts';

interface TestState {
  books: Array<{ book: { text: string }; frontier: number; skip?: number }>;
  tasks: Array<{ id: string }>;
  episodes: Array<{ id: string }>;
  plan: { items: number[] };
  paused: boolean;
}

const REF = { version: 2, tasks: 1, episodes: 1, sum: '0'.repeat(64) } as HistoryRef;

function state(): TestState {
  return {
    books: [{ book: { text: 'novel' }, frontier: 0 }],
    tasks: [{ id: 'task-1' }],
    episodes: [{ id: 'episode-1' }],
    plan: { items: [1, 2] },
    paused: false,
  };
}

describe('B1 library transaction sequence', () => {
  it('forks history and nested state while keeping the book object by reference', () => {
    const original = state();
    const draft = createLibraryDraft(original, rows => structuredClone(rows));
    expect(draft).not.toBe(original);
    expect(draft.tasks).not.toBe(original.tasks);
    expect(draft.episodes).not.toBe(original.episodes);
    expect(draft.plan).not.toBe(original.plan);
    expect(draft.books).not.toBe(original.books);
    expect(draft.books[0]!.book).toBe(original.books[0]!.book);
    draft.paused = true;
    draft.plan.items.push(3);
    draft.tasks[0]!.id = 'changed';
    expect(original.paused).toBe(false);
    expect(original.plan.items).toEqual([1, 2]);
    expect(original.tasks[0]!.id).toBe('task-1');
  });

  it('runs prepare → before → metadata → publishRef → bind → publishState → committed in order', () => {
    const calls: string[] = [];
    const draft = createLibraryDraft(state(), rows => structuredClone(rows));
    const result = commitLibraryState(draft, {
      file: 'library.json',
      prepareHistory: () => { calls.push('prepare'); return REF; },
      beforeMetadataCommit: () => { calls.push('before'); },
      writeMetadata: () => { calls.push('write'); },
      publishReference: () => { calls.push('publishRef'); },
      bindHistory: value => { calls.push('bind'); return value; },
      publishState: () => { calls.push('publishState'); },
      commitHistory: () => { calls.push('committed'); },
    });
    expect(calls).toEqual(['prepare', 'before', 'write', 'publishRef', 'bind', 'publishState', 'committed']);
    expect(result.customWrite).toBe(false);
    expect(result.historyRef).toBe(REF);
    expect(result.state).toBe(draft);
  });

  it('keeps both published values when history cleanup throws after the commit', () => {
    let publishedRef = false, publishedState = false;
    const draft = createLibraryDraft(state(), rows => structuredClone(rows));
    expect(() => commitLibraryState(draft, {
      file: 'library.json',
      prepareHistory: () => REF,
      writeMetadata: () => {},
      publishReference: () => { publishedRef = true; },
      bindHistory: value => value,
      publishState: () => { publishedState = true; },
      commitHistory: () => { throw new Error('cleanup failed'); },
    })).toThrow('cleanup failed');
    expect(publishedRef).toBe(true);
    expect(publishedState).toBe(true);
  });

  it('uses the custom write branch without touching history or metadata', () => {
    const calls: string[] = [];
    const draft = createLibraryDraft(state(), rows => structuredClone(rows));
    const result = commitLibraryState(draft, {
      file: 'library.json',
      write: () => { calls.push('write'); },
      prepareHistory: () => { calls.push('prepare'); return REF; },
      beforeMetadataCommit: () => { calls.push('before'); },
      writeMetadata: () => { calls.push('metadata'); },
      bindHistory: value => { calls.push('bind'); return value; },
      commitHistory: () => { calls.push('committed'); },
    });
    expect(calls).toEqual(['write']);
    expect(result.customWrite).toBe(true);
    expect(result.historyRef).toBeUndefined();
    expect(result.state).toBe(draft);
  });

  it('stops before the metadata write when the commit hook throws', () => {
    const calls: string[] = [];
    const draft = createLibraryDraft(state(), rows => structuredClone(rows));
    expect(() => commitLibraryState(draft, {
      file: 'library.json',
      prepareHistory: () => { calls.push('prepare'); return REF; },
      beforeMetadataCommit: () => { calls.push('before'); throw new Error('injected metadata failure'); },
      writeMetadata: () => { calls.push('write'); },
      bindHistory: value => { calls.push('bind'); return value; },
      commitHistory: () => { calls.push('committed'); },
    })).toThrow('injected metadata failure');
    expect(calls).toEqual(['prepare', 'before']);
  });

  it('distinguishes a post-metadata bind failure from a pre-commit failure', () => {
    const calls: string[] = [];
    const draft = createLibraryDraft(state(), rows => structuredClone(rows));
    expect(() => commitLibraryState(draft, {
      file: 'library.json',
      prepareHistory: () => { calls.push('prepare'); return REF; },
      writeMetadata: () => { calls.push('write'); },
      publishReference: () => { calls.push('publishRef'); },
      bindHistory: () => { calls.push('bind'); throw new Error('bind failed'); },
      publishState: () => { calls.push('publishState'); },
      commitHistory: () => { calls.push('committed'); },
    })).toThrow('bind failed');
    expect(calls).toEqual(['prepare', 'write', 'publishRef', 'bind']);
  });

  it('returns a clone of the plain result', () => {
    const value = { nested: { count: 1 } };
    const result = finalizeTransactionResult(value, input => input);
    expect(result).toEqual(value);
    expect(result).not.toBe(value);
    expect(result.nested).not.toBe(value.nested);
  });
});
