import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Library } from '../src/library.ts';
import { REVIEW_MATERIAL_CHARS_MAX, REVIEW_MATERIAL_CHARS_MIN, REVIEW_MATERIAL_LIMIT_MAX } from '../src/reviews.ts';

let dir: string, lib: Library, time: number, key: string, episodeId: string;
const SMALL_BOOK = '# 灯\n小鱼把灯留下。\n# 家\n小鱼回家了。';
const BIG_SEGMENTS = 160, BIG_SEGMENT_CHARS = 1200;

function open() {
  // The page behaviour does not depend on the durable snapshot; skipping the disk
  // commit keeps the 160-segment benchmark fast without changing pagination state.
  lib = new Library({ dataDir: dir, now: () => time, write: () => {} });
  lib.open();
}
function readSmall(withEpisode = true) {
  for (;;) {
    const task = lib.readNext(); if (task.complete) break;
    const quote = task.segment.text.includes('小鱼把灯留下。') ? '小鱼把灯留下。' : '小鱼回家了。';
    const result = lib.finish({ ...task, understanding: quote, ...(withEpisode && task.segmentId === 0
      ? { episode: { trigger: quote, interpretation: '合成记录：灯能照亮后来的人', reason: '灯留下能照后来的人', evidence: [{ segmentId: task.segmentId, quote }] } }
      : {}) });
    episodeId = result.receipt.episodeId ?? episodeId;
  }
}
function importBook(title: string, text: string) {
  key = lib.import({ filename: 'story.md', title, base64: Buffer.from(text).toString('base64') }).book.key;
  lib.select(key);
}
function begin(id = `review-${Math.random().toString(36).slice(2)}`) { return lib.beginReview({ bookKey: key, requestId: id }).job; }
function readBig(understanding = '') {
  for (;;) { const task = lib.readNext(); if (task.complete) break; lib.finish({ ...task, understanding }); }
}
function walk(jobId: string, kind: 'ranges' | 'episodes', options: { limit?: number; maxChars?: number } = {}) {
  const pages: Array<{ count: number; chars: number; nextOffset: number | null; items: Array<{ segment?: { id: number }; id?: string }> }> = [];
  let offset = 0;
  for (let guard = 0; guard <= 1000; guard += 1) {
    const response = lib.reviewMaterials({ jobId, kind, offset, ...options });
    pages.push({ count: response.items.length, chars: response.page.chars, nextOffset: response.nextOffset, items: response.items as Array<{ segment?: { id: number }; id?: string }> });
    if (response.nextOffset === null) return pages;
    offset = response.nextOffset;
  }
  throw new Error('pagination did not terminate');
}
function article(jobId: string) {
  return { jobId, title: '灯留下了，人继续走', text: '这篇合成测试短篇让我注意到一件很小的事：小鱼没有把灯一起带走。原文写她把灯留下，我在阅读记录里写了喜欢这份照顾，因为灯能照亮后来的人。现在回看，离开与留下并不矛盾；她回家了，光还在。这个解释是现在写读后感的说法，不该被当成当时额外保存的心理活动。故事很短，人物也不多，我不替未交代的后来安排结局。', episodeIds: [episodeId], evidence: [{ segmentId: 0, quote: '小鱼把灯留下。' }] };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bookfish-page-')); time = Date.parse('2026-11-07T03:00:00Z'); episodeId = ''; open();
});
afterEach(() => { lib.close(); rmSync(dir, { recursive: true, force: true }); });

describe('material page boundaries', () => {
  beforeEach(() => { importBook('合成短篇', SMALL_BOOK); readSmall(); });
  it('accepts limit 1, 5 and 20 and rejects 0 and 21', () => {
    const job = begin();
    expect(lib.reviewMaterials({ jobId: job.id, kind: 'ranges', limit: 1 }).items).toHaveLength(1);
    expect(lib.reviewMaterials({ jobId: job.id, kind: 'ranges', limit: 5 }).items).toHaveLength(2);
    expect(lib.reviewMaterials({ jobId: job.id, kind: 'ranges', limit: 20 }).items).toHaveLength(2);
    expect(() => lib.reviewMaterials({ jobId: job.id, kind: 'ranges', limit: 0 })).toThrow(/limit must be an integer from 1 to 20/);
    expect(() => lib.reviewMaterials({ jobId: job.id, kind: 'ranges', limit: 21 })).toThrow(/limit must be an integer from 1 to 20/);
    expect(REVIEW_MATERIAL_LIMIT_MAX).toBe(20);
  });
  it('accepts maxChars 2000 and 40000 and rejects values outside the range', () => {
    const job = begin();
    expect(lib.reviewMaterials({ jobId: job.id, kind: 'ranges', maxChars: 2000 }).page.maxChars).toBe(2000);
    expect(lib.reviewMaterials({ jobId: job.id, kind: 'ranges', maxChars: 40000 }).page.maxChars).toBe(40000);
    expect(() => lib.reviewMaterials({ jobId: job.id, kind: 'ranges', maxChars: REVIEW_MATERIAL_CHARS_MIN - 1 })).toThrow(/maxChars must be an integer from 2000 to 40000/);
    expect(() => lib.reviewMaterials({ jobId: job.id, kind: 'ranges', maxChars: REVIEW_MATERIAL_CHARS_MAX + 1 })).toThrow(/maxChars must be an integer from 2000 to 40000/);
  });
  it('returns a page budget that includes JSON array overhead', () => {
    const job = begin();
    const page = lib.reviewMaterials({ jobId: job.id, kind: 'ranges', limit: 20, maxChars: 2000 });
    expect(page.page).toMatchObject({ limit: 20, maxChars: 2000, count: page.items.length });
    expect(page.page.chars).toBe(JSON.stringify(page.items).length);
    expect(page.page.chars).toBeLessThanOrEqual(2000);
  });
  it('does not count a repeated page twice', () => {
    const job = begin();
    const first = lib.reviewMaterials({ jobId: job.id, kind: 'ranges', offset: 0, limit: 1 });
    const again = lib.reviewMaterials({ jobId: job.id, kind: 'ranges', offset: 0, limit: 1 });
    expect(again.items).toEqual(first.items);
    expect(again.coverage.rangesOffered).toBe(1);
  });
  it('reaches complete coverage when pages are requested out of order', () => {
    const job = begin();
    expect(lib.reviewMaterials({ jobId: job.id, kind: 'ranges', offset: 1, limit: 1 }).coverage.rangesOffered).toBe(1);
    expect(lib.reviewMaterials({ jobId: job.id, kind: 'ranges', offset: 0, limit: 1 }).coverage.rangesOffered).toBe(2);
    lib.reviewMaterials({ jobId: job.id, kind: 'episodes', limit: 20 });
    expect(lib.finishReview(article(job.id)).review.version).toBe(1);
  });
  it('refuses finish when ranges are complete but episodes are not', () => {
    const job = begin();
    const ranges = walk(job.id, 'ranges', { limit: 20 });
    expect(ranges.at(-1)?.nextOffset).toBeNull();
    expect(() => lib.finishReview(article(job.id))).toThrow(/Request all ranges and episode material pages/);
  });
  it('refuses finish when episodes are complete but ranges are not', () => {
    const job = begin();
    walk(job.id, 'episodes', { limit: 20 });
    expect(() => lib.finishReview(article(job.id))).toThrow(/Request all ranges and episode material pages/);
  });
  it('allows finish only after both kinds are complete, with evidence still checked', () => {
    const job = begin();
    walk(job.id, 'ranges', { limit: 20 });
    walk(job.id, 'episodes', { limit: 20 });
    expect(() => lib.finishReview({ ...article(job.id), evidence: [{ segmentId: 0, quote: '假的句子' }] })).toThrow(/not found in segment|do not match the quote/);
    expect(lib.reviews().versions).toHaveLength(0);
    expect(lib.finishReview(article(job.id)).review.version).toBe(1);
  });
});

describe('oversized single record', () => {
  it('rejects one record larger than maxChars instead of returning an empty page', () => {
    // A 200-character chapter label plus a 600-character confirmation note pushes
    // one {segment, receipt} row past the 2,000-character floor.
    importBook('超大单条', `# ${'章'.repeat(200)}\n${'鱼'.repeat(1200)}`);
    for (;;) { const task = lib.readNext(); if (task.complete) break; lib.finish({ ...task, understanding: '看'.repeat(600) }); }
    const job = begin();
    expect(() => lib.reviewMaterials({ jobId: job.id, kind: 'ranges', maxChars: 2000 })).toThrow(/single ranges record is \d+ characters, over maxChars=2000/);
  });
});

describe('Issue #3 benchmark', () => {
  it('falls from 32 pages to 8 on about 160 large records without losing one', () => {
    const text = '鱼'.repeat(BIG_SEGMENTS * BIG_SEGMENT_CHARS);
    importBook('合成长篇', text);
    readBig();
    const job = begin();
    const started = performance.now();
    const oldPages = walk(job.id, 'ranges', { limit: 5, maxChars: 20000 });
    const oldElapsed = performance.now() - started;
    const startedNew = performance.now();
    const newPages = walk(job.id, 'ranges', { limit: 20, maxChars: 32000 });
    const newElapsed = performance.now() - startedNew;
    const all = newPages.flatMap((page) => page.items);
    const ids = all.map((item) => item.segment!.id);
    const totalChars = JSON.stringify(all).length;
    console.log(JSON.stringify({ segments: all.length, totalChars, oldPages: oldPages.length, newPages: newPages.length,
      oldConfig: { limit: 5, maxChars: 20000 }, newConfig: { limit: 20, maxChars: 32000 },
      pageChars: newPages.map((page) => page.chars), pageCounts: newPages.map((page) => page.count),
      oldMs: Math.round(oldElapsed), newMs: Math.round(newElapsed) }));
    expect(oldPages).toHaveLength(32);
    expect(newPages.length).toBeGreaterThanOrEqual(7);
    expect(newPages.length).toBeLessThanOrEqual(9);
    expect(newPages.length * 2).toBeLessThanOrEqual(oldPages.length);
    expect(ids).toHaveLength(BIG_SEGMENTS);
    expect(new Set(ids).size).toBe(BIG_SEGMENTS);
    expect(ids).toEqual(expect.arrayContaining(Array.from({ length: BIG_SEGMENTS }, (_, i) => i)));
    for (const page of newPages) { expect(page.count).toBeLessThanOrEqual(20); expect(page.chars).toBeLessThanOrEqual(32000); }
    for (const page of oldPages) { expect(page.count).toBeLessThanOrEqual(5); expect(page.chars).toBeLessThanOrEqual(20000); }
    expect(oldPages.flatMap((page) => page.items)).toHaveLength(BIG_SEGMENTS);
    expect(totalChars).toBeGreaterThan(200_000);
  }, 120_000);
});
