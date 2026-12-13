/**
 * Voice-paced reading driver extracted from BookfishWorld.
 *
 * Owns only the one-second timer and the "fully played segment may be confirmed"
 * decision. It never touches Library state; the scheduler port still creates the
 * opportunity and the World still sets the reading-turn flag.
 */
export interface VoiceBatchDriverPorts {
  voiceGateOn(): boolean;
  scheduler: {
    setVoiceBatchMode(on: boolean): void;
    requestVoiceBatch(bookKey: string): Promise<{ accepted?: boolean } | null | undefined>;
  };
  library: {
    status(): { current: { key: string; positionSegments: number } | null };
  };
  voice: {
    status(): { bookKey: string | null; phase: string; voicedUpTo: number | null };
  };
  shouldBlock(): boolean;
  setReadingTurn(value: boolean): void;
  setTimer?: (callback: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearTimer?: (timer: ReturnType<typeof setInterval>) => void;
}

export class VoiceBatchDriver {
  private timer?: ReturnType<typeof setInterval>;
  constructor(private readonly ports: VoiceBatchDriverPorts) {}

  start(): void {
    if (this.timer) return;
    const set = this.ports.setTimer ?? ((callback, ms) => setInterval(callback, ms));
    this.timer = set(() => this.tick(), 1000);
    (this.timer as { unref?: () => void }).unref?.();
  }

  stop(): void {
    if (!this.timer) return;
    const clear = this.ports.clearTimer ?? (timer => clearInterval(timer));
    clear(this.timer);
    this.timer = undefined;
  }

  get running(): boolean {
    return this.timer !== undefined;
  }

  tick(): void {
    const voiceOn = this.ports.voiceGateOn();
    this.ports.scheduler.setVoiceBatchMode(voiceOn);
    if (!voiceOn) return;
    const current = this.ports.library.status().current;
    if (!current) return;
    let voice: { bookKey: string | null; phase: string; voicedUpTo: number | null } | null;
    try { voice = this.ports.voice.status(); } catch { voice = null; }
    if (!voice) return;
    if (voice.bookKey !== current.key) return;
    if (voice.phase !== 'playing' && voice.phase !== 'waiting_content') return;
    if (voice.voicedUpTo === null) return;
    if (current.positionSegments > voice.voicedUpTo) return;
    if (this.ports.shouldBlock()) return;
    this.ports.setReadingTurn(true);
    void this.ports.scheduler.requestVoiceBatch(current.key).then(result => {
      if (!result || result.accepted !== true) this.ports.setReadingTurn(false);
    }).catch(() => this.ports.setReadingTurn(false));
  }
}
