import { describe, expect, it } from 'vitest';
import { claimInstruction, quietAt, shareOpportunityPrompt, sharingGate, type ShareGateInput } from '../../src/features/sharing/rules.ts';

const NOW = Date.parse('2026-11-23T14:00:00Z'); // 22:00 Asia/Shanghai
const base: ShareGateInput = {
  mounted: true, enabled: true, quiet: false, paused: false,
  candidate: { bookKey: 'b1', textFits: true }, currentBookKey: 'b1', lastAttempt: 0, now: NOW, cooldownMs: 60_000,
};

describe('B5 sharing rules without a host or a real channel', () => {
  it('orders trigger gates exactly and only allows a fully clear candidate', () => {
    expect(sharingGate({ ...base, mounted: false })).toBe('stopped');
    expect(sharingGate({ ...base, enabled: false })).toBe('disabled');
    expect(sharingGate({ ...base, quiet: true })).toBe('quiet_hours');
    expect(sharingGate({ ...base, paused: true })).toBe('paused');
    expect(sharingGate({ ...base, candidate: null })).toBe('no_candidate');
    expect(sharingGate({ ...base, candidate: { bookKey: 'b1', textFits: false } })).toBe('text_limit');
    expect(sharingGate({ ...base, candidate: { bookKey: 'b2', textFits: true } })).toBe('different_book');
    expect(sharingGate({ ...base, lastAttempt: NOW - 59_999 })).toBe('cooldown');
    expect(sharingGate({ ...base, lastAttempt: NOW - 60_000 })).toBeNull();
    expect(sharingGate(base)).toBeNull();
  });

  it('handles same-day, cross-midnight and all-day quiet windows', () => {
    const night = { quiet: true, startMinute: 1320, endMinute: 480 };
    expect(quietAt(NOW, 'Asia/Shanghai', night)).toBe(true); // 22:00
    expect(quietAt(Date.parse('2026-11-23T17:00:00Z'), 'Asia/Shanghai', night)).toBe(true); // next day 01:00
    expect(quietAt(Date.parse('2026-11-24T00:00:00Z'), 'Asia/Shanghai', night)).toBe(false); // 08:00 exclusive
    expect(quietAt(Date.parse('2026-11-23T02:00:00Z'), 'Asia/Shanghai', night)).toBe(false); // 10:00
    const noon = { quiet: true, startMinute: 720, endMinute: 780 };
    expect(quietAt(Date.parse('2026-11-23T04:00:00Z'), 'Asia/Shanghai', noon)).toBe(true); // 12:00
    expect(quietAt(Date.parse('2026-11-23T05:00:00Z'), 'Asia/Shanghai', noon)).toBe(false); // 13:00
    expect(quietAt(NOW, 'Asia/Shanghai', { quiet: true, startMinute: 600, endMinute: 600 })).toBe(true);
    expect(quietAt(NOW, 'Asia/Shanghai', { quiet: false, startMinute: 0, endMinute: 1440 })).toBe(false);
  });

  it('builds an opportunity prompt with no book text and a one-attempt claim instruction', () => {
    const prompt = shareOpportunityPrompt('share-1');
    expect(prompt).toContain('shareId=share-1');
    expect(prompt).toContain('The event contains no book text');
    expect(prompt).toContain('bookfish_claim_share');
    expect(prompt).toContain('pet_say');
    expect(prompt).toContain('never fall back to voice, console or another channel');
    const claim = claimInstruction();
    expect(claim).toContain('exact text once with pet_say');
    expect(claim).toContain('Report the actual receipt');
    expect(claim).toContain('never use another channel');
  });
});
