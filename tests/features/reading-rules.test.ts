import { describe, expect, it } from 'vitest';
import { planSelection, readingGate } from '../../src/features/reading/rules.ts';

describe('B2 reading rules without a library', () => {
  it('keeps a local book ready until every segment is confirmed', () => {
    expect(readingGate({ frontier: 0, totalSegments: 2, serial: null, remote: null })).toEqual({ kind: 'ready' });
    expect(readingGate({ frontier: 1, totalSegments: 2, serial: null, remote: null })).toEqual({ kind: 'ready' });
    expect(readingGate({ frontier: 2, totalSegments: 2, serial: null, remote: null })).toEqual({ kind: 'complete' });
  });

  it('distinguishes serial missing content, caught-up and finished', () => {
    expect(readingGate({ frontier: 3, totalSegments: 3, serial: { catalogChapters: 3, cachedChapters: 1, publicationStatus: 'ongoing' }, remote: null })).toEqual({
      kind: 'waiting', code: 'waiting_content', message: '目录已发现 3 章，正文已同步 1 章，等待后续正文。',
    });
    expect(readingGate({ frontier: 3, totalSegments: 3, serial: { catalogChapters: 3, cachedChapters: 3, publicationStatus: 'ongoing' }, remote: null })).toEqual({
      kind: 'waiting', code: 'caught_up', message: '已读到当前目录末尾，等待更新；这不是全书完读。',
    });
    expect(readingGate({ frontier: 3, totalSegments: 3, serial: { catalogChapters: 3, cachedChapters: 3, publicationStatus: 'finished' }, remote: null })).toEqual({ kind: 'complete' });
  });

  it('keeps non-serial remote books from claiming completion early', () => {
    expect(readingGate({ frontier: 2, totalSegments: 2, serial: null, remote: { catalogChapters: 4, cachedChapters: 2, publicationStatus: 'finished' } })).toEqual({
      kind: 'waiting', code: 'missing_cached', message: 'Next chapter is not cached; retry fetching it rather than skipping it',
    });
    expect(readingGate({ frontier: 2, totalSegments: 2, serial: null, remote: { catalogChapters: 2, cachedChapters: 2, publicationStatus: 'ongoing' } })).toEqual({
      kind: 'waiting', code: 'source_unfinished', message: 'This catalog snapshot has been read, but the source does not mark the novel finished; refresh the source link to check for updates',
    });
    expect(readingGate({ frontier: 2, totalSegments: 2, serial: null, remote: { catalogChapters: 2, cachedChapters: 2, publicationStatus: 'finished' } })).toEqual({ kind: 'complete' });
  });

  it('reuses an aligned pending run and extends it only when asked', () => {
    expect(planSelection({ frontier: 2, totalSegments: 10, count: 4, pendingSegmentIds: [2, 3] })).toEqual({
      wanted: 4, reuseCount: 2, newSegmentIds: [4, 5], cancelPending: false,
    });
    expect(planSelection({ frontier: 2, totalSegments: 10, count: 2, pendingSegmentIds: [2, 3, 4] })).toEqual({
      wanted: 2, reuseCount: 2, newSegmentIds: [], cancelPending: false,
    });
  });

  it('cancels a non-contiguous run and starts again at the frontier', () => {
    expect(planSelection({ frontier: 2, totalSegments: 10, count: 3, pendingSegmentIds: [1, 2, 3] })).toEqual({
      wanted: 3, reuseCount: 0, newSegmentIds: [2, 3, 4], cancelPending: true,
    });
    expect(planSelection({ frontier: 2, totalSegments: 10, count: 3, pendingSegmentIds: [2, 4] })).toEqual({
      wanted: 3, reuseCount: 0, newSegmentIds: [2, 3, 4], cancelPending: true,
    });
  });

  it('shortens the batch at the end and never asks beyond the book', () => {
    expect(planSelection({ frontier: 8, totalSegments: 10, count: 4, pendingSegmentIds: [] })).toEqual({
      wanted: 2, reuseCount: 0, newSegmentIds: [8, 9], cancelPending: false,
    });
    expect(planSelection({ frontier: 10, totalSegments: 10, count: 4, pendingSegmentIds: [] })).toEqual({
      wanted: 0, reuseCount: 0, newSegmentIds: [], cancelPending: false,
    });
  });
});
