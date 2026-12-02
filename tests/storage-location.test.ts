import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import type { PathLike } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { Library } from '../src/library.ts';
import { BookStorage } from '../src/book-storage.ts';
import { buildBook } from '../src/books.ts';
import { fileHash, writePagedBook } from '../src/paged-book.ts';
import { validateSettings } from '../src/config.ts';
import { assertWritableTextStoreDir } from '../src/text-store.ts';
import { BOOKFISH } from '../src/definition.ts';
import { fakeWorldContext } from 'cortico/extensions/dry-mount.ts';
import { FakeHost } from './helpers/fake-host.ts';

/**
 * Deterministic fault injection for the commit step. Only paths under
 * `faults.target` are touched, so Library metadata writes and the staging
 * worker's own renames pass through untouched.
 */
const faults = vi.hoisted(() => ({
  target: '' as string,
  renameCode: '' as string,
  tempRenameCode: '' as string,
  copyCode: '' as string,
  corruptCopy: false,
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
        // A device that fills up mid-copy leaves a partial file behind.
        actual.writeFileSync(String(to), Buffer.from('partial copy'));
        throw Object.assign(new Error(`simulated ${faults.copyCode}`), { code: faults.copyCode });
      }
      const result = actual.copyFileSync(from, to, mode);
      if (faults.corruptCopy) {
        const bytes = actual.readFileSync(String(to));
        if (bytes.length) bytes[bytes.length >> 1] ^= 0xff;
        actual.writeFileSync(String(to), bytes);
      }
      return result;
    }) satisfies typeof actual.copyFileSync,
    renameSync: ((from: PathLike, to: PathLike) => {
      // The direct staging rename, then the temp-file commit rename.
      if (underTarget(to) && String(from).endsWith('.json.gz') && faults.renameCode) {
        throw Object.assign(new Error(`simulated ${faults.renameCode}`), { code: faults.renameCode });
      }
      if (underTarget(to) && String(from).endsWith('.tmp') && faults.tempRenameCode) {
        throw Object.assign(new Error(`simulated ${faults.tempRenameCode}`), { code: faults.tempRenameCode });
      }
      return actual.renameSync(from, to);
    }) satisfies typeof actual.renameSync,
  };
});

let dataDir: string, first: string, second: string;
const blobs = (dir: string) => existsSync(dir) ? readdirSync(dir).filter(name => /^[a-f0-9]{64}\.json\.gz$/.test(name)) : [];
const long = Buffer.from('海风。'.repeat(3000)).toString('base64');

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'bookfish-text-store-'));
  first = mkdtempSync(join(tmpdir(), 'bookfish-text-target-'));
  second = mkdtempSync(join(tmpdir(), 'bookfish-text-target2-'));
  faults.target = resolve(first) + sep;
  faults.renameCode = ''; faults.tempRenameCode = ''; faults.copyCode = '';
  faults.corruptCopy = false; faults.copies = 0;
});
afterEach(() => {
  for (const dir of [dataDir, first, second]) rmSync(dir, { recursive: true, force: true });
});

describe('configurable full-text storage folder', () => {
  it('migrates existing bodies while metadata and progress stay in the data folder', () => {
    const original = new Library({ dataDir });
    original.open();
    const imported = original.import({ filename: 'long.txt', title: '长书', base64: long });
    const key = imported.book.key;
    original.select(key);
    original.close();

    const defaultDir = join(dataDir, 'bookfish', 'books');
    expect(blobs(defaultDir)).toHaveLength(1);

    const moved = new Library({ dataDir, textStoreDir: first });
    moved.open();
    expect(moved.status().textStore.dir).toBe(resolve(first));
    expect(blobs(first)).toHaveLength(1);
    expect(moved.status().current?.key).toBe(key);
    const task = moved.readNext();
    expect(task.complete).toBe(false);
    moved.finish({ ...task, understanding: '仍能继续阅读。' });
    expect(moved.status().current?.confirmedSegments).toBe(1);
    moved.close();

    const movedAgain = new Library({ dataDir, textStoreDir: second });
    movedAgain.open();
    expect(movedAgain.status().textStore.dir).toBe(resolve(second));
    expect(blobs(second)).toHaveLength(1);
    expect(movedAgain.status().current?.key).toBe(key);
    movedAgain.close();

    const back = new Library({ dataDir });
    back.open();
    expect(back.status().textStore.dir).toBe(resolve(defaultDir));
    expect(blobs(defaultDir)).toHaveLength(1);
    expect(back.status().current?.key).toBe(key);
    back.close();
  });

  it('falls back to the default folder and stays mountable when the configured path is not a directory', () => {
    const original = new Library({ dataDir });
    original.open();
    const imported = original.import({ filename: 'long.txt', title: '长书', base64: long });
    original.select(imported.book.key);
    original.close();

    const bad = join(dataDir, 'not-a-folder');
    writeFileSync(bad, 'x');
    const lib = new Library({ dataDir, textStoreDir: bad });
    lib.open();
    try {
      expect(lib.status().textStore.error).toBeTruthy();
      expect(lib.status().textStore.dir).toBe(resolve(join(dataDir, 'bookfish', 'books')));
      expect(lib.status().current).not.toBeNull();
    } finally { lib.close(); }
  });

  it('rejects relative paths and probes that an absolute target is writable', () => {
    expect(() => validateSettings({ textStoreDir: 'relative/folder' })).toThrow(/absolute/);
    expect(() => assertWritableTextStoreDir('relative/folder')).toThrow(/absolute/);
    expect(validateSettings({ textStoreDir: '  ' }).textStoreDir).toBe('');
    expect(assertWritableTextStoreDir(resolve(first))).toBe(resolve(first));
    expect(existsSync(first)).toBe(true);
  });

  it('saves an absolute folder through the World settings panel', async () => {
    const ctx = fakeWorldContext(BOOKFISH, { scratchDir: dataDir });
    const world = BOOKFISH.create(ctx);
    await world.start(new FakeHost());
    try {
      const panel = world.webUi!('zh');
      const saved = await panel.invoke!('settings', 'save', [{ textStoreDir: first }]) as { config: { textStoreDir?: string } };
      expect(saved.config.textStoreDir).toBe(resolve(first));
      await expect(panel.invoke!('settings', 'save', [{ textStoreDir: 'relative/folder' }])).rejects.toThrow(/absolute/);
    } finally { await world.stop(); }
  });
});

const tmpNames = (dir: string) => existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.tmp')) : [];
const targetBlob = (dir: string, id: string) => join(resolve(dir), id + '.json.gz');

function stageValid(title: string, text: string) {
  const staging = mkdtempSync(join(dataDir, 'stage-'));
  const book = buildBook(`${title}.txt`, title, '', text);
  const id = writePagedBook(staging, book);
  const file = join(staging, id + '.json.gz');
  const stat = statSync(file);
  return { id, file, book, receipt: { size: stat.size, mtimeMs: stat.mtimeMs } };
}

describe('committing a validated import across full-text volumes', () => {
  it('S01 keeps the same-volume rename fast path', () => {
    const { id, file, book, receipt } = stageValid('同盘', '海风。'.repeat(1000));
    const storage = new BookStorage(dataDir, first);
    const adopted = storage.adoptValidatedImport(file, id, receipt);
    expect(adopted.key).toBe(book.key);
    expect(existsSync(file)).toBe(false);
    expect(blobs(first)).toEqual([id + '.json.gz']);
    expect(faults.copies).toBe(0);
    expect(tmpNames(first)).toEqual([]);
  });

  it('S02/S03 falls back to a validated copy on EXDEV and commits the exact blob', () => {
    const { id, file, book, receipt } = stageValid('跨盘', '海风。'.repeat(1000));
    faults.renameCode = 'EXDEV';
    const storage = new BookStorage(dataDir, first);
    const adopted = storage.adoptValidatedImport(file, id, receipt);
    expect(adopted.key).toBe(book.key);
    expect(faults.copies).toBe(1);
    expect(blobs(first)).toEqual([id + '.json.gz']);
    expect(fileHash(targetBlob(first, id))).toBe(id);
    expect(statSync(targetBlob(first, id)).size).toBe(receipt.size);
    // The staged file is left to the caller's existing cleanup flow.
    expect(existsSync(file)).toBe(true);
    expect(tmpNames(first)).toEqual([]);
  });

  it('S04 removes the partial copy on ENOSPC and keeps the staged file', () => {
    const { id, file, receipt } = stageValid('空间不足', '海风。'.repeat(1000));
    faults.renameCode = 'EXDEV'; faults.copyCode = 'ENOSPC';
    const storage = new BookStorage(dataDir, first);
    expect(() => storage.adoptValidatedImport(file, id, receipt)).toThrow(/ENOSPC/);
    expect(blobs(first)).toEqual([]);
    expect(existsSync(file)).toBe(true);
    expect(tmpNames(first)).toEqual([]);
  });

  it('S05 refuses a copy whose bytes changed and keeps the staged file', () => {
    const { id, file, receipt } = stageValid('复制损坏', '海风。'.repeat(1000));
    faults.renameCode = 'EXDEV'; faults.corruptCopy = true;
    const storage = new BookStorage(dataDir, first);
    expect(() => storage.adoptValidatedImport(file, id, receipt)).toThrow(/Copied book blob failed validation/);
    expect(blobs(first)).toEqual([]);
    expect(existsSync(file)).toBe(true);
    expect(tmpNames(first)).toEqual([]);
  });

  it('S06 cleans the temp file when the final rename fails', () => {
    const { id, file, receipt } = stageValid('提交失败', '海风。'.repeat(1000));
    faults.renameCode = 'EXDEV'; faults.tempRenameCode = 'EIO';
    const storage = new BookStorage(dataDir, first);
    expect(() => storage.adoptValidatedImport(file, id, receipt)).toThrow(/EIO/);
    expect(blobs(first)).toEqual([]);
    expect(existsSync(file)).toBe(true);
    expect(tmpNames(first)).toEqual([]);
  });

  it('S07 does not enter the copy path for a non-EXDEV rename error', () => {
    const { id, file, receipt } = stageValid('权限拒绝', '海风。'.repeat(1000));
    faults.renameCode = 'EACCES';
    const storage = new BookStorage(dataDir, first);
    expect(() => storage.adoptValidatedImport(file, id, receipt)).toThrow(/EACCES/);
    expect(faults.copies).toBe(0);
    expect(blobs(first)).toEqual([]);
    expect(existsSync(file)).toBe(true);
  });

  it('S08 reuses an existing valid blob without rewriting it', () => {
    const text = '海风。'.repeat(1000);
    const original = stageValid('复本', text);
    const storage = new BookStorage(dataDir, first);
    storage.adoptValidatedImport(original.file, original.id, original.receipt);
    const target = targetBlob(first, original.id);
    const old = new Date(Date.now() - 86_400_000);
    utimesSync(target, old, old);
    const before = statSync(target).mtimeMs;

    const again = stageValid('复本', text);
    expect(again.id).toBe(original.id);
    const adopted = storage.adoptValidatedImport(again.file, again.id, again.receipt);
    expect(adopted.key).toBe(original.book.key);
    expect(statSync(target).mtimeMs).toBe(before);
    expect(existsSync(again.file)).toBe(true);
    expect(faults.copies).toBe(0);
    expect(blobs(first)).toEqual([original.id + '.json.gz']);
  });

  it('S09 refuses to overwrite an existing corrupt blob and keeps the staged file', () => {
    const { id, file, receipt } = stageValid('已有损坏', '海风。'.repeat(1000));
    const target = targetBlob(first, id);
    const corrupt = Buffer.from('this is not a paged book');
    writeFileSync(target, corrupt);
    const storage = new BookStorage(dataDir, first);
    expect(() => storage.adoptValidatedImport(file, id, receipt)).toThrow(/Existing book blob is corrupt/);
    expect(readFileSync(target).equals(corrupt)).toBe(true);
    expect(existsSync(file)).toBe(true);
    expect(tmpNames(first)).toEqual([]);
  });

  it('S10 commits a larger multi-page blob through the bounded copy path', () => {
    // Low-compressibility text keeps this a real multi-page blob rather than a
    // handful of identical segments.
    const text = Array.from({ length: 60_000 }, (_, index) => `L${index.toString(36)}-${Math.sin(index).toString(36).slice(2, 10)}`).join(' ');
    const { id, file, receipt } = stageValid('大书', text);
    expect(receipt.size).toBeGreaterThan(256 * 1024);
    faults.renameCode = 'EXDEV';
    const storage = new BookStorage(dataDir, first);
    storage.adoptValidatedImport(file, id, receipt);
    expect(faults.copies).toBe(1);
    expect(statSync(targetBlob(first, id)).size).toBe(receipt.size);
    expect(fileHash(targetBlob(first, id))).toBe(id);
    expect(tmpNames(first)).toEqual([]);
  });
});
