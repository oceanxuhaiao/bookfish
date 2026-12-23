// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { renderQuality } from '../../src/webui/quality.ts';
import { digestIntegrityReport, type IntegrityReport, type IntegritySummary } from '../../src/content-integrity/model.ts';

const say = (zh: string) => zh;
const proof = (overrides: Record<string, unknown> = {}) => ({
  sourceDeclaredComplete: true, catalogVerified: true, bodyCoverageVerified: true, versionConsistent: true,
  externalCrossCheck: true, externalCoverageVerified: true, catalogFingerprintVerified: true,
  declaredTotalVerified: true, noUnexplainedConflicts: true, status: 'VERIFIED_COMPLETE',
  evidence: [], missingEvidence: [], ...overrides,
});
const summary = (overrides: Partial<IntegritySummary> = {}): IntegritySummary => ({
  reportId: 'report-1', state: 'N0_NORMAL', rulesVersion: 'uci-r1.2', createdAt: '2026-12-12T00:00:00Z',
  units: 3, anomalies: 0, anomalyTypes: {}, adjudicated: 0, adjudicationInvalid: 0, unexplained: 0,
  completeBook: false, completeBookStatus: 'UNVERIFIED', wholeWorkScanned: false, unitsScanned: 3,
  tokens: { model: 'host.main_session', calls: 0, inputTokens: 0, outputTokens: 0, estimated: false, exceeded: false, usageAvailable: false },
  ...overrides,
});
const report = (overrides: Partial<IntegrityReport> = {}): IntegrityReport => ({
  id: 'report-1', version: 1, rulesVersion: 'uci-r1.2', createdAt: '2026-12-12T00:00:00Z', state: 'N0_NORMAL',
  stateReasons: [], source: { kind: 'novel_engine', id: '5', sourceUrl: 'https://source.example/book/1', declaredTitle: '海边的信', declaredAuthor: '小鱼', fetchedAt: '2026-12-12T00:00:00Z' },
  document: { sha256: 'a'.repeat(64), bytes: 100 }, units: [], evidence: [], anomalies: [], adjudications: [],
  coverage: { checks: { decodedText: true, chapterHeadings: true, chapterNumbers: true, chapterOrder: true, bodyHashes: true, duplicateNumbers: true, missingNumbers: true, truncation: false, advertisements: false, identity: false, catalogSequence: true, catalogBodies: true, externalSegments: true }, missingEvidence: [], wholeWorkScanned: false, unitsScanned: 3, unitsRetained: 3, anomaliesDetected: 0, anomaliesRetained: 0, reportTruncated: false, scanComplete: true },
  reviewScope: { kind: 'chapter_bodies', contentSha256: 'a'.repeat(64), scannedUnits: 3, scanComplete: true, wholeBookProven: false },
  completenessProof: proof({ status: 'UNVERIFIED' }) as IntegrityReport['completenessProof'],
  completeBook: false, completeBookStatus: 'UNVERIFIED',
  tokenUsage: { model: 'host.main_session', calls: 0, inputTokens: 0, outputTokens: 0, tokensEstimated: false, budgetNormal: 10000, budgetHard: 30000, budgetExceeded: false, cacheHits: 0, clusters: 0, anomaliesConsidered: 0, anomaliesAdjudicated: 0 },
  summary: summary(), ...overrides,
});

it('does not turn N0 or partial coverage into verified completeness', () => {
  const root = document.createElement('div');
  renderQuality(root, { integrity: summary() }, say);
  expect(root.textContent).toContain('当前审查范围未发现异常');
  expect(root.textContent).toContain('尚未证实');
  expect(root.textContent).toContain('部分内容；不能代表全书');
  expect(root.textContent).toContain('report-1');
  expect(root.textContent).not.toContain('已证实完整');
});

it('shows every quality state with its meaning', () => {
  const labels: Array<[string, string]> = [['N1_WARNING', '存在轻微提示或警告'], ['N2_UNCERTAIN', '存在疑似异常，等待复核'], ['N3_CONFIRMED_PARTIAL', '已确认存在内容缺陷'], ['N4_UNUSABLE', '正文不可正常阅读']];
  for (const [state, text] of labels) { const root = document.createElement('div'); renderQuality(root, { integrity: summary({ state: state as IntegritySummary['state'] }) }, say); expect(root.textContent).toContain(text); }
});

it('shows VERIFIED_COMPLETE only with the full proof set', () => {
  const root = document.createElement('div');
  renderQuality(root, { integrity: summary({ completeBookStatus: 'VERIFIED_COMPLETE' }), qualityReport: report({ completenessProof: proof() as IntegrityReport['completenessProof'], completeBookStatus: 'VERIFIED_COMPLETE', completeBook: true }) }, say);
  expect(root.textContent).toContain('已证实完整');
  expect(root.textContent).toContain('目录验证：已验证');
  expect(root.textContent).toContain('声明总数匹配：已验证');
});

it('shows CONFIRMED_INCOMPLETE without calling it unverified', () => {
  const root = document.createElement('div');
  renderQuality(root, { integrity: summary({ completeBookStatus: 'CONFIRMED_INCOMPLETE' }), qualityReport: report({ completenessProof: proof({ status: 'CONFIRMED_INCOMPLETE' }) as IntegrityReport['completenessProof'], completeBookStatus: 'CONFIRMED_INCOMPLETE' }) }, say);
  expect(root.textContent).toContain('已确认不完整');
});

it('shows anomaly types, counts, review queue counts and evidence', () => {
  const anomaly = { id: 'an1', type: 'duplicate_chapter_number', severity: 'suspected', unitIds: ['u1', 'u2'], evidenceIds: ['ev1'], detail: '第12章在同一卷出现两次', status: 'unexplained', needsAdjudication: true, clusterKey: 'number' };
  const evidence = { id: 'ev1', type: 'catalog_entry', strength: 'structural', value: '两章编号相同但正文哈希不同' };
  const root = document.createElement('div');
  renderQuality(root, { integrity: summary({ state: 'N2_UNCERTAIN', anomalies: 1, anomalyTypes: { duplicate_chapter_number: 1 }, unexplained: 1, adjudicated: 1, adjudicationInvalid: 2, reviewTotal: 2, reviewPending: 1, reviewApplied: 1, reviewManual: 0, reviewStatus: 'partial', reviewUpdatedAt: '2026-12-12T01:00:00Z' }), qualityReport: report({ state: 'N2_UNCERTAIN', anomalies: [anomaly as never], evidence: [evidence as never] }) }, say);
  expect(root.textContent).toContain('章节编号重复');
  expect(root.textContent).toContain('复核队列：待处理 1');
  expect(root.textContent).toContain('无效裁定：2');
  expect(root.textContent).toContain('第12章在同一卷出现两次');
  expect(root.textContent).toContain('两章编号相同但正文哈希不同');
});

it('shows report truncation and retained counts', () => {
  const root = document.createElement('div');
  renderQuality(root, { integrity: summary({ anomalies: 20 }), qualityReport: report({ coverage: { ...report().coverage, anomaliesDetected: 50, anomaliesRetained: 20, reportTruncated: true } }) }, say);
  expect(root.textContent).toContain('明细已截限');
  expect(root.textContent).toContain('检出 50');
});

it('shows a structured review outage instead of N0', () => {
  const root = document.createElement('div');
  renderQuality(root, { integrityUnavailable: { available: false, stage: 'verify_direct', completed: [], missing: ['quality_report'], retryable: true, reviewable: true, message: 'simulated outage', at: '2026-12-12T00:00:00Z' } }, say);
  expect(root.textContent).toContain('审查未完成');
  expect(root.textContent).toContain('simulated outage');
  expect(root.textContent).not.toContain('N0_NORMAL');
});

it('shows identity conflict separately and does not infer identity from N0', () => {
  const conflict = { id: 'an1', type: 'identity_mismatch', severity: 'suspected', unitIds: [], evidenceIds: [], detail: '来源声明与目标不一致', status: 'unexplained', needsAdjudication: true, clusterKey: 'identity' };
  const root = document.createElement('div');
  renderQuality(root, { integrity: summary(), qualityReport: report({ anomalies: [conflict as never] }) }, say);
  expect(root.textContent).toContain('身份不一致');
  expect(root.textContent).toContain('不能视为已确认身份');
});

it('shows missing source as unknown', () => {
  const root = document.createElement('div');
  renderQuality(root, { integrity: summary(), qualityReport: report({ source: undefined as never }) }, say);
  expect(root.textContent).toContain('来源：未记录');
});

it('does not display a tampered VERIFIED_COMPLETE status when proof fields disagree', () => {
  const root = document.createElement('div');
  renderQuality(root, { integrity: summary({ completeBookStatus: 'VERIFIED_COMPLETE' }), qualityReport: report({ completenessProof: proof({ externalCoverageVerified: false }) as IntegrityReport['completenessProof'], completeBookStatus: 'VERIFIED_COMPLETE', completeBook: true }) }, say);
  expect(root.textContent).toContain('按未验证显示');
  expect(root.textContent).not.toContain('已证实完整');
});

it('keeps missing reports explicitly unverified', () => {
  const root = document.createElement('div');
  renderQuality(root, {}, say);
  expect(root.textContent).toContain('尚无有效质量报告');
  expect(root.textContent).not.toContain('N0');
});

it('renders the compact digest without the full report and lazily loads anomaly detail when expanded', async () => {
  const anomaly = { id: 'an1', type: 'duplicate_chapter_number', severity: 'suspected', unitIds: ['u1'], evidenceIds: ['ev1'], detail: '第12章在同一卷出现两次', status: 'unexplained', needsAdjudication: true, clusterKey: 'number' };
  const evidence = { id: 'ev1', type: 'catalog_entry', strength: 'structural', value: '两章编号相同但正文哈希不同' };
  const full = report({ state: 'N2_UNCERTAIN', anomalies: [anomaly as never], evidence: [evidence as never], completenessProof: proof({ status: 'UNVERIFIED', catalogVerified: false, externalCoverageVerified: false }) as IntegrityReport['completenessProof'] });
  const digest = digestIntegrityReport(full);
  expect(JSON.stringify(digest)).not.toContain('第12章在同一卷出现两次');
  const root = document.createElement('div');
  let loads = 0;
  renderQuality(root, {
    integrity: summary({ state: 'N2_UNCERTAIN', anomalies: 1, anomalyTypes: { duplicate_chapter_number: 1 } }),
    qualityReportDigest: digest,
  }, say, async () => { loads++; return full; });
  expect(root.textContent).toContain('章节编号重复');
  expect(root.textContent).toContain('结论：尚未证实');
  expect(root.textContent).toContain('目录验证：未验证');
  expect(root.textContent).toContain('来源：novel_engine · 5');
  expect(root.textContent).toContain('report-1');
  expect(root.textContent).not.toContain('第12章在同一卷出现两次');
  const details = root.querySelector('details.bf-quality-anomalies') as HTMLDetailsElement;
  expect(details).toBeTruthy();
  expect(loads).toBe(0);
  details.open = true;
  details.dispatchEvent(new Event('toggle'));
  await vi.waitFor(() => expect(root.textContent).toContain('第12章在同一卷出现两次'));
  expect(root.textContent).toContain('两章编号相同但正文哈希不同');
  expect(loads).toBe(1);
  details.dispatchEvent(new Event('toggle'));
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(loads).toBe(1);
});

it('does not append a lazy report after its book section was replaced', async () => {
  const anomaly = { id: 'an1', type: 'identity_mismatch', severity: 'suspected', unitIds: [], evidenceIds: [], detail: '来源声明与目标不一致', status: 'unexplained', needsAdjudication: true, clusterKey: 'identity' };
  const full = report({ anomalies: [anomaly as never] });
  let resolveLoad!: (value: IntegrityReport) => void;
  const pending = new Promise<IntegrityReport>(resolve => { resolveLoad = resolve; });
  const root = document.createElement('div'); document.body.append(root);
  renderQuality(root, { integrity: summary(), qualityReportDigest: digestIntegrityReport(full) }, say, () => pending);
  const details = root.querySelector('details.bf-quality-anomalies') as HTMLDetailsElement;
  details.open = true; details.dispatchEvent(new Event('toggle'));
  root.replaceChildren();
  resolveLoad(full);
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(details.textContent).not.toContain('来源声明与目标不一致');
  root.remove();
});
