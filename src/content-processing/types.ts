/** Pure text diagnostics shared by local import and traditional engines. */
export type QualityLevel = 'clean' | 'warning' | 'partial';
export interface QualityIssue { code: string; message: string; count?: number }
export type DetectedEncoding = 'utf-8' | 'utf-8-bom' | 'gb18030' | 'utf-16le' | 'utf-16be';
export interface QualityReport {
  quality: QualityLevel; encoding: DetectedEncoding; readableChars: number; totalChars: number;
  warnings: QualityIssue[]; repairs: QualityIssue[]; truncated: boolean; suspectedPartial: boolean;
}
/** Structural DTO only; contains no network or browser behavior. */
export interface CatalogPlan {
  entries: Array<{title: string; chapterNumber?: number; volumeId?: string; sectionType?: string; identityStatus?: string}>;
  summary: { ambiguousNumbers: boolean; gaps: number; mixedEditionSuspected?: boolean; missingNumbers?: number; orderRegressions?: number; startUnknownVolumes?: number; conflictGroups?: number; quarantinedRecords?: number; declaredChapters?: number };
  partial?: boolean;
  identity?: {mixedEditionSuspected?: boolean};
  sequence?: {missingNumbers: unknown[]; orderRegressions: unknown[]; startUnknownVolumes: unknown[]};
  conflictGroups?: unknown[];
  quarantined?: unknown[];
}
