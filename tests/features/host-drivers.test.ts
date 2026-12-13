import { describe, expect, it, vi } from 'vitest';
import type { EventEnvelope } from 'cortico/core/types.ts';
import { VoiceBatchDriver, type VoiceBatchDriverPorts } from '../../src/host/voice-batch-driver.ts';
import { ExternalEventSettlement, isChatEvent, type EventStorePort } from '../../src/host/external-events.ts';

function voicePorts(overrides: Partial<VoiceBatchDriverPorts> = {}) {
  const calls = { mode: [] as boolean[], requests: [] as string[], readingTurns: [] as boolean[] };
  let resolveRequest: ((value: { accepted?: boolean } | null) => void) | null = null;
  const ports: VoiceBatchDriverPorts = {
    voiceGateOn: () => true,
    scheduler: {
      setVoiceBatchMode: on => calls.mode.push(on),
      requestVoiceBatch: bookKey => { calls.requests.push(bookKey); return new Promise(resolve => { resolveRequest = resolve; }); },
    },
    library: { status: () => ({ current: { key: 'book-1', positionSegments: 0 } }) },
    voice: { status: () => ({ bookKey: 'book-1', phase: 'playing', voicedUpTo: 0 }) },
    shouldBlock: () => false,
    setReadingTurn: value => calls.readingTurns.push(value),
    ...overrides,
  };
  return { ports, calls, resolve: (value: { accepted?: boolean } | null) => resolveRequest?.(value) };
}

describe('R1 host voice driver', () => {
  it('waits for a fully played, unconfirmed segment before asking for one opportunity', async () => {
    const { ports, calls, resolve } = voicePorts();
    new VoiceBatchDriver(ports).tick();
    expect(calls.mode).toEqual([true]);
    expect(calls.requests).toEqual(['book-1']);
    expect(calls.readingTurns).toEqual([true]);
    resolve({ accepted: false });
    await Promise.resolve();
    expect(calls.readingTurns).toEqual([true, false]);
  });

  it('does not request for a disabled gate, another book, an unmapped watermark or chat evidence', () => {
    const off = voicePorts({ voiceGateOn: () => false });
    new VoiceBatchDriver(off.ports).tick();
    expect(off.calls.mode).toEqual([false]);
    expect(off.calls.requests).toEqual([]);

    const otherBook = voicePorts({ voice: { status: () => ({ bookKey: 'other', phase: 'playing', voicedUpTo: 0 }) } });
    new VoiceBatchDriver(otherBook.ports).tick();
    expect(otherBook.calls.requests).toEqual([]);

    const watermark = voicePorts({ voice: { status: () => ({ bookKey: 'book-1', phase: 'playing', voicedUpTo: null }) } });
    new VoiceBatchDriver(watermark.ports).tick();
    expect(watermark.calls.requests).toEqual([]);

    const blocked = voicePorts({ shouldBlock: () => true });
    new VoiceBatchDriver(blocked.ports).tick();
    expect(blocked.calls.requests).toEqual([]);
  });

  it('starts and stops idempotently with an injected timer', () => {
    let timers = 0;
    const callbacks: Array<() => void> = [];
    const { ports } = voicePorts({
      setTimer: callback => { timers++; callbacks.push(callback); return 1 as unknown as ReturnType<typeof setInterval>; },
      clearTimer: () => { timers--; },
    });
    const driver = new VoiceBatchDriver(ports);
    driver.start(); driver.start();
    expect(timers).toBe(1);
    driver.stop(); driver.stop();
    expect(timers).toBe(0);
    expect(callbacks).toHaveLength(1);
  });
});

function event(cursor: number, type = 'console.message', origin: 'internal' | 'external' = 'internal', source = 'console') {
  return { cursor, type, origin, source } as EventEnvelope;
}

class MemoryStore implements EventStorePort {
  events: EventEnvelope[] = [];
  fail = false;
  latestCursor() { return this.events.length; }
  range({ fromCursor, toCursor }: { fromCursor: number; toCursor: number }) {
    if (this.fail) throw new Error('store unavailable');
    return this.events.slice(fromCursor - 1, toCursor);
  }
}

describe('R1 host external-event settlement', () => {
  it('counts chat events but ignores world-internal and desktop-pet touch', () => {
    expect(isChatEvent({ type: 'console.message', origin: 'internal', source: 'console' } as EventEnvelope)).toBe(true);
    expect(isChatEvent({ type: 'console.invite', origin: 'internal', source: 'console' } as EventEnvelope)).toBe(true);
    expect(isChatEvent({ type: 'bookfish.started', origin: 'internal', source: 'bookfish' } as EventEnvelope)).toBe(false);
    expect(isChatEvent({ type: 'desktop-pet.touch', origin: 'external', source: 'desktop-pet' } as EventEnvelope)).toBe(false);
    expect(isChatEvent({ type: 'other.turn', origin: 'external', source: 'other' } as EventEnvelope)).toBe(true);
  });

  it('consumes evidence only after a real turn, not at a bare idle boundary', () => {
    const store = new MemoryStore();
    const settlement = new ExternalEventSettlement(() => store);
    settlement.reset(0);
    store.events.push(event(1));
    expect(settlement.scan()).toBe(true);
    expect(settlement.blockStart()).toBe(true);
    expect(settlement.settleTurn()).toEqual({ hadExternal: false, scanFailed: false });
    expect(settlement.scan()).toBe(true);
    expect(settlement.beginTurn()).toBe(true);
    expect(settlement.settleTurn().hadExternal).toBe(true);
    expect(settlement.scan()).toBe(false);
  });

  it('treats a failed scan as external without advancing the cursor', () => {
    const store = new MemoryStore();
    const settlement = new ExternalEventSettlement(() => store);
    settlement.reset(0);
    store.events.push(event(1), event(2, 'other.turn', 'external', 'other'));
    store.fail = true;
    expect(settlement.scan()).toBe(true);
    expect(settlement.settleTurn()).toMatchObject({ hadExternal: false, scanFailed: true });
    store.fail = false;
    expect(settlement.scan()).toBe(true);
    expect(settlement.beginTurn()).toBe(true);
    settlement.settleTurn();
    expect(settlement.scan()).toBe(false);
  });

  it('finds an event inserted after the bounded snapshot on the next scan', () => {
    const store = new MemoryStore();
    const settlement = new ExternalEventSettlement(() => store);
    settlement.reset(0);
    store.events.push(event(1, 'other.turn', 'external', 'other'));
    expect(settlement.scan()).toBe(true);
    settlement.beginTurn();
    // The second event arrives after the turn's snapshot; this turn consumes only 1.
    store.events.push(event(2, 'other.turn', 'external', 'other'));
    settlement.settleTurn();
    expect(settlement.scan()).toBe(true);
    expect(settlement.beginTurn()).toBe(true);
    settlement.settleTurn();
    expect(settlement.scan()).toBe(false);
  });
});
