/**
 * A3 diagnostics receiver.
 *
 * This is a leaf module: it never imports the World, Library, WebUI, storage or
 * feature code. Callers create a local trace at an entry point and pass it
 * explicitly to async work. Only the whitelisted fields below may be recorded;
 * novel text, prompts, secrets, URLs, paths, group chat, raw exceptions and
 * user identifiers have no field and cannot be attached.
 *
 * Recording is best-effort and must never change business behavior: validation,
 * buffering and logger calls are all isolated from the caller's control flow.
 * Errors are recorded once at the boundary with a short code; the original
 * exception still propagates normally.
 */

export const DIAGNOSTIC_FIELDS = [
  'traceId', 'parentId', 'operation', 'module', 'step', 'outcome',
  'code', 'durationMs', 'attempt', 'commitState',
] as const;

export type DiagnosticOutcome = 'started' | 'ok' | 'failed' | 'skipped';
export type CommitState = 'before' | 'after' | 'unknown';

export interface DiagnosticEvent {
  traceId: string;
  parentId?: string;
  operation: string;
  module: string;
  step: string;
  outcome: DiagnosticOutcome;
  code?: string;
  durationMs?: number;
  attempt?: number;
  commitState?: CommitState;
}

export interface DiagnosticLogger {
  debug?(message: string, fields?: Record<string, unknown>): void;
  warn?(message: string, fields?: Record<string, unknown>): void;
  error?(message: string, fields?: Record<string, unknown>): void;
}

export interface DiagnosticsOptions {
  /** false disables recording entirely; traces stay safe no-ops. */
  enabled?: boolean;
  /** Debug mode keeps a bounded in-memory buffer; production logs failures only. */
  debug?: boolean;
  /** Maximum buffered events in debug mode. */
  limit?: number;
  logger?: DiagnosticLogger;
  now?: () => number;
}

const TOKEN = /^[A-Za-z0-9._:-]{1,80}$/u;
const OUTCOMES = new Set<DiagnosticOutcome>(['started', 'ok', 'failed', 'skipped']);
const COMMIT_STATES = new Set<CommitState>(['before', 'after', 'unknown']);
const MAX_DURATION_MS = 86_400_000;
const MAX_ATTEMPT = 1000;

function token(value: unknown): string | undefined {
  return typeof value === 'string' && TOKEN.test(value) ? value : undefined;
}

function finiteDuration(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_DURATION_MS
    ? Math.round(value)
    : undefined;
}

function attempt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_ATTEMPT
    ? value
    : undefined;
}

/** Stable, sanitized code for locating the failing stage; never the raw message. */
export function diagnosticCode(error: unknown, fallback = 'operation_failed'): string {
  const message = (error instanceof Error ? error.message : String(error ?? '')).toLowerCase();
  if (/abort|cancel|中止|取消/u.test(message)) return 'cancelled';
  if (/paused|暂停/u.test(message)) return 'paused';
  if (/stale|expired|过期/u.test(message)) return 'stale';
  if (/enospc|disk full|磁盘|空间不足/u.test(message)) return 'disk_full';
  if (/eacces|eperm|permission|权限/u.test(message)) return 'permission';
  if (/timeout|timed out|超时/u.test(message)) return 'timeout';
  if (/integrity|verify|核验/u.test(message)) return 'integrity';
  if (/network|offline|fetch failed|网络/u.test(message)) return 'network';
  if (/not mounted|not open|closed|尚未启动|未运行/u.test(message)) return 'not_mounted';
  return fallback;
}

export class Diagnostics {
  private readonly logger?: DiagnosticLogger;
  private readonly now: () => number;
  private readonly limit: number;
  private nextTrace = 1;
  private buffer: DiagnosticEvent[] = [];

  constructor(private readonly options: DiagnosticsOptions = {}) {
    this.logger = options.logger;
    this.now = options.now ?? Date.now;
    this.limit = Number.isSafeInteger(options.limit) && (options.limit as number) > 0 ? Math.min(options.limit as number, 10_000) : 500;
  }

  get enabled(): boolean {
    return this.options.enabled !== false;
  }

  get debug(): boolean {
    return this.options.debug === true;
  }

  get size(): number {
    return this.buffer.length;
  }

  nowMs(): number {
    return this.now();
  }

  begin(operation: string, module: string, options: { parentId?: string; attempt?: number } = {}): Trace {
    if (!this.enabled) return new Trace(this, '', operation, module, token(options.parentId));
    const traceId = `bf-${this.nextTrace++}`;
    return new Trace(this, traceId, token(operation) ?? 'invalid.operation', token(module) ?? 'invalid.module',
      token(options.parentId), attempt(options.attempt));
  }

  /** Accepts an untrusted object and copies only the whitelisted, valid fields. */
  record(input: Record<string, unknown>): void {
    if (!this.enabled) return;
    try {
      const outcome = typeof input.outcome === 'string' && OUTCOMES.has(input.outcome as DiagnosticOutcome)
        ? input.outcome as DiagnosticOutcome
        : undefined;
      const commitState = typeof input.commitState === 'string' && COMMIT_STATES.has(input.commitState as CommitState)
        ? input.commitState as CommitState
        : undefined;
      const event: DiagnosticEvent = {
        traceId: token(input.traceId) ?? '',
        operation: token(input.operation) ?? '',
        module: token(input.module) ?? '',
        step: token(input.step) ?? '',
        outcome: outcome ?? 'failed',
      };
      if (!event.traceId || !event.operation || !event.module || !event.step || !outcome) return;
      const parentId = token(input.parentId);
      if (parentId) event.parentId = parentId;
      const code = token(input.code);
      if (code) event.code = code;
      const durationMs = finiteDuration(input.durationMs);
      if (durationMs !== undefined) event.durationMs = durationMs;
      const attempts = attempt(input.attempt);
      if (attempts !== undefined) event.attempt = attempts;
      if (commitState) event.commitState = commitState;

      if (this.debug) {
        this.buffer.push(event);
        if (this.buffer.length > this.limit) this.buffer.splice(0, this.buffer.length - this.limit);
        if (this.logger?.debug) this.safeLog('debug', 'bookfish.diagnostic', event);
      }
      if (event.outcome === 'failed' && this.logger?.warn) this.safeLog('warn', 'bookfish.diagnostic.failure', event);
    } catch {
      // Diagnostics never break the business path.
    }
  }

  snapshot(): DiagnosticEvent[] {
    return this.buffer.map(event => ({ ...event }));
  }

  clear(): void {
    this.buffer = [];
  }

  private safeLog(level: 'debug' | 'warn', message: string, event: DiagnosticEvent): void {
    try {
      const logger = this.logger;
      const fn = logger?.[level];
      if (fn) fn.call(logger, message, { ...event });
    } catch {
      // A failing log outlet must not change business behavior.
    }
  }
}

export class Trace {
  constructor(
    private readonly diagnostics: Diagnostics,
    readonly traceId: string,
    readonly operation: string,
    readonly module: string,
    readonly parentId?: string,
    readonly attempt?: number,
  ) {}

  /** Explicit association for async work started by this trace. */
  child(operation: string, module: string, options: { attempt?: number } = {}): Trace {
    return this.diagnostics.begin(operation, module, {
      ...(this.traceId ? { parentId: this.traceId } : {}),
      ...(options.attempt !== undefined ? { attempt: options.attempt } : {}),
    });
  }

  step(step: string, module = this.module): TraceStep {
    return new TraceStep(this, step, module);
  }

  nowMs(): number {
    return this.diagnostics.nowMs();
  }

  event(fields: { step: string; outcome: DiagnosticOutcome; module?: string; code?: string; durationMs?: number; attempt?: number; commitState?: CommitState }): void {
    if (!this.traceId) return;
    this.diagnostics.record({
      traceId: this.traceId,
      ...(this.parentId ? { parentId: this.parentId } : {}),
      operation: this.operation,
      module: fields.module ?? this.module,
      step: fields.step,
      outcome: fields.outcome,
      ...(fields.code ? { code: fields.code } : {}),
      ...(fields.durationMs !== undefined ? { durationMs: fields.durationMs } : {}),
      ...(fields.attempt !== undefined || this.attempt !== undefined ? { attempt: fields.attempt ?? this.attempt } : {}),
      ...(fields.commitState ? { commitState: fields.commitState } : {}),
    });
  }

  ok(step: string, extra: { module?: string; code?: string; commitState?: CommitState } = {}): void {
    this.event({ step, outcome: 'ok', ...extra });
  }

  fail(step: string, code: string, extra: { module?: string; commitState?: CommitState; attempt?: number } = {}): void {
    this.event({ step, outcome: 'failed', code, ...extra });
  }

  skip(step: string, code?: string, extra: { module?: string } = {}): void {
    this.event({ step, outcome: 'skipped', ...(code ? { code } : {}), ...extra });
  }
}

export class TraceStep {
  private readonly startedAt: number;

  constructor(
    private readonly trace: Trace,
    readonly step: string,
    readonly module: string,
  ) {
    this.startedAt = this.trace.nowMs();
  }

  ok(extra: { code?: string; commitState?: CommitState } = {}): void {
    this.finish('ok', extra);
  }

  fail(code: string, extra: { commitState?: CommitState; attempt?: number } = {}): void {
    this.finish('failed', { code, ...extra });
  }

  skip(code?: string, extra: { commitState?: CommitState } = {}): void {
    this.finish('skipped', { ...(code ? { code } : {}), ...extra });
  }

  private finish(outcome: DiagnosticOutcome, extra: { code?: string; commitState?: CommitState; attempt?: number }): void {
    const durationMs = Math.max(0, Math.round(this.trace.nowMs() - this.startedAt));
    this.trace.event({
      step: this.step,
      module: this.module,
      outcome,
      durationMs,
      ...(extra.code ? { code: extra.code } : {}),
      ...(extra.commitState ? { commitState: extra.commitState } : {}),
      ...(extra.attempt !== undefined ? { attempt: extra.attempt } : {}),
    });
  }
}
