import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Library } from '../../src/library.ts';
import { Diagnostics } from '../../src/diagnostics/trace.ts';
import { BOOKFISH_DEFAULTS } from '../../src/config.ts';
import { ReadingSharing } from '../../src/sharing.ts';
import { PlanCoordinator } from '../../src/plan-coordinator.ts';
import { digest } from '../../src/books.ts';
import { serialCatalogHash, type SerialRecord } from '../../src/serial-types.ts';
import type { CachedChapter, ChapterLink, SourceCatalog } from '../../src/source-types.ts';

let dir: string;
let diagnostics: Diagnostics;
const stores: Library[] = [];
const NOW = Date.parse('2026-12-13T04:00:00Z');
const TEXT = '第一章 海风\n\n海边的灯塔亮了起来。' + '风。'.repeat(600) + '\n第二章 归来\n' + '归'.repeat(600);

function open(): Library {
  const store = new Library({ dataDir: dir, now: () => NOW, diagnostics });
  stores.push(store);
  store.open();
  return store;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bookfish-r2-chains-'));
  diagnostics = new Diagnostics({ debug: true });
});
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('R2 diagnostics on the remaining business chains', () => {
  it('locates a review transition failure', () => {
    const store = open();
    const book = store.import({ filename: 'r.txt', title: '未读完', base64: Buffer.from(TEXT).toString('base64') }).book;
    store.select(book.key);
    expect(() => store.beginReview({ bookKey: book.key, requestId: 'too-early' })).toThrow(/fully and continuously confirmed/);
    expect(diagnostics.snapshot().at(-1)).toMatchObject({
      operation: 'review.begin', module: 'reviews', step: 'begin', outcome: 'failed', commitState: 'before',
    });
  });

  it('locates a serial commit failure', () => {
    const store = open();
    const bookUrl = 'https://serial.test/book/1/';
    const link = (id: string, order: number): ChapterLink => ({ id, title: `第${order}章`, url: `${bookUrl}${order}/` });
    const catalog: SourceCatalog = { adapter: 'controlled-serial-v1', bookUrl, title: '受控连载', author: '测试作者', declaredTotal: 1,
      chapters: [link('c1', 1)], publicationStatus: 'ongoing', fetchedAt: new Date(NOW).toISOString(), hash: '', complete: true, pageCount: 1 };
    catalog.hash = serialCatalogHash(catalog);
    const body = (index: number, text: string): CachedChapter => ({ index, text, hash: digest(text), fetchedAt: new Date(NOW).toISOString(), pages: [{ url: `${bookUrl}${index + 1}/`, hash: digest(`p-${index}`) }] });
    const serial: SerialRecord = { serialId: randomUUID(), editionEpoch: 1, contentVersion: 1, subscriptionRevision: 1,
      sourceId: 'controlled-serial-v1', sourceBookId: 'book/1', bookUrl,
      capabilities: { catalog: true, chapterContent: true, stableChapterId: true, chapterRevision: false, publicationStatus: true, cancellation: true, conditionalRequest: false, rateLimit: 'observed' },
      authorization: 'unknown', authorizationNote: '受控原创源', publicationEvidence: { status: 'ongoing', source: 'fixture', observedAt: new Date(NOW).toISOString(), note: '' },
      subscription: { enabled: true, intervalMinutes: 60, nextCheckAt: null, lastAttemptAt: null, lastSuccessfulCheckAt: null, failures: 0, backoffUntil: null },
      receipts: [], layout: [], lastCheck: null };
    const created = store.createSerial({ catalog, serial, chapters: [body(0, '海风把灯吹灭。'.repeat(100))] }, store.generation());
    store.select(created.book.key);
    expect(() => store.commitSerialSync({
      bookKey: created.book.key, expectedSubscriptionRevision: 0, expectedContentVersion: 1,
      baseCatalogHash: catalog.hash, catalog, chapters: [],
      publicationEvidence: { status: 'ongoing', source: 'fixture', observedAt: new Date(NOW).toISOString(), note: '' },
      receipt: { jobId: randomUUID(), status: 'succeeded', error: null },
    })).toThrow(/subscription changed/);
    expect(diagnostics.snapshot().at(-1)).toMatchObject({ operation: 'serial.commit', module: 'serial', step: 'commit', outcome: 'failed', commitState: 'before' });
  });

  it('locates sharing proposal and plan advancement failures', () => {
    const fakeLibrary = {
      dir,
      status: () => { throw new Error('library status unavailable'); },
      episode: () => { throw new Error('library episode unavailable'); },
    } as unknown as Library;
    const sharing = new ReadingSharing(fakeLibrary, BOOKFISH_DEFAULTS, 'Asia/Shanghai', () => NOW, diagnostics);
    expect(() => sharing.propose({ episodeId: 'episode-1', text: '一句话。' })).toThrow(/Sharing not mounted/);
    expect(diagnostics.snapshot().at(-1)).toMatchObject({ operation: 'sharing.propose', module: 'sharing', step: 'propose', outcome: 'failed' });

    const plan = new PlanCoordinator(fakeLibrary, () => NOW, diagnostics);
    expect(() => plan.attempt({ routine: null, restUntil: null, active: undefined })).toThrow(/library status unavailable/);
    expect(diagnostics.snapshot().at(-1)).toMatchObject({ operation: 'plan.advance', module: 'plans', step: 'advance', outcome: 'failed' });
  });
});
