import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync } from 'node:fs';
import type { PathLike } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { Library } from '../src/library.ts';
import { ImportBatches } from '../src/import-batches.ts';
import { batchStagingName } from '../src/import-batch.ts';

/**
 * Fault injection for the cross-volume commit. Only renames and copies whose
 * destination is under the configured full-text folder are simulated; library
 * metadata writes and batch staging renames pass through.
 */
const faults = vi.hoisted(() => ({
  target: '' as string,
  renameCode: '' as string,
  copyCode: '' as string,
  copies: 0,
}));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const underTarget = (value: PathLike) => faults.target !== '' && String(value).startsWith(faults.target);
  return {
    ...actual,
    copyFileSync: ((from: PathLike, to: PathLike, mode?: number) => {
      if (!underTarget(to)) return actual.copyFileSync(from, to, mode);
      faults.copies += 1;
      if (faults.copyCode) {
        actual.writeFileSync(String(to), Buffer.from('partial copy'));
        throw Object.assign(new Error(`simulated ${faults.copyCode}`), { code: faults.copyCode });
      }
      return actual.copyFileSync(from, to, mode);
    }) satisfies typeof actual.copyFileSync,
    renameSync: ((from: PathLike, to: PathLike) => {
      if (underTarget(to) && String(from).endsWith('.json.gz') && faults.renameCode) {
        throw Object.assign(new Error(`simulated ${faults.renameCode}`), { code: faults.renameCode });
      }
      return actual.renameSync(from, to);
    }) satisfies typeof actual.renameSync,
  };
});

let dir: string, lib: Library, batches: ImportBatches, time: number;
const now = () => time;

async function waitFor(predicate: () => boolean, label = 'condition', timeout = 40_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function putFile(batchId: string, itemId: string, bytes: Buffer): void {
  batches.stage(batchId, itemId, 0, bytes.toString('base64'));
}

function findItem(batchId: string, name: string) {
  const batch = lib.importBatches().find((row) => row.id === batchId)!;
  return batch.items.find((item) => item.name === name)!;
}

function settled(batchId: string): boolean {
  const batch = lib.importBatches().find((row) => row.id === batchId);
  return !!batch && (batch.status === 'completed' || batch.status === 'cancelled');
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bookfish-import-batch-'));
  time = Date.parse('2026-10-01T08:00:00Z');
  faults.target = ''; faults.renameCode = ''; faults.copyCode = ''; faults.copies = 0;
  lib = new Library({ dataDir: dir, now });
  lib.open();
  batches = new ImportBatches(lib, join(dir, 'transfers'), { now });
});
afterEach(async () => {
  await batches.shutdown();
  lib.close();
  rmSync(dir, { recursive: true, force: true });
});

const NOVEL = (title: string) => Buffer.from(`# ${title}\n\n` + '海边的风把鱼吹得很胖。'.repeat(400));

describe('batch import runs the existing single-file pipeline', () => {
  it('imports several files, keeps the shelf order and never queues reading', async () => {
    const batch = batches.create({ source: 'files' });
    batches.addItems(batch.id, [
      { name: '甲.txt', size: NOVEL('甲').length, title: '甲' },
      { name: '乙.txt', size: NOVEL('乙').length, title: '乙' },
      { name: '丙.txt', size: NOVEL('丙').length, title: '丙' },
    ]);
    for (const item of lib.importBatches()[0].items) putFile(batch.id, item.id, NOVEL(item.title));
    const before = lib.list().length;
    batches.start(batch.id);
    await waitFor(() => settled(batch.id), 'batch completion');
    const done = lib.importBatches().find((row) => row.id === batch.id)!;
    expect(done.status).toBe('completed');
    for(const book of lib.list()){expect(book.integrity?.state).toMatch(/^N[0-3]_/);expect(book.qualityReport?.reviewScope).toBeTruthy();expect(book.completeness?.completeBookStatus).toBe('UNVERIFIED');}
    expect(done.items.map((item) => item.status)).toEqual(['completed', 'completed', 'completed']);
    expect(done.items.every((item) => !!item.bookKey)).toBe(true);
    expect(lib.list().length).toBe(before + 3);
    // Importing is not planning: the plan stays empty until the user asks.
    expect(lib.planView().items).toEqual([]);
    expect(lib.status().current).toBeNull();
    // Staging bytes are reclaimed once the item settles.
    for (const item of done.items) expect(existsSync(join(dir, 'transfers', 'batches', batch.id, batchStagingName(item.id)))).toBe(false);
  });

  it('keeps N1/N2 semantics per file in one batch', async () => {
    const long = (label: string) => `${label}。`.repeat(120);
    const warning = `第一章 初见\n${long('海风吹过码头')}\n第二章 短讯\n她回来了。\n第三章 归途\n${long('船灯在远处亮起')}`;
    const uncertain = `第一章 初见\n${long('海风吹过码头')}\n第一章 另一版\n${long('潮水退去以后石阶上留下了信')}\n第三章 归途\n${long('船灯在远处亮起')}`;
    const batch = batches.create({ source: 'files' });
    batches.addItems(batch.id, [
      { name: 'warning.txt', size: Buffer.byteLength(warning), title: 'warning' },
      { name: 'uncertain.txt', size: Buffer.byteLength(uncertain), title: 'uncertain' },
    ]);
    for (const item of lib.importBatches()[0].items) putFile(batch.id, item.id, Buffer.from(item.name === 'warning.txt' ? warning : uncertain));
    batches.start(batch.id);
    await waitFor(() => settled(batch.id), 'batch completion');
    const done = lib.importBatches().find((row) => row.id === batch.id)!;
    expect(done.items.map((item) => item.status)).toEqual(['completed', 'completed']);
    const states = done.items.map((item) => lib.list().find((book) => book.key === item.bookKey)!.integrity?.state);
    expect(states).toEqual(['N1_WARNING', 'N2_UNCERTAIN']);
    for (const item of done.items) expect(lib.list().find((book) => book.key === item.bookKey)!.confirmedChars).toBe(0);
  });

  it('reports an identical revision as a duplicate instead of importing it twice', async () => {
    const text = NOVEL('重复本');
    const first = batches.create({ source: 'files' });
    batches.addItems(first.id, [{ name: '重复本.txt', size: text.length, title: '重复本' }]);
    putFile(first.id, lib.importBatches()[0].items[0].id, text);
    batches.start(first.id);
    await waitFor(() => settled(first.id), 'first import');
    const before = lib.list().length;

    const second = batches.create({ source: 'files' });
    batches.addItems(second.id, [{ name: '重复本.txt', size: text.length, title: '重复本' }]);
    putFile(second.id, lib.importBatches().at(-1)!.items[0].id, text);
    batches.start(second.id);
    await waitFor(() => settled(second.id), 'duplicate import');
    const done = lib.importBatches().at(-1)!;
    expect(done.items[0].status).toBe('completed');
    expect(done.items[0].duplicate).toBe('identical');
    expect(lib.list().length).toBe(before);
  });

  it('surfaces a rejected body as a failed item without stopping the others', async () => {
    const good = NOVEL('好本');
    const batch = batches.create({ source: 'files' });
    batches.addItems(batch.id, [
      { name: '好本.txt', size: good.length, title: '好本' },
      { name: '坏本.txt', size: 64, title: '坏本' },
    ]);
    const items = lib.importBatches()[0].items;
    putFile(batch.id, items[0].id, good);
    putFile(batch.id, items[1].id, Buffer.alloc(64,0));
    batches.start(batch.id);
    await waitFor(() => settled(batch.id), 'mixed batch');
    const done = lib.importBatches()[0];
    expect(done.items[0].status).toBe('completed');
    expect(done.items[1].status).toBe('failed');
    expect(done.items[1].error).toBeTruthy();
    expect(done.status).toBe('completed');
    for(const book of lib.list()){expect(book.integrity?.state).toMatch(/^N[0-3]_/);expect(book.qualityReport?.reviewScope).toBeTruthy();expect(book.completeness?.completeBookStatus).toBe('UNVERIFIED');}
  });

  it('cancels one waiting item and keeps importing the rest', async () => {
    const batch = batches.create({ source: 'files' });
    batches.addItems(batch.id, [
      { name: 'a.txt', size: NOVEL('a').length, title: 'a' },
      { name: 'b.txt', size: NOVEL('b').length, title: 'b' },
    ]);
    const items = lib.importBatches()[0].items;
    for (const item of items) putFile(batch.id, item.id, NOVEL(item.title));
    batches.start(batch.id);
    batches.cancelOne(batch.id, items[0].id);
    await waitFor(() => settled(batch.id), 'batch after cancelling one item');
    const done = lib.importBatches()[0];
    expect(done.items.map((item) => item.status).sort()).toEqual(['cancelled', 'completed']);
    // A cancelled item can rejoin the queue and finish from the same staged bytes.
    batches.retry(batch.id, items[0].id);
    await waitFor(() => lib.importBatches()[0].items[0].status === 'completed', 'retried item');
    expect(lib.importBatches()[0].items[0]).toMatchObject({ status: 'completed' });
  });

  it('recovers an interrupted batch after a restart and resumes the item whose bytes survived', async () => {
    const text = NOVEL('重启本');
    const batch = batches.create({ source: 'files' });
    batches.addItems(batch.id, [{ name: '重启本.txt', size: text.length, title: '重启本' }]);
    const item = lib.importBatches()[0].items[0];
    putFile(batch.id, item.id, text);
    // Simulate a process death in the middle of parsing.
    lib.updateImportBatch(batch.id, (draft) => {
      draft.status = 'running';
      draft.items[0].status = 'processing';
      draft.items[0].attempts = 1;
    });
    await batches.shutdown();
    lib.close();

    lib = new Library({ dataDir: dir, now });
    lib.open();
    batches = new ImportBatches(lib, join(dir, 'transfers'), { now });
    const report = batches.resume();
    // v1.2: resume() also reports how many ZIP archives needed recovery;
    // a plain files batch has none, so the new counter must stay at zero.
    expect(report).toEqual({ resumed: 1, reselect: 0, archives: 0 });
    await waitFor(() => settled(batch.id), 'resumed batch');
    const done = lib.importBatches()[0];
    expect(done.items[0].status).toBe('completed');
    expect(lib.list()).toHaveLength(1);
  });

  it('marks an interrupted batch for reselect when the staged bytes are gone', async () => {
    const text = NOVEL('丢字节');
    const batch = batches.create({ source: 'files' });
    batches.addItems(batch.id, [{ name: '丢字节.txt', size: text.length, title: '丢字节' }]);
    const item = lib.importBatches()[0].items[0];
    putFile(batch.id, item.id, text);
    lib.updateImportBatch(batch.id, (draft) => {
      draft.status = 'running';
      draft.items[0].status = 'validating';
    });
    unlinkSync(join(dir, 'transfers', 'batches', batch.id, batchStagingName(item.id)));
    await batches.shutdown();
    lib.close();

    lib = new Library({ dataDir: dir, now });
    lib.open();
    batches = new ImportBatches(lib, join(dir, 'transfers'), { now });
    expect(batches.resume()).toEqual({ resumed: 0, reselect: 1, archives: 0 });
    const done = lib.importBatches()[0];
    expect(done.items[0].status).toBe('needs_reselect');
    expect(done.items[0].error).toContain('重新选择');
    expect(done.items[0].attempts).toBe(0);
  });
});

describe('a folder or ZIP keeps the internal structure for grouping', () => {
  it('previews a folder split and refuses to auto-merge the parts', () => {
    const batch = batches.create({ source: 'folder' });
    batches.addItems(batch.id, [
      { name: '长篇小说/1.txt', size: 10, title: '长篇小说' },
      { name: '长篇小说/2.txt', size: 10, title: '长篇小说' },
      { name: '长篇小说/3.txt', size: 10, title: '长篇小说' },
    ]);
    const preview = batches.status(batch.id);
    expect(preview.count).toBe(3);
    expect(preview.groups).toHaveLength(1);
    expect(preview.groups[0]).toMatchObject({ mayBeSplitNovel: true, ambiguous: true });
    // Nothing was merged into the plan; the proposal is only a proposal.
    expect(lib.planView().items).toEqual([]);
  });

  it('imports the supported entries of a ZIP and reports the rest', async () => {
    const yazl = await import('yazl');
    const zipPath = join(dir, 'books.zip');
    const zip = new yazl.ZipFile();
    zip.addBuffer(NOVEL('卷一'), '系列/01 第一部.txt');
    zip.addBuffer(NOVEL('卷二'), '系列/02 第二部.txt');
    zip.addBuffer(Buffer.from('not a novel'), '系列/cover.jpg');
    zip.addBuffer(Buffer.from('hidden'), '__MACOSX/._01.txt');
    zip.end();
    await new Promise<void>((resolve, reject) => {
      const out = createWriteStream(zipPath);
      out.on('close', () => resolve()).on('error', reject);
      zip.outputStream.pipe(out);
    });

    const batch = batches.create({ source: 'zip' });
    batches.zipBegin(batch.id, { name: 'books.zip', size: statSync(zipPath).size });
    const bytes = readFileSync(zipPath);
    for (let offset = 0; offset < bytes.length; offset += 64 * 1024) {
      batches.zipChunk(batch.id, offset, bytes.subarray(offset, Math.min(offset + 64 * 1024, bytes.length)).toString('base64'));
    }
    const added = await batches.zipFinish(batch.id);
    expect(added.added.map((item) => item.name)).toEqual(['系列/01 第一部.txt', '系列/02 第二部.txt']);
    expect(added.unsupported).toEqual(['系列/cover.jpg']);
    const preview = batches.status(batch.id);
    expect(preview.count).toBe(2);
    batches.start(batch.id);
    await waitFor(() => settled(batch.id), 'zip batch');
    const done = lib.importBatches()[0];
    expect(done.items.map((item) => item.status)).toEqual(['completed', 'completed']);
    // The title comes from the entry name, exactly like a one-file import.
    expect(lib.list().map((book) => book.title).sort()).toEqual(['01 第一部', '02 第二部']);
  });
});

describe('the plan hand-off stays an explicit second step', () => {
  it('adds completed books to the plan only when asked, and groups them on request', async () => {
    const batch = batches.create({ source: 'folder' });
    batches.addItems(batch.id, [
      { name: '三部曲/01 第一部.txt', size: NOVEL('第一部').length, title: '三部曲 第一部' },
      { name: '三部曲/02 第二部.txt', size: NOVEL('第二部').length, title: '三部曲 第二部' },
    ]);
    for (const item of lib.importBatches()[0].items) putFile(batch.id, item.id, NOVEL(item.title.replace('三部曲 ', '')));
    batches.start(batch.id);
    await waitFor(() => settled(batch.id), 'batch before planning');
    expect(lib.planView().items).toEqual([]);

    const keys = lib.importBatches()[0].items.map((item) => item.bookKey!);
    const result = batches.applyToPlan(batch.id, [{ name: '三部曲', bookKeys: keys }]);
    expect(result.added).toBe(true);
    expect(lib.planView().items.map((item) => item.bookKey).sort()).toEqual([...keys].sort());
    expect(lib.planView().series.map((group) => group.name)).toEqual(['三部曲']);
    expect(lib.planView().series[0].count).toBe(2);
  });

  it('refuses to plan a batch that imported nothing', () => {
    const batch = batches.create({ source: 'files' });
    batches.addItems(batch.id, [{ name: 'a.txt', size: 8, title: 'a' }]);
    expect(batches.applyToPlan(batch.id)).toMatchObject({ added: false, bookKeys: [] });
  });
});

// ------------------------------------------------- cross-volume full-text folder

const blobsIn = (folder: string) => existsSync(folder)
  ? readdirSync(folder).filter((name) => /^[a-f0-9]{64}\.json\.gz$/.test(name))
  : [];
const tmpIn = (folder: string) => existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith('.tmp')) : [];

function targetFor(name: string): string {
  const target = join(dir, name);
  mkdirSync(target, { recursive: true });
  faults.target = resolve(target) + sep;
  return target;
}

async function openWith(textStoreDir: string): Promise<void> {
  await batches.shutdown();
  try { lib.close(); } catch { /* closed */ }
  lib = new Library({ dataDir: dir, textStoreDir, now });
  lib.open();
  batches = new ImportBatches(lib, join(dir, 'transfers'), { now });
}

describe('batch import into a full-text folder on another volume', () => {
  it('B01 imports a single book through the cross-device fallback', async () => {
    const target = targetFor('fulltext');
    await openWith(target);
    faults.renameCode = 'EXDEV';
    const text = NOVEL('单本');
    const batch = batches.create({ source: 'files' });
    batches.addItems(batch.id, [{ name: '单本.txt', size: text.length, title: '单本' }]);
    putFile(batch.id, lib.importBatches()[0].items[0].id, text);
    batches.start(batch.id);
    await waitFor(() => settled(batch.id), 'cross-volume single import');
    const done = lib.importBatches()[0];
    expect(done.items[0].status).toBe('completed');
    expect(lib.status().textStore.dir).toBe(resolve(target));
    expect(blobsIn(target)).toHaveLength(1);
    expect(faults.copies).toBe(1);
  });

  it('B02/B08 imports a whole batch and leaves no staging or temp leftovers', async () => {
    const target = targetFor('fulltext');
    await openWith(target);
    faults.renameCode = 'EXDEV';
    const titles = ['甲', '乙', '丙'];
    const batch = batches.create({ source: 'files' });
    batches.addItems(batch.id, titles.map((title) => ({ name: `${title}.txt`, size: NOVEL(title).length, title })));
    for (const item of lib.importBatches()[0].items) putFile(batch.id, item.id, NOVEL(item.title));
    batches.start(batch.id);
    await waitFor(() => settled(batch.id), 'cross-volume batch');
    const done = lib.importBatches()[0];
    expect(done.items.map((item) => item.status)).toEqual(['completed', 'completed', 'completed']);
    expect(blobsIn(target)).toHaveLength(3);
    expect(lib.list()).toHaveLength(3);
    // B08: only committed blobs remain in the full-text folder.
    expect(readdirSync(target).every((name) => /^[a-f0-9]{64}\.json\.gz$/.test(name))).toBe(true);
    expect(tmpIn(target)).toEqual([]);
    for (const item of done.items) {
      expect(existsSync(join(dir, 'transfers', 'batches', batch.id, batchStagingName(item.id)))).toBe(false);
    }
  });

  it('B03 recognises an identical revision instead of storing a second blob', async () => {
    const target = targetFor('fulltext');
    await openWith(target);
    faults.renameCode = 'EXDEV';
    const text = NOVEL('重复本');
    const first = batches.create({ source: 'files' });
    batches.addItems(first.id, [{ name: '重复本.txt', size: text.length, title: '重复本' }]);
    putFile(first.id, lib.importBatches()[0].items[0].id, text);
    batches.start(first.id);
    await waitFor(() => settled(first.id), 'first cross-volume import');
    const before = lib.list().length;

    const second = batches.create({ source: 'files' });
    batches.addItems(second.id, [{ name: '重复本.txt', size: text.length, title: '重复本' }]);
    putFile(second.id, lib.importBatches().at(-1)!.items[0].id, text);
    batches.start(second.id);
    await waitFor(() => settled(second.id), 'duplicate cross-volume import');
    const done = lib.importBatches().at(-1)!;
    expect(done.items[0].status).toBe('completed');
    expect(done.items[0].duplicate).toBe('identical');
    expect(lib.list().length).toBe(before);
    expect(blobsIn(target)).toHaveLength(1);
  });

  it('B04 keeps a failing item retryable without disturbing the others', async () => {
    const target = targetFor('fulltext');
    await openWith(target);
    faults.renameCode = 'EXDEV';
    const good = NOVEL('好本');
    const batch = batches.create({ source: 'files' });
    batches.addItems(batch.id, [
      { name: '好本.txt', size: good.length, title: '好本' },
      { name: '坏本.txt', size: 64, title: '坏本' },
    ]);
    const items = lib.importBatches()[0].items;
    putFile(batch.id, items[0].id, good);
    putFile(batch.id, items[1].id, Buffer.alloc(64,0));
    batches.start(batch.id);
    await waitFor(() => settled(batch.id), 'mixed cross-volume batch');
    const done = lib.importBatches()[0];
    expect(done.items[0].status).toBe('completed');
    expect(done.items[1].status).toBe('failed');
    expect(done.status).toBe('completed');
    for(const book of lib.list()){expect(book.integrity?.state).toMatch(/^N[0-3]_/);expect(book.qualityReport?.reviewScope).toBeTruthy();expect(book.completeness?.completeBookStatus).toBe('UNVERIFIED');}
    expect(blobsIn(target)).toHaveLength(1);
    // The failed item keeps its staged bytes for a manual retry.
    expect(existsSync(join(dir, 'transfers', 'batches', batch.id, batchStagingName(items[1].id)))).toBe(true);
  });

  it('B05 fails a cross-volume copy on ENOSPC, then retries from the staged bytes', async () => {
    const target = targetFor('fulltext');
    await openWith(target);
    faults.renameCode = 'EXDEV'; faults.copyCode = 'ENOSPC';
    const text = NOVEL('重试本');
    const batch = batches.create({ source: 'files' });
    batches.addItems(batch.id, [{ name: '重试本.txt', size: text.length, title: '重试本' }]);
    const item = lib.importBatches()[0].items[0];
    putFile(batch.id, item.id, text);
    batches.start(batch.id);
    await waitFor(() => settled(batch.id), 'failed cross-volume copy');
    const failed = lib.importBatches()[0].items[0];
    expect(failed.status).toBe('failed');
    expect(failed.status).not.toBe('needs_reselect');
    expect(existsSync(join(dir, 'transfers', 'batches', batch.id, batchStagingName(item.id)))).toBe(true);
    expect(blobsIn(target)).toHaveLength(0);
    expect(tmpIn(target)).toEqual([]);

    faults.copyCode = '';
    batches.retry(batch.id, item.id);
    await waitFor(() => lib.importBatches()[0].items[0].status === 'completed', 'retried cross-volume item');
    expect(blobsIn(target)).toHaveLength(1);
    expect(existsSync(join(dir, 'transfers', 'batches', batch.id, batchStagingName(item.id)))).toBe(false);
  });

  it('B06 resumes an interrupted cross-volume batch after a restart', async () => {
    const target = targetFor('fulltext');
    await openWith(target);
    faults.renameCode = 'EXDEV';
    const text = NOVEL('重启本');
    const batch = batches.create({ source: 'files' });
    batches.addItems(batch.id, [{ name: '重启本.txt', size: text.length, title: '重启本' }]);
    const item = lib.importBatches()[0].items[0];
    putFile(batch.id, item.id, text);
    lib.updateImportBatch(batch.id, (draft) => {
      draft.status = 'running';
      draft.items[0].status = 'processing';
      draft.items[0].attempts = 1;
    });
    await batches.shutdown();
    lib.close();

    lib = new Library({ dataDir: dir, textStoreDir: target, now });
    lib.open();
    batches = new ImportBatches(lib, join(dir, 'transfers'), { now });
    expect(batches.resume()).toEqual({ resumed: 1, reselect: 0, archives: 0 });
    await waitFor(() => settled(batch.id), 'resumed cross-volume batch');
    expect(lib.importBatches()[0].items[0].status).toBe('completed');
    expect(blobsIn(target)).toHaveLength(1);
  });

  it('B07 lets two concurrent items share one committed blob', async () => {
    const target = targetFor('fulltext');
    await openWith(target);
    faults.renameCode = 'EXDEV';
    const text = NOVEL('同体');
    const batch = batches.create({ source: 'files' });
    batches.addItems(batch.id, [
      { name: '同体-a.txt', size: text.length, title: '同体' },
      { name: '同体-b.txt', size: text.length, title: '同体' },
    ]);
    for (const item of lib.importBatches()[0].items) putFile(batch.id, item.id, text);
    batches.start(batch.id);
    await waitFor(() => settled(batch.id), 'concurrent shared blob');
    const done = lib.importBatches()[0];
    expect(done.items.every((item) => item.status === 'completed')).toBe(true);
    expect(done.items.filter((item) => item.duplicate === 'identical')).toHaveLength(1);
    expect(blobsIn(target)).toHaveLength(1);
    expect(faults.copies).toBeGreaterThanOrEqual(1);
  });
});
