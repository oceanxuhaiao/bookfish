import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyzeDirectText } from '../src/content-integrity/engine.ts';
import { IntegrityReviewQueue } from '../src/content-integrity/review-queue.ts';
import { taskIntegritySummary, writeIntegrityReport } from '../src/content-integrity/store.ts';
import { summarize } from '../src/content-integrity/model.ts';
import { ADJUDICATION_PROMPT_VERSION, ADJUDICATION_SCHEMA_VERSION, adjudicationValid, parseAdjudicationPayload, validatePayload } from '../src/content-integrity/verify.ts';

const body = '这是用于主会话完整性评审的正文内容，长度足够形成可读章节。'.repeat(12);
const chapter = (n: number, text = `${body}第${n}段。`) => `第${n}章 标题${n}\n\n${text}\n\n`;

function makeReport(sha = '9'.repeat(64), count = 1) {
  const report = analyzeDirectText(chapter(1) + chapter(2) + chapter(4), {
    source: { kind: 'direct_txt', id: 'review-reliability' },
    document: { sha256: sha, bytes: 4096, decodedChars: 4096 },
  });
  if (count > 1) {
    const base = report.anomalies[0]!;
    report.anomalies = Array.from({ length: count }, (_, index) => ({ ...base, id: `an-${index}`, clusterKey: `cluster-${index}` }));
    report.summary = summarize(report);
  }
  return report;
}

function payloadFor(row: { caseId: string; anomalyType: string; context: Record<string, unknown> }, overrides: Record<string, unknown> = {}) {
  const context = row.context as { evidence?: Array<{ id: string }>; case?: { allowedEvidenceIds?: string[] } };
  const evidence = context.evidence?.[0]?.id ?? context.case?.allowedEvidenceIds?.[0] ?? 'ev1';
  return {
    caseId: row.caseId, anomalyType: row.anomalyType,
    hypotheses: [{ type: 'merged', confidence: 0.6, supportingEvidence: [evidence], counterEvidence: [] }],
    decision: 'likely_merged_chapter', unresolvedQuestions: [], recommendedAction: 'preserve_both',
    requiresExternalEvidence: false, ...overrides,
  };
}

function cachePath(dir: string, report: ReturnType<typeof makeReport>, row: { caseId: string; context: Record<string, unknown> }) {
  const key = createHash('sha256').update(JSON.stringify({
    book: report.document.sha256, rules: report.rulesVersion, prompt: ADJUDICATION_PROMPT_VERSION,
    schema: ADJUDICATION_SCHEMA_VERSION, route: 'host.main_session', caseId: row.caseId, context: row.context,
  })).digest('hex');
  return join(dir, 'cache', `${key}.json`);
}

describe('integrity review reliability: state machine', () => {
  it('recovers a partial review and re-offers only the unfinished case', () => {
    const dir = mkdtempSync(join(tmpdir(), 'integrity-reliability-'));
    try {
      const report = makeReport('a'.repeat(64), 3);
      const stored = writeIntegrityReport({ dir }, report);
      const queue = new IntegrityReviewQueue({ dir });
      const pending = queue.enqueue(report, taskIntegritySummary(report, stored)).pending!;
      expect(pending.cases).toHaveLength(3);
      const [first, second, third] = pending.cases;
      const mixed = queue.submit(pending.reviewId, [
        payloadFor(first!),
        payloadFor(second!, { hypotheses: [{ type: 'bad', supportingEvidence: ['ev-missing'], counterEvidence: [] }] }),
        payloadFor(third!),
      ]);
      expect(mixed.applied).toBe(2);
      expect(mixed.invalid).toBe(1);
      expect(mixed.status).toBe('partial');
      expect(mixed.remaining).toBe(1);
      const after = queue.review(pending.reviewId);
      expect(after.cases.map(item => item.caseId)).toEqual([second!.caseId]);
      expect(new IntegrityReviewQueue({ dir }).pendingReviews().map(item => item.reviewId)).toEqual([pending.reviewId]);
      const finished = queue.submit(pending.reviewId, [payloadFor(second!)]);
      expect(finished.applied).toBe(1);
      expect(finished.status).toBe('applied');
      expect(new IntegrityReviewQueue({ dir }).pendingReviews()).toHaveLength(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('treats invalid as a recoverable submission record, not a terminal review state', () => {
    const dir = mkdtempSync(join(tmpdir(), 'integrity-reliability-'));
    try {
      const report = makeReport('b'.repeat(64));
      const stored = writeIntegrityReport({ dir }, report);
      const queue = new IntegrityReviewQueue({ dir });
      const pending = queue.enqueue(report, taskIntegritySummary(report, stored)).pending!;
      const bad = queue.submit(pending.reviewId, [payloadFor(pending.cases[0]!, { hypotheses: [{ type: 'bad', supportingEvidence: ['ev-missing'], counterEvidence: [] }] })]);
      expect(bad.status).toBe('partial');
      expect(bad.results[0]).toMatchObject({ status: 'invalid', retryable: true, attempts: 1, remainingAttempts: 2 });
      const file = JSON.parse(readFileSync(join(dir, 'pending', `${pending.reviewId}.json`), 'utf8'));
      expect(file.status).toBe('partial');
      expect(file.cases[0].status).toBe('pending');
      expect(new IntegrityReviewQueue({ dir }).pendingReviews()).toHaveLength(1);
      const ok = queue.submit(pending.reviewId, [payloadFor(pending.cases[0]!)]);
      expect(ok.status).toBe('applied');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('moves a case to manual review after three invalid submissions and retains the record', () => {
    const dir = mkdtempSync(join(tmpdir(), 'integrity-reliability-'));
    try {
      let now = Date.now();
      const report = makeReport('c'.repeat(64));
      const stored = writeIntegrityReport({ dir }, report);
      const queue = new IntegrityReviewQueue({ dir, ttlMs: 100, now: () => now });
      const pending = queue.enqueue(report, taskIntegritySummary(report, stored)).pending!;
      const invalid = () => queue.submit(pending.reviewId, [payloadFor(pending.cases[0]!, { hypotheses: [{ type: 'bad', supportingEvidence: ['ev-missing'], counterEvidence: [] }] })]);
      expect(invalid().results[0]).toMatchObject({ attempts: 1, retryable: true });
      expect(invalid().results[0]).toMatchObject({ attempts: 2, retryable: true });
      const third = invalid();
      expect(third.status).toBe('needs_manual_review');
      expect(third.results[0]).toMatchObject({ status: 'needs_manual_review', retryable: false, remainingAttempts: 0 });
      expect(queue.review(pending.reviewId).manualCaseIds).toEqual([pending.cases[0]!.caseId]);
      expect(queue.pendingReviews()).toHaveLength(0);
      expect(queue.submit(pending.reviewId, [payloadFor(pending.cases[0]!)]).results[0]!.status).toBe('needs_manual_review');
      now += 100000;
      expect(new IntegrityReviewQueue({ dir, ttlMs: 100, now: () => now }).pendingReviews()).toHaveLength(0);
      expect(existsSync(join(dir, 'pending', `${pending.reviewId}.json`))).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('normalizes a legacy invalid review so it recovers after restart', () => {
    const dir = mkdtempSync(join(tmpdir(), 'integrity-reliability-'));
    try {
      const report = makeReport('d'.repeat(64));
      const stored = writeIntegrityReport({ dir }, report);
      const queue = new IntegrityReviewQueue({ dir });
      const pending = queue.enqueue(report, taskIntegritySummary(report, stored)).pending!;
      const file = join(dir, 'pending', `${pending.reviewId}.json`);
      const legacy = JSON.parse(readFileSync(file, 'utf8'));
      legacy.status = 'invalid';
      writeFileSync(file, JSON.stringify(legacy), 'utf8');
      const recovered = new IntegrityReviewQueue({ dir }).pendingReviews();
      expect(recovered.map(item => item.reviewId)).toEqual([pending.reviewId]);
      expect(recovered[0]!.status).toBe('pending');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('integrity review reliability: idempotency', () => {
  it('returns already_applied and never rewrites a completed review', () => {
    const dir = mkdtempSync(join(tmpdir(), 'integrity-reliability-'));
    try {
      const report = makeReport('e'.repeat(64));
      const stored = writeIntegrityReport({ dir }, report);
      const queue = new IntegrityReviewQueue({ dir });
      const pending = queue.enqueue(report, taskIntegritySummary(report, stored)).pending!;
      const payload = payloadFor(pending.cases[0]!);
      expect(queue.submit(pending.reviewId, [payload]).applied).toBe(1);
      const reportFile = queue.review(pending.reviewId).reportId;
      const before = JSON.parse(readFileSync(join(dir, `${reportFile}.json`), 'utf8'));
      const duplicate = queue.submit(pending.reviewId, [payload]);
      expect(duplicate.applied).toBe(0);
      expect(duplicate.alreadyApplied).toBe(1);
      expect(duplicate.status).toBe('applied');
      expect(duplicate.results[0]!.status).toBe('already_applied');
      const different = queue.submit(pending.reviewId, [payloadFor(pending.cases[0]!, { decision: 'undetermined', recommendedAction: 'undetermined', hypotheses: [], requiresExternalEvidence: true })]);
      expect(different.alreadyApplied).toBe(1);
      expect(different.status).toBe('applied');
      const after = JSON.parse(readFileSync(join(dir, `${reportFile}.json`), 'utf8'));
      expect(after.adjudications).toHaveLength(before.adjudications.length);
      expect(after.state).toBe(before.state);
      expect(queue.stats().duplicateSubmissions).toBe(2);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('rejects unsupported decision and action values instead of normalizing them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'integrity-reliability-'));
    try {
      const report = makeReport('f'.repeat(64));
      const stored = writeIntegrityReport({ dir }, report);
      const queue = new IntegrityReviewQueue({ dir });
      const pending = queue.enqueue(report, taskIntegritySummary(report, stored)).pending!;
      const result = queue.submit(pending.reviewId, [{ ...payloadFor(pending.cases[0]!), decision: 'bogus', recommendedAction: 'record_only' }]);
      expect(result.applied).toBe(0);
      expect(result.invalid).toBe(1);
      expect(result.results[0]!.problems).toEqual(expect.arrayContaining(['decision_not_allowed:bogus', 'action_not_allowed:record_only']));
      expect(result.results[0]!.allowedActions).toContain('preserve_both');
      expect(readdirSync(join(dir, 'cache')).length).toBe(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('completes a review with a valid undetermined decision', () => {
    const dir = mkdtempSync(join(tmpdir(), 'integrity-reliability-'));
    try {
      const report = makeReport('1'.repeat(64));
      const stored = writeIntegrityReport({ dir }, report);
      const queue = new IntegrityReviewQueue({ dir });
      const pending = queue.enqueue(report, taskIntegritySummary(report, stored)).pending!;
      const result = queue.submit(pending.reviewId, [payloadFor(pending.cases[0]!, { decision: 'undetermined', recommendedAction: 'undetermined', hypotheses: [], requiresExternalEvidence: true, unresolvedQuestions: ['缺少上下文'] })]);
      expect(result.applied).toBe(1);
      expect(result.status).toBe('applied');
      expect(result.state).toBe('N2_UNCERTAIN');
      const storedReport = JSON.parse(readFileSync(join(dir, `${result.summary!.reportId}.json`), 'utf8'));
      expect(storedReport.adjudications[0]).toMatchObject({ status: 'ok', decision: 'undetermined', usageSource: 'unavailable', usageAvailable: false });
      expect(storedReport.tokenUsage).toMatchObject({ modelRoute: 'host.main_session', modelIdentity: 'UNKNOWN', usageSource: 'unavailable', usageScope: 'UNKNOWN', usageAvailable: false, calls: 0 });
      expect(storedReport.summary.tokens).toMatchObject({ usageAvailable: false, modelRoute: 'host.main_session', calls: 0 });
      expect(storedReport.tokenUsage.reviewActivity).toMatchObject({ reviewToolSubmissions: 1, reviewCasesSubmitted: 1, reviewCasesApplied: 1 });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('reports an out-of-range offset as invalid without changing state', () => {
    const dir = mkdtempSync(join(tmpdir(), 'integrity-reliability-'));
    try {
      const report = makeReport('2'.repeat(64));
      report.evidence.push({ id: 'ev-off', type: 'offset', strength: 'direct', value: '0-999999', unitId: 'u2' } as never);
      report.anomalies[0]!.evidenceIds.push('ev-off');
      const stored = writeIntegrityReport({ dir }, report);
      const queue = new IntegrityReviewQueue({ dir });
      const pending = queue.enqueue(report, taskIntegritySummary(report, stored)).pending!;
      const result = queue.submit(pending.reviewId, [payloadFor(pending.cases[0]!, { hypotheses: [{ type: 'offset', supportingEvidence: ['ev-off'], counterEvidence: [] }] })]);
      expect(result.invalid).toBe(1);
      expect(result.state).toBe('N2_UNCERTAIN');
      expect(result.results[0]!.problems).toEqual(expect.arrayContaining(['offset_out_of_range:ev-off']));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('integrity review reliability: protocol facts', () => {
  it('accepts a volume-reset decision with explicit volume evidence', () => {
    const report = makeReport('0'.repeat(64));
    report.units.find(unit => unit.id === 'u2')!.volumeId = 'volume:第二卷';
    report.anomalies[0]!.type = 'duplicate_chapter_number';
    report.anomalies[0]!.clusterKey = 'duplicate:u2:u3';
    const payload = parseAdjudicationPayload(JSON.stringify(payloadFor({ caseId: 'case-an1', anomalyType: 'duplicate_chapter_number', context: {} }, {
      decision: 'likely_volume_reset', recommendedAction: 'preserve_both',
      hypotheses: [{ type: 'volume_reset', confidence: 0.7, supportingEvidence: ['ev2'], counterEvidence: [] }],
    })))!;
    const facts = validatePayload(report, report.anomalies, payload);
    expect(facts.problems).toEqual([]);
    expect(adjudicationValid(facts)).toBe(true);
  });

  it('accepts a layout-anomaly decision without creating a confirmed defect', () => {
    const report = makeReport('*'.repeat(64).slice(0, 64));
    const payload = parseAdjudicationPayload(JSON.stringify(payloadFor({ caseId: 'case-an1', anomalyType: 'missing_chapter_number', context: {} }, {
      decision: 'layout_anomaly', recommendedAction: 'preserve_and_flag_partial',
      hypotheses: [{ type: 'pagination', confidence: 0.5, supportingEvidence: ['ev2'], counterEvidence: [] }],
    })))!;
    const facts = validatePayload(report, report.anomalies, payload);
    expect(facts.problems).toEqual([]);
    expect(adjudicationValid(facts)).toBe(true);
  });
});

describe('integrity review reliability: cache and capacity', () => {
  it('keeps a case pending when its cache is invalid', () => {
    const dir = mkdtempSync(join(tmpdir(), 'integrity-reliability-'));
    try {
      const first = makeReport('3'.repeat(64));
      const stored = writeIntegrityReport({ dir }, first);
      const queue = new IntegrityReviewQueue({ dir });
      const pending = queue.enqueue(first, taskIntegritySummary(first, stored)).pending!;
      queue.submit(pending.reviewId, [payloadFor(pending.cases[0]!)]);
      const cacheFile = cachePath(dir, first, pending.cases[0]!);
      writeFileSync(cacheFile, JSON.stringify({ payload: payloadFor(pending.cases[0]!, { hypotheses: [{ type: 'bad', supportingEvidence: ['ev-missing'], counterEvidence: [] }] }) }), 'utf8');
      const second = makeReport('3'.repeat(64));
      const secondStored = writeIntegrityReport({ dir }, second);
      const result = queue.enqueue(second, taskIntegritySummary(second, secondStored));
      expect(result.pending).toBeDefined();
      expect(result.pending!.cases.map(item => item.caseId)).toContain(pending.cases[0]!.caseId);
      expect(readdirSync(join(dir, 'cache')).some(name => name.endsWith('.invalid'))).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('does not drop a failed-cache group when another cache entry succeeds', () => {
    const dir = mkdtempSync(join(tmpdir(), 'integrity-reliability-'));
    try {
      const first = makeReport('4'.repeat(64), 2);
      const stored = writeIntegrityReport({ dir }, first);
      const queue = new IntegrityReviewQueue({ dir });
      const pending = queue.enqueue(first, taskIntegritySummary(first, stored)).pending!;
      const [good, bad] = pending.cases;
      queue.submit(pending.reviewId, [payloadFor(good!)]);
      writeFileSync(cachePath(dir, first, bad!), JSON.stringify({ payload: payloadFor(bad!, { hypotheses: [{ type: 'bad', supportingEvidence: ['ev-missing'], counterEvidence: [] }] }) }), 'utf8');
      const second = makeReport('4'.repeat(64), 2);
      const secondStored = writeIntegrityReport({ dir }, second);
      const result = queue.enqueue(second, taskIntegritySummary(second, secondStored));
      expect(queue.review(result.pending!.reviewId).cases.map(item => item.caseId)).toEqual([bad!.caseId]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('reports queue capacity without deleting active reviews', () => {
    const dir = mkdtempSync(join(tmpdir(), 'integrity-reliability-'));
    try {
      const queue = new IntegrityReviewQueue({ dir, maxReviews: 1 });
      const pending: string[] = [];
      let lastUpdated: string | undefined;
      for (let index = 0; index < 3; index += 1) {
        const report = makeReport(String(index + 5).repeat(64));
        const stored = writeIntegrityReport({ dir }, report);
        const result = queue.enqueue(report, taskIntegritySummary(report, stored));
        pending.push(result.pending!.reviewId);
        if (index === 2) {
          expect(result.capacityExceeded).toBe(true);
          lastUpdated = result.pending!.reportFile;
        }
      }
      expect(queue.pendingReviews().map(item => item.reviewId).sort()).toEqual([...pending].sort());
      expect(readdirSync(join(dir, 'pending')).length).toBe(3);
      const stored = JSON.parse(readFileSync(join(dir, `${lastUpdated!}.json`), 'utf8'));
      expect(stored.tokenUsage.reviewQueueCapacity).toMatchObject({ active: 2, limit: 1, exceeded: true });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('expires an old active review in place instead of deleting it immediately', () => {
    const dir = mkdtempSync(join(tmpdir(), 'integrity-reliability-'));
    try {
      let now = Date.now();
      const report = makeReport('8'.repeat(64));
      const stored = writeIntegrityReport({ dir }, report);
      const queue = new IntegrityReviewQueue({ dir, ttlMs: 1000, now: () => now });
      const pending = queue.enqueue(report, taskIntegritySummary(report, stored)).pending!;
      now += 2000;
      const restarted = new IntegrityReviewQueue({ dir, ttlMs: 1000, now: () => now });
      expect(restarted.pendingReviews()).toHaveLength(0);
      expect(existsSync(join(dir, 'pending', `${pending.reviewId}.json`))).toBe(true);
      expect(JSON.parse(readFileSync(join(dir, 'pending', `${pending.reviewId}.json`), 'utf8')).status).toBe('expired');
      now += 2000;
      new IntegrityReviewQueue({ dir, ttlMs: 1000, now: () => now }).pendingReviews();
      expect(existsSync(join(dir, 'pending', `${pending.reviewId}.json`))).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('counts review activity separately from model calls', () => {
    const dir = mkdtempSync(join(tmpdir(), 'integrity-reliability-'));
    try {
      const report = makeReport('7'.repeat(64));
      const stored = writeIntegrityReport({ dir }, report);
      const queue = new IntegrityReviewQueue({ dir });
      const pending = queue.enqueue(report, taskIntegritySummary(report, stored)).pending!;
      queue.noteDispatch(); queue.noteDispatch(); queue.noteDispatchFailure();
      queue.review(pending.reviewId);
      queue.submit(pending.reviewId, [payloadFor(pending.cases[0]!, { hypotheses: [{ type: 'bad', supportingEvidence: ['ev-missing'], counterEvidence: [] }] })]);
      const stats = queue.stats();
      expect(stats).toMatchObject({ reviewEventsDispatched: 2, dispatchFailures: 1, reviewToolReads: 1, reviewToolSubmissions: 1, reviewCasesSubmitted: 1, invalidSubmissions: 1 });
      expect(stats.reviewCasesApplied).toBe(0);
      expect(queue.pendingReviews()).toHaveLength(1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
