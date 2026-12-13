import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolCallContext } from 'cortico/core/types.ts';
import { fakeWorldContext } from 'cortico/extensions/dry-mount.ts';
import { BOOKFISH } from '../../src/definition.ts';
import { Library } from '../../src/library.ts';
import type { DiagnosticEvent } from '../../src/diagnostics/trace.ts';
import { FakeHost } from '../helpers/fake-host.ts';

let scratch: string;
const running: Array<{ stop(): Promise<void> }> = [];

function context() {
  const ctx = fakeWorldContext(BOOKFISH, { scratchDir: scratch });
  Object.assign(ctx.cfg, { automaticReading: false, realRoutineEnabled: false, automaticSharing: false, automaticReview: false });
  return ctx;
}

async function started() {
  const world = BOOKFISH.create(context());
  const host = new FakeHost();
  await world.start(host);
  running.push(world);
  return { world, host, invoke: world.webUi!('zh').invoke! };
}

async function diagnostics(invoke: (panel: string, method: string, args: unknown[]) => Promise<unknown>, limit = 100) {
  return await invoke('settings', 'diagnostics', [limit]) as { debug: boolean; events: DiagnosticEvent[] };
}

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'bookfish-r1-diag-'));
  vi.stubEnv('BOOKFISH_DIAGNOSTICS', '1');
});
afterEach(async () => {
  for (const world of running.splice(0)) { try { await world.stop(); } catch { /* already stopped */ } }
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(scratch, { recursive: true, force: true });
});

describe('R1 production diagnostics', () => {
  it('locates a footprint failure from the World route without leaking raw data', async () => {
    const { invoke } = await started();
    await expect(invoke('status', 'journal_browse', [{ limit: 51 }])).rejects.toThrow(/limit/);
    const view = await diagnostics(invoke);
    expect(view.debug).toBe(true);
    expect(view.events).toContainEqual(expect.objectContaining({
      operation: 'journal.browse', module: 'journal', step: 'validate', outcome: 'failed', code: 'invalid_query',
    }));
    const serialized = JSON.stringify(view);
    expect(serialized).not.toMatch(/C:\\\\|https?:\/\/|小说正文|prompt/i);
    expect(view.events.every(event => Object.keys(event).every(key => ['traceId', 'parentId', 'operation', 'module', 'step', 'outcome', 'code', 'durationMs', 'attempt', 'commitState'].includes(key)))).toBe(true);
  });

  it('keeps business behavior when the diagnostic outlet throws', async () => {
    const { world, host, invoke } = await started();
    (host.log as unknown as { warn: () => void }).warn = () => { throw new Error('logger exploded'); };
    await expect(invoke('status', 'journal_browse', [{ limit: 51 }])).rejects.toThrow(/limit/);
    const page = await invoke('status', 'journal_browse', [{}]) as { total: number };
    expect(page.total).toBe(0);
    const view = await diagnostics(invoke);
    expect(view.events.some(event => event.step === 'validate' && event.outcome === 'failed')).toBe(true);
    expect(world.id).toBe('bookfish');
  });

  it('locates an import integrity failure while the import stays readable/unknown', async () => {
    const { world, invoke } = await started();
    const library = (world as unknown as { library: Library }).library;
    vi.spyOn(library.processor, 'processDirect').mockImplementation(() => { throw new Error('integrity backend offline'); });
    const imported = await invoke('status', 'import', [{ filename: 'a.txt', title: '甲', base64: Buffer.from('海边有鱼。'.repeat(300)).toString('base64') }]) as { book?: { key?: string } };
    expect(imported.book?.key).toBeTruthy();
    const view = await diagnostics(invoke);
    expect(view.events).toContainEqual(expect.objectContaining({
      operation: 'import.process', module: 'imports', step: 'integrity', outcome: 'failed', code: 'integrity',
    }));
  });

  it('locates paused reading and voice-start failures from their production entries', async () => {
    const { world, invoke } = await started();
    const imported = await invoke('status', 'import', [{ filename: 'a.txt', title: '甲', base64: Buffer.from('海边有鱼。'.repeat(300)).toString('base64') }]) as { book: { key: string } };
    await invoke('status', 'select', [imported.book.key]);
    await invoke('status', 'pause', [true]);
    const readTool = world.tools().find(tool => tool.name === 'bookfish_read_next')!;
    await expect(readTool.handler({}, {} as ToolCallContext)).rejects.toThrow('Reading is paused');
    await expect(invoke('settings', 'voice_start', [])).rejects.toThrow();

    const view = await diagnostics(invoke);
    expect(view.events).toContainEqual(expect.objectContaining({ operation: 'reading.next', module: 'reading', step: 'select', outcome: 'failed', code: 'paused' }));
    expect(view.events).toContainEqual(expect.objectContaining({ operation: 'voice.start', module: 'voice', step: 'start', outcome: 'failed' }));
    await expect(invoke('settings', 'diagnostics', [0])).rejects.toThrow(/Invalid diagnostics limit/);
    await expect(invoke('settings', 'diagnostics', [501])).rejects.toThrow(/Invalid diagnostics limit/);
  });
});
