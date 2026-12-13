import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolCallContext } from 'cortico/core/types.ts';
import { fakeWorldContext } from 'cortico/extensions/dry-mount.ts';
import { BOOKFISH } from '../../src/definition.ts';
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
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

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
    Object.assign(ctx.cfg, { automaticReading: false, realRoutineEnabled: false });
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
});
