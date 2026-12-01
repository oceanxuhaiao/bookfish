import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Library } from '../src/library.ts';

let dir: string, lib: Library, time: number, key: string, episodeA: string;
const BOOK = '# 灯\n小鱼把灯留下。\n# 家\n小鱼回家了。';
const QUOTE = '小鱼把灯留下。';
const ARTICLE = '这篇合成短篇让我注意到一件很小的事：小鱼没有把灯一起带走。原文写她把灯留下，我在阅读记录里写了喜欢这份照顾，因为灯能照亮后来的人。现在回看，离开与留下并不矛盾；她回家了，光还在。这个解释是现在写读后感的说法，不该被当成当时额外保存的心理活动。';
const ARTICLE_2 = '另一篇合成读后感：灯留在家门口，人已经走远。我记住的不是告别，而是那盏灯还亮着的具体样子，以及它后来照亮了谁。这个版本只用于验证已完成任务不能被不同正文覆盖。它写的是另一段阅读感受，长度足够，但内容与已保存版本不同，因此必须被拒绝。';
const SCHEMA6_ARTICLE = '在旧的测试书库里新增的第三篇读后感，只验证迁移后的库仍然可以正常开始任务、取回材料并保存新版本。它不修改、不覆盖之前的两篇历史文章，也不会补写任何后来产生的阅读足迹或证据。这篇文字只用于回归测试，不评价书的文学质量，也不声称新的阅读经历。';

function readAll(withEpisode = true) {
  episodeA = '';
  for (;;) {
    const task = lib.readNext(); if (task.complete) break;
    const quote = task.segment.text.includes(QUOTE) ? QUOTE : '小鱼回家了。';
    const result = lib.finish({ ...task, understanding: quote, ...(withEpisode && task.segmentId === 0
      ? { episode: { trigger: quote, interpretation: '合成记录：灯能照亮后来的人', reason: '灯留下能照后来的人', evidence: [{ segmentId: task.segmentId, quote }] } }
      : {}) });
    episodeA = result.receipt.episodeId ?? episodeA;
  }
}
function begin(requestId: string) { return lib.beginReview({ bookKey: key, requestId }).job; }
function materials(jobId: string) {
  for (const kind of ['ranges', 'episodes'] as const) {
    let offset = 0;
    for (;;) { const page = lib.reviewMaterials({ jobId, kind, offset, limit: 20, maxChars: 32000 }); if (page.nextOffset === null) break; offset = page.nextOffset; }
  }
}
function article(jobId: string, episodeIds: string[], text = ARTICLE) {
  return { jobId, title: '灯留下了，人继续走', text, episodeIds, evidence: [{ segmentId: 0, quote: QUOTE }] };
}
function addEpisode(requestId: string) {
  const result = lib.reflect({ bookKey: key, requestId, episode: { trigger: QUOTE, interpretation: `后加的合成足迹 ${requestId}`, reason: '合成测试记录', evidence: [{ segmentId: 0, quote: QUOTE }] } });
  return result.episode.id as string;
}
function reopen() { lib.close(); lib.open(); }
function savedReview(jobId: string, episodeIds: string[]) {
  materials(jobId); return lib.finishReview(article(jobId, episodeIds)).review;
}
function payload(): Record<string, any> { return JSON.parse(JSON.parse(lib.export()).payload); }

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bookfish-snapshot-')); time = Date.parse('2026-11-30T12:00:00Z');
  lib = new Library({ dataDir: dir, now: () => time }); lib.open();
  key = lib.import({ filename: 'story.md', title: '合成短篇', base64: Buffer.from(BOOK).toString('base64') }).book.key; lib.select(key);
});
afterEach(() => { try { lib.close(); } catch { /* an intentionally rejected open may already be closed */ } rmSync(dir, { recursive: true, force: true }); });

describe('historical review snapshots', () => {
  it('keeps a zero-episode article legal after a later episode is recorded', () => {
    readAll(false);
    const job = begin('zero-episode'); const saved = savedReview(job.id, []);
    expect(saved.episodeIds).toEqual([]);
    addEpisode('later-zero');
    reopen();
    expect(lib.review(saved.id).review).toEqual(saved);
    expect(lib.reviews().versions).toHaveLength(1);
  });

  it('keeps an article that cites A legal after B appears', () => {
    readAll(true);
    const job = begin('cite-a'); const saved = savedReview(job.id, [episodeA]);
    addEpisode('later-b');
    reopen();
    const after = lib.review(saved.id).review;
    expect(after.episodeIds).toEqual([episodeA]);
    expect(after.text).toBe(saved.text);
    expect(lib.reviews().versions).toHaveLength(1);
  });

  it('validates three versions against their own snapshots and keeps the chain', () => {
    readAll(false);
    const v1job = begin('chain-v1'); const v1 = savedReview(v1job.id, []);
    const a = addEpisode('chain-a');
    const v2job = begin('chain-v2'); const v2 = savedReview(v2job.id, [a]);
    const b = addEpisode('chain-b');
    const v3job = begin('chain-v3'); const v3 = savedReview(v3job.id, [a, b]);
    reopen();
    const versions = lib.reviews().versions;
    expect(versions.map((version) => version.version)).toEqual([1, 2, 3]);
    expect(lib.review(v1.id).review).toEqual(v1);
    expect(lib.review(v2.id).review).toEqual(v2);
    expect(lib.review(v3.id).review).toEqual(v3);
    expect(v2.previousId).toBe(v1.id);
    expect(v3.previousId).toBe(v2.id);
    expect(lib.review(v2.id).review.episodeIds).toEqual([a]);
    expect(lib.review(v3.id).review.episodeIds).toEqual([a, b]);
  });

  it('still requires a new article to cite a snapshot episode', () => {
    readAll(true);
    const job = begin('require-new'); materials(job.id);
    expect(() => lib.finishReview(article(job.id, []))).toThrow(/Cite at least one saved episode when this review snapshot includes reading records/);
    expect(lib.reviews().versions).toHaveLength(0);
    expect(lib.finishReview(article(job.id, [episodeA])).review.episodeIds).toEqual([episodeA]);
  });

  it('rejects citing a later episode B in an old snapshot', () => {
    readAll(false);
    const job = begin('old-snapshot'); savedReview(job.id, []);
    const b = addEpisode('boundary-b');
    expect(() => lib.finishReview(article(job.id, [b]))).toThrow(/must belong to this review snapshot/);
    expect(lib.reviews().versions).toHaveLength(1);
  });

  it('rejects episodes from another revision', () => {
    readAll(true);
    const job = begin('cross-book'); savedReview(job.id, [episodeA]);
    const otherKey = lib.import({ filename: 'other.md', title: '另一本合成短篇', base64: Buffer.from(BOOK).toString('base64') }).book.key;
    lib.select(otherKey);
    let otherEpisode = '';
    for (;;) {
      const task = lib.readNext(); if (task.complete) break;
      const result = lib.finish({ ...task, understanding: QUOTE, ...(task.segmentId === 0
        ? { episode: { trigger: QUOTE, interpretation: '另一本书的合成记录', reason: '合成测试记录', evidence: [{ segmentId: 0, quote: QUOTE }] } } : {}) });
      otherEpisode = result.receipt.episodeId ?? otherEpisode;
    }
    expect(() => lib.finishReview(article(job.id, [otherEpisode]))).toThrow(/must belong to this exact revision/);
  });

  it('rejects a snapshot episode count that does not match its completed job', () => {
    readAll(true);
    const job = begin('count-mismatch'); savedReview(job.id, [episodeA]);
    const state = payload(); lib.close();
    const completed = state.reviewJobs.find((entry: any) => entry.status === 'completed');
    completed.snapshotV2.episodeIds = [];
    writeFileSync(lib.file, JSON.stringify(state));
    expect(() => lib.open()).toThrow(/episode count|material does not cover|snapshot/i);
  });

  it('rejects a tampered job snapshot digest', () => {
    readAll(true);
    const job = begin('digest-job'); savedReview(job.id, [episodeA]);
    const state = payload(); lib.close();
    const completed = state.reviewJobs.find((entry: any) => entry.status === 'completed');
    completed.snapshotV2.episodeIds = [];
    writeFileSync(lib.file, JSON.stringify(state));
    expect(() => lib.open()).toThrow(/snapshot digest is inconsistent|digest/i);
  });

  it('returns duplicate for an identical retry after a later episode', () => {
    readAll(false);
    const job = begin('duplicate-zero'); savedReview(job.id, []);
    addEpisode('duplicate-later');
    expect(lib.finishReview(article(job.id, [])).duplicate).toBe(true);
    reopen();
    expect(lib.finishReview(article(job.id, [])).duplicate).toBe(true);
    expect(lib.reviews().versions).toHaveLength(1);
  });

  it('rejects different text on an already completed job', () => {
    readAll(false);
    const job = begin('changed-text'); savedReview(job.id, []);
    addEpisode('changed-later');
    expect(() => lib.finishReview(article(job.id, [], ARTICLE_2))).toThrow(/match saved version/);
    expect(lib.reviews().versions).toHaveLength(1);
  });

  it('leaves every saved field byte-identical across a later episode and reopen', () => {
    readAll(true);
    const job = begin('immutable'); const saved = savedReview(job.id, [episodeA]);
    const before = lib.review(saved.id).review;
    addEpisode('immutable-later');
    reopen();
    const after = lib.review(saved.id).review;
    expect(after).toEqual(before);
    expect(after.text).toBe(before.text);
    expect(after.evidence).toEqual(before.evidence);
    expect(after.snapshot).toBe(before.snapshot);
    expect(after.snapshotV2).toEqual(before.snapshotV2);
    expect(after.coverage).toEqual(before.coverage);
    expect(after.previousId).toBe(before.previousId);
  });

  it('reconstructs a missing legacy snapshot deterministically and idempotently', () => {
    readAll(true);
    const job = begin('legacy-snapshot'); const saved = savedReview(job.id, [episodeA]);
    const state = payload(); lib.close();
    for (const entry of state.reviewJobs) delete entry.snapshotV2;
    for (const entry of state.reviews) delete entry.snapshotV2;
    writeFileSync(lib.file, JSON.stringify(state));
    lib.open();
    const first = payload();
    const firstJob = first.reviewJobs.find((entry: any) => entry.status === 'completed');
    const firstReview = first.reviews.find((entry: any) => entry.id === saved.id);
    expect(firstJob.snapshotV2.sourceHash).toBe(first.books[0].book.sourceHash);
    expect(firstJob.snapshotV2).toMatchObject({ episodeIds: [episodeA] });
    expect(firstReview.snapshotV2).toEqual(firstJob.snapshotV2);
    expect(firstReview.text).toBe(saved.text);
    lib.close(); lib.open();
    const second = payload();
    const secondJob = second.reviewJobs.find((entry: any) => entry.id === firstJob.id);
    const secondReview = second.reviews.find((entry: any) => entry.id === saved.id);
    expect(secondJob.snapshotV2).toEqual(firstJob.snapshotV2);
    expect(secondReview.snapshotV2).toEqual(firstReview.snapshotV2);
    expect(second.reviews).toHaveLength(1);
  });
});

describe('original schema 6 library', () => {
  const fixture = join(import.meta.dirname, 'fixtures', 'schema6-review-compat');
  it('opens the captured schema 6 library, preserves both articles and survives reopen', () => {
    lib.close(); rmSync(dir, { recursive: true, force: true });
    dir = mkdtempSync(join(tmpdir(), 'bookfish-schema6-'));
    mkdirSync(join(dir, 'bookfish'), { recursive: true });
    for (const name of ['library.json', 'history.sqlite']) writeFileSync(join(dir, 'bookfish', name), readFileSync(join(fixture, name)));
    lib = new Library({ dataDir: dir, now: () => time });
    lib.open();
    const raw = JSON.parse(readFileSync(join(fixture, 'library.json'), 'utf8'));
    expect(lib.list()).toHaveLength(1);
    expect(lib.list()[0].title).toBe(raw.books[0].book.title);
    expect(lib.reviews().versions.map((entry: any) => entry.version)).toEqual([1, 2]);
    for (const expected of raw.reviews) {
      const actual = lib.review(expected.id).review;
      expect(actual).toMatchObject({ id: expected.id, jobId: expected.jobId, version: expected.version, recordedAt: expected.recordedAt,
        title: expected.title, text: expected.text, episodeIds: expected.episodeIds, evidence: expected.evidence,
        coverage: expected.coverage, previousId: expected.previousId, snapshot: expected.snapshot });
      expect(actual.snapshotV2).toEqual(expected.snapshotV2);
    }
    expect(lib.review(raw.reviews[0].id).review.episodeIds).toEqual([]);
    expect(lib.review(raw.reviews[1].id).review.episodeIds).toEqual([raw.reviews[1].episodeIds[0]]);

    // A migrated schema 6 library can still save a new version, and that version
    // uses the current snapshot rules without changing the two historical ones.
    key = raw.books[0].book.key;
    lib.select(key);
    const v3job = begin('schema6-v3'); materials(v3job.id);
    const v3 = lib.finishReview({ jobId: v3job.id, title: '第三次回看雾港', text: SCHEMA6_ARTICLE,
      episodeIds: raw.reviews[1].episodeIds, evidence: raw.reviews[1].evidence }).review;
    expect(v3.version).toBe(3);
    expect(v3.previousId).toBe(raw.reviews[1].id);

    const extra = lib.import({ filename: 'extra.txt', title: '额外合成书', base64: Buffer.from('# 额外\n额外的一段。').toString('base64') }).book;
    expect(extra.key).toBeTruthy();
    lib.close(); lib.open();
    expect(lib.list()).toHaveLength(2);
    expect(lib.reviews().versions.map((entry: any) => entry.version)).toEqual([1, 2, 3]);
    for (const expected of raw.reviews) {
      const actual = lib.review(expected.id).review;
      expect(actual.text).toBe(expected.text);
      expect(actual.episodeIds).toEqual(expected.episodeIds);
      expect(actual.snapshotV2).toEqual(expected.snapshotV2);
    }
  });
});
