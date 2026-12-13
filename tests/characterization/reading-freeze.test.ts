import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { runReadingScenario, readFixture, writeFixture, type FreezeTranscript } from './harness.ts';
import { compareTranscripts } from './compare.ts';

const FIXED_TIME = new Date('2026-11-07T02:00:00Z');
let baseline: FreezeTranscript;

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

beforeAll(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(FIXED_TIME);
  try {
    baseline = await runReadingScenario();
  } finally {
    vi.useRealTimers();
  }
}, 30000);

afterAll(() => {
  vi.useRealTimers();
});

describe('A2 reading behavior freeze', () => {
  it('runs twice deterministically and matches the sealed original transcript', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_TIME);
    let second: FreezeTranscript;
    try {
      second = await runReadingScenario();
    } finally {
      vi.useRealTimers();
    }

    const deterministic = compareTranscripts(baseline, second);
    expect(deterministic.findings).toEqual([]);

    if (process.env.BOOKFISH_RECORD_CHARACTERIZATION === '1') {
      writeFixture(baseline);
      return;
    }

    const sealed = readFixture();
    const result = compareTranscripts(sealed, baseline);
    expect(result.findings).toEqual([]);
  }, 30000);

  it('detects a missing event instead of accepting a quieter transcript', () => {
    const tampered = clone(baseline);
    tampered.events.splice(1, 1);
    const result = compareTranscripts(baseline, tampered);
    expect(result.ok).toBe(false);
    expect(result.findings.some(item => item.code === 'missing_event')).toBe(true);
  });

  it('detects event reordering instead of sorting the stream', () => {
    const tampered = clone(baseline);
    const first = tampered.events[1];
    const second = tampered.events[2];
    if (first && second) {
      tampered.events[1] = second;
      tampered.events[2] = first;
    }
    const result = compareTranscripts(baseline, tampered);
    expect(result.ok).toBe(false);
    expect(result.findings.some(item => item.code === 'event_order')).toBe(true);
  });

  it('detects a duplicate confirmation that advanced the frontier again', () => {
    const tampered = clone(baseline);
    const replay = tampered.steps.find(item => item.name === 'finish:1-replay');
    expect(replay).toBeDefined();
    const value = replay!.value as { duplicate?: boolean };
    value.duplicate = false;
    const after = tampered.steps.find(item => item.name === 'status:after-two-segments');
    const current = (after?.value as { library?: { current?: { confirmedSegments?: number } } } | undefined)?.library?.current;
    if (current && typeof current.confirmedSegments === 'number') current.confirmedSegments += 1;
    const result = compareTranscripts(baseline, tampered);
    expect(result.ok).toBe(false);
    expect(result.findings.some(item => item.code === 'duplicate_advance')).toBe(true);
  });

  it('detects a premature completion claim', () => {
    const tampered = clone(baseline);
    const after = tampered.steps.find(item => item.name === 'status:after-two-segments');
    const current = (after?.value as { library?: { current?: { complete?: boolean } } } | undefined)?.library?.current;
    expect(current).toBeDefined();
    current!.complete = true;
    const result = compareTranscripts(baseline, tampered);
    expect(result.ok).toBe(false);
    expect(result.findings.some(item => item.code === 'wrong_completion')).toBe(true);
  });
});
