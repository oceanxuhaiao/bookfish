import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeWorldContext } from 'cortico/extensions/dry-mount.ts';
import { BOOKFISH } from '../../src/definition.ts';
import { FakeHost } from '../helpers/fake-host.ts';

let scratch: string;
const running: Array<{ stop(): Promise<void> }> = [];
const N2 = `第一章 初见\n${'海风吹过码头。'.repeat(120)}\n第一章 另一版\n${'潮水退去以后石阶上留下了信。'.repeat(120)}\n第三章 归途\n${'船灯在远处亮起。'.repeat(120)}`;

beforeEach(() => { scratch = mkdtempSync(join(tmpdir(), 'bookfish-r1-queue-')); });
afterEach(async () => {
  for (const world of running.splice(0)) { try { await world.stop(); } catch { /* already stopped */ } }
  vi.restoreAllMocks();
  rmSync(scratch, { recursive: true, force: true });
});

describe('R1 integrity review notification chain', () => {
  it('keeps the original World import path alive when the review queue itself fails', async () => {
    const ctx = fakeWorldContext(BOOKFISH, { scratchDir: scratch });
    Object.assign(ctx.cfg, { automaticReading: false, realRoutineEnabled: false, automaticSharing: false, automaticReview: false });
    const world = BOOKFISH.create(ctx);
    await world.start(new FakeHost());
    running.push(world);
    const queue = (world as unknown as { integrityReviews: { enqueue: (...args: unknown[]) => unknown } }).integrityReviews;
    vi.spyOn(queue, 'enqueue').mockImplementation(() => { throw new Error('review queue unavailable'); });

    const invoke = world.webUi!('zh').invoke!;
    const imported = await invoke('status', 'import', [{ filename: 'n2.txt', title: '队列样本', base64: Buffer.from(N2).toString('base64') }]) as { book: { key: string } };
    expect(imported.book.key).toBeTruthy();
    const panel = await invoke('status', 'get', []) as { books: Array<{ integrity?: { state?: string; reviewPending?: number } }> };
    expect(panel.books[0]?.integrity?.state).toBe('N2_UNCERTAIN');
    // The World's queueIntegrityReview already catches enqueue errors; no pending row and no crash.
    expect(panel.books[0]?.integrity?.reviewPending ?? 0).toBe(0);

    vi.restoreAllMocks();
    const second = await invoke('status', 'import', [{ filename: 'n2b.txt', title: '队列样本二', base64: Buffer.from(N2 + '\n尾声。').toString('base64') }]) as { book: { key: string } };
    expect(second.book.key).toBeTruthy();
    const after = await invoke('status', 'get', []) as { books: Array<{ title?: string; integrity?: { reviewPending?: number; reviewTotal?: number } }> };
    const queued = after.books.find(book => book.title === '队列样本二')!;
    expect(queued.integrity?.reviewPending ?? 0).toBeGreaterThan(0);
    expect(queued.integrity?.reviewTotal ?? 0).toBeGreaterThan(0);
  });
});
