/**
 * Public entry point for incremental book updates (appending new chapters to
 * an existing book). Re-exports the serialisable types from
 * `book-update-types.ts` and the deterministic local matching API from
 * `book-update-match.ts` so the next stage imports only this module.
 *
 * This stage is pure local logic: no storage, UI, network or model calls.
 */
export type {
  AppendOptions,
  AppendPlan,
  AppendPreview,
  DetectedChapter,
  DetectedHeadingKind,
  ExistingBookDigest,
  ExistingChapter,
  ExistingTailMatch,
  IssueEvidence,
  ManualStartResolution,
  ManualStartSpec,
  NewBookPart,
  NewChapterPreview,
  RiskCode,
  SeamEvidence,
  SeamStatus,
} from './book-update-types.ts';

export {
  applyAppendPlan,
  chapterNumberFromTitle,
  chineseNumber,
  classifyUpdateHeading,
  compactText,
  deserializePlan,
  normalizeRawText,
  planAppend,
  resolveManualStart,
  serializePlan,
  similarity,
  splitNewText,
  updateHash,
} from './book-update-match.ts';

export type { SplitResult } from './book-update-match.ts';
