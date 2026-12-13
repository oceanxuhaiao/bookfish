/**
 * Pure reading rules: end-of-book/serial waiting and contiguous segment
 * selection. They only read numbers/status flags; the transaction still owns
 * task creation, receipts and history. No Book object is mutated here.
 */

export interface SerialReadinessInput {
  catalogChapters: number;
  cachedChapters: number;
  publicationStatus?: string;
}

export interface ReadingPosition {
  frontier: number;
  totalSegments: number;
  /** Present only when the book is a serial subscription. */
  serial: SerialReadinessInput | null;
  /** Present only for a non-serial remote book. */
  remote: SerialReadinessInput | null;
}

export type ReadingGate =
  | { kind: 'ready' }
  | { kind: 'complete' }
  | { kind: 'waiting'; code: 'waiting_content' | 'caught_up' | 'missing_cached' | 'source_unfinished'; message: string };

export function readingGate(position: ReadingPosition): ReadingGate {
  if (position.frontier !== position.totalSegments) return { kind: 'ready' };
  const serial = position.serial;
  if (serial) {
    if (serial.cachedChapters < serial.catalogChapters) {
      return { kind: 'waiting', code: 'waiting_content', message: `目录已发现 ${serial.catalogChapters} 章，正文已同步 ${serial.cachedChapters} 章，等待后续正文。` };
    }
    if (serial.publicationStatus !== 'finished') {
      return { kind: 'waiting', code: 'caught_up', message: '已读到当前目录末尾，等待更新；这不是全书完读。' };
    }
    return { kind: 'complete' };
  }
  const remote = position.remote;
  if (remote) {
    if (remote.cachedChapters < remote.catalogChapters) {
      return { kind: 'waiting', code: 'missing_cached', message: 'Next chapter is not cached; retry fetching it rather than skipping it' };
    }
    if (remote.publicationStatus !== 'finished') {
      return { kind: 'waiting', code: 'source_unfinished', message: 'This catalog snapshot has been read, but the source does not mark the novel finished; refresh the source link to check for updates' };
    }
  }
  return { kind: 'complete' };
}

export interface SelectionInput {
  frontier: number;
  totalSegments: number;
  count: number;
  /** Pending task segment ids for the same book, in request order. */
  pendingSegmentIds: readonly number[];
}

export interface SelectionPlan {
  wanted: number;
  reuseCount: number;
  newSegmentIds: number[];
  cancelPending: boolean;
}

/**
 * Reuse a contiguous pending run that starts at the frontier; otherwise cancel
 * it and create a fresh run. The returned ids are in reading order.
 */
export function planSelection(input: SelectionInput): SelectionPlan {
  const wanted = Math.max(0, Math.min(input.count, input.totalSegments - input.frontier));
  const pending = [...input.pendingSegmentIds].sort((a, b) => a - b);
  const aligned = pending.every((segmentId, index) => segmentId === input.frontier + index);
  if (!aligned) {
    return { wanted, reuseCount: 0, cancelPending: pending.length > 0, newSegmentIds: Array.from({ length: wanted }, (_, index) => input.frontier + index) };
  }
  const reuseCount = Math.min(pending.length, wanted);
  return {
    wanted,
    reuseCount,
    cancelPending: false,
    newSegmentIds: Array.from({ length: wanted - reuseCount }, (_, index) => input.frontier + reuseCount + index),
  };
}
