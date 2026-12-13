import { describe, expect, it } from 'vitest';
import { addPlanItems, emptyPlan } from '../../src/reading-plan.ts';
import { nextReadableItem, planGates, planHandoffReady, resultAfterHandoff, resultAfterStart } from '../../src/features/plans/rules.ts';

const NOW = Date.parse('2026-10-05T02:00:00Z');

function planWith(entries: Array<{ key: string; notBefore?: number }>) {
  const plan = emptyPlan(NOW);
  addPlanItems(plan, entries.map(entry => ({ bookKey: entry.key, title: entry.key, source: 'user' as const, ...(entry.notBefore ? { notBefore: entry.notBefore } : {}) })), NOW);
  return plan;
}

describe('B3 plan rules without a library', () => {
  it('orders switch blockers and keeps allowSwitch behind the plan flag', () => {
    const base = { paused: false, routine: false, restUntil: null, now: NOW, currentComplete: true, hasPendingReview: false, planEnabled: true };
    expect(planGates({ ...base, paused: true })).toEqual({ blocked: 'paused', allowSwitch: false });
    expect(planGates({ ...base, routine: true })).toEqual({ blocked: 'routine', allowSwitch: false });
    expect(planGates({ ...base, restUntil: NOW + 1 })).toEqual({ blocked: 'resting', allowSwitch: false });
    expect(planGates({ ...base, restUntil: NOW })).toEqual({ blocked: null, allowSwitch: true });
    expect(planGates({ ...base, hasPendingReview: true })).toEqual({ blocked: 'review_pending', allowSwitch: false });
    expect(planGates({ ...base, currentComplete: false, hasPendingReview: true })).toEqual({ blocked: null, allowSwitch: true });
    expect(planGates({ ...base, planEnabled: false })).toEqual({ blocked: null, allowSwitch: false });
  });

  it('selects the first readable plan item and skips missing or completed books', () => {
    const plan = planWith([{ key: 'a' }, { key: 'b' }, { key: 'c' }]);
    const books = new Map([['a', { complete: true }], ['b', { complete: false }], ['c', { complete: false }]]);
    expect(nextReadableItem(plan, books, NOW).item?.bookKey).toBe('b');
    expect(nextReadableItem(plan, books, NOW, { exclude: 'b' }).item?.bookKey).toBe('c');
    expect(nextReadableItem(plan, new Map([['a', { complete: true }]]), NOW)).toEqual({ deferred: false });
  });

  it('stops at a deferred head for hand-off but skips it for an explicit stop', () => {
    const plan = planWith([{ key: 'a' }, { key: 'b', notBefore: NOW + 1000 }, { key: 'c' }]);
    const books = new Map([['a', { complete: true }], ['b', { complete: false }], ['c', { complete: false }]]);
    expect(nextReadableItem(plan, books, NOW, { deferralStops: true })).toEqual({ deferred: true });
    expect(nextReadableItem(plan, books, NOW).item?.bookKey).toBe('c');
    // Expiry is inclusive: the entry is readable exactly at notBefore.
    expect(nextReadableItem(plan, books, NOW + 1000, { deferralStops: true }).item?.bookKey).toBe('b');
  });

  it('maps hand-off and start outcomes to the public result shape', () => {
    const handoff = { to: 'b', itemId: 'item-b', deferred: false };
    expect(resultAfterHandoff({ from: 'a', blocked: null, planEnabled: true, handoff })).toEqual({ advanced: true, from: 'a', to: 'b', itemId: 'item-b' });
    expect(resultAfterHandoff({ from: 'a', blocked: 'paused', planEnabled: true, handoff: { to: null, itemId: null, deferred: false } })).toEqual({ advanced: false, reason: 'paused' });
    expect(resultAfterHandoff({ from: null, blocked: null, planEnabled: false, handoff: { to: null, itemId: null, deferred: false } })).toEqual({ advanced: false, reason: 'plan_disabled' });
    expect(resultAfterHandoff({ from: null, blocked: null, planEnabled: true, handoff: { to: null, itemId: null, deferred: true } })).toEqual({ advanced: false, reason: 'deferred' });
    expect(resultAfterStart({ to: 'b', itemId: 'item-b', deferred: false })).toEqual({ advanced: true, from: null, to: 'b', itemId: 'item-b' });
    expect(resultAfterStart({ to: null, itemId: null, deferred: false })).toEqual({ advanced: false, reason: 'plan_empty' });
  });

  it('only hands off inside a real idle window', () => {
    const base = { hasNoCurrentBook: true, currentComplete: false, goalReached: false, phase: 'idle', idleSince: NOW - 30_000, now: NOW, hasActiveOpportunity: false, cognitionRunning: false, restUntil: NOW };
    expect(planHandoffReady(base)).toBe(true);
    expect(planHandoffReady({ ...base, idleSince: NOW - 29_999 })).toBe(false);
    expect(planHandoffReady({ ...base, phase: 'model' })).toBe(false);
    expect(planHandoffReady({ ...base, hasActiveOpportunity: true })).toBe(false);
    expect(planHandoffReady({ ...base, cognitionRunning: true })).toBe(false);
    expect(planHandoffReady({ ...base, restUntil: NOW + 1 })).toBe(false);
    expect(planHandoffReady({ ...base, goalReached: true })).toBe(false);
    expect(planHandoffReady({ ...base, hasNoCurrentBook: false, currentComplete: false })).toBe(false);
    expect(planHandoffReady({ ...base, hasNoCurrentBook: false, currentComplete: true })).toBe(true);
  });
});
