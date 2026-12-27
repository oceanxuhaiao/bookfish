import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Library } from '../src/library.ts';
import { BookfishWorld } from '../src/world.ts';
import { BOOKFISH_DEFAULTS } from '../src/config.ts';
import { FakeHost } from './helpers/fake-host.ts';

let dir: string;
let now: number;
let stores: Library[];
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'bookfish-reading-')); now = 1_700_000_000_000; stores = []; });
afterEach(() => { for (const s of stores) { try { s.close(); } catch { /* closed */ } } rmSync(dir, { recursive: true, force: true }); });

function open(extra: Record<string, unknown> = {}) {
  const store = new Library({ dataDir: dir, now: () => now, ...extra } as ConstructorParameters<typeof Library>[0]);
  stores.push(store); store.open(); return store;
}

function chapterBody(seed: string, len = 240): string {
  let out = ''; let i = 0; let sn = 0;
  for (const ch of seed) sn = (sn * 131 + ch.codePointAt(0)!) % 100003;
  while (out.length < len) {
    out += `${seed}第${i}段：${String.fromCharCode(0x4e00 + ((i * 31 + sn * 97) % 0x5000))}${String.fromCharCode(0x4e00 + ((i * 37 + sn * 53) % 0x5000))}，事态发展出人意料。`;
    i += 1;
  }
  return out.slice(0, len);
}

function bookText(from: number, to: number): string {
  const out: string[] = [];
  for (let n = from; n <= to; n += 1) out.push(`第${n}章 章节${n}\n\n${chapterBody(`第${n}章`)}`);
  return out.join('\n\n');
}

function importBook(lib: Library, text: string, title = '续读合成书') {
  const book = lib.import({ filename: 'sample.md', title, author: '测试', base64: Buffer.from(text).toString('base64') }).book;
  lib.select(book.key);
  return book;
}

function finishAll(lib: Library, onSegment?: (task: { taskId: string; bookKey: string; segmentId: number }, segment: { chapter: string; text: string }) => void) {
  for (let guard = 0; guard < 200; guard += 1) {
    const status = lib.status().current!;
    if (status.confirmedSegments >= status.totalSegments) break;
    const task = lib.readNext();
    if (task.complete) break;
    onSegment?.(task, task.segment);
    lib.finish({ taskId: task.taskId, bookKey: task.bookKey, segmentId: task.segmentId, understanding: '本段已读。' });
  }
}

function previewAndConfirm(lib: Library, bookKey: string, text: string, options: Record<string, unknown> = {}) {
  const preview = lib.previewUpdate({ bookKey, text, options });
  return { preview, result: lib.confirmUpdate({ previewId: preview.previewId, planHash: preview.planHash, bookKey, confirmed: true }) };
}

function readOne(lib: Library, understanding = '读了一段。') {
  const task = lib.readNext();
  if (task.complete) throw new Error('expected a reading range');
  lib.finish({ taskId: task.taskId, bookKey: task.bookKey, segmentId: task.segmentId, understanding });
  return task;
}

describe('reading continuity across append (B01/B02/B06/B07)', () => {
  it('a finished book continues at the first added segment; added text counts as read only after confirmation', () => {
    const lib = open();
    const book = importBook(lib, bookText(1, 2));
    finishAll(lib);
    const before = lib.status().current!;
    expect(before.complete).toBe(true);
    const beforeFrontier = before.confirmedSegments;
    const beforeChars = before.confirmedChars;

    const { preview, result } = previewAndConfirm(lib, book.key, bookText(3, 4));
    expect(preview.preview.decision).toBe('append');
    expect(result.appendedChapters).toBe(2);
    // Nothing is marked read by the append itself: frontier/chars/progress unchanged.
    const afterAppend = lib.status().current!;
    expect(afterAppend.confirmedSegments).toBe(beforeFrontier);
    expect(afterAppend.confirmedChars).toBe(beforeChars);
    expect(afterAppend.complete).toBe(false);

    const continuity = lib.readingContinuity()!;
    expect(continuity.readToEndBeforeAppend).toBe(true);
    expect(continuity.continueAtNewContent).toBe(true);
    expect(continuity.keepOriginalPosition).toBe(false);
    expect(continuity.unreadAppendedChapters).toBe(2);
    expect(continuity.unreadAppendedSegments).toBe(afterAppend.totalSegments - before.totalSegments);
    expect(continuity.next!.segmentId).toBe(before.totalSegments);
    expect(continuity.next!.chapter).toBe('第3章 章节3');
    expect(continuity.firstUnreadAppendedTitle).toBe('第3章 章节3');

    // The unread appended segment cannot be recalled as if it had been read (B07).
    expect(() => lib.reread(book.key, before.totalSegments)).toThrow(/confirmed segments may be recalled/);

    // Resume reading: the very next range is the first appended chapter, real text.
    const task = lib.readNext();
    if (task.complete) throw new Error('expected the appended range');
    expect(task.segmentId).toBe(before.totalSegments);
    expect(task.segment.chapter).toBe('第3章 章节3');
    expect(task.segment.text).toContain('第3章');

    finishAll(lib);
    expect(lib.status().current!.complete).toBe(true);
    expect(lib.readingContinuity()!.unreadAppendedChapters).toBe(0);
    expect(lib.readingContinuity()!.continueAtNewContent).toBe(false);
  });

  it('keeps an in-book position and real multi-segment in-chapter progress exact when content is appended mid-book', () => {
    const lib = open();
    const longChapter1 = `第1章 长章\n\n${chapterBody('第1章长章', 2900)}`;
    const book = importBook(lib, `${longChapter1}\n\n${bookText(2, 3)}`);
    const chapterStart2 = lib.chapters(book.key).items.find((c) => c.segment > 0)!.segment;
    expect(chapterStart2).toBeGreaterThanOrEqual(3);
    readOne(lib);
    readOne(lib);
    const before = lib.status().current!;
    expect(before.complete).toBe(false);
    expect(before.chapter).toBe('第1章 长章');
    expect(before.positionSegments).toBeGreaterThanOrEqual(2);
    expect(before.positionSegments).toBeLessThan(chapterStart2);
    expect(before.chapterProgress).toBeGreaterThan(0.1);
    expect(before.chapterProgress).toBeLessThan(0.95);

    previewAndConfirm(lib, book.key, bookText(4, 4));
    const after = lib.status().current!;
    expect(after.positionSegments).toBe(before.positionSegments);
    expect(after.chapterProgress).toBe(before.chapterProgress);
    expect(after.chapter).toBe(before.chapter);
    expect(after.confirmedChars).toBe(before.confirmedChars);
    const continuity = lib.readingContinuity()!;
    expect(continuity.keepOriginalPosition).toBe(true);
    expect(continuity.continueAtNewContent).toBe(false);
    expect(continuity.readToEndBeforeAppend).toBe(false);
    expect(continuity.next!.segmentId).toBe(before.positionSegments);
    const task = lib.readNext();
    if (task.complete) throw new Error('expected the original next range');
    expect(task.segmentId).toBe(before.positionSegments);
    expect(task.segment.chapter).toBe('第1章 长章');
  });

  it('keeps only the remaining segments of a partially read appended range unread and counts chapters exactly', () => {
    const lib = open();
    const book = importBook(lib, bookText(1, 2));
    finishAll(lib);
    const base = lib.status().current!;
    previewAndConfirm(lib, book.key, `第3章 长新增\n\n${chapterBody('第3章长新增', 2900)}\n\n${bookText(4, 4)}`);
    const chapters = lib.chapters(book.key).items;
    const ch3Start = chapters.find((c) => c.title === '第3章 长新增')!.segment;
    const ch4Start = chapters.find((c) => c.title === '第4章 章节4')!.segment;
    expect(ch3Start).toBe(base.totalSegments);
    expect(ch4Start - ch3Start).toBeGreaterThanOrEqual(3);
    const totalSegments = lib.status().current!.totalSegments;
    expect(lib.readingContinuity()!.unreadAppendedSegments).toBe(totalSegments - base.totalSegments);
    expect(lib.readingContinuity()!.unreadAppendedChapters).toBe(2);

    // Read only the first appended segment: the rest of chapter 3 and chapter 4 remain unread.
    const t = lib.readNext();
    if (t.complete) throw new Error('expected appended range');
    expect(t.segmentId).toBe(base.totalSegments);
    lib.finish({ taskId: t.taskId, bookKey: t.bookKey, segmentId: t.segmentId, understanding: '读新增首段。' });
    const partial = lib.readingContinuity()!;
    expect(partial.unreadAppendedSegments).toBe(totalSegments - (base.totalSegments + 1));
    expect(partial.unreadAppendedChapters).toBe(2);
    expect(partial.continueAtNewContent).toBe(false);
    expect(partial.keepOriginalPosition).toBe(false);
    expect(partial.readToEndBeforeAppend).toBe(true);
    expect(() => lib.reread(book.key, base.totalSegments + 1)).toThrow(/confirmed segments may be recalled/);
    expect(lib.reread(book.key, base.totalSegments).segment.text).toContain('第3章 长新增');

    // Advance to the end of chapter 3: only chapter 4 remains unread.
    const toCh4 = ch4Start - lib.status().current!.positionSegments;
    for (let i = 0; i < toCh4; i += 1) readOne(lib, '读完第3章。');
    const afterCh3 = lib.readingContinuity()!;
    expect(afterCh3.unreadAppendedSegments).toBe(totalSegments - ch4Start);
    expect(afterCh3.unreadAppendedChapters).toBe(1);
    expect(afterCh3.next!.chapter).toBe('第4章 章节4');
    // The first unread title advances to the actual chapter at the first unread segment.
    expect(afterCh3.firstUnreadAppendedTitle).toBe('第4章 章节4');
    expect(afterCh3.firstUnreadAppendedSegment).toBe(ch4Start);

    finishAll(lib);
    const done = lib.readingContinuity()!;
    expect(done.unreadAppendedSegments).toBe(0);
    expect(done.unreadAppendedChapters).toBe(0);
    expect(done.continueAtNewContent).toBe(false);
    expect(lib.status().current!.complete).toBe(true);
  });

  it('does not double count after undo + re-append and does not expose an undone-only update as awareness', () => {
    const lib = open();
    const book = importBook(lib, bookText(1, 2));
    finishAll(lib);
    const base = lib.status().current!;
    const first = previewAndConfirm(lib, book.key, bookText(3, 4));
    expect(first.result.appendedChapters).toBe(2);
    expect(lib.readingContinuity()!.unreadAppendedChapters).toBe(2);
    expect(lib.readingContinuity()!.unreadAppendedSegments).toBe(lib.status().current!.totalSegments - base.totalSegments);
    expect(lib.undoUpdate({ bookKey: book.key, updateId: first.result.updateId }).duplicate).toBe(false);
    const afterUndo = lib.readingContinuity()!;
    expect(afterUndo.unreadAppendedChapters).toBe(0);
    expect(afterUndo.unreadAppendedSegments).toBe(0);
    expect(afterUndo.hasAppendedContent).toBe(false);
    expect(afterUndo.continueAtNewContent).toBe(false);
    expect(lib.updateAwareness().books).toEqual([]);
    expect(lib.updateAwareness().selectedHasNew).toBe(false);
    expect(lib.status().current!.complete).toBe(true);
    const second = previewAndConfirm(lib, book.key, bookText(3, 4));
    const afterReappend = lib.readingContinuity()!;
    expect(afterReappend.unreadAppendedChapters).toBe(2);
    expect(afterReappend.unreadAppendedSegments).toBe(lib.status().current!.totalSegments - base.totalSegments);
    expect(afterReappend.updateIds).toEqual([second.result.updateId]);
    expect(lib.updateAwareness().books.find((row) => row.bookKey === book.key)!.unreadChapters).toBe(2);
    const expectedSegments = afterReappend.unreadAppendedSegments;
    lib.close();
    const again = open();
    const reopened = again.readingContinuity()!;
    expect(reopened.unreadAppendedChapters).toBe(2);
    expect(reopened.unreadAppendedSegments).toBe(expectedSegments);
    expect(again.undoUpdate({ bookKey: book.key, updateId: second.result.updateId }).duplicate).toBe(false);
    expect(again.updateAwareness().books).toEqual([]);
  });

  it('tracks consecutive appends with stable original-end boundaries and full accounting', () => {
    const lib = open();
    const book = importBook(lib, bookText(1, 2));
    finishAll(lib);
    const originalEnd = lib.status().current!.totalSegments;
    const r1 = previewAndConfirm(lib, book.key, bookText(3, 4));
    const after1 = lib.readingContinuity()!;
    expect(after1.continueAtNewContent).toBe(true);
    expect(after1.readToEndBeforeAppend).toBe(true);
    expect(after1.unreadAppendedChapters).toBe(2);
    expect(after1.firstUnreadAppendedSegment).toBe(originalEnd);
    expect(after1.updateIds).toEqual([r1.result.updateId]);
    const midTotal = lib.status().current!.totalSegments;
    const r2 = previewAndConfirm(lib, book.key, bookText(5, 6));
    const after2 = lib.readingContinuity()!;
    expect(after2.unreadAppendedChapters).toBe(4);
    expect(after2.unreadAppendedSegments).toBe(lib.status().current!.totalSegments - originalEnd);
    expect(after2.firstUnreadAppendedSegment).toBe(originalEnd);
    expect(after2.firstUnreadAppendedTitle).toBe('第3章 章节3');
    expect(after2.updateIds).toEqual([r1.result.updateId, r2.result.updateId]);
    expect(after2.continueAtNewContent).toBe(true);
    readOne(lib, '读首段。');
    const partial = lib.readingContinuity()!;
    expect(partial.unreadAppendedSegments).toBe(lib.status().current!.totalSegments - (originalEnd + 1));
    expect(partial.unreadAppendedChapters).toBe(3);
    expect(partial.continueAtNewContent).toBe(false);
    expect(partial.updateIds).toEqual([r1.result.updateId, r2.result.updateId]);
    for (let i = 0; i < midTotal - (originalEnd + 1); i += 1) readOne(lib, '续读。');
    const afterFirstPair = lib.readingContinuity()!;
    expect(afterFirstPair.unreadAppendedChapters).toBe(2);
    expect(afterFirstPair.unreadAppendedSegments).toBe(lib.status().current!.totalSegments - midTotal);
    expect(afterFirstPair.firstUnreadAppendedSegment).toBe(midTotal);
    expect(afterFirstPair.firstUnreadAppendedTitle).toBe('第5章 章节5');
    expect(afterFirstPair.updateIds).toEqual([r2.result.updateId]);
    expect(afterFirstPair.readToEndBeforeAppend).toBe(true);
    expect(afterFirstPair.continueAtNewContent).toBe(true);
    finishAll(lib);
    expect(lib.status().current!.complete).toBe(true);
    expect(lib.readingContinuity()!.unreadAppendedChapters).toBe(0);
    expect(lib.readingContinuity()!.hasAppendedContent).toBe(true);
    lib.close();
    const again = open();
    expect(again.status().current!.complete).toBe(true);
    expect(again.readingContinuity()!.unreadAppendedSegments).toBe(0);
    expect(again.updateAwareness().books).toEqual([]);
  });

  it('updates read-to-end state correctly when the original is finished only after an append', () => {
    const lib = open();
    const book = importBook(lib, bookText(1, 2));
    expect(lib.status().current!.complete).toBe(false);
    readOne(lib, '开头。');
    const beforeAppend = lib.status().current!;
    previewAndConfirm(lib, book.key, bookText(3, 3));
    const inside = lib.readingContinuity()!;
    expect(inside.keepOriginalPosition).toBe(true);
    expect(inside.readToEndBeforeAppend).toBe(false);
    expect(inside.continueAtNewContent).toBe(false);
    expect(inside.unreadAppendedChapters).toBe(1);
    expect(inside.next!.segmentId).toBe(beforeAppend.positionSegments);
    while (lib.status().current!.positionSegments < beforeAppend.totalSegments - 1) readOne(lib, '读原书。');
    expect(lib.readingContinuity()!.unreadAppendedSegments).toBe(lib.status().current!.totalSegments - beforeAppend.totalSegments);
    const lastOriginal = lib.readNext();
    if (lastOriginal.complete) throw new Error('expected the last original range');
    expect(lastOriginal.segmentId).toBe(beforeAppend.totalSegments - 1);
    expect(lastOriginal.segment.chapter).toBe('第2章 章节2');
    lib.finish({ taskId: lastOriginal.taskId, bookKey: lastOriginal.bookKey, segmentId: lastOriginal.segmentId, understanding: '原书读完。' });
    const atEnd = lib.readingContinuity()!;
    // Historical fact from apply time: the original was not finished when the append was applied.
    expect(atEnd.readToEndBeforeAppend).toBe(false);
    expect(atEnd.continueAtNewContent).toBe(true);
    expect(atEnd.keepOriginalPosition).toBe(false);
    expect(atEnd.unreadAppendedSegments).toBe(lib.status().current!.totalSegments - beforeAppend.totalSegments);
    expect(atEnd.unreadAppendedChapters).toBe(1);
    expect(atEnd.firstUnreadAppendedSegment).toBe(beforeAppend.totalSegments);
    expect(atEnd.firstUnreadAppendedTitle).toBe('第3章 章节3');
    expect(lib.status().current!.complete).toBe(false);
    const resumed = lib.readNext();
    if (resumed.complete) throw new Error('expected appended range');
    expect(resumed.segmentId).toBe(beforeAppend.totalSegments);
    expect(resumed.segment.chapter).toBe('第3章 章节3');
    lib.finish({ taskId: resumed.taskId, bookKey: resumed.bookKey, segmentId: resumed.segmentId, understanding: '续读新增。' });
    expect(lib.readingContinuity()!.continueAtNewContent).toBe(false);
    expect(lib.status().current!.complete).toBe(true);
  });

  it('advances the first unread appended title as reading moves through appended chapters', () => {
    const lib = open();
    const book = importBook(lib, bookText(1, 2));
    finishAll(lib);
    previewAndConfirm(lib, book.key, bookText(3, 5));
    expect(lib.readingContinuity()!.firstUnreadAppendedTitle).toBe('第3章 章节3');
    readOne(lib);
    expect(lib.readingContinuity()!.firstUnreadAppendedTitle).toBe('第4章 章节4');
    readOne(lib);
    expect(lib.readingContinuity()!.firstUnreadAppendedTitle).toBe('第5章 章节5');
    readOne(lib);
    expect(lib.readingContinuity()!.unreadAppendedChapters).toBe(0);
    expect(lib.readingContinuity()!.firstUnreadAppendedTitle).toBeUndefined();
  });

  it('continues at new content after finishing a first append and appending again at its end', () => {
    const lib = open();
    const book = importBook(lib, bookText(1, 2));
    finishAll(lib);
    previewAndConfirm(lib, book.key, bookText(3, 4));
    finishAll(lib);
    expect(lib.status().current!.complete).toBe(true);
    expect(lib.readingContinuity()!.continueAtNewContent).toBe(false);
    const second = previewAndConfirm(lib, book.key, bookText(5, 6));
    const after = lib.readingContinuity()!;
    expect(after.readToEndBeforeAppend).toBe(true);
    expect(after.continueAtNewContent).toBe(true);
    expect(after.keepOriginalPosition).toBe(false);
    expect(after.unreadAppendedChapters).toBe(2);
    expect(after.firstUnreadAppendedTitle).toBe('第5章 章节5');
    expect(after.updateIds).toEqual([second.result.updateId]);
    const t = lib.readNext();
    if (t.complete) throw new Error('expected appended range');
    expect(t.segment.chapter).toBe('第5章 章节5');
  });

  it('clears update awareness once all appended content has been read', () => {
    const lib = open();
    const book = importBook(lib, bookText(1, 2));
    finishAll(lib);
    previewAndConfirm(lib, book.key, bookText(3, 4));
    expect(lib.updateAwareness().books.some((row) => row.bookKey === book.key)).toBe(true);
    expect(lib.updateAwareness().selectedHasNew).toBe(true);
    finishAll(lib);
    const cleared = lib.updateAwareness();
    expect(cleared.books).toEqual([]);
    expect(cleared.selectedHasNew).toBe(false);
    expect(cleared.totalUnreadChapters).toBe(0);
    expect(lib.readingContinuity()!.hasAppendedContent).toBe(true);
    expect(lib.readingContinuity()!.unreadAppendedSegments).toBe(0);
    lib.close();
    const again = open();
    expect(again.updateAwareness().books).toEqual([]);
  });

  it('does not interrupt the selected in-progress book when another shelf book gets an update, and keeps its in-flight task committable', async () => {
    const world = new BookfishWorld({ cfg: { ...BOOKFISH_DEFAULTS, autonomousAcquisition: false, allowNetwork: false }, timezone: 'UTC', dataDir: join(dir, 'world') });
    const host = new FakeHost();
    await world.start(host);
    try {
      const lib = (world as unknown as { library: Library }).library;
      const selection = (world as unknown as { selection: { view: () => { updates: { books: Array<{ bookKey: string; unreadChapters: number; unreadSegments: number; continueAtNewContent: boolean; readToEndBeforeAppend: boolean }>; selectedHasNew: boolean; totalUnreadChapters: number; note: string | null } } } }).selection;
      const a = lib.import({ filename: 'a.txt', title: '甲书', author: '作者甲', base64: Buffer.from(bookText(1, 2)).toString('base64') }).book;
      lib.select(a.key);
      finishAll(lib);
      const b = lib.import({ filename: 'b.txt', title: '乙书', author: '作者乙', base64: Buffer.from(bookText(1, 2)).toString('base64') }).book;
      lib.select(b.key);
      readOne(lib, '读一段。');
      const inFlight = lib.readNext();
      if (inFlight.complete) throw new Error('expected in-flight B range');
      const bBefore = lib.status().current!;
      expect(bBefore.key).toBe(b.key);
      expect(bBefore.positionSegments).toBe(inFlight.segmentId);
      expect(lib.updateAwareness().books.some((row) => row.bookKey === a.key)).toBe(false);

      // Append to A WITHOUT switching the selected book: B stays selected and mid-reading.
      const { result } = previewAndConfirm(lib, a.key, bookText(3, 4));
      expect(result.appendedChapters).toBe(2);
      const selected = lib.status().current!;
      expect(selected.key).toBe(b.key);
      expect(selected.positionSegments).toBe(bBefore.positionSegments);
      expect(selected.chapterProgress).toBe(bBefore.chapterProgress);
      expect(selected.confirmedChars).toBe(bBefore.confirmedChars);
      expect(selected.complete).toBe(false);
      const pending = lib.status().pending;
      expect(pending?.taskId).toBe(inFlight.taskId);
      expect(pending?.bookKey).toBe(b.key);
      expect(pending?.segmentId).toBe(inFlight.segmentId);
      const committed = lib.finish({ taskId: inFlight.taskId, bookKey: inFlight.bookKey, segmentId: inFlight.segmentId, understanding: '在途任务正常提交。' });
      expect(committed.duplicate).toBe(false);
      expect(lib.status().current!.key).toBe(b.key);
      expect(lib.status().current!.positionSegments).toBe(inFlight.segmentId + 1);

      const aStatus = lib.list().find((row) => row.key === a.key)!;
      expect(aStatus.positionSegments).toBe(aStatus.totalSegments - 2);
      const view = selection.view();
      expect(view.updates.selectedHasNew).toBe(false);
      expect(view.updates.totalUnreadChapters).toBe(2);
      expect(view.updates.note).toBeTruthy();
      const awareness = view.updates.books.find((row) => row.bookKey === a.key)!;
      expect(awareness.unreadChapters).toBe(2);
      expect(awareness.continueAtNewContent).toBe(true);
      expect(awareness.readToEndBeforeAppend).toBe(true);
      expect(host.events.some((e) => e.type === 'bookfish.serial_updated')).toBe(false);
      expect(host.events.some((e) => e.type === 'bookfish.selection_opportunity')).toBe(false);
      expect(host.events.filter((e) => e.type === 'bookfish.started')).toHaveLength(1);
      const bNext = lib.status().current!;
      if (bNext.positionSegments < bNext.totalSegments) {
        const t = lib.readNext();
        if (t.complete) throw new Error('expected next B range');
        expect(t.segmentId).toBe(bNext.positionSegments);
      }
      expect(lib.status().current!.key).toBe(b.key);
    } finally { await world.stop(); }
  });
});

describe('reading continuity survives a trimmed ledger and legacy records', () => {
  it('keeps the unread appended projection after a read-locked record is evicted by the 100-record history budget', () => {
    const lib = open();
    const book = importBook(lib, bookText(1, 2));
    finishAll(lib);
    const base = lib.status().current!;
    const appended = previewAndConfirm(lib, book.key, bookText(3, 5));
    const beforeTotal = lib.status().current!.totalSegments;
    // Read part of the appended range so the record is locked (undoable=false)
    // and becomes eligible for eviction.
    readOne(lib, '读新增。');
    const mid = lib.readingContinuity()!;
    expect(mid.unreadAppendedSegments).toBe(beforeTotal - (base.totalSegments + 1));
    expect(lib.bookUpdates(book.key).find((r) => r.id === appended.result.updateId)!.undoable).toBe(false);
    const key = book.key;
    const revision = lib.status().current!.revision;
    lib.close();
    // Inject 99 newer undone history records: the read-locked record is oldest
    // non-live history (100 non-live total, at the evictable budget).
    const file = join(dir, 'bookfish', 'library.json');
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    const existing = raw.bookUpdates.applied.filter((r: { bookKey: string }) => r.bookKey === key);
    const filler = Array.from({ length: 99 }, (_, i) => ({
      id: `00000000-0000-4000-8002-${String(i).padStart(12, '0')}`,
      sequence: 1000 + i, appliedAt: 1_700_000_100_000 + i, previewId: `p-${i}`, planHash: 'a'.repeat(64),
      bookKey: key, bookRevision: revision, appendStartSegment: 1, appendEndSegment: 2,
      previousTotalChars: 10, appendedTextLength: 5, appendedHash: 'b'.repeat(64),
      addedChapterTitles: ['第3章'], addedChapterCount: 1, addedChars: 5, undoable: false, undoneAt: 1_700_000_000_000 + i,
    }));
    raw.bookUpdates.applied = [...existing, ...filler];
    writeFileSync(file, JSON.stringify(raw));
    const again = open();
    expect(again.bookUpdates(key)).toHaveLength(100);
    // One more append + undo pushes the evictable history past the budget; the
    // oldest non-live record (our read-locked one) is trimmed away.
    const extra = previewAndConfirm(again, key, bookText(6, 6));
    expect(extra.result.appendedChapters).toBe(1);
    expect(again.undoUpdate({ bookKey: key, updateId: extra.result.updateId }).duplicate).toBe(false);
    const remaining = again.bookUpdates(key);
    expect(remaining.find((r) => r.id === appended.result.updateId)).toBeUndefined();
    expect(remaining).toHaveLength(100);
    // The unread projection is preserved by the persistent book.appendBase even
    // though the ledger record was evicted.
    const afterTrim = again.readingContinuity()!;
    expect(afterTrim.hasAppendedContent).toBe(true);
    expect(afterTrim.unreadAppendedSegments).toBe(again.status().current!.totalSegments - (base.totalSegments + 1));
    expect(afterTrim.unreadAppendedChapters).toBe(2); // rest of ch4, ch5
    expect(afterTrim.firstUnreadAppendedTitle).toBe(mid.firstUnreadAppendedTitle);
    expect(again.updateAwareness().books.some((row) => row.bookKey === key && row.unreadChapters > 0)).toBe(true);
    // Reading onward still completes correctly.
    finishAll(again);
    expect(again.status().current!.complete).toBe(true);
    expect(again.updateAwareness().books).toEqual([]);
  });

  it('counts the chapter containing unreadStart for a legacy record without addedChapterSpans (mid-chapter read)', () => {
    const lib = open();
    // A long appended chapter spans multiple segments; a legacy record has no spans.
    const book = importBook(lib, bookText(1, 2));
    finishAll(lib);
    const added = `第3章 长长新增\n\n${chapterBody('第3章长得离谱', 2900)}\n\n${bookText(4, 4)}`;
    const appended = previewAndConfirm(lib, book.key, added);
    const chapterStarts = lib.chapters(book.key).items;
    const ch3 = chapterStarts.find((c) => c.title === '第3章 长长新增')!.segment;
    const ch4 = chapterStarts.find((c) => c.title === '第4章 章节4')!.segment;
    expect(ch4 - ch3).toBeGreaterThanOrEqual(3);
    const totalSegments = lib.status().current!.totalSegments;
    lib.close();
    // Strip the new addedChapterSpans field to simulate a legacy record.
    const file = join(dir, 'bookfish', 'library.json');
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    const rec = raw.bookUpdates.applied.find((r: { id: string }) => r.id === appended.result.updateId);
    expect(Array.isArray(rec.addedChapterSpans)).toBe(true);
    delete rec.addedChapterSpans;
    writeFileSync(file, JSON.stringify(raw));
    const reopened = open();
    // Read the first segment (now mid-chapter in chapter 3). The legacy fallback
    // must still count chapter 3 (containing unreadStart) plus chapter 4 = 2.
    readOne(reopened, '读首段。');
    const midChapter = reopened.status().current!.positionSegments;
    expect(midChapter).toBe(ch3 + 1);
    expect(midChapter).toBeLessThan(ch4);
    const continuity = reopened.readingContinuity()!;
    expect(continuity.unreadAppendedChapters).toBe(2);
    expect(continuity.unreadAppendedSegments).toBe(totalSegments - midChapter);
    expect(continuity.firstUnreadAppendedTitle).toBe('第3章 长长新增');
    expect(continuity.firstUnreadAppendedSegment).toBe(midChapter);
  });

  it('counts same-named chapters in different volumes by real chapter boundaries in the real append path', () => {
    const lib = open();
    const book = importBook(lib, bookText(1, 2));
    finishAll(lib);
    const base = lib.status().current!;
    // Two real numbered chapters share the same chapter NAME ("重逢") in
    // different numbers/volumes — this is a real append path (the matcher keeps
    // both because their numbers differ). Counting must be by real boundaries,
    // not by a name-text de-duplication that would collapse them into one.
    const twoVolumes = `第3章 重逢\n\n${chapterBody('丙卷', 300)}\n\n第9章 重逢\n\n${chapterBody('丁卷', 300)}`;
    const preview = lib.previewUpdate({ bookKey: book.key, text: twoVolumes });
    expect(preview.preview.decision).toBe('confirm');
    const result = lib.confirmUpdate({ previewId: preview.previewId, planHash: preview.planHash, bookKey: book.key, confirmed: true });
    expect(result.appendedChapters).toBe(2);
    const total = lib.status().current!.totalSegments;
    expect(lib.readingContinuity()!.unreadAppendedChapters).toBe(2);
    expect(lib.readingContinuity()!.unreadAppendedSegments).toBe(total - base.totalSegments);
    readOne(lib, '读第一同名章。');
    const afterFirst = lib.readingContinuity()!;
    expect(afterFirst.unreadAppendedChapters).toBe(1);
    expect(afterFirst.firstUnreadAppendedTitle).toBe('第9章 重逢');
    finishAll(lib);
    expect(lib.readingContinuity()!.unreadAppendedChapters).toBe(0);
  });

  it('counts two same-chapter-label appended chapters separately via recorded chapter offsets (real append path)', () => {
    const lib = open();
    const book = importBook(lib, bookText(1, 2));
    finishAll(lib);
    const base = lib.status().current!;
    // These are real chapters from the matcher's perspective (two English
    // Chapter headings), but buildAppendSegments only recognises Chinese /
    // markdown headings, so every appended segment gets the SAME chapter label
    // ("正文"). A title-string / segment-label grouping would merge both
    // chapters into one; the recorded matcher chapter offsets keep them two.
    // Long bodies put each chapter in its own appended segments.
    const english = `Chapter 3 Reunion\n\n${chapterBody('丙卷', 2500)}\n\nChapter 4 Reunion\n\n${chapterBody('丁卷', 2500)}`;
    const preview = lib.previewUpdate({ bookKey: book.key, text: english, options: { manualStart: { chapterIndex: 0 } } });
    expect(preview.preview.newChapters.map((c) => c.title)).toEqual(['Chapter 3 Reunion', 'Chapter 4 Reunion']);
    const result = lib.confirmUpdate({ previewId: preview.previewId, planHash: preview.planHash, bookKey: book.key, confirmed: true });
    expect(result.appendedChapters).toBe(2);
    const total = lib.status().current!.totalSegments;
    // The appended region's segment label stays "正文" (buildAppendSegments does
    // not recognise English chapter headings); offsets still yield 2 chapters.
    expect(lib.readingContinuity()!.next!.chapter).toBe('正文');
    expect(lib.readingContinuity()!.unreadAppendedChapters).toBe(2);
    expect(lib.readingContinuity()!.unreadAppendedSegments).toBe(total - base.totalSegments);
    expect(lib.readingContinuity()!.firstUnreadAppendedTitle).toBe('Chapter 3 Reunion');
    // Read through the first encoded chapter: the second remains unread.
    const spans = lib.bookUpdates(book.key).find((r) => r.id === result.updateId)!.addedChapterSpans!;
    expect(spans.map((s) => s.title)).toEqual(['Chapter 3 Reunion', 'Chapter 4 Reunion']);
    while (lib.status().current!.positionSegments < spans[1]!.startSegment) readOne(lib, '读第一章。');
    const afterFirst = lib.readingContinuity()!;
    expect(afterFirst.unreadAppendedChapters).toBe(1);
    expect(afterFirst.firstUnreadAppendedTitle).toBe('Chapter 4 Reunion');
    finishAll(lib);
    expect(lib.readingContinuity()!.unreadAppendedChapters).toBe(0);
  });

  it('keeps continueAtNewContent true at a later append boundary after the ledger record is trimmed', () => {
    const lib = open();
    const book = importBook(lib, bookText(1, 2));
    finishAll(lib);
    previewAndConfirm(lib, book.key, bookText(3, 4));
    finishAll(lib);
    expect(lib.status().current!.complete).toBe(true);
    // Second append while sitting at the first append's end -> boundary of a
    // later append (not the original appendBase).
    const second = previewAndConfirm(lib, book.key, bookText(5, 6));
    expect(second.result.appendedChapters).toBe(2);
    const midTotal = lib.status().current!.totalSegments - 2; // start of 2nd append
    // current frontier is exactly the second append's start
    expect(lib.status().current!.positionSegments).toBe(midTotal);
    expect(lib.readingContinuity()!.continueAtNewContent).toBe(true);
    const key = book.key;
    lib.close();
    // Simulate the ledger having been trimmed: drop the live ledger record for
    // the second append (its boundary remains persisted on the book entry).
    const file = join(dir, 'bookfish', 'library.json');
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    raw.bookUpdates.applied = raw.bookUpdates.applied.filter((r: { id: string }) => r.id !== second.result.updateId);
    writeFileSync(file, JSON.stringify(raw));
    const again = open();
    // No live ledger record, yet the persisted append boundary keeps
    // continueAtNewContent true and the unread projection intact.
    expect(again.bookUpdates(key).some((r: { id: string }) => r.id === second.result.updateId)).toBe(false);
    const cont = again.readingContinuity()!;
    expect(cont.frontier).toBe(midTotal);
    expect(cont.unreadAppendedSegments).toBe(again.status().current!.totalSegments - midTotal);
    expect(cont.unreadAppendedChapters).toBe(2);
    expect(cont.continueAtNewContent).toBe(true);
    finishAll(again);
    expect(again.status().current!.complete).toBe(true);
  });

  it('survives cross-book history trimming of the ledger after restart', () => {
    const lib = open();
    // Book A gets an append and remains unread (its record stays live).
    const bookA = importBook(lib, bookText(1, 2));
    finishAll(lib);
    const baseA = lib.status().current!;
    previewAndConfirm(lib, bookA.key, bookText(3, 5));
    const totalA = lib.status().current!.totalSegments;
    expect(lib.readingContinuity()!.unreadAppendedChapters).toBe(3);
    // Book B in the same library churns the evictable ledger history with 120
    // undo cycles (cross-book history), far beyond the 100-record budget.
    const bookB = importBook(lib, bookText(10, 11), '乙书');
    finishAll(lib);
    for (let i = 0; i < 120; i += 1) {
      const r = previewAndConfirm(lib, bookB.key, `第${20 + i}章 章节${20 + i}\n\n${chapterBody(`乙${i}`, 200)}`);
      lib.undoUpdate({ bookKey: bookB.key, updateId: r.result.updateId });
    }
    // After the churn, A's record (live undoable, not read-locked) survives;
    // B's history is trimmed to the budget.
    expect(lib.bookUpdates(bookB.key).length).toBeLessThanOrEqual(100);
    lib.close();
    const reopened = open();
    // The selected book is B; select A after restart.
    expect(reopened.status().current!.key).toBe(bookB.key);
    reopened.select(bookA.key);
    const contA = reopened.readingContinuity()!;
    expect(contA.unreadAppendedChapters).toBe(3);
    expect(contA.unreadAppendedSegments).toBe(totalA - baseA.totalSegments);
    expect(reopened.updateAwareness().books.some((row) => row.bookKey === bookA.key)).toBe(true);
  });

  it('counts an evicted earlier append together with a later unread append after cross-book trimming', () => {
    const lib = open();
    const book = importBook(lib, bookText(1, 2));
    finishAll(lib);
    // A (append 1) and B (append 2), both unread initially.
    const a = previewAndConfirm(lib, book.key, bookText(3, 4));
    const b = previewAndConfirm(lib, book.key, bookText(5, 6));
    expect([a.result.appendedChapters, b.result.appendedChapters]).toEqual([2, 2]);
    // Read one segment of A so A loses undo (read-locked, evictable), while B stays live.
    readOne(lib, '读A首段。');
    const frontier = lib.status().current!.positionSegments;
    const total = lib.status().current!.totalSegments;
    expect(lib.readingContinuity()!.unreadAppendedSegments).toBe(total - frontier);
    expect(lib.readingContinuity()!.unreadAppendedChapters).toBe(3); // rest of A ch4 + B ch5,ch6
    expect(lib.readingContinuity()!.firstUnreadAppendedTitle).toBe('第4章 章节4');
    const key = book.key;
    // Cross-book churn: another book in the same library does 110 append+undo
    // cycles, filling the evictable history budget with its own records. The
    // oldest non-live record (A, read-locked) is trimmed away.
    const other = importBook(lib, bookText(10, 11), '乙书');
    finishAll(lib);
    lib.select(key);
    for (let i = 0; i < 110; i += 1) {
      const r = previewAndConfirm(lib, other.key, `第${20 + i}章 章节${20 + i}\n\n${chapterBody(`乙${i}`, 200)}`);
      lib.undoUpdate({ bookKey: other.key, updateId: r.result.updateId });
    }
    // A's read-locked record was evicted; B's record is still live.
    expect(lib.bookUpdates(key).some((r: { id: string }) => r.id === a.result.updateId)).toBe(false);
    expect(lib.bookUpdates(key).some((r: { id: string }) => r.id === b.result.updateId)).toBe(true);
    // Unread projection still covers the rest of A plus B, with the right first title.
    const cont = lib.readingContinuity()!;
    expect(cont.unreadAppendedSegments).toBe(total - frontier);
    expect(cont.unreadAppendedChapters).toBe(3);
    expect(cont.firstUnreadAppendedTitle).toBe('第4章 章节4');
    const awareness = lib.updateAwareness();
    expect(awareness.books.find((row) => row.bookKey === key)?.unreadChapters).toBe(3);
    expect(awareness.selectedHasNew).toBe(true);
    // Finishing reading clears everything; restart keeps it.
    finishAll(lib);
    expect(lib.status().current!.complete).toBe(true);
    expect(lib.updateAwareness().books).toEqual([]);
    lib.close();
    const again = open();
    expect(again.status().current!.complete).toBe(true);
    expect(again.updateAwareness().books).toEqual([]);
  });

  it('keeps same-label appended chapters distinct after their ledger record is trimmed (persisted spans)', () => {
    const lib = open();
    const book = importBook(lib, bookText(1, 2));
    finishAll(lib);
    // Two English chapters (same segment label "正文", long enough to own segments).
    const english = `Chapter 3 Reunion\n\n${chapterBody('丙卷', 2500)}\n\nChapter 4 Reunion\n\n${chapterBody('丁卷', 2500)}`;
    const preview = lib.previewUpdate({ bookKey: book.key, text: english, options: { manualStart: { chapterIndex: 0 } } });
    const result = lib.confirmUpdate({ previewId: preview.previewId, planHash: preview.planHash, bookKey: book.key, confirmed: true });
    expect(result.appendedChapters).toBe(2);
    expect(lib.readingContinuity()!.unreadAppendedChapters).toBe(2);
    const key = book.key;
    lib.close();
    // Trim the record: drop it from the ledger entirely. The chapter spans must
    // still come from the persisted entry (not segment label grouping).
    const file = join(dir, 'bookfish', 'library.json');
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    raw.bookUpdates.applied = raw.bookUpdates.applied.filter((r: { id: string }) => r.id !== result.updateId);
    writeFileSync(file, JSON.stringify(raw));
    const again = open();
    expect(again.bookUpdates(key)).toEqual([]);
    expect(again.readingContinuity()!.unreadAppendedChapters).toBe(2);
    expect(again.readingContinuity()!.firstUnreadAppendedTitle).toBe('Chapter 3 Reunion');
    expect(again.updateAwareness().books.find((row) => row.bookKey === key)?.unreadChapters).toBe(2);
  });
});

describe('memory references and reviews survive append (B03/B04/B09)', () => {
  function fetchAllMaterials(lib: Library, jobId: string) {
    for (const kind of ['ranges', 'episodes'] as const) {
      let offset: number | null = 0;
      while (offset !== null) {
        const page = lib.reviewMaterials({ jobId, kind, offset, limit: 20 }) as { nextOffset: number | null };
        offset = page.nextOffset;
      }
    }
  }
  it('keeps old episode evidence references and completed review; cancels only a pending review snapshot', () => {
    const lib = open();
    const book = importBook(lib, bookText(1, 2));
    const first = lib.readNext();
    if (first.complete) throw new Error('expected task');
    const quote = Array.from(first.segment.text).slice(0, 8).join('');
    const finished = lib.finish({ taskId: first.taskId, bookKey: first.bookKey, segmentId: first.segmentId, understanding: '开头读到了人物。',
      episode: { trigger: '人物出场', interpretation: '看起来是主角。', priorJudgment: '无', reason: '开头。',
        mood: { label: '好奇', intensity: 2 }, evidence: [{ segmentId: 0, quote }], characters: [{ name: '主角', aliases: [] }], questions: ['接下来会怎样？'] } });
    const episodeId = finished.receipt.episodeId!;
    expect(episodeId).toBeTruthy();
    finishAll(lib);
    const begun = lib.beginReview({ bookKey: book.key, requestId: 'reading-review-1' });
    const jobId = begun.job.id;
    const segmentText = lib.reread(book.key, 0).segment.text;
    const quote2 = Array.from(segmentText).slice(0, 8).join('');
    fetchAllMaterials(lib, jobId);
    lib.finishReview({ jobId, title: '短评', text: '这本书的开头很有张力，读完后我记住了主角。'.repeat(8), episodeIds: [episodeId], evidence: [{ segmentId: 0, quote: quote2 }] });
    expect(lib.reviews(book.key).versions).toHaveLength(1);
    const pending = lib.beginReview({ bookKey: book.key, requestId: 'reading-review-2' });
    expect(pending.job.status).toBe('pending');

    previewAndConfirm(lib, book.key, bookText(3, 4));
    const ep = lib.episode(episodeId);
    expect(ep.episode.content.evidence[0]!.segmentId).toBe(0);
    expect(lib.journal(book.key).items.some((row) => row.id === episodeId)).toBe(true);
    expect(lib.reviews(book.key).versions).toHaveLength(1);
    expect(lib.reviews(book.key).versions[0]!.version).toBe(1);
    const pendingAfter = lib.reviews(book.key).jobs.find((j) => j.id === pending.job.id)!;
    expect(pendingAfter.status).toBe('cancelled');
    expect(String((pendingAfter as unknown as { error?: string }).error ?? '')).toMatch(/append|snapshot|review/i);
    lib.close();
    const again = open();
    expect(again.reviews(book.key).versions).toHaveLength(1);
    expect(again.episode(episodeId).episode.content.evidence[0]!.segmentId).toBe(0);
  });
});
