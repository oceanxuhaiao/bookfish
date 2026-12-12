import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Library } from '../src/library.ts';
import { NovelFetches, type NovelEngineLike } from '../src/novel-fetch.ts';
import { NOVEL_SOURCE_IDS } from '../src/novel-sources.ts';
import type { NovelSearchCandidate } from '../src/novel-match.ts';
import type { CatalogChapter, DownloadChapterFile } from '../src/novel-text.ts';
import { assessNovelDownload } from './fixtures/legacy-novel-integrity.ts';

const directories: string[] = [], libraries: Library[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const library of libraries.splice(0)) library.close(); for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function temp() { const dir = mkdtempSync(join(tmpdir(), 'bf-phase1-novel-')); directories.push(dir); return dir; }
const candidate: NovelSearchCandidate = { title: '海边的信', author: '小鱼', url: 'https://www.biquge365.net/book/1/', source: { id: 8, name: '笔趣阁365' }, revision: 'abcdef1234567890', latestChapter: '', lastUpdateTime: '' };
const catalog: CatalogChapter[] = [1, 2, 3].map(n => ({ order: n, title: `第${n}章 来信${n}`, url: `https://www.biquge365.net/chapter/1/${n}.html` }));
const bodies = (): DownloadChapterFile[] => catalog.map(chapter => ({ order: chapter.order, title: chapter.title, text: `${chapter.title}\n${`海边第${chapter.order}天，有一封写给大肥鱼的信。`.repeat(30)}` }));
class Engine implements NovelEngineLike {
  downloaded = 0; preflights = 0; exitCode = 0; files = bodies(); tocCalls = 0; changedCatalog = false;
  availability() { return { available: true, engineDir: '/isolated-engine', version: '1.12.0', bridge: 'package' as const }; }
  async search() { return [candidate]; }
  async toc() { this.tocCalls++; return this.changedCatalog && this.tocCalls > 1 ? catalog.map((item, i) => i === 2 ? { ...item, title: '第3章 变更' } : item) : catalog; }
  preflight(): ReturnType<NovelEngineLike['preflight']> { this.preflights++; return { complete: false, issues: [{ code: 'catalog_duplicate_number', message: 'legacy rejection' }] }; }
  async download() { this.downloaded++; return { taskDir: temp(), downloadDir: temp(), files: this.files, exitCode: this.exitCode, stderrTail: '' }; }
}
function setup(engine = new Engine()) {
  const library = new Library({ dataDir: temp() }); library.open(); libraries.push(library);
  let imports = 0, scans = 0;
  const scan = library.processor.service.verifyDirectSync.bind(library.processor.service);
  library.processor.service.verifyDirectSync = input => { scans++; return scan(input); };
  const manager = new NovelFetches(engine, (file, metadata, options) => { imports++; return library.importFileBestEffort(metadata, file, options); }, {
    workDir: temp(), pageProbe: null, processFile(metadata, file, options) { return library.processFile(metadata, file, options); },
  });
  return { engine, library, manager, counts: () => ({ imports, scans }) };
}
async function terminal(manager: NovelFetches, id: string) {
  for (let i = 0; i < 150; i++) { const task = manager.get(id); if (['complete', 'failed', 'cancelled'].includes(task.state)) return task; await new Promise(resolve => setTimeout(resolve, 10)); }
  throw Error(`Task did not terminate: ${manager.get(id).state}`);
}
describe('Phase 1 real Library / UCI novel pipeline (transport fixture)', () => {
  it('ignores the obsolete preflight verdict, scans once and shelves using the exact persisted report', async () => {
    const { engine, manager, library, counts } = setup();
    const done = await terminal(manager, manager.start(candidate).id);
    expect(done.state).toBe('complete'); expect(engine.downloaded).toBe(1); expect(engine.preflights).toBe(0);
    expect(counts()).toEqual({ imports: 1, scans: 1 });
    expect(done.integrity?.state).toBe('N0_NORMAL'); expect(done.integrity?.completeBookStatus).toBe('UNVERIFIED');
    expect(library.list()).toHaveLength(1); expect(library.list()[0].integrity?.reportId).toBe(done.integrity?.reportId);
  });
  it('changes the old missing-chapter rejection to readable manual N3 admission', async () => {
    const engine = new Engine(); engine.files = bodies().slice(0, 2);
    const legacy = assessNovelDownload({ book: { title: candidate.title, author: candidate.author, sourceId: 8, sourceName: candidate.source.name, bookUrl: candidate.url }, catalog, files: engine.files });
    expect(legacy.complete).toBe(false); expect(legacy.issues.some(issue => issue.code === 'missing_chapter')).toBe(true);
    const { manager, library, counts } = setup(engine);
    const done = await terminal(manager, manager.start(candidate).id);
    expect(done.state).toBe('complete'); expect(done.integrity?.state).toBe('N3_CONFIRMED_PARTIAL');
    expect(done.integrity?.completeBookStatus).toBe('CONFIRMED_INCOMPLETE'); expect(library.list()).toHaveLength(1);
    expect(counts()).toEqual({ imports: 1, scans: 1 });
  });
  it('retains autonomous N3 until explicit partial import and does not queue reading', async () => {
    const engine = new Engine(); engine.files = bodies().slice(0, 2);
    const { manager, library, counts } = setup(engine);
    const done = await terminal(manager, manager.start(candidate, 'autonomous').id);
    expect(done.requiresPartialConfirmation).toBe(true); expect(done.integrity?.state).toBe('N3_CONFIRMED_PARTIAL');
    expect(existsSync(done.retainedFile!)).toBe(true); expect(library.list()).toHaveLength(0); expect(counts().imports).toBe(0);
    const imported = manager.importPartial(done.id); expect(imported.state).toBe('complete'); expect(library.list()).toHaveLength(1);
    expect(library.plan().items).toHaveLength(0); expect(counts().scans).toBe(1);
  });
  it('blocks N4 composed empty chapters while keeping original acquisition bytes', async () => {
    const engine = new Engine(); engine.files = bodies().map(file => ({ ...file, text: `${file.title}\n\n` }));
    const { manager, library, counts } = setup(engine);
    const done = await terminal(manager, manager.start(candidate).id);
    expect(done.state).toBe('failed'); expect(done.integrity?.state).toBe('N4_UNUSABLE');
    expect(existsSync(done.retainedFile!)).toBe(true); expect(library.list()).toHaveLength(0); expect(counts().imports).toBe(0);
  });
  it('restores durable partial confirmation after restart without reacquiring or auto-queuing', async () => {
    const engine = new Engine(); engine.files = bodies().slice(0, 2);
    const library = new Library({ dataDir: temp() }); library.open(); libraries.push(library);
    const workDir = temp(); let scans = 0;
    const scan = library.processor.service.verifyDirectSync.bind(library.processor.service);
    library.processor.service.verifyDirectSync = input => { scans++; return scan(input); };
    const importer = (file: string, metadata: {filename:string;title:string;author:string}, options?: import('../src/library.ts').LibraryImportOptions) => library.importFileBestEffort(metadata, file, options);
    const options = { workDir, pageProbe: null, processFile(metadata: {filename:string;title:string;author:string}, file: string, facts?: import('../src/library.ts').LibraryImportOptions) { return library.processFile(metadata, file, facts); } };
    const first = new NovelFetches(engine, importer, options);
    const retained = await terminal(first, first.start(candidate, 'autonomous').id);
    expect(retained.requiresPartialConfirmation).toBe(true); expect(engine.downloaded).toBe(1);
    const restartedEngine = new Engine();
    const second = new NovelFetches(restartedEngine, importer, options);
    expect(second.get(retained.id).requiresPartialConfirmation).toBe(true);
    expect(second.status().tasks.some(task => task.id === retained.id && task.requiresPartialConfirmation)).toBe(true);
    expect(second.importPartial(retained.id).state).toBe('complete');
    expect(restartedEngine.downloaded).toBe(0); expect(scans).toBe(1);
    expect(library.list()).toHaveLength(1); expect(library.plan().items).toHaveLength(0);
    expect(() => second.importPartial(retained.id)).toThrow(/confirmation/u);
  });
  it('keeps readable engine text as UNKNOWN when unified review itself fails', async () => {
    const engine = new Engine();
    const library = new Library({ dataDir: temp() }); library.open(); libraries.push(library);
    vi.spyOn(library.processor, 'processDirect').mockImplementation(() => { throw new Error('simulated unified review outage'); });
    const manager = new NovelFetches(engine, (file, metadata, options) => library.importFileBestEffort(metadata, file, options), {
      workDir: temp(), pageProbe: null, processFile: (metadata, file, options) => library.processFile(metadata, file, options),
    });
    const done = await terminal(manager, manager.start(candidate).id);
    expect(done.state).toBe('complete');
    expect(done.integrity).toBeUndefined();
    expect(done.warnings.map(warning => warning.code)).toContain('integrity_report_failed');
    expect(library.list()).toHaveLength(1);
    const book = library.list()[0]!;
    expect(book.integrity).toBeUndefined();
    expect(book.integrityUnavailable?.available).toBe(false);
    expect(book.completeness?.state).toBe('UNKNOWN');
    expect(book.completeness?.completeBookStatus).toBe('UNVERIFIED');
    expect(book.confirmedChars).toBe(0);
    expect(existsSync(done.retainedFile!)).toBe(true);
  });

  it('reviews bodies after nonzero engine exit and fails transport only when no bodies exist', async () => {
    const engine = new Engine(); engine.exitCode = 7;
    const first = setup(engine); const done = await terminal(first.manager, first.manager.start(candidate).id);
    expect(done.state).toBe('complete'); expect(first.counts()).toEqual({ imports: 1, scans: 1 });
    const empty = new Engine(); empty.exitCode = 7; empty.files = [];
    const second = setup(empty); const failed = await terminal(second.manager, second.manager.start(candidate).id);
    expect(failed.state).toBe('failed'); expect(second.counts()).toEqual({ imports: 0, scans: 0 });
  });
  it('keeps catalog-change uncertainty readable and cannot promote it to verified complete', async () => {
    const engine = new Engine(); engine.changedCatalog = true;
    const { manager, library } = setup(engine); const done = await terminal(manager, manager.start(candidate).id);
    expect(done.state).toBe('complete'); expect(done.integrity?.state).toBe('N2_UNCERTAIN');
    expect(done.integrity?.completeBookStatus).toBe('UNVERIFIED'); expect(library.list()).toHaveLength(1);
  });
  it('exposes exactly eight supported rules and private IDs cannot open unsupported sources', async () => {
    expect([...NOVEL_SOURCE_IDS].sort((a, b) => a - b)).toEqual([1, 5, 6, 7, 8, 9, 11, 12]);
    const { manager } = setup(); expect(manager.status().sources).toEqual(NOVEL_SOURCE_IDS);
    for (const id of [2, 3, 4, 10, 13]) expect(() => manager.start({ ...candidate, url: `https://private-${id}.example/book/1/`, source: { id, name: `private-${id}` } })).toThrow(/supported/u);
    const spoof = await terminal(manager, manager.start({ ...candidate, source: { id: 13, name: 'spoof' } }).id);
    expect(spoof.source.id).toBe(8);
  });
});
