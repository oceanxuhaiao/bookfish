/**
 * Evidence validation and the single integrity state manager.
 *
 * A model proposal is never trusted by itself: it must pass a schema check,
 * cite only evidence that exists in this report, stay inside the anomaly's
 * scope, and choose a non-destructive action. Only validated explanations may
 * relax an anomaly; no explanation can upgrade a state or prove completeness.
 */
import type { AdjudicationDecision, AdjudicationHypothesis, IntegrityAdjudication, IntegrityAnomaly, IntegrityReport, RecommendedAction } from './model.ts';

export const ADJUDICATION_SCHEMA_VERSION = 'uci-adj-schema-v2';
export const ADJUDICATION_PROMPT_VERSION = 'uci-adj-prompt-v2';

export const ADJUDICATION_DECISIONS: readonly AdjudicationDecision[] = ['likely_volume_reset', 'likely_merged_chapter', 'likely_split_chapter', 'likely_announcement', 'likely_extra', 'true_duplicate_suspected', 'missing_chapter_suspected', 'layout_anomaly', 'undetermined'];
export const ADJUDICATION_ACTIONS: readonly RecommendedAction[] = ['preserve_both', 'preserve_and_flag_partial', 'preserve_and_review', 'no_action', 'undetermined'];
const DESTRUCTIVE = /delete|remove|rewrite|reorder|merge_chapters|split_chapters|补写|删除|重写|重排/iu;
const MAX_HYPOTHESES = 4;
const MAX_CITED = 16;

export interface AdjudicationPayload {
  caseId: string;
  anomalyType: string;
  hypotheses: Array<{ type: string; confidence?: number; supportingEvidence: string[]; counterEvidence: string[] }>;
  decision: AdjudicationDecision;
  unresolvedQuestions: string[];
  recommendedAction: RecommendedAction;
  requiresExternalEvidence: boolean;
  /** Optional echo of the bounded case scope; rejected when it invents evidence. */
  relatedUnitIds?: string[];
  expectedGapNumbers?: number[];
  contextWindowIds?: string[];
  /** Raw protocol violations retained so an unsupported enum value is rejected,
   * not silently normalized into a valid undetermined answer. */
  parseProblems?: string[];
  rawDecision?: string;
  rawAction?: string;
}

export interface ValidationFacts {
  schema: boolean;
  evidenceIds: boolean;
  offsets: boolean;
  scope: boolean;
  actions: boolean;
  problems: string[];
}

export function parseAdjudicationPayload(text: string): AdjudicationPayload | undefined {
  const stripped = text.replace(/^```(?:json)?\s*/iu, '').replace(/\s*```$/u, '').trim();
  const start = stripped.indexOf('{');
  const end = stripped.lastIndexOf('}');
  if (start < 0 || end <= start) return undefined;
  try {
    const value = JSON.parse(stripped.slice(start, end + 1)) as Record<string, unknown>;
    if (!value || typeof value !== 'object') return undefined;
    const hypotheses = Array.isArray(value.hypotheses) ? value.hypotheses.slice(0, MAX_HYPOTHESES).map(item => {
      const row = (item ?? {}) as Record<string, unknown>;
      return {
        type: typeof row.type === 'string' ? row.type.slice(0, 60) : 'unknown',
        ...(typeof row.confidence === 'number' && row.confidence >= 0 && row.confidence <= 1 ? { confidence: row.confidence } : {}),
        supportingEvidence: Array.isArray(row.supportingEvidence) ? row.supportingEvidence.filter((id): id is string => typeof id === 'string').slice(0, MAX_CITED) : [],
        counterEvidence: Array.isArray(row.counterEvidence) ? row.counterEvidence.filter((id): id is string => typeof id === 'string').slice(0, MAX_CITED) : [],
      };
    }) : [];
    const rawDecision = typeof value.decision === 'string' ? value.decision.slice(0, 80) : '';
    const rawAction = typeof value.recommendedAction === 'string' ? value.recommendedAction.slice(0, 80) : '';
    const decisionAllowed = ADJUDICATION_DECISIONS.includes(rawDecision as AdjudicationDecision);
    const actionAllowed = ADJUDICATION_ACTIONS.includes(rawAction as RecommendedAction);
    const parseProblems: string[] = [];
    if (!decisionAllowed) parseProblems.push(`decision_not_allowed:${rawDecision || 'missing'}`);
    if (!actionAllowed) parseProblems.push(`action_not_allowed:${rawAction || 'missing'}`);
    return {
      caseId: typeof value.caseId === 'string' ? value.caseId.slice(0, 80) : '',
      anomalyType: typeof value.anomalyType === 'string' ? value.anomalyType.slice(0, 80) : '',
      hypotheses,
      decision: decisionAllowed ? rawDecision as AdjudicationDecision : 'undetermined',
      unresolvedQuestions: Array.isArray(value.unresolvedQuestions) ? value.unresolvedQuestions.filter((q): q is string => typeof q === 'string').map(q => q.slice(0, 160)).slice(0, 6) : [],
      recommendedAction: actionAllowed ? rawAction as RecommendedAction : 'undetermined',
      requiresExternalEvidence: value.requiresExternalEvidence === true,
      ...(parseProblems.length ? { parseProblems } : {}),
      ...(rawDecision ? { rawDecision } : {}),
      ...(rawAction ? { rawAction } : {}),
      ...(Array.isArray(value.relatedUnitIds) ? { relatedUnitIds: value.relatedUnitIds.filter((id): id is string => typeof id === 'string').slice(0, 12) } : {}),
      ...(Array.isArray(value.expectedGapNumbers) ? { expectedGapNumbers: value.expectedGapNumbers.filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0).slice(0, 40) } : {}),
      ...(Array.isArray(value.contextWindowIds) ? { contextWindowIds: value.contextWindowIds.filter((id): id is string => typeof id === 'string').slice(0, 12) } : {}),
    };
  } catch { return undefined; }
}

const DECISION_SCOPE: Partial<Record<AdjudicationDecision, ReadonlySet<string>>> = {
  likely_volume_reset: new Set(['duplicate_chapter_number', 'missing_chapter_number', 'order_regression', 'volume_reset', 'catalog_gap']),
  likely_merged_chapter: new Set(['missing_chapter_number', 'catalog_gap']),
  likely_split_chapter: new Set(['duplicate_chapter_number', 'duplicate_chapter_title', 'missing_chapter_number']),
  likely_announcement: new Set(['announcement', 'duplicate_chapter_title', 'unparseable_heading']),
  likely_extra: new Set(['unparseable_heading', 'duplicate_chapter_title', 'start_unknown']),
  true_duplicate_suspected: new Set(['duplicate_chapter_number', 'duplicate_chapter_title', 'duplicate_body']),
  missing_chapter_suspected: new Set(['missing_chapter_number', 'catalog_gap']),
  layout_anomaly: new Set(['duplicate_chapter_number', 'duplicate_chapter_title', 'missing_chapter_number', 'order_regression', 'unparseable_heading', 'heading_number_mismatch', 'volume_reset']),
};

function expectedCaseId(cluster: readonly IntegrityAnomaly[]): string { return `case-${cluster[0]!.id}`; }

function sameNumbers(left: readonly number[], right: readonly number[]): boolean {
  if (left.length !== right.length) return false;
  const a = [...left].sort((x, y) => x - y);
  const b = [...right].sort((x, y) => x - y);
  return a.every((value, index) => value === b[index]);
}

export function validatePayload(report: IntegrityReport, cluster: readonly IntegrityAnomaly[], payload: AdjudicationPayload): ValidationFacts {
  const problems: string[] = [];
  let schemaOk = payload.hypotheses.length <= MAX_HYPOTHESES && payload.unresolvedQuestions.length <= 6 && payload.caseId.length > 0 && payload.anomalyType.length > 0;
  if (!schemaOk) problems.push('schema_limits');
  if (payload.parseProblems?.length) {
    schemaOk = false;
    problems.push(...payload.parseProblems);
  }
  const clusterTypes = new Set(cluster.map(item => item.type));
  const expectedCase = expectedCaseId(cluster);
  if (payload.caseId !== expectedCase) { schemaOk = false; problems.push('case_id_mismatch'); }
  if (!clusterTypes.has(payload.anomalyType as IntegrityAnomaly['type'])) { schemaOk = false; problems.push(`anomaly_type_mismatch:${payload.anomalyType}`); }
  if (payload.decision !== 'undetermined' && !(DECISION_SCOPE[payload.decision]?.has(payload.anomalyType) ?? false)) {
    schemaOk = false;
    problems.push(`decision_not_applicable:${payload.decision}:${payload.anomalyType}`);
  }
  const evidenceById = new Map(report.evidence.map(item => [item.id, item]));
  const caseEvidence = new Set(cluster.flatMap(item => item.evidenceIds));
  const cited = [...new Set(payload.hypotheses.flatMap(item => [...item.supportingEvidence, ...item.counterEvidence]))];
  let evidenceOk = true;
  for (const id of cited) {
    if (!evidenceById.has(id)) { evidenceOk = false; problems.push(`missing_evidence:${id}`); continue; }
    if (!caseEvidence.has(id)) { evidenceOk = false; problems.push(`out_of_case_evidence:${id}`); }
  }
  const allowedUnits = new Set(cluster.flatMap(item => [...item.unitIds, ...(item.contextWindowIds ?? [])]));
  for (const id of [...(payload.relatedUnitIds ?? []), ...(payload.contextWindowIds ?? [])]) {
    if (!allowedUnits.has(id)) { evidenceOk = false; problems.push(`out_of_case_unit:${id}`); }
  }
  let offsetsOk = true;
  const offsetLimit = report.document.offsetChars ?? report.document.decodedChars;
  for (const id of cited) {
    const evidence = evidenceById.get(id);
    if (!evidence || evidence.type !== 'offset') continue;
    const parts = evidence.value.split('-');
    if (parts.length !== 2) continue;
    const [start, end] = parts.map(Number);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start! < 0 || end! < start!) { offsetsOk = false; problems.push(`offset_invalid:${id}`); continue; }
    if (offsetLimit !== undefined && end! > offsetLimit) { offsetsOk = false; problems.push(`offset_out_of_range:${id}`); }
    if (evidence.unitId) {
      const unit = report.units.find(item => item.id === evidence.unitId);
      if (unit && unit.startOffset !== undefined && unit.endOffset !== undefined && (start! < unit.startOffset || end! > unit.endOffset)) {
        offsetsOk = false; problems.push(`offset_outside_unit:${id}`);
      }
    }
  }
  if (!offsetsOk) problems.push('offset_check_failed');
  const clusterUnits = new Set(cluster.flatMap(item => item.unitIds));
  let scopeOk = true;
  if (payload.decision === 'likely_volume_reset') {
    const units = report.units.filter(unit => clusterUnits.has(unit.id));
    const volumeEvidence = units.some(unit => unit.volumeId) || units.some(unit => /第\s*[0-9零〇一二三四五六七八九十百千万两]+\s*[卷部篇]/u.test(unit.rawTitle ?? ''));
    if (!volumeEvidence) { scopeOk = false; problems.push('volume_reset_without_volume_evidence'); }
  }
  if (payload.decision === 'likely_merged_chapter' && !clusterTypes.has('missing_chapter_number')) { scopeOk = false; problems.push('merged_without_missing_number'); }
  if (payload.decision === 'likely_announcement') {
    const units = report.units.filter(unit => clusterUnits.has(unit.id));
    if (!units.some(unit => /求月票|加更|请假|公告|通知|感言|完本|更新/u.test(unit.rawTitle ?? ''))) { scopeOk = false; problems.push('announcement_without_keywords'); }
  }
  // Empty-unit gap anomalies must carry adjacent context, and an echoed gap list must match it.
  const expectedGaps = [...new Set(cluster.flatMap(item => item.expectedGapNumbers ?? []))];
  if (clusterTypes.has('missing_chapter_number') && allowedUnits.size === 0) { scopeOk = false; problems.push('missing_number_without_context'); }
  if (expectedGaps.length && payload.expectedGapNumbers && !sameNumbers(expectedGaps, payload.expectedGapNumbers)) { scopeOk = false; problems.push('gap_numbers_mismatch'); }
  let actionsOk = true;
  if (payload.recommendedAction === 'undetermined' && payload.decision !== 'undetermined') { actionsOk = false; problems.push('action_undetermined'); }
  if (DESTRUCTIVE.test(payload.recommendedAction ?? '')) { actionsOk = false; problems.push('destructive_action'); }
  if (payload.decision === 'undetermined' && payload.recommendedAction !== 'undetermined' && payload.recommendedAction !== 'no_action' && payload.recommendedAction !== 'preserve_and_review') { actionsOk = false; problems.push('undetermined_with_action'); }
  return { schema: schemaOk, evidenceIds: evidenceOk, offsets: offsetsOk, scope: scopeOk, actions: actionsOk, problems };
}

export function adjudicationValid(facts: ValidationFacts): boolean {
  return facts.schema && facts.evidenceIds && facts.offsets && facts.scope && facts.actions;
}

/** Apply a validated explanation. Confirmed evidence is never downgraded. */
export function applyValidatedExplanation(report: IntegrityReport, cluster: readonly IntegrityAnomaly[], adjudication: IntegrityAdjudication): void {
  if (!adjudicationValid(adjudication.validation)) return;
  if (adjudication.decision === 'undetermined') {
    // A valid undetermined result is a completed review, not a reason to offer
    // the same group to another route. Record the adjudication id accordingly.
    for (const anomaly of cluster) {
      if (anomaly.status === 'unexplained') anomaly.status = 'undetermined';
      anomaly.adjudicationId = adjudication.caseId;
    }
    return;
  }
  // A model hypothesis may explain or relax a structural anomaly, but it can never
  // create confirmed content evidence. Only direct evidence (identical body,
  // explicit page marker, verified external proof) may produce N3.
  if (adjudication.decision === 'true_duplicate_suspected' || adjudication.decision === 'missing_chapter_suspected') {
    for (const anomaly of cluster) {
      anomaly.status = 'undetermined';
      anomaly.adjudicationId = adjudication.caseId;
    }
    recomputeState(report);
    return;
  }
  for (const anomaly of cluster) {
    anomaly.status = 'explained';
    anomaly.adjudicationId = adjudication.caseId;
    if (anomaly.severity === 'suspected') {
      if (adjudication.decision === 'likely_volume_reset' || adjudication.decision === 'layout_anomaly' || adjudication.decision === 'likely_merged_chapter' || adjudication.decision === 'likely_split_chapter') anomaly.severity = 'warning';
      else if (adjudication.decision === 'likely_announcement' || adjudication.decision === 'likely_extra') anomaly.severity = 'info';
    }
  }
  recomputeState(report);
}

/** Only the full proof set may produce a whole-book claim, even if a stored status was edited. */
export function proofAllowsVerified(report: IntegrityReport): boolean {
  const proof = report.completenessProof;
  return Boolean(proof.catalogVerified && proof.bodyCoverageVerified && proof.versionConsistent && proof.externalCrossCheck
    && proof.externalCoverageVerified === true && proof.catalogFingerprintVerified === true
    && proof.declaredTotalVerified === true && proof.noUnexplainedConflicts !== false);
}

export function recomputeState(report: IntegrityReport): void {
  const anomalies = report.anomalies;
  const state: IntegrityReport['state'] = !report.coverage.checks.decodedText ? 'N4_UNUSABLE'
    : anomalies.some(item => item.severity === 'confirmed') ? 'N3_CONFIRMED_PARTIAL'
    : anomalies.some(item => item.severity === 'suspected') ? 'N2_UNCERTAIN'
    : anomalies.some(item => item.severity === 'warning' || item.severity === 'info') ? 'N1_WARNING'
    : 'N0_NORMAL';
  report.state = state;
  if (report.completenessProof.status === 'VERIFIED_COMPLETE' && !proofAllowsVerified(report)) {
    report.completenessProof.status = 'UNVERIFIED';
    report.completenessProof.missingEvidence = [...new Set([...(report.completenessProof.missingEvidence ?? []), 'proof_conditions_not_satisfied'])];
  }
  if (state === 'N3_CONFIRMED_PARTIAL') report.completenessProof.status = 'CONFIRMED_INCOMPLETE';
  else if (state === 'N2_UNCERTAIN' && report.completenessProof.status === 'VERIFIED_COMPLETE') report.completenessProof.status = 'UNVERIFIED';
  report.completeBookStatus = report.completenessProof.status;
  report.completeBook = report.completeBookStatus === 'VERIFIED_COMPLETE';
  if (report.reviewScope) report.reviewScope.wholeBookProven = report.completeBook;
  report.stateReasons = stateReasons(state, anomalies);
  report.summary = { ...report.summary, state, completeBook: report.completeBook, completeBookStatus: report.completeBookStatus, anomalies: anomalies.length, unexplained: anomalies.filter(item => item.status === 'unexplained' || item.status === 'undetermined').length, adjudicated: report.adjudications.filter(item => item.status === 'ok' || item.status === 'cached').length, adjudicationInvalid: report.adjudications.filter(item => item.status === 'invalid').length, tokens: { model: report.tokenUsage.model, calls: report.tokenUsage.calls, inputTokens: report.tokenUsage.inputTokens, outputTokens: report.tokenUsage.outputTokens, estimated: report.tokenUsage.tokensEstimated, exceeded: report.tokenUsage.budgetExceeded, ...(report.tokenUsage.usageAvailable !== undefined ? { usageAvailable: report.tokenUsage.usageAvailable } : {}), ...(report.tokenUsage.modelRoute ? { modelRoute: report.tokenUsage.modelRoute } : {}), ...(report.tokenUsage.usageScope ? { usageScope: report.tokenUsage.usageScope } : {}), ...(report.tokenUsage.usageSource ? { usageSource: report.tokenUsage.usageSource } : {}), ...(report.tokenUsage.usageNote ? { note: report.tokenUsage.usageNote } : {}) } };
}

function stateReasons(state: IntegrityReport['state'], anomalies: readonly IntegrityAnomaly[]): IntegrityReport['stateReasons'] {
  const base = state === 'N0_NORMAL' ? '未发现明显异常；这不等同于完整性已被证明' : state === 'N1_WARNING' ? '仅有轻微格式/结构提示，不影响正常阅读' : state === 'N2_UNCERTAIN' ? '存在无法定性的结构异常，保留待确认' : state === 'N3_CONFIRMED_PARTIAL' ? '存在直接证据确认的内容缺陷' : '文件无法作为正常小说使用';
  const reasons: IntegrityReport['stateReasons'] = [{ state, anomalyIds: [], note: base }];
  for (const severity of ['confirmed', 'suspected', 'warning', 'info'] as const) {
    const ids = anomalies.filter(item => item.severity === severity).map(item => item.id);
    if (ids.length) reasons.push({ state: severity === 'confirmed' ? 'N3_CONFIRMED_PARTIAL' : severity === 'suspected' ? 'N2_UNCERTAIN' : 'N1_WARNING', anomalyIds: ids.slice(0, 40), note: `${severity} 异常 ${ids.length} 条` });
  }
  return reasons;
}

export function buildAdjudication(args: {
  cluster: readonly IntegrityAnomaly[];
  payload: AdjudicationPayload;
  validation: ValidationFacts;
  model: string;
  modelIdentity?: string;
  status: IntegrityAdjudication['status'];
  inputTokens: number;
  outputTokens: number;
  estimated: boolean;
  cached: boolean;
  usageSource?: IntegrityAdjudication['usageSource'];
  usageScope?: IntegrityAdjudication['usageScope'];
  usageAvailable?: boolean;
}): IntegrityAdjudication {
  const { cluster, payload, validation } = args;
  const hypotheses: AdjudicationHypothesis[] = payload.hypotheses.map(item => ({
    type: item.type,
    ...(item.confidence !== undefined ? { confidence: item.confidence } : {}),
    supportingEvidenceIds: item.supportingEvidence,
    counterEvidenceIds: item.counterEvidence,
  }));
  return {
    caseId: payload.caseId || `case-${cluster[0]!.id}`,
    anomalyIds: cluster.map(item => item.id),
    clusterKey: cluster[0]!.clusterKey,
    model: args.model,
    ...(args.modelIdentity ? { modelIdentity: args.modelIdentity } : {}),
    promptVersion: ADJUDICATION_PROMPT_VERSION,
    schemaVersion: ADJUDICATION_SCHEMA_VERSION,
    status: args.status,
    decision: payload.decision,
    hypotheses,
    unresolvedQuestions: payload.unresolvedQuestions,
    recommendedAction: payload.recommendedAction,
    requiresExternalEvidence: payload.requiresExternalEvidence,
    citedEvidenceIds: [...new Set(hypotheses.flatMap(item => [...item.supportingEvidenceIds, ...item.counterEvidenceIds]))],
    ...(payload.relatedUnitIds ? { relatedUnitIds: payload.relatedUnitIds } : {}),
    ...(payload.expectedGapNumbers ? { expectedGapNumbers: payload.expectedGapNumbers } : {}),
    ...(payload.contextWindowIds ? { contextWindowIds: payload.contextWindowIds } : {}),
    validation,
    inputTokens: args.inputTokens,
    outputTokens: args.outputTokens,
    tokensEstimated: args.estimated,
    cached: args.cached,
    ...(args.usageSource ? { usageSource: args.usageSource } : {}),
    ...(args.usageScope ? { usageScope: args.usageScope } : {}),
    ...(args.usageAvailable !== undefined ? { usageAvailable: args.usageAvailable } : {}),
  };
}
