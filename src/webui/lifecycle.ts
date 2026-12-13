/**
 * WebUI request and teardown primitives.
 *
 * `LatestRequest` makes slow panel reads last-write-wins: a response from an
 * older page/request can never overwrite a newer one after a switch. `Disposer`
 * runs teardown callbacks once, in reverse order, and keeps one failing cleanup
 * from skipping the rest.
 */

export class LatestRequest {
  private revision = 0;
  private readonly isClosed: () => boolean;

  constructor(isClosed: () => boolean = () => false) {
    this.isClosed = isClosed;
  }

  /** Start one logical read; only the newest sequence may publish. */
  begin(): number {
    return ++this.revision;
  }

  isCurrent(sequence: number): boolean {
    return !this.isClosed() && sequence === this.revision;
  }

  /** A page switch/dispose invalidates every in-flight response. */
  invalidate(): void {
    this.revision++;
  }
}

export class Disposer {
  private callbacks: Array<() => void> = [];
  private done = false;

  get disposed(): boolean {
    return this.done;
  }

  add(callback: () => void): void {
    if (this.done) return;
    this.callbacks.push(callback);
  }

  dispose(): void {
    if (this.done) return;
    this.done = true;
    for (const callback of this.callbacks.splice(0).reverse()) {
      try { callback(); } catch { /* one failed cleanup must not skip the rest */ }
    }
  }
}
