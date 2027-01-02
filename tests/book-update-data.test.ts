import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Library } from '../src/library.ts';
import { buildBook, digest } from '../src/books.ts';
import { planAppend } from '../src/book-update-match.ts';
import { catalogHash } from '../src/biquge.ts';
import { trimAppliedUpdates, liveUndoTargets, MAX_APPLIED_UPDATES, MAX_LIVE_LEDGER_RECORDS, type AppliedUpdateRecord } from '../src/book-update-storage.ts';
import type { ChapterLink, SourceCatalog } from '../src/source-types.ts';

let dir: string;
let now: number;
let stores: Library[];
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'bookfish-update-')); now = 1_700_000_000_000; stores = []; });
afterEach(() => { for (const store of stores) { try { store.close(); } catch { /* closed */ } } rmSync(dir, { recursive: true, force: true }); });
function open(dataDir = dir, extra: Record<string, unknown> = {}) {
  const store = new Library({ dataDir, now: () => now, ...extra } as ConstructorParameters<typeof Library>[0]);
  stores.push(store); store.open(); return store;
}

function chapterBody(seed: string, len = 300): string {
  let out = '';
  let i = 0;
  let sn = 0;
  for (const ch of seed) sn = (sn * 131 + ch.codePointAt(0)!) % 100003;
  while (out.length < len) {
    out += `${seed}第${i}段：${String.fromCharCode(0x4e00 + ((i * 31 + sn * 97) % 0x5000))}${String.fromCharCode(0x4e00 + ((i * 37 + sn * 53) % 0x5000))}${String.fromCharCode(0x4e00 + ((i * 41 + sn * 29) % 0x5000))}，事态发展出人意料。`;
    i += 1;
  }
  return out.slice(0, len);
}

function bookText(from: number, to: number): string {
  const out: string[] = [];
  for (let n = from; n <= to; n += 1) out.push(`第${n}章 章节${n}\n\n${chapterBody(`第${n}章`)}`);
  return out.join('\n\n');
}

function importBook(lib: Library, text: string, title = '合成更新书') {
  const book = lib.import({ filename: 'sample.md', title, author: '测试', base64: Buffer.from(text).toString('base64') }).book;
  lib.select(book.key);
  return book;
}

function finishAll(lib: Library) {
  for (let guard = 0; guard < 200; guard += 1) {
    const status = lib.status().current!;
    if (status.confirmedSegments >= status.totalSegments) break;
    const task = lib.readNext();
    if (task.complete) break;
    lib.finish({ taskId: task.taskId, bookKey: task.bookKey, segmentId: task.segmentId, understanding: '合成推进' });
  }
}

function previewAndConfirm(lib: Library, bookKey: string, text: string, options: Record<string, unknown> = {}) {
  const preview = lib.previewUpdate({ bookKey, text, options });
  // Explicit user confirmation accompanies every helper confirm; missing/false
  // confirmation is exercised separately in the confirmation-required tests.
  return { preview, result: lib.confirmUpdate({ previewId: preview.previewId, planHash: preview.planHash, bookKey, confirmed: true }) };
}

describe('local book update: preview, confirm, restart, undo', () => {
  it('appends to a finished local book, keeps identity/old segments/progress, and survives restart', () => {
    const lib = open();
    const book = importBook(lib, bookText(1, 2));
    finishAll(lib);
    const before = lib.status().current!;
    expect(before.complete).toBe(true);
    const oldSegments = Array.from({ length: before.totalSegments }, (_, i) => lib.reread(book.key, i).segment);
    const oldKey = before.key, oldId = before.id, oldRevision = before.revision;
    const oldConfirmed = before.confirmedSegments;
    const preview = lib.previewUpdate({ bookKey: book.key, text: bookText(3, 5) });
    expect(preview.preview.decision).toBe('append');
    expect(preview.preview.existingLastChapter?.title).toBe('第2章 章节2');
    expect(preview.preview.firstNewChapter?.title).toBe('第3章 章节3');
    expect(preview.preview.lastNewChapter?.title).toBe('第5章 章节5');
    expect(preview.preview.newChapterCount).toBe(3);
    const result = lib.confirmUpdate({ previewId: preview.previewId, planHash: preview.planHash, bookKey: book.key });
    expect(result.duplicate).toBe(false);
    expect(result.appendedChapters).toBe(3);
    expect(result.firstSegment).toBe(before.totalSegments);
    const after = lib.status().current!;
    expect(after.key).toBe(oldKey); expect(after.id).toBe(oldId); expect(after.revision).toBe(oldRevision);
    expect(after.totalSegments).toBeGreaterThan(before.totalSegments);
    expect(after.confirmedSegments).toBe(oldConfirmed);
    expect(after.complete).toBe(false);
    for (const segment of oldSegments) expect(lib.reread(book.key, segment.id).segment).toEqual(segment);
    const task = lib.readNext();
    if (task.complete) throw new Error('expected appended range');
    expect(task.segmentId).toBe(before.totalSegments);
    expect(task.segment.chapter).toBe('第3章 章节3');
    lib.close();
    const again = open();
    expect(again.status().current!.key).toBe(oldKey);
    expect(again.status().current!.totalSegments).toBe(after.totalSegments);
    expect(again.status().current!.confirmedSegments).toBe(oldConfirmed);
    for (const segment of oldSegments) expect(again.reread(book.key, segment.id).segment).toEqual(segment);
  });

  it('reverts an unread append on undo and refuses undo after reading begins', () => {
    const lib = open();
    const book = importBook(lib, bookText(1, 2));
    finishAll(lib);
    const before = lib.status().current!;
    const oldSegments = Array.from({ length: before.totalSegments }, (_, i) => lib.reread(book.key, i).segment);
    const { result } = previewAndConfirm(lib, book.key, bookText(3, 4));
    expect(result.duplicate).toBe(false);
    const undo = lib.undoUpdate({ bookKey: book.key, updateId: result.updateId });
    expect(undo.duplicate).toBe(false);
    const restored = lib.status().current!;
    expect(restored.totalSegments).toBe(before.totalSegments);
    expect(restored.complete).toBe(true);
    for (const segment of oldSegments) expect(lib.reread(book.key, segment.id).segment).toEqual(segment);
    expect(lib.undoUpdate({ bookKey: book.key, updateId: result.updateId }).duplicate).toBe(true);
    const second = previewAndConfirm(lib, book.key, bookText(3, 4));
    expect(second.result.duplicate).toBe(false);
    const task = lib.readNext();
    lib.finish({ taskId: task.taskId, bookKey: task.bookKey, segmentId: task.segmentId, understanding: '读过新增正文' });
    expect(() => lib.undoUpdate({ bookKey: book.key, updateId: second.result.updateId })).toThrow(/read|cannot be undone/i);
    lib.close();
    const again = open();
    expect(again.status().current!.confirmedSegments).toBe(before.totalSegments + 1);
    expect(() => again.undoUpdate({ bookKey: book.key, updateId: second.result.updateId })).toThrow();
  });

  it('supports three consecutive appends with no duplicate or lost chapter and keeps memory/progress', () => {
    const lib = open();
    const book = importBook(lib, bookText(1, 2));
    finishAll(lib);
    const old = lib.status().current!;
    const titles = (p: ReturnType<Library['previewUpdate']>) => p.preview.newChapters.map((c) => c.title);
    const r1 = previewAndConfirm(lib, book.key, bookText(3, 4));
    expect(titles(r1.preview)).toEqual(['第3章 章节3', '第4章 章节4']);
    finishAll(lib);
    expect(lib.status().current!.complete).toBe(true);
    const r2 = previewAndConfirm(lib, book.key, bookText(5, 6));
    expect(titles(r2.preview)).toEqual(['第5章 章节5', '第6章 章节6']);
    finishAll(lib);
    const r3 = previewAndConfirm(lib, book.key, bookText(7, 8));
    expect(titles(r3.preview)).toEqual(['第7章 章节7', '第8章 章节8']);
    const confirmedAfterAppend = lib.status().current!.confirmedSegments;
    const all = lib.chapters(book.key);
    expect(all.total).toBe(8);
    expect(all.items.map((c) => c.title)).toEqual(Array.from({ length: 8 }, (_, i) => `第${i + 1}章 章节${i + 1}`));
    lib.close();
    const again = open();
    expect(again.chapters(book.key).total).toBe(8);
    expect(again.status().current!.confirmedSegments).toBe(confirmedAfterAppend);
    expect(again.status().current!.complete).toBe(false);
    finishAll(again);
    expect(again.status().current!.complete).toBe(true);
    const duplicate = again.previewUpdate({ bookKey: book.key, text: bookText(7, 8) });
    expect(duplicate.preview.decision).toBe('nothing_new');
    expect(old.key).toBe(again.status().current!.key);
  });
});

describe('stale and concurrent submissions', () => {
  it('is idempotent for a duplicated confirm and rejects mismatched plan/tampered previews', () => {
    const lib = open();
    const book = importBook(lib, bookText(1, 2));
    finishAll(lib);
    const preview = lib.previewUpdate({ bookKey: book.key, text: bookText(3, 4) });
    const first = lib.confirmUpdate({ previewId: preview.previewId, planHash: preview.planHash, bookKey: book.key });
    const total = lib.status().current!.totalSegments;
    const duplicate = lib.confirmUpdate({ previewId: preview.previewId, planHash: preview.planHash, bookKey: book.key });
    expect(duplicate.duplicate).toBe(true);
    expect(duplicate.updateId).toBe(first.updateId);
    expect(lib.status().current!.totalSegments).toBe(total);
    expect(() => lib.confirmUpdate({ previewId: preview.previewId, planHash: 'a'.repeat(64), bookKey: book.key })).toThrow();
    const p2 = lib.previewUpdate({ bookKey: book.key, text: bookText(5, 5) });
    expect(() => lib.confirmUpdate({ previewId: p2.previewId, planHash: 'b'.repeat(64), bookKey: book.key })).toThrow(/match/i);
  });

  it('rejects an expired preview', () => {
    const lib = open();
    const book = importBook(lib, bookText(1, 2));
    finishAll(lib);
    const before = lib.status().current!.totalSegments;
    const preview = lib.previewUpdate({ bookKey: book.key, text: bookText(3, 4) });
    now += 11 * 60 * 1000;
    expect(() => lib.confirmUpdate({ previewId: preview.previewId, planHash: preview.planHash, bookKey: book.key })).toThrow(/expired/i);
    expect(lib.status().current!.totalSegments).toBe(before);
    expect(lib.pendingUpdate(book.key)).toBeUndefined();
  });

  it('rejects a preview made stale by another library change', () => {
    const lib = open();
    const book = importBook(lib, bookText(1, 2));
    finishAll(lib);
    const before = lib.status().current!.totalSegments;
    const preview = lib.previewUpdate({ bookKey: book.key, text: bookText(3, 4) });
    lib.cancelPending(); // bumps generation
    expect(() => lib.confirmUpdate({ previewId: preview.previewId, planHash: preview.planHash, bookKey: book.key })).toThrow(/stale/i);
    expect(lib.status().current!.totalSegments).toBe(before);
  });

  it('blocks on a seam conflict and never silently overwrites', () => {
    const lib = open();
    const book = importBook(lib, bookText(1, 2));
    finishAll(lib);
    const before = lib.status().current!.totalSegments;
    const conflict = lib.previewUpdate({ bookKey: book.key, text: `第2章 章节2\n\n${chapterBody('完全不同的正文')}` });
    expect(conflict.preview.decision).toBe('blocked');
    expect(conflict.preview.reasons).toContain('seam_conflict');
    expect(() => lib.confirmUpdate({ previewId: conflict.previewId, planHash: conflict.planHash, bookKey: book.key })).toThrow(/blocked/i);
    expect(lib.status().current!.totalSegments).toBe(before);
  });

  it('leaves the book untouched when the metadata commit fails, then succeeds on retry', () => {
    let fail = false;
    const lib = open(dir, { beforeMetadataCommit: () => { if (fail) { fail = false; throw new Error('injected metadata failure'); } } });
    const book = importBook(lib, bookText(1, 2));
    finishAll(lib);
    const before = lib.status().current!;
    const preview = lib.previewUpdate({ bookKey: book.key, text: bookText(3, 4) });
    fail = true;
    expect(() => lib.confirmUpdate({ previewId: preview.previewId, planHash: preview.planHash, bookKey: book.key })).toThrow('injected metadata failure');
    expect(lib.status().current!.totalSegments).toBe(before.totalSegments);
    expect(lib.status().current!.complete).toBe(true);
    expect(lib.bookUpdates(book.key)).toEqual([]);
    const result = lib.confirmUpdate({ previewId: preview.previewId, planHash: preview.planHash, bookKey: book.key });
    expect(result.duplicate).toBe(false);
    const committedTotal = lib.status().current!.totalSegments;
    expect(committedTotal).toBeGreaterThan(before.totalSegments);
    lib.close();
    const again = open();
    expect(again.status().current!.totalSegments).toBe(committedTotal);
  });
});

describe('downloaded book update: local append preserves provenance', () => {
  function catalogOf(count: number): SourceCatalog {
    const chapters: ChapterLink[] = Array.from({ length: count }, (_, i) => ({ title: `第${i + 1}章`, url: `https://www.02345.cc/update-test/${i + 1}/` }));
    const catalog: SourceCatalog = { adapter: 'biquge-02345-v1', bookUrl: 'https://www.02345.cc/update-test/', title: '合成下载书', author: '测试作者',
      declaredTotal: count, chapters, publicationStatus: 'finished', complete: true, pageCount: 1, fetchedAt: new Date().toISOString(), hash: '' };
    catalog.hash = catalogHash(catalog);
    return catalog;
  }
  function cached(catalog: SourceCatalog, index: number) {
    const text = `第${index + 1}章正文。`.repeat(30);
    return { index, text, hash: digest(text), fetchedAt: new Date().toISOString(), pages: [{ url: catalog.chapters[index]!.url, hash: digest(`page-${index}`) }] };
  }
  it('appends local text without touching the downloaded catalog or cache and keeps identity across restart/undo', () => {
    const lib = open();
    const catalog = catalogOf(4);
    const imported = lib.importCatalog(catalog, lib.generation(), cached(catalog, 0));
    const key = imported.book.key;
    lib.select(key);
    lib.cacheChapter(key, lib.generation(), cached(catalog, 1));
    finishAll(lib);
    const before = lib.status().current!;
    expect(before.source?.cachedChapters).toBe(2);
    expect(before.source?.totalChapters).toBe(4);
    expect(before.complete).toBe(false);
    const storedBefore = JSON.stringify((lib.list().find((b) => b.key === key) as unknown as { source: unknown }).source);
    const oldEntry = lib.list().find((b) => b.key === key)!;
    const beforeSegments = before.totalSegments;
    const oldSegments = Array.from({ length: beforeSegments }, (_, i) => lib.reread(key, i).segment);
    // Local file update text (chapters 3..4 exist in catalog, but this is a
    // local file, not downloaded source): must not be recorded as download.
    const preview = lib.previewUpdate({ bookKey: key, text: `第3章\n\n${chapterBody('第3章')}\n\n第4章\n\n${chapterBody('第4章')}` });
    expect(preview.preview.decision).toBe('append');
    const result = lib.confirmUpdate({ previewId: preview.previewId, planHash: preview.planHash, bookKey: key });
    expect(result.appendedChapters).toBe(2);
    const after = lib.list().find((b) => b.key === key)!;
    expect(after.key).toBe(oldEntry.key);
    expect(after.revision).toBe(oldEntry.revision);
    expect(after.totalSegments).toBeGreaterThan(beforeSegments);
    expect(after.source?.cachedChapters).toBe(2);
    expect(after.source?.totalChapters).toBe(4);
    expect(after.source?.catalogHash).toBe(oldEntry.source?.catalogHash);
    for (const segment of oldSegments) expect(lib.reread(key, segment.id).segment).toEqual(segment);
    // Restart validates the locally appended downloaded book with unknown source unchanged.
    lib.close();
    const again = open();
    expect(again.status().current!.key).toBe(oldEntry.key);
    expect(again.status().current!.totalSegments).toBe(after.totalSegments);
    expect(again.status().current!.source?.cachedChapters).toBe(2);
    expect(JSON.stringify((again.list().find((b) => b.key === key) as unknown as { source: unknown }).source)).toBe(storedBefore);
    // Undo (unread) restores exactly.
    expect(again.undoUpdate({ bookKey: key, updateId: result.updateId }).duplicate).toBe(false);
    expect(again.status().current!.totalSegments).toBe(beforeSegments);
    expect(again.status().current!.source?.cachedChapters).toBe(2);
    expect(JSON.stringify((again.list().find((b) => b.key === key) as unknown as { source: unknown }).source)).toBe(storedBefore);
  });

  it('supports three consecutive downloaded-book appends then undo each with restarts, keeping identity', () => {
    const lib = open();
    const catalog = catalogOf(2);
    const imported = lib.importCatalog(catalog, lib.generation(), cached(catalog, 0));
    const key = imported.book.key;
    lib.select(key);
    lib.cacheChapter(key, lib.generation(), cached(catalog, 1));
    finishAll(lib);
    const base = lib.status().current!;
    expect(base.complete).toBe(true);
    const oldSegments = Array.from({ length: base.totalSegments }, (_, i) => lib.reread(key, i).segment);
    const r1 = previewAndConfirm(lib, key, `第3章\n\n${chapterBody('第3章')}`);
    const r2 = previewAndConfirm(lib, key, `第4章\n\n${chapterBody('第4章')}`);
    const r3 = previewAndConfirm(lib, key, `第5章\n\n${chapterBody('第5章')}`);
    expect([r1.result.appendedChapters, r2.result.appendedChapters, r3.result.appendedChapters]).toEqual([1, 1, 1]);
    expect(lib.status().current!.key).toBe(base.key);
    expect(lib.status().current!.revision).toBe(base.revision);
    expect(lib.status().current!.source?.cachedChapters).toBe(2);
    lib.close();
    // Undo newest, restart between each, until back to base.
    let cur = open();
    expect(cur.undoUpdate({ bookKey: key, updateId: r3.result.updateId }).duplicate).toBe(false);
    expect(cur.status().current!.key).toBe(base.key);
    cur.close();
    cur = open();
    expect(cur.undoUpdate({ bookKey: key, updateId: r2.result.updateId }).duplicate).toBe(false);
    expect(cur.status().current!.key).toBe(base.key);
    cur.close();
    cur = open();
    expect(cur.undoUpdate({ bookKey: key, updateId: r1.result.updateId }).duplicate).toBe(false);
    const restored = cur.status().current!;
    expect(restored.key).toBe(base.key);
    expect(restored.revision).toBe(base.revision);
    expect(restored.totalSegments).toBe(base.totalSegments);
    expect(restored.source?.cachedChapters).toBe(2);
    expect(restored.complete).toBe(true);
    for (const s of oldSegments) expect(cur.reread(key, s.id).segment).toEqual(s);
    cur.close();
  });

  it('does not accept local parts into downloaded cache and leaves catalog bytes unchanged', () => {
    const lib = open();
    const catalog = catalogOf(3);
    const imported = lib.importCatalog(catalog, lib.generation(), cached(catalog, 0));
    const key = imported.book.key;
    lib.select(key);
    lib.cacheChapter(key, lib.generation(), cached(catalog, 1));
    finishAll(lib);
    const before = lib.list().find((b) => b.key === key) as never;
    const beforeJson = JSON.stringify((before as unknown as { source: unknown }).source);
    previewAndConfirm(lib, key, `第3章\n\n${chapterBody('第3章')}`);
    const after = lib.list().find((b) => b.key === key) as never;
    expect(JSON.stringify((after as unknown as { source: unknown }).source)).toBe(beforeJson);
    expect(after).not.toHaveProperty('remote.cache.2');
  });
});

describe('explicit confirmation required for risky appends', () => {
  it('refuses a confirmation-required append without confirmed: true and accepts with it', () => {
    const lib = open();
    const book = importBook(lib, bookText(1, 2));
    finishAll(lib);
    const before = lib.status().current!.totalSegments;
    const preview = lib.previewUpdate({ bookKey: book.key, text: bookText(5, 6) });
    expect(preview.preview.decision).toBe('confirm');
    expect(() => lib.confirmUpdate({ previewId: preview.previewId, planHash: preview.planHash, bookKey: book.key })).toThrow(/explicit user confirmation/i);
    expect(() => lib.confirmUpdate({ previewId: preview.previewId, planHash: preview.planHash, bookKey: book.key, confirmed: false })).toThrow(/explicit user confirmation/i);
    expect(lib.status().current!.totalSegments).toBe(before);
    const result = lib.confirmUpdate({ previewId: preview.previewId, planHash: preview.planHash, bookKey: book.key, confirmed: true });
    expect(result.appendedChapters).toBe(2);
    expect(lib.status().current!.totalSegments).toBeGreaterThan(before);
  });

  it('manual start requires confirmed: true', () => {
    const lib = open();
    const book = importBook(lib, bookText(1, 2));
    finishAll(lib);
    const preview = lib.previewUpdate({ bookKey: book.key, text: bookText(3, 4), options: { manualStart: { chapterIndex: 0 } } });
    expect(preview.preview.decision).toBe('confirm');
    expect(() => lib.confirmUpdate({ previewId: preview.previewId, planHash: preview.planHash, bookKey: book.key })).toThrow(/explicit user confirmation/i);
    const result = lib.confirmUpdate({ previewId: preview.previewId, planHash: preview.planHash, bookKey: book.key, confirmed: true });
    expect(result.appendedChapters).toBe(2);
  });
});

describe('small local book undo keeps hashes exact across restart', () => {
  it('restores the original identity/hashes for a small book, survives restart, and allows re-append', () => {
    const lib = open();
    const book = importBook(lib, bookText(1, 2));
    finishAll(lib);
    const before = lib.status().current!;
    const oldKey = before.key, oldRevision = before.revision;
    const oldSegments = Array.from({ length: before.totalSegments }, (_, i) => lib.reread(book.key, i).segment);
    const { result } = previewAndConfirm(lib, book.key, bookText(3, 4));
    expect(lib.undoUpdate({ bookKey: book.key, updateId: result.updateId }).duplicate).toBe(false);
    lib.close();
    const again = open();
    const restored = again.status().current!;
    expect(restored.key).toBe(oldKey);
    expect(restored.revision).toBe(oldRevision);
    expect(restored.totalSegments).toBe(before.totalSegments);
    for (const segment of oldSegments) expect(again.reread(book.key, segment.id).segment).toEqual(segment);
    const second = previewAndConfirm(again, book.key, bookText(5, 5));
    expect(second.result.duplicate).toBe(false);
    again.close();
    const third = open();
    expect(third.status().current!.key).toBe(oldKey);
    expect(third.status().current!.totalSegments).toBeGreaterThan(before.totalSegments);
    expect(third.chapters(book.key).items.map((c) => c.title)).toContain('第5章 章节5');
  });

  it('keeps the previous blob retained across undo -> re-append -> restart', () => {
    const lib = open();
    const book = importBook(lib, bookText(1, 2));
    finishAll(lib);
    const before = lib.status().current!.totalSegments;
    const { result: r1 } = previewAndConfirm(lib, book.key, bookText(3, 3));
    lib.undoUpdate({ bookKey: book.key, updateId: r1.updateId });
    const { result: r2 } = previewAndConfirm(lib, book.key, bookText(4, 4));
    lib.close();
    const again = open();
    expect(again.status().current!.totalSegments).toBeGreaterThan(before);
    expect(again.undoUpdate({ bookKey: book.key, updateId: r2.updateId }).duplicate).toBe(false);
    expect(again.status().current!.totalSegments).toBe(before);
    again.close();
    const third = open();
    expect(third.status().current!.totalSegments).toBe(before);
  });
});

describe('applied update ledger capacity boundary', () => {
  function rec(n: number, bookKey: string, over: Partial<AppliedUpdateRecord> = {}): AppliedUpdateRecord {
    return {
      id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
      sequence: n, appliedAt: 1_700_000_000_000 + n * 1000, previewId: `p-${n}`, planHash: 'a'.repeat(64),
      bookKey, bookRevision: 'r', appendStartSegment: 1, appendEndSegment: 2,
      previousTotalChars: 10, appendedTextLength: 5, appendedHash: 'b'.repeat(64),
      addedChapterTitles: ['第1章'], addedChapterCount: 1, addedChars: 5, undoable: true,
      previousBlobId: String(n).padStart(64, '0'), blobId: String(n + 1).padStart(64, '0'),
      ...over,
    };
  }
  it('trim keeps every live undo target intact (never demotes or drops it) and only evicts dead history', () => {
    const live: AppliedUpdateRecord[] = [];
    const dead: AppliedUpdateRecord[] = [];
    for (let b = 0; b < 105; b += 1) live.push(rec(b + 1, `book-${b}`));
    for (let i = 1; i <= 130; i += 1) dead.push(rec(1000 + i, `old-${i}`, { undoable: false, undoneAt: 1_700_000_000_000 + i }));
    const trimmed = trimAppliedUpdates([...dead, ...live]);
    const liveTargets = liveUndoTargets(trimmed);
    expect(liveTargets.size).toBe(105); // all live targets still undoable
    for (const r of live) {
      expect(trimmed).toContain(r);
      expect(r.undoable).toBe(true);
    }
    // Only already-dead records were evicted; within budget for evictable history.
    const evictable = trimmed.filter((r) => !liveTargets.has(r));
    expect(evictable.length).toBeLessThanOrEqual(MAX_APPLIED_UPDATES);
    expect(evictable.every((r) => r.undoneAt !== undefined)).toBe(true);
  });
  it('protects all not-yet-undone records (sequential undo) and only evicts already-undone history', () => {
    const records: AppliedUpdateRecord[] = [];
    // 50 not-undone appends on one book: each stays undoable in sequence.
    for (let i = 1; i <= 50; i += 1) records.push(rec(i, 'same-book'));
    // Many already-undone records: pure history, trimmed to the budget.
    for (let i = 51; i <= 250; i += 1) records.push(rec(i, 'book-x', { undoable: false, undoneAt: 1_700_000_000_000 + i }));
    const trimmed = trimAppliedUpdates(records);
    const targets = liveUndoTargets(trimmed);
    expect(targets.size).toBe(50);
    for (let i = 1; i <= 50; i += 1) expect(trimmed.some((r) => r.bookKey === 'same-book' && r.sequence === i && r.undoable)).toBe(true);
    expect(trimmed.filter((r) => !targets.has(r)).length).toBeLessThanOrEqual(MAX_APPLIED_UPDATES);
    expect(trimmed.filter((r) => !targets.has(r)).every((r) => r.undoneAt !== undefined)).toBe(true);
  });
  it('does not evict older not-yet-undone records while within budget, and evicts oldest dead first beyond budget', () => {
    const records: AppliedUpdateRecord[] = [];
    for (let b = 0; b < 3; b += 1) records.push(rec(b + 1, `book-${b}`)); // 3 live targets
    for (let i = 0; i < 120; i += 1) records.push(rec(100 + i, 'done', { undoneAt: 1_700_000_001_000 + i }));
    const trimmed = trimAppliedUpdates(records);
    const targets = liveUndoTargets(trimmed);
    expect(targets.size).toBe(3);
    for (let b = 0; b < 3; b += 1) expect(trimmed.some((r) => r.bookKey === `book-${b}` && r.undoable)).toBe(true);
    expect(trimmed.length).toBeLessThanOrEqual(MAX_APPLIED_UPDATES + 3);
  });

  it('a ledger over budget with many books still reopens after restart and undo works on a live target', () => {
    const lib = open();
    const book = importBook(lib, bookText(1, 2));
    finishAll(lib);
    for (let n = 3; n <= 106; n += 1) {
      const p = lib.previewUpdate({ bookKey: book.key, text: `第${n}章 章节${n}\n\n${chapterBody(`第${n}章`, 60)}` });
      expect(p.preview.decision).toBe('append');
      const r = lib.confirmUpdate({ previewId: p.previewId, planHash: p.planHash, bookKey: book.key });
      expect(r.duplicate).toBe(false);
    }
    expect(lib.bookUpdates(book.key).some((r) => r.sequence === 104)).toBe(true);
    lib.close();
    const again = open();
    expect(again.chapters(book.key).total).toBe(106);
    // Newest live target is undoable after restart.
    const newest = again.bookUpdates(book.key).sort((a, b) => b.sequence - a.sequence)[0]!;
    expect(again.undoUpdate({ bookKey: book.key, updateId: newest.id }).duplicate).toBe(false);
    again.close();
    expect(open().chapters(book.key).total).toBe(105);
  });
});

describe('legacy snapshot compatibility', () => {
  it('opens a saved snapshot without bookUpdates and writes the field back', () => {
    const lib = open();
    const book = importBook(lib, bookText(1, 2));
    finishAll(lib);
    lib.close();
    const file = join(dir, 'bookfish', 'library.json');
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    delete raw.bookUpdates;
    writeFileSync(file, JSON.stringify(raw));
    const again = open();
    expect(again.status().current!.key).toBe(book.key);
    expect(again.list()).toHaveLength(1);
    expect(again.bookUpdates()).toEqual([]);
    const preview = again.previewUpdate({ bookKey: book.key, text: bookText(3, 3) });
    const result = again.confirmUpdate({ previewId: preview.previewId, planHash: preview.planHash, bookKey: book.key });
    expect(result.appendedChapters).toBe(1);
    expect(JSON.parse(readFileSync(file, 'utf8')).bookUpdates.applied).toHaveLength(1);
  });
});

describe('update ledger maintenance across append, undo, reading and restart', () => {
  function syntheticRecord(n: number, bookKey: string, bookRevision: string, over: Partial<AppliedUpdateRecord> = {}): AppliedUpdateRecord {
    return {
      id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
      sequence: n, appliedAt: 1_700_000_000_000 + n * 1000, previewId: `p-${n}`, planHash: 'a'.repeat(64),
      bookKey, bookRevision, appendStartSegment: 1, appendEndSegment: 2,
      previousTotalChars: 10, appendedTextLength: 5, appendedHash: 'b'.repeat(64),
      addedChapterTitles: ['第3章'], addedChapterCount: 1, addedChars: 5, undoable: false,
      undoneAt: 1_700_000_000_500 + n * 1000,
      ...over,
    };
  }
  /** Inject synthetic ledger records into the persisted snapshot for a book. */
  function injectLedger(records: AppliedUpdateRecord[]): void {
    const file = join(dir, 'bookfish', 'library.json');
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    raw.bookUpdates = { applied: records };
    writeFileSync(file, JSON.stringify(raw));
  }
  it('stays reopenable after 100 undone records are followed by one more append and undo', () => {
    const lib = open();
    const book = importBook(lib, bookText(1, 2));
    finishAll(lib);
    const revision = lib.status().current!.revision;
    const baseSegments = lib.status().current!.totalSegments;
    const key = book.key;
    lib.close();
    // Ledger already carries the maximum evictable history (100 undone records).
    injectLedger(Array.from({ length: 100 }, (_, i) => syntheticRecord(i + 1, key, revision)));
    const reopened = open();
    expect(reopened.bookUpdates(key)).toHaveLength(100);
    const preview = reopened.previewUpdate({ bookKey: key, text: bookText(3, 3) });
    const result = reopened.confirmUpdate({ previewId: preview.previewId, planHash: preview.planHash, bookKey: key });
    expect(result.appendedChapters).toBe(1);
    expect(reopened.bookUpdates(key)).toHaveLength(101); // 100 history + 1 live undo target
    // Undo produces a 101st history record; the ledger must be trimmed back to
    // the evictable budget so the committed snapshot still validates.
    expect(reopened.undoUpdate({ bookKey: key, updateId: result.updateId }).duplicate).toBe(false);
    expect(reopened.bookUpdates(key)).toHaveLength(100);
    reopened.close();
    const again = open();
    expect(again.bookUpdates(key)).toHaveLength(100);
    expect(again.status().current!.totalSegments).toBe(baseSegments);
    // Another append/undo cycle still succeeds after restart.
    const p2 = again.previewUpdate({ bookKey: key, text: bookText(3, 3) });
    const r2 = again.confirmUpdate({ previewId: p2.previewId, planHash: p2.planHash, bookKey: key });
    expect(again.undoUpdate({ bookKey: key, updateId: r2.updateId }).duplicate).toBe(false);
    again.close();
    expect(open().chapters(key).total).toBe(2);
  });

  it('reading appended content locks its undo record, releases its previous blob and keeps the snapshot reopenable', () => {
    const lib = open();
    const book = importBook(lib, bookText(1, 2));
    finishAll(lib);
    const preview = lib.previewUpdate({ bookKey: book.key, text: bookText(3, 3) });
    const result = lib.confirmUpdate({ previewId: preview.previewId, planHash: preview.planHash, bookKey: book.key });
    const recordBefore = lib.bookUpdates(book.key).find((r) => r.id === result.updateId)!;
    expect(recordBefore.undoable).toBe(true);
    const previousBlob = recordBefore.previousBlobId!;
    expect(previousBlob).toBeTruthy();
    const blobFile = join(lib.dir, 'books', `${previousBlob}.json.gz`);
    expect(existsSync(blobFile)).toBe(true);
    // Confirm the appended segment as read: the append becomes permanent.
    const task = lib.readNext();
    lib.finish({ taskId: task.taskId, bookKey: task.bookKey, segmentId: task.segmentId, understanding: '已读新增' });
    const recordAfter = lib.bookUpdates(book.key).find((r) => r.id === result.updateId)!;
    expect(recordAfter.undoable).toBe(false);
    expect(recordAfter.undoneAt).toBeUndefined();
    // Its previous blob is no longer retained once the append is locked.
    expect(existsSync(blobFile)).toBe(false);
    expect(() => lib.undoUpdate({ bookKey: book.key, updateId: result.updateId })).toThrow(/cannot be undone/i);
    lib.close();
    const again = open();
    expect(again.bookUpdates(book.key).find((r) => r.id === result.updateId)?.undoable).toBe(false);
    expect(again.status().current!.confirmedSegments).toBe(again.status().current!.totalSegments);
  });

  it('rejects an append that would exceed the hard ledger cap without changing the book', () => {
    const lib = open();
    const book = importBook(lib, bookText(1, 2));
    finishAll(lib);
    const revision = lib.status().current!.revision;
    const baseSegments = lib.status().current!.totalSegments;
    const key = book.key;
    lib.close();
    // Fill the ledger with live undo records up to the hard bound.
    const records: AppliedUpdateRecord[] = [];
    const total = MAX_APPLIED_UPDATES + MAX_LIVE_LEDGER_RECORDS;
    for (let i = 0; i < total; i += 1) {
      records.push({
        id: `00000000-0000-4000-8001-${String(i).padStart(12, '0')}`,
        sequence: i + 1, appliedAt: 1_700_000_000_000 + i, previewId: `p-${i}`, planHash: 'a'.repeat(64),
        bookKey: key, bookRevision: revision, appendStartSegment: 1, appendEndSegment: 2,
        previousTotalChars: 10, appendedTextLength: 5, appendedHash: 'b'.repeat(64),
        addedChapterTitles: ['第3章'], addedChapterCount: 1, addedChars: 5, undoable: true,
      });
    }
    injectLedger(records);
    const reopened = open();
    expect(reopened.bookUpdates(key)).toHaveLength(total);
    const preview = reopened.previewUpdate({ bookKey: key, text: bookText(3, 3) });
    expect(preview.preview.decision).toBe('append');
    expect(() => reopened.confirmUpdate({ previewId: preview.previewId, planHash: preview.planHash, bookKey: key })).toThrow(/ledger is full/i);
    // The failed confirm left the book and ledger untouched; the snapshot still reopens.
    expect(reopened.status().current!.totalSegments).toBe(baseSegments);
    expect(reopened.bookUpdates(key)).toHaveLength(total);
    reopened.close();
    expect(open().status().current!.totalSegments).toBe(baseSegments);
  });
});


it('builds a corrected matcher digest for legacy indexes without rewriting stored segments', () => {
  const first = chapterBody('长章一', 5000);
  const second = chapterBody('长章二', 5000);
  const oldText = `第1章 我？晒太阳？\n\n${first}\n第一回合交手，以茯苓的劣势告终！\n\n第2章 长章二！\n\n${second}`;
  const newText = `${oldText}\n\n第3章 新章\n\n${chapterBody('新章', 300)}`;
  const lib = open();
  for (const version of [1, 2] as const) {
    const book = buildBook('legacy.txt', '旧书', '', oldText, { chapterIndexVersion: version });
    const before = book.segments.map((segment) => ({ ...segment }));
    const { digest: matcherDigest } = (lib as unknown as { updateDigest(entry: unknown): { digest: Parameters<typeof planAppend>[0] } }).updateDigest({ book, frontier: 0 });
    const plan = planAppend(matcherDigest, [{ text: newText }]);
    expect(plan.preview.decision).toBe('append');
    expect(plan.preview.newChapters.map((chapter) => chapter.title)).toEqual(['第3章 新章']);
    expect(book.segments).toEqual(before);
  }
});
