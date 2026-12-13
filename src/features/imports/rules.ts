/**
 * Pure batch-import rules: append-only chunk position, declared-size budget and
 * item terminal states. File handles, workers and queue ownership stay in
 * ImportBatches/ImportJob; this module does no I/O and owns no queue.
 */

export type ChunkPosition =
  | 'exceeds_declared'
  | 'skipped'
  | 'overlap'
  | 'replay'
  | 'write';

/** `written` is the real staging-file length; only append or identical replay is allowed. */
export function chunkPosition(input: { offset: number; byteLength: number; declaredSize: number; written: number }): ChunkPosition {
  if (input.offset + input.byteLength > input.declaredSize) return 'exceeds_declared';
  if (input.offset > input.written) return 'skipped';
  if (input.offset < input.written) {
    return input.offset + input.byteLength > input.written ? 'overlap' : 'replay';
  }
  return 'write';
}

export interface BatchBudgetInput {
  declaredBytes: number;
  batchBytes: number;
  itemSize: number;
  fileBytes: number;
}

export function batchBudgetError(input: BatchBudgetInput): string | null {
  if (input.declaredBytes > input.batchBytes) return 'Import batch exceeds the 1 GiB disk budget';
  if (input.itemSize > input.fileBytes) return 'A single novel must be at most 100 MiB';
  return null;
}

const ACTIVE_ITEM = new Set(['importing', 'processing', 'validating']);
const TERMINAL_ITEM = new Set(['completed', 'failed', 'cancelled', 'needs_reselect']);

export function isActiveItemStatus(status: string): boolean {
  return ACTIVE_ITEM.has(status);
}

export function isTerminalItemStatus(status: string): boolean {
  return TERMINAL_ITEM.has(status);
}
