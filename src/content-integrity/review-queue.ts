/**
 * Main-session integrity reviews.
 *
 * Other BookFish features do not receive a synchronous model reply: they push a
 * bounded opportunity event and the main-session model calls a BookFish tool.
 * This queue does the same for integrity anomalies. Import is never blocked:
 * the report stays N2/UNDETERMINED, a pending review is persisted, and a valid
 * model submission later updates the same report and task summary through the
 * existing evidence validator.
 *
 * Reliability rules:
 *   - pending and partial reviews survive a World restart;
 *   - each anomaly group has its own state and a bounded retry count;
 *   - a valid undetermined result is a completed review, not a failure;
 *   - repeated submissions are idempotent and never downgrade a terminal state;
 *   - an invalid cache entry can never make its anomaly group disappear;
 *   - queue pressure never silently deletes an active review.
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ADJUDICATION_ACTIONS, ADJUDICATION_PROMPT_VERSION, ADJUDICATION_SCHEMA_VERSION, adjudicationValid, applyValidatedExplanation, buildAdjudication, parseAdjudicationPayload, recomputeState, validatePayload } from './verify.ts';
import { buildReviewCases, type ReviewCase } from './adjudicate.ts';
import { mainSessionTokenUsage, summarize, type IntegrityAnomaly, type IntegrityReport, type IntegrityReviewActivity, type IntegritySummary } from './model.ts';
import { readIntegrityReport, taskIntegritySummary, writeIntegrityReport } from './store.ts';

export type PendingReviewStatus = 'pending' | 'partial' | 'applied' | 'needs_manual_review' | 'expired';
export type PendingCaseStatus = 'pending' | 'applied' | 'needs_manual_review';

export interface PendingIntegrityCase extends ReviewCase {
  /** Per-case lifecycle; absent in legacy files and derived from appliedCaseIds. */
  status?: PendingCaseStatus;
  /** Legacy flag retained for files written by WP-3. */
  applied?: boolean;
  invalidAttempts?: number;
  lastSubmittedAt?: string;
  lastProblems?: string[];
}

export interface PendingIntegrityReview {
  version: 1;
  reviewId: string;
  reportId: string;
  reportFile: string;
  /** Stable source identity for matching a re-import to an active review. */
  documentSha256?: string;
  createdAt: string;
  updatedAt: string;
  /** `invalid` is legacy WP-3 state; it is normalized to pending/partial on read. */
  status: PendingReviewStatus | 'invalid';
  cases: PendingIntegrityCase[];
  appliedCaseIds: string[];
  submissionCount?: number;
  lastSubmissionAt?: string;
  capacityExceeded?: boolean;
}

export type IntegritySummaryWithPath = IntegritySummary & { reportPath: string; reportSha256: string };

export interface IntegrityReviewQueueOptions {
  /** content-integrity root; reports and cache live here. */
  dir: string;
  cacheDir?: string;
  maxReviews?: number;
  ttlMs?: number;
  /** Per anomaly group; after this many invalid submissions it needs manual review. */
  maxInvalidAttempts?: number;
  now?: () => number;
  onUpdated?: (oldReportId: string, summary: IntegritySummaryWithPath) => void;
}

export interface IntegrityEnqueueResult {
  pending?: PendingIntegrityReview;
  updated?: IntegritySummaryWithPath;
  capacityExceeded?: boolean;
}

export interface IntegrityCaseSubmissionResult {
  caseId: string;
  status: 'ok' | 'invalid' | 'already_applied' | 'needs_manual_review';
  problems: string[];
  allowedActions?: readonly string[];
  retryable?: boolean;
  attempts?: number;
  remainingAttempts?: number;
}

export interface IntegritySubmissionResult {
  ok: boolean;
  reviewId: string;
  status?: PendingReviewStatus;
  applied: number;
  invalid: number;
  alreadyApplied?: number;
  remaining?: number;
  needsManualReview?: boolean;
  state?: IntegrityReport['state'];
  summary?: IntegritySummaryWithPath;
  results: IntegrityCaseSubmissionResult[];
  error?: string;
}

const DEFAULT_TTL = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_MAX_REVIEWS = 40;
const DEFAULT_MAX_INVALID_ATTEMPTS = 3;
const ACTIVITY_FILE = 'review-activity.json';

function emptyActivity(): IntegrityReviewActivity {
  return { reviewEventsDispatched: 0, reviewToolReads: 0, reviewToolSubmissions: 0, reviewCasesSubmitted: 0, reviewCasesApplied: 0, invalidSubmissions: 0, retryAttempts: 0, duplicateSubmissions: 0, dispatchFailures: 0 };
}

export class IntegrityReviewQueue {
  private readonly pendingDir: string;
  private readonly cacheDir: string;
  private readonly now: () => number;
  private readonly maxInvalidAttempts: number;

  constructor(private readonly options: IntegrityReviewQueueOptions) {
    this.pendingDir = join(options.dir, 'pending');
    this.cacheDir = options.cacheDir ?? join(options.dir, 'cache');
    this.now = options.now ?? Date.now;
    this.maxInvalidAttempts = Math.max(1, options.maxInvalidAttempts ?? DEFAULT_MAX_INVALID_ATTEMPTS);
  }

  /** Store cases and apply any previously validated cache. */
  enqueue(report: IntegrityReport, summary: IntegritySummary, snippets?: ReadonlyMap<string, { firstLine: string; tail: string }>): IntegrityEnqueueResult {
    const capacity = this.prune();
    let cases = buildReviewCases(report, snippets);
    if (!cases.length) return { capacityExceeded: capacity.exceeded };
    mkdirSync(this.pendingDir, { recursive: true });
    mkdirSync(this.cacheDir, { recursive: true });
    let cachedApplied = 0;
    const remaining: PendingIntegrityCase[] = [];
    for (const item of cases) {
      const cached = this.readCache(report, item);
      if (!cached) { remaining.push(item); continue; }
      const cluster = this.clusterFor(report, item);
      if (!cluster.length) { remaining.push(item); this.dropCache(report, item); continue; }
      const validation = validatePayload(report, cluster, cached);
      if (!adjudicationValid(validation)) {
        // A bad cache must not make its anomaly group disappear. Drop the entry
        // and keep the group in the pending set for a fresh model review.
        remaining.push(item);
        this.dropCache(report, item);
        continue;
      }
      const adjudication = buildAdjudication({ cluster, payload: cached, validation, model: 'host.main_session', modelIdentity: 'UNKNOWN', status: 'cached', inputTokens: 0, outputTokens: 0, estimated: false, cached: true, usageSource: 'unavailable', usageScope: 'UNKNOWN', usageAvailable: false });
      report.adjudications.push(adjudication);
      applyValidatedExplanation(report, cluster, adjudication);
      cachedApplied += 1;
    }
    // Always continue with the cases that were not satisfied by cache. The WP-3
    // implementation only replaced the list when at least one cache hit
    // succeeded, which could drop a failed-cache group from the review.
    cases = remaining;
    let updated: IntegritySummaryWithPath | undefined;
    let changed = cachedApplied > 0;
    const previousCapacity = report.tokenUsage.reviewQueueCapacity;
    if (capacity.exceeded && (!previousCapacity || previousCapacity.active !== capacity.active || previousCapacity.limit !== capacity.limit || previousCapacity.exceeded !== capacity.exceeded)) {
      report.tokenUsage.reviewQueueCapacity = { active: capacity.active, limit: capacity.limit, exceeded: true, at: new Date(this.now()).toISOString() };
      changed = true;
    }
    if (changed) {
      report.tokenUsage = { ...mainSessionTokenUsage(report), reviewActivity: this.stats() };
      recomputeState(report);
      report.summary = summarize(report);
      const stored = writeIntegrityReport({ dir: this.options.dir }, report);
      updated = taskIntegritySummary(report, stored);
      this.options.onUpdated?.(summary.reportId, updated);
      summary = updated;
    }
    if (!cases.length) return { ...(updated ? { updated } : {}), capacityExceeded: capacity.exceeded };
    // A re-import can produce a smaller case set after some groups were already
    // applied. Match an active review for the same source and case instead of
    // creating a second review that would offer the same group twice.
    const active = this.sortedPendingFiles().map(row => row.item).find(item =>
      (item.status === 'pending' || item.status === 'partial') &&
      (item.documentSha256 === report.document.sha256 || (!item.documentSha256 && item.reportId === summary.reportId)) &&
      item.cases.some(existingCase => cases.some(next => next.caseId === existingCase.caseId)));
    if (active) {
      let added = 0;
      for (const next of cases) {
        if (active.cases.some(item => item.caseId === next.caseId)) continue;
        active.cases.push({ ...next, status: 'pending', invalidAttempts: 0 });
        added += 1;
      }
      if (added) {
        active.status = this.computeStatus(active);
        active.updatedAt = new Date(this.now()).toISOString();
        this.writePending(active);
      }
      return { pending: active, ...(updated ? { updated } : {}), capacityExceeded: capacity.exceeded };
    }
    const reviewId = this.reviewId(report, cases);
    const existing = this.readPending(reviewId);
    if (existing) return { pending: existing, ...(updated ? { updated } : {}), capacityExceeded: capacity.exceeded };
    const now = new Date(this.now()).toISOString();
    const pending: PendingIntegrityReview = {
      version: 1, reviewId, reportId: summary.reportId, reportFile: summary.reportId, documentSha256: report.document.sha256,
      createdAt: now, updatedAt: now, status: 'pending', cases: cases.map(item => ({ ...item, status: 'pending', invalidAttempts: 0 })), appliedCaseIds: [],
      ...(capacity.exceeded ? { capacityExceeded: true } : {}),
    };
    this.writePending(pending);
    return { pending, ...(updated ? { updated } : {}), capacityExceeded: capacity.exceeded };
  }

  review(reviewId: string): { reviewId: string; reportId: string; status: PendingReviewStatus; cases: Array<{ caseId: string; anomalyType: string; context: Record<string, unknown>; invalidAttempts: number }>; manualCaseIds: string[]; remaining: number; stats: IntegrityReviewActivity } {
    const pending = this.requirePending(reviewId);
    this.noteActivity({ reviewToolReads: 1 });
    const cases = pending.cases.filter(item => this.caseStatus(pending, item) === 'pending')
      .map(item => ({ caseId: item.caseId, anomalyType: item.anomalyType, context: item.context, invalidAttempts: item.invalidAttempts ?? 0 }));
    return {
      reviewId: pending.reviewId, reportId: pending.reportId, status: pending.status as PendingReviewStatus,
      cases, manualCaseIds: pending.cases.filter(item => this.caseStatus(pending, item) === 'needs_manual_review').map(item => item.caseId),
      remaining: cases.length, stats: this.stats(),
    };
  }

  list(): Array<{ reviewId: string; reportId: string; status: PendingReviewStatus; cases: number; applied: number; manual: number; createdAt: string; updatedAt: string }> {
    this.prune();
    return this.sortedPendingFiles().map(({ item }) => {
      const applied = item.cases.filter(c => this.caseStatus(item, c) === 'applied').length;
      const manual = item.cases.filter(c => this.caseStatus(item, c) === 'needs_manual_review').length;
      return { reviewId: item.reviewId, reportId: item.reportId, status: item.status as PendingReviewStatus, cases: item.cases.length - applied, applied, manual, createdAt: item.createdAt, updatedAt: item.updatedAt };
    });
  }

  pendingReviews(): PendingIntegrityReview[] {
    this.prune();
    return this.sortedPendingFiles().map(({ item }) => item)
      .filter(item => item.status === 'pending' || item.status === 'partial');
  }

  stats(): IntegrityReviewActivity {
    try {
      const stored = JSON.parse(readFileSync(this.activityFile(), 'utf8')) as Partial<IntegrityReviewActivity>;
      return { ...emptyActivity(), ...stored };
    } catch { return emptyActivity(); }
  }

  noteDispatch(): void { this.noteActivity({ reviewEventsDispatched: 1 }); }
  noteDispatchFailure(): void { this.noteActivity({ dispatchFailures: 1 }); }

  submit(reviewId: string, input: unknown): IntegritySubmissionResult {
    const pending = this.requirePending(reviewId);
    const report = readIntegrityReport({ dir: this.options.dir }, pending.reportFile);
    if (!report) return { ok: false, reviewId, applied: 0, invalid: 0, results: [], error: 'review_report_missing' };
    if (!Array.isArray(input) || input.length < 1 || input.length > 8) return { ok: false, reviewId, applied: 0, invalid: 0, results: [], error: 'adjudications_must_be_1_to_8' };
    const nowIso = new Date(this.now()).toISOString();
    const oldReportId = pending.reportId;
    pending.submissionCount = (pending.submissionCount ?? 0) + 1;
    pending.lastSubmissionAt = nowIso;
    this.noteActivity({ reviewToolSubmissions: 1 });
    let applied = 0;
    let invalid = 0;
    let alreadyApplied = 0;
    let reportChanged = false;
    const results: IntegrityCaseSubmissionResult[] = [];
    for (const raw of input) {
      this.noteActivity({ reviewCasesSubmitted: 1 });
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        invalid += 1;
        results.push({ caseId: '', status: 'invalid', problems: ['case_not_object'], allowedActions: ADJUDICATION_ACTIONS, retryable: false });
        continue;
      }
      const item = raw as Record<string, unknown>;
      const caseId = typeof item.caseId === 'string' ? item.caseId : '';
      const entry = pending.cases.find(row => row.caseId === caseId);
      if (!entry) {
        invalid += 1;
        results.push({ caseId, status: 'invalid', problems: ['unknown_case'], allowedActions: ADJUDICATION_ACTIONS, retryable: false });
        continue;
      }
      const caseState = this.caseStatus(pending, entry);
      if (caseState === 'applied') {
        alreadyApplied += 1;
        this.noteActivity({ duplicateSubmissions: 1 });
        results.push({ caseId, status: 'already_applied', problems: [], allowedActions: ADJUDICATION_ACTIONS, retryable: false });
        continue;
      }
      if (caseState === 'needs_manual_review') {
        invalid += 1;
        this.noteActivity({ invalidSubmissions: 1 });
        results.push({ caseId, status: 'needs_manual_review', problems: ['retry_limit_reached'], allowedActions: ADJUDICATION_ACTIONS, retryable: false, attempts: entry.invalidAttempts ?? this.maxInvalidAttempts, remainingAttempts: 0 });
        continue;
      }
      const cluster = this.clusterFor(report, entry);
      if (!cluster.length) {
        entry.invalidAttempts = (entry.invalidAttempts ?? 0) + 1;
        entry.lastSubmittedAt = nowIso;
        entry.lastProblems = ['case_anomalies_missing'];
        this.recordInvalidAttempt(entry);
        invalid += 1;
        this.noteActivity({ invalidSubmissions: 1 });
        results.push(this.invalidResult(entry, caseId, ['case_anomalies_missing']));
        pending.appliedCaseIds = pending.appliedCaseIds.filter(id => id !== caseId);
        continue;
      }
      const payload = parseAdjudicationPayload(JSON.stringify(item));
      if (!payload) {
        entry.invalidAttempts = (entry.invalidAttempts ?? 0) + 1;
        entry.lastSubmittedAt = nowIso;
        entry.lastProblems = ['unparseable_payload'];
        this.recordInvalidAttempt(entry);
        invalid += 1;
        this.noteActivity({ invalidSubmissions: 1 });
        results.push(this.invalidResult(entry, caseId, ['unparseable_payload']));
        continue;
      }
      const validation = validatePayload(report, cluster, payload);
      const valid = adjudicationValid(validation);
      const adjudication = buildAdjudication({
        cluster, payload, validation, model: 'host.main_session', modelIdentity: 'UNKNOWN',
        status: valid ? 'ok' : 'invalid', inputTokens: 0, outputTokens: 0, estimated: false, cached: false,
        usageSource: 'unavailable', usageScope: 'UNKNOWN', usageAvailable: false,
      });
      report.adjudications.push(adjudication);
      reportChanged = true;
      entry.lastSubmittedAt = nowIso;
      if (valid) {
        applyValidatedExplanation(report, cluster, adjudication);
        entry.status = 'applied';
        entry.applied = true;
        entry.lastProblems = [];
        if (!pending.appliedCaseIds.includes(caseId)) pending.appliedCaseIds.push(caseId);
        this.writeCache(report, entry, payload);
        applied += 1;
        this.noteActivity({ reviewCasesApplied: 1 });
        results.push({ caseId, status: 'ok', problems: validation.problems, allowedActions: ADJUDICATION_ACTIONS, retryable: false, attempts: entry.invalidAttempts ?? 0, remainingAttempts: Math.max(0, this.maxInvalidAttempts - (entry.invalidAttempts ?? 0)) });
      } else {
        entry.invalidAttempts = (entry.invalidAttempts ?? 0) + 1;
        entry.lastProblems = validation.problems;
        this.recordInvalidAttempt(entry);
        invalid += 1;
        this.noteActivity({ invalidSubmissions: 1 });
        results.push(this.invalidResult(entry, caseId, validation.problems));
      }
    }
    pending.status = this.computeStatus(pending);
    pending.updatedAt = nowIso;
    let summary: IntegritySummaryWithPath | undefined;
    if (reportChanged) {
      report.tokenUsage = { ...mainSessionTokenUsage(report), reviewActivity: this.stats() };
      recomputeState(report);
      report.summary = summarize(report);
      const stored = writeIntegrityReport({ dir: this.options.dir }, report);
      pending.reportId = stored.id;
      pending.reportFile = stored.id;
      summary = taskIntegritySummary(report, stored);
      this.options.onUpdated?.(oldReportId, summary);
    }
    if (pending.status === 'applied') pending.capacityExceeded = false;
    this.writePending(pending);
    const remaining = pending.cases.filter(row => this.caseStatus(pending, row) === 'pending').length;
    return {
      ok: true, reviewId, status: pending.status, applied, invalid, alreadyApplied, remaining,
      needsManualReview: pending.status === 'needs_manual_review',
      state: report.state, ...(summary ? { summary } : {}), results,
    };
  }

  private invalidResult(entry: PendingIntegrityCase, caseId: string, problems: string[]): IntegrityCaseSubmissionResult {
    const attempts = entry.invalidAttempts ?? 0;
    const manual = entry.status === 'needs_manual_review';
    return {
      caseId, status: manual ? 'needs_manual_review' : 'invalid', problems,
      allowedActions: ADJUDICATION_ACTIONS, retryable: !manual,
      attempts, remainingAttempts: Math.max(0, this.maxInvalidAttempts - attempts),
    };
  }

  private recordInvalidAttempt(entry: PendingIntegrityCase): void {
    if ((entry.invalidAttempts ?? 0) > 1) this.noteActivity({ retryAttempts: 1 });
    if ((entry.invalidAttempts ?? 0) >= this.maxInvalidAttempts) entry.status = 'needs_manual_review';
    else entry.status = 'pending';
  }

  private clusterFor(report: IntegrityReport, item: ReviewCase): IntegrityAnomaly[] {
    return report.anomalies.filter(anomaly => item.anomalyIds.includes(anomaly.id));
  }

  private caseStatus(pending: PendingIntegrityReview, item: PendingIntegrityCase): PendingCaseStatus {
    if (pending.appliedCaseIds.includes(item.caseId) || item.applied === true || item.status === 'applied') return 'applied';
    if (item.status === 'needs_manual_review') return 'needs_manual_review';
    return 'pending';
  }

  private computeStatus(pending: PendingIntegrityReview): PendingReviewStatus {
    const states = pending.cases.map(item => this.caseStatus(pending, item));
    if (states.length && states.every(state => state === 'applied')) return 'applied';
    const pendingCount = states.filter(state => state === 'pending').length;
    const manualCount = states.filter(state => state === 'needs_manual_review').length;
    if (manualCount > 0 && pendingCount === 0) return 'needs_manual_review';
    if (states.includes('applied') || (pending.submissionCount ?? 0) > 0 || pending.cases.some(item => (item.invalidAttempts ?? 0) > 0)) return 'partial';
    return 'pending';
  }

  private reviewId(report: IntegrityReport, cases: ReviewCase[]): string {
    const digest = createHash('sha256').update(JSON.stringify({
      book: report.document.sha256, rules: report.rulesVersion, prompt: ADJUDICATION_PROMPT_VERSION,
      schema: ADJUDICATION_SCHEMA_VERSION, route: 'host.main_session',
      cases: cases.map(item => [item.caseId, item.context]),
    })).digest('hex');
    return `ir-${digest.slice(0, 20)}`;
  }

  private cacheKey(report: IntegrityReport, item: ReviewCase): string {
    return createHash('sha256').update(JSON.stringify({
      book: report.document.sha256, rules: report.rulesVersion, prompt: ADJUDICATION_PROMPT_VERSION,
      schema: ADJUDICATION_SCHEMA_VERSION, route: 'host.main_session',
      caseId: item.caseId, context: item.context,
    })).digest('hex');
  }

  private cacheFile(report: IntegrityReport, item: ReviewCase): string { return join(this.cacheDir, `${this.cacheKey(report, item)}.json`); }

  private readCache(report: IntegrityReport, item: ReviewCase) {
    try {
      const stored = JSON.parse(readFileSync(this.cacheFile(report, item), 'utf8')) as { payload?: Parameters<typeof validatePayload>[2] };
      return stored.payload;
    } catch { return undefined; }
  }

  private dropCache(report: IntegrityReport, item: ReviewCase): void {
    try { renameSync(this.cacheFile(report, item), `${this.cacheFile(report, item)}.invalid`); } catch { /* missing/corrupt cache is already ignored */ }
  }

  private writeCache(report: IntegrityReport, item: ReviewCase, payload: Parameters<typeof validatePayload>[2]): void {
    try { mkdirSync(this.cacheDir, { recursive: true }); writeFileSync(this.cacheFile(report, item), JSON.stringify({ payload }), 'utf8'); } catch { /* best effort */ }
  }

  private activityFile(): string { return join(this.options.dir, ACTIVITY_FILE); }

  private noteActivity(delta: Partial<IntegrityReviewActivity>): void {
    const current = this.stats();
    const next: IntegrityReviewActivity = { ...current, updatedAt: new Date(this.now()).toISOString() };
    for (const [key, value] of Object.entries(delta)) {
      if (key === 'updatedAt' || typeof value !== 'number') continue;
      const fields = next as unknown as Record<string, number | string | undefined>;
      const previous = fields[key];
      fields[key] = (typeof previous === 'number' ? previous : 0) + value;
    }
    try {
      mkdirSync(this.options.dir, { recursive: true });
      const file = this.activityFile();
      const temp = `${file}.${randomUUID()}.tmp`;
      writeFileSync(temp, JSON.stringify(next, null, 2) + '\n', 'utf8');
      renameSync(temp, file);
    } catch { /* activity stats are advisory */ }
  }

  private pendingFiles(): string[] {
    try { return readdirSync(this.pendingDir).filter(name => /^ir-[a-f0-9]{20}\.json$/u.test(name)).map(name => join(this.pendingDir, name)); }
    catch { return []; }
  }

  private sortedPendingFiles(): Array<{ file: string; item: PendingIntegrityReview }> {
    const rows: Array<{ file: string; item: PendingIntegrityReview }> = [];
    for (const file of this.pendingFiles()) {
      const item = this.readPendingFile(file);
      if (!item) { try { rmSync(file, { force: true }); } catch { /* ignore */ } continue; }
      this.normalize(item);
      rows.push({ file, item });
    }
    rows.sort((left, right) => Date.parse(left.item.createdAt) - Date.parse(right.item.createdAt) || left.file.localeCompare(right.file));
    return rows;
  }

  private readPendingFile(file: string): PendingIntegrityReview | null {
    try {
      const value = JSON.parse(readFileSync(file, 'utf8')) as PendingIntegrityReview;
      if (value?.version !== 1 || typeof value.reviewId !== 'string' || !Array.isArray(value.cases) || !Array.isArray(value.appliedCaseIds)) return null;
      return value;
    } catch { return null; }
  }

  private normalize(pending: PendingIntegrityReview): void {
    // WP-3 could persist `invalid`, which then never recovered. It is only a
    // record of the last failed submission, never a permanent review state.
    if (pending.status === 'invalid') pending.status = pending.appliedCaseIds.length ? 'partial' : 'pending';
    for (const item of pending.cases) {
      if (pending.appliedCaseIds.includes(item.caseId) || item.applied === true) item.status = 'applied';
      else if (item.status === 'needs_manual_review') item.status = 'needs_manual_review';
      else if (item.status !== 'applied') item.status = 'pending';
    }
  }

  private readPending(reviewId: string): PendingIntegrityReview | undefined {
    const file = join(this.pendingDir, `${reviewId}.json`);
    const value = existsSync(file) ? this.readPendingFile(file) ?? undefined : undefined;
    if (value) this.normalize(value);
    return value;
  }

  private requirePending(reviewId: string): PendingIntegrityReview {
    if (!/^ir-[a-f0-9]{20}$/u.test(reviewId)) throw new Error('invalid_integrity_review_id');
    const pending = this.readPending(reviewId);
    if (!pending) throw new Error('integrity_review_not_found');
    if (pending.status === 'expired') throw new Error('integrity_review_expired');
    return pending;
  }

  private writePending(pending: PendingIntegrityReview): void {
    mkdirSync(this.pendingDir, { recursive: true });
    const file = join(this.pendingDir, `${pending.reviewId}.json`);
    const temp = `${file}.${randomUUID()}.tmp`;
    writeFileSync(temp, JSON.stringify(pending, null, 2) + '\n', 'utf8');
    renameSync(temp, file);
  }

  private prune(): { active: number; limit: number; exceeded: boolean } {
    const ttl = this.options.ttlMs ?? DEFAULT_TTL;
    const limit = Math.max(1, this.options.maxReviews ?? DEFAULT_MAX_REVIEWS);
    const now = this.now();
    const rows = this.sortedPendingFiles();
    let active = 0;
    for (const { file, item } of rows) {
      const updated = Date.parse(item.updatedAt || item.createdAt || '');
      const age = Number.isFinite(updated) ? now - updated : 0;
      if (item.status === 'applied' || item.status === 'expired') {
        // Applied history and expired records have an explicit retention window.
        if (age > ttl) { try { rmSync(file, { force: true }); } catch { /* ignore */ } }
        continue;
      }
      if (item.status === 'needs_manual_review') continue;
      if (age > ttl) {
        // Expire in place: the record is retained, it just stops auto-recovery.
        item.status = 'expired';
        item.updatedAt = new Date(now).toISOString();
        this.writePending(item);
        continue;
      }
      active += 1;
    }
    // Queue pressure must never delete an active review. The count is reported
    // in the integrity report so capacity can be handled explicitly.
    return { active, limit, exceeded: active > limit };
  }
}
