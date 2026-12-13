/**
 * Serial version review extracted from Library.commitSerialSync.
 *
 * The orchestrator fetches a catalog and bodies; this pure review decides
 * whether they still belong to the accepted snapshot. It never writes state and
 * never retries. Callers map the returned error class/message to SourceError.
 */
import { chapterId, SERIAL_PAGE_LIMIT, type SerialRecord } from '../../serial-types.ts';
import type { CachedChapter, SourceCatalog } from '../../source-types.ts';

export type SerialReviewFailure =
  | 'subscription_changed' | 'content_changed' | 'catalog_changed'
  | 'identity_changed' | 'catalog_shrank' | 'prefix_changed'
  | 'title_changed' | 'batch_too_large' | 'body_not_contiguous';

export type SerialReview =
  | { ok: true; start: number }
  | { ok: false; failure: SerialReviewFailure; error: 'cancelled' | 'invalid_content' | 'limit'; message: string };

export interface SerialReviewInput {
  serial: SerialRecord;
  cachedChapters: number;
  base: SourceCatalog;
  expectedSubscriptionRevision: number;
  expectedContentVersion: number;
  baseCatalogHash: string;
  catalog: SourceCatalog;
  chapters: readonly CachedChapter[];
}

export function reviewSerialCommit(input: SerialReviewInput): SerialReview {
  if (input.serial.subscriptionRevision !== input.expectedSubscriptionRevision) {
    return { ok: false, failure: 'subscription_changed', error: 'cancelled', message: 'Serial subscription changed during the check' };
  }
  if (input.serial.contentVersion !== input.expectedContentVersion) {
    return { ok: false, failure: 'content_changed', error: 'cancelled', message: 'Serial content changed during the check' };
  }
  if (input.base.hash !== input.baseCatalogHash) {
    return { ok: false, failure: 'catalog_changed', error: 'cancelled', message: 'Serial catalog changed during the check' };
  }
  if (input.catalog.bookUrl !== input.base.bookUrl || input.catalog.title !== input.base.title || input.catalog.author !== input.base.author) {
    return { ok: false, failure: 'identity_changed', error: 'invalid_content', message: 'Serial catalog identity changed' };
  }
  if (input.catalog.chapters.length < input.base.chapters.length) {
    return { ok: false, failure: 'catalog_shrank', error: 'invalid_content', message: 'Serial catalog shrank' };
  }
  for (let index = 0; index < input.base.chapters.length; index++) {
    const accepted = input.base.chapters[index]!, next = input.catalog.chapters[index]!;
    if (chapterId(accepted) !== chapterId(next) || accepted.url !== next.url || (accepted.revision ?? null) !== (next.revision ?? null)) {
      return { ok: false, failure: 'prefix_changed', error: 'invalid_content', message: 'Serial catalog is not a strict prefix of the accepted snapshot' };
    }
    if (accepted.title !== next.title) {
      return { ok: false, failure: 'title_changed', error: 'invalid_content', message: 'Serial chapter titles changed; this snapshot needs explicit review' };
    }
  }
  if (input.chapters.length > SERIAL_PAGE_LIMIT) {
    return { ok: false, failure: 'batch_too_large', error: 'limit', message: 'Serial batch exceeds the 20-chapter limit' };
  }
  for (let index = 0; index < input.chapters.length; index++) {
    const chapter = input.chapters[index]!;
    if (chapter.index !== input.cachedChapters + index || chapter.index >= input.catalog.chapters.length) {
      return { ok: false, failure: 'body_not_contiguous', error: 'invalid_content', message: 'Serial body batch is not the next contiguous range' };
    }
  }
  return { ok: true, start: input.cachedChapters };
}
