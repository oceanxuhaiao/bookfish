import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { digest } from '../../src/books.ts';
import { reviewSerialCommit } from '../../src/features/serial/rules.ts';
import { serialCatalogHash, type SerialRecord } from '../../src/serial-types.ts';
import type { CachedChapter, ChapterLink, SourceCatalog } from '../../src/source-types.ts';

const BOOK_URL = 'https://serial.test/book/1/';
const NOW = Date.parse('2026-12-13T04:00:00Z');
function link(id: string, order: number, title = `第${order}章`): ChapterLink { return { id, title, url: `${BOOK_URL}${order}/` }; }
function catalog(chapters: ChapterLink[], title = '受控连载'): SourceCatalog {
  const value: SourceCatalog = { adapter: 'controlled-serial-v1', bookUrl: BOOK_URL, title, author: '测试作者', declaredTotal: chapters.length,
    chapters, publicationStatus: 'ongoing', fetchedAt: new Date(NOW).toISOString(), hash: '', complete: true, pageCount: 1 };
  value.hash = serialCatalogHash(value);
  return value;
}
function serial(): SerialRecord {
  return { serialId: randomUUID(), editionEpoch: 1, contentVersion: 1, subscriptionRevision: 1,
    sourceId: 'controlled-serial-v1', sourceBookId: 'book/1', bookUrl: BOOK_URL,
    capabilities: { catalog: true, chapterContent: true, stableChapterId: true, chapterRevision: false, publicationStatus: true, cancellation: true, conditionalRequest: false, rateLimit: 'observed' },
    authorization: 'unknown', authorizationNote: '受控原创源', publicationEvidence: { status: 'ongoing', source: 'fixture', observedAt: new Date(NOW).toISOString(), note: '' },
    subscription: { enabled: true, intervalMinutes: 60, nextCheckAt: null, lastAttemptAt: null, lastSuccessfulCheckAt: null, failures: 0, backoffUntil: null },
    receipts: [], layout: [], lastCheck: null };
}
function chapter(index: number, text = '新章正文。'.repeat(100)): CachedChapter {
  return { index, text, hash: digest(text), fetchedAt: new Date(NOW).toISOString(), pages: [{ url: `${BOOK_URL}${index + 1}/`, hash: digest(`p-${index}`) }] };
}

const LINKS = [link('c1', 1), link('c2', 2)];
const BASE = catalog(LINKS);
const RECORD = serial();
const OK_INPUT = {
  serial: RECORD, cachedChapters: 2, base: BASE, expectedSubscriptionRevision: 1, expectedContentVersion: 1,
  baseCatalogHash: BASE.hash, catalog: catalog([...LINKS, link('c3', 3)]), chapters: [chapter(2)],
};

describe('C3 serial version review (pure)', () => {
  it('accepts only a contiguous tail of the accepted snapshot', () => {
    expect(reviewSerialCommit(OK_INPUT)).toEqual({ ok: true, start: 2 });
  });

  it('names every stale or conflicting precondition without mutating input', () => {
    expect(reviewSerialCommit({ ...OK_INPUT, expectedSubscriptionRevision: 0 })).toMatchObject({ ok: false, failure: 'subscription_changed', error: 'cancelled' });
    expect(reviewSerialCommit({ ...OK_INPUT, expectedContentVersion: 0 })).toMatchObject({ ok: false, failure: 'content_changed', error: 'cancelled' });
    expect(reviewSerialCommit({ ...OK_INPUT, baseCatalogHash: '0'.repeat(64) })).toMatchObject({ ok: false, failure: 'catalog_changed', error: 'cancelled' });
    expect(reviewSerialCommit({ ...OK_INPUT, catalog: catalog(LINKS, '换了书名') })).toMatchObject({ ok: false, failure: 'identity_changed', error: 'invalid_content' });
    expect(reviewSerialCommit({ ...OK_INPUT, catalog: catalog([LINKS[0]!]) })).toMatchObject({ ok: false, failure: 'catalog_shrank', error: 'invalid_content' });
    expect(reviewSerialCommit({ ...OK_INPUT, catalog: catalog([link('other', 1), LINKS[1]!]) })).toMatchObject({ ok: false, failure: 'prefix_changed', error: 'invalid_content' });
    expect(reviewSerialCommit({ ...OK_INPUT, catalog: catalog([link('c1', 1, '改名'), LINKS[1]!]) })).toMatchObject({ ok: false, failure: 'title_changed', error: 'invalid_content' });
    expect(reviewSerialCommit({ ...OK_INPUT, chapters: [{ ...chapter(0), index: 0 }] })).toMatchObject({ ok: false, failure: 'body_not_contiguous', error: 'invalid_content' });
    expect(reviewSerialCommit({ ...OK_INPUT, chapters: Array.from({ length: 21 }, (_, index) => chapter(index)) })).toMatchObject({ ok: false, failure: 'batch_too_large', error: 'limit' });
    expect(RECORD.contentVersion).toBe(1);
    expect(BASE.chapters).toHaveLength(2);
  });
});
