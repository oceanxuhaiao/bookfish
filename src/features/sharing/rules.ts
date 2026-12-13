/**
 * Pure sharing decisions: trigger gates, quiet-hour arithmetic and the exact
 * opportunity/claim wording. The send port stays the host's deferred event and
 * the model's existing pet_say; this module never sends anything.
 */

export type ShareBlockReason =
  | 'stopped' | 'disabled' | 'quiet_hours' | 'paused' | 'no_candidate'
  | 'text_limit' | 'different_book' | 'cooldown';

export interface ShareGateInput {
  mounted: boolean;
  enabled: boolean;
  quiet: boolean;
  paused: boolean;
  candidate: { bookKey: string; textFits: boolean } | null;
  currentBookKey: string | null;
  lastAttempt: number;
  now: number;
  cooldownMs: number;
}

export function sharingGate(input: ShareGateInput): ShareBlockReason | null {
  if (!input.mounted) return 'stopped';
  if (!input.enabled) return 'disabled';
  if (input.quiet) return 'quiet_hours';
  if (input.paused) return 'paused';
  if (!input.candidate) return 'no_candidate';
  if (!input.candidate.textFits) return 'text_limit';
  if (input.candidate.bookKey !== input.currentBookKey) return 'different_book';
  if (input.lastAttempt && input.now < input.lastAttempt + input.cooldownMs) return 'cooldown';
  return null;
}

export interface QuietLimits {
  quiet: boolean;
  startMinute: number;
  endMinute: number;
}

/** Minute-precision quiet window in the deployment timezone; equal ends mean all day. */
export function quietAt(now: number, timezone: string, limits: QuietLimits): boolean {
  if (!limits.quiet) return false;
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const minute = Number(parts.find(part => part.type === 'hour')!.value) * 60 + Number(parts.find(part => part.type === 'minute')!.value);
  return limits.startMinute === limits.endMinute
    || (limits.startMinute < limits.endMinute
      ? minute >= limits.startMinute && minute < limits.endMinute
      : minute >= limits.startMinute || minute < limits.endMinute);
}

/** The deferred event carries no book text; only an id and the output protocol. */
export function shareOpportunityPrompt(shareId: string): string {
  return `Optional reading share opportunity shareId=${shareId}. User conversation takes priority. Call bookfish_claim_share and WAIT for its success before any desktop output. If granted, use the exact returned text once with pet_say, then bookfish_share(action="report") with the actual receipt/outcome. If unavailable, report unavailable; never fall back to voice, console or another channel. Do not read ahead or write feelings. The event contains no book text. You may instead bookfish_share(action="drop"). Do not output during quiet hours or after the permit expires.`;
}

/** Claim receipt wording; it grants one attempt, not a confirmed display. */
export function claimInstruction(): string {
  return 'Only use this exact text once with pet_say before expiresAt and while settings still permit sharing. Report the actual receipt. No tool available means unavailable; never use another channel.';
}
