import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyzeDirectText } from '../src/content-integrity/engine.ts';
import { IntegrityReviewQueue } from '../src/content-integrity/review-queue.ts';
import { taskIntegritySummary, writeIntegrityReport } from '../src/content-integrity/store.ts';
import type { IntegritySummary } from '../src/content-integrity/model.ts';

const body = '这是用于主会话完整性评审的正文内容，长度足够形成可读章节。'.repeat(12);
const chapter = (n: number, text = `${body}第${n}段。`) => `第${n}章 标题${n}\n\n${text}\n\n`;
const report = () => analyzeDirectText(chapter(1) + chapter(2) + chapter(4), {
  source: { kind: 'direct_txt', id: 'review-queue' },
  document: { sha256: '9'.repeat(64), bytes: 4096, decodedChars: 4096 },
});
const payload = { caseId: 'case-an1', anomalyType: 'missing_chapter_number', hypotheses: [{ type: 'merged', confidence: 0.6, supportingEvidence: ['ev1'], counterEvidence: [] }], decision: 'likely_merged_chapter', unresolvedQuestions: [], recommendedAction: 'preserve_both', requiresExternalEvidence: false };

describe('main-session integrity review queue', () => {
  it('persists a bounded case and applies a validated submission', () => {
    const dir = mkdtempSync(join(tmpdir(), 'integrity-review-'));
    try {
      const source = report();
      const stored = writeIntegrityReport({ dir }, source);
      const summary = taskIntegritySummary(source, stored);
      let updated: { oldId: string; summary: IntegritySummary } | undefined;
      const queue = new IntegrityReviewQueue({ dir, onUpdated: (oldId, next) => { updated = { oldId, summary: next }; } });
      const pending = queue.enqueue(source, summary).pending!;
      expect(pending.cases.length).toBe(1);
      expect(pending.cases[0]!.anomalyType).toBe('missing_chapter_number');
      expect(JSON.stringify(pending.cases[0]!.context)).not.toContain(body.slice(0, 200));
      const reviewed = queue.review(pending.reviewId);
      expect(reviewed.cases).toHaveLength(1);
      expect(reviewed.cases[0]!.context.case).toMatchObject({ caseId: 'case-an1', anomalyType: 'missing_chapter_number' });
      const result = queue.submit(pending.reviewId, [payload]);
      expect(result.ok).toBe(true);
      expect(result.applied).toBe(1);
      expect(result.invalid).toBe(0);
      expect(result.state).toBe('N1_WARNING');
      expect(updated?.oldId).toBe(stored.id);
      const storedReport = JSON.parse(readFileSync(join(dir, `${result.summary!.reportId}.json`), 'utf8'));
      expect(storedReport.state).toBe('N1_WARNING');
      expect(storedReport.adjudications[0]).toMatchObject({ model: 'host.main_session', status: 'ok' });
      const persisted = JSON.parse(readFileSync(join(dir, 'pending', `${pending.reviewId}.json`), 'utf8'));
      expect(persisted.status).toBe('applied');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('does not change state for a fabricated or out-of-scope submission', () => {
    const dir = mkdtempSync(join(tmpdir(), 'integrity-review-'));
    try {
      const source = report();
      const stored = writeIntegrityReport({ dir }, source);
      const summary = taskIntegritySummary(source, stored);
      const queue = new IntegrityReviewQueue({ dir });
      const pending = queue.enqueue(source, summary).pending!;
      const result = queue.submit(pending.reviewId, [{ ...payload, hypotheses: [{ type: 'x', supportingEvidence: ['ev-does-not-exist'], counterEvidence: [] }] }]);
      expect(result.ok).toBe(true);
      expect(result.applied).toBe(0);
      expect(result.invalid).toBe(1);
      expect(result.state).toBe('N2_UNCERTAIN');
      const storedReport = JSON.parse(readFileSync(join(dir, `${result.summary!.reportId}.json`), 'utf8'));
      expect(storedReport.state).toBe('N2_UNCERTAIN');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('reuses a validated cache on a new report with the same evidence', () => {
    const dir = mkdtempSync(join(tmpdir(), 'integrity-review-'));
    try {
      const first = report();
      const storedFirst = writeIntegrityReport({ dir }, first);
      const queue = new IntegrityReviewQueue({ dir });
      const pending = queue.enqueue(first, taskIntegritySummary(first, storedFirst)).pending!;
      expect(queue.submit(pending.reviewId, [payload]).applied).toBe(1);
      const second = report();
      const storedSecond = writeIntegrityReport({ dir }, second);
      const noPending = queue.enqueue(second, taskIntegritySummary(second, storedSecond));
      expect(noPending.pending).toBeUndefined();
      expect(noPending.updated?.state).toBe('N1_WARNING');
      expect(second.state).toBe('N1_WARNING');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('survives a queue restart and rejects unknown reviews', () => {
    const dir = mkdtempSync(join(tmpdir(), 'integrity-review-'));
    try {
      const source = report();
      const stored = writeIntegrityReport({ dir }, source);
      const first = new IntegrityReviewQueue({ dir });
      const pending = first.enqueue(source, taskIntegritySummary(source, stored)).pending!;
      const second = new IntegrityReviewQueue({ dir });
      expect(second.review(pending.reviewId).cases).toHaveLength(1);
      expect(() => second.review('ir-00000000000000000000')).toThrow('integrity_review_not_found');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
