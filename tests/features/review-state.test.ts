import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Library, type LibraryState } from '../../src/library.ts';
import { beginReview, failReview, finishReview, reviewMaterials } from '../../src/reviews.ts';

let dir: string;
let now: number;
const stores: Library[] = [];
const TEXT = '序章：海风轻轻吹过岸边，她把信放进抽屉。' + '远处传来潮声。'.repeat(300);
const REVIEW_TEXT = '读完这本书，我记住了海风、抽屉和那封信。'.repeat(8);
const QUOTE = '她把信放进抽屉';

function open(): Library {
  const lib = new Library({ dataDir: dir, now: () => now });
  stores.push(lib);
  lib.open();
  return lib;
}

function stateOf(lib: Library): LibraryState {
  return (lib as unknown as { state: LibraryState }).state;
}

function completedBook(lib: Library) {
  const book = lib.import({ filename: 'review.txt', title: '书评样本', base64: Buffer.from(TEXT).toString('base64') }).book;
  lib.select(book.key);
  let first = true;
  for (let guard = 0; guard < 20; guard++) {
    const read = lib.readNext(1);
    if (read.complete) break;
    lib.finish({
      taskId: read.taskId, bookKey: read.bookKey, segmentId: read.segmentId, understanding: '',
      ...(first ? { episode: { trigger: '她把信收好', interpretation: '想留住这一刻', evidence: [{ segmentId: 0, quote: QUOTE }] } } : {}),
    });
    first = false;
  }
  expect(lib.status().current!.complete).toBe(true);
  const episodeId = stateOf(lib).episodes[0]!.id;
  return { book, episodeId };
}

function materials(state: LibraryState, jobId: string, kind: 'ranges' | 'episodes', limit = 20, offset = 0) {
  return reviewMaterials(state, { jobId, kind, limit, offset, maxChars: 40_000 }, now) as {
    items: unknown[]; total: number; nextOffset: number | null; materialsComplete: boolean;
    coverage: { rangesOffered: number; episodesOffered: number };
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bookfish-b4-review-'));
  now = Date.parse('2026-11-23T04:00:00Z');
});
afterEach(() => {
  for (const lib of stores.splice(0)) lib.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('B4 review state transitions, tested without the review command path', () => {
  it('moves pending → paged materials → saved version, then rejects a fail and accepts an identical retry', () => {
    const lib = open();
    const { book, episodeId } = completedBook(lib);
    let state = stateOf(lib);
    const begun = beginReview(state, { bookKey: book.key, requestId: 'review-1' }, now) as { duplicate: boolean; job: { id: string; status: string } };
    expect(begun.duplicate).toBe(false);
    expect(begun.job.status).toBe('pending');
    expect((beginReview(state, { bookKey: book.key, requestId: 'review-1' }, now) as { duplicate: boolean }).duplicate).toBe(true);

    const rangesOne = materials(state, begun.job.id, 'ranges', 1);
    expect(rangesOne.items).toHaveLength(1);
    expect(rangesOne.nextOffset).toBe(1);
    const rangesTwo = materials(state, begun.job.id, 'ranges', 1, 1);
    expect(rangesTwo.items).toHaveLength(1);
    expect(rangesTwo.nextOffset).toBeNull();
    expect(rangesTwo.materialsComplete).toBe(false);
    const episodes = materials(state, begun.job.id, 'episodes', 20);
    expect(episodes.total).toBe(1);
    expect(episodes.nextOffset).toBeNull();
    expect(episodes.materialsComplete).toBe(true);

    const args = { jobId: begun.job.id, title: '海风与信', text: REVIEW_TEXT, episodeIds: [episodeId], evidence: [{ segmentId: 0, quote: QUOTE }] };
    const saved = finishReview(state, args, now) as { duplicate: boolean; review: { version: number; snapshotV2?: { frontier: number } } };
    expect(saved.duplicate).toBe(false);
    expect(saved.review.version).toBe(1);
    expect(saved.review.snapshotV2?.frontier).toBe(2);
    expect((finishReview(state, args, now) as { duplicate: boolean }).duplicate).toBe(true);
    expect(() => failReview(state, { jobId: begun.job.id, reason: 'late failure' })).toThrow('saved review cannot be failed');
  });

  it('rejects an expired job and lets a new requestId begin after the old lease fails', () => {
    const lib = open();
    const { book } = completedBook(lib);
    const state = stateOf(lib);
    const begun = beginReview(state, { bookKey: book.key, requestId: 'lease-1' }, now) as { job: { id: string; status: string } };
    now += 31 * 60_000;
    expect(() => reviewMaterials(state, { jobId: begun.job.id, kind: 'ranges' }, now)).toThrow(/stale, paused, expired or cancelled/);
    const next = beginReview(state, { bookKey: book.key, requestId: 'lease-2' }, now) as { job: { id: string; status: string } };
    expect(next.job.id).not.toBe(begun.job.id);
    expect(state.reviewJobs.find(job => job.id === begun.job.id)!.status).toBe('failed');
  });

  it('invalidates a pending snapshot when later reading records appear', () => {
    const lib = open();
    const { book } = completedBook(lib);
    const state = stateOf(lib);
    const begun = beginReview(state, { bookKey: book.key, requestId: 'snapshot-1' }, now) as { job: { id: string } };
    lib.reflect({ bookKey: book.key, requestId: 'late-reflection', episode: { trigger: '后来想起', interpretation: '又记起那封信', evidence: [{ segmentId: 0, quote: QUOTE }] } });
    const after = stateOf(lib);
    expect(() => reviewMaterials(after, { jobId: begun.job.id, kind: 'ranges' }, now)).toThrow(/stale, paused, expired or cancelled/);
  });
});
