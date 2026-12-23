import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ToolCallContext } from 'cortico/core/types.ts';
import { fakeWorldContext } from 'cortico/extensions/dry-mount.ts';
import { BOOKFISH } from '../../src/definition.ts';
import { digest } from '../../src/books.ts';
import type { Library } from '../../src/library.ts';
import { serialCatalogHash, type SerialRecord } from '../../src/serial-types.ts';
import type { CachedChapter, ChapterLink, SourceCatalog } from '../../src/source-types.ts';
import { FakeHost } from '../helpers/fake-host.ts';

const TOOLS = [
  'bookfish_get_status', 'bookfish_list_books', 'bookfish_select_book', 'bookfish_read_next',
  'bookfish_finish_reading', 'bookfish_set_paused', 'bookfish_lookup', 'bookfish_record_reflection',
  'bookfish_defer_reading', 'bookfish_acquire', 'bookfish_share', 'bookfish_claim_share',
  'bookfish_review', 'bookfish_discussion', 'bookfish_help',
];
const EVENTS = [
  'bookfish.integrity_review',
  'bookfish.discussion', 'bookfish.review_opportunity', 'bookfish.sharing_probe', 'bookfish.share_opportunity',
  'bookfish.scheduler_probe', 'bookfish.reading_opportunity', 'bookfish.started', 'bookfish.serial_updated',
  'bookfish.selection_opportunity', 'bookfish.acquisition_changed',
];
const LEGACY = [
  'bookfish_begin_review', 'bookfish_review_materials', 'bookfish_finish_review', 'bookfish_fail_review',
  'bookfish_list_reviews', 'bookfish_get_review', 'bookfish_reply_discussion', 'bookfish_pace_discussion',
  'bookfish_propose_share', 'bookfish_get_sharing', 'bookfish_report_share', 'bookfish_drop_share',
  'bookfish_search_reading', 'bookfish_get_reading_context', 'bookfish_list_journal', 'bookfish_get_episode',
  'bookfish_recall_segment', 'bookfish_resolve_source', 'bookfish_find_book', 'bookfish_acquire_book',
  'bookfish_get_acquisition', 'bookfish_plan_reading',
];

let scratch: string;
beforeEach(() => { scratch = mkdtempSync(join(tmpdir(), 'bookfish-c5-')); });
afterEach(() => rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

type Invoke = (panel: string, method: string, args: unknown[]) => Promise<any>;
type World = ReturnType<typeof BOOKFISH.create>;

async function callTool(world: World, name: string, args: Record<string, unknown> = {}): Promise<Record<string, any>> {
  const decl = world.tools().find(item => item.name === name)!;
  const raw = await decl.handler(args, {} as ToolCallContext);
  return JSON.parse(typeof raw === 'string' ? raw : (raw as { text: string }).text) as Record<string, any>;
}

async function importBook(invoke: Invoke, title: string, text = '海边有鱼。'.repeat(300)): Promise<string> {
  const imported = await invoke('status', 'import', [{ filename: `${title}.txt`, title, base64: Buffer.from(text).toString('base64') }]) as { book: { key: string } };
  return imported.book.key;
}

describe('C5 tool and panel entry surface', () => {
  it('keeps exactly the declared tools, events and panels', () => {
    const ctx = fakeWorldContext(BOOKFISH, { scratchDir: scratch });
    const world = BOOKFISH.create(ctx);
    expect(world.tools().map(tool => tool.name)).toEqual(TOOLS);
    for (const name of LEGACY) expect(world.tools().map(tool => tool.name)).not.toContain(name);
    expect(BOOKFISH.describe!.events.map(event => event.type)).toEqual(EVENTS);
    const panel = world.webUi!('zh');
    expect(panel.panels?.map(item => item.id)).toEqual(['status', 'shelf', 'trail', 'support', 'settings', 'help']);
    expect(panel.lamps).toHaveLength(1);
    expect(panel.promptDocs?.map(item => item.key)).toEqual(['worlds.bookfish.envPrompt']);
  });

  it('rejects unsupported panel methods without changing the surface', async () => {
    const ctx = fakeWorldContext(BOOKFISH, { scratchDir: scratch });
    Object.assign(ctx.cfg, { automaticReading: false, realRoutineEnabled: false });
    const world = BOOKFISH.create(ctx);
    await world.start(new FakeHost());
    try {
      const invoke = world.webUi!('zh').invoke!;
      await expect(invoke('status', 'unknown', [])).rejects.toThrow();
      await expect(invoke('other', 'get', [])).rejects.toThrow();
    } finally {
      await world.stop();
    }
  });

  it('selects the same revision through the panel and the model tool', async () => {
    const ctx = fakeWorldContext(BOOKFISH, { scratchDir: scratch });
    // Explicit opt-in: the original allowed scenario remains available when the new switch is enabled.
    Object.assign(ctx.cfg, { automaticReading: false, realRoutineEnabled: false, allowAutonomousBookSwitch: true });
    const world = BOOKFISH.create(ctx);
    await world.start(new FakeHost());
    try {
      const invoke = world.webUi!('zh').invoke!;
      const first = await invoke('status', 'import', [{ filename: 'a.txt', title: '甲', base64: Buffer.from('海边有鱼。'.repeat(300)).toString('base64') }]) as { book: { key: string } };
      const second = await invoke('status', 'import', [{ filename: 'b.txt', title: '乙', base64: Buffer.from('灯塔亮了。'.repeat(300)).toString('base64') }]) as { book: { key: string } };
      const panelView = await invoke('status', 'select', [first.book.key]) as { key: string; title: string; confirmedSegments: number; confirmedChars: number };
      const tool = world.tools().find(item => item.name === 'bookfish_select_book')!;
      const raw = await tool.handler({ bookKey: second.book.key }, {} as ToolCallContext);
      const toolView = JSON.parse(raw as string) as { key: string; title: string; confirmedSegments: number; confirmedChars: number };
      expect(panelView).toMatchObject({ key: first.book.key, title: '甲', confirmedSegments: 0, confirmedChars: 0 });
      expect(toolView).toMatchObject({ key: second.book.key, title: '乙', confirmedSegments: 0, confirmedChars: 0 });
      const status = await invoke('status', 'get', []) as { status: { library: { current: { key: string } } } };
      expect(status.status.library.current.key).toBe(second.book.key);
    } finally {
      await world.stop();
    }
  });

  it('blocks autonomous mid-book switching by default without touching progress, in-flight text or manual selection', async () => {
    const ctx = fakeWorldContext(BOOKFISH, { scratchDir: scratch });
    Object.assign(ctx.cfg, { automaticReading: false, realRoutineEnabled: false, readingBatchSegments: 1 });
    // Old configurations without the new field behave exactly like an explicit off.
    delete ctx.cfg.allowAutonomousBookSwitch;
    const world = BOOKFISH.create(ctx);
    await world.start(new FakeHost());
    try {
      const invoke = world.webUi!('zh').invoke! as Invoke;
      const pick = (bookKey: string) => callTool(world, 'bookfish_select_book', { bookKey });
      const first = await importBook(invoke, '甲');
      const second = await importBook(invoke, '乙');

      // First selection when nothing is current stays allowed.
      expect(await pick(first)).toMatchObject({ key: first, title: '甲', confirmedSegments: 0 });
      // The model cannot replace an unfinished book by default.
      await expect(pick(second)).rejects.toThrow(/未允许中途换书/);
      let panel = await invoke('status', 'get', []) as any;
      expect(panel.status.library.current).toMatchObject({ key: first, confirmedSegments: 0, confirmedChars: 0 });

      // Same-revision selection and explicit manual panel switches are not blocked.
      expect(await pick(first)).toMatchObject({ key: first });
      await invoke('status', 'select', [second]);
      panel = await invoke('status', 'get', []) as any;
      expect(panel.status.library.current.key).toBe(second);
      await invoke('status', 'select', [first]);
      panel = await invoke('status', 'get', []) as any;
      expect(panel.status.library.current.key).toBe(first);

      // Start an in-flight reading opportunity and supply one segment.
      const opportunity = await invoke('status', 'read_now', [first]) as { opportunityId: string };
      const task = await callTool(world, 'bookfish_read_next', { opportunityId: opportunity.opportunityId });
      panel = await invoke('status', 'get', []) as any;
      const pendingBefore = panel.status.library.pending;
      expect(pendingBefore).toMatchObject({ taskId: task.taskId, bookKey: first, segmentId: task.segmentId });

      // A refused switch keeps the current book, progress and pending task untouched.
      await expect(pick(second)).rejects.toThrow(/未允许中途换书/);
      panel = await invoke('status', 'get', []) as any;
      expect(panel.status.library.current).toMatchObject({ key: first, confirmedSegments: 0 });
      expect(panel.status.library.pending).toEqual(pendingBefore);
      // The in-flight task can still be confirmed through the original opportunity.
      await callTool(world, 'bookfish_finish_reading', { taskId: task.taskId, bookKey: task.bookKey, segmentId: task.segmentId, understanding: '' });
      panel = await invoke('status', 'get', []) as any;
      expect(panel.status.library.current).toMatchObject({ key: first, confirmedSegments: 1, complete: false });

      // Pausing an unfinished book does not count as completing it.
      await invoke('status', 'pause', [true]);
      await expect(pick(second)).rejects.toThrow(/未允许中途换书/);
      panel = await invoke('status', 'get', []) as any;
      expect(panel.status.library.paused).toBe(true);
      expect(panel.status.library.current.key).toBe(first);
      await invoke('status', 'pause', [false]);

      // Completing the book genuinely allows the model to continue with another revision.
      const nextOpportunity = await invoke('status', 'read_now', [first]) as { opportunityId: string };
      const nextTask = await callTool(world, 'bookfish_read_next', { opportunityId: nextOpportunity.opportunityId });
      await callTool(world, 'bookfish_finish_reading', { taskId: nextTask.taskId, bookKey: nextTask.bookKey, segmentId: nextTask.segmentId, understanding: '' });
      panel = await invoke('status', 'get', []) as any;
      expect(panel.status.library.current).toMatchObject({ key: first, complete: true });
      expect(await pick(second)).toMatchObject({ key: second, title: '乙' });
    } finally {
      await world.stop();
    }
  });

  it('saves the switch through host settings and restores it across a restart', async () => {
    const ctx = fakeWorldContext(BOOKFISH, { scratchDir: scratch });
    Object.assign(ctx.cfg, { automaticReading: false, realRoutineEnabled: false, readingBatchSegments: 1 });
    delete ctx.cfg.allowAutonomousBookSwitch;
    expect(BOOKFISH.defaults().allowAutonomousBookSwitch).toBe(false);
    const world = BOOKFISH.create(ctx);
    await world.start(new FakeHost());
    let saved: Record<string, unknown>;
    try {
      const invoke = world.webUi!('zh').invoke! as Invoke;
      const before = await invoke('settings', 'get', []) as { config: Record<string, unknown> };
      expect(before.config.allowAutonomousBookSwitch).not.toBe(true);
      const first = await importBook(invoke, '甲');
      const second = await importBook(invoke, '乙');
      await invoke('status', 'select', [first]);
      await expect(callTool(world, 'bookfish_select_book', { bookKey: second })).rejects.toThrow(/未允许中途换书/);
      await invoke('settings', 'save', [{ allowAutonomousBookSwitch: true }]);
      expect(ctx.cfg.allowAutonomousBookSwitch).toBe(true);
      expect(await callTool(world, 'bookfish_select_book', { bookKey: second })).toMatchObject({ key: second });
      saved = { ...ctx.cfg };
    } finally {
      await world.stop();
    }

    const restartedCtx = fakeWorldContext(BOOKFISH, { scratchDir: scratch });
    Object.assign(restartedCtx.cfg, saved);
    const restarted = BOOKFISH.create(restartedCtx);
    await restarted.start(new FakeHost());
    try {
      const invoke = restarted.webUi!('zh').invoke! as Invoke;
      const settings = await invoke('settings', 'get', []) as { config: { allowAutonomousBookSwitch?: boolean } };
      expect(settings.config.allowAutonomousBookSwitch).toBe(true);
      const panel = await invoke('status', 'get', []) as { books: Array<{ key: string; title: string }>; status: { library: { current: { key: string } } } };
      const first = panel.books.find(book => book.title === '甲')!.key;
      const second = panel.books.find(book => book.title === '乙')!.key;
      expect(panel.status.library.current.key).toBe(second);
      expect(await callTool(restarted, 'bookfish_select_book', { bookKey: first })).toMatchObject({ key: first });
      await invoke('settings', 'save', [{ allowAutonomousBookSwitch: false }]);
      await expect(callTool(restarted, 'bookfish_select_book', { bookKey: second })).rejects.toThrow(/未允许中途换书/);
    } finally {
      await restarted.stop();
    }
  });

  it('treats a caught-up ongoing serial as unfinished for autonomous switching and plan hand-off', async () => {
    const ctx = fakeWorldContext(BOOKFISH, { scratchDir: scratch });
    Object.assign(ctx.cfg, { automaticReading: false, realRoutineEnabled: false, readingBatchSegments: 1 });
    delete ctx.cfg.allowAutonomousBookSwitch;
    const world = BOOKFISH.create(ctx);
    await world.start(new FakeHost());
    try {
      const invoke = world.webUi!('zh').invoke! as Invoke;
      const library = (world as unknown as { library: Library }).library;
      const bookUrl = 'https://serial.test/book/1/';
      const links: ChapterLink[] = [{ id: 'c1', title: '第1章', url: `${bookUrl}1/` }];
      const catalog: SourceCatalog = { adapter: 'controlled-serial-v1', bookUrl, title: '受控连载', author: '测试作者',
        declaredTotal: 1, chapters: links, publicationStatus: 'ongoing', fetchedAt: new Date().toISOString(), hash: '', complete: true, pageCount: 1 };
      catalog.hash = serialCatalogHash(catalog);
      const serial: SerialRecord = { serialId: randomUUID(), editionEpoch: 1, contentVersion: 1, subscriptionRevision: 1,
        sourceId: 'controlled-serial-v1', sourceBookId: 'book/1', bookUrl,
        capabilities: { catalog: true, chapterContent: true, stableChapterId: true, chapterRevision: false, publicationStatus: true, cancellation: true, conditionalRequest: false, rateLimit: 'observed' },
        authorization: 'unknown', authorizationNote: '受控原创源', publicationEvidence: { status: 'ongoing', source: 'fixture', observedAt: new Date().toISOString(), note: '' },
        subscription: { enabled: true, intervalMinutes: 60, nextCheckAt: null, lastAttemptAt: null, lastSuccessfulCheckAt: null, failures: 0, backoffUntil: null },
        receipts: [], layout: [], lastCheck: null };
      const text = '海风把灯吹灭。'.repeat(300);
      const body: CachedChapter = { index: 0, text, hash: digest(text), fetchedAt: new Date().toISOString(), pages: [{ url: `${bookUrl}1/`, hash: digest('page-0') }] };
      const created = library.createSerial({ catalog, serial, chapters: [body] }, library.generation());
      const serialKey = created.book.key;
      library.select(serialKey);
      for (let index = 0; index < 20; index++) {
        const current = library.status().current!;
        if (current.readiness !== 'backlog') break;
        const task = library.readNext();
        if (task.complete) break;
        library.finish({ taskId: task.taskId, bookKey: serialKey, segmentId: task.segmentId, understanding: '' });
      }
      let panel = await invoke('status', 'get', []) as any;
      expect(panel.status.library.current).toMatchObject({ key: serialKey, readiness: 'caught_up', complete: false });

      const other = await importBook(invoke, '其他');
      await expect(callTool(world, 'bookfish_select_book', { bookKey: other })).rejects.toThrow(/未允许中途换书/);
      library.addToPlan([other], { source: 'user' });
      library.updatePlan(plan => { plan.enabled = true; });
      expect(library.advancePlan({ routine: null, restUntil: null, active: null })).toMatchObject({ advanced: false, reason: 'current_incomplete' });
      panel = await invoke('status', 'get', []) as any;
      expect(panel.status.library.current.key).toBe(serialKey);
    } finally {
      await world.stop();
    }
  });
});
