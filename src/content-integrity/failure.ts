/**
 * Structured integrity-review failure. A failed review is recorded as
 * "unavailable" with the stage and the dimensions that were not checked; it is
 * never silently written as N0 and never escalated to N4 by itself.
 */
import type { IntegrityFailureStage, IntegrityUnavailable } from './model.ts';

export const INTEGRITY_DIMENSIONS = {
  direct: ['decoded_text', 'chapter_headings', 'body_hashes', 'catalog_sequence', 'external_comparison'],
  chapter: ['catalog_sequence', 'chapter_identity', 'body_hashes', 'external_comparison'],
  finalized: ['catalog_sequence', 'body_coverage', 'version_consistency', 'external_comparison'],
  engine: ['engine_issues', 'chapter_coverage'],
  unusable: ['decoded_text', 'readability'],
} as const;

export interface IntegrityFailureContext {
  stage: IntegrityFailureStage;
  error: unknown;
  /** Dimensions that completed before the failure. */
  completed?: readonly string[];
  /** Dimensions that could not be verified. */
  missing?: readonly string[];
  retryable?: boolean;
  now?: () => Date;
}

function messageOf(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? 'unknown error');
  return raw.replace(/\s+/gu, ' ').trim().slice(0, 300) || 'unknown error';
}

export function integrityUnavailable(context: IntegrityFailureContext): IntegrityUnavailable {
  return {
    available: false,
    stage: context.stage,
    completed: [...new Set(context.completed ?? [])].slice(0, 16),
    missing: [...new Set(context.missing ?? [])].slice(0, 16),
    retryable: context.retryable !== false,
    reviewable: true,
    message: messageOf(context.error),
    at: (context.now?.() ?? new Date()).toISOString(),
  };
}

export function integrityWarningMessage(record: IntegrityUnavailable): string {
  const missing = record.missing.length ? `；未完成：${record.missing.slice(0, 6).join(',')}` : '';
  const completed = record.completed.length ? `；已完成：${record.completed.slice(0, 6).join(',')}` : '';
  return `完整性审查未完成（阶段 ${record.stage}）${completed}${missing}；正文保留，可复核：${record.message}`.slice(0, 300);
}
