/**
 * Types for appending newly published chapters to an existing book.
 *
 * Pure local matching only: no storage, UI, network or model calls live here.
 * Every result is JSON-serialisable so a later stage can persist a preview,
 * show it to the user, and only then apply the confirmed append.
 */

/** One chapter of the existing book's trailing catalog, as the caller knows it. */
export interface ExistingChapter {
  /** Stable identity inside the existing book (e.g. its stored chapter id). */
  id: string;
  title: string;
  /** Body text kept for boundary verification; omitted by the caller when not available or budgeted. */
  text?: string;
  /** Digest recomputed by the matcher for stored evidence; never trusted from input. */
  textHash?: string;
  /** Character length of the chapter body when text is omitted. */
  charCount?: number;
}

export interface ExistingBookDigest {
  bookId: string;
  /** How many chapters the existing book already has, at least the tail provided. */
  chapterCount: number;
  /** Cumulative character count of the existing book body (for volume sanity checks). */
  totalChars?: number;
  /** Trailing chapters of the existing book, oldest first. The last entry is the current tail. */
  tail: ExistingChapter[];
  /** Earliest retained reader progress: chapter index (0-based) and in-chapter offset. */
  readPosition?: { chapterIndex: number; charOffset: number };
}

export interface NewBookPart {
  /** Optional filename or source label for the preview. */
  name?: string;
  /** Raw text of the new file, in any supported chapter style. */
  text: string;
}

export interface AppendOptions {
  /** Whether the existing book has been read to the end. Drives continuation advice only. */
  completed?: boolean;
  /** Manual start: the user chose where new content begins. */
  manualStart?: ManualStartSpec;
  /** Maximum suspicious items to carry into the preview. */
  maxIssues?: number;
}

/** User-pinned start point, resolved against the new text. */
export interface ManualStartSpec {
  /** 0-based index of the first new chapter among the chapters detected in the new files. */
  chapterIndex?: number;
  /** Or: exact first heading line the user selected in the new text. */
  heading?: string;
  /** Or: offset into the concatenated new text where the selection begins. */
  charOffset?: number;
  /** Or: the title of the first new chapter (normalised, exact match preferred). */
  title?: string;
  /** Whether the user explicitly confirmed the seam beyond the old tail. */
  confirmedSeam?: boolean;
}

export type DetectedHeadingKind = 'chapter' | 'volume' | 'extra' | 'markdown';

export interface DetectedChapter {
  /** 0-based order among chapters detected from the new input. */
  order: number;
  title: string;
  /** Heading kind that produced this split. */
  kind: DetectedHeadingKind;
  /** Parsed chapter number, when the heading carries one. */
  number?: number;
  /** Volume label active when this chapter appeared. */
  volume?: string;
  /** Offset of the heading start in the concatenated new text. */
  start: number;
  /** Offset past the chapter's last character (exclusive). */
  end: number;
  /** Chapter body without the heading line, trimmed; verbatim (no rewriting). */
  body: string;
  /** Detected text hash of body (sha256 hex). */
  bodyHash: string;
}

export interface ExistingTailMatch {
  existingId: string;
  existingTitle: string;
  existingNumber?: number;
  /** The existing book's last chapter entry always resolves to the tail anchor. */
  isTail: boolean;
  /** Similarity score of the best new body against existing evidence, 0..1, or undefined if no text. */
  similarity?: number;
}

export type SeamStatus =
  | 'continues'          // new text starts after the existing tail without overlap
  | 'overlaps'           // new text repeats the existing tail (full book / large slice)
  | 'conflict'           // same-position chapter with different text
  | 'suspicious'         // cannot reliably tell the seam
  | 'manual';            // user pinned the start

export interface SeamEvidence {
  status: SeamStatus;
  /** Share of the existing tail chapters that were found verbatim/approximately in the new text. */
  overlapCoverage: number;
  /** Offset in concatenated new text where genuinely new content begins. */
  newStart: number;
  /** Existing chapters matched at the seam, oldest first. */
  matched: ExistingTailMatch[];
  /** First suspected-new chapter offsets, for debugging / preview. */
  detail?: string;
}

export type RiskCode =
  | 'gap_suspected'           // numbering jumps forward: possible missing chapters
  | 'out_of_order'            // a later chapter appears before an earlier one: order can be corrected
  | 'duplicate_chapter'       // same chapter number/title repeated
  | 'seam_conflict'           // a chapter at the seam has different body
  | 'volume_restart'          // volume restarted numbering at 1
  | 'unnumbered_or_extra'     // extras/afterword/unnumbered chapter
  | 'number_regression'       // chapter number goes backwards inside one volume
  | 'title_mismatch'          // same number, different title
  | 'suspicious_match'        // likely another book / unreliable seam
  | 'empty_chapter'           // a chapter with an empty body
  | 'perhaps_overlap'         // input overlaps the existing book (handled by seam)
  | 'title_change';           // names/identity of the new file mismatched existing book

export interface IssueEvidence {
  code: RiskCode;
  message: string;
  /** 0-based order among detected chapters where the issue starts, when applicable. */
  chapterOrder?: number;
  title?: string;
  chapterNumber?: number;
  severity: 'info' | 'warning' | 'blocking';
}

export type Decision =
  | 'append'          // safe to append automatically on confirmation
  | 'confirm'         // needs explicit user confirmation (manual start or acknowledged risk)
  | 'blocked'         // cannot append until user resolves (conflict / suspicious)
  | 'nothing_new';    // no new chapters: original book must remain unchanged

/** A chapter that will be appended if the user confirms the preview. */
export interface NewChapterPreview {
  order: number;
  title: string;
  number?: number;
  volume?: string;
  charCount: number;
  bodyHash: string;
  /** First/last few body characters for the confirmation screen. None of this rewrites body. */
  previewStart?: string;
  previewEnd?: string;
}

export interface AppendPreview {
  version: 1;
  existingBookId: string;
  existingChapterCount: number;
  existingLastChapter?: { id: string; title: string; number?: number };
  decision: Decision;
  /** Human-facing summary of new chapters; exact list order is the append order. */
  newChapterCount: number;
  firstNewChapter?: NewChapterPreview;
  lastNewChapter?: NewChapterPreview;
  newChapters: NewChapterPreview[];
  /** Total characters added by the new chapters (bodies only). */
  addedChars: number;
  seam: SeamEvidence;
  issues: IssueEvidence[];
  /** What the reader is advised to do after append, derived from completed flag and seam. */
  reading: {
    existedCompleted: boolean;
    /** If the old book was finished, the first new chapter continues from this position. */
    continueAtNewChapter: boolean;
    /** If the book was mid-read, the existing position stays untouched. */
    keepOriginalPosition: boolean;
    /** Advisory note for the UI. */
    note: string;
  };
  /** Set when decision is 'confirm' or 'blocked'; reason codes for the confirmation screen. */
  reasons: RiskCode[];
}

export interface AppendPlan {
  /** Full preview ready to serialise and show. Always present for a valid plan. */
  preview: AppendPreview;
  /** The raw text to append (verbatim from new input, already sliced at seam start). */
  appendedText: string;
  /** Detected chapters that actually append, in final order. */
  chapters: DetectedChapter[];
  /** New full body hashes to persist after append (computed over raw chapter body). */
  addedBodyHashes: string[];
  /** Whether the append can happen after confirmation only. */
  requiresConfirmation: boolean;
  /** Hash of the plan so the applier can verify nothing changed between preview and apply. */
  planHash: string;
}

export interface ManualStartResolution {
  resolved: boolean;
  /** 0-based chapter order that will begin the append, when resolved. */
  firstChapterOrder?: number;
  /** Absolute offset in the concatenated new text where appended raw text begins. */
  newStart?: number;
  /** Human-readable explanation for the preview or UI. */
  message: string;
}
