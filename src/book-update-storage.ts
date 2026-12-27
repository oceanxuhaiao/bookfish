/**
 * Library-side types and pure helpers for appending newly published chapters
 * to an existing book (BF-PILOT-02).
 *
 * Pure data + pure functions (no filesystem, no Library import cycle): the
 * persisted update record, preview lifecycle rules and state validation that
 * Library.ts uses inside its atomic `change()` transaction. Matching lives in
 * `book-update-match.ts`.
 */

import type { AppendPreview, DetectedChapter, ExistingBookDigest, ManualStartSpec, NewBookPart } from './book-update-types.ts';

/** A preview kept in memory by the Library (never persisted; expires on its own timer). */
export interface PendingUpdatePreview {
  id: string;
  bookKey: string;
  createdAt: number;
  expiresAt: number;
  /** Exact plan hash the confirm call must present once the plan is recomputed from the parts. */
  planHash: string;
  /** The raw new parts handed to the matcher; kept only for the preview lifetime. */
  parts: Array<{ name?: string; text: string }>;
  options: { completed?: boolean; manualStart?: ManualStartSpec };
  /** Preview produced by the matcher (serialisable; shown to the user). */
  preview: AppendPreview;
  generation: number;
  bookRevision: string;
  chapterCountBefore: number;
}

/** One persisted append event. Enough to undo while the appended range is unread. */
export interface AppliedUpdateRecord {
  id: string;
  /** Monotonic within a book, starting at 1. */
  sequence: number;
  appliedAt: number;
  /** Idempotency key of the preview that produced this append. */
  previewId: string;
  planHash: string;
  bookKey: string;
  /** Book revision identity stays untouched by an append. */
  bookRevision: string;
  /** Segment id where the append begins (== segment count before the append). */
  appendStartSegment: number;
  /** Segment id one past the last appended segment (== segment count after the append). */
  appendEndSegment: number;
  /** Book blob id before the append (kept for undo). */
  previousBlobId?: string;
  /** Book blob id the append produced (if stored). */
  blobId?: string;
  /** Character offsets before the append. */
  previousTotalChars: number;
  /** Appended raw boundary text length recorded for undo/audit only. */
  appendedTextLength: number;
  appendedHash: string;
  /** Chapter titles appended (in order). */
  addedChapterTitles: string[];
  addedChapterCount: number;
  addedChars: number;
  /**
   * Real segment boundaries of each appended chapter, in order. Lets reads count
   * unread chapters by actual chapter boundaries instead of title text. Optional
   * on records written before this field existed (legacy fallback applies).
   */
  addedChapterSpans?: Array<{ startSegment: number; endSegment: number; title: string }>;
  /**
   * Historical fact captured at append time: the reader had already reached the
   * end of the original text (frontier == appendStartSegment) when this append
   * was applied. Never recomputed from a later frontier.
   */
  readToEndBeforeAppend?: boolean;
  /** Undo is allowed only until the reader reaches the appended range. */
  undoable: boolean;
  undoneAt?: number;
}

export interface BookUpdateState {
  applied: AppliedUpdateRecord[];
}

export const MAX_APPLIED_UPDATES = 100;
export const UPDATE_PREVIEW_TTL_MS = 10 * 60 * 1000;

/** Normalise the untrusted `parts`/`files`/`text` payload of an update request. */
export function normalizeUpdateParts(raw: unknown): NewBookPart[] {
  if (typeof raw === 'string') {
    if (!raw) throw new Error('Update text is empty');
    if (raw.length > 100 * 1024 * 1024) throw new Error('Update text is too large');
    return [{ text: raw }];
  }
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 20) throw new Error('Update parts must be 1–20 text parts');
  return raw.map((item: unknown) => {
    if (typeof item === 'string') return { text: item };
    if (!item || typeof item !== 'object') throw new Error('Invalid update part');
    const p = item as { name?: unknown; text?: unknown };
    if (typeof p.text !== 'string' || !p.text) throw new Error('Update part text is required');
    if (p.text.length > 100 * 1024 * 1024) throw new Error('Update part is too large');
    if (p.name !== undefined && (typeof p.name !== 'string' || p.name.length > 200)) throw new Error('Invalid update part name');
    return { ...(typeof p.name === 'string' ? { name: p.name } : {}), text: p.text };
  });
}

/** Whitelist and normalise a manual start specification from request input. */
export function manualStartOption(raw: unknown): ManualStartSpec | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid manual start');
  const v = raw as Record<string, unknown>;
  const spec: ManualStartSpec = {};
  if (v.chapterIndex !== undefined) {
    if (!Number.isSafeInteger(v.chapterIndex) || (v.chapterIndex as number) < 0) throw new Error('manualStart.chapterIndex is invalid');
    spec.chapterIndex = v.chapterIndex as number;
  }
  if (v.charOffset !== undefined) {
    if (!Number.isSafeInteger(v.charOffset) || (v.charOffset as number) < 0) throw new Error('manualStart.charOffset is invalid');
    spec.charOffset = v.charOffset as number;
  }
  if (v.title !== undefined) {
    if (typeof v.title !== 'string' || !v.title.trim() || v.title.length > 200) throw new Error('manualStart.title is invalid');
    spec.title = v.title;
  }
  if (v.heading !== undefined) {
    if (typeof v.heading !== 'string' || !v.heading.trim() || v.heading.length > 200) throw new Error('manualStart.heading is invalid');
    spec.heading = v.heading;
  }
  if (v.confirmedSeam !== undefined) {
    if (typeof v.confirmedSeam !== 'boolean') throw new Error('manualStart.confirmedSeam is invalid');
    spec.confirmedSeam = v.confirmedSeam;
  }
  return Object.keys(spec).length ? spec : undefined;
}

export function normalizeChapterTitle(title: string): string {
  return title.normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
}

/** Validate persisted `bookUpdates` from a snapshot, repairing nothing silently. */
export function validateUpdateState(raw: unknown, _now = Date.now()): BookUpdateState {
  if (raw === undefined || raw === null) return emptyUpdateState();
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid book update state');
  const value = raw as Record<string, unknown>;
  if (!Array.isArray(value.applied)) throw new Error('Invalid book update state');
  if (value.applied.length > MAX_APPLIED_UPDATES + MAX_LIVE_LEDGER_RECORDS) throw new Error('Too many book update records');
  const ids = new Set<string>();
  const applied: AppliedUpdateRecord[] = [];
  for (const row of value.applied) {
    if (!row || typeof row !== 'object') throw new Error('Invalid applied update');
    const r = row as AppliedUpdateRecord;
    if (typeof r.id !== 'string' || !/^[a-f0-9-]{36}$/.test(r.id) || ids.has(r.id)) throw new Error('Invalid applied update id');
    ids.add(r.id);
    if (!Number.isSafeInteger(r.sequence) || r.sequence < 1) throw new Error('Invalid applied update sequence');
    if (typeof r.previewId !== 'string' || !r.previewId || r.previewId.length > 100) throw new Error('Invalid applied update preview id');
    if (typeof r.planHash !== 'string' || !/^[a-f0-9]{64}$/.test(r.planHash)) throw new Error('Invalid applied update plan hash');
    if (typeof r.bookKey !== 'string' || !r.bookKey || r.bookKey.length > 150) throw new Error('Invalid applied update book');
    if (typeof r.bookRevision !== 'string' || !r.bookRevision) throw new Error('Invalid applied update revision');
    if (!Number.isSafeInteger(r.appendStartSegment) || r.appendStartSegment < 1 || !Number.isSafeInteger(r.appendEndSegment) || r.appendEndSegment < r.appendStartSegment) throw new Error('Invalid applied update range');
    if (r.previousBlobId !== undefined && (typeof r.previousBlobId !== 'string' || !/^[a-f0-9]{64}$/.test(r.previousBlobId))) throw new Error('Invalid applied update blob reference');
    if (r.blobId !== undefined && (typeof r.blobId !== 'string' || !/^[a-f0-9]{64}$/.test(r.blobId))) throw new Error('Invalid applied update blob reference');
    if (!Number.isSafeInteger(r.previousTotalChars) || r.previousTotalChars < 0) throw new Error('Invalid applied update chars');
    if (!Number.isSafeInteger(r.appendedTextLength) || r.appendedTextLength < 0) throw new Error('Invalid applied update text length');
    if (typeof r.appendedHash !== 'string' || !/^[a-f0-9]{64}$/.test(r.appendedHash)) throw new Error('Invalid applied update hash');
    if (!Array.isArray(r.addedChapterTitles) || r.addedChapterTitles.length !== r.addedChapterCount || r.addedChapterTitles.some((t) => typeof t !== 'string' || t.length > 200)) throw new Error('Invalid applied update titles');
    if (!Number.isSafeInteger(r.addedChapterCount) || r.addedChapterCount < 0) throw new Error('Invalid applied update chapter count');
    if (!Number.isSafeInteger(r.addedChars) || r.addedChars < 0) throw new Error('Invalid applied update addedChars');
    if (r.addedChapterSpans !== undefined) {
      if (!Array.isArray(r.addedChapterSpans) || r.addedChapterSpans.length > r.addedChapterCount) throw new Error('Invalid applied update chapter spans');
      let previousEnd = r.appendStartSegment;
      for (const span of r.addedChapterSpans as unknown[]) {
        if (!span || typeof span !== 'object') throw new Error('Invalid applied update chapter span');
        const s = span as { startSegment?: unknown; endSegment?: unknown; title?: unknown };
        if (!Number.isSafeInteger(s.startSegment) || !Number.isSafeInteger(s.endSegment) ||
          (s.startSegment as number) !== previousEnd || (s.endSegment as number) <= (s.startSegment as number) ||
          (s.endSegment as number) > r.appendEndSegment || typeof s.title !== 'string' || s.title.length > 200) {
          throw new Error('Invalid applied update chapter span');
        }
        previousEnd = s.endSegment as number;
      }
      if (previousEnd !== r.appendEndSegment) throw new Error('Invalid applied update chapter span');
    }
    if (r.readToEndBeforeAppend !== undefined && typeof r.readToEndBeforeAppend !== 'boolean') throw new Error('Invalid applied update pre-append completion flag');
    if (typeof r.undoable !== 'boolean') throw new Error('Invalid applied update undo flag');
    if (r.undoneAt !== undefined && (!Number.isSafeInteger(r.undoneAt) || r.undoneAt < 0)) throw new Error('Invalid applied update undo time');
    if (typeof r.appliedAt !== 'number' || !Number.isFinite(r.appliedAt)) throw new Error('Invalid applied update time');
    applied.push(r);
  }
  const live = liveUndoTargets(applied);
  // Every not-undone undoable record is kept regardless of the history budget;
  // only already-undone history is bounded by MAX_APPLIED_UPDATES.
  if (applied.length - live.size > MAX_APPLIED_UPDATES) throw new Error('Too many book update records');
  return { applied };
}

/**
 * The records whose undo is still live: every record that has not been undone
 * and is still `undoable`. Appends of unread content are protected so they can
 * be undone in sequence (A11); reading into an appended range locks its record
 * (`undoable=false`, `undoneAt` unset) and the record then becomes evictable
 * history, as does any already-undone record.
 */
export function liveUndoTargets(records: readonly AppliedUpdateRecord[]): Set<AppliedUpdateRecord> {
  const protectedRows = new Set<AppliedUpdateRecord>();
  for (const r of records) if (r.undoneAt === undefined && r.undoable) protectedRows.add(r);
  return protectedRows;
}

/** Hard safety bound for the whole ledger; live (not-undone) records are not evicted. */
export const MAX_LIVE_LEDGER_RECORDS = 10_000;

export function emptyUpdateState(): BookUpdateState {
  return { applied: [] };
}

export function nextUpdateSequence(records: readonly AppliedUpdateRecord[], bookKey: string): number {
  let max = 0;
  for (const r of records) if (r.bookKey === bookKey && r.sequence > max) max = r.sequence;
  return max + 1;
}

/** Whether a preview can still be confirmed at `now`. Pure; Library adds live checks. */
export function previewStillValid(preview: Pick<PendingUpdatePreview, 'expiresAt'>, now: number): boolean {
  return Number.isFinite(now) && now < preview.expiresAt;
}

/**
 * Trim the ledger's evictable history. Rules:
 * - Live undo targets (`liveUndoTargets`: every not-undone, undoable record)
 *   are kept exactly as they are — never removed and never demoted to
 *   `undoable=false`, so unread appended content always stays undoable (A11).
 * - Only history that can no longer be undone (already-undone records, and
 *   read-locked records whose `undoable` was cleared by reading) is eligible
 *   for eviction, oldest first, until evictable history fits `max`.
 * - If there are more live targets than `max`, they are all kept and the total
 *   may exceed `max`; validateUpdateState allows that while bounding only the
 *   evictable history, so a snapshot always reopens.
 */
export function trimAppliedUpdates(records: readonly AppliedUpdateRecord[], max = MAX_APPLIED_UPDATES): AppliedUpdateRecord[] {
  const live = liveUndoTargets(records);
  const evictable = records.filter((r) => !live.has(r));
  if (evictable.length <= max) return [...records];
  const keepEvictable = new Set(
    [...evictable].sort((a, b) => b.appliedAt - a.appliedAt || b.sequence - a.sequence).slice(0, max),
  );
  return records.filter((r) => live.has(r) || keepEvictable.has(r));
}

export interface UpdateConfirmResult {
  bookKey: string;
  updateId: string;
  sequence: number;
  appendedChapters: number;
  appendedChars: number;
  firstSegment: number;
  lastSegment: number;
  duplicate: boolean;
}

export interface UpdateUndoResult {
  bookKey: string;
  updateId: string;
  restoredSegments: number;
  restoredChars: number;
  duplicate: boolean;
}

/**
 * Build the matcher-facing digest from an existing book's segments and chapter
 * labels. Only bounded trailing chapter samples travel into matching; the tail
 * window is read from the end so a lazily paged book is not paged in whole.
 */
export function describeBookForUpdate(input: {
  bookId: string;
  key: string;
  segments: ReadonlyArray<{ id: number; chapter: string; start: number; end: number; text: string }>;
  totalChars: number;
  tailLimit?: number;
  /** Total chapters known by the caller (e.g. readerChapters(book).length). */
  chapterCount?: number;
}): { digest: ExistingBookDigest; chapterCount: number } {
  const tailLimit = input.tailLimit ?? 40;
  const total = input.segments.length;
  const windowStart = Math.max(0, total - tailLimit * 4);
  interface Group { title: string; chars: number; text: string; truncated: boolean }
  const groups: Group[] = [];
  for (let i = windowStart; i < total; i += 1) {
    const s = input.segments[i]!;
    const last = groups[groups.length - 1];
    const len = s.text.length;
    if (last && last.title === s.chapter) {
      last.chars += len;
      if (!last.truncated) {
        if (last.text.length < 4000) last.text += s.text;
        else { last.truncated = true; last.text = ''; }
      }
    } else {
      groups.push({ title: s.chapter, chars: len, text: len <= 4000 ? s.text : '', truncated: len > 4000 });
    }
  }
  const tail = groups.slice(-tailLimit).map((g, i) => ({
    id: `${input.key}#chapter:${windowStart + i}`,
    title: g.title,
    ...(g.truncated ? { charCount: g.chars } : { text: g.text, charCount: g.chars }),
  }));
  let chapterCount = input.chapterCount ?? 0;
  if (input.chapterCount === undefined) {
    let previous: string | undefined;
    for (let i = 0; i < total; i += 1) {
      const title = input.segments[i]!.chapter;
      if (title !== previous) { chapterCount += 1; previous = title; }
    }
  }
  return { digest: { bookId: input.bookId, chapterCount, totalChars: input.totalChars, tail }, chapterCount };
}

export type { AppendPreview, DetectedChapter, ExistingBookDigest };
