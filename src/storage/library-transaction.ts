/**
 * Library commit sequence, extracted from Library.change.
 *
 * Order is part of the contract:
 *   custom write → caller owns persistence (tests/fault injection)
 *   otherwise: fork history → optional beforeMetadataCommit hook → atomic
 *   metadata write → bind the new history view → mark history committed.
 * Book-blob cleanup stays in Library after it applies the committed state, so a
 * cleanup failure is visibly post-commit rather than a phantom rollback.
 *
 * The transaction never imports Library. Ports receive the draft and return the
 * bound state; callers keep ownership of the in-memory state and caches.
 */
/**
 * Structural reference to the committed history snapshot. Keeping it local
 * avoids a storage → history import (history type-imports Library, so that edge
 * would put the new transaction module back into the legacy cycle).
 */
export interface CommitRef {
  version: number;
  tasks: number;
  episodes: number;
  sum: string;
}

export type ForkRows = <T>(rows: T[]) => T[];
export type PlainValue = <T>(value: T) => T;

/** Phase reported by the transaction itself; callers must not infer it from error text. */
export type CommitPhase = 'metadata_written' | 'state_published';

export interface TransactionBookEntry {
  book: unknown;
  frontier: number;
  skip?: number;
  skipDeclaredAt?: number;
  serial?: unknown;
}

export interface TransactionState {
  books: TransactionBookEntry[];
  tasks: unknown[];
  episodes: unknown[];
}

export interface CommitPorts<S extends TransactionState> {
  file: string;
  /** Test/custom persistence branch: when present, history and metadata are untouched. */
  write?: (file: string, state: S) => void;
  prepareHistory(draft: S): CommitRef;
  beforeMetadataCommit?(): void;
  writeMetadata(draft: S, ref: CommitRef): void;
  /** Called by the transaction after the atomic metadata write commits. */
  onPhase?(phase: CommitPhase): void;
  /** Publish the new history reference immediately after the metadata write. */
  publishReference?(ref: CommitRef): void;
  bindHistory(draft: S, ref: CommitRef): S;
  /** Publish the bound in-memory state before cleanup, matching the original order. */
  publishState?(state: S): void;
  commitHistory(ref: CommitRef): void;
}

export interface CommitResult<S> {
  state: S;
  historyRef?: CommitRef;
  customWrite: boolean;
}

/**
 * Build a copy-on-write draft. Other state is deep-cloned; books keep their
 * Book object by reference and only the entry wrapper is copied, matching the
 * previous Library behavior that avoided cloning full novel text.
 */
export function createLibraryDraft<S extends TransactionState>(state: S, forkRows: ForkRows): S {
  const shell = structuredClone({ ...state, books: [], tasks: [], episodes: [] }) as S;
  return {
    ...shell,
    tasks: forkRows(state.tasks) as S['tasks'],
    episodes: forkRows(state.episodes) as S['episodes'],
    books: state.books.map(entry => ({
      ...entry,
      book: entry.book,
      frontier: entry.frontier,
      ...(entry.skip ? { skip: entry.skip, ...(entry.skipDeclaredAt !== undefined ? { skipDeclaredAt: entry.skipDeclaredAt } : {}) } : {}),
      ...(entry.serial ? { serial: entry.serial } : {}),
    })) as S['books'],
  };
}

/** Run the exact persistence sequence and return the state the caller must bind. */
export function commitLibraryState<S extends TransactionState>(draft: S, ports: CommitPorts<S>): CommitResult<S> {
  if (ports.write) {
    ports.write(ports.file, draft);
    return { state: draft, customWrite: true };
  }
  const ref = ports.prepareHistory(draft);
  ports.beforeMetadataCommit?.();
  ports.writeMetadata(draft, ref);
  ports.onPhase?.('metadata_written');
  // The metadata already points at `ref`. Publish the reference and bound state
  // before cleanup so a throwing committed() cannot roll memory back.
  ports.publishReference?.(ref);
  const state = ports.bindHistory(draft, ref);
  ports.publishState?.(state);
  ports.onPhase?.('state_published');
  ports.commitHistory(ref);
  return { state, historyRef: ref, customWrite: false };
}

/** Match the previous return shape: plain history rows, cloned before leaving the library. */
export function finalizeTransactionResult<T>(result: T, plain: PlainValue): T {
  return structuredClone(plain(result));
}
