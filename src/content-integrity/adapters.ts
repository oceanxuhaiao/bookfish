/**
 * Route adapters: each acquisition route contributes the evidence it actually
 * has. Missing evidence is recorded, never invented.
 */
import type { CatalogPlan } from '../content-processing/types.ts';
import { analyzeCatalogOnly, analyzeUnits, analyzeUnusable, scanDirectFile, scanDirectText, type CatalogCoverageFacts, type DirectScanResult, type TextScanOptions, type UnitSnippet } from './engine.ts';
import { recomputeState } from './verify.ts';
import type { ContentSource, ContentUnit, IntegrityReport } from './model.ts';

export interface DirectTextInput {
  /** Small texts may pass the decoded string; large ones pass the canonical file. */
  text?: string;
  file?: string;
  sha256: string;
  bytes: number;
  encoding?: string;
  chars?: number;
  replacements?: number;
  truncatedTail?: boolean;
  source: ContentSource;
  wanted?: { title?: string; author?: string };
  declared?: { title?: string; author?: string };
  catalog?: CatalogCoverageFacts;
  versionConsistent?: boolean;
  external?: import('./engine.ts').ExternalCheck;
  snippets?: Map<string, UnitSnippet>;
  /** Direct source observations, never a legacy gate verdict. */
  observations?: Array<{ type: 'missing_chapter_number' | 'empty_body' | 'duplicate_body' | 'page_marker' | 'truncated_tail' | 'catalog_partial'; detail: string; confirmed: boolean; chapterNumber?: number }>;
}

export function verifyDirectText(input: DirectTextInput): DirectScanResult {
  const options: TextScanOptions = {
    source: input.source,
    document: { sha256: input.sha256, bytes: input.bytes, ...(input.encoding ? { encoding: input.encoding } : {}), ...(input.chars !== undefined ? { decodedChars: input.chars } : {}), ...(input.replacements !== undefined ? { replacementChars: input.replacements } : {}), ...(input.truncatedTail !== undefined ? { truncatedTail: input.truncatedTail } : {}) },
    ...(input.wanted ? { wanted: input.wanted } : {}),
    ...(input.declared ? { declared: input.declared } : {}),
    ...(input.catalog ? { catalog: input.catalog } : {}),
    ...(input.versionConsistent !== undefined ? { versionConsistent: input.versionConsistent } : {}),
    ...(input.external ? { external: input.external } : {}),
  };
  const scan = input.file ? scanDirectFile(input.file, options) : scanDirectText(input.text ?? '', options);
  if (input.snippets) for (const [id, snippet] of input.snippets) if (!scan.snippets.has(id)) scan.snippets.set(id, { ...snippet, pageMarker: false, adLines: 0 });
  for (const observation of input.observations ?? []) {
    const evidenceId = `ev${scan.report.evidence.length + 1}`;
    scan.report.evidence.push({ id: evidenceId, type: 'quality', strength: observation.confirmed ? 'direct' : 'structural', value: observation.detail.slice(0, 240) });
    scan.report.anomalies.push({ id: `an${scan.report.anomalies.length + 1}`, type: observation.type, severity: observation.confirmed ? 'confirmed' : 'suspected', unitIds: scan.report.units.filter(unit => observation.chapterNumber !== undefined && unit.chapterNumber === observation.chapterNumber).map(unit => unit.id), evidenceIds: [evidenceId], detail: observation.detail.slice(0, 400), status: 'unexplained', needsAdjudication: !observation.confirmed, clusterKey: `source:${observation.type}` });
  }
  scan.report.coverage.anomaliesDetected = scan.report.anomalies.length;
  scan.report.coverage.anomaliesRetained = scan.report.anomalies.length;
  recomputeState(scan.report);
  return scan;
}

export interface UnusableInput {
  source: ContentSource;
  sha256: string;
  bytes: number;
  reason: string;
  encoding?: string;
  chars?: number;
}

export function verifyUnusableSource(input: UnusableInput): IntegrityReport {
  const options: TextScanOptions = {
    source: input.source,
    document: { sha256: input.sha256, bytes: input.bytes, ...(input.encoding ? { encoding: input.encoding } : {}), ...(input.chars !== undefined ? { decodedChars: input.chars } : {}) },
  };
  return analyzeUnusable(options, input.reason);
}

export function catalogFactsFromPlan(plan: CatalogPlan): CatalogCoverageFacts {
  return {
    present: true,
    partial: plan.partial === true,
    ambiguous: plan.summary.ambiguousNumbers,
    mixedEdition: plan.summary.mixedEditionSuspected === true || plan.identity?.mixedEditionSuspected === true,
    missingNumbers: plan.summary.missingNumbers ?? plan.sequence?.missingNumbers.length ?? plan.summary.gaps,
    orderRegressions: plan.summary.orderRegressions ?? plan.sequence?.orderRegressions.length ?? 0,
    startUnknown: plan.summary.startUnknownVolumes ?? plan.sequence?.startUnknownVolumes.length ?? 0,
    conflicts: plan.summary.conflictGroups ?? plan.conflictGroups?.length ?? 0,
    quarantined: plan.summary.quarantinedRecords ?? plan.quarantined?.length ?? 0,
    ...(plan.summary.declaredChapters !== undefined ? { declaredChapters: plan.summary.declaredChapters } : {}),
    entries: plan.entries.length,
    ...(plan.entries.length ? {} : {}),
  };
}

export function unitsFromPlan(plan: CatalogPlan): ContentUnit[] {
  return plan.entries.map((entry, index) => ({
    id: `u${index + 1}`,
    sourceOrdinal: index + 1,
    ...(entry.title ? { rawTitle: entry.title } : {}),
    ...(entry.chapterNumber !== undefined ? { chapterNumber: entry.chapterNumber } : {}),
    ...(entry.volumeId ? { volumeId: entry.volumeId } : {}),
    sectionType: entry.sectionType === 'prologue' || entry.sectionType === 'extra' ? entry.sectionType : 'chapter',
    identityStatus: entry.identityStatus === 'PROVISIONAL' ? 'PROVISIONAL' : 'CONFIRMED',
    ...(entry.identityStatus === 'CONFIRMED' ? {} : {}),
  }));
}

export interface ChapterEvidenceInput {
  plan: CatalogPlan;
  source: ContentSource;
  /** Verified body samples (hash only) if the route fetched any. */
  bodySamples?: Array<{ catalogEntryId?: string; ordinal?: number; chapterNumber?: number; volumeId?: string; textHash?: string; chars?: number }>;
  sha256?: string;
  bytes?: number;
}

/** Catalog + verified chapter bodies. The catalog is the only order source. */
export function verifyChapterCatalog(input: ChapterEvidenceInput): IntegrityReport {
  const units = unitsFromPlan(input.plan);
  const facts: CatalogCoverageFacts = {
    ...catalogFactsFromPlan(input.plan),
    catalogEntries: units.map(unit => ({ id: unit.id, ...(unit.chapterNumber !== undefined ? { chapterNumber: unit.chapterNumber } : {}), ...(unit.volumeId ? { volumeId: unit.volumeId } : {}), ...(unit.rawTitle ? { title: unit.rawTitle } : {}), sectionType: unit.sectionType, identityStatus: unit.identityStatus })),
    ...(input.bodySamples?.length ? { bodySamples: input.bodySamples } : {}),
  };
  const options: TextScanOptions = {
    source: input.source,
    document: { sha256: input.sha256 ?? 'no-original', bytes: input.bytes ?? 0 },
    catalog: facts,
  };
  return analyzeCatalogOnly(options, facts, units);
}

/** Novel-engine completeness verdict mapped to the unified state, without re-reading the book. */
export interface EngineVerdictInput {
  source: ContentSource;
  sha256: string;
  bytes: number;
  catalogChapters: number;
  downloadedChapters: number;
  complete: boolean;
  issues: ReadonlyArray<{ code: string; message: string; chapter?: number }>;
  warnings: ReadonlyArray<{ code: string; message: string; chapter?: number }>;
}

export function verifyEngineVerdict(input: EngineVerdictInput): IntegrityReport {
  const directory = `engine:${input.source.id}`;
  const facts: CatalogCoverageFacts = {
    present: true,
    partial: !input.complete,
    ambiguous: false,
    mixedEdition: input.issues.some(item => item.code === 'catalog_duplicate_title'),
    missingNumbers: input.issues.filter(item => item.code === 'missing_chapter').length,
    orderRegressions: input.issues.filter(item => item.code === 'catalog_number_regression' || item.code === 'catalog_number_order_mismatch').length,
    startUnknown: 0,
    conflicts: input.issues.filter(item => item.code === 'catalog_duplicate_number').length,
    quarantined: input.warnings.length,
    declaredChapters: input.catalogChapters,
    entries: input.downloadedChapters,
  };
  void directory;
  const options: TextScanOptions = { source: input.source, document: { sha256: input.sha256, bytes: input.bytes }, catalog: facts };
  const report = analyzeCatalogOnly(options, facts, []);
  // Engine-rejected content is confirmed-partial by its own gate, not merely suspect.
  for (const crash of input.issues) {
    if (crash.code === 'missing_chapter' || crash.code === 'empty_chapter' || crash.code === 'duplicate_chapter_body' || crash.code === 'missing_page_marker' || crash.code === 'truncated_chapter_tail') {
      report.anomalies.push({ id: `an${report.anomalies.length + 1}`, type: crash.code === 'missing_chapter' ? 'missing_chapter_number' : crash.code === 'duplicate_chapter_body' ? 'duplicate_body' : crash.code === 'missing_page_marker' ? 'page_marker' : 'truncated_tail', severity: 'confirmed', unitIds: [], evidenceIds: [], detail: `${crash.code}: ${crash.message.slice(0, 200)}`, status: 'unexplained', needsAdjudication: false, clusterKey: `engine:${crash.code}` });
    }
  }
  recomputeState(report);
  return report;
}


export interface FinalizedBookInput {
  source: ContentSource;
  sha256: string;
  bytes: number;
  chapters: Array<{ ordinal: number; chapterNumber: number; volumeId?: string; title: string; textHash: string; chars: number }>;
  declaredChapters?: number;
  /** A deliberately partial artifact is not a complete book. */
  partial?: boolean;
  /** Caller verified the catalog/version fingerprint stayed stable. */
  versionConsistent?: boolean;
  /** Optional second-source comparison; only affects the whole-book proof. */
  external?: import('./engine.ts').ExternalCheck;
}

/** Whole-book chapter batch that already passed verifyChapterSet. */
export function verifyFinalizedBook(input: FinalizedBookInput): IntegrityReport {
  const units: ContentUnit[] = input.chapters.map(chapter => ({
    id: `u${chapter.ordinal}`,
    sourceOrdinal: chapter.ordinal,
    ...(chapter.title ? { rawTitle: chapter.title } : {}),
    chapterNumber: chapter.chapterNumber,
    ...(chapter.volumeId ? { volumeId: chapter.volumeId } : {}),
    sectionType: 'chapter',
    identityStatus: 'CONFIRMED',
    chars: chapter.chars,
    textHash: chapter.textHash,
  }));
  const missing = input.partial ? Math.max(0, (input.declaredChapters ?? units.length) - units.length) : 0;
  const facts: CatalogCoverageFacts = {
    present: true, partial: input.partial === true, ambiguous: false, mixedEdition: false,
    missingNumbers: missing, orderRegressions: 0, startUnknown: 0, conflicts: 0, quarantined: 0,
    entries: units.length,
    ...(input.declaredChapters !== undefined ? { declaredChapters: input.declaredChapters } : {}),
    catalogEntries: units.map(unit => ({ id: unit.id, ...(unit.chapterNumber !== undefined ? { chapterNumber: unit.chapterNumber } : {}), ...(unit.volumeId ? { volumeId: unit.volumeId } : {}), ...(unit.rawTitle ? { title: unit.rawTitle } : {}), sectionType: unit.sectionType, identityStatus: unit.identityStatus })),
    // Every finalized entry has exactly one verified body hash. This is body
    // coverage, not an external completeness proof.
    bodySamples: units.map(unit => ({ catalogEntryId: unit.id, ordinal: unit.sourceOrdinal, ...(unit.chapterNumber !== undefined ? { chapterNumber: unit.chapterNumber } : {}), ...(unit.volumeId ? { volumeId: unit.volumeId } : {}), textHash: unit.textHash, chars: unit.chars })),
  };
  const options: TextScanOptions = {
    source: input.source,
    document: { sha256: input.sha256, bytes: input.bytes, decodedChars: input.chapters.reduce((sum, chapter) => sum + chapter.chars, 0) },
    catalog: facts,
    ...(input.versionConsistent !== undefined ? { versionConsistent: input.versionConsistent } : {}),
    ...(input.external ? { external: input.external } : {}),
  };
  return analyzeUnits(units, options);
}
