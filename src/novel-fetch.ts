import type { LibraryImportOptions } from './library.ts';
import { ContentProcessor, type ProcessedContent } from './content-processing/index.ts';
import type { IntegritySummary } from './content-integrity/model.ts';
/**
 * Bookfish-owned task manager for "fetch by title".
 *
 * One engine process runs at a time; additional requests queue. Display and
 * edition hints never veto readable content: acquired bodies are composed and
 * passed to the single unified N0–N4 review, which owns admission. Transport
 * failures, source safety checks and a genuine N4 still stop import; readable
 * N2/N3 evidence stays on disk for review or an explicit partial import.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import type { Diagnostics } from './diagnostics/trace.ts';
import { diagnosticCode } from './diagnostics/trace.ts';
import { join } from 'node:path';
import { labelCandidate, normalizeTitle as normalizeIdentity, type CandidateMatch, type NovelSearchCandidate } from './novel-match.ts';
import { NOVEL_SOURCES, type NovelSourceSpec } from './novel-sources.ts';
import { composeValidatedText, stripLeadingTitle, isAnnouncementTitle, type CatalogChapter, type DownloadChapterFile, type NovelIntegrityIssue } from './novel-text.ts';
import type { NovelDownloadResult, NovelEngineAvailability } from './novel-engine.ts';
import type { NovelPageProbe } from './novel-probe.ts';
import type { RuntimeAccess } from './novel-runtime/types.ts';

export type NovelTaskState = 'queued' | 'fetching' | 'validating' | 'complete' | 'failed' | 'cancelled';
export type NovelTaskStage = 'queued' | 'catalog' | 'fetching' | 'validating' | 'importing' | 'done';

export interface NovelTaskView {
  integrity?: IntegritySummary;
  partial?: boolean;
  requiresPartialConfirmation?: boolean;
  retainedFile?: string;
  id: string;
  state: NovelTaskState;
  stage: NovelTaskStage;
  /** Manual panel tasks stay independently retryable; autonomous tasks follow the selection gate. */
  origin: 'manual' | 'autonomous';
  title: string;
  author: string;
  source: { id: number; name: string };
  revision: string;
  catalogChapters: number;
  downloadedChapters: number;
  percent: number;
  issues: NovelIntegrityIssue[];
  issueCount: number;
  warnings: NovelIntegrityIssue[];
  warningCount: number;
  error?: string;
  bookKey?: string;
  createdAt: string;
  updatedAt: string;
}

export interface NovelResumeView {
  key: string;
  title: string;
  author: string;
  source: { id: number; name: string };
  url: string;
  revision: string;
  downloadedChapters: number;
  catalogChapters: number;
  updatedAt: string;
}

export interface NovelFetchStatus {
  available: boolean;
  reason?: string;
  engineDir: string;
  engineVersion: string | null;
  pageProbe: boolean;
  activeId: string | null;
  sources: number[];
  lastSearch?: { at: string; title: string; author: string; count: number; error?: string };
  tasks: NovelTaskView[];
  /** Failed/cancelled downloads that still have chapter files and can be resumed. */
  resumable: NovelResumeView[];
}

/** Catalog preflight result for one search candidate. */
export interface NovelCandidateCheck {
  ok: boolean;
  chapters: number;
  reason?: string;
}

/** A passing candidate whose catalog is far shorter than another edition. */
export interface NovelAbridgedCandidate {
  title: string;
  author: string;
  source: { id: number; name: string };
  chapters: number;
  largestChapters: number;
}

/**
 * Whether a catalog is a stub/abridged edition of the same work. Only called
 * when another edition of the same title+author has at least 50 chapters, so
 * genuinely short works are never affected.
 */
export function isAbridgedEdition(chapters: number, largestChapters: number): boolean {
  return largestChapters >= 50 && chapters > 0 && chapters <= Math.max(5, Math.floor(largestChapters * 0.1));
}

/**
 * A likely full title when the query found no exact match. This is a hint for
 * the user (and the model), never an acquirable candidate: "女将星" suggests
 * "重生之女将星", but the user still has to search and confirm it.
 */
export interface NovelSearchSuggestion {
  title: string;
  author: string;
  source: { id: number; name: string };
  /** How many of the searched sources returned this title. */
  sources: number;
}

export interface NovelSearchJobView {
  id: string;
  /** `validating` means the search finished and candidate catalogs are being checked. */
  state: 'searching' | 'validating' | 'complete' | 'failed';
  title: string;
  author: string;
  /** Source-search progress. */
  completed: number;
  total: number;
  /** Candidate-validation progress; both stay 0 when the job does not validate. */
  checked: number;
  checkTotal: number;
  /** Candidates omitted from the final list because they failed or did not match. */
  hidden?: number;
  source?: { id: number; name: string };
  candidates?: Array<NovelSearchCandidate & { match: CandidateMatch; check?: NovelCandidateCheck }>;
  /** Full titles close to a query that returned no exact match. */
  suggestions?: NovelSearchSuggestion[];
  /** Passing candidates hidden because their catalog is a stub/abridged edition. */
  abridged?: NovelAbridgedCandidate[];
  error?: string;
  createdAt: string;
  updatedAt: string;
}

/** CLI timeout grows with catalog length: 30 min floor, 2 h ceiling. */
export function downloadTimeoutMsFor(chapters: number): number {
  return Math.min(2 * 60 * 60_000, Math.max(30 * 60_000, Math.round(chapters * 900)));
}

/** Search-result validation: bounded pool and per-candidate catalog timeout. */
const SEARCH_CHECK_CONCURRENCY = 3;
const SEARCH_CHECK_TIMEOUT_MS = 60_000;

export interface NovelBookView {  key: string;
  title: string;
  author: string;
  totalChars: number;
  identifiedChapters: number;
}

export type NovelImporter = (file: string, metadata: { filename: string; title: string; author: string }, options?: LibraryImportOptions) => { duplicate: boolean; book: NovelBookView };

/** The subset of NovelEngine used by the manager, injectable for tests. */
export interface NovelEngineLike {
  availability(): NovelEngineAvailability;
  search(query: string, options?: { signal?: AbortSignal; timeoutMs?: number; sourceIds?: number[]; onProgress?: (done: number, total: number, sourceId: number) => void }): Promise<NovelSearchCandidate[]>;
  toc(bookUrl: string, options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<CatalogChapter[]>;
  download(candidate: NovelSearchCandidate, options?: {
    signal?: AbortSignal; timeoutMs?: number; catalogChapters?: number; onProgress?: (downloaded: number, total: number) => void; onDownloadDir?: (downloadDir: string) => void;
  }): Promise<NovelDownloadResult>;
  resume?(candidate: NovelSearchCandidate, options: {
    downloadDir: string; catalog: CatalogChapter[]; signal?: AbortSignal; timeoutMs?: number; onProgress?: (downloaded: number, total: number) => void;
  }): Promise<NovelDownloadResult>;
  preflight(identity: { title: string; author: string; sourceId: number; sourceName: string; bookUrl: string }, catalog: CatalogChapter[]): { complete: boolean; issues: NovelIntegrityIssue[] };
}

export interface NovelFetchesOptions {
  processFile?: (metadata: {filename:string;title:string;author:string}, file:string, options?:LibraryImportOptions) => ProcessedContent;
  workDir: string;
  pageProbe?: NovelPageProbe | null;
  /** Book sources accepted and searched. Defaults to the curated public list. */
  sources?: readonly NovelSourceSpec[];
  /** Sources searched for this manager; defaults to the accepted sources. */
  searchSourceIds?: number[];
  /** Bound the independent page probe so a slow source cannot stall validation. */
  probeTimeoutMs?: number;
  /** Override the size-aware CLI download timeout (default 30 min..2 h). */
  downloadTimeoutMs?: number;
  /** Optional non-default ports for isolated fixture tests. */
  allowedPorts?: string[];
  maxTasks?: number;
  now?: () => number;
  /** Managed runtime; when present, every task holds a lease. */
  runtime?: RuntimeAccess;
  /** Terminal search facts for the autonomous coordinator; polling remains available to the panel. */
  onSearchDone?: (job: NovelSearchJobView) => void;
  /** Terminal acquisition facts, delivered once per task state change. */
  onTaskTerminal?: (task: NovelTaskView) => void;
  /** Optional production diagnostics receiver. */
  diagnostics?: Diagnostics;
}

interface InternalTask {
  id: string;
  candidate: NovelSearchCandidate;
  record: NovelTaskView;
  controller: AbortController;
  running?: Promise<void>;
  prepared?: {file:string;metadata:{filename:string;title:string;author:string};options:LibraryImportOptions};
  /** Download directory of a previous failed/cancelled attempt, reused for resume. */
  resumeDir?: string;
  /** Directory created for this attempt; kept even when validation fails. */
  downloadDir?: string;
}

interface ResumeEntry {
  downloadDir: string;
  title: string;
  author: string;
  source: { id: number; name: string };
  url: string;
  revision: string;
  catalogChapters: number;
  updatedAt: string;
}

function compactIssues(issues: NovelIntegrityIssue[]): NovelIntegrityIssue[] {
  return issues.slice(0, 12);
}

function countChapterFiles(dir: string): number {
  try {
    return readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((name) => /(?:^|[\\/])\d+_.*\.txt$/u.test(name)).length;
  } catch { return 0; }
}

function view(record: NovelTaskView): NovelTaskView {
  return { ...record, source: { ...record.source }, issues: compactIssues(record.issues), issueCount: record.issues.length, warnings: compactIssues(record.warnings), warningCount: record.warnings.length };
}

export class NovelFetches {
  private readonly tasks = new Map<string, InternalTask>();
  private readonly searchJobs = new Map<string, NovelSearchJobView>();
  private readonly queue: string[] = [];
  private activeId: string | null = null;
  private readonly sources: readonly NovelSourceSpec[];
  private readonly searchSourceIds: number[];
  private readonly allowedPorts: string[];
  private readonly maxTasks: number;
  private readonly now: () => number;
  private readonly dir: string;
  private readonly resumeIndexFile: string;
  private readonly resumeIndex = new Map<string, ResumeEntry>();
  private readonly notified = new Set<string>();
  /** Aborts panel-driven searches that are not attached to a task controller. */
  private readonly lifetime = new AbortController();
  private stopped = false;
  private lastSearch?: NovelFetchStatus['lastSearch'];
  /** Chapter-file counts per resumable folder; a scan can walk thousands of files. */
  private readonly resumeCounts = new Map<string, number>();

  constructor(private readonly engine: NovelEngineLike, private readonly importer: NovelImporter, private readonly options: NovelFetchesOptions) {
    this.dir = join(options.workDir, 'fetch');
    this.resumeIndexFile = join(this.dir, 'resume-index.json');
    this.sources = options.sources ?? NOVEL_SOURCES;
    this.searchSourceIds = options.searchSourceIds ?? this.sources.map((source) => source.id);
    this.allowedPorts = options.allowedPorts ?? [];
    this.maxTasks = options.maxTasks ?? 20;
    this.now = options.now ?? Date.now;
    mkdirSync(this.dir, { recursive: true });
    this.loadResumeIndex();
    // Restore only durable confirmation facts, never restart acquisition work.
    for (const name of readdirSync(this.dir)) {
      if (!/^[a-f0-9-]{36}\.json$/u.test(name)) continue;
      const id=name.slice(0,-5); const record=this.persisted(id);
      if (!record?.requiresPartialConfirmation) continue;
      try {
        const retained=JSON.parse(readFileSync(join(this.dir,'partial',id+'.json'),'utf8')) as {candidate:NovelSearchCandidate;prepared:NonNullable<InternalTask['prepared']>};
        const candidate=this.validateCandidate(retained.candidate);
        this.tasks.set(id,{id,candidate,record,prepared:retained.prepared,controller:new AbortController()});
      } catch { /* The visible failed record stays on disk; never infer a successful import. */ }
    }
    this.prune();
  }

  status(): NovelFetchStatus {
    const runtime = this.options.runtime?.status();
    const availability = runtime
      ? { available: runtime.usable, ...(runtime.usable ? {} : { reason: runtime.health.message ?? '小说引擎未就绪' }), engineDir: '', version: runtime.soNovelVersion }
      : this.engine.availability();
    return {
      available: availability.available && !this.stopped,
      ...(availability.available && !this.stopped ? {} : { reason: this.stopped ? 'Bookfish is stopping' : availability.reason }),
      engineDir: availability.engineDir,
      engineVersion: availability.version,
      pageProbe: !!this.options.pageProbe,
      activeId: this.activeId,
      sources: [...this.searchSourceIds],
      ...(this.lastSearch ? { lastSearch: { ...this.lastSearch } } : {}),
      tasks: [...this.tasks.values()].sort((a, b) => b.record.createdAt.localeCompare(a.record.createdAt)).map((task) => view(task.record)).slice(0, 20),
      resumable: this.resumable(),
    };
  }

  private invalidateResume(key: string): void {
    this.resumeCounts.delete(key);
  }

  private resumable(): NovelResumeView[] {
    const active = new Set([...this.tasks.values()]
      .filter((task) => ['queued', 'fetching', 'validating'].includes(task.record.state))
      .map((task) => this.resumeKey(task.candidate)));
    const rows: NovelResumeView[] = [];
    for (const [key, entry] of this.resumeIndex) {
      if (active.has(key)) continue;
      if (!existsSync(entry.downloadDir)) { this.resumeCounts.delete(key); continue; }
      let downloadedChapters = this.resumeCounts.get(key);
      if (downloadedChapters === undefined) {
        downloadedChapters = countChapterFiles(entry.downloadDir);
        this.resumeCounts.set(key, downloadedChapters);
      }
      if (!downloadedChapters) continue;
      rows.push({
        key, title: entry.title, author: entry.author, source: { ...entry.source }, url: entry.url,
        revision: entry.revision, downloadedChapters, catalogChapters: entry.catalogChapters, updatedAt: entry.updatedAt,
      });
    }
    return rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  private engineAvailable(): { available: boolean; reason?: string } {
    const runtime = this.options.runtime?.status();
    if (runtime) return { available: runtime.usable, ...(runtime.usable ? {} : { reason: runtime.health.message ?? '小说引擎未就绪' }) };
    return this.engine.availability();
  }

  /** Search with title only, author only, or both; never requires both fields. */
  private async collectCandidates(wanted: { title?: string; author?: string }, signal?: AbortSignal, onProgress?: (done: number, total: number, sourceId?: number) => void, engine: NovelEngineLike = this.engine): Promise<{ candidates: Array<NovelSearchCandidate & { match: CandidateMatch }>; suggestions: NovelSearchSuggestion[] }> {
    const availability = this.engineAvailable();
    if (!availability.available) throw new Error(`Novel engine unavailable: ${availability.reason}`);
    const found = new Map<string, NovelSearchCandidate>();
    const merge = (list: NovelSearchCandidate[]) => {
      for (const candidate of list) {
        const spec = this.sourceForUrl(candidate.url);
        if (!spec) continue;
        const canonical = { ...candidate, source: { id: spec.id, name: spec.name } };
        const key = `${spec.id}|${candidate.url}`;
        if (!found.has(key)) found.set(key, canonical);
      }
    };
    let base = 0;
    const sources = this.searchSourceIds.length;
    const pass = async (query: string) => {
      const list = await engine.search(query, {
        signal, sourceIds: this.searchSourceIds,
        onProgress: (done, total, sourceId) => onProgress?.(base + done, base + total, sourceId),
      });
      base += sources;
      merge(list);
    };
    if (wanted.title) await pass(wanted.title);
    else await pass(wanted.author!);
    // A combined "title author" query is unreliable on these engines. If the
    // title pass found no exact title+author match, search the author too.
    if (wanted.title && wanted.author) {
      const hasExact = () => [...found.values()].some((candidate) => labelCandidate(candidate, wanted) === 'exact');
      if (!hasExact()) {
        onProgress?.(base, base + sources);
        await pass(wanted.author);
      }
    }
    const sourceRank = new Map(this.sources.map((source, index) => [source.id, index] as const));
    const labeled = [...found.values()].map((candidate) => ({ ...candidate, match: labelCandidate(candidate, wanted) }));
    const candidates = labeled
      .filter((candidate) => candidate.match !== 'other')
      .sort((a, b) => matchRank(a.match) - matchRank(b.match) || (sourceRank.get(a.source.id) ?? 99) - (sourceRank.get(b.source.id) ?? 99))
      .slice(0, 30);
    const suggestions = candidates.some((candidate) => candidate.match === 'exact') ? [] : this.buildSuggestions(labeled, wanted);
    return { candidates, suggestions };
  }

  /**
   * Derive full-title hints from results that only partially matched. A short
   * query ("女将星") is often an abbreviation of the catalog title
   * ("重生之女将星"); these hints are shown but never offered for download.
   */
  private buildSuggestions(candidates: Array<NovelSearchCandidate & { match: CandidateMatch }>, wanted: { title?: string; author?: string }): NovelSearchSuggestion[] {
    const query = normalizeIdentity(wanted.title ?? '');
    if (query.length < 2) return [];
    const groups = new Map<string, NovelSearchSuggestion>();
    for (const candidate of candidates) {
      if (candidate.match === 'exact') continue;
      const title = normalizeIdentity(candidate.title);
      if (title.length <= query.length || !title.includes(query)) continue;
      if (wanted.author && labelCandidate(candidate, { author: wanted.author }) !== 'author') continue;
      const key = `${candidate.title}\n${candidate.author}`;
      const known = groups.get(key);
      if (known) { known.sources += 1; continue; }
      groups.set(key, { title: candidate.title, author: candidate.author, source: { ...candidate.source }, sources: 1 });
    }
    return [...groups.values()]
      .sort((a, b) => normalizeIdentity(a.title).length - normalizeIdentity(b.title).length || b.sources - a.sources)
      .slice(0, 5);
  }

  async search(title: string, author: string, signal?: AbortSignal): Promise<Array<NovelSearchCandidate & { match: CandidateMatch }>> {
    return (await this.searchDetailed(title, author, signal)).candidates;
  }

  /** Same as `search`, plus full-title hints when nothing matched exactly. */
  async searchDetailed(title: string, author: string, signal?: AbortSignal): Promise<{ candidates: Array<NovelSearchCandidate & { match: CandidateMatch }>; suggestions: NovelSearchSuggestion[] }> {
    const wanted = { title: title.trim() || undefined, author: author.trim() || undefined };
    if (!wanted.title && !wanted.author) throw new Error('Enter a title or an author');
    const at = new Date(this.now()).toISOString();
    const combined = signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal;
    const lease = this.options.runtime ? await this.options.runtime.acquire() : undefined;
    try {
      const found = await this.collectCandidates(wanted, combined, undefined, lease?.engine);
      this.lastSearch = { at, title: wanted.title ?? '', author: wanted.author ?? '', count: found.candidates.length };
      return found;
    } catch (error) {
      this.lastSearch = { at, title: wanted.title ?? '', author: wanted.author ?? '', count: 0, error: (error as Error).message.slice(0, 500) };
      throw error;
    } finally { lease?.release(); }
  }

  /**
   * Check one exact candidate's catalog without creating a download task or
   * entering the shelf. Autonomous mode uses this to pick a source whose
   * catalog already passes the same preflight the downloader uses.
   */
  async checkCandidate(input: unknown, signal?: AbortSignal): Promise<{ ok: boolean; chapters: number; issues: NovelIntegrityIssue[]; reason?: string }> {
    const availability = this.engineAvailable();
    if (!availability.available) throw new Error(`Novel engine unavailable: ${availability.reason}`);
    const candidate = this.validateCandidate(input);
    let lease: { engine: NovelEngineLike; release: () => void } | undefined;
    try {
      lease = this.options.runtime ? await this.options.runtime.acquire() : undefined;
      return await this.probeCandidate(lease?.engine ?? this.engine, candidate, signal, 120_000);
    } finally { lease?.release(); }
  }

  /** Fetch a candidate's catalog and run the downloader's own preflight on it. */
  private async probeCandidate(engine: NovelEngineLike, candidate: NovelSearchCandidate, signal: AbortSignal | undefined, timeoutMs: number): Promise<{ ok: boolean; chapters: number; issues: NovelIntegrityIssue[]; reason?: string }> {
    try {
      const catalog = await engine.toc(candidate.url, { ...(signal ? { signal } : {}), timeoutMs });
      if (!catalog.length) return { ok: false, chapters: 0, issues: [], reason: 'Catalog is empty' };
      return { ok: true, chapters: catalog.length, issues: [] }; // Catalog availability, never a quality decision.
    } catch (error) {
      if (signal?.aborted) throw error;
      return { ok: false, chapters: 0, issues: [], reason: (error as Error).message.slice(0, 500) };
    }
  }

  /**
   * Check every acquirable candidate before the panel lists it. Mismatched
   * (title-only/author-only) results are never offered for download, so they
   * are dropped without spending a catalog request on them.
   */
  private async validateSearchCandidates(job: NovelSearchJobView, candidates: Array<NovelSearchCandidate & { match: CandidateMatch }>, engine: NovelEngineLike): Promise<void> {
    // A one-field user search can list checked candidates without asserting full identity.
    // Autonomous selection still requires match === 'exact' (both fields).
    const eligible = (candidate: { match: CandidateMatch }) => candidate.match === 'exact'
      || (!job.author && !!job.title && candidate.match === 'title')
      || (!job.title && !!job.author && candidate.match === 'author');
    const targets = candidates.filter(eligible);
    job.state = 'validating'; job.checked = 0; job.checkTotal = targets.length;
    job.updatedAt = new Date(this.now()).toISOString();
    const checks = new Map<string, NovelCandidateCheck>();
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < targets.length) {
        const candidate = targets[next++]!;
        checks.set(`${candidate.source.id}|${candidate.url}`, await this.probeCandidate(engine, candidate, this.lifetime.signal, SEARCH_CHECK_TIMEOUT_MS));
        job.checked += 1;
        job.updatedAt = new Date(this.now()).toISOString();
      }
    };
    await Promise.all(Array.from({ length: Math.min(SEARCH_CHECK_CONCURRENCY, targets.length) }, () => worker()));
    const rows = candidates
      .map((candidate) => ({ candidate, check: checks.get(`${candidate.source.id}|${candidate.url}`) }))
      .filter((row): row is { candidate: NovelSearchCandidate & { match: CandidateMatch }; check: NovelCandidateCheck } => eligible(row.candidate) && row.check !== undefined);
    // Compare editions of the same *title*, never different works: a 4-chapter
    // page of 凡人修仙传 is a stub next to a 2,466-chapter edition even when the
    // stub carries a different author name. Author-only searches have one title
    // per work, so their editions are not compared against each other.
    const largestByTitle = new Map<string, number>();
    for (const row of rows) {
      const key = normalizeIdentity(row.candidate.title);
      largestByTitle.set(key, Math.max(largestByTitle.get(key) ?? 0, row.check.chapters));
    }
    const visible: Array<NovelSearchCandidate & { match: CandidateMatch; check?: NovelCandidateCheck }> = [];
    const abridged: NovelAbridgedCandidate[] = [];
    for (const row of rows) {
      const largest = largestByTitle.get(normalizeIdentity(row.candidate.title)) ?? row.check.chapters;
      if (row.check.ok && isAbridgedEdition(row.check.chapters, largest)) {
        abridged.push({ title: row.candidate.title, author: row.candidate.author, source: { ...row.candidate.source }, chapters: row.check.chapters, largestChapters: largest });
      }
      if (row.check.ok) visible.push({ ...row.candidate, check: row.check });
    }
    job.candidates = visible; job.abridged = abridged; job.hidden = candidates.length - visible.length; job.state = 'complete';
    job.updatedAt = new Date(this.now()).toISOString();
  }

  /** Start a pollable search job so the panel can show real per-source progress. */
  startSearch(title: string, author: string, options: { validate?: boolean } = {}): NovelSearchJobView {
    const trace = this.options.diagnostics?.begin('novel.search', 'acquisition');
    try {
      const availability = this.engineAvailable();
      if (!availability.available) throw new Error(`Novel engine unavailable: ${availability.reason}`);
      const wanted = { title: title.trim() || undefined, author: author.trim() || undefined };
      if (!wanted.title && !wanted.author) throw new Error('Enter a title or an author');
      this.pruneSearchJobs();
      const id = randomUUID();
      const now = new Date(this.now()).toISOString();
      const job: NovelSearchJobView = { id, state: 'searching', title: wanted.title ?? '', author: wanted.author ?? '', completed: 0, total: this.searchSourceIds.length, checked: 0, checkTotal: 0, createdAt: now, updatedAt: now };
      this.searchJobs.set(id, job);
      void this.runSearchJob(job, wanted, options.validate === true);
      trace?.ok('start');
      return this.searchJobView(job);
    } catch (error) {
      trace?.fail('start', diagnosticCode(error, 'novel_search_failed'));
      throw error;
    }
  }

  searchStatus(id: unknown): NovelSearchJobView {
    if (typeof id !== 'string' || !id) throw new Error('Invalid novel search id');
    const job = this.searchJobs.get(id);
    if (!job) throw new Error('Novel search not found or expired');
    return this.searchJobView(job);
  }

  private searchJobView(job: NovelSearchJobView): NovelSearchJobView {
    return { ...job, ...(job.source ? { source: { ...job.source } } : {}), ...(job.suggestions ? { suggestions: job.suggestions.map((suggestion) => ({ ...suggestion, source: { ...suggestion.source } })) } : {}), ...(job.abridged ? { abridged: job.abridged.map((item) => ({ ...item, source: { ...item.source } })) } : {}), ...(job.candidates ? { candidates: job.candidates.map((candidate) => ({ ...candidate, source: { ...candidate.source }, ...(candidate.check ? { check: { ...candidate.check } } : {}) })) } : {}) };
  }

  private async runSearchJob(job: NovelSearchJobView, wanted: { title?: string; author?: string }, validate: boolean): Promise<void> {
    const lease = this.options.runtime ? await this.options.runtime.acquire() : undefined;
    try {
      const engine = lease?.engine ?? this.engine;
      const { candidates, suggestions } = await this.collectCandidates(wanted, this.lifetime.signal, (done, total, sourceId) => {
        job.completed = done; job.total = total;
        if (sourceId !== undefined) job.source = { id: sourceId, name: this.sources.find((source) => source.id === sourceId)?.name ?? `source-${sourceId}` };
        job.updatedAt = new Date(this.now()).toISOString();
      }, engine);
      job.suggestions = suggestions;
      if (validate) {
        await this.validateSearchCandidates(job, candidates, engine);
      } else {
        job.candidates = candidates; job.state = 'complete';
      }
      job.completed = job.total;
      job.updatedAt = new Date(this.now()).toISOString();
      this.lastSearch = { at: job.createdAt, title: job.title, author: job.author, count: job.candidates?.length ?? 0 };
    } catch (error) {
      job.state = 'failed'; job.error = (error as Error).message.slice(0, 500);
      job.updatedAt = new Date(this.now()).toISOString();
      this.lastSearch = { at: job.createdAt, title: job.title, author: job.author, count: 0, error: job.error };
    } finally {
      lease?.release();
      try { this.options.onSearchDone?.(this.searchJobView(job)); } catch { /* observers must not break the task pump */ }
    }
  }

  private pruneSearchJobs(): void {
    const cutoff = this.now() - 10 * 60_000;
    for (const [id, job] of this.searchJobs) {
      if (Date.parse(job.updatedAt) < cutoff || (this.searchJobs.size > 20 && job.state !== 'searching')) this.searchJobs.delete(id);
    }
  }

  get(id: unknown): NovelTaskView {
    if (typeof id !== 'string' || !id) throw new Error('Invalid novel task id');
    const task = this.tasks.get(id);
    if (!task) { const record=this.persisted(id); if(record)return view(record); throw new Error('Novel task not found'); }
    return view(task.record);
  }

  /** Read a task record persisted before this process started; never resumes work by itself. */
  persisted(id: string): NovelTaskView | undefined {
    if (!/^[a-f0-9-]{36}$/u.test(id)) return undefined;
    try {
      const raw = JSON.parse(readFileSync(join(this.dir, `${id}.json`), 'utf8')) as NovelTaskView;
      if (!raw || raw.id !== id || !['queued', 'fetching', 'validating', 'complete', 'failed', 'cancelled'].includes(raw.state)) return undefined;
      return { ...raw, origin: raw.origin === 'autonomous' ? 'autonomous' : 'manual' };
    } catch { return undefined; }
  }

  start(input: unknown, origin: 'manual' | 'autonomous' = 'manual'): NovelTaskView {
    const trace = this.options.diagnostics?.begin('novel.fetch', 'acquisition');
    try {
    if (this.stopped) throw new Error('Bookfish is stopping');
    const availability = this.engineAvailable();
    if (!availability.available) throw new Error(`Novel engine unavailable: ${availability.reason}`);
    const candidate = this.validateCandidate(input);
    const previous = [...this.tasks.values()].find((task) => task.candidate.url === candidate.url && task.candidate.source.id === candidate.source.id &&
      ['failed', 'cancelled'].includes(task.record.state) && task.downloadDir && existsSync(task.downloadDir));
    const candidateKey = this.resumeKey(candidate);
    const indexed = this.resumeIndex.get(candidateKey);
    const resumeDir = previous?.downloadDir ?? (indexed && existsSync(indexed.downloadDir) ? indexed.downloadDir : undefined);
    if (indexed && !existsSync(indexed.downloadDir)) {
      this.resumeIndex.delete(candidateKey);
      this.invalidateResume(candidateKey);
    }
    // A new attempt for the same book hides earlier failed/cancelled attempts;
    // their JSON evidence stays on disk, but they no longer clutter the panel.
    const titleKey = normalizeIdentity(candidate.title);
    for (const [id, task] of this.tasks) {
      if (['failed', 'cancelled'].includes(task.record.state) && normalizeIdentity(task.record.title) === titleKey) this.tasks.delete(id);
    }
    const duplicate = [...this.tasks.values()].find((task) => task.candidate.url === candidate.url && task.candidate.source.id === candidate.source.id &&
      ['queued', 'fetching', 'validating'].includes(task.record.state));
    if (duplicate) { trace?.ok('duplicate'); return view(duplicate.record); }
    if (this.tasks.size >= this.maxTasks) this.prune();
    if (this.tasks.size >= this.maxTasks) throw new Error('Too many novel fetch tasks; wait for older tasks to finish');
    const id = randomUUID();
    const now = new Date(this.now()).toISOString();
    const record: NovelTaskView = {
      id, state: 'queued', stage: 'queued', origin, title: candidate.title, author: candidate.author,
      source: { ...candidate.source }, revision: candidate.revision,
      catalogChapters: 0, downloadedChapters: 0, percent: 1, issues: [], issueCount: 0, warnings: [], warningCount: 0, createdAt: now, updatedAt: now,
    };
    const task: InternalTask = { id, candidate, record, controller: new AbortController(), ...(resumeDir ? { resumeDir } : {}) };
    this.tasks.set(id, task);
    // The active task hides its resume entry until it reaches a terminal state.
    this.invalidateResume(candidateKey);
    this.persist(task);
    this.queue.push(id);
    void this.pump();
    trace?.ok('queued');
    return view(record);
    } catch (error) {
      trace?.fail('start', diagnosticCode(error, 'novel_fetch_failed'));
      throw error;
    }
  }

  importPartial(id: unknown): NovelTaskView {
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/u.test(id)) throw new Error('Invalid novel task id');
    let task=this.tasks.get(id);
    if (!task) {
      const record=this.persisted(id);
      if (!record?.requiresPartialConfirmation) throw new Error('No retained partial content is awaiting confirmation');
      const retained=JSON.parse(readFileSync(join(this.dir,'partial',id+'.json'),'utf8')) as {candidate:NovelSearchCandidate;prepared:NonNullable<InternalTask['prepared']>};
      const candidate=this.validateCandidate(retained.candidate);
      task={id,candidate,record,prepared:retained.prepared,controller:new AbortController()};
      this.tasks.set(id,task);
    }
    if (!task.record.requiresPartialConfirmation || !task.prepared) throw new Error('No retained partial content is awaiting confirmation');
    // Re-enter the hash-bound processor seam: stale/tampered report attachments
    // cannot override the actual retained bytes. Valid evidence is reused.
    if(this.options.processFile) {
      try {
        const current=this.options.processFile(task.prepared.metadata,task.prepared.file,task.prepared.options);
        if(current.admission.blocked)throw new Error('N4_UNUSABLE: retained content no longer importable');
        task.prepared.options.integrity=current;task.record.integrity=current.summary;
      } catch (error) {
        if ((error as Error).message.startsWith('N4_UNUSABLE')) throw error;
        // Review outage is UNKNOWN, not N4: keep the retained readable partial.
        delete task.prepared.options.integrity;delete task.record.integrity;
      }
    }
    const imported=this.importer(task.prepared.file,task.prepared.metadata,task.prepared.options);
    task.record.bookKey=imported.book.key;task.record.requiresPartialConfirmation=false;task.record.state='complete';task.record.stage='done';task.record.percent=100;delete task.record.error;
    this.persist(task); // Explicit confirmation shelves only; never auto-queues an autonomous intent.
    return view(task.record);
  }

  cancel(id: unknown): NovelTaskView {
    const trace = this.options.diagnostics?.begin('novel.cancel', 'acquisition');
    try {
      if (typeof id !== 'string' || !id) throw new Error('Invalid novel task id');
      const task = this.tasks.get(id);
      if (!task) throw new Error('Novel task not found');
      if (!['queued', 'fetching', 'validating'].includes(task.record.state)) { trace?.skip('cancel', 'already_terminal'); return view(task.record); }
      const queued = this.queue.indexOf(id);
      if (queued >= 0) this.queue.splice(queued, 1);
      task.controller.abort();
      this.invalidateResume(this.resumeKey(task.candidate));
      if (task.record.state === 'queued') {
        task.record.state = 'cancelled';
        task.record.stage = 'done';
        task.record.error = 'Cancelled before download';
        task.record.updatedAt = new Date(this.now()).toISOString();
        this.persist(task);
        this.notifyTerminal(task);
      }
      trace?.ok('cancel');
      return view(task.record);
    } catch (error) {
      trace?.fail('cancel', diagnosticCode(error, 'novel_cancel_failed'));
      throw error;
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.lifetime.abort();
    for (const task of this.tasks.values()) {
      if (task.record.state === 'queued') this.cancelRecord(task, 'Bookfish stopped before download');
      else if (['fetching', 'validating'].includes(task.record.state)) task.controller.abort();
    }
    const running = [...this.tasks.values()].map((task) => task.running).filter(Boolean) as Promise<void>[];
    await Promise.allSettled(running);
  }

  private sourceForUrl(url: string): NovelSourceSpec | undefined {
    let parsed: URL;
    try { parsed = new URL(url); } catch { return undefined; }
    return this.sources.find((source) => source.host === parsed.hostname && source.bookPath.test(parsed.pathname));
  }

  private validateCandidate(input: unknown): NovelSearchCandidate {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid novel candidate');
    const value = input as Partial<NovelSearchCandidate> & { source?: { id?: unknown; name?: unknown } };
    const text = (field: unknown, max: number): string => {
      if (typeof field !== 'string' || !field.trim() || field.length > max) throw new Error('Invalid novel candidate identity');
      return field.trim();
    };
    const title = text(value.title, 200);
    const author = text(value.author, 100);
    const url = text(value.url, 500);
    const revision = text(value.revision, 64);
    if (!/^[a-f0-9]{8,64}$/u.test(revision)) throw new Error('Invalid novel candidate revision');
    const sourceId = value.source?.id;
    if (!Number.isSafeInteger(sourceId)) throw new Error('This book source is not supported');
    let parsed: URL;
    try { parsed = new URL(url); } catch { throw new Error('Invalid novel candidate URL'); }
    const spec = this.sourceForUrl(url);
    if (!spec) throw new Error('Novel URL is not a supported book page');
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || (parsed.port && !this.allowedPorts.includes(parsed.port)) || parsed.search || parsed.hash ||
        parsed.hostname !== spec.host || !spec.bookPath.test(parsed.pathname)) throw new Error('Novel URL is not a supported book page');
    return { title, author, url, revision, source: { id: spec.id, name: spec.name }, latestChapter: '', lastUpdateTime: '' };
  }

  private async pump(): Promise<void> {
    if (this.activeId || this.stopped) return;
    while (this.queue.length) {
      const id = this.queue.shift()!;
      const task = this.tasks.get(id);
      if (!task || task.record.state !== 'queued') continue;
      this.activeId = id;
      task.running = this.run(task).finally(() => { this.activeId = null; task.running = undefined; void this.pump(); });
      return;
    }
  }

  private async run(task: InternalTask): Promise<void> {
    const { controller } = task;
    const signal = controller.signal;
    let lease: { engine: NovelEngineLike; release: () => void } | undefined;
    try {
      lease = this.options.runtime ? await this.options.runtime.acquire() : undefined;
      const engine = lease?.engine ?? this.engine;
      const attempts: NovelSearchCandidate[] = [task.candidate];
      const tried = new Set<string>();
      const failures: Array<{ source: string; reason: string; issues: NovelIntegrityIssue[] }> = [];
      let loadedFallbacks = false;
      let firstAttempt = true;
      for (;;) {
        const candidate = task.candidate;
        tried.add(this.resumeKey(candidate));
        task.record.source = { ...candidate.source };
        task.record.revision = candidate.revision;
        task.record.catalogChapters = 0;
        task.record.downloadedChapters = 0;
        task.record.percent = 3;
        task.record.issues = [];
        task.record.issueCount = 0;
        task.record.state = 'queued';
        task.record.stage = 'catalog';
        task.record.updatedAt = new Date(this.now()).toISOString();
        if (!firstAttempt) {
          task.downloadDir = undefined;
          task.resumeDir = undefined;
        }
        firstAttempt = false;
        this.persist(task);
        try {
          const result = await this.runCandidate(task, candidate, engine, signal);
          if (result.complete) return;
          failures.push({ source: candidate.source.name, reason: result.reason ?? 'Validation failed', issues: result.issues ?? [] });
        } catch (error) {
          if (signal.aborted) return this.cancelRecord(task, 'Cancelled');
          failures.push({ source: candidate.source.name, reason: (error as Error).message.slice(0, 500), issues: [] });
        }
        if (signal.aborted) return this.cancelRecord(task, 'Cancelled');

        if (!loadedFallbacks) {
          loadedFallbacks = true;
          const alternatives = await this.findFallbackCandidates(task, engine, signal, tried);
          attempts.push(...alternatives);
        }
        const next = attempts.find((entry) => !tried.has(this.resumeKey(entry)));
        if (!next) {
          const last = failures.at(-1);
          return this.fail(task, `All ${failures.length} candidate source(s) failed; last: ${last?.reason ?? 'unknown error'}`, last?.issues ?? []);
        }
        task.record.warnings = [...task.record.warnings, {
          code: 'source_fallback',
          message: `${candidate.source.name} did not pass validation; trying ${next.source.name}`,
        }];
        task.record.warningCount = task.record.warnings.length;
        task.candidate = next;
        task.record.updatedAt = new Date(this.now()).toISOString();
        this.persist(task);
      }
    } catch (error) {
      if (signal.aborted) return this.cancelRecord(task, 'Cancelled');
      const raw = (error as Error).message;
      const timeout = raw.match(/Timed out after (\d+) ms/u);
      const message = timeout
        ? `Download timed out after ${Math.round(Number(timeout[1]) / 60_000)} minutes; nothing entered the shelf. Retry or use another source.`
        : raw;
      return this.fail(task, message);
    } finally {
      lease?.release();
    }
  }

  private async findFallbackCandidates(
    task: InternalTask,
    engine: NovelEngineLike,
    signal: AbortSignal,
    tried: Set<string>,
  ): Promise<NovelSearchCandidate[]> {
    try {
      const wanted = { title: task.record.title.trim(), author: task.record.author.trim() };
      const { candidates: all } = await this.collectCandidates(wanted, signal, undefined, engine);
      const currentSource = task.candidate.source.id;
      return all
        .filter((candidate) => candidate.match === 'exact' && !tried.has(this.resumeKey(candidate)))
        // Prefer a different source over another edition on the same site.
        .sort((a, b) => Number(a.source.id === currentSource) - Number(b.source.id === currentSource))
        // A source or catalog fetch can fail for the top-ranked edition while a
        // lower-ranked one is reachable, so try a wider set than the first two
        // fallbacks (transport availability, never a quality veto).
        .slice(0, 6);
    } catch {
      return [];
    }
  }

  private async runCandidate(
    task: InternalTask,
    candidate: NovelSearchCandidate,
    engine: NovelEngineLike,
    signal: AbortSignal,
  ): Promise<{ complete: boolean; reason?: string; issues?: NovelIntegrityIssue[] }> {
    const { record } = task;
    record.stage = 'catalog';
    record.percent = 3;
    this.persist(task);
    const catalog = await engine.toc(candidate.url, { signal, timeoutMs: 120_000 });
    record.catalogChapters = catalog.length;
    if (task.downloadDir) this.rememberResume(task);
    if (!catalog.length) throw new Error('Catalog is empty; download aborted');
    const identity = { title: candidate.title, author: candidate.author, sourceId: candidate.source.id, sourceName: candidate.source.name, bookUrl: candidate.url };

    record.state = 'fetching';
    record.stage = 'fetching';
    record.percent = 5;
    if (task.resumeDir) { task.downloadDir = task.resumeDir; this.rememberResume(task); }
    this.persist(task);
    const downloadTimeoutMs = this.options.downloadTimeoutMs ?? downloadTimeoutMsFor(catalog.length);
    const onProgress = (downloaded: number, total: number) => {
      record.downloadedChapters = downloaded;
      record.catalogChapters = total || catalog.length;
      record.percent = Math.max(record.percent, Math.min(80, 5 + Math.floor(75 * downloaded / Math.max(1, record.catalogChapters))));
      record.updatedAt = new Date(this.now()).toISOString();
      this.persist(task);
    };
    const download = task.resumeDir && engine.resume
      ? await engine.resume(candidate, { downloadDir: task.resumeDir, catalog, signal, timeoutMs: downloadTimeoutMs, onProgress })
      : await engine.download(candidate, {
        signal, catalogChapters: catalog.length, timeoutMs: downloadTimeoutMs, onProgress,
        onDownloadDir: (downloadDir) => { task.downloadDir = downloadDir; this.rememberResume(task); },
      });
    task.downloadDir = download.downloadDir;
    record.downloadedChapters = download.files.length;
    if (signal.aborted) throw new Error('cancelled');
    if (!download.files.length) throw new Error(`No body was acquired (engine exit ${download.exitCode})`);

    record.state = 'validating';
    record.stage = 'validating';
    record.percent = 82;
    record.downloadedChapters = download.files.length;
    this.persist(task);
    let catalogAfter: CatalogChapter[] | undefined;
    try { catalogAfter = await engine.toc(candidate.url, { signal, timeoutMs: 120_000 }); }
    catch (error) { if (signal.aborted) throw error; }
    let issues: NovelIntegrityIssue[] = [];
    let warnings: NovelIntegrityIssue[] = [];
    const observations: NonNullable<LibraryImportOptions['observations']> = [];
    const available = new Set(download.files.map(file => file.order));
    const missing = catalog.filter(chapter => !available.has(chapter.order) && !isAnnouncementTitle(chapter.title));
    for (const chapter of missing) observations.push({type:'missing_chapter_number',detail:`Source catalog entry ${chapter.order} (${chapter.title}) has no acquired body`,confirmed:true,chapterNumber:chapter.order});
    if (!catalogAfter || JSON.stringify(catalog) !== JSON.stringify(catalogAfter)) observations.push({type:'catalog_partial',detail:catalogAfter ? 'Source catalog changed after acquisition; completeness remains unverified' : 'Post-acquisition catalog unavailable',confirmed:false});
    if (download.timedOut) warnings.push({code:'download_timed_out',message:`Engine download timed out; ${download.files.length} acquired chapter bodies retained for unified review`});
    else if (download.exitCode !== 0) warnings.push({code:'source_fallback',message:`Engine exited ${download.exitCode}; acquired bodies retained for unified review`});
    const source = this.sourceForUrl(candidate.url);
    if (this.options.pageProbe && source?.probe) {
      // An unavailable probe is a warning: the source page could not be read
      // (timeout, selector drift), but it did not prove a missing page. A
      // probe that actually finds a missing/short page remains blocking.
      const probeTimeout = this.options.probeTimeoutMs ?? Math.min(120_000, Math.max(20_000, catalog.length * 900));
      const probeSignal = AbortSignal.any([signal, AbortSignal.timeout(probeTimeout)]);
      try {
        // Announcement pages are never part of the book; probing them would
        // compare an author note against story text.
        const probeCatalog = catalog.filter((chapter) => !isAnnouncementTitle(chapter.title));
        const probeIssues = await this.options.pageProbe.probe(source, probeCatalog, download.files, probeSignal);
        for (const issue of probeIssues) {
          if (issue.code === 'page_probe_unavailable') warnings = [...warnings, issue];
          else issues = [...issues, issue];
        }
      } catch (error) {
        if (signal.aborted) throw error;
        warnings = [...warnings, { code: 'page_probe_unavailable', message: `Page probe stopped: ${(error as Error).message}` }];
      }
    }
    for (const issue of issues) observations.push({type:issue.code === 'page_probe_missing_page' ? 'page_marker' : 'catalog_partial',detail:issue.message,confirmed:issue.code === 'page_probe_missing_page',...(issue.chapter !== undefined ? {chapterNumber:issue.chapter} : {})});
    record.stage = 'importing'; record.percent = 96; this.persist(task);
    const chapters = [...download.files].sort((left,right)=>left.order-right.order).map(file => ({order:file.order,title:file.title,text:stripLeadingTitle(file.text,file.title)}));
    const validatedFile = join(download.taskDir, 'retained-content.txt');
    writeFileSync(validatedFile, composeValidatedText(identity, chapters), 'utf8');
    const metadata = {filename:`so-novel-${candidate.source.id}-${candidate.revision}.txt`,title:candidate.title,author:candidate.author};
    const options: LibraryImportOptions = {
      source:{kind:'novel_engine',id:String(candidate.source.id),sourceUrl:candidate.url,declaredTitle:candidate.title,declaredAuthor:candidate.author,declaredChapters:catalog.length},
      wanted:{title:record.title,author:record.author},declared:{title:candidate.title,author:candidate.author},
      catalog:{present:true,partial:missing.length>0,ambiguous:!catalogAfter,mixedEdition:false,missingNumbers:missing.length,orderRegressions:0,startUnknown:0,conflicts:0,quarantined:0,declaredChapters:catalog.length,entries:download.files.length},
      observations,
    };
    let processed: ProcessedContent | undefined;
    try {
      if (this.options.processFile) processed=this.options.processFile(metadata,validatedFile,options);
      else {
        const {createHash}=await import('node:crypto'); const bytes=readFileSync(validatedFile);
        processed=new ContentProcessor({dir:join(this.options.workDir,'content-integrity')}).processDirect({...options,source:options.source!,file:validatedFile,sha256:createHash('sha256').update(bytes).digest('hex'),bytes:bytes.length});
      }
    } catch (error) {
      // Unified admission owns UNKNOWN: a technical review failure must not
      // discard readable acquired text. Library records the structured outage.
      warnings.push({code:'integrity_report_failed',message:`Unified review failed (${(error as Error).message.slice(0,200)}); readable bodies retained and import continues as UNKNOWN`});
    }
    if (processed) { options.integrity=processed; record.integrity=processed.summary; record.partial=processed.report.state==='N3_CONFIRMED_PARTIAL'; }
    else { delete options.integrity; record.partial=false; }
    record.retainedFile=validatedFile;
    task.prepared={file:validatedFile,metadata,options};
    mkdirSync(join(this.dir,'partial'),{recursive:true});
    writeFileSync(join(this.dir,'partial',task.id+'.json'),JSON.stringify({candidate:task.candidate,prepared:task.prepared}));
    if (processed && !processed.admission.importable) return {complete:false,reason:'N4_UNUSABLE: retained original cannot be used as a normal novel',issues};
    if (record.origin==='autonomous' && record.partial) {
      record.requiresPartialConfirmation=true;record.state='failed';record.stage='done';record.error='Readable partial content retained; explicit manual partial import required';this.persist(task);this.notifyTerminal(task);return {complete:true};
    }
    const imported=this.importer(validatedFile,metadata,options);
    if (!processed) record.integrity=(imported.book as {integrity?: IntegritySummary}).integrity;
    record.bookKey = imported.book.key;
    record.state = 'complete';
    record.stage = 'done';
    if (!record.partial) {
      this.forgetResume(candidate);
      for (const previous of this.tasks.values()) {
        if(previous.id!==task.id && this.resumeKey(previous.candidate)===this.resumeKey(candidate)) {
          previous.downloadDir=undefined;previous.resumeDir=undefined; // Retained files stay on disk; a completed successor needs no stale resume suggestion.
        }
      }
    }
    record.percent = 100;
    record.issues = issues; record.issueCount=issues.length;
    record.warnings = [...record.warnings, ...warnings];
    record.warningCount = record.warnings.length;
    record.updatedAt = new Date(this.now()).toISOString();
    this.persist(task);
    this.notifyTerminal(task);
    return { complete: true };
  }
  private fail(task: InternalTask, error: string, issues: NovelIntegrityIssue[] = []): void {
    if (task.downloadDir) this.rememberResume(task);
    task.record.state = 'failed';
    task.record.stage = 'done';
    task.record.error = error.slice(0, 1000);
    task.record.issues = issues;
    task.record.issueCount = issues.length;
    task.record.updatedAt = new Date(this.now()).toISOString();
    this.persist(task);
    this.notifyTerminal(task);
  }

  private cancelRecord(task: InternalTask, error: string): void {
    if (task.record.state === 'complete' || task.record.state === 'failed') return;
    if (task.downloadDir) this.rememberResume(task);
    task.record.state = 'cancelled';
    task.record.stage = 'done';
    task.record.error = error;
    task.record.updatedAt = new Date(this.now()).toISOString();
    this.persist(task);
    this.notifyTerminal(task);
  }

  private notifyTerminal(task: InternalTask): void {
    const key = `${task.id}:${task.record.state}`;
    if (this.notified.has(key)) return;
    this.notified.add(key);
    try { this.options.onTaskTerminal?.(view(task.record)); } catch { /* event delivery is best-effort; state remains durable */ }
  }

  private resumeKey(candidate: NovelSearchCandidate): string {
    return `${candidate.source.id}|${candidate.url}`;
  }

  private loadResumeIndex(): void {
    try {
      const parsed = JSON.parse(readFileSync(this.resumeIndexFile, 'utf8')) as Record<string, ResumeEntry>;
      for (const [key, raw] of Object.entries(parsed)) {
        if (!raw || typeof raw.downloadDir !== 'string' || !existsSync(raw.downloadDir)) continue;
        const separator = key.indexOf('|');
        const sourceId = Number(separator > 0 ? key.slice(0, separator) : 0);
        const url = separator > 0 ? key.slice(separator + 1) : '';
        const source = raw.source && Number.isSafeInteger(raw.source.id) ? raw.source : { id: sourceId, name: this.sources.find((item) => item.id === sourceId)?.name ?? `source-${sourceId}` };
        this.resumeIndex.set(key, {
          downloadDir: raw.downloadDir, title: raw.title ?? '', author: raw.author ?? '',
          source: { ...source }, url: raw.url ?? url, revision: raw.revision ?? '0000000000000000',
          catalogChapters: Number.isSafeInteger(raw.catalogChapters) ? raw.catalogChapters : 0,
          updatedAt: raw.updatedAt ?? new Date(this.now()).toISOString(),
        });
      }
    } catch { /* no index yet */ }
  }

  private saveResumeIndex(): void {
    try { writeFileSync(this.resumeIndexFile, `${JSON.stringify(Object.fromEntries(this.resumeIndex), null, 2)}\n`, 'utf8'); }
    catch { /* resume is best-effort */ }
  }

  private rememberResume(task: InternalTask): void {
    if (!task.downloadDir) return;
    const key = this.resumeKey(task.candidate);
    this.resumeIndex.set(key, {
      downloadDir: task.downloadDir, title: task.candidate.title, author: task.candidate.author,
      source: { ...task.candidate.source }, url: task.candidate.url, revision: task.candidate.revision,
      catalogChapters: task.record.catalogChapters, updatedAt: new Date(this.now()).toISOString(),
    });
    this.invalidateResume(key);
    this.saveResumeIndex();
  }

  private forgetResume(candidate: NovelSearchCandidate): void {
    const key = this.resumeKey(candidate);
    if (this.resumeIndex.delete(key)) {
      this.invalidateResume(key);
      this.saveResumeIndex();
    }
  }

  private persist(task: InternalTask): void {
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(join(this.dir, `${task.id}.json`), `${JSON.stringify(view(task.record), null, 2)}\n`, 'utf8');
  }

  /** Keep only the newest records; never delete an active or queued task. */
  private prune(): void {
    const finished = [...this.tasks.values()]
      .filter((task) => !this.activeId || task.id !== this.activeId)
      .filter((task) => ['complete', 'failed', 'cancelled'].includes(task.record.state))
      .sort((a, b) => a.record.createdAt.localeCompare(b.record.createdAt));
    while (this.tasks.size >= this.maxTasks && finished.length) {
      const removed = finished.shift()!;
      this.tasks.delete(removed.id);
      rmSync(join(this.dir, `${removed.id}.json`), { force: true });
    }
    const records = readdirSync(this.dir).filter((name) => /^[a-f0-9-]{36}\.json$/u.test(name))
      .map((name) => ({ name, time: statSync(join(this.dir, name)).mtimeMs }))
      .sort((a, b) => b.time - a.time);
    const known = new Set([...this.tasks.keys()].map((id) => `${id}.json`));
    for (const item of records.slice(this.maxTasks)) {
      if (known.has(item.name)) continue;
      rmSync(join(this.dir, item.name), { force: true });
    }
  }
}

function matchRank(match: CandidateMatch): number {
  return match === 'exact' ? 0 : match === 'title' ? 1 : match === 'author' ? 2 : 3;
}
