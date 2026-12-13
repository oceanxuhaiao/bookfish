/**
 * Pure plan decisions: which gates block a switch, which queued book is readable
 * next, and how a hand-off/start result maps to the public PlanAdvanceResult.
 * Timed scheduling still lives in the scheduler; atomic writes stay in Library.
 */
import type { PlanItem, ReadingPlan } from '../../reading-plan.ts';

export type PlanBlockReason = 'paused' | 'routine' | 'resting' | 'review_pending' | null;

export interface PlanGateInput {
  paused: boolean;
  routine: boolean;
  restUntil?: number | null;
  now: number;
  currentComplete: boolean;
  hasPendingReview: boolean;
  planEnabled: boolean;
}

export interface PlanGates {
  blocked: PlanBlockReason;
  allowSwitch: boolean;
}

export function planGates(input: PlanGateInput): PlanGates {
  const blocked: PlanBlockReason = input.paused ? 'paused'
    : input.routine ? 'routine'
      : input.restUntil !== undefined && input.restUntil !== null && input.restUntil > input.now ? 'resting'
        : input.currentComplete && input.hasPendingReview ? 'review_pending'
          : null;
  return { blocked, allowSwitch: blocked === null && input.planEnabled };
}

export interface PlanBookState { complete: boolean }

/**
 * The first planned entry that can actually be read now. Automatic hand-off
 * stops at a deferred head; an explicit stop skips deferred entries.
 */
export function nextReadableItem(
  plan: ReadingPlan,
  books: ReadonlyMap<string, PlanBookState>,
  now: number,
  options: { exclude?: string | null; deferralStops?: boolean } = {},
): { item?: PlanItem; deferred: boolean } {
  for (const item of plan.items) {
    if (item.bookKey === options.exclude) continue;
    const book = books.get(item.bookKey);
    if (!book || book.complete) continue;
    if (item.notBefore !== undefined && item.notBefore > now) {
      if (options.deferralStops) return { deferred: true };
      continue;
    }
    return { item, deferred: false };
  }
  return { deferred: false };
}

export type PlanAdvanceResult =
  | { advanced: true; from: string | null; to: string; itemId: string }
  | { advanced: false; reason: string };

export interface HandoffOutcome {
  to: string | null;
  itemId: string | null;
  deferred: boolean;
}

export function resultAfterHandoff(input: {
  from: string | null;
  blocked: PlanBlockReason;
  planEnabled: boolean;
  handoff: HandoffOutcome;
}): PlanAdvanceResult {
  if (input.handoff.to && input.handoff.itemId) return { advanced: true, from: input.from, to: input.handoff.to, itemId: input.handoff.itemId };
  if (input.blocked) return { advanced: false, reason: input.blocked };
  if (!input.planEnabled) return { advanced: false, reason: 'plan_disabled' };
  return { advanced: false, reason: input.handoff.deferred ? 'deferred' : 'plan_exhausted' };
}

export function resultAfterStart(start: HandoffOutcome): PlanAdvanceResult {
  if (start.to && start.itemId) return { advanced: true, from: null, to: start.to, itemId: start.itemId };
  return { advanced: false, reason: start.deferred ? 'deferred' : 'plan_empty' };
}

/** Timed hand-off readiness: only a real idle window may ask the plan. */
export function planHandoffReady(input: {
  hasNoCurrentBook: boolean;
  currentComplete: boolean;
  goalReached: boolean;
  phase: string;
  idleSince: number;
  now: number;
  hasActiveOpportunity: boolean;
  cognitionRunning: boolean;
  restUntil: number;
}): boolean {
  return (input.hasNoCurrentBook || input.currentComplete)
    && !input.goalReached
    && input.phase === 'idle'
    && input.now - input.idleSince >= 30_000
    && !input.hasActiveOpportunity
    && !input.cognitionRunning
    && input.restUntil <= input.now;
}
