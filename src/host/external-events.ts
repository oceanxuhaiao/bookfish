/**
 * External-event settlement extracted from BookfishWorld.
 *
 * Owns only the cursor bookkeeping used to distinguish BookFish's own reading
 * turn from a user/other-World turn. It never stops voice itself; callers read
 * `scan()`/`beginTurn()`/`settleTurn()` and decide. A failed scan is treated as
 * external and never advances the cursor.
 */
import type { EventEnvelope } from 'cortico/core/types.ts';

export interface EventStorePort {
  latestCursor(): number;
  range(options: { fromCursor: number; toCursor: number }): readonly EventEnvelope[];
}

/** Console operator messages are chat; desktop-pet touch is external but not chat. */
export function isChatEvent(event: Pick<EventEnvelope, 'type' | 'origin' | 'source'>): boolean {
  if (event.type === 'console.message' || event.type === 'console.invite') return true;
  if (event.origin !== 'external') return false;
  if (event.source === 'desktop-pet') return false;
  return true;
}

export class ExternalEventSettlement {
  private lastScanned = 0;
  private pending = 0;
  private consumed = 0;
  private scanFailed = false;
  private currentTurnExternal = false;
  private turnCursor = 0;

  constructor(private readonly store: () => EventStorePort | undefined) {}

  reset(latestCursor: number): void {
    this.lastScanned = latestCursor;
    this.pending = 0;
    this.consumed = 0;
    this.scanFailed = false;
    this.currentTurnExternal = false;
    this.turnCursor = 0;
  }

  /** Bounded snapshot scan. Unreadable provenance is treated as chat. */
  scan(): boolean {
    const store = this.store();
    if (!store) return false;
    try {
      const snapshot = store.latestCursor();
      if (snapshot > this.lastScanned) {
        const events = store.range({ fromCursor: this.lastScanned + 1, toCursor: snapshot });
        for (const event of events) {
          if (!isChatEvent(event)) continue;
          this.pending = Math.max(this.pending, event.cursor);
        }
        this.lastScanned = snapshot;
      }
      this.scanFailed = false;
      return this.pending > this.consumed;
    } catch {
      this.scanFailed = true;
      return true;
    }
  }

  /** Called on delivering/model phases. Marks the current turn external. */
  beginTurn(): boolean {
    const external = this.scan();
    if (external) {
      this.currentTurnExternal = true;
      this.turnCursor = Math.max(this.turnCursor, this.pending);
    }
    return external;
  }

  /** Read-only boundary check; must not consume evidence. */
  blockStart(): boolean {
    return this.scan();
  }

  /** Consume only evidence observed by a real turn; never at a bare idle boundary. */
  settleTurn(): { hadExternal: boolean; scanFailed: boolean } {
    const hadExternal = this.currentTurnExternal;
    const cursor = this.turnCursor;
    this.scan();
    if (hadExternal && !this.scanFailed) {
      this.consumed = Math.max(this.consumed, cursor);
      this.currentTurnExternal = false;
      this.turnCursor = 0;
    }
    return { hadExternal, scanFailed: this.scanFailed };
  }
}
