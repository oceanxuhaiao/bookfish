import type { Library } from './library.ts';
import { planGates, resultAfterHandoff, resultAfterStart, type PlanAdvanceResult } from './features/plans/rules.ts';
import type { Diagnostics } from './diagnostics/trace.ts';
import { diagnosticCode } from './diagnostics/trace.ts';

export type { PlanAdvanceResult } from './features/plans/rules.ts';

export interface PlanSchedulerView {
  routine: unknown;
  restUntil?: number | null;
  active?: unknown;
}

/**
 * Cross-book hand-off for the single reading plan.
 *
 * It never reads, confirms or writes progress. It decides *which book* the
 * existing per-book machinery should continue with, and it ends the plan entry
 * of a genuinely finished book.
 *
 * Ending the entry and switching the selected revision happen inside ONE
 * `Library.completeCurrentPlanned()` commit, so the plan can never claim a book
 * is "still waiting" while the shelf says "finished", and a finished entry can
 * never survive as a queued row.
 *
 * Every gate that used to protect the pet's own queue is re-checked here,
 * because a switched book must never look like a finished one.
 */
export class PlanCoordinator {
  private readonly now: () => number;
  constructor(private readonly library: Library, now: () => number = Date.now, private readonly diagnostics?: Diagnostics) {
    this.now = now;
  }

  /** Called only at a real idle reading opportunity by the scheduler. */
  advance(scheduler: PlanSchedulerView): boolean {
    return this.attempt(scheduler).advanced;
  }

  attempt(scheduler: PlanSchedulerView): PlanAdvanceResult {
    const trace = this.diagnostics?.begin('plan.advance', 'plans');
    try {
      const result = this.decide(scheduler);
      trace?.ok('advance');
      return result;
    } catch (error) {
      trace?.fail('advance', diagnosticCode(error, 'plan_failed'));
      throw error;
    }
  }

  private decide(scheduler: PlanSchedulerView): PlanAdvanceResult {
    const library = this.library;
    const status = library.status();
    if (!status.mounted) return { advanced: false, reason: 'not_mounted' };
    const current = status.current;
    // 1–2: only a real completion, never an inference, and never while text is offered.
    if (current && !current.complete) return { advanced: false, reason: 'current_incomplete' };
    if (status.pending) return { advanced: false, reason: 'pending_text' };
    const plan = library.plan();
    // Everything that can block *switching* — never the bookkeeping below.
    const gates = planGates({
      paused: status.paused,
      routine: !!scheduler.routine,
      restUntil: scheduler.restUntil ?? null,
      now: this.now(),
      currentComplete: !!current?.complete,
      hasPendingReview: !!current?.complete && library.hasPendingReviewJob(current.key),
      planEnabled: plan.enabled,
    });

    if (current?.complete) {
      // Archive first, switch only when every gate is open. A repeated completion
      // callback finds nothing left to archive and is therefore a no-op.
      const handoff = library.completeCurrentPlanned(current.key, { switch: gates.allowSwitch });
      return resultAfterHandoff({ from: current.key, blocked: gates.blocked, planEnabled: plan.enabled, handoff });
    }

    if (gates.blocked) return { advanced: false, reason: gates.blocked };
    if (!plan.enabled) return { advanced: false, reason: 'plan_disabled' };
    // Nothing is being read: following the plan starts the first readable entry.
    return resultAfterStart(library.startPlanned());
  }
}
