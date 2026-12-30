// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WebUiPanelContext } from 'cortico/web/shared/client-panel.ts';
import { fakeWorldContext } from 'cortico/extensions/dry-mount.ts';
import { BOOKFISH } from '../../src/definition.ts';
import { ZipFile } from 'yazl';
import { parsePdf } from '../../src/pdf.ts';
import type { BookfishConfigSection } from '../../src/config.ts';
import bundle from '../../src/webui/client.ts';
import { mountBookUpdate } from '../../src/webui/book-update.ts';
import { Library } from '../../src/library.ts';
import { digest } from '../../src/books.ts';
import { catalogHash } from '../../src/biquge.ts';
import type { ChapterLink, SourceCatalog } from '../../src/source-types.ts';
import { FakeHost } from '../helpers/fake-host.ts';

let dir: string;
let world: ReturnType<typeof BOOKFISH.create>;
let controller: AbortController;
let dispose: (() => void) | undefined;
let host: FakeHost;
let confirmAnswer: boolean;
let confirmations: Array<{ title: string; body?: string }>;
let toasts: string[];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'bookfish-update-ui-'));
  confirmAnswer = true; confirmations = []; toasts = [];
  const context = fakeWorldContext(BOOKFISH, { scratchDir: dir });
  context.persist({ automaticReading: false, realRoutineEnabled: false, shareQuietEnabled: false } as Partial<BookfishConfigSection>);
  world = BOOKFISH.create(context);
  host = new FakeHost();
  await world.start(host);
  controller = new AbortController();
});
afterEach(async () => {
  vi.restoreAllMocks();
  dispose?.(); dispose = undefined;
  controller.abort();
  await world.stop();
  document.body.replaceChildren();
  rmSync(dir, { recursive: true, force: true });
});

type Invoke = (method: string, args?: unknown[]) => Promise<unknown>;
const worldInvoke = (panel: string, language: 'zh' | 'en' = 'zh'): Invoke => async (method, args = []) => world.webUi!(language).invoke!(panel, method, args);

function library(): Library {
  return (world as unknown as { library: Library }).library;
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
  const parts: string[] = [];
  for (let n = from; n <= to; n += 1) parts.push(`第${n}章 章节${n}\n\n${chapterBody(`第${n}章`)}`);
  return parts.join('\n\n');
}

async function importBook(title: string, text: string): Promise<string> {
  const result = await worldInvoke('shelf')('import', [{ filename: 'sample.txt', title, author: '测试', base64: Buffer.from(text).toString('base64') }]) as { book: { key: string } };
  return result.book.key;
}

function catalogOf(count: number, slug: string, title: string): SourceCatalog {
  const chapters: ChapterLink[] = Array.from({ length: count }, (_, i) => ({ title: `第${i + 1}章`, url: `https://www.02345.cc/${slug}/${i + 1}/` }));
  const catalog: SourceCatalog = {
    adapter: 'biquge-02345-v1', bookUrl: `https://www.02345.cc/${slug}/`, title, author: '测试作者',
    declaredTotal: count, chapters, publicationStatus: 'finished', complete: true, pageCount: 1, fetchedAt: new Date().toISOString(), hash: '',
  };
  catalog.hash = catalogHash(catalog);
  return catalog;
}
function cached(catalog: SourceCatalog, index: number) {
  const text = `第${index + 1}章正文。`.repeat(30);
  return { index, text, hash: digest(text), fetchedAt: new Date().toISOString(), pages: [{ url: catalog.chapters[index]!.url, hash: digest(`page-${index}`) }] };
}
let downloadedSeq = 0;
/** Import a "downloaded" (catalog-cached) book through the library API, like serial download. */
function importDownloaded(count = 2): string {
  const lib = library();
  downloadedSeq += 1;
  const catalog = catalogOf(count, `update-ui-${downloadedSeq}`, `下载合成书${downloadedSeq}`);
  const imported = lib.importCatalog(catalog, lib.generation(), cached(catalog, 0));
  lib.cacheChapter(imported.book.key, lib.generation(), cached(catalog, 1));
  return imported.book.key;
}

async function readAll(key: string): Promise<void> {
  const lib = library();
  lib.select(key);
  for (let guard = 0; guard < 100; guard += 1) {
    const task = lib.readNext() as { complete?: boolean; taskId?: string; bookKey?: string; segmentId?: number };
    if (task.complete || !task.taskId) break;
    lib.finish({ taskId: task.taskId, bookKey: task.bookKey, segmentId: task.segmentId, understanding: '读完' });
  }
}

function settle(ms = 30) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function mount(panelId = 'shelf', language: 'zh' | 'en' = 'zh') {
  const root = document.createElement('div');
  document.body.append(root);
  const intervals: Array<() => Promise<void>> = [];
  const ctx = {
    root, panelId, language, signal: controller.signal,
    invoke: async (method: string, args: unknown[] = []) => {
      if (method === 'get') {
        const data = await world.webUi!(language).invoke!(panelId, 'get', []) as Record<string, unknown>;
        const state = (root as unknown as { __state?: unknown });
        state.__state = data;
        return data;
      }
      return world.webUi!(language).invoke!(panelId, method, args);
    },
    setConfig: async () => 'Saved',
    interval: (callback: () => Promise<void>) => { intervals.push(callback); },
    timeout: () => {}, own: <T,>(v: T) => v,
    ui: {
      drawer: (_title: string, body: HTMLElement) => { root.append(body); return { dispose() { body.remove(); } }; },
      confirm: async (options: { title: string; body?: string }) => { confirmations.push(options); return confirmAnswer; },
      toast: (text: string) => { toasts.push(text); return { dispose() {} }; },
    },
  } as unknown as WebUiPanelContext;
  const panel = (bundle.panels as Record<string, typeof bundle.panels.status>)[panelId] ?? bundle.panels.status;
  const handle = await panel.mount(ctx);
  dispose = () => handle.dispose();
  return root;
}

async function openBook(root: HTMLElement, key: string): Promise<void> {
  root.querySelector('.bf')!.dispatchEvent(new CustomEvent('bookfish-book', { bubbles: true, detail: { key } }));
  await settle(80);
}

function attach(input: HTMLInputElement, files: File[]): void {
  const list = Object.assign([...files], { item: (index: number) => files[index] ?? null }) as unknown as FileList;
  Object.defineProperty(input, 'files', { value: list, configurable: true });
  input.dispatchEvent(new Event('change'));
}

function txtFile(name: string, text: string): File {
  return new File([text], name, { type: 'text/plain' });
}

async function epubFile(chapters: Array<{ title: string; body: string }>, name = 'update.epub'): Promise<File> {
  const manifest = chapters.map((_, i) => `<item id="c${i}" href="ch${i}.xhtml" media-type="application/xhtml+xml"/>`).join('');
  const spine = chapters.map((_, i) => `<itemref idref="c${i}"/>`).join('');
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>更新书</dc:title></metadata><manifest>${manifest}</manifest><spine>${spine}</spine></package>`;
  const archive = new ZipFile();
  archive.addBuffer(Buffer.from('application/epub+zip'), 'mimetype', { mtime: new Date(0) });
  archive.addBuffer(Buffer.from('<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>'), 'META-INF/container.xml', { mtime: new Date(0) });
  archive.addBuffer(Buffer.from(opf), 'OEBPS/content.opf', { mtime: new Date(0) });
  chapters.forEach((chapter, i) => {
    archive.addBuffer(Buffer.from(`<html><body><h1>${chapter.title}</h1><p>${chapter.body}</p></body></html>`), `OEBPS/ch${i}.xhtml`, { mtime: new Date(0) });
  });
  const bytes = await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    archive.outputStream.on('data', (chunk: Buffer) => chunks.push(chunk));
    archive.outputStream.on('end', () => resolve(Buffer.concat(chunks)));
    archive.outputStream.on('error', reject);
    archive.end();
  });
  return new File([new Uint8Array(bytes)], name, { type: 'application/epub+zip' });
}

async function waitFor(predicate: () => boolean, timeoutMs = 2500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await settle(25);
  }
  throw new Error('Timed out waiting for the update UI');
}

function updateToggle(root: HTMLElement): HTMLButtonElement {
  const buttons = [...root.querySelectorAll<HTMLButtonElement>('button')].filter((b) => b.textContent === '更新这本书');
  expect(buttons).toHaveLength(1);
  return buttons[0]!;
}
function updatePanel(root: HTMLElement): HTMLElement {
  const id = updateToggle(root).getAttribute('aria-controls');
  expect(id).toBeTruthy();
  // aria-controls must match exactly one element in the whole document: the
  // controlled panel is the outer wrap, and the inner component root must not
  // repeat the id.
  const matches = [...document.querySelectorAll(`#${CSS.escape(id!)}`)];
  expect(matches).toHaveLength(1);
  expect(root.contains(matches[0]!)).toBe(true);
  const dupIds = [...document.querySelectorAll('[id]')].map((n) => n.id);
  expect(new Set(dupIds).size).toBe(dupIds.length);
  return matches[0] as HTMLElement;
}

/** Expand the collapsed update panel via its toggle button and wait for state refresh. */
async function expandUpdate(root: HTMLElement): Promise<HTMLElement> {
  const toggle = updateToggle(root);
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  toggle.click();
  await settle(80);
  return updatePanel(root);
}

function actionLabels(root: HTMLElement): string[] {
  const actions = root.querySelector('.detail-actions');
  expect(actions).not.toBeNull();
  return [...actions!.querySelectorAll('button')].map((b) => b.textContent ?? '');
}

describe('book update WebUI backend routes', () => {
  it('previews, confirms, cancels and undoes an existing-book update through the real panel invoke, with zero model calls', async () => {
    const key = await importBook('原书样本', bookText(1, 2));
    await readAll(key);
    const invoke = worldInvoke('shelf');
    // Preview of a new chapter file: no book change yet.
    const before = await invoke('book_update_state', [key]) as { pending: unknown; applied: unknown[]; continuity: { unreadAppendedChapters: number } };
    expect(before.pending).toBeNull();
    expect(before.applied).toEqual([]);
    const preview = await invoke('book_update_preview', [{ bookKey: key, filename: 'new.txt', text: bookText(3, 4) }]) as { previewId: string; planHash: string; preview: { decision: string; newChapterCount: number; existingLastChapter: { title: string }; firstNewChapter: { title: string }; lastNewChapter: { title: string } } };
    expect(preview.preview.decision).toBe('append');
    expect(preview.preview.newChapterCount).toBe(2);
    expect(preview.preview.existingLastChapter.title).toBe('第2章 章节2');
    expect(preview.preview.firstNewChapter.title).toBe('第3章 章节3');
    expect(preview.preview.lastNewChapter.title).toBe('第4章 章节4');
    const withPending = await invoke('book_update_state', [key]) as { pending: { preview: { newChapterCount: number } } | null };
    expect(withPending.pending?.preview.newChapterCount).toBe(2);
    // Original book is unchanged until confirm.
    const stillOriginal = await invoke('book', [key]) as { book: { totalSegments: number; complete: boolean } };
    expect(stillOriginal.book.totalSegments).toBe(2);
    // Confirm appends.
    const confirmed = await invoke('book_update_confirm', [{ bookKey: key, previewId: preview.previewId, planHash: preview.planHash, confirmed: true }]) as { appendedChapters: number; duplicate: boolean };
    expect(confirmed.appendedChapters).toBe(2);
    expect(confirmed.duplicate).toBe(false);
    const afterConfirm = await invoke('book_update_state', [key]) as { pending: unknown; applied: Array<{ id: string; addedChapterCount: number; undoable: boolean }>; continuity: { unreadAppendedChapters: number } };
    expect(afterConfirm.pending).toBeNull();
    expect(afterConfirm.applied).toHaveLength(1);
    expect(afterConfirm.applied[0]!.addedChapterCount).toBe(2);
    expect(afterConfirm.applied[0]!.undoable).toBe(true);
    expect(afterConfirm.continuity.unreadAppendedChapters).toBe(2);
    // Undo restores the original book.
    const undo = await invoke('book_update_undo', [{ bookKey: key, updateId: afterConfirm.applied[0]!.id }]) as { duplicate: boolean; restoredSegments: number };
    expect(undo.duplicate).toBe(false);
    expect(undo.restoredSegments).toBe(2);
    const afterUndo = await invoke('book_update_state', [key]) as { applied: Array<{ undoneAt?: number }> };
    expect(afterUndo.applied.every((r) => r.undoneAt !== undefined)).toBe(true);
    // Cancel a fresh preview; nothing changes.
    const p2 = await invoke('book_update_preview', [{ bookKey: key, text: bookText(3, 3) }]) as { previewId: string; planHash: string };
    const cancelled = await invoke('book_update_cancel', [key]) as { cancelled: boolean };
    expect(cancelled.cancelled).toBe(true);
    expect((await invoke('book_update_state', [key]) as { pending: unknown }).pending).toBeNull();
    await expect(invoke('book_update_confirm', [{ bookKey: key, previewId: p2.previewId, planHash: p2.planHash, confirmed: true }])).rejects.toThrow();
    // No forced model events were pushed during the whole interaction (only
    // the startup announcement from world.start exists).
    expect(host.events.filter((e) => String(e.type).startsWith('bookfish.') && e.type !== 'bookfish.started')).toEqual([]);
  });

  it('reports preview errors for invalid input and blocks confirmation of a blocked preview', async () => {
    const key = await importBook('原书样本', bookText(1, 2));
    await readAll(key);
    const invoke = worldInvoke('shelf');
    await expect(invoke('book_update_preview', [{ bookKey: key }])).rejects.toThrow(/text/i);
    const conflict = await invoke('book_update_preview', [{ bookKey: key, text: `第2章 章节2\n\n${chapterBody('完全不同的正文', 300)}` }]) as { previewId: string; planHash: string; preview: { decision: string; reasons: string[] } };
    expect(conflict.preview.decision).toBe('blocked');
    expect(conflict.preview.reasons).toContain('seam_conflict');
    await expect(invoke('book_update_confirm', [{ bookKey: key, previewId: conflict.previewId, planHash: conflict.planHash, confirmed: true }])).rejects.toThrow(/blocked/i);
  });
});

describe('book update entry in the book detail (collapsed by default)', () => {
  it('offers exactly one native secondary "更新这本书" button before "移除这本书" for local and downloaded, reading and finished books', async () => {
    // Local, finished book.
    const localFinished = await importBook('本地已读完', bookText(1, 2));
    await readAll(localFinished);
    // Local, mid-read book.
    const localReading = await importBook('本地在读', bookText(1, 2));
    library().select(localReading);
    { const task = library().readNext() as { complete?: boolean; taskId?: string; bookKey?: string; segmentId?: number }; if (!task.complete && task.taskId) library().finish({ taskId: task.taskId, bookKey: task.bookKey, segmentId: task.segmentId, understanding: '读了一段' }); }
    // Downloaded (catalog-cached), unfinished and finished.
    const downloadedReading = importDownloaded(2);
    const downloadedFinished = importDownloaded(2);
    await readAll(downloadedFinished);

    const root = await mount('shelf');
    for (const key of [localFinished, localReading, downloadedReading, downloadedFinished]) {
      await openBook(root, key);
      const toggle = updateToggle(root);
      // Same action group, immediately before "Remove this book".
      const labels = actionLabels(root);
      const updateIndex = labels.indexOf('更新这本书');
      const removeIndex = labels.indexOf('移除这本书');
      expect(updateIndex).toBeGreaterThanOrEqual(0);
      expect(removeIndex).toBe(updateIndex + 1);
      // Ordinary secondary button: not primary, not danger; preserves other
      // conditional buttons (read novel first, others unchanged).
      expect(labels[0]).toBe('阅读正文');
      expect(toggle.className).toBe('bf-update-toggle');
      expect(toggle.className).not.toMatch(/\b(primary|danger)\b/);
      expect(toggle.type).toBe('button');
      expect(toggle.disabled).toBe(false);
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      // Collapsed initially: the panel exists in the DOM next to the actions
      // but is hidden and renders no controls until expanded.
      const panel = updatePanel(root);
      expect(panel.hidden).toBe(true);
      expect(panel.querySelector('input[type=file]')).toBeNull();
      expect(panel.querySelector('.bf-update-confirm')).toBeNull();
      expect(panel.textContent).toBe('');
      // No legacy duplicate <details> entry for the same feature remains.
      expect(root.querySelector('.bf-update details')).toBeNull();
      expect(panel.tagName).not.toBe('DETAILS');
      // The panel sits after the action row's parent (below the action area).
      const detailInfo = root.querySelector('.detail-info')!;
      expect(detailInfo.contains(panel)).toBe(false);
      expect(detailInfo.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it('starts collapsed, toggles open/collapsed with clicks and keyboard, keeps aria in sync, and never writes on open/collapse', async () => {
    const key = await importBook('原书样本', bookText(1, 2));
    await readAll(key);
    const invoke = worldInvoke('shelf');
    const snapshot = async () => JSON.stringify({
      book: await invoke('book', [key]),
      state: await invoke('book_update_state', [key]),
      chapters: await invoke('chapters', [key]),
    });
    const before = await snapshot();
    const root = await mount('shelf');
    await openBook(root, key);
    expect(await snapshot()).toBe(before);
    const toggle = updateToggle(root);
    const panel = updatePanel(root);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(panel.hidden).toBe(true);

    // Click expands: the panel appears directly below the action row with
    // "追加新章节" copy and the TXT/Markdown file chooser.
    toggle.click();
    await settle(80);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(panel.hidden).toBe(false);
    expect(root.querySelectorAll('.bf-update')).toHaveLength(1);
    expect(panel.textContent).toContain('追加新章节');
    const fileInput = panel.querySelector<HTMLInputElement>('input[type=file]');
    expect(fileInput).not.toBeNull();
    expect(fileInput!.accept).toContain('.txt');
    expect(fileInput!.accept).toContain('.md');
    expect(fileInput!.accept).toContain('.epub');
    expect(fileInput!.accept).toContain('.pdf');
    expect(panel.textContent).toContain('TXT / Markdown / EPUB / PDF');
    expect(await snapshot()).toBe(before);

    // Click again collapses; the same single panel is reused (not re-mounted).
    toggle.click();
    await settle(40);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(panel.hidden).toBe(true);
    expect(panel.querySelector('input[type=file]')).toBeNull();
    expect(root.querySelectorAll('.bf-update')).toHaveLength(1);
    expect(panel.isConnected).toBe(true);
    expect(await snapshot()).toBe(before);

    // Repeated open/collapse cycles keep one instance and zero writes.
    for (let i = 0; i < 4; i += 1) {
      toggle.click();
      await settle(20);
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(panel.hidden).toBe(false);
      toggle.click();
      await settle(20);
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(panel.hidden).toBe(true);
    }
    expect(root.querySelectorAll('.bf-update')).toHaveLength(1);
    expect(root.querySelectorAll('[data-action=update-book]')).toHaveLength(1);
    expect(await snapshot()).toBe(before);

    // Keyboard: the native button is focusable and activates on Enter/Space
    // through its click event (jsdom does not synthesize keyboard clicks, so
    // assert the focusable button + click activation contract).
    toggle.focus();
    expect(document.activeElement).toBe(toggle);
    expect(toggle.tabIndex).toBe(0);
    const clickSpy = vi.fn();
    toggle.addEventListener('click', clickSpy);
    toggle.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }));
    toggle.click();
    await settle(20);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(panel.hidden).toBe(false);
    toggle.click();
    await settle(20);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(await snapshot()).toBe(before);
    // aria-controls points at the rendered panel and its id is present.
    expect(panel.id).toBe(toggle.getAttribute('aria-controls'));
    // Only the outer controlled panel carries that id; the inner component
    // root must not repeat it (standalone .bf-update has no id of its own).
    const inner = panel.querySelector<HTMLElement>('.bf-update')!;
    expect(inner).not.toBeNull();
    expect(inner.id).toBe('');
    expect(document.querySelectorAll(`#${CSS.escape(toggle.getAttribute('aria-controls')!)}`)).toHaveLength(1);
    const detailIds = [...root.querySelectorAll('[id]')].map((n) => n.id);
    expect(new Set(detailIds).size).toBe(detailIds.length);
    // No model events from clicks.
    expect(host.events.filter((e) => String(e.type).startsWith('bookfish.') && e.type !== 'bookfish.started')).toEqual([]);
  });

  it('updates a finished book from a full new version: only chapters 3–4 are appended, preview/confirm keep the panel open and refresh the detail', async () => {
    const key = await importBook('原书样本', bookText(1, 2));
    await readAll(key);
    const root = await mount('shelf');
    await openBook(root, key);
    const panel = await expandUpdate(root);
    const input = panel.querySelector<HTMLInputElement>('input[type=file]')!;
    expect(input).not.toBeNull();
    // A full new edition (chapters 1–4) is reduced to the new chapters 3–4.
    attach(input, [txtFile('full.txt', bookText(1, 4))]);
    await settle(120);
    expect(panel.textContent).toContain('原书末章');
    expect(panel.textContent).toContain('第2章 章节2');
    expect(panel.textContent).toContain('新增首章');
    expect(panel.textContent).toContain('第3章 章节3');
    expect(panel.textContent).toContain('新增末章');
    expect(panel.textContent).toContain('第4章 章节4');
    expect(panel.textContent).toContain('新增数量');
    expect(panel.textContent).toContain('2 章');
    // The original book is still untouched while previewing.
    expect(((await worldInvoke('shelf')('book', [key])) as { book: { totalSegments: number } }).book.totalSegments).toBe(2);
    const confirmButton = panel.querySelector<HTMLButtonElement>('.bf-update-confirm')!;
    expect(confirmButton.disabled).toBe(false);
    confirmButton.click();
    await settle(180);
    const book = await worldInvoke('shelf')('book', [key]) as { book: { title: string; totalSegments: number } };
    expect(book.book.totalSegments).toBe(4);
    // The detail refreshed in place and the update panel stayed open.
    const toggleAfter = updateToggle(root);
    expect(toggleAfter.getAttribute('aria-expanded')).toBe('true');
    const panelAfter = updatePanel(root);
    expect(panelAfter.hidden).toBe(false);
    expect(root.querySelectorAll('.bf-update')).toHaveLength(1);
    expect(panelAfter.textContent).toContain('已追加的更新');
    expect(panelAfter.querySelector('.bf-update-undo')).not.toBeNull();
    // No duplicate preview card remains after confirm.
    expect(panelAfter.querySelector('.bf-update-preview')).toBeNull();
    // Zero model events throughout.
    expect(host.events.filter((e) => String(e.type).startsWith('bookfish.') && e.type !== 'bookfish.started')).toEqual([]);
  });

  it('accepts an EPUB update through the bounded import upload path and appends only its new chapter', async () => {
    const key = await importBook('EPUB更新原书', bookText(1, 2));
    await readAll(key);
    const root = await mount('shelf');
    await openBook(root, key);
    const panel = await expandUpdate(root);
    const chapters = [1, 2, 3].map((n) => ({ title: `第${n}章 章节${n}`, body: chapterBody(`第${n}章`) }));
    attach(panel.querySelector<HTMLInputElement>('input[type=file]')!, [await epubFile(chapters)]);
    await waitFor(() => panel.textContent?.includes('第3章 章节3') ?? false);
    expect(panel.textContent).toContain('新增数量：1 章');
    expect(panel.textContent).toContain('可以追加');
    // Re-running a preview with a corrected start reuses the extracted EPUB on
    // the server without asking the browser to upload or parse it again.
    const startSelect = panel.querySelector<HTMLSelectElement>('.bf-update-start')!;
    startSelect.value = '2';
    startSelect.dispatchEvent(new Event('change'));
    await waitFor(() => !panel.querySelector('.bf-update-busy'));
    expect(panel.querySelector('.bf-update-error')).toBeNull();
    expect(panel.textContent).toContain('新增数量：1 章');
    panel.querySelector<HTMLButtonElement>('.bf-update-confirm')!.click();
    await waitFor(() => updatePanel(root).textContent?.includes('已追加的更新') ?? false);
    const book = await worldInvoke('shelf')('book', [key]) as { book: { totalSegments: number } };
    expect(book.book.totalSegments).toBe(3);
    const titles = await worldInvoke('shelf')('chapters', [key]) as { items: Array<{ title: string }> };
    expect(titles.items.map((c) => c.title)).toContain('第3章 章节3');
  });

  it('accepts a text-layer PDF update and keeps the existing chapters unchanged', async () => {
    const pdf = readFileSync(join(import.meta.dirname, '..', 'fixtures', 'sample.pdf'));
    const parsed = await parsePdf(new Uint8Array(pdf));
    const third = parsed.markdown.indexOf('# 第三章');
    expect(third).toBeGreaterThan(0);
    const key = await importBook('PDF更新原书', parsed.markdown.slice(0, third));
    await readAll(key);
    const root = await mount('shelf');
    await openBook(root, key);
    const panel = await expandUpdate(root);
    attach(panel.querySelector<HTMLInputElement>('input[type=file]')!, [new File([new Uint8Array(pdf)], 'sample.pdf', { type: 'application/pdf' })]);
    await waitFor(() => panel.textContent?.includes('第三章 远方') ?? false);
    expect(panel.textContent).toContain('新增数量：1 章');
    expect(panel.textContent).toContain('可以追加');
    panel.querySelector<HTMLButtonElement>('.bf-update-confirm')!.click();
    await waitFor(() => updatePanel(root).textContent?.includes('已追加的更新') ?? false);
    const titles = await worldInvoke('shelf')('chapters', [key]) as { items: Array<{ title: string }> };
    expect(titles.items.map((c) => c.title)).toEqual(['第一章 海边的信', '第二章 回信', '第三章 远方']);
  });

  it('supports preview, manual start correction, cancel, unread undo and blocking errors through the real detail DOM', async () => {
    // Long book ending at chapter 1000 so a new volume restarting at 1 is the
    // manual-seam case.
    const key = await importBook('卷重启原书', bookText(999, 1000));
    await readAll(key);
    const root = await mount('shelf');
    await openBook(root, key);
    const panel = await expandUpdate(root);
    const input = panel.querySelector<HTMLInputElement>('input[type=file]')!;

    // Invalid file type is reported inline without touching the book.
    attach(input, [new File(['abc'], 'notes.mobi', { type: 'application/octet-stream' })]);
    await settle(60);
    expect(panel.querySelector('.bf-update-error')?.textContent).toContain('TXT / Markdown / EPUB / PDF');
    // Missing/unknown text (no chapters) previews as nothing new.
    attach(input, [txtFile('empty.txt', '这是没有章节编号的普通文字。')]);
    await settle(100);
    expect(panel.textContent).toContain('没有新章节');
    expect(panel.querySelector<HTMLButtonElement>('.bf-update-confirm')!.disabled).toBe(true);
    // Seam conflict: blocked; confirm disabled.
    attach(input, [txtFile('conflict.txt', `第1000章 章节1000\n\n${chapterBody('完全不同的正文', 300)}`)]);
    await settle(100);
    expect(panel.textContent).toContain('无法追加');
    expect(panel.textContent).toContain('衔接处同名章节正文不同');
    expect(panel.querySelector<HTMLButtonElement>('.bf-update-confirm')!.disabled).toBe(true);
    expect(((await worldInvoke('shelf')('book', [key])) as { book: { totalSegments: number } }).book.totalSegments).toBe(2);

    // Cancel clears the preview; the book is unchanged.
    const cancel = panel.querySelector<HTMLButtonElement>('.bf-update-cancel')!;
    cancel.click();
    await settle(100);
    expect(panel.querySelector('.bf-update-preview')).toBeNull();
    expect(panel.textContent).toContain('已取消预览');
    expect(((await worldInvoke('shelf')('book', [key])) as { book: { totalSegments: number } }).book.totalSegments).toBe(2);

    // Manual start correction: new-volume restart needs confirmation and the
    // user can choose which new chapter starts the append.
    const restarted = `第1章 新卷开篇\n\n${chapterBody('新卷1')}\n\n第2章 新卷二\n\n${chapterBody('新卷2')}`;
    attach(input, [txtFile('restart.txt', restarted)]);
    await settle(100);
    expect(panel.textContent).toContain('需要你确认');
    expect(panel.textContent).toContain('新卷重新编号');
    const startSelect = panel.querySelector<HTMLSelectElement>('.bf-update-start')!;
    expect(startSelect).not.toBeNull();
    expect(startSelect.options).toHaveLength(3);
    // Correct: begin at the second new chapter (detected order 1).
    startSelect.value = '1';
    startSelect.dispatchEvent(new Event('change'));
    await settle(120);
    const reselected = panel.querySelector<HTMLSelectElement>('.bf-update-start')!;
    expect(reselected.value).toBe('1');
    // After correction the new-chapter list contains only the chosen chapter
    // (with the leading chapter skipped), and the volume warning is gone.
    expect(reselected.options).toHaveLength(2);
    expect(panel.textContent).toContain('第2章 新卷二');
    expect(panel.textContent).not.toContain('新卷重新编号');
    expect(panel.textContent).not.toContain('第1章 新卷开篇');
    const confirmRestart = panel.querySelector<HTMLButtonElement>('.bf-update-confirm')!;
    expect(confirmRestart.disabled).toBe(false);
    // "Needs confirmation" decision asks the user before appending.
    confirmations.length = 0;
    confirmAnswer = true;
    confirmRestart.click();
    await settle(180);
    expect(confirmations).toHaveLength(1);
    // Confirming re-renders the book detail (onChange -> showBook); the panel
    // stays open and is a fresh DOM node, so re-query it.
    const panelAfter = updatePanel(root);
    expect(panelAfter.hidden).toBe(false);
    expect(panelAfter.querySelector('.bf-update-preview')).toBeNull();
    const titles = await worldInvoke('shelf')('chapters', [key]) as { items: Array<{ title: string }> };
    expect(titles.items.map((c) => c.title)).toContain('第2章 新卷二');
    expect(titles.items.map((c) => c.title)).not.toContain('第1章 新卷开篇');

    // The appended chapters are still unread: undo is offered and works.
    const undoButton = panelAfter.querySelector<HTMLButtonElement>('.bf-update-undo')!;
    expect(undoButton).not.toBeNull();
    expect(undoButton.disabled).toBe(false);
    confirmAnswer = true;
    confirmations.length = 0;
    undoButton.click();
    await settle(180);
    expect(confirmations).toHaveLength(1);
    const panelAfterUndo = updatePanel(root);
    expect(panelAfterUndo.textContent).not.toContain('已追加的更新');
    const afterUndo = await worldInvoke('shelf')('book', [key]) as { book: { totalSegments: number } };
    expect(afterUndo.book.totalSegments).toBe(2);
    expect(host.events.filter((e) => String(e.type).startsWith('bookfish.') && e.type !== 'bookfish.started')).toEqual([]);
  });

  it('binds operations to the current book, clears old files and callbacks on book switch/return, and starts collapsed again', async () => {
    const keyA = await importBook('甲书', bookText(1, 2));
    const keyB = await importBook('乙书', bookText(1, 2));
    await readAll(keyA);
    await readAll(keyB);
    const root = await mount('shelf');
    await openBook(root, keyA);
    // Preview a file for book A, then switch to book B before confirming.
    const panelA = await expandUpdate(root);
    attach(panelA.querySelector<HTMLInputElement>('input[type=file]')!, [txtFile('a-new.txt', bookText(3, 4))]);
    await settle(120);
    expect(panelA.textContent).toContain('第3章 章节3');
    const pendingA = (await worldInvoke('shelf')('book_update_state', [keyA]) as { pending: unknown }).pending;
    expect(pendingA).not.toBeNull();

    // Switching to another book disposes the old panel, starts collapsed, and
    // shows only book B's panel (no stale preview from A).
    await openBook(root, keyB);
    const toggleB = updateToggle(root);
    expect(toggleB.getAttribute('aria-expanded')).toBe('false');
    const panelB = updatePanel(root);
    expect(panelB.hidden).toBe(true);
    expect(panelB.querySelector('input[type=file]')).toBeNull();
    expect(panelB.textContent).toBe('');
    expect(panelB.textContent).not.toContain('第3章 章节3');
    expect(root.querySelectorAll('.bf-update')).toHaveLength(1);
    expect(root.querySelectorAll('[data-action=update-book]')).toHaveLength(1);

    // Expanding B and choosing a file only affects B.
    toggleB.click();
    await settle(80);
    attach(panelB.querySelector<HTMLInputElement>('input[type=file]')!, [txtFile('b-new.txt', bookText(3, 3))]);
    await settle(120);
    // B has a one-chapter preview; A's pending preview is unchanged (still 2).
    const stateA = await worldInvoke('shelf')('book_update_state', [keyA]) as { pending: { preview: { newChapterCount: number } } | null };
    expect(stateA.pending?.preview.newChapterCount).toBe(2);
    const stateB = await worldInvoke('shelf')('book_update_state', [keyB]) as { pending: { preview: { newChapterCount: number } } | null };
    expect(stateB.pending?.preview.newChapterCount).toBe(1);
    // Confirm on B appends only to B.
    panelB.querySelector<HTMLButtonElement>('.bf-update-confirm')!.click();
    await settle(180);
    expect(((await worldInvoke('shelf')('book', [keyB])) as { book: { totalSegments: number } }).book.totalSegments).toBe(3);
    expect(((await worldInvoke('shelf')('book', [keyA])) as { book: { totalSegments: number } }).book.totalSegments).toBe(2);

    // Returning to book A later starts collapsed (the open state was one-shot)
    // and shows A's own pending preview only after expanding.
    await openBook(root, keyA);
    expect(updateToggle(root).getAttribute('aria-expanded')).toBe('false');
    expect(updatePanel(root).hidden).toBe(true);
    const panelA2 = await expandUpdate(root);
    expect(panelA2.querySelector('.bf-update-preview')?.textContent).toContain('第3章 章节3');
    expect(panelA2.querySelector('.bf-update-preview')?.textContent).toContain('第4章 章节4');
    // Cancel A's stale preview so nothing is left behind.
    confirmAnswer = true;
    panelA2.querySelector<HTMLButtonElement>('.bf-update-cancel')!.click();
    await settle(120);
    expect((await worldInvoke('shelf')('book_update_state', [keyA]) as { pending: unknown }).pending).toBeNull();
    expect(host.events.filter((e) => String(e.type).startsWith('bookfish.') && e.type !== 'bookfish.started')).toEqual([]);
  });

  it('keeps the update button for plain downloaded books and binds its panel', async () => {
    const plainKey = importDownloaded(2);
    const root = await mount('shelf');
    await openBook(root, plainKey);
    expect(actionLabels(root)).toContain('更新这本书');
    expect(updateToggle(root).getAttribute('aria-controls')).toBe(updatePanel(root).id);
  });

  it('labels the button and panel in English as "Update this book"', async () => {
    const key = await importBook('English book', bookText(1, 2));
    await readAll(key);
    const root = await mount('shelf', 'en');
    root.querySelector('.bf')!.dispatchEvent(new CustomEvent('bookfish-book', { bubbles: true, detail: { key } }));
    await settle(80);
    const buttons = [...root.querySelectorAll<HTMLButtonElement>('button')];
    const toggles = buttons.filter((b) => b.textContent === 'Update this book');
    expect(toggles).toHaveLength(1);
    const toggle = toggles[0]!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    const panelId = toggle.getAttribute('aria-controls')!;
    const panel = root.querySelector<HTMLElement>(`#${CSS.escape(panelId)}`)!;
    expect(panel.hidden).toBe(true);
    toggle.click();
    await settle(80);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(panel.hidden).toBe(false);
    expect(panel.textContent).toContain('Append new chapters');
    expect(panel.textContent).toContain('TXT / Markdown');
    expect(panel.querySelector('input[type=file]')).not.toBeNull();
    // English action row order: it sits just before "Remove this book".
    const labels = [...root.querySelector('.detail-actions')!.querySelectorAll('button')].map((b) => b.textContent);
    expect(labels.indexOf('Update this book')).toBe(labels.indexOf('Remove this book') - 1);
  });
});

describe('mountBookUpdate standalone controls', () => {
  it('starts collapsed with no DOM content, exposes setExpanded/isExpanded and setTitle, and disposes cleanly', async () => {
    const key = await importBook('独立书', bookText(1, 2));
    await readAll(key);
    const root = document.createElement('div'); document.body.append(root);
    const calls: string[] = [];
    const toggles: boolean[] = [];
    const handle = mountBookUpdate({
      root, panelId: 'shelf', language: 'en', signal: controller.signal,
      invoke: async (method: string, args: unknown[] = []) => { calls.push(method); return world.webUi!('en').invoke!('shelf', method, args); },
      ui: { confirm: async () => true } as never,
    } as unknown as WebUiPanelContext, (_zh, en) => en, key, { onToggle: (v) => toggles.push(v) });
    dispose = () => handle.dispose();
    root.append(handle.root);
    expect(handle.isExpanded()).toBe(false);
    expect(handle.root.hidden).toBe(true);
    expect(handle.root.textContent).toBe('');
    expect(calls).toEqual([]);
    handle.setTitle('Standalone book');
    handle.setExpanded(true);
    await settle(60);
    expect(handle.isExpanded()).toBe(true);
    expect(handle.root.hidden).toBe(false);
    expect(handle.root.textContent).toContain('Append new chapters');
    expect(calls).toContain('book_update_state');
    expect(handle.root.textContent).toContain('TXT / Markdown');
    handle.setExpanded(false);
    expect(handle.isExpanded()).toBe(false);
    expect(handle.root.hidden).toBe(true);
    expect(toggles).toEqual([true, false]);
    handle.dispose();
    dispose = undefined;
    expect(handle.root.isConnected).toBe(false);
    // No writes happened through expand/collapse.
    expect(calls.filter((m) => m !== 'book_update_state')).toEqual([]);
  });

  it('a stale panel handle is disposed on book switch and cannot carry state into the next book', async () => {
    const keyA = await importBook('甲书', bookText(1, 2));
    const keyB = await importBook('乙书', bookText(1, 2));
    await readAll(keyA);
    await readAll(keyB);
    const root = await mount('shelf');
    await openBook(root, keyA);
    const panelA = await expandUpdate(root);
    const toggleA = updateToggle(root);
    expect(toggleA.getAttribute('aria-expanded')).toBe('true');
    // Switch book while A's panel is open: A is disposed, B starts collapsed.
    await openBook(root, keyB);
    expect(panelA.isConnected).toBe(false);
    expect(toggleA.isConnected).toBe(false);
    const toggleB = updateToggle(root);
    expect(toggleB.getAttribute('aria-expanded')).toBe('false');
    const panelB = updatePanel(root);
    expect(panelB.hidden).toBe(true);
    // The old book's toggle no longer affects the current detail.
    toggleA.click();
    await settle(40);
    expect(updateToggle(root).getAttribute('aria-expanded')).toBe('false');
    expect(updatePanel(root).hidden).toBe(true);
    // No duplicate ids remain in the document after switching.
    const ids = [...document.querySelectorAll('[id]')].map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
