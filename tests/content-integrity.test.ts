import { describe, expect, it } from 'vitest';
import { analyzeDirectText, analyzeUnits, CONTENT_INTEGRITY_LIMITS } from '../src/content-integrity/engine.ts';
import { adjudicateReport } from '../src/content-integrity/adjudicate.ts';
import { isImportableState, summarize, type ContentUnit, type IntegrityReport } from '../src/content-integrity/model.ts';
import { recomputeState, validatePayload } from '../src/content-integrity/verify.ts';
import type { TextScanOptions } from '../src/content-integrity/engine.ts';
import { verifyEngineVerdict, verifyFinalizedBook } from '../src/content-integrity/adapters.ts';

const body = '这是一段用于测试的正文内容，长度足够形成可读章节。'.repeat(12);
const chapter = (n: number, text = `${body}第${n}段。`) => `第${n}章 标题${n}\n\n${text}\n\n`;
const options = (overrides: Partial<TextScanOptions> = {}): TextScanOptions => ({
  source: { kind: 'direct_txt', id: 'test', filename: 'test.txt' },
  document: { sha256: 'a'.repeat(64), bytes: 1000, decodedChars: 1000 },
  ...overrides,
});

describe('content integrity: deterministic states', () => {
  it('returns N0 for a clean sequential text but never claims completeness', () => {
    const report = analyzeDirectText(chapter(1) + chapter(2) + chapter(3), options());
    expect(report.state).toBe('N0_NORMAL');
    expect(report.completeBook).toBe(false);
    expect(report.completenessProof.bodyCoverageVerified).toBe(false);
    expect(report.coverage.missingEvidence).toContain('no_external_segment_comparison');
  });

  it('returns N4 for text that decoded to nothing', () => {
    const report = analyzeDirectText('', options({ document: { sha256: 'a'.repeat(64), bytes: 10, decodedChars: 0 } }));
    expect(report.state).toBe('N4_UNUSABLE');
    expect(isImportableState(report.state)).toBe(false);
  });

  it('keeps unnumbered prose readable as N1', () => {
    const report = analyzeDirectText(body, options());
    expect(report.state).toBe('N1_WARNING');
    expect(report.anomalies.some(item => item.type === 'no_chapter_headings')).toBe(true);
    expect(isImportableState(report.state)).toBe(true);
  });

  it('treats a repeated number with different bodies as UNCERTAIN, not a duplicate proof', () => {
    const text = chapter(1) + chapter(2) + `第2章 另一个标题\n\n${body}不同正文。\n\n` + chapter(3);
    const report = analyzeDirectText(text, options());
    expect(report.state).toBe('N2_UNCERTAIN');
    expect(report.anomalies.some(item => item.type === 'duplicate_chapter_number' && item.severity === 'suspected')).toBe(true);
  });

  it('confirms an identical body as N3', () => {
    const same = `${body}完全相同的正文。`;
    const text = `第1章 甲\n\n${same}\n\n第2章 乙\n\n${same}\n\n第3章 丙\n\n${body}\n\n`;
    const report = analyzeDirectText(text, options());
    expect(report.state).toBe('N3_CONFIRMED_PARTIAL');
    expect(report.anomalies.some(item => item.type === 'duplicate_body' && item.severity === 'confirmed')).toBe(true);
    expect(isImportableState(report.state)).toBe(true);
  });

  it('records a page marker as N3 and a weak ending as N2', () => {
    const marked = analyzeDirectText(chapter(1) + chapter(2) + `第3章 未完\n\n${body}本章未完，点击下一页继续阅读`, options());
    expect(marked.state).toBe('N3_CONFIRMED_PARTIAL');
    const tail = analyzeDirectText(chapter(1) + `第2章 截断\n\n${body}文字到一半`, options());
    expect(tail.state).toBe('N2_UNCERTAIN');
    expect(tail.anomalies.some(item => item.type === 'truncated_tail')).toBe(true);
  });

  it('reports internal gaps and unknown starts as UNCERTAIN', () => {
    const gap = analyzeDirectText(chapter(1) + chapter(2) + chapter(4), options());
    expect(gap.state).toBe('N2_UNCERTAIN');
    expect(gap.anomalies.some(item => item.type === 'missing_chapter_number')).toBe(true);
  });

  it('allows equal numbers in explicit different volumes', () => {
    const text = `第一卷 起点\n\n第1章 甲\n\n${body}\n\n第2章 乙\n\n${body}乙。\n\n第二卷 后续\n\n第1章 丙\n\n${body}丙。\n\n第2章 丁\n\n${body}丁。\n\n`;
    const report = analyzeDirectText(text, options());
    expect(report.anomalies.some(item => item.type === 'duplicate_chapter_number')).toBe(false);
    expect(report.state).not.toBe('N3_CONFIRMED_PARTIAL');
  });

  it('ignores announcement entries when computing gaps', () => {
    const text = chapter(1) + `请假一天\n\n${body}\n\n` + chapter(2) + chapter(3);
    const report = analyzeDirectText(text, options());
    expect(report.state).toBe('N1_WARNING');
  });

  it('bounds units for oversized catalogs', () => {
    const text = Array.from({ length: 40 }, (_, index) => chapter(index + 1)).join('');
    const report = analyzeDirectText(text, options());
    expect(report.units.length).toBeLessThanOrEqual(CONTENT_INTEGRITY_LIMITS.MAX_UNITS);
  });
});

describe('content integrity: adjudication', () => {
  const gapOptions = (): TextScanOptions => options();
  const build = () => analyzeDirectText(chapter(1) + chapter(2) + chapter(4), gapOptions());

  function validPayload(report: IntegrityReport, decision: import('../src/content-integrity/model.ts').AdjudicationDecision = 'likely_merged_chapter'): import('../src/content-integrity/verify.ts').AdjudicationPayload {
    const anomaly = report.anomalies.find(item => item.needsAdjudication)!;
    return {
      caseId: `case-${anomaly.id}`, anomalyType: anomaly.type,
      hypotheses: [{ type: 'merged', confidence: 0.6, supportingEvidence: anomaly.evidenceIds.slice(0, 1), counterEvidence: [] }],
      decision, unresolvedQuestions: [], recommendedAction: 'preserve_both', requiresExternalEvidence: false,
    };
  }

  it('relaxes a validated explanation from N2 to N1', async () => {
    const report = build();
    const payload = validPayload(report);
    const outcome = await adjudicateReport(report, {
      modelName: 'test-model',
      call: async () => ({ text: JSON.stringify(payload), inputTokens: 120, outputTokens: 60 }),
    });
    expect(outcome.report.state).toBe('N1_WARNING');
    expect(outcome.report.adjudications[0]!.status).toBe('ok');
    expect(outcome.report.adjudications[0]!.tokensEstimated).toBe(false);
  });

  it('rejects a fabricated evidence id and keeps N2', async () => {
    const report = build();
    const payload = { ...validPayload(report), hypotheses: [{ type: 'merged', supportingEvidence: ['ev-does-not-exist'], counterEvidence: [] }] };
    const outcome = await adjudicateReport(report, { modelName: 'test-model', call: async () => ({ text: JSON.stringify(payload) }) });
    expect(outcome.report.adjudications[0]!.status).toBe('invalid');
    expect(outcome.report.state).toBe('N2_UNCERTAIN');
  });

  it('rejects destructive or out-of-scope explanations', async () => {
    const report = build();
    const destructive = { ...validPayload(report), recommendedAction: 'delete_chapters' };
    const outcome = await adjudicateReport(report, { modelName: 'test-model', call: async () => ({ text: JSON.stringify(destructive) }) });
    expect(outcome.report.adjudications[0]!.status).toBe('invalid');
    const volume = analyzeDirectText(chapter(1) + chapter(2) + `第2章 重复\n\n${body}另一段。\n\n` + chapter(3), options());
    const volumePayload = { ...validPayload(volume, 'likely_volume_reset') };
    const facts = validatePayload(volume, volume.anomalies.filter(item => item.needsAdjudication), volumePayload);
    expect(facts.scope).toBe(false);
  });

  it('stays UNCERTAIN without a model and never escalates', async () => {
    const report = build();
    const outcome = await adjudicateReport(report, {});
    expect(outcome.unavailableReason).toBe('no_model_configured');
    expect(outcome.report.state).toBe('N2_UNCERTAIN');
    expect(outcome.report.tokenUsage.unavailableReason).toBe('no_model_configured');
  });

  it('reuses an exact-evidence cache hit without calling the model again', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'uci-cache-'));
    try {
      const report = build();
      let calls = 0;
      const call = async () => { calls += 1; return { text: JSON.stringify(validPayload(report)), inputTokens: 10, outputTokens: 5 }; };
      await adjudicateReport(report, { modelName: 'cached', call, cacheDir: dir });
      const second = build();
      const outcome = await adjudicateReport(second, { modelName: 'cached', call, cacheDir: dir });
      expect(calls).toBe(1);
      expect(outcome.report.tokenUsage.cacheHits).toBe(1);
      expect(outcome.report.adjudications[0]!.status).toBe('cached');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('still calls when the estimate exceeds the soft budget', async () => {
    const report = build();
    let calls = 0;
    const outcome = await adjudicateReport(report, {
      modelName: 'budget', budgetNormal: 1, budgetHard: 1,
      call: async () => { calls += 1; return { text: JSON.stringify({ caseId: 'c', anomalyType: 'x', hypotheses: [], decision: 'undetermined', unresolvedQuestions: [], recommendedAction: 'undetermined', requiresExternalEvidence: true }), inputTokens: 10, outputTokens: 10 }; },
    });
    expect(calls).toBe(1);
    expect(outcome.report.tokenUsage.budgetMode).toBe('soft');
    expect(outcome.report.tokenUsage.softBudgetExceeded).toBe(true);
    expect(outcome.report.state).toBe('N2_UNCERTAIN');
  });
});

describe('content integrity: adapters', () => {
  it('maps an engine rejection with a missing chapter to N3 and an acceptance to N0', () => {
    const base = { source: { kind: 'novel_engine' as const, id: '5' }, sha256: 'b'.repeat(64), bytes: 100, catalogChapters: 100, downloadedChapters: 100 };
    const rejected = verifyEngineVerdict({ ...base, complete: false, issues: [{ code: 'missing_chapter', message: 'Chapter 5 missing', chapter: 5 }], warnings: [] });
    expect(rejected.state).toBe('N3_CONFIRMED_PARTIAL');
    const accepted = verifyEngineVerdict({ ...base, complete: true, issues: [], warnings: [] });
    expect(accepted.state).toBe('N0_NORMAL');
    expect(accepted.completeBook).toBe(false);
  });

  it('maps a finalized contiguous chapter batch to N0 without claiming proof', () => {
    const report = verifyFinalizedBook({
      source: { kind: 'web_catalog', id: 'example.test' }, sha256: 'c'.repeat(64), bytes: 10,
      chapters: [1, 2, 3].map(n => ({ ordinal: n, chapterNumber: n, title: `第${n}章 标题`, textHash: String(n).repeat(64), chars: 500 })),
      declaredChapters: 3,
    });
    expect(report.state).toBe('N0_NORMAL');
    expect(report.completeBook).toBe(false);
    // Every finalized entry has a verified body hash, so body coverage is
    // proven. This is not an external whole-work proof and cannot alone make
    // completeBook true.
    expect(report.completenessProof.bodyCoverageVerified).toBe(true);
    expect(report.completenessProof.externalCrossCheck).toBe(false);
  });
});

describe('content integrity: model surface', () => {
  it('summaries never set completeBook true and keep bounded counts', () => {
    const report = analyzeDirectText(chapter(1) + chapter(2) + chapter(4), options());
    const summary = summarize(report);
    expect(summary.completeBook).toBe(false);
    expect(summary.anomalies).toBe(report.anomalies.length);
    expect(summary.tokens.model).toBeNull();
  });

  it('analyzeUnits keeps catalog units in source order without re-sorting', () => {
    const units: ContentUnit[] = [3, 1, 2].map((n, index) => ({ id: `u${index + 1}`, sourceOrdinal: index + 1, rawTitle: `第${n}章 标题`, chapterNumber: n, sectionType: 'chapter', identityStatus: 'CONFIRMED' }));
    const report = analyzeUnits(units, options());
    expect(report.units.map(unit => unit.sourceOrdinal)).toEqual([1, 2, 3]);
    expect(report.anomalies.some(item => item.type === 'order_regression')).toBe(true);
    recomputeState(report);
    expect(report.state).toBe('N2_UNCERTAIN');
  });
});
