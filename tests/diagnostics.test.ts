import { describe, expect, it, vi } from 'vitest';
import { DIAGNOSTIC_FIELDS, Diagnostics, type DiagnosticLogger } from '../src/diagnostics/trace.ts';

describe('A3 diagnostics receiver', () => {
  it('is a safe no-op when disabled', () => {
    const warn = vi.fn();
    const diagnostics = new Diagnostics({ enabled: false, logger: { warn } });
    const trace = diagnostics.begin('reading.next', 'reading');
    const step = trace.step('storage.metadata');
    step.fail('E_LOCK');
    trace.fail('boundary', 'E_LOCK');
    expect(diagnostics.size).toBe(0);
    expect(diagnostics.snapshot()).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('keeps only whitelisted fields and drops untrusted extras', () => {
    const diagnostics = new Diagnostics({ debug: true, limit: 20 });
    const trace = diagnostics.begin('reading.next', 'reading', { attempt: 1 });
    trace.step('storage.metadata').fail('E_LOCK', { commitState: 'before', attempt: 2 });
    diagnostics.record({
      traceId: trace.traceId, operation: 'reading.next', module: 'reading', step: 'history.append', outcome: 'ok',
      body: '小说正文', prompt: '系统提示词', secret: 'sk-xxx', url: 'https://example.com/a', path: 'C:\\books\\a.txt',
      group: '群聊', chat: '聊天原文', error: new Error('raw'), stack: 'stack', user: 'user-1', text: '正文',
    });
    const events = diagnostics.snapshot();
    expect(events).toHaveLength(2);
    for (const event of events) {
      for (const key of Object.keys(event)) expect(DIAGNOSTIC_FIELDS).toContain(key as typeof DIAGNOSTIC_FIELDS[number]);
    }
    const failure = events.find(event => event.step === 'storage.metadata')!;
    expect(failure.outcome).toBe('failed');
    expect(failure.code).toBe('E_LOCK');
    expect(failure.commitState).toBe('before');
    expect(failure.attempt).toBe(2);
  });

  it('rejects invalid tokens instead of recording a path-like module', () => {
    const diagnostics = new Diagnostics({ debug: true });
    diagnostics.record({ traceId: 'bf-1', operation: 'reading.next', module: 'C:\\secret\\file.ts', step: 'query', outcome: 'ok' });
    diagnostics.record({ traceId: 'bf-1', operation: 'reading.next', module: 'reading', step: 'query', outcome: 'exploded' });
    expect(diagnostics.size).toBe(0);
  });

  it('bounds the debug buffer', () => {
    const diagnostics = new Diagnostics({ debug: true, limit: 2 });
    for (let index = 0; index < 5; index++) {
      diagnostics.record({ traceId: 'bf-1', operation: 'reading.next', module: 'reading', step: `step.${index}`, outcome: 'ok' });
    }
    expect(diagnostics.snapshot().map(event => event.step)).toEqual(['step.3', 'step.4']);
  });

  it('logs only failures in production mode and keeps no buffer', () => {
    const logger: DiagnosticLogger = { debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const diagnostics = new Diagnostics({ debug: false, logger });
    const trace = diagnostics.begin('reading.next', 'reading');
    trace.ok('cache.read');
    trace.fail('storage.metadata', 'E_LOCK', { commitState: 'before' });
    expect(diagnostics.snapshot()).toEqual([]);
    expect(logger.debug).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    const [message, fields] = (logger.warn as ReturnType<typeof vi.fn>).mock.calls[0] as [string, Record<string, unknown>];
    expect(message).toBe('bookfish.diagnostic.failure');
    expect(fields).toMatchObject({ operation: 'reading.next', module: 'reading', step: 'storage.metadata', outcome: 'failed', code: 'E_LOCK', commitState: 'before' });
    expect(Object.keys(fields).every(key => (DIAGNOSTIC_FIELDS as readonly string[]).includes(key))).toBe(true);
  });

  it('never lets a throwing logger change the business result', () => {
    const logger: DiagnosticLogger = { warn: () => { throw new Error('logger exploded'); } };
    const diagnostics = new Diagnostics({ debug: true, logger });
    const trace = diagnostics.begin('reading.next', 'reading');
    let businessResult = 0;
    expect(() => {
      businessResult = 42;
      trace.step('storage.metadata').fail('E_LOCK');
    }).not.toThrow();
    expect(businessResult).toBe(42);
    expect(diagnostics.size).toBe(1);
  });

  it('associates async child traces explicitly', () => {
    const diagnostics = new Diagnostics({ debug: true });
    const parent = diagnostics.begin('reading.next', 'reading');
    const child = parent.child('acquisition.find', 'selection', { attempt: 2 });
    expect(child.traceId).not.toBe(parent.traceId);
    child.fail('source.timeout', 'E_TIMEOUT');
    const event = diagnostics.snapshot()[0]!;
    expect(event.parentId).toBe(parent.traceId);
    expect(event.operation).toBe('acquisition.find');
    expect(event.module).toBe('selection');
    expect(event.attempt).toBe(2);
  });

  it('measures duration with the injected clock', () => {
    let now = 1000;
    const diagnostics = new Diagnostics({ debug: true, now: () => now });
    const step = diagnostics.begin('reading.next', 'reading').step('history.query');
    now += 25;
    step.ok();
    expect(diagnostics.snapshot()[0]!.durationMs).toBe(25);
  });
});
