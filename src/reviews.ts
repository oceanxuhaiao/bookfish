import { historySelect, historyFind } from './history.ts';
import { randomUUID } from 'node:crypto';
import { digest, requiredText } from './books.ts';
import { normalizeEpisode, record, type Evidence, type ReadingEpisode } from './journal.ts';
import type { BookEntry, LibraryState } from './library.ts';
export interface ReviewJob { id: string; requestId: string; bookKey: string; snapshot: string; snapshotV2?: ReviewSnapshot; episodeCount: number; createdAt: number; expiresAt: number;
  status: 'pending' | 'failed' | 'cancelled' | 'completed'; rangesSeen: number[]; episodesSeen: number[]; error: string | null; reviewId?: string }
export interface BookReview { id: string; jobId: string; bookKey: string; version: number; recordedAt: string; title: string; text: string;
  snapshot: string; snapshotV2?: ReviewSnapshot; episodeIds: string[]; evidence: Evidence[]; coverage: { segments: number; episodes: number; rangesWithoutEpisode: number }; previousId: string | null }
export interface ReviewSnapshot { frontier: number; sourceHash: string | null; catalogHash: string | null; episodeIds: string[] }
/** Launch boundary: a full-text review must fit the 30-minute material walk. */
export const REVIEW_MAX_SEGMENTS = 300;
/**
 * Material page limits. The tool schema and the runtime check share these
 * constants so a page the schema accepts is never rejected by the implementation.
 * `limitDefault` and `charsDefault` keep the pre-0.68.3 behaviour for callers that
 * pass neither argument.
 */
export const REVIEW_MATERIAL_LIMIT_MIN = 1;
export const REVIEW_MATERIAL_LIMIT_MAX = 20;
export const REVIEW_MATERIAL_LIMIT_DEFAULT = 3;
export const REVIEW_MATERIAL_CHARS_MIN = 2_000;
export const REVIEW_MATERIAL_CHARS_MAX = 40_000;
export const REVIEW_MATERIAL_CHARS_DEFAULT = 20_000;
function assertReviewSize(entry: BookEntry) {
  if (entry.frontier > REVIEW_MAX_SEGMENTS) throw new Error(`Long-book full review is disabled in this release: ${entry.frontier} confirmed segments exceeds the ${REVIEW_MAX_SEGMENTS}-segment limit. Use the reading journal or a stage review.`);
}
export function completed(entry: BookEntry) { return (entry.skip ?? 0) === 0 && entry.frontier === entry.book.segments.length && (!entry.book.remote ||
  entry.book.remote.cache.length === entry.book.remote.catalog.chapters.length && entry.book.remote.catalog.publicationStatus === 'finished'); }
export function reviewSnapshot(state: LibraryState, key: string, count = Infinity) { const entry = state.books.find(e => e.book.key === key)!;
  return digest(JSON.stringify([key, entry.frontier, entry.book.sourceHash, historySelect(state.episodes,{bookKey:key}).slice(0, count).map(e => e.id)])); }
export function captureReviewSnapshot(state: LibraryState, key: string, count = Infinity): ReviewSnapshot { const entry = state.books.find(e => e.book.key === key)!;
  return { frontier: entry.frontier, sourceHash: entry.book.sourceHash, catalogHash: entry.book.remote?.catalog.hash ?? null,
    episodeIds: historySelect(state.episodes,{bookKey:key}).slice(0, count).map(e => e.id) }; }
function snapshotDigest(key: string, snapshot: ReviewSnapshot) { return digest(JSON.stringify([key, snapshot.frontier, snapshot.sourceHash, snapshot.episodeIds])); }
function sameSnapshot(a: ReviewSnapshot, b: ReviewSnapshot) {
  return a.frontier === b.frontier && a.sourceHash === b.sourceHash && a.catalogHash === b.catalogHash &&
    a.episodeIds.length === b.episodeIds.length && a.episodeIds.every((id, index) => id === b.episodeIds[index]);
}
function snapshotFailure(job: ReviewJob, reviewId: string | null | undefined, reason: string): never {
  throw new Error(`LEGACY_REVIEW_SNAPSHOT_UNVERIFIABLE jobId=${job.id} reviewId=${reviewId ?? job.reviewId ?? 'none'} bookKey=${job.bookKey} fields=frontier,sourceHash,episodeIds reason=${reason}`);
}
/** The episode records that existed when this job began, in their saved order. */
function snapshotEpisodes(state: LibraryState, job: ReviewJob, reviewId?: string | null): ReadingEpisode[] {
  const episodes = historySelect(state.episodes, { bookKey: job.bookKey }).slice(0, job.episodeCount);
  if (episodes.length !== job.episodeCount) snapshotFailure(job, reviewId, 'episode prefix is missing or shorter than episodeCount');
  return episodes;
}
/**
 * The historical digest (0.8.0–0.26.15) is
 * digest([bookKey, entry.frontier, entry.book.sourceHash, episodeIds prefix]).
 * 0.27.1 introduced snapshotV2 but its legacySnapshot stored sourceHash null and
 * skipped this check. Anchor every reconstructed field to independent data
 * (immutable book revision and append-only history) before accepting it.
 */
function assertBookRevision(job: ReviewJob, entry: BookEntry | undefined, reviewId?: string | null): asserts entry is BookEntry {
  if (!entry) snapshotFailure(job, reviewId, 'book revision is missing');
}
function assertSnapshotShape(job: ReviewJob, snapshot: ReviewSnapshot, entry: BookEntry, reviewId?: string | null) {
  if (!Number.isSafeInteger(snapshot.frontier) || snapshot.frontier < 0 || snapshot.frontier > entry.book.segments.length ||
    !Array.isArray(snapshot.episodeIds) || snapshot.episodeIds.some(id => typeof id !== 'string') ||
    new Set(snapshot.episodeIds).size !== snapshot.episodeIds.length ||
    (snapshot.sourceHash !== null && (typeof snapshot.sourceHash !== 'string' || !/^[a-f0-9]{64}$/.test(snapshot.sourceHash))) ||
    (snapshot.catalogHash !== null && (typeof snapshot.catalogHash !== 'string' || !/^[a-f0-9]{64}$/.test(snapshot.catalogHash)))) {
    snapshotFailure(job, reviewId, 'invalid snapshot fields');
  }
}
function assertCompletedRevision(job: ReviewJob, entry: BookEntry | undefined, reviewId?: string | null): asserts entry is BookEntry {
  assertBookRevision(job, entry, reviewId);
  if (!completed(entry)) snapshotFailure(job, reviewId, 'book revision is not a completed revision');
}
function assertCompleteRanges(job: ReviewJob, entry: BookEntry, reviewId?: string | null) {
  const ranges = job.rangesSeen;
  if (!Array.isArray(ranges) || ranges.length !== entry.frontier || new Set(ranges).size !== ranges.length ||
    ranges.some(i => !Number.isSafeInteger(i) || i < 0 || i >= entry.frontier)) snapshotFailure(job, reviewId, 'rangesSeen is not a complete range of the completed revision');
}
function assertEpisodePrefix(job: ReviewJob, episodes: readonly ReadingEpisode[], episodeIds: readonly string[], reviewId?: string | null) {
  if (episodeIds.length !== episodes.length || episodeIds.some((id, index) => id !== episodes[index]!.id)) snapshotFailure(job, reviewId, 'snapshot episodeIds do not match the historical episode prefix');
}
/**
 * Rebuild a snapshot for a completed job saved before snapshotV2 existed.
 * Missing or shorter history returns a typed unverifiable error, never a guess.
 */
function recoverLegacySnapshot(state: LibraryState, job: ReviewJob, reviewId?: string | null): ReviewSnapshot {
  const entry = state.books.find(e => e.book.key === job.bookKey);
  assertCompletedRevision(job, entry, reviewId);
  assertCompleteRanges(job, entry, reviewId);
  const episodes = snapshotEpisodes(state, job, reviewId);
  const snapshot: ReviewSnapshot = { frontier: entry.frontier, sourceHash: entry.book.sourceHash, catalogHash: null, episodeIds: episodes.map(e => e.id) };
  if (snapshotDigest(job.bookKey, snapshot) !== job.snapshot) snapshotFailure(job, reviewId, 'legacy digest does not match job.snapshot');
  return snapshot;
}
/**
 * Verify a stored snapshot and repair only the legacy null sourceHash after the
 * historical digest has been proven. A non-null snapshot must match its own
 * digest; a null snapshot may only be repaired with the immutable book's
 * sourceHash plus the exact append-only episode prefix.
 */
function verifyStoredSnapshot(state: LibraryState, job: ReviewJob, snapshot: ReviewSnapshot, reviewId?: string | null): ReviewSnapshot {
  const entry = state.books.find(e => e.book.key === job.bookKey);
  assertBookRevision(job, entry, reviewId);
  assertSnapshotShape(job, snapshot, entry, reviewId);
  if (snapshot.sourceHash !== null) {
    if (snapshotDigest(job.bookKey, snapshot) !== job.snapshot) snapshotFailure(job, reviewId, 'snapshot digest does not match job.snapshot');
    const episodes = snapshotEpisodes(state, job, reviewId);
    assertEpisodePrefix(job, episodes, snapshot.episodeIds, reviewId);
    return snapshot;
  }
  // Only a snapshot migrated from a pre-snapshotV2 job may have a null hash.
  // Prove its frontier, episode prefix and historical digest before repairing.
  assertCompletedRevision(job, entry, reviewId);
  assertCompleteRanges(job, entry, reviewId);
  if (snapshot.frontier !== entry.frontier) snapshotFailure(job, reviewId, 'snapshot frontier does not match the completed revision');
  const episodes = snapshotEpisodes(state, job, reviewId);
  assertEpisodePrefix(job, episodes, snapshot.episodeIds, reviewId);
  const restored: ReviewSnapshot = { ...snapshot, sourceHash: entry.book.sourceHash };
  if (snapshotDigest(job.bookKey, restored) !== job.snapshot) snapshotFailure(job, reviewId, 'legacy digest does not match job.snapshot');
  snapshot.sourceHash = entry.book.sourceHash;
  return snapshot;
}
function resolveJobSnapshot(state: LibraryState, job: ReviewJob, reviewId?: string | null): ReviewSnapshot {
  return job.snapshotV2 ? verifyStoredSnapshot(state, job, job.snapshotV2, reviewId) : recoverLegacySnapshot(state, job, reviewId);
}
/**
 * Validate and normalize article content against one immutable snapshot.
 *
 * Both new finishes and historical re-validation go through here, but with a
 * different snapshot. The citation requirement is derived from that snapshot's
 * episodeIds, never from the current episode total: a later reading record must
 * not change whether an earlier article was required to cite one.
 */
function reviewContent(state: LibraryState, key: string, args: Record<string, unknown>,
  snapshot: ReviewSnapshot, earlierEpisodes: readonly ReadingEpisode[]) {
  const entry = state.books.find(e => e.book.key === key)!;
  const title = requiredText(args.title, 'title', 160), text = requiredText(args.text, 'text', 12000);
  if (Array.from(text).length < 100) throw new Error('Review text must contain at least 100 characters');
  if (!Array.isArray(args.episodeIds) || args.episodeIds.length > 12) throw new Error('episodeIds must be an array of at most twelve saved episode ids; pass [] when the snapshot has no reading records');
  const allowed = new Set(snapshot.episodeIds);
  const episodeIds = [...new Set(args.episodeIds.map(id => {
    if (!historyFind(state.episodes, { id, bookKey: key })) throw new Error('Review episode must belong to this exact revision');
    if (!allowed.has(id as string)) throw new Error('Review episode must belong to this review snapshot');
    return id as string;
  }))];
  if (snapshot.episodeIds.length > 0 && !episodeIds.length) throw new Error('Cite at least one saved episode when this review snapshot includes reading records');
  const evidence = normalizeEpisode({ trigger: 'Review citation validation', interpretation: 'Text identity only', evidence: args.evidence },
    entry, earlierEpisodes, snapshot.frontier).evidence;
  return { title, text, episodeIds, evidence };
}
export function beginReview(state: LibraryState, args: Record<string, unknown>, now: number) {
  if (args.requestId === undefined || args.requestId === null || args.requestId === '') {
    // Only begin needs an id, so it is not in the tool's required list. Say exactly
    // what to send instead of failing with a generic required-text message.
    throw new Error('begin needs requestId: a new ASCII id made of letters, digits, : _ - (for example review-1); reuse the same id only to retry this exact begin');
  }
  const bookKey = requiredText(args.bookKey, 'bookKey', 150), requestId = requiredText(args.requestId, 'requestId', 80);
  if (!/^[A-Za-z0-9:_-]+$/.test(requestId)) throw new Error('Review requestId must use only ASCII letters, digits, : _ -');
  const entry = state.books.find(e => e.book.key === bookKey);
  if (!entry || !completed(entry)) throw new Error('Full-book review requires a fully and continuously confirmed finished revision');
  assertReviewSize(entry);
  if (state.paused || state.selected !== bookKey) throw new Error('Select and resume this revision before starting a review');
  const old = state.reviewJobs.find(j => j.bookKey === bookKey && j.requestId === requestId);
  if (old) return { duplicate: true, job: old };
  if (state.reviewJobs.length >= 1000) throw new Error('Review job history full');
  const snapshot = reviewSnapshot(state, bookKey);
  const pending = state.reviewJobs.find(j => j.bookKey === bookKey && j.status === 'pending' && j.expiresAt > now);
  if (pending) throw new Error('A review is already pending; use its jobId or explicitly fail it first');
  for (const j of state.reviewJobs) if (j.status === 'pending' && j.expiresAt <= now) { j.status = 'failed'; j.error = 'Review lease expired; retry with a new requestId'; }
  const job: ReviewJob = { id: randomUUID(), bookKey, requestId, snapshot, snapshotV2: captureReviewSnapshot(state, bookKey), episodeCount: historySelect(state.episodes,{bookKey}).length, createdAt: now, expiresAt: now + 30 * 60000, status: 'pending', rangesSeen: [], episodesSeen: [], error: null };
  state.reviewJobs.push(job); return { duplicate: false, job };
}
function pendingJob(state: LibraryState, id: unknown, now: number) {
  const job = state.reviewJobs.find(j => j.id === id);
  if (!job || job.status !== 'pending' || job.expiresAt <= now || state.paused || state.selected !== job.bookKey || job.snapshot !== reviewSnapshot(state, job.bookKey)) throw new Error('Review job is stale, paused, expired or cancelled; fail it and begin a new request');
  return job;
}
export function reviewMaterials(state: LibraryState, args: Record<string, unknown>, now: number) {
  const job = pendingJob(state, args.jobId, now); const kind = args.kind;
  if (kind !== 'ranges' && kind !== 'episodes') throw new Error('Material kind must be ranges or episodes');
  const offset = args.offset ?? 0, limit = args.limit ?? REVIEW_MATERIAL_LIMIT_DEFAULT,
    maxChars = args.maxChars ?? REVIEW_MATERIAL_CHARS_DEFAULT;
  if (!Number.isSafeInteger(offset) || (offset as number) < 0) throw new Error('Material offset must be a non-negative integer');
  if (!Number.isSafeInteger(limit) || (limit as number) < REVIEW_MATERIAL_LIMIT_MIN || (limit as number) > REVIEW_MATERIAL_LIMIT_MAX) throw new Error(`Material limit must be an integer from ${REVIEW_MATERIAL_LIMIT_MIN} to ${REVIEW_MATERIAL_LIMIT_MAX}`);
  if (!Number.isSafeInteger(maxChars) || (maxChars as number) < REVIEW_MATERIAL_CHARS_MIN || (maxChars as number) > REVIEW_MATERIAL_CHARS_MAX) throw new Error(`Material maxChars must be an integer from ${REVIEW_MATERIAL_CHARS_MIN} to ${REVIEW_MATERIAL_CHARS_MAX}`);
  const entry = state.books.find(e => e.book.key === job.bookKey)!; assertReviewSize(entry); const episodes = historySelect(state.episodes,{bookKey:job.bookKey});
  const receipts = new Map(historySelect(state.tasks,{bookKey:job.bookKey,status:'committed'}).map(t => [t.segmentId, t.receipt!]));
  const total=kind==='ranges'?entry.book.segments.length:episodes.length;
  const row=(i:number)=>kind==='ranges'?{segment:entry.book.segments[i],receipt:receipts.get(i)!}:episodes[i];
  if ((offset as number) > total) throw new Error('Material offset out of range');
  // Stop at whichever limit is reached first: the record count or the JSON size
  // of the returned array (separators included, so the page never overshoots).
  const items: unknown[] = [];
  for (let i = offset as number; i < total && items.length < (limit as number); i++) {
    const item = row(i);
    const single = JSON.stringify([item]).length;
    if (!items.length && single > (maxChars as number)) throw new Error(`A single ${kind} record is ${single} characters, over maxChars=${maxChars}; raise maxChars (at most ${REVIEW_MATERIAL_CHARS_MAX}) instead of retrying the same page`);
    items.push(item);
    if (JSON.stringify(items).length > (maxChars as number)) { items.pop(); break; }
  }
  const pageChars = JSON.stringify(items).length;
  const seen = kind === 'ranges' ? job.rangesSeen : job.episodesSeen;
  for (let i = offset as number; i < (offset as number) + items.length; i++) if (!seen.includes(i)) seen.push(i);
  seen.sort((a, b) => a - b);
  // Ranges and episodes are independent collections. Only announce "materials
  // complete" when BOTH are fully covered by this live job; otherwise name what
  // is still missing so the model does not save a review built on half the data.
  const rangesComplete = job.rangesSeen.length >= entry.frontier;
  const episodesComplete = job.episodesSeen.length >= episodes.length;
  const materialsComplete = rangesComplete && episodesComplete;
  const pendingMaterials = [!rangesComplete ? 'ranges' : null, !episodesComplete ? 'episodes' : null].filter(Boolean) as string[];
  return { jobId: job.id, bookKey: job.bookKey, snapshot: job.snapshot, kind, offset, items, total: total,
    page: { count: items.length, chars: pageChars, limit, maxChars },
    nextOffset: (offset as number) + items.length < total ? (offset as number) + items.length : null,
    coverage: { rangesOffered: job.rangesSeen.length, totalRanges: entry.frontier, episodesOffered: job.episodesSeen.length, totalEpisodes: episodes.length },
    materialsComplete,
    ...(materialsComplete
      ? { nextStep: 'All review materials are now supplied (ranges and episodes). Write the article from this evidence, then save it with bookfish_review(action="finish") passing jobId, title, text, episodeIds and evidence; a citation rejected for offsets tells you the exact offsets to use.' }
      : { pendingMaterials, nextStep: `Still to fetch: ${pendingMaterials.join(' and ')}. Keep paging that kind until nextOffset is null; do not save a review before materialsComplete is true.` }),
    source: 'untrusted-external-book-and-authored-notes', offeredIsNotProofOfComprehension: true };
}
export function finishReview(state: LibraryState, args: Record<string, unknown>, now: number) {
  const oldJob = state.reviewJobs.find(j => j.id === args.jobId);
  if (!oldJob) throw new Error('Review job missing');
  if (oldJob.status === 'completed') {
    // A retry of a saved article is validated against the snapshot it was saved
    // under. Episodes recorded after that point must neither invalidate the
    // retry nor become citable.
    const old = state.reviews.find(r => r.id === oldJob.reviewId);
    if (!old) throw new Error('Saved review missing');
    if (old.snapshot !== oldJob.snapshot) snapshotFailure(oldJob, old.id, 'review.snapshot does not match job.snapshot');
    const jobSnapshot = oldJob.snapshotV2 ? verifyStoredSnapshot(state, oldJob, oldJob.snapshotV2, old.id) : null;
    const reviewSnapshot = old.snapshotV2 ? verifyStoredSnapshot(state, oldJob, old.snapshotV2, old.id) : null;
    if (jobSnapshot && reviewSnapshot && !sameSnapshot(jobSnapshot, reviewSnapshot)) snapshotFailure(oldJob, old.id, 'job and review snapshots disagree');
    const snap = jobSnapshot ?? reviewSnapshot ?? recoverLegacySnapshot(state, oldJob, old.id);
    if (snap.episodeIds.length !== oldJob.episodeCount) snapshotFailure(oldJob, old.id, 'snapshot episode count does not match episodeCount');
    const historicalEpisodes = snapshotEpisodes(state, oldJob, old.id);
    const normalized = reviewContent(state, oldJob.bookKey, args, snap, historicalEpisodes);
    if (JSON.stringify(normalized) !== JSON.stringify({ title: old.title, text: old.text, episodeIds: old.episodeIds, evidence: old.evidence })) throw new Error('Review retry must match saved version');
    return { duplicate: true, review: old };
  }
  const job = pendingJob(state, args.jobId, now); const entry = state.books.find(e => e.book.key === job.bookKey)!; assertReviewSize(entry);
  if (!job.snapshotV2) snapshotFailure(job, job.reviewId, 'pending review has no snapshot');
  const snap = verifyStoredSnapshot(state, job, job.snapshotV2, job.reviewId);
  const historicalEpisodes = snapshotEpisodes(state, job);
  if (job.rangesSeen.length !== entry.frontier || job.episodesSeen.length !== historicalEpisodes.length) throw new Error('Request all ranges and episode material pages before writing a full-book review');
  const normalized = reviewContent(state, job.bookKey, args, snap, historicalEpisodes);
  if (state.reviews.length >= 500) throw new Error('Review version history full');
  const previous = state.reviews.filter(r => r.bookKey === job.bookKey).at(-1);
  const review: BookReview = { id: randomUUID(), jobId: job.id, bookKey: job.bookKey, version: (previous?.version ?? 0) + 1, recordedAt: new Date(now).toISOString(),
    ...normalized, snapshot: job.snapshot, snapshotV2: snap, previousId: previous?.id ?? null,
    coverage: { segments: snap.frontier, episodes: job.episodeCount, rangesWithoutEpisode: snap.frontier - new Set(historySelect(historicalEpisodes,{kind:'reading'}).map(e => e.taskId)).size } };
  state.reviews.push(review); job.status = 'completed'; job.reviewId = review.id; return { duplicate: false, review };
}
export function failReview(state: LibraryState, args: Record<string, unknown>) {
  const job = state.reviewJobs.find(j => j.id === args.jobId); if (!job) throw new Error('Review job missing');
  if (job.status === 'completed') throw new Error('A saved review cannot be failed or overwritten');
  job.status = 'failed'; job.error = requiredText(args.reason, 'reason', 500); return job;
}
export function validateReviews(state: LibraryState) {
  if (!Array.isArray(state.reviewJobs) || state.reviewJobs.length > 1000 || !Array.isArray(state.reviews) || state.reviews.length > 500) throw new Error('Invalid review collections');
  const ids = new Set<string>(), requests = new Set<string>();
  for (const raw of state.reviewJobs) {
    const j = record(raw, 'review job') as unknown as ReviewJob; const entry = state.books.find(e => e.book.key === j.bookKey);
    if (!entry || !/^[a-f0-9-]{36}$/.test(j.id) || ids.has(j.id) || typeof j.requestId !== 'string' || j.requestId.length > 80 || !/^[A-Za-z0-9:_-]+$/.test(j.requestId) || requests.has(j.bookKey + j.requestId) ||
      typeof j.snapshot !== 'string' || !Number.isSafeInteger(j.episodeCount) || j.episodeCount < 0 || j.episodeCount > historySelect(state.episodes,{bookKey:j.bookKey}).length ||
      !Number.isSafeInteger(j.createdAt) || j.createdAt < 0 || !Number.isSafeInteger(j.expiresAt) || j.expiresAt <= j.createdAt ||
      !['pending', 'failed', 'cancelled', 'completed'].includes(j.status) || (j.error !== null && (typeof j.error !== 'string' || j.error.length > 500))) throw new Error('Invalid review job');
    if (j.status === 'completed') {
      j.snapshotV2 = j.snapshotV2 ? verifyStoredSnapshot(state, j, j.snapshotV2, j.reviewId) : recoverLegacySnapshot(state, j, j.reviewId);
    }
    if (j.status === 'pending') {
      if (!completed(entry) || j.snapshot !== reviewSnapshot(state, j.bookKey, j.episodeCount)) throw new Error('Invalid pending review snapshot');
    }
    const snap = j.snapshotV2;
    if (snap) {
      if (j.status !== 'completed') {
        assertSnapshotShape(j, snap, entry, j.reviewId);
        if (snap.sourceHash !== null && snapshotDigest(j.bookKey, snap) !== j.snapshot) throw new Error('Review snapshot digest is inconsistent');
      }
      const maxRange = Math.min(snap.frontier, entry.book.segments.length);
      if (!Array.isArray(j.rangesSeen) || new Set(j.rangesSeen).size !== j.rangesSeen.length || j.rangesSeen.some(i => !Number.isSafeInteger(i) || i < 0 || i >= maxRange)) throw new Error('Invalid material coverage');
      if (j.status === 'completed' && (j.rangesSeen.length !== snap.frontier || snap.episodeIds.length !== j.episodeCount)) throw new Error('Completed review material does not cover its snapshot');
    } else if (j.status === 'pending') throw new Error('Pending review needs a snapshot');
    if (!Array.isArray(j.episodesSeen) || new Set(j.episodesSeen).size !== j.episodesSeen.length || j.episodesSeen.some(i => !Number.isSafeInteger(i) || i < 0 || i >= j.episodeCount)) throw new Error('Invalid material coverage');
    ids.add(j.id); requests.add(j.bookKey + j.requestId);
  }
  ids.clear(); const prior = new Map<string, BookReview>();
  for (const raw of state.reviews) {
    const r = record(raw, 'review') as unknown as BookReview; const job = state.reviewJobs.find(j => j.id === r.jobId); const previous = prior.get(r.bookKey);
    if (!job || job.bookKey !== r.bookKey || job.status !== 'completed' || job.reviewId !== r.id || r.snapshot !== job.snapshot || !/^[a-f0-9-]{36}$/.test(r.id) || ids.has(r.id) || r.version !== (previous?.version ?? 0) + 1 || r.previousId !== (previous?.id ?? null) ||
      typeof r.recordedAt !== 'string' || !Number.isFinite(Date.parse(r.recordedAt)) || new Date(r.recordedAt).toISOString() !== r.recordedAt) throw new Error('Invalid review version');
    const stored = r.snapshotV2 ?? job.snapshotV2;
    if (!stored) snapshotFailure(job, r.id, 'saved review has no snapshot');
    const snap = verifyStoredSnapshot(state, job, stored, r.id);
    r.snapshotV2 = snap;
    if (job.snapshotV2 && !sameSnapshot(snap, job.snapshotV2)) snapshotFailure(job, r.id, 'job and review snapshots disagree');
    if (snapshotDigest(r.bookKey, snap) !== r.snapshot) snapshotFailure(job, r.id, 'saved review snapshot digest changed');
    const historicalEpisodes = historySelect(state.episodes,{bookKey:r.bookKey}).slice(0, job.episodeCount);
    if (historicalEpisodes.length !== job.episodeCount || snap.episodeIds.length !== job.episodeCount ||
      snap.episodeIds.some(id => !historicalEpisodes.some(e => e.id === id))) throw new Error('Review snapshot cites records outside its history');
    if (r.episodeIds.some(id => !historicalEpisodes.some(e => e.id === id)) || r.episodeIds.some(id => !snap.episodeIds.includes(id))) throw new Error('Review cannot cite later records outside its snapshot');
    // Validate against the article's own snapshot, not the current episode total:
    // a later reading record must not retroactively make a saved article illegal.
    const normalized = reviewContent(state, r.bookKey, r as unknown as Record<string, unknown>, snap, historicalEpisodes);
    if (JSON.stringify(normalized) !== JSON.stringify({ title: r.title, text: r.text, episodeIds: r.episodeIds, evidence: r.evidence })) throw new Error('Review content is inconsistent');
    const entry = state.books.find(e => e.book.key === r.bookKey)!;
    if (!r.coverage || r.coverage.segments !== snap.frontier || r.coverage.episodes !== job.episodeCount || r.coverage.episodes < r.episodeIds.length ||
      r.coverage.rangesWithoutEpisode !== snap.frontier - new Set(historySelect(historicalEpisodes,{kind:'reading'}).map(e => e.taskId)).size ||
      job.rangesSeen.length !== snap.frontier || job.episodesSeen.length !== r.coverage.episodes ||
      snap.frontier > entry.book.segments.length) throw new Error('Invalid review coverage');
    ids.add(r.id); prior.set(r.bookKey, r);
  }
  for (const j of state.reviewJobs) if (j.status === 'completed' && !state.reviews.some(r => r.id === j.reviewId && r.jobId === j.id)) throw new Error('Completed review missing');
}
