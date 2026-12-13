/**
 * A2 transcript comparator.
 *
 * Deep-compares two normalized transcripts and labels the difference so a
 * failed freeze test says whether the candidate lost an event, advanced a
 * duplicate confirmation, claimed completion early, or changed persisted /
 * restart state. It is intentionally stricter than a JSON snapshot: event
 * order is significant and is never sorted away.
 */
import type { FreezeTranscript } from './harness.ts';

export type FindingCode =
  | 'missing_event'
  | 'unexpected_event'
  | 'event_order'
  | 'duplicate_advance'
  | 'wrong_completion'
  | 'behavior_mismatch'
  | 'persistence_mismatch'
  | 'restart_mismatch';

export interface Finding {
  code: FindingCode;
  path: string;
  expected: unknown;
  actual: unknown;
}

export interface CompareResult {
  ok: boolean;
  findings: Finding[];
}

const MAX_FINDINGS = 25;

function classify(path: string, expected: unknown, actual: unknown): FindingCode {
  const relative = path.replace(/^transcript\./u, '');
  if (relative.startsWith('events') || relative.startsWith('restart.events')) {
    if (actual === undefined) return 'missing_event';
    if (expected === undefined) return 'unexpected_event';
    return 'event_order';
  }
  if (path.includes('duplicate') || path.includes('confirmedSegments') || path.includes('frontier')) return 'duplicate_advance';
  if (path.includes('complete')) return 'wrong_completion';
  if (relative.startsWith('persisted')) return 'persistence_mismatch';
  if (relative.startsWith('restart')) return 'restart_mismatch';
  return 'behavior_mismatch';
}

function walk(expected: unknown, actual: unknown, path: string, findings: Finding[]): void {
  if (findings.length >= MAX_FINDINGS) return;
  if (Object.is(expected, actual)) return;
  if (Array.isArray(expected) || Array.isArray(actual)) {
    if (!Array.isArray(expected) || !Array.isArray(actual)) {
      findings.push({ code: classify(path, expected, actual), path, expected, actual });
      return;
    }
    const length = Math.max(expected.length, actual.length);
    for (let index = 0; index < length; index++) {
      walk(expected[index], actual[index], `${path}[${index}]`, findings);
      if (findings.length >= MAX_FINDINGS) return;
    }
    return;
  }
  if (expected !== null && actual !== null && typeof expected === 'object' && typeof actual === 'object') {
    const left = expected as Record<string, unknown>;
    const right = actual as Record<string, unknown>;
    const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
    for (const key of keys) {
      walk(left[key], right[key], `${path}.${key}`, findings);
      if (findings.length >= MAX_FINDINGS) return;
    }
    return;
  }
  findings.push({ code: classify(path, expected, actual), path, expected, actual });
}

export function compareTranscripts(expected: FreezeTranscript, actual: FreezeTranscript): CompareResult {
  const findings: Finding[] = [];
  walk(expected, actual, 'transcript', findings);
  return { ok: findings.length === 0, findings };
}
