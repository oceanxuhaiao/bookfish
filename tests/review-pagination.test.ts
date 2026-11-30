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
/** Marker at the start of every synthetic 1,200-character segment. */
const marker = (index: number) => `第${String(index + 1).padStart(2, '0')}段标记`;
function segmentedText(count: number, chars = 1200) {
  return Array.from({ length: count }, (_, index) => {
    const prefix = marker(index);
    return prefix + '鱼'.repeat(chars - prefix.length);
  }).join('');
}
function readSegments(count: number, withEpisodes = false) {
  for (let index = 0; index < count; index += 1) {
    const task = lib.readNext(); if (task.complete) throw new Error('fixture exhausted');
    const quote = marker(index);
    if (!task.segment.text.startsWith(quote)) throw new Error('fixture segment marker mismatch');
    lib.finish({ ...task, understanding: quote, ...(withEpisodes
      ? { episode: { trigger: quote, interpretation: `第 ${index + 1} 条合成阅读足迹`, reason: '合成测试记录', evidence: [{ segmentId: task.segmentId, quote }] } }
      : {}) });
  }
}
function walk(jobId: string, kind: 'ranges' | 'episodes', options: { limit?: number; maxChars?: number } = {}) {
  const pages: Array<{ count: number; chars: number; nextOffset: number | null; complete: boolean; items: Array<{ segment?: { id: number }; id?: string }> }> = [];
  let offset = 0;
  for (let guard = 0; guard <= 1000; guard += 1) {
    const response = lib.reviewMaterials({ jobId, kind, offset, ...options });
    pages.push({ count: response.items.length, chars: response.page.chars, nextOffset: response.nextOffset, complete: response.materialsComplete, items: response.items as Array<{ segment?: { id: number }; id?: string }> });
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

describe('R1.1 pagination boundaries', () => {
  it('stops mid-page when the next record would exceed maxChars and resumes from nextOffset', () => {
    importBook('预算中途', segmentedText(3));
    readSegments(3);
    const job = begin('mid-page');
    const first = lib.reviewMaterials({ jobId: job.id, kind: 'ranges', offset: 0, limit: 2, maxChars: 2000 });
    expect(first.items).toHaveLength(1);
    expect(first.page.chars).toBeLessThanOrEqual(2000);
    expect(first.nextOffset).toBe(1);
    const second = lib.reviewMaterials({ jobId: job.id, kind: 'ranges', offset: first.nextOffset, limit: 2, maxChars: 2000 });
    expect((second.items as Array<{ segment: { id: number } }>).map((item) => item.segment.id)).toEqual([1]);
    expect(second.nextOffset).toBe(2);
    const third = lib.reviewMaterials({ jobId: job.id, kind: 'ranges', offset: 2, limit: 20, maxChars: 32000 });
    expect((third.items as Array<{ segment: { id: number } }>).map((item) => item.segment.id)).toEqual([2]);
    expect(third.nextOffset).toBeNull();
    expect(third.coverage.rangesOffered).toBe(3);
    expect(lib.finishReview({ ...article(job.id), episodeIds: [], evidence: [{ segmentId: 0, quote: marker(0) }] }).review.version).toBe(1);
  });
  it('leaves an oversized record unread and succeeds after raising maxChars on the same job', () => {
    importBook('超大单条恢复', `# ${'章'.repeat(200)}\n${'鱼'.repeat(1200)}`);
    for (;;) { const task = lib.readNext(); if (task.complete) break; lib.finish({ ...task, understanding: '看'.repeat(600) }); }
    const job = begin('recover');
    expect(() => lib.reviewMaterials({ jobId: job.id, kind: 'ranges', offset: 0, maxChars: 2000 })).toThrow(/single ranges record is \d+ characters, over maxChars=2000/);
    expect(lib.reviews().jobs.find((entry) => entry.id === job.id)?.rangesSeen).toBe(0);
    let next: number | null = 0;
    while (next !== null) {
      const page = lib.reviewMaterials({ jobId: job.id, kind: 'ranges', offset: next, maxChars: 4000 });
      expect(page.page.chars).toBeLessThanOrEqual(4000);
      next = page.nextOffset;
    }
    const coverage = lib.reviewMaterials({ jobId: job.id, kind: 'ranges', offset: 0, maxChars: 4000 }).coverage;
    expect(coverage.rangesOffered).toBe(coverage.totalRanges);
    expect(lib.finishReview({ ...article(job.id), episodeIds: [], evidence: [{ segmentId: 0, quote: `# ${'章'.repeat(20)}` }] }).review.version).toBe(1);
  });
  it('returns an empty terminal page at offset=total and rejects offset beyond total', () => {
    importBook('终止页', segmentedText(3));
    readSegments(3);
    const job = begin('terminal');
    const end = lib.reviewMaterials({ jobId: job.id, kind: 'ranges', offset: 3, limit: 20, maxChars: 32000 });
    expect(end.items).toEqual([]);
    expect(end.nextOffset).toBeNull();
    expect(end.page.count).toBe(0);
    expect(() => lib.reviewMaterials({ jobId: job.id, kind: 'ranges', offset: 4 })).toThrow(/offset out of range/);
  });
  it('pages 25 ranges and 25 episodes in order without loss, then requires both kinds to finish', () => {
    importBook('多页足迹', segmentedText(25));
    readSegments(25, true);
    const job = begin('ordered-episodes');
    const episodes = walk(job.id, 'episodes', { limit: 10 });
    expect(episodes.map((page) => page.count)).toEqual([10, 10, 5]);
    expect(episodes.map((page) => page.nextOffset)).toEqual([10, 20, null]);
    const episodeItems = episodes.flatMap((page) => page.items);
    expect(episodeItems).toHaveLength(25);
    expect(new Set(episodeItems.map((item) => item.id)).size).toBe(25);
    expect(episodes.at(-1)?.complete).toBe(false);
    const articleForBook = { ...article(job.id), episodeIds: [episodeItems[0]!.id!], evidence: [{ segmentId: 0, quote: marker(0) }] };
    expect(() => lib.finishReview(articleForBook)).toThrow(/Request all ranges and episode material pages/);
    const ranges = walk(job.id, 'ranges', { limit: 10 });
    expect(ranges.map((page) => page.count)).toEqual([10, 10, 5]);
    const rangeIds = ranges.flatMap((page) => page.items.map((item) => item.segment!.id));
    expect(rangeIds).toHaveLength(25);
    expect(new Set(rangeIds).size).toBe(25);
    expect(ranges.at(-1)?.complete).toBe(true);
    console.log(JSON.stringify({ r11MultiPage: { ranges: ranges.map((page) => page.count), episodes: episodes.map((page) => page.count),
      rangeChars: ranges.map((page) => page.chars), episodeChars: episodes.map((page) => page.chars) } }));
    expect(lib.finishReview(articleForBook).review.version).toBe(1);
  });
  it('keeps complete coverage when multi-page ranges and episodes are read out of order', () => {
    importBook('乱序双材料', segmentedText(25));
    readSegments(25, true);
    const first = begin('ordered-first');
    walk(first.id, 'ranges', { limit: 20 });
    walk(first.id, 'episodes', { limit: 20 });
    const episodeId = (lib.reviewMaterials({ jobId: first.id, kind: 'episodes', offset: 0, limit: 20 }).items as Array<{ id: string }>)[0]!.id;
    expect(lib.finishReview({ ...article(first.id), episodeIds: [episodeId], evidence: [{ segmentId: 0, quote: marker(0) }] }).review.version).toBe(1);

    const job = begin('unordered-second');
    for (const offset of [20, 0, 10]) lib.reviewMaterials({ jobId: job.id, kind: 'episodes', offset, limit: 10 });
    expect(lib.reviewMaterials({ jobId: job.id, kind: 'episodes', offset: 0, limit: 10 }).coverage.episodesOffered).toBe(25);
    for (const offset of [20, 0, 10]) lib.reviewMaterials({ jobId: job.id, kind: 'ranges', offset, limit: 10 });
    const last = lib.reviewMaterials({ jobId: job.id, kind: 'ranges', offset: 0, limit: 10 });
    expect(last.coverage).toMatchObject({ rangesOffered: 25, episodesOffered: 25 });
    expect(last.materialsComplete).toBe(true);
    expect(lib.finishReview({ ...article(job.id), episodeIds: [episodeId], evidence: [{ segmentId: 0, quote: marker(0) }] }).review.version).toBe(2);
  });
  it('keeps limit=3 and maxChars=20000 defaults for callers that pass neither', () => {
    importBook('默认值', segmentedText(10));
    readSegments(10);
    const job = begin('defaults');
    const page = lib.reviewMaterials({ jobId: job.id, kind: 'ranges' });
    expect(page.page).toMatchObject({ limit: 3, maxChars: 20000, count: 3 });
    expect(page.items).toHaveLength(3);
    expect(page.nextOffset).toBe(3);
    const legacy = lib.reviewMaterials({ jobId: job.id, kind: 'ranges', offset: 3, limit: 5 });
    expect(legacy.page.maxChars).toBe(20000);
    expect(legacy.items).toHaveLength(5);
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
