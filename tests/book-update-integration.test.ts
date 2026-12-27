import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolCallContext } from 'cortico/core/types.ts';
import { BookfishWorld } from '../src/world.ts';
import { BOOKFISH_DEFAULTS } from '../src/config.ts';
import { digest } from '../src/books.ts';
import { catalogHash } from '../src/biquge.ts';
import type { Library } from '../src/library.ts';
import type { ChapterLink, SourceCatalog } from '../src/source-types.ts';
import { FakeHost } from './helpers/fake-host.ts';

let dir: string;
let worlds: BookfishWorld[];
let dataDir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'bookfish-integration-')); dataDir = join(dir, 'world'); worlds = []; });
afterEach(async () => { for (const w of worlds.splice(0)) { try { await w.stop(); } catch { /* stopped */ } } rmSync(dir, { recursive: true, force: true }); });

async function startWorld(host = new FakeHost()) {
  const world = new BookfishWorld({ cfg: { ...BOOKFISH_DEFAULTS, autonomousAcquisition: false, allowNetwork: false, realRoutineEnabled: false, automaticReading: false }, timezone: 'UTC', dataDir });
  worlds.push(world);
  await world.start(host);
  return { world, host };
}

function lib(world: BookfishWorld): Library {
  return (world as unknown as { library: Library }).library;
}

type Invoke = (panel: string, method: string, args?: unknown[]) => Promise<unknown>;
function invoke(world: BookfishWorld, panel = 'shelf'): Invoke {
  return async (p, method, args = []) => world.webUi!('zh').invoke!(p, method, args);
}
async function tool(world: BookfishWorld, name: string, args: Record<string, unknown>) {
  const def = world.tools().find((entry) => entry.name === name)!;
  const raw = await def.handler(args, {} as ToolCallContext) as string;
  return JSON.parse(raw);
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

async function importLocal(world: BookfishWorld, title: string, text: string) {
  const result = await invoke(world)('shelf', 'import', [{ filename: 'sample.txt', title, author: '测试', base64: Buffer.from(text).toString('base64') }]) as { book: { key: string } };
  await invoke(world)('shelf', 'select', [result.book.key]);
  return result.book.key;
}

async function readNextWithTool(world: BookfishWorld, understanding = '读完这一段。', episode?: Record<string, unknown>) {
  const task = await tool(world, 'bookfish_read_next', {});
  if (task.complete) return task;
  return tool(world, 'bookfish_finish_reading', { ...task, understanding, ...(episode ? { episode } : {}) });
}
async function finishBookWithTools(world: BookfishWorld) {
  for (let guard = 0; guard < 200; guard += 1) {
    const status = await tool(world, 'bookfish_get_status', {});
    const current = status.library.current;
    if (!current || current.complete) break;
    const result = await readNextWithTool(world);
    if (result?.complete) break;
  }
}

async function previewAndConfirm(world: BookfishWorld, bookKey: string, text: string, options: Record<string, unknown> = {}) {
  const preview = await invoke(world)('shelf', 'book_update_preview', [{ bookKey, text, ...(Object.keys(options).length ? { options } : {}) }]) as { previewId: string; planHash: string; preview: { decision: string; newChapterCount: number; reasons: string[]; newChapters: Array<{ title: string }> } };
  const result = preview.preview.decision === 'blocked' || preview.preview.decision === 'nothing_new'
    ? null
    : await invoke(world)('shelf', 'book_update_confirm', [{ bookKey, previewId: preview.previewId, planHash: preview.planHash, confirmed: true }]) as { updateId: string; appendedChapters: number; duplicate: boolean; sequence: number };
  return { preview, result };
}

describe('local book update end-to-end through World tools and WebUI routes', () => {
  it('a finished local book: full-new-version extraction appends only new chapters, keeps journal and history, and survives restart', async () => {
    const { world } = await startWorld();
    const key = await importLocal(world, '本地合成书', bookText(1, 3));
    // Read the first segment via model tools leaving a journal episode, then read the rest.
    const firstTask = await tool(world, 'bookfish_read_next', {});
    const quote = Array.from(firstTask.segment.text).slice(0, 8).join('');
    const firstDone = await tool(world, 'bookfish_finish_reading', { ...firstTask, understanding: '开头读到了人物。', episode: {
      trigger: '人物出场', interpretation: '看起来是主角。', priorJudgment: '无', reason: '开头。',
      mood: { label: '好奇', intensity: 2 }, evidence: [{ segmentId: firstTask.segmentId, quote }], characters: [{ name: '主角', aliases: [] }], questions: ['接下来会怎样？'],
    } });
    expect(firstDone.receipt.episodeId).toBeTruthy();
    await finishBookWithTools(world);
    const finished = await tool(world, 'bookfish_get_status', {});
    expect(finished.library.current.complete).toBe(true);

    // Full new version 1..5: must extract only chapters 4..5.
    const preview = await invoke(world)('shelf', 'book_update_preview', [{ bookKey: key, text: bookText(1, 5) }]) as { previewId: string; planHash: string; preview: { decision: string; newChapterCount: number; newChapters: Array<{ title: string }>; existingLastChapter?: { title: string }; firstNewChapter?: { title: string }; lastNewChapter?: { title: string } } };
    expect(preview.preview.decision).toBe('append');
    expect(preview.preview.newChapterCount).toBe(2);
    expect(preview.preview.existingLastChapter?.title).toBe('第3章 章节3');
    expect(preview.preview.firstNewChapter?.title).toBe('第4章 章节4');
    expect(preview.preview.lastNewChapter?.title).toBe('第5章 章节5');
    const result = await invoke(world)('shelf', 'book_update_confirm', [{ bookKey: key, previewId: preview.previewId, planHash: preview.planHash, confirmed: true }]) as { appendedChapters: number; duplicate: boolean; updateId: string };
    expect(result.appendedChapters).toBe(2);
    expect(result.duplicate).toBe(false);

    // Continuity: resumed at the very first appended segment, unread.
    const status = await invoke(world)('shelf', 'book_update_state', [key]) as { continuity: { frontier: number; totalSegments: number; unreadAppendedChapters: number; unreadAppendedSegments: number; readToEndBeforeAppend: boolean; complete: boolean } };
    expect(status.continuity.readToEndBeforeAppend).toBe(true);
    expect(status.continuity.unreadAppendedChapters).toBe(2);
    expect(status.continuity.complete).toBe(false);
    // Read the newly appended chapters with the normal reading tools.
    const next = await tool(world, 'bookfish_read_next', {});
    expect(next.segmentId).toBe(status.continuity.frontier);
    expect(next.segment.chapter).toBe('第4章 章节4');
    await finishBookWithTools(world);
    expect((await tool(world, 'bookfish_get_status', {})).library.current.complete).toBe(true);

    // Journal and reading history survived the update.
    const journal = await invoke(world)('shelf', 'journal', [{ bookKey: key, limit: 20 }]) as { items: unknown[]; total: number };
    expect(journal.total).toBeGreaterThan(0);
    const timeline = await invoke(world)('shelf', 'timeline', [{ bookKey: key, limit: 50 }]) as { items: Array<{ segmentId: number; chapter: string }> };
    expect(timeline.items.map((i) => i.chapter)).toContain('第4章 章节4');
    expect(timeline.items.map((i) => i.chapter)).toContain('第5章 章节5');

    // Restart the World: the appended chapters, progress and journal persist.
    await world.stop();
    const { world: again } = await startWorld();
    const after = await tool(again, 'bookfish_get_status', {});
    expect(after.library.current.totalSegments).toBe(status.continuity.totalSegments);
    expect(after.library.current.complete).toBe(true);
    const journalAfter = await invoke(again)('shelf', 'journal', [{ bookKey: key, limit: 20 }]) as { total: number };
    expect(journalAfter.total).toBe(journal.total);
    const stateAfter = await invoke(again)('shelf', 'book_update_state', [key]) as { applied: Array<{ undoneAt?: number }>; continuity: { unreadAppendedChapters: number } };
    expect(stateAfter.continuity.unreadAppendedChapters).toBe(0);
    expect(stateAfter.applied.every((r) => r.undoneAt === undefined)).toBe(true);
  });

  it('manual start correction (volume restart) previews with the chosen chapter and can be re-previewed after correction', async () => {
    const { world } = await startWorld();
    // Original ends at chapter 1000 (like real long novels), so a new volume
    // restarting its numbering at 1 is a recognized manual-seam case.
    const key = await importLocal(world, '手动起点书', bookText(999, 1000));
    await finishBookWithTools(world);
    const restarted = `第1章 新卷开篇\n\n${chapterBody('新卷1')}\n\n第2章 新卷二\n\n${chapterBody('新卷2')}`;
    const auto = await invoke(world)('shelf', 'book_update_preview', [{ bookKey: key, text: restarted }]) as { previewId: string; planHash: string; preview: { decision: string; reasons: string[]; newChapters: Array<{ title: string }> } };
    expect(auto.preview.decision).toBe('confirm');
    expect(auto.preview.reasons).toContain('volume_restart');
    // Correct the start: begin at the second chapter of the new text (skip the first).
    const corrected = await invoke(world)('shelf', 'book_update_preview', [{ bookKey: key, text: restarted, options: { manualStart: { chapterIndex: 1 } } }]) as { previewId: string; planHash: string; preview: { decision: string; reasons: string[]; newChapters: Array<{ title: string }>; newChapterCount: number } };
    expect(corrected.preview.decision).toBe('confirm');
    expect(corrected.preview.reasons).not.toContain('volume_restart');
    expect(corrected.preview.newChapters.map((c) => c.title)).toEqual(['第2章 新卷二']);
    const confirmed = await invoke(world)('shelf', 'book_update_confirm', [{ bookKey: key, previewId: corrected.previewId, planHash: corrected.planHash, confirmed: true }]) as { appendedChapters: number };
    expect(confirmed.appendedChapters).toBe(1);
    const titles = await invoke(world)('shelf', 'chapters', [key]) as { items: Array<{ title: string }> };
    expect(titles.items.map((c) => c.title)).toContain('第2章 新卷二');
    expect(titles.items.map((c) => c.title)).not.toContain('第1章 新卷开篇');
  });

  it('blocks a seam conflict and never changes the book; cancelling a preview leaves the book untouched', async () => {
    const { world } = await startWorld();
    const key = await importLocal(world, '冲突样本', bookText(1, 2));
    await finishBookWithTools(world);
    const before = await invoke(world)('shelf', 'book', [key]) as { book: { totalSegments: number; totalChars: number } };
    const conflict = await invoke(world)('shelf', 'book_update_preview', [{ bookKey: key, text: `第2章 章节2\n\n${chapterBody('完全不同的正文', 300)}` }]) as { previewId: string; planHash: string; preview: { decision: string; reasons: string[] } };
    expect(conflict.preview.decision).toBe('blocked');
    expect(conflict.preview.reasons).toContain('seam_conflict');
    await expect(invoke(world)('shelf', 'book_update_confirm', [{ bookKey: key, previewId: conflict.previewId, planHash: conflict.planHash, confirmed: true }])).rejects.toThrow(/blocked/i);
    const afterBlocked = await invoke(world)('shelf', 'book', [key]) as { book: { totalSegments: number } };
    expect(afterBlocked.book.totalSegments).toBe(before.book.totalSegments);
    // A valid preview then cancelled also leaves the book unchanged.
    const valid = await invoke(world)('shelf', 'book_update_preview', [{ bookKey: key, text: bookText(3, 3) }]) as { previewId: string; planHash: string };
    const cancelled = await invoke(world)('shelf', 'book_update_cancel', [key]) as { cancelled: boolean };
    expect(cancelled.cancelled).toBe(true);
    await expect(invoke(world)('shelf', 'book_update_confirm', [{ bookKey: key, previewId: valid.previewId, planHash: valid.planHash, confirmed: true }])).rejects.toThrow();
    const afterCancel = await invoke(world)('shelf', 'book', [key]) as { book: { totalSegments: number } };
    expect(afterCancel.book.totalSegments).toBe(before.book.totalSegments);
    // A09: no new chapters — explicit nothing_new decision; original unchanged.
    const same = await invoke(world)('shelf', 'book_update_preview', [{ bookKey: key, text: bookText(1, 2) }]) as { previewId: string; planHash: string; preview: { decision: string } };
    expect(same.preview.decision).toBe('nothing_new');
    await expect(invoke(world)('shelf', 'book_update_confirm', [{ bookKey: key, previewId: same.previewId, planHash: same.planHash, confirmed: true }])).rejects.toThrow(/no new chapters/i);
    const afterNothing = await invoke(world)('shelf', 'book', [key]) as { book: { totalSegments: number } };
    expect(afterNothing.book.totalSegments).toBe(before.book.totalSegments);
  });

  it('supports three consecutive updates without duplicates or loss, including unread undo and read undo refusal', async () => {
    const { world } = await startWorld();
    const key = await importLocal(world, '三次更新书', bookText(1, 2));
    await finishBookWithTools(world);
    // Three appends: 3,4 then 5,6 then 7,8; unread state persists across them.
    const r1 = await previewAndConfirm(world, key, bookText(3, 4));
    expect(r1.result?.appendedChapters).toBe(2);
    // Undo the first unread append and re-append to prove undo consistency (A11).
    const undo = await invoke(world)('shelf', 'book_update_undo', [{ bookKey: key, updateId: r1.result!.updateId }]) as { duplicate: boolean; restoredSegments: number };
    expect(undo.duplicate).toBe(false);
    expect(undo.restoredSegments).toBe(2);
    const r1b = await previewAndConfirm(world, key, bookText(3, 4));
    expect(r1b.result?.appendedChapters).toBe(2);
    const r2 = await previewAndConfirm(world, key, bookText(5, 6));
    const r3 = await previewAndConfirm(world, key, bookText(7, 8));
    expect([r2.result?.appendedChapters, r3.result?.appendedChapters]).toEqual([2, 2]);
    const chapters = await invoke(world)('shelf', 'chapters', [key]) as { total: number; items: Array<{ title: string }> };
    expect(chapters.total).toBe(8);
    expect(chapters.items.map((c) => c.title)).toEqual(Array.from({ length: 8 }, (_, i) => `第${i + 1}章 章节${i + 1}`));
    // Read one segment of the appended content: the first append (r1b) is now
    // partly read and can no longer be undone (A11).
    await readNextWithTool(world, '读新增首段。');
    await expect(invoke(world)('shelf', 'book_update_undo', [{ bookKey: key, updateId: r1b.result!.updateId }])).rejects.toThrow(/cannot be undone/i);
    // Reading everything finishes the book with all 8 chapters.
    await finishBookWithTools(world);
    expect((await tool(world, 'bookfish_get_status', {})).library.current.complete).toBe(true);
    // Restart keeps all eight chapters.
    await world.stop();
    const { world: again } = await startWorld();
    const view = await invoke(again)('shelf', 'chapters', [key]) as { total: number };
    expect(view.total).toBe(8);
  });

  it('mid-read append keeps chapter and in-chapter progress and the reading continues at the original position', async () => {
    const { world } = await startWorld();
    const key = await importLocal(world, '阅读中书', bookText(1, 3));
    // Read a chapter of a 3-chapter book so it is mid-read.
    await readNextWithTool(world, '读第一章。');
    const before = await tool(world, 'bookfish_get_status', {});
    const beforeCurrent = before.library.current;
    expect(beforeCurrent.complete).toBe(false);
    const r = await previewAndConfirm(world, key, bookText(4, 4));
    expect(r.result?.appendedChapters).toBe(1);
    const after = await tool(world, 'bookfish_get_status', {});
    expect(after.library.current.key).toBe(beforeCurrent.key);
    expect(after.library.current.chapter).toBe(beforeCurrent.chapter);
    expect(after.library.current.confirmedSegments).toBe(beforeCurrent.confirmedSegments);
    const state = await invoke(world)('shelf', 'book_update_state', [key]) as { continuity: { keepOriginalPosition: boolean; continueAtNewContent: boolean; readToEndBeforeAppend: boolean } };
    expect(state.continuity.keepOriginalPosition).toBe(true);
    expect(state.continuity.continueAtNewContent).toBe(false);
    expect(state.continuity.readToEndBeforeAppend).toBe(false);
    const next = await tool(world, 'bookfish_read_next', {});
    // The next range is the original next unread segment (confirmedSegments == next segment index).
    expect(next.segmentId).toBe(beforeCurrent.confirmedSegments);
  });

  it('keeps the previous journal episode content intact after an append and restart', async () => {
    const { world } = await startWorld();
    const key = await importLocal(world, '记忆保留书', bookText(1, 2));
    const task = await tool(world, 'bookfish_read_next', {});
    const quote = Array.from(task.segment.text).slice(0, 8).join('');
    const first = await tool(world, 'bookfish_finish_reading', { ...task, understanding: '开头读到了人物。', episode: {
      trigger: '人物出场', interpretation: '看起来是主角。', priorJudgment: '无', reason: '开头。',
      mood: { label: '好奇', intensity: 2 }, evidence: [{ segmentId: 0, quote }], characters: [{ name: '主角', aliases: [] }], questions: ['接下来会怎样？'],
    } });
    const episodeId = first.receipt.episodeId as string;
    expect(episodeId).toBeTruthy();
    await finishBookWithTools(world);
    await previewAndConfirm(world, key, bookText(3, 4));
    const episode = await tool(world, 'bookfish_lookup', { action: 'episode', episodeId });
    expect(episode.episode.content.evidence[0].segmentId).toBe(0);
    // Restart keeps the journal episode and the reference resolves.
    await world.stop();
    const { world: again } = await startWorld();
    const episodeAfter = await tool(again, 'bookfish_lookup', { action: 'episode', episodeId });
    expect(episodeAfter.episode.id).toBe(episodeId);
    expect(episodeAfter.episode.content.evidence[0].segmentId).toBe(0);
  });
});

describe('downloaded book update end-to-end', () => {
  function catalogOf(count: number): SourceCatalog {
    const chapters: ChapterLink[] = Array.from({ length: count }, (_, i) => ({ title: `第${i + 1}章`, url: `https://www.02345.cc/update-integration/${i + 1}/` }));
    const catalog: SourceCatalog = {
      adapter: 'biquge-02345-v1', bookUrl: 'https://www.02345.cc/update-integration/', title: '下载合成书', author: '测试作者',
      declaredTotal: count, chapters, publicationStatus: 'finished', complete: true, pageCount: 1, fetchedAt: new Date().toISOString(), hash: '',
    };
    catalog.hash = catalogHash(catalog);
    return catalog;
  }
  function cached(catalog: SourceCatalog, index: number) {
    const text = `第${index + 1}章正文。`.repeat(30);
    return { index, text, hash: digest(text), fetchedAt: new Date().toISOString(), pages: [{ url: catalog.chapters[index]!.url, hash: digest(`page-${index}`) }] };
  }

  it('appends local text to a downloaded book, keeps provenance and survives restart', async () => {
    const { world } = await startWorld();
    const library = lib(world);
    const catalog = catalogOf(2);
    const imported = library.importCatalog(catalog, library.generation(), cached(catalog, 0));
    const key = imported.book.key;
    library.cacheChapter(key, library.generation(), cached(catalog, 1));
    await invoke(world)('shelf', 'select', [key]);
    await finishBookWithTools(world);
    expect((await tool(world, 'bookfish_get_status', {})).library.current.complete).toBe(true);
    const sourceBefore = JSON.stringify((library.list().find((b) => b.key === key) as unknown as { source: unknown }).source);
    const result = await previewAndConfirm(world, key, `第3章\n\n${chapterBody('下载更新3')}\n\n第4章\n\n${chapterBody('下载更新4')}`);
    expect(result.result?.appendedChapters).toBe(2);
    const after = library.list().find((b) => b.key === key) as unknown as { source?: { cachedChapters?: number; totalChapters?: number } };
    expect(after.source?.cachedChapters).toBe(2);
    expect(after.source?.totalChapters).toBe(2);
    expect(JSON.stringify((after as unknown as { source: unknown }).source)).toBe(sourceBefore);
    // Restart and read the appended chapters.
    await world.stop();
    const { world: again } = await startWorld();
    const next = await tool(again, 'bookfish_read_next', {});
    expect(next.segment.chapter).toBe('第3章');
    await finishBookWithTools(again);
    expect((await tool(again, 'bookfish_get_status', {})).library.current.complete).toBe(true);
    const afterState = await invoke(again)('shelf', 'book_update_state', [key]) as { continuity: { unreadAppendedChapters: number } };
    expect(afterState.continuity.unreadAppendedChapters).toBe(0);
  });
});
