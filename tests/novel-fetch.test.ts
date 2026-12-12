import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NovelFetches, downloadTimeoutMsFor, isAbridgedEdition, type NovelEngineLike, type NovelImporter } from '../src/novel-fetch.ts';
import { assessNovelDownload, type CatalogChapter, type DownloadChapterFile } from './fixtures/legacy-novel-integrity.ts';
import type { NovelSearchCandidate } from '../src/novel-match.ts';
import type { NovelDownloadResult, NovelEngineAvailability } from '../src/novel-engine.ts';
import type { NovelPageProbe } from '../src/novel-probe.ts';

const dirs: string[] = [];
function workDir() { const dir = mkdtempSync(join(tmpdir(), 'bookfish-novel-')); dirs.push(dir); return dir; }
afterAll(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });

const candidate: NovelSearchCandidate = {
  title: '海边的信', author: '小鱼', url: 'https://www.biquge365.net/book/1/',
  source: { id: 8, name: '笔趣阁365' }, revision: 'abcdef1234567890', latestChapter: '第3章', lastUpdateTime: '11-09',
};

function catalog(count = 3): CatalogChapter[] {
  return Array.from({ length: count }, (_, index) => ({ order: index + 1, title: `第${index + 1}章 海边来信`, url: `https://www.biquge365.net/chapter/1/${index + 1}.html` }));
}
function files(count = 3): DownloadChapterFile[] {
  return catalog(count).map((chapter) => ({ order: chapter.order, title: chapter.title, text: `${chapter.title}\n\n　　${'海风吹过码头，小鱼取出一封信。'.repeat(8)}\n` }));
}
function result(list = files()): NovelDownloadResult {
  return { taskDir: workDir(), downloadDir: join(tmpdir(), 'unused'), files: list, exitCode: 0, stderrTail: '' };
}

class FakeEngine implements NovelEngineLike {
  calls: string[] = [];
  catalogAfter: CatalogChapter[] | undefined;
  downloadFiles = files();
  downloadBlock?: Promise<void>;
  downloadDir = mkdtempSync(join(tmpdir(), 'bookfish-download-'));
  resumeWith?: string;
  onToc?: (call: number) => CatalogChapter[];
  availability(): NovelEngineAvailability { return { available: true, engineDir: '/engine', version: '1.12.0', bridge: 'package' }; }
  async search(_query: string, _options?: { onProgress?: (done: number, total: number, sourceId: number) => void }) { return [candidate]; }
  async toc(_url?: string): Promise<CatalogChapter[]> {
    this.calls.push('toc');
    const count = this.calls.filter((call) => call === 'toc').length;
    return this.onToc ? this.onToc(count) : catalog();
  }
  async download(_candidate: NovelSearchCandidate, options?: { onDownloadDir?: (downloadDir: string) => void }): Promise<NovelDownloadResult> {
    this.calls.push('download');
    if (this.downloadBlock) await this.downloadBlock;
    options?.onDownloadDir?.(this.downloadDir);
    for (const file of this.downloadFiles) writeFileSync(join(this.downloadDir, `${file.order}_${file.title}.txt`), file.text, 'utf8');
    return { ...result(this.downloadFiles), downloadDir: this.downloadDir };
  }
  async resume(_candidate: NovelSearchCandidate, options: { downloadDir: string }): Promise<NovelDownloadResult> {
    this.calls.push('resume');
    this.resumeWith = options.downloadDir;
    for (const file of this.downloadFiles) writeFileSync(join(options.downloadDir, `${file.order}_${file.title}.txt`), file.text, 'utf8');
    return { ...result(this.downloadFiles), downloadDir: options.downloadDir };
  }
  preflight(identity: { title: string; author: string; sourceId: number; sourceName: string; bookUrl: string }, list: CatalogChapter[]) {
    return assessNovelDownload({ book: identity, catalog: list, files: [], catalogOnly: true });
  }
}

function setup(engine = new FakeEngine(), probe: NovelPageProbe | null = null) {
  const imported: string[] = [];
  const importer: NovelImporter = (_file, metadata) => {
    imported.push(metadata.filename);
    return { duplicate: false, book: { key: 'book-key', title: metadata.title, author: metadata.author, totalChars: 1000, identifiedChapters: 3 } };
  };
  const manager = new NovelFetches(engine, importer, { workDir: workDir(), pageProbe: probe });
  return { manager, engine, imported };
}

async function waitFor(manager: NovelFetches, id: string, states: string[]) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const task = manager.get(id);
    if (states.includes(task.state)) return task;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${states.join('/')}: ${manager.get(id).state}`);
}

async function waitForSearch(manager: NovelFetches, id: string) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const status = manager.searchStatus(id);
    if (status.state === 'complete' || status.state === 'failed') return status;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('search job did not finish');
}

describe('novel fetch task manager', () => {
  it('imports exactly once after every check passes', async () => {
    const { manager, imported } = setup();
    const start = manager.start(candidate);
    const done = await waitFor(manager, start.id, ['complete', 'failed']);
    expect(done.state).toBe('complete');
    expect(done.bookKey).toBe('book-key');
    expect(done.percent).toBe(100);
    expect(imported).toHaveLength(1);
  });

  it('imports a manually requested readable partial with unified N3 evidence', async () => {
    const engine = new FakeEngine(); engine.downloadFiles = files(2);
    const { manager, imported } = setup(engine);
    const done = await waitFor(manager, manager.start(candidate).id, ['complete', 'failed']);
    expect(done.state).toBe('complete');
    expect(done.integrity?.state).toBe('N3_CONFIRMED_PARTIAL');
    expect(imported).toHaveLength(1);
  });

  it('falls back to another exact source after validation failure', async () => {
    const alternative: NovelSearchCandidate = {
      ...candidate,
      url: 'https://www.yeudusk.com/book/2/',
      source: { id: 7, name: '阅读库' },
      revision: 'fedcba0987654321',
    };
    class FallbackEngine extends FakeEngine {
      override async search(): Promise<NovelSearchCandidate[]> { return [candidate, alternative]; }
      override async download(input: NovelSearchCandidate, options?: { onDownloadDir?: (downloadDir: string) => void }): Promise<NovelDownloadResult> {
        if (input.url !== alternative.url) throw new Error('source transport unavailable');
        this.downloadFiles = files();
        return super.download(input, options);
      }
    }
    const { manager, imported } = setup(new FallbackEngine());
    const done = await waitFor(manager, manager.start(candidate).id, ['complete', 'failed']);
    expect(done.state).toBe('complete');
    expect(done.source.id).toBe(7);
    expect(done.warnings.some((warning) => warning.code === 'source_fallback')).toBe(true);
    expect(imported).toHaveLength(1);
  });

  it('reaches a lower-ranked source when several catalogs fail the gate', async () => {
    // The clean edition of a book can sit well past the second fallback (香书小说
    // was 6th by source rank for 凡人修仙传), so the manager must widen the budget.
    const alternates = [
      { id: 7, url: 'https://www.yeudusk.com/book/2/' },
      { id: 9, url: 'https://www.d8zw.com/0/102/' },
      { id: 12, url: 'https://www.xbiquge.info/0/102/' },
      { id: 1, url: 'https://www.ibiqugu.net/5/5395/' },
    ].map(({ id, url }) => ({
      ...candidate,
      url,
      source: { id, name: `source-${id}` },
      revision: String(id).padStart(16, '0'),
    }));
    const clean = alternates[3]!;
    class WideEngine extends FakeEngine {
      override async search(): Promise<NovelSearchCandidate[]> { return [candidate, ...alternates]; }
      override async toc(url?: string): Promise<CatalogChapter[]> {
        this.calls.push('toc');
        const base = catalog(3);
        if (url !== clean.url) throw new Error('catalog transport unavailable');
        return base;
      }
    }
    const { manager, imported } = setup(new WideEngine());
    const done = await waitFor(manager, manager.start(candidate).id, ['complete', 'failed']);
    expect(done.state).toBe('complete');
    expect(done.source.id).toBe(1);
    expect(done.warnings.filter((warning) => warning.code === 'source_fallback').length).toBeGreaterThanOrEqual(4);
    expect(imported).toHaveLength(1);
  });

  it('retains a mixed catalog and sends acquired bodies to unified review', async () => {
    const mixed = [...catalog(3), { order: 4, title: '第一章 另一个版本', url: 'https://www.biquge365.net/chapter/1/x.html' }];
    const engine = new FakeEngine(); engine.onToc = () => mixed;
    const { manager, imported } = setup(engine);
    const done = await waitFor(manager, manager.start(candidate).id, ['complete', 'failed']);
    expect(done.state).toBe('complete');
    expect(done.integrity?.state).toBe('N3_CONFIRMED_PARTIAL');
    expect(engine.calls).toContain('download');
    expect(imported).toHaveLength(1);
  });

  it('retains source catalog changes as unified review evidence', async () => {
    const engine = new FakeEngine();
    engine.onToc = (call) => call === 1 ? catalog() : [...catalog(2), { order: 3, title: '第3章 新版本', url: 'https://www.biquge365.net/chapter/1/new.html' }];
    const { manager, imported } = setup(engine);
    const done = await waitFor(manager, manager.start(candidate).id, ['complete', 'failed']);
    expect(done.state).toBe('complete');
    expect(done.integrity?.state).not.toBe('N0_NORMAL');
    expect(imported).toHaveLength(1);
  });

  it('scales the CLI download timeout with catalog length', () => {
    expect(downloadTimeoutMsFor(9)).toBe(30 * 60_000);
    expect(downloadTimeoutMsFor(3406)).toBeGreaterThan(50 * 60_000);
    expect(downloadTimeoutMsFor(3406)).toBeLessThan(60 * 60_000);
    expect(downloadTimeoutMsFor(100_000)).toBe(2 * 60 * 60_000);
  });

  it('treats an unavailable page probe as a warning, not a rejection', async () => {
    const probe: NovelPageProbe = { name: 'unavailable', probe: async () => [{ code: 'page_probe_unavailable', message: 'source timed out' }] };
    const { manager, imported } = setup(new FakeEngine(), probe);
    const done = await waitFor(manager, manager.start(candidate).id, ['complete', 'failed']);
    expect(done.state).toBe('complete');
    expect(done.issueCount).toBe(0);
    expect(done.warningCount).toBeGreaterThan(0);
    expect(imported).toHaveLength(1);
  });

  it('keeps readable manual partial when the page probe directly proves a missing page', async () => {
    const probe: NovelPageProbe = { name: 'fake', probe: async () => [{ code: 'page_probe_missing_page', message: 'missing', chapter: 2 }] };
    const { manager, imported } = setup(new FakeEngine(), probe);
    const done = await waitFor(manager, manager.start(candidate).id, ['complete', 'failed']);
    expect(done.state).toBe('complete');
    expect(done.integrity?.state).toBe('N3_CONFIRMED_PARTIAL');
    expect(done.issues.map((issue) => issue.code)).toContain('page_probe_missing_page');
    expect(imported).toHaveLength(1);
  });

  it('cancels a queued task without importing it', async () => {
    const engine = new FakeEngine(); let release!: () => void; engine.downloadBlock = new Promise<void>((resolve) => { release = resolve; });
    const { manager, imported } = setup(engine);
    const first = manager.start(candidate);
    const second = manager.start({ ...candidate, url: 'https://www.biquge365.net/book/2/', revision: 'fedcba0987654321' });
    expect(second.state).toBe('queued');
    const cancelled = manager.cancel(second.id);
    expect(cancelled.state).toBe('cancelled');
    release();
    const done = await waitFor(manager, first.id, ['complete', 'failed']);
    expect(done.state).toBe('complete');
    expect(manager.get(second.id).state).toBe('cancelled');
    expect(imported).toHaveLength(1);
  });

  it('accepts a long catalog with a few numbering typos and records warnings', async () => {
    const longCatalog: CatalogChapter[] = Array.from({ length: 100 }, (_, index) => {
      const order = index + 1;
      return { order, title: order === 50 ? '第49章 别名甲' : `第${order}章 测试章节${order}`, url: `https://www.biquge365.net/chapter/1/${order}.html` };
    });
    const longFiles: DownloadChapterFile[] = longCatalog.map((chapter) => ({ order: chapter.order, title: chapter.title, text: `${chapter.title}\n\n　　${'海风吹过码头，小鱼取出一封信。'.repeat(8)}\n` }));
    const engine = new FakeEngine(); engine.onToc = () => longCatalog; engine.downloadFiles = longFiles;
    const { manager, imported } = setup(engine);
    const done = await waitFor(manager, manager.start(candidate).id, ['complete', 'failed']);
    expect(done.state).toBe('complete');
    expect(done.integrity?.state).not.toBe('N0_NORMAL');
    expect(done.issues).toEqual([]);
    expect(imported).toHaveLength(1);
  });

  it('reviews acquired bodies after the engine deadline instead of discarding them', async () => {
    class TimeoutEngine extends FakeEngine {
      override async download(): Promise<NovelDownloadResult> {
        this.calls.push('download');
        for (const file of this.downloadFiles) writeFileSync(join(this.downloadDir, `${file.order}_${file.title}.txt`), file.text, 'utf8');
        return { ...result(this.downloadFiles), downloadDir: this.downloadDir, exitCode: 124, stderrTail: 'Timed out after 90000 ms', timedOut: true };
      }
    }
    const engine = new TimeoutEngine();
    const { manager, imported } = setup(engine);
    const done = await waitFor(manager, manager.start(candidate).id, ['complete', 'failed']);
    expect(done.state).toBe('complete');
    expect(done.warnings.map((warning) => warning.code)).toContain('download_timed_out');
    expect(done.integrity?.state).not.toBe('N4_UNUSABLE');
    expect(imported).toHaveLength(1);
  });

  it('resumes a partial download instead of starting over', async () => {
    const engine = new FakeEngine(); engine.downloadFiles = files(2);
    const { manager, imported } = setup(engine);
    const first = await waitFor(manager, manager.start(candidate, 'autonomous').id, ['complete', 'failed']);
    expect(first.state).toBe('failed');
    const firstDir = engine.downloadDir;
    engine.downloadFiles = files(3);
    const second = manager.start(candidate);
    const done = await waitFor(manager, second.id, ['complete', 'failed']);
    expect(done.state).toBe('complete');
    expect(engine.calls).toContain('resume');
    expect(engine.resumeWith).toBe(firstDir);
    expect(imported).toHaveLength(1);
  });

  it('resumes from the persisted index after a manager restart', async () => {
    const work = workDir();
    const importer: NovelImporter = () => ({ duplicate: false, book: { key: 'book-key', title: '海边的信', author: '小鱼', totalChars: 1000, identifiedChapters: 3 } });
    const firstEngine = new FakeEngine(); firstEngine.downloadFiles = files(2);
    const first = new NovelFetches(firstEngine, importer, { workDir: work, pageProbe: null });
    expect((await waitFor(first, first.start(candidate, 'autonomous').id, ['failed'])).state).toBe('failed');
    expect(first.status().resumable[0]?.title).toBe('海边的信');
    const secondEngine = new FakeEngine();
    // Distinct bodies keep this test on the whole-book path; identical bodies
    // are correctly confirmed duplicates (N3) and intentionally keep resume.
    secondEngine.downloadFiles = files(3).map((file) => ({ ...file, text: `${file.title}\n\n　　${'海风吹过码头，小鱼取出一封信。'.repeat(8)}　　第${file.order}章的新线索。\n` }));
    const second = new NovelFetches(secondEngine, importer, { workDir: work, pageProbe: null });
    expect(second.status().resumable).toHaveLength(1);
    expect((await waitFor(second, second.start(candidate).id, ['complete'])).state).toBe('complete');
    expect(secondEngine.calls).toContain('resume');
    expect(secondEngine.resumeWith).toBe(firstEngine.downloadDir);
    expect(second.status().resumable).toHaveLength(0);
  });

  it('scans a resumable folder once and refreshes after the next task touches it', async () => {
    const engine = new FakeEngine(); engine.downloadFiles = files(2);
    const importer: NovelImporter = () => ({ duplicate: false, book: { key: 'book-key', title: '海边的信', author: '小鱼', totalChars: 1000, identifiedChapters: 3 } });
    const manager = new NovelFetches(engine, importer, { workDir: workDir(), pageProbe: null });
    expect((await waitFor(manager, manager.start(candidate, 'autonomous').id, ['failed'])).state).toBe('failed');
    expect(manager.status().resumable[0]?.downloadedChapters).toBe(2);
    writeFileSync(join(engine.downloadDir, '3_第3章 海边来信.txt'), '风吹过海面。'.repeat(20), 'utf8');
    // An inactive download folder does not change on its own; repeated panel
    // polls must reuse the count instead of walking thousands of files again.
    expect(manager.status().resumable[0]?.downloadedChapters).toBe(2);
    // A new attempt invalidates the cached count; after it fails, the next
    // status rescans the folder and sees the extra chapter.
    expect((await waitFor(manager, manager.start(candidate, 'autonomous').id, ['failed'])).state).toBe('failed');
    expect(manager.status().resumable[0]?.downloadedChapters).toBe(3);
  });

  it('hides earlier failed attempts for the same title when another source is tried', async () => {
    const engine = new FakeEngine();
    engine.downloadFiles = files(2);
    const { manager } = setup(engine);
    const first = await waitFor(manager, manager.start(candidate, 'autonomous').id, ['complete', 'failed']);
    expect(first.state).toBe('failed');
    engine.downloadFiles = files(3);
    const second = manager.start({ ...candidate, source: { id: 9, name: '第八中文网' }, url: 'https://www.d8zw.com/0/109/', revision: '1111111111111111' });
    const visible = manager.status().tasks.map((task) => task.id);
    expect(visible).toContain(second.id);
    expect(visible).not.toContain(first.id);
  });

  it('reports real per-source search progress and returns candidates', async () => {
    const engine = new FakeEngine();
    engine.search = async (_query: string, options?: { onProgress?: (done: number, total: number, sourceId: number) => void }) => {
      options?.onProgress?.(1, 2, 8);
      await new Promise((resolve) => setTimeout(resolve, 25));
      return [candidate];
    };
    const { manager } = setup(engine);
    const started = manager.startSearch('海边的信', '小鱼');
    expect(started.state).toBe('searching');
    const midway = manager.searchStatus(started.id);
    expect(midway.completed).toBe(1);
    expect(midway.total).toBe(2);
    for (let attempt = 0; attempt < 100; attempt++) {
      const status = manager.searchStatus(started.id);
      if (status.state !== 'searching') {
        expect(status.state).toBe('complete');
        expect(status.completed).toBe(status.total);
        expect(status.candidates?.[0]?.title).toBe('海边的信');
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('search job did not finish');
  });

  it('validates every exact candidate before listing search results and hides the rest', async () => {
    const engine = new FakeEngine();
    const bad = { ...candidate, url: 'https://www.biquge365.net/book/2/', revision: '2222222222222222' };
    const mismatched = { ...candidate, title: '海边的信号', url: 'https://www.biquge365.net/book/3/', revision: '3333333333333333' };
    engine.search = async () => [candidate, bad, mismatched];
    engine.onToc = (call) => call === 2 ? [...catalog(3), { order: 4, title: '第一章 另一个版本', url: 'https://www.biquge365.net/chapter/1/x.html' }] : catalog();
    const { manager, imported } = setup(engine);
    const started = manager.startSearch('海边的信', '小鱼', { validate: true });
    expect(started.state).toBe('searching');
    expect(started.checkTotal).toBe(0);
    const done = await waitForSearch(manager, started.id);
    expect(done.state).toBe('complete');
    expect(done.candidates?.map((entry) => entry.url)).toEqual([candidate.url, bad.url]);
    expect(done.candidates?.[0]?.check).toMatchObject({ ok: true, chapters: 3 });
    expect(done.checked).toBe(2);
    expect(done.checkTotal).toBe(2);
    expect(done.hidden).toBe(1);
    expect(engine.calls).not.toContain('download');
    expect(imported).toHaveLength(0);
  });

  it('keeps a structurally suspicious catalog visible for later body review', async () => {
    const engine = new FakeEngine();
    engine.onToc = () => [...catalog(3), { order: 4, title: '第一章 另一个版本', url: 'https://www.biquge365.net/chapter/1/x.html' }];
    const { manager } = setup(engine);
    const done = await waitForSearch(manager, manager.startSearch('海边的信', '小鱼', { validate: true }).id);
    expect(done.state).toBe('complete');
    expect(done.candidates).toHaveLength(1);
    expect(done.hidden).toBe(0);
  });

  it('suggests the full title when a short query has no exact match', async () => {
    const engine = new FakeEngine();
    const full = { ...candidate, title: '重生之女将星', author: '千山茶客', url: 'https://www.biquge365.net/book/9/', revision: '9999999999999999' };
    engine.search = async () => [full];
    const { manager } = setup(engine);
    const done = await waitForSearch(manager, manager.startSearch('女将星', '').id);
    expect(done.candidates).toEqual([]);
    expect(done.suggestions).toHaveLength(1);
    expect(done.suggestions?.[0]).toMatchObject({ title: '重生之女将星', author: '千山茶客', sources: 1 });
  });

  it('keeps shorter editions visible with advisory chapter-count hints', async () => {
    const engine = new FakeEngine();
    const stub = { ...candidate, url: 'https://www.biquge365.net/book/9/', revision: '1111111111111111' };
    const full = { ...candidate, url: 'https://www.biquge365.net/book/21/', revision: '2222222222222222' };
    engine.search = async () => [stub, full];
    engine.toc = async (url: string) => (url.includes('/book/9/') ? catalog(4) : catalog(1200));
    const { manager } = setup(engine);
    const done = await waitForSearch(manager, manager.startSearch('海边的信', '小鱼', { validate: true }).id);
    expect(done.candidates?.map((entry) => entry.url)).toEqual([stub.url, full.url]);
    expect(done.abridged).toHaveLength(1);
    expect(done.hidden).toBe(0);
  });

  it('keeps identity-independent chapter-count hints without hiding other authors', async () => {
    const engine = new FakeEngine();
    const stub = { ...candidate, author: '别的作者', url: 'https://www.biquge365.net/book/9/', revision: '1111111111111111' };
    const full = { ...candidate, url: 'https://www.biquge365.net/book/21/', revision: '2222222222222222' };
    engine.search = async () => [stub, full];
    engine.toc = async (url: string) => (url.includes('/book/9/') ? catalog(4) : catalog(1200));
    const { manager } = setup(engine);
    const done = await waitForSearch(manager, manager.startSearch('海边的信', '', { validate: true }).id);
    expect(done.candidates?.map((entry) => entry.author)).toEqual(['别的作者', '小鱼']);
    expect(done.abridged).toHaveLength(1);
  });

  it('keeps all acquired catalogs eligible for unified body review', async () => {
    const engine = new FakeEngine();
    const stub = { ...candidate, url: 'https://www.biquge365.net/book/9/', revision: '1111111111111111' };
    const broken = { ...candidate, url: 'https://www.biquge365.net/book/21/', revision: '2222222222222222' };
    engine.search = async () => [stub, broken];
    engine.toc = async (url: string) => {
      if (url.includes('/book/9/')) return catalog(4);
      const list = catalog(1200);
      // A duplicated link is unambiguous evidence of a bad edition (a same-volume
      // repeated *title* alone is now a bounded warning on long catalogs).
      list[1] = { ...list[1]!, url: list[0]!.url };
      return list;
    };
    const { manager } = setup(engine);
    const done = await waitForSearch(manager, manager.startSearch('海边的信', '小鱼', { validate: true }).id);
    expect(done.candidates).toHaveLength(2);
    expect(done.abridged).toHaveLength(1);
    expect(done.hidden).toBe(0);
  });

  it('does not call a short work abridged without a much larger edition', () => {
    expect(isAbridgedEdition(4, 4)).toBe(false);
    expect(isAbridgedEdition(4, 30)).toBe(false);
    expect(isAbridgedEdition(4, 2466)).toBe(true);
    expect(isAbridgedEdition(500, 2466)).toBe(false);
  });

  it('keeps autonomous searches unchecked so their own preflight still decides', async () => {
    const engine = new FakeEngine();
    const { manager } = setup(engine);
    const done = await waitForSearch(manager, manager.startSearch('海边的信', '小鱼').id);
    expect(done.state).toBe('complete');
    expect(done.candidates).toHaveLength(1);
    expect(engine.calls).not.toContain('toc');
  });

  it('refuses unsupported sources and non-book URLs from the UI', () => {
    const { manager } = setup();
    expect(() => manager.start({ ...candidate, source: { id: 99, name: 'other' }, url: 'https://unknown.example/book/1/' })).toThrow(/not a supported book page/u);
    expect(() => manager.start({ ...candidate, url: 'https://www.biquge365.net/chapter/1/1.html' })).toThrow(/not a supported book page/u);
    expect(() => manager.start({ ...candidate, url: 'https://evil.example/book/1/' })).toThrow(/not a supported book page/u);
  });
});
