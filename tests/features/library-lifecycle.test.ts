import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Library } from '../../src/library.ts';

/**
 * B6 end-to-end library lifecycle: read → review → plan switch → backup →
 * clear → restore → restart. It asserts text references, journal history,
 * review versions, plan/selection and that no pending task survives a remount.
 */
let dir: string;
let now: number;
const stores: Library[] = [];
const TEXT = '序章：海风轻轻吹过岸边，她把信放进抽屉。' + '远处传来潮声。'.repeat(300);
const SECOND = '第二章：船靠岸以后，灯塔亮了起来。' + '浪花拍岸。'.repeat(300);
const QUOTE = '她把信放进抽屉';
const REVIEW_TEXT = '读完这本书，我记住了海风、抽屉和那封信。'.repeat(8);

function open(): Library {
  const lib = new Library({ dataDir: dir, now: () => now });
  stores.push(lib);
  lib.open();
  return lib;
}

function readAll(lib: Library, key: string, firstEpisode = false) {
  lib.select(key);
  let first = true;
  for (let guard = 0; guard < 20; guard++) {
    const read = lib.readNext(1);
    if (read.complete) break;
    lib.finish({
      taskId: read.taskId, bookKey: read.bookKey, segmentId: read.segmentId, understanding: '',
      ...(firstEpisode && first ? { episode: { trigger: '她把信收好', interpretation: '想留住这一刻', evidence: [{ segmentId: 0, quote: QUOTE }] } } : {}),
    });
    first = false;
  }
  expect(lib.status().current!.complete).toBe(true);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bookfish-b6-lifecycle-'));
  now = Date.parse('2026-11-23T04:00:00Z');
});
afterEach(() => {
  for (const lib of stores.splice(0)) lib.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('B6 library integration', () => {
  it('keeps text, history, review, plan and restart state across backup and restore', () => {
    const lib = open();
    const first = lib.import({ filename: 'first.txt', title: '甲书', base64: Buffer.from(TEXT).toString('base64') }).book;
    readAll(lib, first.key, true);
    const episodeId = lib.journal(first.key).items[0]!.id;
    const job = lib.beginReview({ bookKey: first.key, requestId: 'lifecycle-review' }).job as { id: string };
    lib.reviewMaterials({ jobId: job.id, kind: 'ranges', limit: 20, maxChars: 40_000 });
    lib.reviewMaterials({ jobId: job.id, kind: 'episodes', limit: 20, maxChars: 40_000 });
    lib.finishReview({ jobId: job.id, title: '海风与信', text: REVIEW_TEXT, episodeIds: [episodeId], evidence: [{ segmentId: 0, quote: QUOTE }] });
    expect(lib.reviews(first.key).versions).toHaveLength(1);

    const second = lib.import({ filename: 'second.txt', title: '乙书', base64: Buffer.from(SECOND).toString('base64') }).book;
    lib.addToPlan([first.key, second.key], { source: 'user' });
    expect(lib.advancePlan({ routine: null, restUntil: null, active: undefined })).toMatchObject({ advanced: true, to: second.key });
    expect(lib.status().current!.key).toBe(second.key);
    // Leave an offered-but-unconfirmed task in the backup.
    const offered = lib.readNext(1);
    if (offered.complete) throw new Error('expected second book text');
    expect(lib.status().pending).not.toBeNull();

    const backup = lib.export();
    lib.clear();
    expect(lib.list()).toEqual([]);
    expect(lib.restore(backup).restoredBooks).toBe(2);

    const verify = (restored: Library) => {
      expect(restored.list()).toHaveLength(2);
      expect(restored.status().current!.key).toBe(second.key);
      expect(restored.status().pending).toBeNull();
      const firstView = restored.list().find(book => book.key === first.key)!;
      expect(firstView.complete).toBe(true);
      expect(firstView.confirmedSegments).toBe(firstView.totalSegments);
      expect(restored.reread(first.key, 0).segment.text).toBe(TEXT.slice(0, 1200));
      const journal = restored.journal(first.key);
      expect(journal.total).toBe(1);
      expect(journal.items[0]).toMatchObject({ trigger: '她把信收好', interpretation: '想留住这一刻' });
      const reviews = restored.reviews(first.key);
      expect(reviews.versions).toHaveLength(1);
      expect(restored.review(reviews.versions[0]!.id).review.text).toBe(REVIEW_TEXT);
      const plan = restored.planView();
      expect(plan.items.map(item => item.bookKey)).toEqual([second.key]);
      expect(plan.archive[0]).toMatchObject({ bookKey: first.key, status: 'completed' });
      expect(plan.current?.bookKey).toBe(second.key);
      expect(plan.reading).toMatchObject({ bookKey: second.key, complete: false, inPlan: true });
      expect(restored.timeline(second.key).items).toHaveLength(0);
    };
    verify(lib);

    lib.close();
    const reopened = open();
    verify(reopened);
    const next = reopened.readNext(1);
    if (next.complete) throw new Error('expected restarted reading');
    reopened.finish({ taskId: next.taskId, bookKey: next.bookKey, segmentId: next.segmentId, understanding: '' });
    expect(reopened.status().current!.confirmedSegments).toBe(1);
  });
});
