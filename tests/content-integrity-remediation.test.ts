import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyzeDirectText, scanDirectFile, scanDirectText, CONTENT_INTEGRITY_LIMITS } from '../src/content-integrity/engine.ts';
import { adjudicateReport } from '../src/content-integrity/adjudicate.ts';
import { applyValidatedExplanation, buildAdjudication, validatePayload, type AdjudicationPayload } from '../src/content-integrity/verify.ts';
import type { AdjudicationDecision, IntegrityAnomaly, IntegrityReport } from '../src/content-integrity/model.ts';
import type { TextScanOptions } from '../src/content-integrity/engine.ts';

const body = '这是一段用于整改测试的正文内容，长度足够形成可读章节。'.repeat(12);
const chapter = (n: number, text = `${body}第${n}段。`) => `第${n}章 标题${n}\n\n${text}\n\n`;
const options = (overrides: Partial<TextScanOptions> = {}): TextScanOptions => ({
  source: { kind: 'direct_txt', id: 'remediation', filename: 'test.txt' },
  document: { sha256: 'd'.repeat(64), bytes: 4096, decodedChars: 4096 },
  ...overrides,
});
const gapReport = () => analyzeDirectText(chapter(1) + chapter(2) + chapter(4), options());

function payloadFor(report: IntegrityReport, decision: AdjudicationDecision, anomaly = report.anomalies.find(item => item.needsAdjudication)!): AdjudicationPayload {
  return {
    caseId: `case-${anomaly.id}`,
    anomalyType: anomaly.type,
    hypotheses: [{ type: 'test', confidence: 0.5, supportingEvidence: anomaly.evidenceIds.slice(0, 1), counterEvidence: [] }],
    decision,
    unresolvedQuestions: [],
    recommendedAction: 'preserve_both',
    requiresExternalEvidence: false,
  };
}

async function runModel(report: IntegrityReport, payload: AdjudicationPayload, extra: Parameters<typeof adjudicateReport>[1] = {}) {
  return adjudicateReport(report, {
    modelName: 'test-model',
    call: async () => ({ text: JSON.stringify(payload), inputTokens: 10, outputTokens: 5 }),
    ...extra,
  });
}

describe('remediation: LLM cannot create N3 and cannot leave its case', () => {
  it('does not upgrade a missing-number anomaly on missing_chapter_suspected', async () => {
    const report = gapReport();
    expect(report.state).toBe('N2_UNCERTAIN');
    const outcome = await runModel(report, payloadFor(report, 'missing_chapter_suspected'));
    expect(outcome.report.state).toBe('N2_UNCERTAIN');
    expect(outcome.report.anomalies.every(item => item.severity !== 'confirmed')).toBe(true);
    expect(outcome.report.anomalies.find(item => item.type === 'missing_chapter_number')!.status).toBe('undetermined');
  });

  it('does not upgrade a duplicate number on true_duplicate_suspected', async () => {
    const report = analyzeDirectText(chapter(1) + chapter(2) + `第2章 另一标题\n\n${body}不同正文。\n\n` + chapter(3), options());
    const outcome = await runModel(report, payloadFor(report, 'true_duplicate_suspected'));
    expect(outcome.report.state).toBe('N2_UNCERTAIN');
    expect(outcome.report.anomalies.find(item => item.type === 'duplicate_chapter_number')!.severity).toBe('suspected');
  });

  it('keeps a direct-evidence N3 even when the model proposes an explanation', async () => {
    const same = `${body}完全相同的正文。`;
    const report = analyzeDirectText(`第1章 甲\n\n${same}\n\n第2章 乙\n\n${same}\n\n第3章 丙\n\n${body}\n\n`, options());
    expect(report.state).toBe('N3_CONFIRMED_PARTIAL');
    const payload = payloadFor(report, 'true_duplicate_suspected', report.anomalies.find(item => item.type === 'duplicate_body')!);
    const outcome = await runModel(report, payload);
    expect(outcome.report.state).toBe('N3_CONFIRMED_PARTIAL');
    expect(outcome.report.anomalies.find(item => item.type === 'duplicate_body')!.severity).toBe('confirmed');
  });

  it('rejects evidence that belongs to another anomaly cluster', () => {
    const report = analyzeDirectText(chapter(1) + chapter(2) + `第2章 另一标题\n\n${body}不同正文。\n\n` + chapter(4), options());
    const duplicate = report.anomalies.find(item => item.type === 'duplicate_chapter_number')!;
    const gap = report.anomalies.find(item => item.type === 'missing_chapter_number')!;
    const payload: AdjudicationPayload = { ...payloadFor(report, 'likely_split_chapter', duplicate), hypotheses: [{ type: 'split', supportingEvidence: gap.evidenceIds.slice(0, 1), counterEvidence: [] }] };
    const facts = validatePayload(report, [duplicate], payload);
    expect(facts.evidenceIds).toBe(false);
    expect(facts.problems).toContain(`out_of_case_evidence:${gap.evidenceIds[0]}`);
  });

  it('rejects a fabricated case id or anomaly type', () => {
    const report = gapReport();
    const anomaly = report.anomalies.find(item => item.needsAdjudication)!;
    const fakeCase = validatePayload(report, [anomaly], { ...payloadFor(report, 'likely_merged_chapter', anomaly), caseId: 'case-999' });
    expect(fakeCase.schema).toBe(false);
    expect(fakeCase.problems).toContain('case_id_mismatch');
    const fakeType = validatePayload(report, [anomaly], { ...payloadFor(report, 'likely_merged_chapter', anomaly), anomalyType: 'duplicate_body' });
    expect(fakeType.schema).toBe(false);
    expect(fakeType.problems.some(problem => problem.startsWith('anomaly_type_mismatch'))).toBe(true);
  });

  it('rejects an offset outside the document or its unit', () => {
    const report = analyzeDirectText(`第1章 甲\n\n${body}\n\n第2章 空\n\n第3章 丙\n\n${body}\n\n`, options());
    const empty = report.anomalies.find(item => item.type === 'empty_body')!;
    const evidence = report.evidence.find(item => item.id === empty.evidenceIds[0])!;
    const original = evidence.value;
    evidence.value = '0-999999';
    const payload = payloadFor(report, 'undetermined', empty);
    const facts = validatePayload(report, [empty], payload);
    expect(facts.offsets).toBe(false);
    evidence.value = original;
  });

  it('leaves other anomalies untouched when one cluster is explained', () => {
    const report = analyzeDirectText(chapter(1) + chapter(2) + chapter(4) + `第4章 重复\n\n${body}另一段。\n\n`, options());
    const missing = report.anomalies.find(item => item.type === 'missing_chapter_number')!;
    const duplicate = report.anomalies.find(item => item.type === 'duplicate_chapter_number')!;
    const payload = payloadFor(report, 'likely_merged_chapter', missing);
    const validation = validatePayload(report, [missing], payload);
    const adjudication = buildAdjudication({ cluster: [missing], payload, validation, model: 'test', status: 'ok', inputTokens: 1, outputTokens: 1, estimated: false, cached: false });
    applyValidatedExplanation(report, [missing], adjudication);
    expect(missing.severity).toBe('warning');
    expect(duplicate.severity).toBe('suspected');
    expect(duplicate.status).toBe('unexplained');
  });
});

describe('remediation: context, reservation, cache and ledger', () => {
  it('associates a missing number with adjacent units and a bounded gap list', () => {
    const report = gapReport();
    const anomaly = report.anomalies.find(item => item.type === 'missing_chapter_number')!;
    expect(anomaly.unitIds.length).toBeGreaterThan(0);
    expect(anomaly.unitIds).toContain('u2');
    expect(anomaly.unitIds).toContain('u3');
    expect(anomaly.expectedGapNumbers).toEqual([3]);
    expect(anomaly.contextWindowIds?.length).toBeGreaterThan(0);
  });

  it('carries scanner snippets into the model prompt', async () => {
    const scan = scanDirectText(chapter(1) + chapter(2) + chapter(4), options());
    let seen = '';
    await adjudicateReport(scan.report, {
      modelName: 'snippet', snippets: scan.snippets,
      call: async request => { seen = request.user; return { text: JSON.stringify(payloadFor(scan.report, 'likely_merged_chapter')), inputTokens: 1, outputTokens: 1 }; },
    });
    expect(seen).toContain('snippet');
    expect(seen).toContain('这是一段用于整改测试的正文内容');
    expect(seen).toContain('case-an1');
  });

  it('persists a per-source ledger and refuses further calls after the cap', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'uci-ledger-'));
    try {
      const report = gapReport();
      const first = await runModel(report, payloadFor(report, 'likely_merged_chapter'), { ledgerDir: dir, budgetHard: 100000, budgetNormal: 100000, maxOutputTokens: 10 });
      expect(first.report.tokenUsage.calls).toBe(1);
      expect(first.report.tokenUsage.budgetPersisted).toBe(true);
      expect(first.report.tokenUsage.inputTokens).toBe(10);
      expect(first.report.tokenUsage.outputTokens).toBe(5);
      const files = readdirSync(dir).filter(name => name.endsWith('.json'));
      expect(files).toHaveLength(1);
      const second = gapReport();
      let calls = 0;
      const capped = await adjudicateReport(second, {
        modelName: 'test-model', ledgerDir: dir, budgetHard: 15, budgetNormal: 15, maxOutputTokens: 1,
        call: async () => { calls += 1; return { text: JSON.stringify(payloadFor(second, 'likely_merged_chapter')), inputTokens: 1, outputTokens: 1 }; },
      });
      expect(calls).toBe(1);
      expect(capped.report.tokenUsage.budgetMode).toBe('soft');
      expect(capped.report.tokenUsage.softBudgetExceeded).toBe(true);
      expect(capped.report.tokenUsage.budgetExceeded).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('does not cache an invalid payload', async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), 'uci-cache-'));
    try {
      let calls = 0;
      const call = async () => {
        calls += 1;
        const report = gapReport();
        const anomaly = report.anomalies.find(item => item.needsAdjudication)!;
        return { text: JSON.stringify({ ...payloadFor(report, 'likely_merged_chapter', anomaly), caseId: 'case-999' }) };
      };
      const one = gapReport();
      await adjudicateReport(one, { modelName: 'invalid', cacheDir, call });
      const two = gapReport();
      await adjudicateReport(two, { modelName: 'invalid', cacheDir, call });
      expect(calls).toBe(2);
      expect(readdirSync(cacheDir).filter(name => name.endsWith('.json'))).toHaveLength(0);
    } finally { rmSync(cacheDir, { recursive: true, force: true }); }
  });

  it('still calls after the 30,000 soft budget is exceeded and records host usage', async () => {
    const report = gapReport();
    let calls = 0;
    const outcome = await adjudicateReport(report, {
      modelName: 'host.cognition', budgetNormal: 10000, budgetHard: 30000,
      call: async request => { calls += 1; return { text: JSON.stringify(payloadFor(report, 'likely_merged_chapter')), inputTokens: 40000, outputTokens: 1000, modelIdentity: 'UNKNOWN' }; },
    });
    expect(calls).toBe(1);
    expect(outcome.report.tokenUsage.softBudgetExceeded).toBe(true);
    expect(outcome.report.tokenUsage.budgetExceeded).toBe(true);
    expect(outcome.report.tokenUsage.usageSource).toBe('host_reported');
    expect(outcome.report.tokenUsage.modelIdentity).toBe('UNKNOWN');
    expect(outcome.report.tokenUsage.usageScope).toBe('BOOKFISH_VISIBLE_REQUEST_RESPONSE');
  });

  it('discards a late cognition result after the world becomes inactive', async () => {
    const report = gapReport();
    let active = true;
    let calls = 0;
    const outcome = await adjudicateReport(report, {
      modelName: 'host.cognition', modelIdentity: 'UNKNOWN',
      isActive: () => active,
      call: async () => { calls += 1; active = false; return { text: JSON.stringify(payloadFor(report, 'likely_merged_chapter')), inputTokens: 10, outputTokens: 5 }; },
    });
    expect(calls).toBe(1);
    expect(outcome.report.adjudications[0]!.status).toBe('unavailable');
    expect(outcome.report.adjudications[0]!.validation.problems).toContain('late_result_discarded');
    expect(outcome.report.state).toBe('N2_UNCERTAIN');
    expect(outcome.report.tokenUsage.usageSource).toBe('host_reported');
  });

  it('stops after one failed call without retrying forever', async () => {
    const report = gapReport();
    let calls = 0;
    const outcome = await adjudicateReport(report, { modelName: 'timeout', call: async () => { calls += 1; throw new Error('timeout'); } });
    expect(calls).toBe(1);
    expect(outcome.report.adjudications[0]!.status).toBe('unavailable');
    expect(outcome.report.state).toBe('N2_UNCERTAIN');
  });

  it('calls under soft budget when the host cannot enforce a hard cap', async () => {
    const report = gapReport();
    let calls = 0;
    const outcome = await adjudicateReport(report, { modelName: 'host', modelRoute: 'host.cognition', modelIdentity: 'UNKNOWN', hardCapEnforced: false, call: async () => { calls += 1; return { text: '{}' }; } });
    expect(calls).toBe(1);
    expect(outcome.report.tokenUsage.hardCapEnforced).toBe(false);
    expect(outcome.report.tokenUsage.budgetMode).toBe('soft');
    expect(outcome.report.tokenUsage.modelRoute).toBe('host.cognition');
    expect(outcome.report.tokenUsage.modelIdentity).toBe('UNKNOWN');
    expect(outcome.report.tokenUsage.usageSource).toBe('estimated');
    expect(outcome.report.tokenUsage.usageScope).toBe('BOOKFISH_VISIBLE_REQUEST_RESPONSE');
    expect(outcome.report.state).toBe('N2_UNCERTAIN');
  });
});

describe('remediation: streaming scanner and large books', () => {
  it('keeps chapter boundaries and hashes across tiny chunks', () => {
    const text = Array.from({ length: 40 }, (_, index) => chapter(index + 1)).join('');
    const direct = scanDirectText(text, options()).report;
    const dir = mkdtempSync(join(tmpdir(), 'uci-scan-'));
    try {
      const file = join(dir, 'book.txt');
      writeFileSync(file, text, 'utf8');
      const streamed = scanDirectFile(file, options(), 7).report;
      expect(streamed.units.map(unit => unit.rawTitle)).toEqual(direct.units.map(unit => unit.rawTitle));
      expect(streamed.units.map(unit => unit.textHash)).toEqual(direct.units.map(unit => unit.textHash));
      for (let index = 0; index < streamed.units.length; index += 1) {
        const unit = streamed.units[index]!;
        expect(unit.endOffset).toBeGreaterThanOrEqual(unit.startOffset!);
        expect(unit.startOffset).toBe(direct.units[index]!.startOffset);
        expect(unit.endOffset).toBe(direct.units[index]!.endOffset);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('treats CRLF and LF bodies identically and flushes EOF without a newline', () => {
    const lf = `第1章 甲\n\n${body}\n\n第2章 乙\n\n${body}尾`;
    const crlf = lf.replace(/\n/gu, '\r\n');
    const a = scanDirectText(lf, options()).report;
    const b = scanDirectText(crlf, options()).report;
    expect(a.units.map(unit => unit.textHash)).toEqual(b.units.map(unit => unit.textHash));
    expect(a.units.at(-1)!.endOffset).toBe(lf.length);
    expect(b.units.at(-1)!.endOffset).toBe(crlf.length);
  });

  it('uses UTF-16 offsets and keeps emoji inside the document', () => {
    const text = `第1章 甲\n\n${body}😀😀\n\n第2章 乙\n\n${body}尾声`;
    const report = scanDirectText(text, options()).report;
    expect(report.document.offsetUnit).toBe('utf16');
    expect(report.document.offsetChars).toBe(text.length);
    for (const unit of report.units) expect(unit.endOffset!).toBeLessThanOrEqual(text.length);
  });

  it('does not stop detecting chapters after the 6,000-unit retention limit', () => {
    const count = CONTENT_INTEGRITY_LIMITS.MAX_UNITS + 500;
    const text = Array.from({ length: count }, (_, index) => index === 6399 ? '' : chapter(index + 1, '正')).join('');
    const report = analyzeDirectText(text, options());
    expect(report.coverage.unitsScanned).toBe(count - 1);
    expect(report.units.length).toBe(count - 1);
    expect(report.coverage.reportTruncated).toBe(true);
    const missing = report.anomalies.find(item => item.type === 'missing_chapter_number');
    expect(missing).toBeTruthy();
    expect(missing!.expectedGapNumbers).toContain(6400);
  });

  it('scans 78,000 chapters with full statistics and a bounded report', () => {
    const count = 78000;
    const text = Array.from({ length: count }, (_, index) => `第${index + 1}章 标\n\n正\n\n`).join('');
    const report = analyzeDirectText(text, options());
    expect(report.coverage.unitsScanned).toBe(count);
    expect(report.units.length).toBe(count);
    expect(report.coverage.reportTruncated).toBe(true);
    expect(report.coverage.wholeWorkScanned).toBe(true);
    expect(report.anomalies.some(item => item.type === 'missing_chapter_number')).toBe(false);
    expect(report.units.at(-1)!.chapterNumber).toBe(count);
  });
});
