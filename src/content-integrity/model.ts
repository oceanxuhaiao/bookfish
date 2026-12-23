/**
 * Unified content-integrity model shared by every acquisition route.
 *
 * The model deliberately separates four things that earlier modules mixed:
 *   importability (can the bytes be kept)  - owned by acquisition/stream-import
 *   readability   (is there prose)          - owned by quality.ts + N4 here
 *   completeness  (evidence about missing/duplicate/truncated content)
 *   proof         (what the source actually promised and what was verified)
 *
 * A NORMAL state is not a mathematical proof of completeness. The report keeps
 * `coverage` and `completenessProof` separate so callers never turn "no anomaly
 * found" into `completeBook: true`.
 */

export const CONTENT_INTEGRITY_RULES_VERSION = 'uci-r1.2';

export type IntegrityState = 'N0_NORMAL' | 'N1_WARNING' | 'N2_UNCERTAIN' | 'N3_CONFIRMED_PARTIAL' | 'N4_UNUSABLE';

export const INTEGRITY_STATES: readonly IntegrityState[] = ['N0_NORMAL', 'N1_WARNING', 'N2_UNCERTAIN', 'N3_CONFIRMED_PARTIAL', 'N4_UNUSABLE'];

/** N0–N3 are allowed on the shelf; only N4 refuses to become a normal book. */
export const IMPORTABLE_STATES: readonly IntegrityState[] = ['N0_NORMAL', 'N1_WARNING', 'N2_UNCERTAIN', 'N3_CONFIRMED_PARTIAL'];
export const isImportableState = (state: IntegrityState): boolean => IMPORTABLE_STATES.includes(state);

/**
 * Whole-book proof is a three-state fact, never a boolean that conflates
 * "confirmed incomplete" with "not verified". Only VERIFIED_COMPLETE may be
 * presented as 全本; UNVERIFIED is the absence of evidence, not a defect.
 */
export type CompleteBookStatus = 'VERIFIED_COMPLETE' | 'CONFIRMED_INCOMPLETE' | 'UNVERIFIED';
export const COMPLETE_BOOK_STATUSES: readonly CompleteBookStatus[] = ['VERIFIED_COMPLETE', 'CONFIRMED_INCOMPLETE', 'UNVERIFIED'];
export const isCompleteBookStatus = (value: unknown): value is CompleteBookStatus => typeof value === 'string' && (COMPLETE_BOOK_STATUSES as readonly string[]).includes(value);
export const completeBookIsVerified = (status: CompleteBookStatus | undefined): boolean => status === 'VERIFIED_COMPLETE';

/** One collected proof item; every item names where it came from and when. */
export type CompletenessEvidenceType = 'catalog' | 'body_coverage' | 'version' | 'external' | 'source_declaration' | 'partial';
export interface CompletenessEvidence {
  type: CompletenessEvidenceType;
  /** Stable source label (host, provider id or local artifact), never an ephemeral URL. */
  source: string;
  /** ISO timestamp of collection. */
  at?: string;
  /** Whether the comparison actually matched. */
  matched: boolean;
  /** Bounded human-readable detail; never a body quote. */
  detail?: string;
  /** What the evidence covers: independent second source, same-source tail recheck, caller data, etc. */
  scope?: string;
  /** Bounded chapter-level provenance for independent evidence; never full body text. */
  samples?: Array<{ chapterNumber?: number; title?: string; textHash?: string }>;
  /** SHA-256 of the compared catalog/fingerprint/segment when available. */
  hash?: string;
}

/** Structured record of a failed integrity run; never silently replaced by N0. */
export type IntegrityFailureStage = 'verify_direct' | 'verify_unusable' | 'verify_chapter' | 'verify_finalized' | 'verify_engine' | 'report_write' | 'unknown';
export interface IntegrityUnavailable {
  available: false;
  stage: IntegrityFailureStage;
  /** Dimensions that completed before the failure. */
  completed: string[];
  /** Dimensions that were not verified because of the failure. */
  missing: string[];
  retryable: boolean;
  reviewable: true;
  message: string;
  at: string;
}

export type SourceKind = 'direct_txt' | 'html_source' | 'web_catalog' | 'chapter_batch' | 'segmented_txt' | 'manual_import' | 'novel_engine' | 'catalog_replay';

export interface ContentSource {
  kind: SourceKind;
  /** Stable label, e.g. host or source id; never an ephemeral signed URL. */
  id: string;
  sourceUrl?: string;
  finalUrl?: string;
  fetchedAt?: string;
  filename?: string;
  declaredTitle?: string;
  declaredAuthor?: string;
  /** Source-declared chapter count/ranges; evidence, not truth. */
  declaredChapters?: number;
  declaredRanges?: Array<{ start: number; end: number }>;
}

export interface ContentDocument {
  /** SHA-256 of the retained original bytes. */
  sha256: string;
  bytes: number;
  encoding?: string;
  /** Characters after decoding/normalization; absent when derived from a catalog only. */
  decodedChars?: number;
  /** UTF-16 code units, the unit used by all ContentUnit/evidence offsets. */
  offsetChars?: number;
  /** Offset unit is explicit so code points and UTF-16 units are never mixed silently. */
  offsetUnit?: 'utf16' | 'codepoint';
  replacementChars?: number;
  truncatedTail?: boolean;
  /** Retained original reference; never modified by verification. */
  filePath?: string;
}

export type UnitSectionType = 'chapter' | 'prologue' | 'extra' | 'announcement' | 'unknown';
export type UnitIdentityStatus = 'CONFIRMED' | 'PROVISIONAL' | 'AMBIGUOUS' | 'UNRESOLVED';

export interface ContentUnit {
  id: string;
  /** 0-based position in the original reading order. */
  sourceOrdinal: number;
  rawTitle?: string;
  chapterNumber?: number;
  unit?: string;
  volumeId?: string;
  volumeResolution?: 'EXPLICIT' | 'INFERRED' | 'UNRESOLVED';
  /** Whether the volume came from its own heading or an inline prefix. */
  volumeOrigin?: 'heading' | 'inline';
  sectionType: UnitSectionType;
  identityStatus: UnitIdentityStatus;
  /** Original-text offsets; absent for catalog-only units. */
  startOffset?: number;
  endOffset?: number;
  chars?: number;
  /** SHA-256 of the body as retained (line content, no headings). */
  textHash?: string;
  /** SHA-256 after NFKC + whitespace/punctuation removal; used for cross-version comparison. */
  normalizedHash?: string;
  /** Non-fatal parser notes, e.g. an inner heading number that disagrees. */
  warnings?: string[];
}

export type EvidenceType = 'title' | 'body_hash' | 'snippet' | 'offset' | 'catalog_entry' | 'sequence' | 'quality' | 'external' | 'identity';
export type EvidenceStrength = 'direct' | 'structural' | 'weak';

export interface ContentEvidence {
  id: string;
  type: EvidenceType;
  strength: EvidenceStrength;
  /** Short, bounded description or quote; never a full chapter. */
  value: string;
  unitId?: string;
  hash?: string;
}

export type AnomalyType =
  | 'duplicate_chapter_number'
  | 'duplicate_chapter_title'
  | 'duplicate_body'
  | 'missing_chapter_number'
  | 'order_regression'
  | 'start_unknown'
  | 'empty_body'
  | 'short_chapter'
  | 'truncated_tail'
  | 'page_marker'
  | 'advertisement'
  | 'announcement'
  | 'volume_reset'
  | 'volume_name_conflict'
  | 'mixed_edition_suspected'
  | 'identity_mismatch'
  | 'unparseable_heading'
  | 'heading_number_mismatch'
  | 'no_chapter_headings'
  | 'catalog_partial'
  | 'catalog_conflict'
  | 'catalog_gap'
  | 'foreign_content'
  | 'unusable_source'
  | 'encoding_damage'
  | 'external_crosscheck_mismatch';

export type AnomalyStatus = 'unexplained' | 'explained' | 'undetermined';
export type AnomalySeverity = 'info' | 'warning' | 'suspected' | 'confirmed';

export interface IntegrityAnomaly {
  id: string;
  type: AnomalyType;
  severity: AnomalySeverity;
  unitIds: string[];
  evidenceIds: string[];
  /** Deterministic description; always present. */
  detail: string;
  status: AnomalyStatus;
  needsAdjudication: boolean;
  clusterKey: string;
  /** Missing numbers this anomaly actually expects (e.g. 101), not a whole range. */
  expectedGapNumbers?: number[];
  /** Adjacent units supplied as bounded review context. */
  contextWindowIds?: string[];
  /** Filled by adjudication/validation, bounded. */
  adjudicationId?: string;
}

export interface AdjudicationHypothesis {
  type: string;
  confidence?: number;
  supportingEvidenceIds: string[];
  counterEvidenceIds: string[];
}

export type AdjudicationDecision =
  | 'likely_volume_reset'
  | 'likely_merged_chapter'
  | 'likely_split_chapter'
  | 'likely_announcement'
  | 'likely_extra'
  | 'true_duplicate_suspected'
  | 'missing_chapter_suspected'
  | 'layout_anomaly'
  | 'undetermined';

export type RecommendedAction =
  | 'preserve_both'
  | 'preserve_and_flag_partial'
  | 'preserve_and_review'
  | 'no_action'
  | 'undetermined';

export interface IntegrityAdjudication {
  caseId: string;
  anomalyIds: string[];
  clusterKey: string;
  model: string;
  modelIdentity?: string;
  promptVersion: string;
  schemaVersion: string;
  status: 'ok' | 'invalid' | 'unavailable' | 'budget_exhausted' | 'cached';
  decision: AdjudicationDecision;
  hypotheses: AdjudicationHypothesis[];
  unresolvedQuestions: string[];
  recommendedAction: RecommendedAction;
  requiresExternalEvidence: boolean;
  citedEvidenceIds: string[];
  /** Echoes of the bounded context that was actually offered to the model. */
  relatedUnitIds?: string[];
  expectedGapNumbers?: number[];
  contextWindowIds?: string[];
  validation: {
    schema: boolean;
    evidenceIds: boolean;
    offsets: boolean;
    scope: boolean;
    actions: boolean;
    problems: string[];
  };
  inputTokens: number;
  outputTokens: number;
  tokensEstimated: boolean;
  cached: boolean;
  /** Main-session usage is not exposed by the host; zero must not be read as measured. */
  usageSource?: 'estimated' | 'host_reported' | 'unavailable';
  usageScope?: 'BOOKFISH_VISIBLE_REQUEST_RESPONSE' | 'HOST_TOTAL' | 'UNKNOWN';
  usageAvailable?: boolean;
}

export interface IntegrityCheckCoverage {
  decodedText: boolean;
  chapterHeadings: boolean;
  chapterNumbers: boolean;
  chapterOrder: boolean;
  bodyHashes: boolean;
  duplicateNumbers: boolean;
  missingNumbers: boolean;
  truncation: boolean;
  advertisements: boolean;
  identity: boolean;
  catalogSequence: boolean;
  catalogBodies: boolean;
  externalSegments: boolean;
}

export interface IntegrityCoverage {
  checks: IntegrityCheckCoverage;
  /** Evidence that is absent by construction (e.g. no catalog for a direct TXT). */
  missingEvidence: string[];
  /** True only when coverage is sufficient to describe the run as a whole-work check. */
  wholeWorkScanned: boolean;
  /** Full scan counts, independent of how many detail units the report retains. */
  unitsScanned?: number;
  unitsRetained?: number;
  anomaliesDetected?: number;
  anomaliesRetained?: number;
  reportTruncated?: boolean;
  /** False when reading stopped early or an internal limit prevented full statistics. */
  scanComplete?: boolean;
}

export interface CompletenessProof {
  sourceDeclaredComplete: boolean;
  catalogVerified: boolean;
  bodyCoverageVerified: boolean;
  versionConsistent: boolean;
  externalCrossCheck: boolean;
  /** External evidence covers every verified catalog entry exactly once. */
  externalCoverageVerified?: boolean;
  /** The external catalog fingerprint matched the primary catalog. */
  catalogFingerprintVerified?: boolean;
  /** The declared total matched the verified entry count. */
  declaredTotalVerified?: boolean;
  /** No confirmed or suspected conflict remains unexplained. */
  noUnexplainedConflicts?: boolean;
  /** Derived from the four proof conditions plus direct incomplete evidence. */
  status: CompleteBookStatus;
  /** Evidence that was actually collected, with source/time/match/hash. */
  evidence?: CompletenessEvidence[];
  /** Conditions that are not proven yet; absence is not evidence of a defect. */
  missingEvidence?: string[];
}

export interface IntegrityTokenUsage {
  model: string | null;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  tokensEstimated: boolean;
  budgetNormal: number;
  budgetHard: number;
  budgetExceeded: boolean;
  cacheHits: number;
  clusters: number;
  anomaliesConsidered: number;
  anomaliesAdjudicated: number;
  unavailableReason?: string;
  /** Tokens reserved before a call but not yet settled. */
  budgetReserved?: number;
  /** Budget ledger actually used for this source version, when persisted. */
  budgetLedgerPath?: string;
  budgetPersisted?: boolean;
  /** Host-first: false because cognition exposes no hard cap; calls are still made. */
  hardCapEnforced?: boolean;
  budgetMode?: 'soft' | 'hard';
  softBudgetExceeded?: boolean;
  usageSource?: 'estimated' | 'host_reported' | 'unavailable';
  usageScope?: 'BOOKFISH_VISIBLE_REQUEST_RESPONSE' | 'HOST_TOTAL' | 'UNKNOWN';
  modelRoute?: string;
  /** Actual model identity is unknown when the host does not report it. */
  modelIdentity?: string;
  /** False when the route exposes no token counts; numeric fields are placeholders, not measurements. */
  usageAvailable?: boolean;
  usageNote?: string;
  /** BookFish-visible review activity; not model-generation counts. */
  reviewActivity?: IntegrityReviewActivity;
  reviewQueueCapacity?: IntegrityReviewQueueCapacity;
}

export interface IntegrityReviewActivity {
  reviewEventsDispatched: number;
  reviewToolReads: number;
  reviewToolSubmissions: number;
  reviewCasesSubmitted: number;
  reviewCasesApplied: number;
  invalidSubmissions: number;
  retryAttempts: number;
  duplicateSubmissions: number;
  dispatchFailures: number;
  updatedAt?: string;
}

export interface IntegrityReviewQueueCapacity {
  active: number;
  limit: number;
  exceeded: boolean;
  at: string;
}

export interface IntegrityStateReason {
  state: IntegrityState;
  anomalyIds: string[];
  note: string;
}

export interface IntegrityReport {
  id: string;
  version: 1;
  rulesVersion: string;
  createdAt: string;
  state: IntegrityState;
  stateReasons: IntegrityStateReason[];
  source: ContentSource;
  document: ContentDocument;
  units: ContentUnit[];
  evidence: ContentEvidence[];
  anomalies: IntegrityAnomaly[];
  adjudications: IntegrityAdjudication[];
  coverage: IntegrityCoverage;
  /** The actual artifact examined; a full supplied file need not be the full work. */
  reviewScope?: { kind: 'supplied_document' | 'catalog_only' | 'chapter_bodies' | 'unusable_source'; contentSha256: string; scannedUnits: number; scanComplete: boolean; wholeBookProven: boolean };
  completenessProof: CompletenessProof;
  /** True only when completenessProof.status is VERIFIED_COMPLETE. */
  completeBook: boolean;
  completeBookStatus: CompleteBookStatus;
  tokenUsage: IntegrityTokenUsage;
  /** Bounded counts used by task records/UI without loading the full report. */
  summary: IntegritySummary;
}

export interface IntegritySummary {
  reportId: string;
  state: IntegrityState;
  rulesVersion: string;
  createdAt: string;
  units: number;
  anomalies: number;
  anomalyTypes: Partial<Record<AnomalyType, number>>;
  adjudicated: number;
  adjudicationInvalid: number;
  unexplained: number;
  /** True only for VERIFIED_COMPLETE; CONFIRMED_INCOMPLETE and UNVERIFIED are false. */
  completeBook: boolean;
  completeBookStatus: CompleteBookStatus;
  tokens: { model: string | null; calls: number; inputTokens: number; outputTokens: number; estimated: boolean; exceeded: boolean; usageAvailable?: boolean; modelRoute?: string; usageScope?: string; usageSource?: string; note?: string };
  wholeWorkScanned: boolean;
  unitsScanned?: number;
  reportTruncated?: boolean;
  /** Real persisted review-queue counts; absent means no queue row was recorded. */
  reviewPending?: number;
  reviewApplied?: number;
  reviewManual?: number;
  reviewTotal?: number;
  reviewStatus?: string;
  reviewUpdatedAt?: string;
}

/**
 * Compact, bounded projection of an integrity report for list/snapshot surfaces.
 *
 * The full report retains units, anomalies, evidence and adjudications (~hundreds
 * of KB). Regular panel snapshots and model book lists only need the summary,
 * proof/coverage counts and source metadata; the full report is fetched on demand
 * via the dedicated per-book detail method.
 */
export interface IntegrityReportDigest {
  state: IntegrityState;
  completeBook: boolean;
  completeBookStatus: CompleteBookStatus;
  rulesVersion: string;
  createdAt: string;
  summary?: IntegritySummary;
  completenessProof?: Pick<CompletenessProof,
    'sourceDeclaredComplete' | 'catalogVerified' | 'bodyCoverageVerified' | 'versionConsistent'
    | 'externalCrossCheck' | 'externalCoverageVerified' | 'catalogFingerprintVerified'
    | 'declaredTotalVerified' | 'noUnexplainedConflicts' | 'status' | 'missingEvidence'>;
  coverage?: Pick<IntegrityCoverage,
    'wholeWorkScanned' | 'unitsScanned' | 'unitsRetained' | 'anomaliesDetected'
    | 'anomaliesRetained' | 'reportTruncated' | 'scanComplete'>;
  source?: Pick<ContentSource, 'kind' | 'id' | 'sourceUrl' | 'declaredTitle' | 'declaredAuthor'>;
  anomalyCount: number;
  identityConflict: boolean;
}

const digestCache = new WeakMap<IntegrityReport, IntegrityReportDigest>();

export function digestIntegrityReport(report: IntegrityReport): IntegrityReportDigest {
  const cached = digestCache.get(report);
  if (cached) return cached;
  const proof = report.completenessProof;
  const coverage = report.coverage;
  const source = report.source;
  const digest: IntegrityReportDigest = {
    state: report.state,
    completeBook: report.completeBook,
    completeBookStatus: report.completeBookStatus,
    rulesVersion: report.rulesVersion,
    createdAt: report.createdAt,
    ...(report.summary ? { summary: report.summary } : {}),
    ...(proof ? { completenessProof: {
      sourceDeclaredComplete: proof.sourceDeclaredComplete,
      catalogVerified: proof.catalogVerified,
      bodyCoverageVerified: proof.bodyCoverageVerified,
      versionConsistent: proof.versionConsistent,
      externalCrossCheck: proof.externalCrossCheck,
      ...(proof.externalCoverageVerified !== undefined ? { externalCoverageVerified: proof.externalCoverageVerified } : {}),
      ...(proof.catalogFingerprintVerified !== undefined ? { catalogFingerprintVerified: proof.catalogFingerprintVerified } : {}),
      ...(proof.declaredTotalVerified !== undefined ? { declaredTotalVerified: proof.declaredTotalVerified } : {}),
      ...(proof.noUnexplainedConflicts !== undefined ? { noUnexplainedConflicts: proof.noUnexplainedConflicts } : {}),
      status: proof.status,
      ...(proof.missingEvidence ? { missingEvidence: [...proof.missingEvidence] } : {}),
    } } : {}),
    ...(coverage ? { coverage: {
      wholeWorkScanned: coverage.wholeWorkScanned,
      ...(coverage.unitsScanned !== undefined ? { unitsScanned: coverage.unitsScanned } : {}),
      ...(coverage.unitsRetained !== undefined ? { unitsRetained: coverage.unitsRetained } : {}),
      ...(coverage.anomaliesDetected !== undefined ? { anomaliesDetected: coverage.anomaliesDetected } : {}),
      ...(coverage.anomaliesRetained !== undefined ? { anomaliesRetained: coverage.anomaliesRetained } : {}),
      ...(coverage.reportTruncated !== undefined ? { reportTruncated: coverage.reportTruncated } : {}),
      ...(coverage.scanComplete !== undefined ? { scanComplete: coverage.scanComplete } : {}),
    } } : {}),
    ...(source ? { source: {
      kind: source.kind, id: source.id,
      ...(source.sourceUrl ? { sourceUrl: source.sourceUrl } : {}),
      ...(source.declaredTitle ? { declaredTitle: source.declaredTitle } : {}),
      ...(source.declaredAuthor ? { declaredAuthor: source.declaredAuthor } : {}),
    } } : {}),
    anomalyCount: Array.isArray(report.anomalies) ? report.anomalies.length : 0,
    identityConflict: Array.isArray(report.anomalies) && report.anomalies.some(item => item.type === 'identity_mismatch'),
  };
  digestCache.set(report, digest);
  return digest;
}

export function emptyTokenUsage(model: string | null, budgetNormal: number, budgetHard: number): IntegrityTokenUsage {
  return { model, calls: 0, inputTokens: 0, outputTokens: 0, tokensEstimated: false, budgetNormal, budgetHard, budgetExceeded: false, cacheHits: 0, clusters: 0, anomaliesConsidered: 0, anomaliesAdjudicated: 0 };
}

/**
 * Main-session route: the host owns context, model and budget. Token counts are
 * not observable, so they are marked unavailable instead of being reported as
 * measured zero. BookFish-visible review activity is tracked separately.
 */
export function mainSessionTokenUsage(report: IntegrityReport): IntegrityTokenUsage {
  return {
    ...report.tokenUsage, model: 'host.main_session', calls: 0, inputTokens: 0, outputTokens: 0,
    tokensEstimated: false, budgetNormal: 10000, budgetHard: 30000, budgetExceeded: false,
    cacheHits: 0, clusters: 0,
    anomaliesConsidered: report.anomalies.filter(item => item.needsAdjudication && !item.adjudicationId).length,
    anomaliesAdjudicated: report.adjudications.filter(item => item.status === 'ok' || item.status === 'cached').length,
    usageSource: 'unavailable', usageScope: 'UNKNOWN',
    modelRoute: 'host.main_session', modelIdentity: 'UNKNOWN', hardCapEnforced: false,
    budgetMode: 'soft', softBudgetExceeded: false, usageAvailable: false,
    usageNote: 'main_session_usage_not_exposed',
  };
}

export function summarize(report: IntegrityReport): IntegritySummary {
  const anomalyTypes: Partial<Record<AnomalyType, number>> = {};
  for (const anomaly of report.anomalies) anomalyTypes[anomaly.type] = (anomalyTypes[anomaly.type] ?? 0) + 1;
  return {
    reportId: report.id,
    state: report.state,
    rulesVersion: report.rulesVersion,
    createdAt: report.createdAt,
    units: report.coverage.unitsScanned ?? report.units.length,
    anomalies: report.anomalies.length,
    anomalyTypes,
    adjudicated: report.adjudications.filter(item => item.status === 'ok' || item.status === 'cached').length,
    adjudicationInvalid: report.adjudications.filter(item => item.status === 'invalid').length,
    unexplained: report.anomalies.filter(item => item.status === 'unexplained' || item.status === 'undetermined').length,
    completeBook: completeBookIsVerified(report.completeBookStatus),
    completeBookStatus: report.completeBookStatus,
    tokens: { model: report.tokenUsage.model, calls: report.tokenUsage.calls, inputTokens: report.tokenUsage.inputTokens, outputTokens: report.tokenUsage.outputTokens, estimated: report.tokenUsage.tokensEstimated, exceeded: report.tokenUsage.budgetExceeded, ...(report.tokenUsage.usageAvailable !== undefined ? { usageAvailable: report.tokenUsage.usageAvailable } : {}), ...(report.tokenUsage.modelRoute ? { modelRoute: report.tokenUsage.modelRoute } : {}), ...(report.tokenUsage.usageScope ? { usageScope: report.tokenUsage.usageScope } : {}), ...(report.tokenUsage.usageSource ? { usageSource: report.tokenUsage.usageSource } : {}), ...(report.tokenUsage.usageNote ? { note: report.tokenUsage.usageNote } : {}) },
    wholeWorkScanned: report.coverage.wholeWorkScanned,
    unitsScanned: report.coverage.unitsScanned ?? report.units.length,
    reportTruncated: report.coverage.reportTruncated === true,
  };
}
