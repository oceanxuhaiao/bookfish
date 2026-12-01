import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Library } from '../src/library.ts';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as any;
const FIXTURES = join(import.meta.dirname, 'fixtures', 'review-legacy-digest');
const dirs: string[] = [];
const libs: Library[] = [];

interface Fixture {
  dir: string; lib?: Library; raw: any; manifest: any;
  libraryPath: string; historyPath: string; originalLibrary: Buffer; originalHistory: Buffer;
}
function copyFixture(name: 'origin-0.26.15' | 'migrated-0.27.1'): Fixture {
  const source = join(FIXTURES, name);
  const dir = mkdtempSync(join(tmpdir(), `bookfish-legacy-${name}-`));
  dirs.push(dir);
  mkdirSync(join(dir, 'bookfish'), { recursive: true });
  const libraryPath = join(dir, 'bookfish', 'library.json');
  const historyPath = join(dir, 'bookfish', 'history.sqlite');
  const originalLibrary = readFileSync(join(source, 'bookfish', 'library.json'));
  const originalHistory = readFileSync(join(source, 'bookfish', 'history.sqlite'));
  writeFileSync(libraryPath, originalLibrary);
  writeFileSync(historyPath, originalHistory);
  return { dir, raw: JSON.parse(originalLibrary.toString('utf8')), manifest: JSON.parse(readFileSync(join(source, 'manifest.json'), 'utf8')),
    libraryPath, historyPath, originalLibrary, originalHistory };
}
function open(fixture: Fixture): Library {
  const lib = new Library({ dataDir: fixture.dir });
  fixture.lib = lib; libs.push(lib); lib.open(); return lib;
}
function stateOf(lib: Library): any { return JSON.parse(JSON.parse(lib.export()).payload); }
function jobOf(fixture: Fixture, requestId: string): any { return fixture.raw.reviewJobs.find((job: any) => job.requestId === requestId); }
function reviewOf(fixture: Fixture, jobId: string): any { return fixture.raw.reviews.find((review: any) => review.jobId === jobId); }
function bookOf(fixture: Fixture, key: string): any { return fixture.raw.books.find((entry: any) => entry.book.key === key); }
function digestOf(key: string, snapshot: any): string { return createHash('sha256').update(JSON.stringify([key, snapshot.frontier, snapshot.sourceHash, snapshot.episodeIds])).digest('hex'); }
function snapshots(state: any) {
  return { jobs: state.reviewJobs.map((job: any) => ({ id: job.id, snapshot: job.snapshot, snapshotV2: job.snapshotV2 ?? null })),
    reviews: state.reviews.map((review: any) => ({ id: review.id, snapshot: review.snapshot, snapshotV2: review.snapshotV2 ?? null })) };
}
function expectUnverifiable(fixture: Fixture, job: any, review: any): Error {
  let error: unknown;
  try { open(fixture); } catch (caught) { error = caught; }
  expect(error).toBeInstanceOf(Error);
  const message = (error as Error).message;
  expect(message).toMatch(/LEGACY_REVIEW_SNAPSHOT_UNVERIFIABLE/);
  expect(message).toContain(`jobId=${job.id}`);
  expect(message).toContain(`reviewId=${review.id}`);
  expect(message).toContain(`bookKey=${job.bookKey}`);
  expect(message).not.toContain(review.text.slice(0, 20));
  return error as Error;
}

afterEach(() => {
  for (const lib of libs.splice(0)) { try { lib.close(); } catch { /* an expected failed open may already be closed */ } }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('real legacy library: origin 0.26.15', () => {
  it('L01 recovers a zero-episode historical article and verifies its legacy digest', () => {
    const fixture = copyFixture('origin-0.26.15');
    const job = jobOf(fixture, 'legacy-a-v1'); const review = reviewOf(fixture, job.id);
    const lib = open(fixture); const state = stateOf(lib); const afterJob = state.reviewJobs.find((entry: any) => entry.id === job.id);
    expect(job.snapshotV2).toBeUndefined();
    expect(afterJob.snapshotV2.sourceHash).toBe(bookOf(fixture, job.bookKey).book.sourceHash);
    expect(afterJob.snapshotV2.episodeIds).toEqual([]);
    expect(digestOf(job.bookKey, afterJob.snapshotV2)).toBe(job.snapshot);
    const after = lib.review(review.id).review;
    expect(after.text).toBe(review.text);
    expect(after.episodeIds).toEqual([]);
    expect(after.snapshotV2).toEqual(afterJob.snapshotV2);
    expect(lib.list()).toHaveLength(2);
  });

  it('L02 recovers a historical article with an episode and verifies its legacy digest', () => {
    const fixture = copyFixture('origin-0.26.15');
    const job = jobOf(fixture, 'legacy-b-v1'); const review = reviewOf(fixture, job.id);
    const prefix = fixture.manifest.prefixes['legacy-b-v1'];
    const lib = open(fixture); const state = stateOf(lib); const afterJob = state.reviewJobs.find((entry: any) => entry.id === job.id);
    expect(afterJob.snapshotV2.sourceHash).toBe(bookOf(fixture, job.bookKey).book.sourceHash);
    expect(afterJob.snapshotV2.episodeIds).toEqual(prefix);
    expect(digestOf(job.bookKey, afterJob.snapshotV2)).toBe(job.snapshot);
    expect(lib.review(review.id).review.episodeIds).toEqual(prefix);
    expect(fixture.manifest.laterEpisodes.b.every((id: string) => !afterJob.snapshotV2.episodeIds.includes(id))).toBe(true);
  });

  it('L04 verifies a non-null historical sourceHash against the immutable book', () => {
    const fixture = copyFixture('origin-0.26.15');
    const job = jobOf(fixture, 'legacy-b-v1');
    const lib = open(fixture); const afterJob = stateOf(lib).reviewJobs.find((entry: any) => entry.id === job.id);
    expect(afterJob.snapshotV2.sourceHash).not.toBeNull();
    expect(afterJob.snapshotV2.sourceHash).toBe(bookOf(fixture, job.bookKey).book.sourceHash);
    expect(digestOf(job.bookKey, afterJob.snapshotV2)).toBe(job.snapshot);
  });

  it('L05 restores exactly the historical episode prefix, not later records', () => {
    const fixture = copyFixture('origin-0.26.15'); const lib = open(fixture); const state = stateOf(lib);
    for (const [requestId, prefix] of Object.entries(fixture.manifest.prefixes) as Array<[string, string[]]>) {
      const job = jobOf(fixture, requestId); const afterJob = state.reviewJobs.find((entry: any) => entry.id === job.id);
      expect(afterJob.snapshotV2.episodeIds).toEqual(prefix);
    }
    const aLater = fixture.manifest.laterEpisodes.a;
    const aJob = state.reviewJobs.find((entry: any) => entry.requestId === 'legacy-a-v1');
    expect(aLater.every((id: string) => !aJob.snapshotV2.episodeIds.includes(id))).toBe(true);
  });

  it('L06 later episodes do not change the old snapshot or citation', () => {
    const fixture = copyFixture('origin-0.26.15'); const lib = open(fixture); const state = stateOf(lib);
    const aJob = state.reviewJobs.find((entry: any) => entry.requestId === 'legacy-a-v1');
    const bJob = state.reviewJobs.find((entry: any) => entry.requestId === 'legacy-b-v1');
    expect(aJob.snapshotV2.episodeIds).toEqual([]);
    expect(bJob.snapshotV2.episodeIds).toEqual(fixture.manifest.prefixes['legacy-b-v1']);
    expect(fixture.manifest.laterEpisodes.a.every((id: string) => !aJob.snapshotV2.episodeIds.includes(id))).toBe(true);
    expect(fixture.manifest.laterEpisodes.b.every((id: string) => !bJob.snapshotV2.episodeIds.includes(id))).toBe(true);
    expect(state.reviews).toHaveLength(2);
  });

  it('L07 reopening produces the same verified snapshots', () => {
    const fixture = copyFixture('origin-0.26.15'); const lib = open(fixture);
    const first = snapshots(stateOf(lib));
    lib.close(); lib.open();
    const second = snapshots(stateOf(lib));
    expect(second).toEqual(first);
    expect(lib.reviews(fixture.manifest.books.a.key).versions.map((entry: any) => entry.version)).toEqual([1]);
    expect(lib.reviews(fixture.manifest.books.b.key).versions.map((entry: any) => entry.version)).toEqual([1]);
  });
});

describe('real legacy library: migrated 0.27.1', () => {
  it('L03 proves and repairs a null sourceHash using the historical digest', () => {
    const fixture = copyFixture('migrated-0.27.1');
    const job = jobOf(fixture, 'legacy-a-v1'); const review = reviewOf(fixture, job.id);
    expect(job.snapshotV2.sourceHash).toBeNull();
    expect(review.snapshotV2.sourceHash).toBeNull();
    const lib = open(fixture); const state = stateOf(lib); const afterJob = state.reviewJobs.find((entry: any) => entry.id === job.id);
    const afterReview = lib.review(review.id).review;
    expect(afterJob.snapshotV2.sourceHash).toBe(bookOf(fixture, job.bookKey).book.sourceHash);
    expect(digestOf(job.bookKey, afterJob.snapshotV2)).toBe(job.snapshot);
    expect(afterReview.episodeIds).toEqual([]);
    expect(afterReview.title).toBe(review.title);
    expect(afterReview.text).toBe(review.text);
    expect(afterReview.snapshotV2).toEqual(afterJob.snapshotV2);
  });

  it('L08 a repaired migrated snapshot is stable on the next open', () => {
    const fixture = copyFixture('migrated-0.27.1'); const lib = open(fixture);
    const first = snapshots(stateOf(lib));
    lib.close(); lib.open();
    const second = snapshots(stateOf(lib));
    expect(second).toEqual(first);
    expect(lib.reviews(fixture.manifest.books.a.key).versions.map((entry: any) => entry.version)).toEqual([1]);
    expect(lib.reviews(fixture.manifest.books.b.key).versions.map((entry: any) => entry.version)).toEqual([1]);
    expect(stateOf(lib).reviews).toHaveLength(2);
  });
});

describe('legacy digest tampering', () => {
  it('T01 rejects a modified job.snapshot', () => {
    const fixture = copyFixture('origin-0.26.15'); const job = jobOf(fixture, 'legacy-a-v1'); const review = reviewOf(fixture, job.id);
    job.snapshot = '0'.repeat(64); writeFileSync(fixture.libraryPath, JSON.stringify(fixture.raw));
    expectUnverifiable(fixture, job, review);
  });

  it('T02 rejects a modified review.snapshot', () => {
    const fixture = copyFixture('origin-0.26.15'); const job = jobOf(fixture, 'legacy-a-v1'); const review = reviewOf(fixture, job.id);
    review.snapshot = '1'.repeat(64); writeFileSync(fixture.libraryPath, JSON.stringify(fixture.raw));
    expect(() => open(fixture)).toThrow(/Invalid review version|snapshot/i);
  });

  it('T03 rejects both snapshots changed to the same wrong value', () => {
    const fixture = copyFixture('origin-0.26.15'); const job = jobOf(fixture, 'legacy-a-v1'); const review = reviewOf(fixture, job.id);
    const wrong = '2'.repeat(64); job.snapshot = wrong; review.snapshot = wrong;
    writeFileSync(fixture.libraryPath, JSON.stringify(fixture.raw));
    expectUnverifiable(fixture, job, review);
  });

  it('T04 rejects a modified historical sourceHash', () => {
    const fixture = copyFixture('migrated-0.27.1'); const job = jobOf(fixture, 'legacy-a-v1'); const review = reviewOf(fixture, job.id);
    job.snapshotV2.sourceHash = 'f'.repeat(64); writeFileSync(fixture.libraryPath, JSON.stringify(fixture.raw));
    expectUnverifiable(fixture, job, review);
  });

  it('T04b rejects a modified book sourceHash used by the legacy algorithm', () => {
    const fixture = copyFixture('origin-0.26.15'); const key = fixture.manifest.books.a.key;
    bookOf(fixture, key).book.sourceHash = 'b'.repeat(64);
    writeFileSync(fixture.libraryPath, JSON.stringify(fixture.raw));
    expect(() => open(fixture)).toThrow(/LEGACY_REVIEW_SNAPSHOT_UNVERIFIABLE|sourceHash|digest|Book content or index is inconsistent/i);
  });

  it('T05 rejects a modified frontier', () => {
    const fixture = copyFixture('migrated-0.27.1'); const job = jobOf(fixture, 'legacy-a-v1'); const review = reviewOf(fixture, job.id);
    job.snapshotV2.frontier = 1; writeFileSync(fixture.libraryPath, JSON.stringify(fixture.raw));
    expectUnverifiable(fixture, job, review);
  });

  it('T06 rejects modified snapshot episodeIds', () => {
    const fixture = copyFixture('migrated-0.27.1'); const job = jobOf(fixture, 'legacy-b-v1'); const review = reviewOf(fixture, job.id);
    job.snapshotV2.episodeIds = []; writeFileSync(fixture.libraryPath, JSON.stringify(fixture.raw));
    expectUnverifiable(fixture, job, review);
  });

  it('T07 rejects a modified episodeCount', () => {
    const fixture = copyFixture('origin-0.26.15'); const job = jobOf(fixture, 'legacy-b-v1'); const review = reviewOf(fixture, job.id);
    job.episodeCount = 0; writeFileSync(fixture.libraryPath, JSON.stringify(fixture.raw));
    expectUnverifiable(fixture, job, review);
  });

  it('T08 rejects deleting a historical episode prefix row', () => {
    const fixture = copyFixture('origin-0.26.15');
    const episodeId = fixture.manifest.prefixes['legacy-b-v1'][0];
    const db = new DatabaseSync(fixture.historyPath);
    db.prepare('DELETE FROM history WHERE kind=? AND id=?').run('episodes', episodeId); db.close();
    expect(() => open(fixture)).toThrow(/history|snapshot|checksum|missing|inconsistent/i);
  });

  it('T09 rejects a broken episode sequence index', () => {
    const fixture = copyFixture('origin-0.26.15');
    const db = new DatabaseSync(fixture.historyPath);
    db.prepare('UPDATE history SET sequence=0 WHERE kind=? AND bookKey=?').run('episodes', fixture.manifest.books.b.key); db.close();
    expect(() => open(fixture)).toThrow(/history|index|checksum|corrupt|invalid/i);
  });

  it('T10 rejects incomplete rangesSeen', () => {
    const fixture = copyFixture('origin-0.26.15'); const job = jobOf(fixture, 'legacy-a-v1'); const review = reviewOf(fixture, job.id);
    job.rangesSeen = job.rangesSeen.slice(0, -1); writeFileSync(fixture.libraryPath, JSON.stringify(fixture.raw));
    expectUnverifiable(fixture, job, review);
  });

  it('T11 rejects an episode from another book', () => {
    const fixture = copyFixture('origin-0.26.15'); const job = jobOf(fixture, 'legacy-a-v1'); const review = reviewOf(fixture, job.id);
    review.episodeIds = [fixture.manifest.prefixes['legacy-b-v1'][0]];
    writeFileSync(fixture.libraryPath, JSON.stringify(fixture.raw));
    expect(() => open(fixture)).toThrow(/exact revision|snapshot|cite/i);
  });

  it('T12 rejects an episode recorded after the historical snapshot', () => {
    const fixture = copyFixture('origin-0.26.15'); const job = jobOf(fixture, 'legacy-a-v1'); const review = reviewOf(fixture, job.id);
    review.episodeIds = [fixture.manifest.laterEpisodes.a[0]];
    writeFileSync(fixture.libraryPath, JSON.stringify(fixture.raw));
    expect(() => open(fixture)).toThrow(/snapshot|cite|later/i);
  });
});

describe('legacy verification atomicity', () => {
  it('does not persist partial snapshot repairs when verification fails', () => {
    const fixture = copyFixture('origin-0.26.15');
    // Normalize once so schema 6 -> 8 migration is not part of the measured
    // failure; the verification failure itself must not write anything.
    const first = open(fixture); first.close();
    const normalizedLibrary = readFileSync(fixture.libraryPath);
    const state = JSON.parse(normalizedLibrary.toString('utf8'));
    for (const entry of state.reviewJobs) delete entry.snapshotV2;
    for (const entry of state.reviews) delete entry.snapshotV2;
    state.reviewJobs.find((entry: any) => entry.requestId === 'legacy-a-v1').snapshot = 'a'.repeat(64);
    const tampered = Buffer.from(JSON.stringify(state));
    writeFileSync(fixture.libraryPath, tampered);
    const historyBefore = readFileSync(fixture.historyPath);
    expect(() => open(fixture)).toThrow(/LEGACY_REVIEW_SNAPSHOT_UNVERIFIABLE/);
    const afterLibrary = readFileSync(fixture.libraryPath);
    const afterHistory = readFileSync(fixture.historyPath);
    expect(afterLibrary.equals(tampered)).toBe(true);
    expect(afterHistory.equals(historyBefore)).toBe(true);
    const parsed = JSON.parse(afterLibrary.toString('utf8'));
    expect(parsed.reviewJobs.every((entry: any) => entry.snapshotV2 === undefined)).toBe(true);
    expect(parsed.reviews).toHaveLength(state.reviews.length);
    // Restoring the normalized library still opens normally.
    writeFileSync(fixture.libraryPath, normalizedLibrary);
    const restored = new Library({ dataDir: fixture.dir }); libs.push(restored); restored.open();
    expect(restored.reviews(fixture.manifest.books.a.key).versions).toHaveLength(1);
    expect(restored.reviews(fixture.manifest.books.b.key).versions).toHaveLength(1);
  });
});
