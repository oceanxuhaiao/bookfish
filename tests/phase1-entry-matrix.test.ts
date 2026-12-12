import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Library } from '../src/library.ts';
import { BookTransfers } from '../src/transfers.ts';

const long = (label: string) => `${label}。`.repeat(120);
const cases = [
  { state: 'N0_NORMAL', text: `第一章 初见\n${long('海风吹过码头')}\n第二章 来信\n${long('她把信放进抽屉')}\n第三章 归途\n${long('船灯在远处亮起')}` },
  { state: 'N1_WARNING', text: `第一章 初见\n${long('海风吹过码头')}\n第二章 短讯\n她回来了。\n第三章 归途\n${long('船灯在远处亮起')}` },
  { state: 'N2_UNCERTAIN', text: `第一章 初见\n${long('海风吹过码头')}\n第一章 另一版\n${long('潮水退去以后石阶上留下了信')}\n第三章 归途\n${long('船灯在远处亮起')}` },
  { state: 'N3_CONFIRMED_PARTIAL', text: `第一章 初见\n${long('海风吹过码头')}\n第二章 重影\n${long('海风吹过码头')}\n第三章 归途\n${long('船灯在远处亮起')}` },
] as const;

let dir: string, lib: Library, transfers: BookTransfers;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'bf-entry-matrix-')); lib = new Library({ dataDir: dir }); lib.open(); transfers = new BookTransfers(lib); });
afterEach(async () => { vi.restoreAllMocks(); await transfers.shutdown(); lib.close(); rmSync(dir, { recursive: true, force: true }); });

function upload(text: string, filename: string) {
  const bytes = Buffer.from(text);
  const transfer = transfers.begin({ kind: 'book', filename, title: filename, size: bytes.length });
  for (let offset = 0; offset < bytes.length; offset += transfer.chunkBytes) transfers.chunk(transfer.id, offset, bytes.subarray(offset, offset + transfer.chunkBytes).toString('base64'));
  return transfer;
}
async function wait(transferId: string) {
  for (let attempt = 0; attempt < 1000; attempt++) {
    const status = transfers.status(transferId)!;
    if (!['processing', 'committing'].includes(status.state)) return status;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('worker timeout');
}

describe('Phase 1 entry matrix: the same text keeps the same quality semantics', () => {
  it('I03 sync finish, I04 panel import and I05 bytes agree on N0/N1/N2/N3', () => {
    const entries = [
      (text: string, name: string) => { const transfer = upload(text, name); transfers.finish(transfer.id); },
      (text: string, name: string) => { lib.import({ filename: name, title: name, base64: Buffer.from(text).toString('base64') }); },
      (text: string, name: string) => { lib.importBytes({ filename: name, title: name }, Buffer.from(text)); },
    ];
    for (const item of cases) {
      const seen: string[] = [];
      entries.forEach((run, index) => {
        const before = lib.list().length;
        run(item.text, `${item.state}-${index}.txt`);
        const added = lib.list().slice(before);
        expect(added).toHaveLength(1);
        expect(added[0]!.integrity?.state).toBe(item.state);
        expect(added[0]!.confirmedChars).toBe(0);
        seen.push(added[0]!.integrity!.state);
      });
      expect(new Set(seen)).toEqual(new Set([item.state]));
    }
    expect(lib.status().current).toBeNull();
    expect(lib.selection().queue).toEqual([]);
  });

  it('I02 worker keeps N0/N3 evidence and rejects N4 without shelving it', async () => {
    for (const state of ['N0_NORMAL', 'N3_CONFIRMED_PARTIAL'] as const) {
      const text = cases.find(item => item.state === state)!.text;
      const before = lib.list().length;
      const transfer = upload(text, `worker-${state}.txt`); transfers.start(transfer.id);
      expect((await wait(transfer.id)).state).toBe('done');
      const book = lib.list()[before]!;
      expect(book.integrity?.state).toBe(state);
      expect(book.confirmedChars).toBe(0);
    }
    const beforeBad = lib.list().length;
    const bad = transfers.begin({ kind: 'book', filename: 'worker-N4.txt', title: 'worker-N4', size: 1 });
    transfers.chunk(bad.id, 0, Buffer.from([0xff]).toString('base64')); transfers.start(bad.id);
    expect((await wait(bad.id)).state).toBe('failed');
    expect(lib.list()).toHaveLength(beforeBad);
  });

  it('records UNKNOWN instead of N0 when unified review cannot run', () => {
    vi.spyOn(lib.processor, 'processDirect').mockImplementation(() => { throw new Error('simulated review outage'); });
    lib.importBytes({ filename: 'outage.txt', title: 'outage' }, Buffer.from(cases[0]!.text));
    const book = lib.list()[0]!;
    expect(book.integrity).toBeUndefined();
    expect(book.integrityUnavailable?.available).toBe(false);
    expect(book.completeness?.state).toBe('UNKNOWN');
    expect(book.completeness?.completeBookStatus).toBe('UNVERIFIED');
    expect(book.confirmedChars).toBe(0);
  });
});
