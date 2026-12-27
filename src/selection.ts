import { randomUUID, createHash } from 'node:crypto';
import { statfsSync } from 'node:fs';
import type { RunPhase, WorldHost } from 'cortico/core/types.ts';
import { nowIso } from 'cortico/core/util.ts';
import type { BookfishConfigSection } from './config.ts';
import type { Library } from './library.ts';
import type { ReadingScheduler } from './scheduler.ts';
import type { NovelFetches, NovelSearchJobView, NovelTaskView } from './novel-fetch.ts';
import { normalizeTitle as normalizeIdentity, normalizeAuthor, type NovelSearchCandidate } from './novel-match.ts';
import { workKey, type FailedWork, type ReadingQueueItem, type SelectionCandidate,
  type SelectionFailure, type SelectionIntent, type SelectionRound, type SelectionState,
} from './selection-types.ts';
import { setItemNotBefore } from './reading-plan.ts';

const OPPORTUNITY_INTERVAL_MS = 30_000;
const CANDIDATE_TTL_MS = 30 * 60_000;
const ROUND_COOLDOWN_MS = 6 * 60 * 60_000;
const MAX_ROUND_ATTEMPTS = 3;
const TERMINAL_INTENTS = new Set(['abandoned','cancelled','completed','failed']);

export interface SelectionGate { allowed: boolean; code: string; message: string }
export interface SelectionViewIntent {
  id: string; title: string; author: string; reason: string; status: string; createdAt: number; updatedAt: number;
  source?: string; candidateCount: number; bookKey?: string; failure?: SelectionFailure;
  candidates?: Array<{ candidateId: string; title: string; author: string; source: string; available: boolean; expiresAt: number }>;
  task?: { id: string; state: string; stage: string; percent: number; downloaded: number; total: number; error?: string; warningCount: number };
  acquisitionTaskId?: string;
  choiceStage?: string; guidance?: string;
  txtIdentity?: { taskStatus: string; wantedIdentity: { title: string; author?: string }; declaredIdentity: { title?: string; author?: string }; libraryDisplayIdentity?: { title: string; author: string } };
}
/** Read-only fact that a shelf book gained newly appended unread content. */
export interface SelectionUpdateAwareness {
  books: Array<{ bookKey: string; title: string; unreadChapters: number; unreadSegments: number; continueAtNewContent: boolean; readToEndBeforeAppend: boolean }>;
  /** Whether the currently selected book has unread appended content. */
  selectedHasNew: boolean;
  totalUnreadChapters: number;
  /** Context note for the model: optional, never forces a reply or a book switch. */
  note: string | null;
}
export interface SelectionView {
  enabled: boolean; mode: 'notify' | 'auto'; gate: SelectionGate;
  intents: SelectionViewIntent[];
  queue: Array<ReadingQueueItem & { bookExists: boolean; bookComplete: boolean; sourceTitle?: string }>;
  commitment: null | { intentId: string; bookKey: string; title: string; readiness: string | null; complete: boolean };
  round: null | { day: string; attempts: number; status: string; cooldownUntil: number | null; workTitles: string[] };
  cooldownUntil: number | null;
  lastOpportunityDay: string | null;
  notice: string | null;
  /** Context only: appended chapters available on the shelf; never interrupts or forces a response. */
  updates: SelectionUpdateAwareness;
}

export interface SelectionSummary {
  enabled: boolean; mode: 'notify' | 'auto'; gate: SelectionGate;
  intent: SelectionViewIntent | null;
  queue: Array<{ intentId: string; title: string; bookKey: string; status: string; notBefore: number | null }>;
  commitment: SelectionView['commitment'];
  round: SelectionView['round'];
  updates: SelectionUpdateAwareness;
}

interface SelectionOptions {
  library: Library;
  novelFetches: NovelFetches;
  scheduler: ReadingScheduler;
  cfg: () => BookfishConfigSection;
  timezone: string;
  now?: () => number;
}

type SelectionBook = ReturnType<Library['panelBooks']>[number];

function clampText(value: unknown, name: string, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(`Invalid ${name}`);
  return value.trim();
}

function dayOf(now: number, timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** Mechanical coordinator for autonomous book selection. It never reports reading progress. */
export class SelectionCoordinator {
  private host?: WorldHost;
  private timer?: ReturnType<typeof setInterval>;
  private phase: RunPhase['state'] | 'unknown' = 'unknown';
  private idleSince = 0;
  private stopped = true;
  private suppressingEvents = false;
  private readonly now: () => number;

  constructor(private readonly options: SelectionOptions) {
    this.now = options.now ?? Date.now;
  }

  private get cfg(): BookfishConfigSection { return this.options.cfg(); }
  private day(): string { return dayOf(this.now(), this.options.timezone); }
  private at(): string { return new Date(this.now()).toISOString(); }
  private state(): SelectionState { return this.options.library.selection(); }
  private update<T>(action: (state: SelectionState) => T): T { return this.options.library.updateSelection(action); }

  start(host: WorldHost): void {
    if (this.host) return;
    this.host = host;
    this.stopped = false;
    this.recover();
    this.timer = setInterval(() => { void this.tick(); }, OPPORTUNITY_INTERVAL_MS);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.host = undefined;
    this.phase = 'unknown';
  }

  onRunPhase(phase: RunPhase): void {
    if (phase.state === 'idle' && this.phase !== 'idle') this.idleSince = this.now();
    this.phase = phase.state;
  }

  /** Restart reconciliation: never re-download, re-import or re-queue an already terminal fact. */
  private recover(): void {
    this.suppressingEvents = true;
    try {
      const state = this.state();
      for (const intent of state.intents) {
        if(intent.status==='awaiting_choice'){if(intent.queueOnImport)this.update(draft=>{draft.intents.find(row=>row.id===intent.id)!.queueOnImport=false;});continue;}
        if (intent.status === 'searching') {
          this.deferIntent(intent.id, 'searching', '扩展重启中断了搜索，未自动重试。');
          continue;
        }
        if (intent.status === 'acquiring' && intent.acquisitionTaskId) {
          if (intent.acquisitionKind === 'txt') {
            this.deferIntent(intent.id, 'retired_acquisition_route', '旧浏览器获取功能已移除；已入架正文保留，未完成任务不再恢复。');
            continue;
          }
          // The importer may have committed the book just before the process died,
          // before the task record or intent receipt was written. Match the exact
          // normalized work and queue that existing book instead of downloading it again.
          const recovered = this.existingWork(intent);
          const persisted = this.options.novelFetches.persisted(intent.acquisitionTaskId);
          if (recovered) {
            this.fulfill(intent.id, recovered.key);
          } else if (persisted?.state === 'complete' && persisted.bookKey && this.bookExists(persisted.bookKey)) {
            this.fulfill(intent.id, persisted.bookKey);
          } else if (persisted?.state === 'failed') {
            this.recordFailure(intent.id, this.classifyFailure(persisted.error ?? '获取失败'), 'persisted');
          } else if (persisted?.state === 'cancelled') {
            this.deferIntent(intent.id, 'cancelled', '获取任务在重启前已被取消。');
          } else {
            this.deferIntent(intent.id, 'restart_interrupted', '扩展重启中断了获取，未自动续传；之后需重新自主搜索或由用户手动继续。');
          }
        }
      }
      this.reconcileQueue();
      this.refresh();
    } finally { this.suppressingEvents = false; }
  }

  private bookMap() {
    const map = new Map<string, SelectionBook>();
    for (const book of this.options.library.panelBooks()) map.set(book.key, book);
    return map;
  }

  private bookExists(bookKey: string): boolean {
    return this.options.library.panelBooks().some((book) => book.key === bookKey);
  }

  private bookView(bookKey: string) {
    return this.options.library.panelBooks().find((book) => book.key === bookKey);
  }

  private existingWork(intent: SelectionIntent) {
    const title = normalizeIdentity(intent.title), author = normalizeAuthor(intent.author);
    return this.options.library.panelBooks().find((book) => normalizeIdentity(book.title) === title && normalizeAuthor(book.author) === author);
  }

  /** Refresh derived commitment/queue facts. Writes only when a meaning changed. */
  refresh(books?: Map<string, SelectionBook>): SelectionState {
    const before = this.state();
    if (!before.intents.some((intent) => intent.bookKey)) return before;
    let lookup = books;
    let changed = false;
    const next = structuredClone(before);
    for (const intent of next.intents) {
      if (!intent.bookKey) continue;
      lookup ??= this.bookMap();
      const book = lookup.get(intent.bookKey);
      if (!book) {
        if (!TERMINAL_INTENTS.has(intent.status)) {
          intent.status = 'abandoned'; changed = true;
          intent.failure = { code: 'book_not_found', message: '这本书已不在书架，自选书承诺结束。', at: this.now() };
          intent.updatedAt = this.now();
        }
        continue;
      }
      if (intent.status === 'fulfilled' || intent.status === 'reading') {
        if (book.complete) {
          intent.status = 'completed'; intent.updatedAt = this.now(); changed = true;
        } else if (intent.status === 'fulfilled') {
          intent.status = 'reading'; intent.updatedAt = this.now(); changed = true;
        }
      }
    }
    if (!changed) return before;
    // Only intent-level facts are persisted here. `next.queue` is a projection of
    // the single reading plan, never a second stored queue.
    return this.update((draft) => {
      draft.intents = next.intents;
      draft.failures = next.failures;
      if (next.round) draft.round = next.round; else delete draft.round;
      if (next.lastOpportunityDay !== undefined) draft.lastOpportunityDay = next.lastOpportunityDay; else delete draft.lastOpportunityDay;
      if (next.lastOpportunityAt !== undefined) draft.lastOpportunityAt = next.lastOpportunityAt; else delete draft.lastOpportunityAt;
      return structuredClone(draft);
    });
  }

  private commitment(state: SelectionState, books?: Map<string, SelectionBook>): SelectionState['intents'][number] | undefined {
    if (!state.intents.some((intent) => !!intent.bookKey && ['fulfilled', 'reading'].includes(intent.status))) return undefined;
    const lookup = books ?? this.bookMap();
    return state.intents.find((intent) => {
      if (!intent.bookKey || !['fulfilled', 'reading'].includes(intent.status)) return false;
      return !lookup.get(intent.bookKey)?.complete;
    });
  }

  private baseGate(state?: SelectionState, books?: Map<string, SelectionBook>): SelectionGate {
    if (!this.cfg.autonomousAcquisition) return { allowed: false, code: 'autonomous_disabled', message: '自主找书开关未开启。' };
    if (!this.cfg.allowNetwork) return { allowed: false, code: 'network_disabled', message: '小说书源网络访问已关闭，自主找书暂停。' };
    if (this.options.library.isPaused()) return { allowed: false, code: 'reading_paused', message: '阅读已暂停；自主找书也会暂停，不会用获取成功解除暂停。' };
    const snapshot = state ?? this.refresh(books);
    const commitment = this.commitment(snapshot, books);
    if (commitment) return { allowed: false, code: 'self_selected_unfinished', message: `自选书《${commitment.title}》还没读完，暂不找下一本；排队、暂停、临时切书和连载追平都不解除。` };
    const round = snapshot.round;
    const today = round?.day === this.day();
    if (round?.status === 'paused' && today) return { allowed: false, code: 'round_paused', message: '上一轮因全局原因暂停，未自动换书；请稍后重新开始。' };
    if (round?.status === 'succeeded' && today) return { allowed: false, code: 'round_exhausted', message: '今天已经成功找到一本自选书；先读完它，或明天再找。' };
    if ((round?.cooldownUntil ?? 0) > this.now()) {
      const until = new Date(round!.cooldownUntil!).toISOString();
      return { allowed: false, code: 'cooldown', message: `本轮三本都没成功，进入冷却（至 ${until}），不会连续换书。` };
    }
    if (round?.status === 'exhausted' && today && !round.cooldownUntil) {
      return { allowed: false, code: 'cooldown', message: '本轮三本都没成功，先停下冷却。' };
    }
    return { allowed: true, code: 'allowed', message: '' };
  }

  gate(): SelectionGate {
    return this.baseGate();
  }

  /** Start a search for one concrete work. Requires both title and author. */
  startSearch(input: { title?: unknown; author?: unknown; reason?: unknown }): Record<string, unknown> {
    const title = clampText(input.title, 'title', 200);
    const author = clampText(input.author, 'author', 100);
    const reason = clampText(input.reason, 'reason', 1000);
    const gate = this.gate();
    if (!gate.allowed) return { allowed: false, gate, nextAction: 'stop' };
    const key = workKey(title, author);
    const existing = this.options.library.list().find((book) => normalizeIdentity(book.title) === normalizeIdentity(title) && normalizeAuthor(book.author) === normalizeAuthor(author));
    if (existing) {
      return { allowed: false, gate: { allowed: false, code: 'already_in_library', message: `《${existing.title}》已经在书架，不再重复获取。` }, bookKey: existing.key, nextAction: 'stop' };
    }
    const state = this.state();
    if (state.intents.some((intent) => intent.status === 'searching' || intent.status === 'acquiring')) {
      return { allowed: false, gate: { allowed: false, code: 'acquisition_in_progress', message: '已有一条自选书获取在进行，先等它结束。' }, nextAction: 'stop' };
    }
    if (state.failures.some((failure) => failure.workKey === key && failure.day === this.day())) {
      return { allowed: false, gate: { allowed: false, code: 'duplicate_work', message: '这本作品今天已经失败过，不因换源或换版本再次尝试；请换另一本不同作品。' }, nextAction: 'another_work' };
    }
    if (state.round?.day === this.day() && state.round.workKeys.includes(key)) {
      return { allowed: false, gate: { allowed: false, code: 'duplicate_work', message: '这本作品本轮已经尝试过，不因换源或换版本重复获取；请换另一本不同作品。' }, nextAction: 'another_work' };
    }
    const now = this.now();
    const round: SelectionRound = state.round && state.round.day === this.day() && state.round.status === 'open'
      ? { ...state.round, workKeys: [...state.round.workKeys, key] }
      : { id: randomUUID(), day: this.day(), startedAt: now, workKeys: [key], status: 'open', cooldownUntil: null };
    if (round.workKeys.length > MAX_ROUND_ATTEMPTS) {
      return { allowed: false, gate: { allowed: false, code: 'round_exhausted', message: '这一轮已尝试三本不同作品，先停下冷却。' }, nextAction: 'stop' };
    }
    const intent: SelectionIntent = {
      id: randomUUID(), createdAt: now, updatedAt: now, title, author, reason, status: 'proposed',
      origin: 'autonomous', candidates: [], queueOnImport: true,
    };
    try {
      const job = this.options.novelFetches.startSearch(title, author);
      intent.status = 'searching'; intent.searchJobId = job.id;
      this.update((draft) => {
        draft.intents = [...draft.intents, intent].slice(-50);
        draft.round = round;
        draft.lastOpportunityDay = this.day();
        draft.lastOpportunityAt = now;
      });
      return { allowed: true, intentId: intent.id, searchJobId: job.id, gate: { allowed: true, code: 'searching', message: '正在搜索；完成后会收到一次终态通知，不需要反复轮询。' } };
    } catch (error) {
      const failure = this.classifyFailure((error as Error).message);
      // A failed start is global if the engine is unavailable; no attempt is consumed.
      this.update((draft) => {
        draft.round = { ...(draft.round ?? round), workKeys: draft.round?.workKeys.filter((value) => value !== key) ?? [], status: failure.global ? 'paused' : draft.round?.status ?? 'open' };
        const deferred: SelectionIntent = { ...intent, status: 'deferred', failure: { code: failure.code, message: (error as Error).message.slice(0, 1000), at: now } };
        draft.intents = [...draft.intents, deferred].slice(-50);
      });
      return { allowed: false, intentId: intent.id, gate: { allowed: false, code: failure.code, message: failure.message }, nextAction: failure.global ? 'wait' : 'another_work' };
    }
  }

  private classifyFailure(message: string): { code: string; global: boolean; message: string } {
    const text = message.slice(0, 1000);
    if (/ENOSPC|no space|disk full|磁盘|空间不足/iu.test(text)) return { code: 'disk_full', global: true, message: '磁盘空间不足，自动获取已暂停。' };
    if (/engine unavailable|runtime|java|spawn|引擎|Too many novel fetch tasks/iu.test(text)) return { code: 'engine_unavailable', global: true, message: '小说引擎或获取队列不可用，自动获取已暂停。' };
    if (/Bookfish is stopping/iu.test(text)) return { code: 'cancelled', global: true, message: '扩展正在停止，自动获取已暂停。' };
    if (/network|offline|ENOTFOUND|EAI_AGAIN|ECONN|ETIMEDOUT|fetch failed|网络/iu.test(text)) return { code: 'network_disabled', global: true, message: '网络请求失败，自动获取已暂停，不连续换书。' };
    if (/cancel|取消/iu.test(text)) return { code: 'cancelled', global: true, message: '任务被取消，自动获取已暂停。' };
    if (/N4_UNUSABLE/iu.test(text)) return { code: 'integrity_failed', global: false, message: '正文不可读，原件和质量证据已保留。' };
    return { code: 'fetch_failed', global: false, message: text || '获取失败。' };
  }

  onSearchDone(job: NovelSearchJobView): void {
    if (this.stopped) return;
    const state = this.state();
    const intent = state.intents.find((entry) => entry.searchJobId === job.id);
    if (!intent || intent.status !== 'searching') return;
    if (job.state === 'failed') {
      this.recordFailure(intent.id, this.classifyFailure(job.error ?? '搜索失败'), 'search');
      return;
    }
    const candidates = (job.candidates ?? []).filter((candidate) => candidate.match === 'exact' && this.sourceAllowed(candidate.source.id));
    if (!candidates.length) {
      // A short title is often an abbreviation; tell the model the full name it
      // could retry with instead of failing blind. Stub editions are named so
      // a 4-chapter page is not mistaken for a real edition.
      const hint = (job.suggestions ?? []).find((suggestion) => this.sourceAllowed(suggestion.source.id)) ?? job.suggestions?.[0];
      const stub = (job.abridged ?? [])[0];
      const stubNote = stub ? `只找到疑似残缺版本（${stub.chapters} 章，其他版本最多 ${stub.largestChapters} 章）。` : '';
      this.recordFailure(intent.id, { code: 'no_result', global: false,
        message: `没有找到书名、作者和允许书源都精确匹配的版本。${stubNote}${hint ? `可能是书名简称，可改用《${hint.title}》${hint.author ? `（${hint.author}）` : ''}重试。` : ''}` }, 'search');
      return;
    }
    const expiresAt = this.now() + CANDIDATE_TTL_MS;
    const stored: SelectionCandidate[] = candidates.slice(0, 12).map((candidate) => ({
      id: randomUUID(), title: candidate.title, author: candidate.author, url: candidate.url,
      revision: candidate.revision, latestChapter: candidate.latestChapter ?? '',
      source: { ...candidate.source }, match: 'exact', expiresAt,
    }));
    this.update((draft) => {
      const target = draft.intents.find((entry) => entry.id === intent.id);
      if (!target || target.status !== 'searching') return;
      target.candidates = stored; target.status = 'awaiting_choice'; target.updatedAt = this.now();
    });
    const updated = this.state().intents.find((entry) => entry.id === intent.id);
    if (!updated || updated.status !== 'awaiting_choice') return;
    if (this.cfg.autonomousAcquisitionMode === 'auto') {
      void this.autoAcquire(intent.id, stored);
    } else {
      this.announce(updated, 'awaiting_choice', 'search');
    }
  }

  private sourceAllowed(sourceId: number): boolean {
    const allowed = this.cfg.autonomousSourceIds;
    if (!allowed) return true;
    return allowed.split(',').map((value) => Number(value.trim())).filter((value) => Number.isSafeInteger(value)).includes(sourceId);
  }

  acquireCandidate(candidateId: unknown, automatic = false): Record<string, unknown> {
    const key = clampText(candidateId, 'candidateId', 80);
    const intent = this.state().intents.find((entry) => entry.candidates.some((candidate) => candidate.id === key));
    if (!intent) throw new Error('Unknown server candidate id; search again');
    return this.acquire(intent.id, key, automatic);
  }

  private candidatePayload(candidate: SelectionCandidate): NovelSearchCandidate {
    return { title: candidate.title, author: candidate.author, url: candidate.url, revision: candidate.revision,
      source: { ...candidate.source }, latestChapter: candidate.latestChapter, lastUpdateTime: '' };
  }

  /**
   * In auto mode, probe exact candidates before starting any download. A
   * candidate whose catalog already fails the same gate is skipped in favor
   * of another exact source; after all fail, the work is failed once, not
   * retried by changing source later.
   */
  private async autoAcquire(intentId: string, candidates: SelectionCandidate[]): Promise<void> {
    const failures: string[] = [];
    for (const candidate of candidates.slice(0, 6)) {
      const current = this.state().intents.find((entry) => entry.id === intentId);
      if (!current || current.status !== 'awaiting_choice') return;
      try {
        const check = await this.options.novelFetches.checkCandidate(this.candidatePayload(candidate));
        if (check.ok) {
          this.acquire(intentId, candidate.id, true);
          return;
        }
        failures.push(`${candidate.source.name}: ${check.reason ?? 'catalog rejected'}`);
        const classified = this.classifyFailure(check.reason ?? '');
        if (classified.global) {
          this.deferIntent(intentId, classified.code, `${classified.message}（候选目录预检失败）`);
          return;
        }
      } catch (error) {
        const message = (error as Error).message || 'candidate preflight failed';
        failures.push(`${candidate.source.name}: ${message}`);
        const classified = this.classifyFailure(message);
        if (classified.global) {
          this.deferIntent(intentId, classified.code, classified.message);
          return;
        }
      }
    }
    const current = this.state().intents.find((entry) => entry.id === intentId);
    if (!current || current.status !== 'awaiting_choice') return;
    this.recordFailure(intentId, { code: 'catalog_rejected', global: false,
      message: `所有精确候选的目录预检都未通过：${failures.slice(0, 4).join('；')}` }, 'preflight');
  }

  acquire(intentId: unknown, candidateId: unknown, automatic = false): Record<string, unknown> {
    const id = clampText(intentId, 'intentId', 80);
    const candidateKey = clampText(candidateId, 'candidateId', 80);
    const state = this.refresh();
    const intent = state.intents.find((entry) => entry.id === id);
    if (!intent) throw new Error('Selection intent not found');
    if (intent.status === 'acquiring' && intent.acquisitionTaskId) {
      return { allowed: true, duplicate: true, taskId: intent.acquisitionTaskId, intent: this.summary(id) };
    }
    if (intent.status !== 'awaiting_choice') throw new Error('This intent is not waiting for a candidate choice');
    const gate = this.gate();
    if (!gate.allowed) return { allowed: false, gate, nextAction: 'stop' };
    const candidate = intent.candidates.find((entry) => entry.id === candidateKey);
    if (!candidate) throw new Error('Candidate does not belong to this intent');
    if (candidate.expiresAt <= this.now()) throw new Error('Candidate has expired; search again');
    if (candidate.match !== 'exact' || !this.sourceAllowed(candidate.source.id)) throw new Error('Candidate is not an exact allowed edition');
    if (this.options.library.list().some((book) => normalizeIdentity(book.title) === normalizeIdentity(candidate.title) && normalizeAuthor(book.author) === normalizeAuthor(candidate.author))) {
      throw new Error('This work is already in the library');
    }
    const budget = Number.isSafeInteger(this.cfg.autonomousDiskBudgetMb) ? this.cfg.autonomousDiskBudgetMb! : 1024;
    try {
      const stats = statfsSync(this.options.library.dir);
      const freeBytes = Number(stats.bavail) * Number(stats.bsize);
      if (freeBytes < budget * 1024 * 1024) {
        const failure = { code: 'disk_full', global: true, message: `可用磁盘低于自主下载安全线 ${budget} MiB，获取已暂停。` };
        this.recordFailure(intent.id, failure, 'disk');
        return { allowed: false, gate: { allowed: false, code: failure.code, message: failure.message }, nextAction: 'wait' };
      }
    } catch { /* statfs is unavailable on some platforms; the engine still fails closed on disk errors */ }
    const payload = this.candidatePayload(candidate);
    let task: NovelTaskView;
    try {
      task = this.options.novelFetches.start(payload, 'autonomous');
    } catch (error) {
      const failure = this.classifyFailure((error as Error).message);
      this.recordFailure(intent.id, failure, 'acquire');
      return { allowed: false, gate: { allowed: false, code: failure.code, message: failure.message }, nextAction: failure.global ? 'wait' : 'another_work' };
    }
    this.update((draft) => {
      const target = draft.intents.find((entry) => entry.id === intent.id);
      if (!target) return;
      target.status = 'acquiring'; target.selectedCandidateId = candidate.id;
      target.acquisitionTaskId = task.id; target.updatedAt = this.now();
    });
    return { allowed: true, duplicate: false, taskId: task.id, state: task.state, intent: this.summary(intent.id), automatic };
  }

  onTaskTerminal(task: NovelTaskView): void {
    if (this.stopped) return;
    const state = this.refresh();
    const intent = state.intents.find((entry) => entry.acquisitionTaskId === task.id);
    if (!intent) return;
    if(TERMINAL_INTENTS.has(intent.status)&&intent.status!=='cancelled')return;
    if (task.state === 'complete') {
      if (!task.bookKey || !this.bookExists(task.bookKey)) {
        this.recordFailure(intent.id, { code: 'import_failed', global: false, message: '下载完成但未找到持久化书籍，未安排阅读。' }, 'import');
        return;
      }
      if (intent.status === 'cancelled') {
        // The user cancelled while import was already committing. Nothing can undo
        // the committed book; report the partial receipt and do not queue it.
        let announced: SelectionIntent | undefined;
        this.update((draft) => {
          const target = draft.intents.find((entry) => entry.id === intent.id);
          if (!target) return;
          target.bookKey = task.bookKey!; target.updatedAt = this.now();
          target.failure = { code: 'cancelled', message: '已入架，已取消后续排队；无法撤销已完成的导入。', at: this.now() };
          announced = structuredClone(target);
        });
        // An earlier fulfilment may already have added this book to the plan;
        // cancellation must remove it again (the shelf copy and progress stay).
        const queued = this.options.library.plan().items.find((entry) => entry.intentId === intent.id);
        if (queued) {
          try { this.options.library.removeFromPlan(queued.id, { status: 'removed', keepReading: true, reason: 'cancelled_after_import' }); }
          catch { /* already removed */ }
        }
        if (announced) this.announce(announced, 'cancelled_after_import', 'import');
        return;
      }
      this.fulfill(intent.id, task.bookKey);
      return;
    }
    if (task.requiresPartialConfirmation) {
      this.deferIntent(intent.id, 'partial_confirmation_required', '已取得可读残本；等待用户明确确认入架，不自动排入阅读计划。');
      return;
    }
    if (task.state === 'failed') {
      this.recordFailure(intent.id, this.classifyFailure(task.error ?? '获取失败'), 'terminal');
      return;
    }
    if (task.state === 'cancelled') {
      this.deferIntent(intent.id, 'cancelled', '获取被取消；不会自动换书或续传。');
    }
  }

  private recordFailure(intentId: string, failure: { code: string; global: boolean; message: string }, stage: string): void {    const state = this.refresh();
    const intent = state.intents.find((entry) => entry.id === intentId);
    if (!intent) return;
    const now = this.now();
    const key = workKey(intent.title, intent.author);
    let announced: SelectionIntent | undefined;
    this.update((draft) => {
      const target = draft.intents.find((entry) => entry.id === intentId);
      if (!target || ['completed', 'abandoned', 'cancelled'].includes(target.status)) return;
      target.updatedAt = now;
      target.failure = { code: failure.code, message: failure.message || stage, at: now };
      if (failure.global) {
        target.status = 'deferred';
        if (draft.round?.day === this.day()) {
          draft.round.status = 'paused';
          draft.round.workKeys = draft.round.workKeys.filter((value) => value !== key);
        }
      } else {
        target.status = 'failed';
        const failed: FailedWork = { workKey: key, day: this.day(), intentId, message: (failure.message || stage).slice(0, 500), at: now };
        draft.failures = [...draft.failures.filter((entry) => !(entry.workKey === key && entry.day === failed.day)), failed].slice(-200);
        if (draft.round?.day === this.day()) {
          if (draft.round.workKeys.length >= MAX_ROUND_ATTEMPTS) {
            draft.round.status = 'exhausted'; draft.round.cooldownUntil = now + ROUND_COOLDOWN_MS;
          } else draft.round.status = 'open';
        }
      }
      announced = structuredClone(target);
    });
    if (announced) this.announce(announced, stage, stage);
  }

  private deferIntent(intentId: string, code: string, message: string): void {
    const now = this.now();
    let announced: SelectionIntent | undefined;
    this.update((draft) => {
      const target = draft.intents.find((entry) => entry.id === intentId);
      if (!target || ['completed', 'abandoned', 'cancelled'].includes(target.status)) return;
      target.status = 'deferred'; target.updatedAt = now;
      if (code === 'policy_changed') {target.externalPolicyRevokedAt=now;target.queueOnImport=false;}
      target.failure = { code, message, at: now };
      if (draft.round?.day === this.day()) draft.round.status = 'paused';
      announced = structuredClone(target);
    });
    if (announced) this.announce(announced, 'deferred', code);
  }

  private fulfill(intentId: string, bookKey: string): void {
    const now = this.now();
    const book = this.bookView(bookKey);
    let announced: SelectionIntent | undefined;
    let queue = false;
    // Intent receipt and plan entry are one snapshot: a crash cannot leave
    // "reading" without a queued book, and a failed write rolls both back.
    this.options.library.addToPlanAtomic([bookKey], { source: 'persona', intentId }, (draft) => {
      const target = draft.intents.find((entry) => entry.id === intentId);
      if (!target||TERMINAL_INTENTS.has(target.status)||target.externalPolicyRevokedAt!==undefined||(target.status==='awaiting_choice'&&!target.queueOnImport)) return false;
      target.bookKey = bookKey; target.updatedAt = now;
      target.status = book?.complete ? 'completed' : 'reading';
      queue = !!(target.queueOnImport && book && !book.complete);
      if (draft.round?.day === this.day()) draft.round.status = 'succeeded';
      announced = structuredClone(target);
      return queue;
    });
    if (announced) this.announce(announced, 'book_added', 'import');
  }

  private announce(intent: SelectionIntent, status: string, stage: string): void {
    if (this.suppressingEvents || !this.host) return;
    const notified = 'v2:' + createHash('sha256').update(JSON.stringify([status,stage,intent.acquisitionTaskId ?? intent.searchJobId,intent.bookKey,intent.failure?.code])).digest('hex');
    if (intent.notified === notified) return;
    this.update((draft) => {
      const target = draft.intents.find((entry) => entry.id === intent.id);
      if (target) target.notified = notified;
    });
    const text = JSON.stringify({
      intentId: intent.id, title: intent.title, author: intent.author, status, stage,
      ...(intent.bookKey ? { bookKey: intent.bookKey } : {}),
      ...(intent.acquisitionTaskId ? { acquisitionTaskId: intent.acquisitionTaskId } : {}),
      ...(intent.failure ? { failure: intent.failure } : {}),
      guidance: status === 'book_added'
        ? 'The book is now in the local shelf and queued after the current book. This is not reading progress. Call bookfish_acquire(action="status") to verify the bookKey; optionally call bookfish_acquire(action="plan") to confirm the queue. Do not search for another self-selected book until this one is fully read or the user explicitly abandons it.'
        : status === 'awaiting_choice'
          ? this.choiceGuidance(intent, stage)
          : status === 'failed'
            ? 'This work failed terminally. Do not ask the user for permission and do not retry it, change source, change edition or resume it automatically. Immediately propose and search a DIFFERENT work in this round, at most three works.'
            : status === 'cancelled_after_import'
              ? 'The user cancelled during import. The verified book is already in the shelf, so it cannot be undone; it was NOT queued and the self-selected commitment is not active. Do not queue it or start another search on your own; ask the user what to do.'
              : 'Acquisition is paused for a global or user reason. Do not switch to another book automatically; wait for the user or the next opportunity.',
    });
    // A terminal failure or an edition choice needs a new model turn. Piggyback
    // can wait forever when no other event arrives, so wake once with flush.
    const trigger = ['failed', 'awaiting_choice', 'cancelled_after_import'].includes(status) ? 'flush' : 'piggyback';
    this.host.pushEvent({ type: 'bookfish.acquisition_changed', ts: nowIso(this.options.timezone), source: 'bookfish',
      origin: 'internal', senderKey: this.id(), text }, { trigger }).catch(() => undefined);
  }

  private choiceGuidance(intent: SelectionIntent, stage: string): string {
    if (intent.status !== 'awaiting_choice' || intent.externalPolicyRevokedAt !== undefined || !this.cfg.allowNetwork || !this.cfg.autonomousAcquisition)
      return 'Choice is paused or terminal. Inspect status for diagnostics; do not start or queue anything.';
    if(stage==='search' && intent.candidates.length>0 && !intent.bookKey && intent.failure?.code!=='identity_mismatch' && intent.acquisitionKind!=='txt')
      return 'Search returned exact candidates. Call bookfish_acquire(action="status") for server candidate ids, then bookfish_acquire(action="start") with one id, or stop if no edition is suitable.';
    return 'Choice stage is unclear or contradictory. Inspect status for diagnostics; do not assume search candidates or queue anything.';
  }

  private announceOpportunity(): string | null {
    const cfg = this.cfg;
    if (!cfg.autonomousAcquisition || !cfg.allowNetwork) return null;
    const current = this.options.library.status();
    if (current.paused) return null;
    if (current.current && !current.current.complete) return null;
    if (current.current && this.options.library.hasPendingReviewJob(current.current.key)) return null;
    if (current.pending) return null;
    const scheduler = this.options.scheduler.status();
    if (scheduler.routine || scheduler.active || scheduler.manual) return null;
    if (scheduler.restUntil) return null;
    const state = this.refresh();
    if (this.commitment(state)) return null;
    const gate = this.baseGate();
    if (!gate.allowed) return null;
    return '可选的自选书机会：书架目前没有正在读的书，或当前书已确认读完。你可以按自己的兴趣提出一本具体的书名和作者，说明想读的理由，并调用 bookfish_acquire(action="find")（title、author、reason）。优先选公版、独立成书、篇幅较短且书名作者明确的作品；尽量避开合集里的单篇、作者不明、刚发布的网文或版本不清的书，这些在公开书源里更容易没有可用的精确目录。只搜索真实存在的候选，不编造兴趣或版本。也可以不找书，不调用任何工具。若某本作品搜索无结果、获取失败或校验失败，换另一本不同作品；一轮最多三本，成功一本就停。自选书入架后，在确认读完前不再找下一本；暂停、临时切书、重启和连载追平都不解除。';
  }

  private async tick(): Promise<void> {
    if (this.stopped || !this.host) return;
    try {
      this.refresh();
      if (this.cfg.autonomousAcquisitionMode !== 'auto' && this.cfg.autonomousAcquisitionMode !== 'notify') return;
      if (this.phase !== 'idle' || this.now() - this.idleSince < 30_000) return;
      const day = this.day();
      if (this.state().lastOpportunityDay === day) return;
      if (!this.announceOpportunity()) return;
      this.update((draft) => { draft.lastOpportunityDay = day; draft.lastOpportunityAt = this.now(); });
      const host = this.host;
      host.pushDeferred({ type: 'bookfish.selection_opportunity', origin: 'internal', senderKey: 'bookfish',
        render: () => this.stopped ? null : this.announceOpportunity() }, { trigger: 'flush' });
    } catch { /* a scheduler probe must not break the World */ }
  }

  /** Called by the reading scheduler only at a real idle opportunity. */
  /**
   * The single plan owns cross-book hand-off now. Kept as a thin delegate so the
   * scheduler hook and the existing tests keep one entry point; the plan decides
   * the order for user-added and self-selected books alike.
   */
  autoAdvance(): boolean {
    if (!this.host) return false;
    return this.options.library.advancePlan(this.options.scheduler.status()).advanced;
  }

  /** Closing the feature or network cancels the still-uncommitted autonomous chain; manual tasks are untouched. */
  onConfigChanged(): void {
    if (this.stopped) return;
    if (this.cfg.autonomousAcquisition && this.cfg.allowNetwork) return;
    const reason = this.cfg.autonomousAcquisition ? '网络访问已关闭' : '自主找书开关已关闭';
    const state = this.state();
    for (const intent of state.intents) {
      if (!['searching', 'awaiting_choice', 'acquiring'].includes(intent.status)) continue;
      if (intent.acquisitionTaskId) {
        try { this.options.novelFetches.cancel(intent.acquisitionTaskId); } catch { /* terminal already */ }
      }
      this.deferIntent(intent.id, 'policy_changed', `${reason}，这次自选书获取已暂停，不自动换书。`);
    }
  }

  onSelectionChanged(_bookKey: string): void {
    // The plan derives "active" from the library's selected revision, so a manual
    // switch needs no queue bookkeeping here — only the derived intent facts.
    this.refresh();
  }

  plan(intentId: unknown, action: unknown, notBefore?: unknown): SelectionSummary {
    const id = clampText(intentId, 'intentId', 80);
    if (action !== 'queue' && action !== 'defer') throw new Error('Unsupported reading plan action');
    let when: number | undefined;
    if (notBefore !== undefined) {
      if (typeof notBefore !== 'string' || !notBefore) throw new Error('notBefore must be an ISO date-time');
      when = Date.parse(notBefore);
      if (!Number.isFinite(when) || when < this.now() || when > this.now() + 7 * 24 * 60 * 60_000) throw new Error('notBefore must be within the next seven days');
    }
    const state = this.refresh();
    const intent = state.intents.find((entry) => entry.id === id);
    if (!intent) throw new Error('Selection intent not found');
    if(TERMINAL_INTENTS.has(intent.status))throw new Error('Terminal selection intent cannot be reactivated; create a new intent');
    if (intent.externalPolicyRevokedAt !== undefined) {
      if (!this.cfg.allowNetwork || !this.cfg.autonomousAcquisition) throw new Error('Selection policy is disabled');
      if (action !== 'queue' || !intent.bookKey) throw new Error('An imported book and explicit queue decision are required to resume this revoked intent');
    }
    if (action === 'defer') {
      const item = this.options.library.plan().items.find((entry) => entry.intentId === id);
      if (!item) throw new Error('No queued reading item exists for this intent');
      this.options.library.updatePlan((plan) => setItemNotBefore(plan, item.id, when, this.now()));
      return this.summary(id);
    }
    if (intent.bookKey) {
      const book = this.bookView(intent.bookKey);
      if (!book) throw new Error('Book is no longer in the shelf');
      if (book.complete) throw new Error('Book is already complete');
      this.update((draft) => {
        const target = draft.intents.find((entry) => entry.id === id);
        if (target) {target.queueOnImport = true;delete target.externalPolicyRevokedAt;if(target.status==='awaiting_choice'||target.status==='deferred')target.status='reading';}
      });
      const existing = this.options.library.plan().items.find((entry) => entry.intentId === id);
      if (existing) {
        // Already in the single plan: only the optional deferral changes.
        this.options.library.updatePlan((plan) => setItemNotBefore(plan, existing.id, when, this.now()));
      } else {
        this.options.library.addToPlan([book.key], { source: 'persona', intentId: id, ...(when ? { notBefore: when } : {}) });
      }
    } else if (intent.status === 'acquiring' || intent.status === 'awaiting_choice' || intent.status === 'searching') {
      this.update((draft) => {
        const target = draft.intents.find((entry) => entry.id === id);
        if (target) target.queueOnImport = true;
      });
    } else {
      throw new Error('Only an acquiring or fulfilled intent can be queued');
    }
    return this.summary(id);
  }

  abandon(intentId: unknown, by: 'user' | 'pet' = 'user'): SelectionSummary {
    const id = clampText(intentId, 'intentId', 80);
    this.update((draft) => {
      const target = draft.intents.find((entry) => entry.id === id);
      if (!target) throw new Error('Selection intent not found');
      if(TERMINAL_INTENTS.has(target.status))return;
      target.status = 'abandoned'; target.updatedAt = this.now();
      target.queueOnImport=false;
      target.failure = { code: 'cancelled', message: by === 'pet' ? '大肥鱼放弃尚未形成阅读承诺的这次找书。' : '用户明确放弃这本自选书，承诺结束。', at: this.now() };
      if (draft.round?.day === this.day()) draft.round.status = 'paused';
    });
    // The plan entry leaves the queue but the shelf copy and its progress stay.
    const item = this.options.library.plan().items.find((entry) => entry.intentId === id);
    if (item) {
      try { this.options.library.removeFromPlan(item.id, { status: 'removed', keepReading: true, reason: 'self_selected_abandoned' }); }
      catch { /* already gone */ }
    }
    const task=this.state().intents.find(entry=>entry.id===id)?.acquisitionTaskId;if(task){try{this.options.novelFetches.cancel(task);}catch{/* already terminal */}}
    return this.summary(id);
  }

  cancel(intentId: unknown): Record<string, unknown> {
    const id = clampText(intentId, 'intentId', 80);
    // The explicit cancellation wins before a recovery pull can create a queue item.
    const state = this.state();
    const intent = state.intents.find((entry) => entry.id === id);
    if (!intent) throw new Error('Selection intent not found');
    if(TERMINAL_INTENTS.has(intent.status))return {cancelled:false,intent:this.summary(id)};
    if (['fulfilled', 'reading'].includes(intent.status)) return { abandoned: true, intent: this.abandon(id) };
    if (intent.acquisitionTaskId) {
      try { this.options.novelFetches.cancel(intent.acquisitionTaskId); } catch { /* terminal already */ }
    }
    this.deferIntent(id, 'cancelled', '用户取消了这次自选书获取。');
    this.update((draft) => {
      const target = draft.intents.find((entry) => entry.id === id);
      if (target) {target.status = 'cancelled';target.queueOnImport=false;}
    });
    const queued = this.options.library.plan().items.find((entry) => entry.intentId === id);
    if (queued) {
      try { this.options.library.removeFromPlan(queued.id, { status: 'removed', keepReading: this.options.library.status().current?.key === queued.bookKey, reason: 'self_selected_cancelled' }); }
      catch { /* already gone or still locked */ }
    }
    return { cancelled: true, intent: this.summary(id) };
  }

  /**
   * Restart reconciliation for the single plan: an intent that was fulfilled but
   * whose plan entry is missing (crash between the two snapshots, or a migration
   * that could not see the row) gets exactly one entry back.
   */
  private reconcileQueue(): void {
    const state = this.state();
    const plan = this.options.library.plan();
    for (const intent of state.intents) {
      if (!intent.bookKey || !intent.queueOnImport) continue;
      if (['awaiting_choice', 'abandoned', 'completed', 'cancelled', 'failed', 'deferred'].includes(intent.status)) continue;
      if (plan.items.some((item) => item.intentId === intent.id || item.bookKey === intent.bookKey)) continue;
      const book = this.bookView(intent.bookKey);
      if (!book || book.complete) continue;
      try { this.options.library.addToPlan([book.key], { source: 'persona', intentId: intent.id }); }
      catch { /* full plan or removed book; the intent receipt still stands */ }
    }
  }

  private commitmentView(commitment: SelectionState['intents'][number] | undefined, books: Map<string, SelectionBook>): SelectionView['commitment'] {
    if (!commitment || !commitment.bookKey) return null;
    const book = books.get(commitment.bookKey);
    return { intentId: commitment.id, bookKey: commitment.bookKey, title: book?.title ?? commitment.title,
      readiness: book?.readiness ?? null, complete: !!book?.complete };
  }

  private roundView(state: SelectionState): SelectionView['round'] {
    return state.round ? { day: state.round.day, attempts: state.round.workKeys.length, status: state.round.status,
      cooldownUntil: state.round.cooldownUntil, workTitles: state.intents.filter((intent) => state.round!.workKeys.includes(workKey(intent.title, intent.author))).map((intent) => intent.title) } : null;
  }

  view(providedBooks?: Map<string, SelectionBook>): SelectionView {
    const books = providedBooks ?? this.bookMap();
    const state = this.refresh(books);
    const commitment = this.commitment(state, books);
    const gate = this.baseGate(state, books);
    const meaningful = this.cfg.autonomousAcquisition && !gate.allowed &&
      ['self_selected_unfinished', 'cooldown', 'round_paused', 'round_exhausted'].includes(gate.code);
    return {
      enabled: !!this.cfg.autonomousAcquisition, mode: this.cfg.autonomousAcquisitionMode ?? 'auto', gate,
      intents: state.intents.slice(-10).reverse().map((intent) => this.viewIntent(intent)),
      queue: state.queue.map((item) => {
        const book = books.get(item.bookKey);
        return { ...item, bookExists: !!book, bookComplete: !!book?.complete, ...(book ? { sourceTitle: book.title } : {}) };
      }),
      commitment: this.commitmentView(commitment, books),
      round: this.roundView(state),
      cooldownUntil: state.round?.cooldownUntil ?? null,
      lastOpportunityDay: state.lastOpportunityDay ?? null,
      notice: meaningful ? gate.message : null,
      updates: this.updateAwareness(),
    };
  }

  private viewIntent(intent: SelectionIntent): SelectionViewIntent {
    const candidate = intent.candidates.find((entry) => entry.id === intent.selectedCandidateId) ?? intent.candidates[0];
    let task: SelectionViewIntent['task'];
    if (intent.acquisitionTaskId) {
      try {
        const value = this.options.novelFetches.get(intent.acquisitionTaskId);
        task = { id: value.id, state: value.state, stage: value.stage, percent: value.percent,
          downloaded: value.downloadedChapters, total: value.catalogChapters, ...(value.error ? { error: value.error } : {}), warningCount: value.warningCount };
      } catch {
        const persisted = this.options.novelFetches.persisted(intent.acquisitionTaskId);
        if (persisted) task = { id: persisted.id, state: persisted.state, stage: persisted.stage, percent: persisted.percent,
          downloaded: persisted.downloadedChapters, total: persisted.catalogChapters, ...(persisted.error ? { error: persisted.error } : {}), warningCount: persisted.warningCount };
      }
    }
    const choiceStage=intent.failure?.code==='identity_mismatch'&&intent.bookKey&&intent.acquisitionTaskId?'import':intent.searchJobId&&intent.candidates.length&&!intent.bookKey?'search':'unknown';
    return { id: intent.id, title: intent.title, author: intent.author, reason: intent.reason, status: intent.status,
      ...(intent.status==='awaiting_choice'?{choiceStage,guidance:this.choiceGuidance(intent,choiceStage)}:{}),
      ...(intent.acquisitionTaskId ? { acquisitionTaskId: intent.acquisitionTaskId } : {}),
      createdAt: intent.createdAt, updatedAt: intent.updatedAt, candidateCount: intent.candidates.length,
      ...(candidate ? { source: candidate.source.name } : {}), ...(intent.bookKey ? { bookKey: intent.bookKey } : {}),
      ...(intent.candidates.length ? { candidates: intent.candidates.slice(0, 10).map((entry) => ({
        candidateId: entry.id, title: entry.title, author: entry.author, source: entry.source.name,
        available: entry.expiresAt > this.now() && this.sourceAllowed(entry.source.id), expiresAt: entry.expiresAt,
      })) } : {}),
      ...(intent.failure ? { failure: { ...intent.failure } } : {}), ...(task ? { task } : {}) };
  }

  summary(intentId?: unknown): SelectionSummary {
    const books = this.bookMap();
    const state = this.refresh(books);
    const intent = intentId === undefined ? state.intents.at(-1) : state.intents.find((entry) => entry.id === intentId);
    const commitment = this.commitment(state, books);
    return {
      enabled: !!this.cfg.autonomousAcquisition, mode: this.cfg.autonomousAcquisitionMode ?? 'auto', gate: this.baseGate(state, books),
      intent: intent ? this.viewIntent(intent) : null,
      queue: state.queue.map((item) => ({ intentId: item.intentId, title: item.title, bookKey: item.bookKey, status: item.status, notBefore: item.notBefore ?? null })),
      commitment: this.commitmentView(commitment, books),
      round: this.roundView(state),
      updates: this.updateAwareness(),
    };
  }

  candidates(intentId: unknown): Array<Record<string, unknown>> {
    const state = this.refresh();
    const intent = state.intents.find((entry) => entry.id === intentId);
    if (!intent) throw new Error('Selection intent not found');
    return intent.candidates.slice(0, 10).map((candidate) => ({
      candidateId: candidate.id, title: candidate.title, author: candidate.author,
      source: candidate.source.name, match: candidate.match, latestChapter: candidate.latestChapter,
      expiresAt: candidate.expiresAt, available: candidate.expiresAt > this.now() && this.sourceAllowed(candidate.source.id),
    }));
  }

  detached(): SelectionSummary {
    return { enabled: !!this.cfg.autonomousAcquisition, mode: this.cfg.autonomousAcquisitionMode ?? 'auto',
      gate: { allowed: false, code: 'not-mounted', message: '阅读服务未运行。' },
      intent: null, queue: [], commitment: null, round: null,
      updates: { books: [], selectedHasNew: false, totalUnreadChapters: 0, note: null } };
  }

  detachedView(): SelectionView {
    const summary = this.detached();
    return { enabled: summary.enabled, mode: summary.mode, gate: summary.gate, intents: [], queue: [],
      commitment: null, round: null, cooldownUntil: null, lastOpportunityDay: null, notice: null,
      updates: summary.updates };
  }

  compact(view?: SelectionView): SelectionSummary {
    if (view) {
      const intent = view.intents[0] ?? null;
      return {
        enabled: view.enabled, mode: view.mode, gate: view.gate,
        intent: intent ? { id: intent.id, title: intent.title, author: intent.author,
          reason: intent.reason, status: intent.status, candidateCount: intent.candidateCount,
          createdAt: intent.createdAt, updatedAt: intent.updatedAt,
          ...(intent.bookKey ? { bookKey: intent.bookKey } : {}),
          ...(intent.failure ? { failure: intent.failure } : {}) } : null,
        queue: view.queue.slice(-3).map((item) => ({ intentId: item.intentId, title: item.title, bookKey: item.bookKey,
          status: item.status, notBefore: item.notBefore ?? null })),
        commitment: view.commitment,
        round: view.round,
        updates: view.updates,
      };
    }
    const full = this.summary();
    return {
      ...full,
      intent: full.intent ? { id: full.intent.id, title: full.intent.title, author: full.intent.author,
        reason: full.intent.reason, status: full.intent.status, candidateCount: full.intent.candidateCount,
        createdAt: full.intent.createdAt, updatedAt: full.intent.updatedAt,
        ...(full.intent.bookKey ? { bookKey: full.intent.bookKey } : {}),
        ...(full.intent.failure ? { failure: full.intent.failure } : {}) } : null,
      queue: full.queue.slice(-3),
    };
  }

  /**
   * Context-only update awareness from the Library: appended chapters on the
   * shelf. It never interrupts, never switches books, never emits events and
   * never asks the model to speak (B08).
   */
  private updateAwareness(): SelectionUpdateAwareness {
    try {
      const info = this.options.library.updateAwareness();
      const books = info.books.map((row) => ({ ...row }));
      return {
        books,
        selectedHasNew: info.selectedHasNew,
        totalUnreadChapters: info.totalUnreadChapters,
        note: books.length
          ? 'Shelf books with appended chapters are listed under updates. Continuing them is optional; the current reading is not interrupted and no reply is required.'
          : null,
      };
    } catch {
      return { books: [], selectedHasNew: false, totalUnreadChapters: 0, note: null };
    }
  }

  private id(): string { return 'bookfish'; }
}
