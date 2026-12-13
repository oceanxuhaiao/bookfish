import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Library } from '../../src/library.ts';
import { digest } from '../../src/books.ts';
import { serialCatalogHash, type SerialRecord } from '../../src/serial-types.ts';
import type { CachedChapter, ChapterLink, SourceCatalog } from '../../src/source-types.ts';

let dir: string;
let now: number;
const stores: Library[] = [];
const BOOK_URL = 'https://serial.test/book/1/';

function open(): Library {
  const lib = new Library({ dataDir: dir, now: () => now });
  stores.push(lib);
  lib.open();
  return lib;
}
function link(id: string, order: number): ChapterLink { return { id, title: `第${order}章`, url: `${BOOK_URL}${order}/` }; }
function catalog(chapters: ChapterLink[], title = '受控连载'): SourceCatalog {
  const value: SourceCatalog = { adapter: 'controlled-serial-v1', bookUrl: BOOK_URL, title, author: '测试作者', declaredTotal: chapters.length,
    chapters, publicationStatus: 'ongoing', fetchedAt: new Date(now).toISOString(), hash: '', complete: true, pageCount: 1 };
  value.hash = serialCatalogHash(value);
  return value;
}
function record(): SerialRecord {
  return { serialId: randomUUID(), editionEpoch: 1, contentVersion: 1, subscriptionRevision: 1,
    sourceId: 'controlled-serial-v1', sourceBookId: 'book/1', bookUrl: BOOK_URL,
    capabilities: { catalog: true, chapterContent: true, stableChapterId: true, chapterRevision: false, publicationStatus: true, cancellation: true, conditionalRequest: false, rateLimit: 'observed' },
    authorization: 'unknown', authorizationNote: '受控原创源', publicationEvidence: { status: 'ongoing', source: 'fixture', observedAt: new Date(now).toISOString(), note: '' },
    subscription: { enabled: true, intervalMinutes: 60, nextCheckAt: null, lastAttemptAt: null, lastSuccessfulCheckAt: null, failures: 0, backoffUntil: null },
    receipts: [], layout: [], lastCheck: null };
}
function body(index: number, text: string): CachedChapter {
  return { index, text, hash: digest(text), fetchedAt: new Date(now).toISOString(), pages: [{ url: `${BOOK_URL}${index + 1}/`, hash: digest(`page-${index}`) }] };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bookfish-c3-serial-'));
  now = Date.parse('2026-12-13T04:00:00Z');
});
afterEach(() => {
  for (const lib of stores.splice(0)) lib.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('C3 serial commit gates reject late or conflicting results', () => {
  it('keeps version, subscription, catalog identity and chapter order as commit preconditions', () => {
    const lib = open();
    const links = [link('c1', 1), link('c2', 2)];
    const base = catalog(links);
    const created = lib.createSerial({ catalog: base, serial: record(), chapters: [body(0, '海风把灯吹灭。'.repeat(200))] }, lib.generation());
    const key = created.book.key;
    lib.select(key);
    const current = lib.serialSubscription(key)!;
    const receipt = { jobId: randomUUID(), status: 'succeeded' as const, error: null };
    const evidence = { status: 'ongoing' as const, source: 'fixture', observedAt: new Date(now).toISOString(), note: '' };
    const commit = (overrides: Partial<Parameters<Library['commitSerialSync']>[0]>) => lib.commitSerialSync({
      bookKey: key, expectedSubscriptionRevision: current.subscriptionRevision, expectedContentVersion: current.contentVersion,
      baseCatalogHash: base.hash, catalog: base, chapters: [body(1, '新的章节正文。'.repeat(200))],
      publicationEvidence: evidence, receipt, ...overrides,
    });

    expect(() => commit({ expectedSubscriptionRevision: current.subscriptionRevision - 1 })).toThrow('Serial subscription changed during the check');
    expect(() => commit({ expectedContentVersion: current.contentVersion - 1 })).toThrow('Serial content changed during the check');
    expect(() => commit({ baseCatalogHash: '0'.repeat(64) })).toThrow('Serial catalog changed during the check');
    expect(() => commit({ catalog: catalog(links.slice(0, 1)) })).toThrow('Serial catalog shrank');
    expect(() => commit({ catalog: catalog(links, '换了书名') })).toThrow('Serial catalog identity changed');
    expect(() => commit({ chapters: [{ ...body(1, '错位章节。'), index: 3 }] })).toThrow(/contiguous|body batch/);

    // None of the rejected attempts changed the accepted snapshot.
    expect(lib.serialSubscription(key)).toMatchObject({ contentVersion: 1, subscriptionRevision: 1 });
    expect(lib.list().find(book => book.key === key)!.serial!.cachedChapters).toBe(1);
    expect(lib.status().current!.complete).toBe(false);

    const accepted = commit({});
    expect(accepted.receipt.status).toBe('succeeded');
    expect(lib.serialSubscription(key)!.contentVersion).toBe(2);
    expect(lib.list().find(book => book.key === key)!.serial!.cachedChapters).toBe(2);
    expect(lib.status().current!.complete).toBe(false);

    // A result built on the old catalog/version is late and must not be applied.
    const acceptedSnapshot = lib.serialSubscription(key)!;
    expect(() => lib.commitSerialSync({
      bookKey: key, expectedSubscriptionRevision: acceptedSnapshot.subscriptionRevision, expectedContentVersion: 1,
      baseCatalogHash: base.hash, catalog: base, chapters: [], publicationEvidence: evidence, receipt,
    })).toThrow('Serial content changed during the check');
    expect(lib.serialSubscription(key)!.contentVersion).toBe(2);
  });

  it('rejects a late result after the subscription revision changes', () => {
    const lib = open();
    const links = [link('c1', 1), link('c2', 2)];
    const base = catalog(links);
    const created = lib.createSerial({ catalog: base, serial: record(), chapters: [body(0, '海风把灯吹灭。'.repeat(200))] }, lib.generation());
    lib.select(created.book.key);
    const stale = lib.serialSubscription(created.book.key)!;
    lib.setSerialSubscription(created.book.key, true, 30);
    expect(() => lib.commitSerialSync({
      bookKey: created.book.key, expectedSubscriptionRevision: stale.subscriptionRevision, expectedContentVersion: stale.contentVersion,
      baseCatalogHash: base.hash, catalog: base, chapters: [body(1, '订阅变更后的章节。'.repeat(200))],
      publicationEvidence: { status: 'ongoing', source: 'fixture', observedAt: new Date(now).toISOString(), note: '' },
      receipt: { jobId: randomUUID(), status: 'succeeded', error: null },
    })).toThrow('Serial subscription changed during the check');
    expect(lib.serialSubscription(created.book.key)).toMatchObject({ contentVersion: 1, subscriptionRevision: stale.subscriptionRevision + 1 });
  });
});
