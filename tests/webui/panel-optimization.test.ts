// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WebUiPanelContext } from 'cortico/web/shared/client-panel.ts';
import type { ToolCallContext } from 'cortico/core/types.ts';
import { fakeWorldContext } from 'cortico/extensions/dry-mount.ts';
import { BOOKFISH } from '../../src/definition.ts';
import bundle from '../../src/webui/client.ts';
import { FakeHost } from '../helpers/fake-host.ts';

let dir: string;
let world: ReturnType<typeof BOOKFISH.create>;
let controller: AbortController;
let dispose: (() => void) | undefined;
let savedVisibility: PropertyDescriptor | undefined;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'bookfish-panel-opt-'));
  savedVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
  const context = fakeWorldContext(BOOKFISH, { scratchDir: dir });
  context.persist({ automaticReading: false, realRoutineEnabled: false, shareQuietEnabled: false });
  world = BOOKFISH.create(context);
  await world.start(new FakeHost());
  controller = new AbortController();
});

afterEach(async () => {
  vi.restoreAllMocks();
  dispose?.(); dispose = undefined;
  controller.abort();
  await world.stop();
  document.body.replaceChildren();
  if (savedVisibility) Object.defineProperty(document, 'visibilityState', savedVisibility);
  else delete (document as unknown as { visibilityState?: unknown }).visibilityState;
  rmSync(dir, { recursive: true, force: true });
});

const settle = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));
const action = (root: HTMLElement, label: string) => [...root.querySelectorAll('button')].find(node => node.textContent === label)!;

async function mount(panelId = 'status', memoStore = new Map<string, unknown>()) {
  const root = document.createElement('div'); document.body.append(root);
  const intervals: Array<() => unknown> = [];
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const ctx = {
    root, panelId, language: 'zh', signal: controller.signal,
    memo: {
      get: <T,>(key: string, fallback: T): T => memoStore.has(key) ? memoStore.get(key) as T : fallback,
      set: (key: string, value: unknown) => { memoStore.set(key, value); },
    },
    invoke: async (method: string, args?: unknown[]) => {
      const actual = args ?? [];
      calls.push({ method, args: actual });
      return world.webUi!('zh').invoke!(panelId, method, actual);
    },
    setConfig: async () => 'Saved',
    interval: (callback: () => unknown) => { intervals.push(callback); return { dispose() {} }; },
    timeout: () => {}, own: () => {},
    ui: { drawer: (_title: string, body: HTMLElement) => { root.append(body); return { dispose() { body.remove(); } }; },
      confirm: async () => true, toast: () => ({ dispose() {} }) },
  } as unknown as WebUiPanelContext;
  const panel = (bundle.panels as Record<string, typeof bundle.panels.status>)[panelId] ?? bundle.panels.status;
  const handle = await panel.mount(ctx);
  dispose = () => handle.dispose();
  return { root, calls, intervals, poll: async () => { for (const callback of intervals) await callback(); } };
}

describe('panel performance regressions', () => {
  it('keeps full quality reports out of panel snapshots, serves them on demand, and keeps model list_books complete', async () => {
    const invoke = world.webUi!('zh').invoke!;
    const imported = await invoke('status', 'import', [{ filename: 'quality.txt', title: '质量样本', base64: Buffer.from('第1章 开始\n' + '海风吹过码头，她把信收好。\n'.repeat(60)).toString('base64') }]) as { book: { key: string } };
    await invoke('status', 'select', [imported.book.key]);
    const snapshot = await invoke('status', 'get', []) as any;
    const book = snapshot.books.find((entry: any) => entry.key === imported.book.key);
    expect(book.integrity?.state).toBeTruthy();
    expect(book.qualityReport).toBeUndefined();
    expect(book.qualityReportDigest?.state).toBe(book.integrity.state);
    expect(book.qualityReportDigest?.summary).toBeTruthy();
    expect(snapshot.status.library.current.qualityReport).toBeUndefined();
    expect(snapshot.status.library.current.qualityReportDigest?.state).toBe(book.integrity.state);
    expect(JSON.stringify(snapshot)).not.toContain('"qualityReport":');

    const detail = await invoke('status', 'book', [imported.book.key]) as any;
    expect(detail.book.qualityReport).toBeUndefined();
    expect(detail.book.qualityReportDigest).toBeTruthy();
    const quality = await invoke('status', 'book_quality', [imported.book.key]) as any;
    expect(quality.qualityReport?.document?.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(Array.isArray(quality.qualityReport?.anomalies)).toBe(true);
    expect(JSON.stringify(quality.qualityReport).length).toBeGreaterThan(JSON.stringify(book.qualityReportDigest).length);

    // The model-facing tool keeps its original full library.list() contract, including qualityReport.
    const library = (world as unknown as { library: { list(): unknown[] } }).library;
    const listed = JSON.parse(await world.tools().find(tool => tool.name === 'bookfish_list_books')!.handler({}, {} as ToolCallContext) as string);
    expect(listed).toEqual(JSON.parse(JSON.stringify(library.list())));
    expect(listed[0].qualityReport?.document?.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(listed[0].qualityReport?.reviewScope).toBeTruthy();
    expect(listed[0].qualityReportDigest).toBeUndefined();
  });

  it('keeps other model tools on the full library view and leaves model status free of UI digest fields', async () => {
    const invoke = world.webUi!('zh').invoke!;
    const imported = await invoke('status', 'import', [{ filename: 'model.txt', title: '模型样本', base64: Buffer.from('第1章 开始\n' + '海风吹过码头。\n'.repeat(30)).toString('base64') }]) as { book: { key: string } };
    const tool = async (name: string, args: Record<string, unknown>) => JSON.parse(await world.tools().find(entry => entry.name === name)!.handler(args, {} as ToolCallContext) as string);
    const selected = await tool('bookfish_select_book', { bookKey: imported.book.key });
    expect(selected.key).toBe(imported.book.key);
    expect(selected.qualityReport?.document?.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(selected.qualityReport?.reviewScope).toBeTruthy();
    expect(selected.qualityReportDigest).toBeUndefined();
    const modelStatus = await tool('bookfish_get_status', {});
    expect(modelStatus.library.current.key).toBe(imported.book.key);
    expect(JSON.stringify(modelStatus)).not.toContain('qualityReportDigest');
    expect(JSON.stringify(modelStatus)).not.toContain('"qualityReport"');
  });

  it('mounts the reading panel with one get and one merged poll tick', async () => {
    const { calls, intervals, poll } = await mount('status');
    await settle(60);
    expect(calls.filter(call => call.method === 'get')).toHaveLength(1);
    expect(calls.filter(call => call.method === 'transfer_status')).toHaveLength(1);
    expect(calls.filter(call => call.method === 'voice_status')).toHaveLength(1);
    expect(calls.filter(call => call.method === 'import_batch_status')).toHaveLength(1);
    expect(intervals).toHaveLength(2); // merged reading poll + footprint poll (inactive on home)

    calls.length = 0;
    await poll();
    await settle(60);
    expect(calls.filter(call => call.method === 'get')).toHaveLength(1);
    expect(calls.filter(call => call.method === 'transfer_status')).toHaveLength(1);
    expect(calls.filter(call => call.method === 'voice_status')).toHaveLength(1);
    expect(calls.filter(call => call.method === 'import_batch_status')).toHaveLength(0);
  });

  it('pauses polling while hidden and refreshes state on visibility resume', async () => {
    const { calls, poll } = await mount('status');
    await settle(60);
    calls.length = 0;
    let visibility: DocumentVisibilityState = 'hidden';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
    await poll();
    await settle(60);
    expect(calls).toHaveLength(0);

    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.waitFor(() => {
      expect(calls.some(call => call.method === 'get')).toBe(true);
      expect(calls.some(call => call.method === 'transfer_status')).toBe(true);
      expect(calls.some(call => call.method === 'voice_status')).toBe(true);
    });
    await settle(60);
  });

  it('refreshes the shelf when import batch summaries actually change', async () => {
    const { root, calls } = await mount('shelf');
    await settle(60);
    expect(calls.filter(call => call.method === 'get')).toHaveLength(1);
    const invoke = world.webUi!('zh').invoke!;
    await invoke('shelf', 'import_batch_create', [{ source: 'files' }]);
    calls.length = 0;
    root.querySelector<HTMLButtonElement>('.shelf-toolbar button.primary')!.click();
    await vi.waitFor(() => expect(calls.filter(call => call.method === 'get')).toHaveLength(1));
  });

  it('reuses a single book snapshot for selection summary and panel get', async () => {
    const library = (world as unknown as { library: any }).library;
    const panelBooks = vi.spyOn(library, 'panelBooks');
    const list = vi.spyOn(library, 'list');
    const selection = vi.spyOn(library, 'selection');
    const invoke = world.webUi!('zh').invoke!;
    await invoke('status', 'selection_summary', []);
    expect(panelBooks).toHaveBeenCalledTimes(1);
    expect(selection).toHaveBeenCalledTimes(1);
    expect(list).not.toHaveBeenCalled();
    panelBooks.mockClear(); selection.mockClear(); list.mockClear();
    await invoke('status', 'get', []);
    expect(panelBooks).toHaveBeenCalledTimes(1); // one bounded snapshot feeds panel, selection and plan
    expect(list).not.toHaveBeenCalled();
  });

  it('keeps the host lamp and panel declaration from rebuilding the full library status', async () => {
    const library = (world as unknown as { library: any }).library;
    const status = vi.spyOn(library, 'status');
    const fullList = vi.spyOn(library, 'list');
    const invoke = world.webUi!('zh').invoke!;
    const decl = world.webUi!('zh');
    expect(decl.lamps).toHaveLength(1);
    expect(status).not.toHaveBeenCalled();
    expect(fullList).not.toHaveBeenCalled();
    status.mockClear();
    await invoke('status', 'get', []);
    expect(status).toHaveBeenCalledTimes(1);
    expect(status).toHaveBeenCalledWith(false);
    expect(fullList).not.toHaveBeenCalled();
  });

  it('opens the journal with one journal_open call and validates probeSince', async () => {
    const invoke = world.webUi!('zh').invoke!;
    const imported = await invoke('trail', 'import', [{ filename: 'trail.txt', title: '足迹样本', base64: Buffer.from('第1章 开始\n海风吹过码头，她把信收好。\n' + '远处的钟声敲响。\n'.repeat(20)).toString('base64') }]) as { book: { key: string } };
    await invoke('trail', 'select', [imported.book.key]);
    const task = JSON.parse(await world.tools().find(entry => entry.name === 'bookfish_read_next')!.handler({}, {} as ToolCallContext) as string);
    await world.tools().find(entry => entry.name === 'bookfish_finish_reading')!.handler({ ...task, understanding: '她读完了。', episode: { trigger: '海风', interpretation: '足迹样本第一条', evidence: [{ segmentId: task.segmentId, quote: '海风吹过码头' }] } }, {} as ToolCallContext);
    const opened = await invoke('trail', 'journal_open', [{ scope: 'all', order: 'desc', limit: 10 }]) as any;
    expect(opened.books.total).toBe(1);
    expect(opened.browse.items).toHaveLength(1);
    expect(opened.browse.items[0].interpretation).toBe('足迹样本第一条');
    expect(opened.probe.headSequence).toBe(opened.browse.headSequence);
    expect(opened.probe.count).toBe(0);
    await expect(invoke('trail', 'journal_open', [{ probeSince: -1 }])).rejects.toThrow(/probeSince/);
    await expect(invoke('trail', 'journal_open', [{ limit: 51 }])).rejects.toThrow(/limit/);
  });

  it('starts the trail panel from journal_open, defers secondary work, reuses cached pages without replacing cards, and stays mutation-free while polling', async () => {
    const invoke = world.webUi!('zh').invoke!;
    const imported = await invoke('trail', 'import', [{ filename: 'book.txt', title: '足迹面板样本', base64: Buffer.from('第1章 开始\n海风吹过码头，她把信收好。\n' + '远处的钟声敲响。\n'.repeat(30)).toString('base64') }]) as { book: { key: string } };
    await invoke('trail', 'select', [imported.book.key]);
    const task = JSON.parse(await world.tools().find(entry => entry.name === 'bookfish_read_next')!.handler({}, {} as ToolCallContext) as string);
    await world.tools().find(entry => entry.name === 'bookfish_finish_reading')!.handler({ ...task, understanding: '她读完这一段。', episode: { trigger: '海风', interpretation: '足迹面板第一条', evidence: [{ segmentId: task.segmentId, quote: '海风吹过码头' }] } }, {} as ToolCallContext);
    const memoStore = new Map<string, unknown>();
    const first = await mount('trail', memoStore);
    await vi.waitFor(() => expect(first.root.querySelectorAll('.bf-fp-list .bf-fp-card').length).toBe(1));
    await settle(80);
    expect(first.calls[0]?.method).toBe('journal_open');
    expect(first.calls.filter(call => ['journal_books', 'journal_browse', 'journal_probe'].includes(call.method))).toHaveLength(0);
    expect(first.calls.some(call => call.method === 'get')).toBe(true);
    expect(first.calls.some(call => call.method === 'import_batch_status')).toBe(true);
    expect(first.root.querySelector('.bf-fp-list')!.textContent).not.toContain('正在载入');

    const footprint = first.root.querySelector('.bf-footprint')!;
    const mutations: MutationRecord[] = [];
    const observer = new MutationObserver(records => mutations.push(...records));
    observer.observe(footprint, { subtree: true, childList: true, characterData: true, attributes: true });
    await first.poll();
    await settle(40);
    observer.disconnect();
    expect(mutations).toHaveLength(0);

    dispose!(); dispose = undefined;
    const second = await mount('trail', memoStore);
    expect(second.root.querySelector('.bf-fp-list .bf-fp-card')).not.toBeNull();
    expect(second.root.querySelector('.bf-fp-list')!.textContent).not.toContain('正在载入');
    const cachedCard = second.root.querySelector('.bf-fp-list .bf-fp-card')!;
    await settle(120);
    expect(second.root.querySelector('.bf-fp-list .bf-fp-card')).toBe(cachedCard);
    expect(second.calls.some(call => call.method === 'journal_open')).toBe(true);
    expect(second.calls.filter(call => ['journal_books', 'journal_browse', 'journal_probe'].includes(call.method))).toHaveLength(0);
  });
});
