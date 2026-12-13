import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeWorldContext } from 'cortico/extensions/dry-mount.ts';
import { BOOKFISH } from '../../src/definition.ts';
import { Library } from '../../src/library.ts';
import { FakeHost } from '../helpers/fake-host.ts';
import { isBookfishReadingTurn } from '../../src/voice/turn-priority.ts';
import { voiceEnableBlocker } from '../../src/voice/enable-guard.ts';

describe('C4 voice responsibility boundaries', () => {
  it('lets only a main-mode reading opportunity without external events count as an own reading turn', () => {
    expect(isBookfishReadingTurn({ activeReadingMode: 'main', hasExternalSinceIdle: false })).toBe(true);
    expect(isBookfishReadingTurn({ activeReadingMode: 'background', hasExternalSinceIdle: false })).toBe(false);
    expect(isBookfishReadingTurn({ activeReadingMode: 'main', hasExternalSinceIdle: true })).toBe(false);
    expect(isBookfishReadingTurn({ activeReadingMode: null, hasExternalSinceIdle: false })).toBe(false);
  });

  it('keeps every in-flight reading state from enabling voice', () => {
    expect(voiceEnableBlocker({ pendingTask: false, activeOpportunity: false, cognitionRunning: false, manualState: null, hostPhase: 'idle' })).toBeNull();
    expect(voiceEnableBlocker({ pendingTask: true, activeOpportunity: false, cognitionRunning: false, manualState: null, hostPhase: 'idle' })).toMatch(/待|确认|reading|pending/i);
    expect(voiceEnableBlocker({ pendingTask: false, activeOpportunity: true, cognitionRunning: false, manualState: null, hostPhase: 'idle' })).toMatch(/机会|opportunity|reading/i);
    expect(voiceEnableBlocker({ pendingTask: false, activeOpportunity: false, cognitionRunning: true, manualState: null, hostPhase: 'idle' })).toMatch(/结束中|running|cognition/i);
    expect(voiceEnableBlocker({ pendingTask: false, activeOpportunity: false, cognitionRunning: false, manualState: 'queued', hostPhase: 'idle' })).not.toBeNull();
  });

  it('starts and stops twice without leaking the writer lock', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'bookfish-c4-world-'));
    try {
      const ctx = fakeWorldContext(BOOKFISH, { scratchDir: scratch });
      Object.assign(ctx.cfg, { automaticReading: false, realRoutineEnabled: false, automaticSharing: false, automaticReview: false });
      const world = BOOKFISH.create(ctx);
      const lifecycle = () => (world as unknown as { status(): { lifecycle: string } }).status().lifecycle;
      const first = new FakeHost();
      await world.start(first);
      expect(lifecycle()).toBe('running');
      expect(first.events.filter(event => event.type === 'bookfish.started')).toHaveLength(1);
      await world.stop();
      expect(lifecycle()).toBe('stopped');

      const second = new FakeHost();
      await world.start(second);
      expect(lifecycle()).toBe('running');
      expect(second.events.filter(event => event.type === 'bookfish.started')).toHaveLength(1);
      // Settled/idle callbacks are safe while mounted and do not invent work.
      expect(() => world.onEventsSettled!([], 'delivered')).not.toThrow();
      expect(() => world.onTurnEnded!()).not.toThrow();
      await world.stop();
      expect(lifecycle()).toBe('stopped');

      // The writer fence is released: another instance can open the same data dir.
      const competitor = new Library({ dataDir: ctx.dataDir });
      expect(() => competitor.open()).not.toThrow();
      competitor.close();
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
