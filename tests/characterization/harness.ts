/**
 * A2 behavior freeze harness.
 *
 * Runs the real World from a synthetic library with a fixed clock and a fixed
 * call script (the model stands in for a deterministic caller). The transcript
 * keeps only behavior-relevant projections: tool outcomes, exception text,
 * event order/trigger, persisted state and restart state. Random ids are
 * aliased by first appearance, and novel text is reduced to length + digest.
 *
 * This file is test-only. It must not be imported by production code.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EventEnvelope, ToolCallContext, WorldHost } from 'cortico/core/types.ts';
import { fakeWorldContext } from 'cortico/extensions/dry-mount.ts';
import { BOOKFISH } from '../../src/definition.ts';
import { FakeHost } from '../helpers/fake-host.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
export const FIXTURE_PATH = join(HERE, 'fixtures', 'reading-transcript.json');

export interface FreezeEvent {
  type: string;
  trigger: string | null;
  deferred: boolean;
  text: string | null;
  meta: unknown;
}

export interface FreezeStep {
  name: string;
  ok: boolean;
  value?: unknown;
  error?: string;
}

export interface FreezeTranscript {
  version: 1;
  scenario: 'reading-freeze';
  events: FreezeEvent[];
  steps: FreezeStep[];
  persisted: unknown;
  restart: {
    events: FreezeEvent[];
    status: unknown;
    readNext: unknown;
  };
}

interface AliasContext {
  scratchDir: string;
  dataDir: string;
  ids: Map<string, string>;
  books: Map<string, string>;
  nextId: number;
  nextBook: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const UUID_GLOBAL = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/giu;
const LONG_TEXT = 80;

function sha(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

function textView(text: string): { chars: number; sha16: string } {
  return { chars: Array.from(text).length, sha16: sha(text) };
}

function aliasId(ctx: AliasContext, value: string): string {
  const known = ctx.ids.get(value);
  if (known) return known;
  const alias = `<id:${ctx.nextId++}>`;
  ctx.ids.set(value, alias);
  return alias;
}

function aliasBook(ctx: AliasContext, value: string): string {
  const known = ctx.books.get(value);
  if (known) return known;
  const alias = `<book:${ctx.nextBook++}>`;
  ctx.books.set(value, alias);
  return alias;
}

function sanitize(value: unknown, ctx: AliasContext, field?: string): unknown {
  if (typeof value === 'string') {
    let text = value;
    if (ctx.dataDir) text = text.split(ctx.dataDir).join('<dataDir>');
    if (ctx.scratchDir) text = text.split(ctx.scratchDir).join('<scratch>');
    for (const [raw, alias] of ctx.books) text = text.split(raw).join(alias);
    for (const [raw, alias] of ctx.ids) text = text.split(raw).join(alias);
    text = text.replace(UUID_GLOBAL, matched => aliasId(ctx, matched));
    if (field === 'bookKey' || field === 'selected') return aliasBook(ctx, value);
    return text;
  }
  if (Array.isArray(value)) return value.map(item => sanitize(item, ctx));
  if (value !== null && typeof value === 'object') {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      const outputKey = UUID.test(key) ? aliasId(ctx, key) : key;
      if (key === 'text' && typeof item === 'string' && item.length >= LONG_TEXT) output[outputKey] = textView(item);
      else if (key === 'base64' && typeof item === 'string') output[outputKey] = textView(item);
      else output[outputKey] = sanitize(item, ctx, key);
    }
    return output;
  }
  return value;
}

function recordEvent(event: EventEnvelope, trigger: string | null, ctx: AliasContext, deferred = false): FreezeEvent {
  return {
    type: event.type,
    trigger,
    deferred,
    text: typeof event.text === 'string' ? String(sanitize(event.text, ctx)) : null,
    meta: sanitize(event.meta, ctx),
  };
}

function attachRecorder(host: FakeHost, ctx: AliasContext): FreezeEvent[] {
  const events: FreezeEvent[] = [];
  const original = host.pushEvent.bind(host);
  host.pushEvent = async (event, opts) => {
    const full = await original(event, opts);
    events.push(recordEvent(full, opts?.trigger ?? null, ctx));
    return full;
  };
  host.pushDeferred = ((event, opts) => {
    events.push({
      type: event.type,
      trigger: opts?.trigger ?? null,
      deferred: true,
      text: null,
      meta: sanitize(event.meta, ctx),
    });
  }) as WorldHost['pushDeferred'];
  return events;
}

function modelStatus(value: unknown): unknown {
  const status = value as {
    lifecycle: unknown; readingAvailable: unknown; automaticReadingAvailable: unknown; selectedMode: unknown;
    cognition: unknown; networkEnabled: unknown; reviewError: unknown; output: unknown;
    scheduler: { routine: unknown; enabled: unknown; reason: unknown; active: unknown; manual?: { state?: unknown } | null; budget: { tasks: unknown; chars: unknown; taskCap: unknown }; goal: { completed: unknown; target: unknown; reached: unknown } };
    library: { mounted: unknown; paused: unknown; providedChars: unknown; pending: { segmentId: unknown } | null; current: { key: string; title: unknown; totalSegments: unknown; confirmedSegments: unknown; confirmedChars: unknown; progress: unknown; complete: unknown; readiness: unknown } | null };
    plan: unknown;
  };
  return {
    lifecycle: status.lifecycle,
    readingAvailable: status.readingAvailable,
    automaticReadingAvailable: status.automaticReadingAvailable,
    selectedMode: status.selectedMode,
    cognition: status.cognition,
    networkEnabled: status.networkEnabled,
    reviewError: status.reviewError,
    output: status.output,
    scheduler: {
      routine: status.scheduler.routine,
      enabled: status.scheduler.enabled,
      reason: status.scheduler.reason,
      active: status.scheduler.active !== null && status.scheduler.active !== undefined,
      manualState: status.scheduler.manual?.state ?? null,
      budget: status.scheduler.budget,
      goal: status.scheduler.goal,
    },
    library: {
      mounted: status.library.mounted,
      paused: status.library.paused,
      providedChars: status.library.providedChars,
      pendingSegment: status.library.pending?.segmentId ?? null,
      current: status.library.current ? {
        key: status.library.current.key,
        title: status.library.current.title,
        totalSegments: status.library.current.totalSegments,
        confirmedSegments: status.library.current.confirmedSegments,
        confirmedChars: status.library.current.confirmedChars,
        progress: status.library.current.progress,
        complete: status.library.current.complete,
        readiness: status.library.current.readiness,
      } : null,
    },
    plan: status.plan,
  };
}

function summarizeImport(value: unknown, ctx: AliasContext): unknown {
  const result = value as { duplicate?: boolean; book?: { key?: string; title?: string; totalChars?: number; totalSegments?: number; integrity?: { state?: string }; completeness?: { state?: string } } };
  const book = result.book ?? {};
  return {
    duplicate: result.duplicate === true,
    bookKey: book.key ? aliasBook(ctx, book.key) : null,
    title: book.title ?? null,
    totalChars: book.totalChars ?? null,
    totalSegments: book.totalSegments ?? null,
    integrity: book.integrity?.state ?? null,
    completeness: book.completeness?.state ?? null,
  };
}

function summarizeRead(value: unknown, ctx: AliasContext): unknown {
  const result = value as {
    complete?: boolean; bookKey?: string; taskId?: string; segmentId?: number; expiresAt?: number;
    progressAdvanced?: boolean; batch?: { count?: number; chars?: number };
    segments?: Array<{ taskId?: string; segmentId?: number; segment?: { text?: string } }>;
    segment?: { text?: string };
  };
  return {
    complete: result.complete === true,
    bookKey: result.bookKey ? aliasBook(ctx, result.bookKey) : null,
    taskId: result.taskId ? aliasId(ctx, result.taskId) : null,
    segmentId: result.segmentId ?? null,
    text: typeof result.segment?.text === 'string' ? textView(result.segment.text) : null,
    batch: { count: result.batch?.count ?? 0, chars: result.batch?.chars ?? 0 },
    segments: (result.segments ?? []).map(item => ({
      taskId: item.taskId ? aliasId(ctx, item.taskId) : null,
      segmentId: item.segmentId ?? null,
      text: typeof item.segment?.text === 'string' ? textView(item.segment.text) : null,
    })),
    progressAdvanced: result.progressAdvanced === true,
  };
}

function summarizeFinish(value: unknown, ctx: AliasContext): unknown {
  const result = value as { duplicate?: boolean; receipt?: { bookKey?: string; segmentId?: number; frontier?: number; confirmedChars?: number; understanding?: string; episodeId?: string } };
  const receipt = result.receipt ?? {};
  return {
    duplicate: result.duplicate === true,
    receipt: {
      bookKey: receipt.bookKey ? aliasBook(ctx, receipt.bookKey) : null,
      segmentId: receipt.segmentId ?? null,
      frontier: receipt.frontier ?? null,
      confirmedChars: receipt.confirmedChars ?? null,
      understanding: receipt.understanding ?? null,
      episodeId: receipt.episodeId ? aliasId(ctx, receipt.episodeId) : null,
    },
  };
}

function sanitizePersisted(value: unknown, ctx: AliasContext): unknown {
  const filtered = sanitize(value, ctx) as Record<string, unknown>;
  return filtered;
}

function rawFileSnapshot(dataDir: string, ctx: AliasContext): unknown {
  const base = join(dataDir, 'bookfish');
  const library = JSON.parse(readFileSync(join(base, 'library.json'), 'utf8')) as {
    schema: number; generation: number; selected: string | null; paused: boolean;
    books: Array<{ book: { $bookBlob?: string; key?: string }; frontier: number }>;
    episodes: unknown[]; reviewJobs: unknown[]; reviews: unknown[];
    plan: { enabled: boolean; revision: number; items: Array<{ bookKey: string }> };
    selection: { intents: unknown[]; queue: unknown[] };
    importBatches: unknown[];
  };
  const budgetPath = join(base, 'reading-budget.json');
  const budget = existsSync(budgetPath) ? JSON.parse(readFileSync(budgetPath, 'utf8')) : null;
  return {
    schema: library.schema,
    generation: library.generation,
    selected: library.selected ? aliasBook(ctx, library.selected) : null,
    paused: library.paused,
    books: library.books.map(entry => ({
      key: entry.book.key ? aliasBook(ctx, entry.book.key) : null,
      splitBlob: typeof entry.book.$bookBlob === 'string',
      frontier: entry.frontier,
    })),
    counts: {
      episodes: library.episodes.length,
      reviews: library.reviews.length,
      reviewJobs: library.reviewJobs.length,
      planItems: library.plan.items.length,
      selectionIntents: library.selection.intents.length,
      selectionQueue: library.selection.queue.length,
      importBatches: library.importBatches.length,
    },
    plan: { enabled: library.plan.enabled, revision: library.plan.revision, order: library.plan.items.map(item => aliasBook(ctx, item.bookKey)) },
    budget: budget === null ? null : sanitizePersisted(budget, ctx),
    files: ['library.json', 'history.sqlite', 'reading-budget.json', 'books', 'content-integrity', 'transfers']
      .map(name => [name, existsSync(join(base, name))] as const),
  };
}

function panelSnapshot(value: unknown, ctx: AliasContext): unknown {
  const panel = value as {
    books?: Array<{ key: string; title: string; totalSegments: number; confirmedSegments: number; confirmedChars: number; complete: boolean; progress: number }>;
    status?: unknown;
    plan?: { enabled: boolean; revision: number; total: number; items: Array<{ bookKey: string }> };
    selection?: { intents?: unknown[]; queue?: Array<{ bookKey: string }> };
    importBatches?: unknown[];
    journal?: { total: number; items: unknown[] } | null;
    reviews?: { jobs: unknown[]; versions: unknown[] } | null;
  };
  return {
    books: (panel.books ?? []).map(book => ({
      key: aliasBook(ctx, book.key),
      title: book.title,
      totalSegments: book.totalSegments,
      confirmedSegments: book.confirmedSegments,
      confirmedChars: book.confirmedChars,
      complete: book.complete,
      progress: book.progress,
    })),
    status: panel.status ? modelStatus(panel.status) : null,
    plan: panel.plan ? { enabled: panel.plan.enabled, revision: panel.plan.revision, total: panel.plan.total, order: panel.plan.items.map(item => aliasBook(ctx, item.bookKey)) } : null,
    selection: panel.selection ? { intents: panel.selection.intents?.length ?? 0, queue: (panel.selection.queue ?? []).map(item => aliasBook(ctx, item.bookKey)) } : null,
    importBatches: panel.importBatches?.length ?? null,
    journal: panel.journal ? { total: panel.journal.total, items: panel.journal.items.length } : null,
    reviews: panel.reviews ? { jobs: panel.reviews.jobs.length, versions: panel.reviews.versions.length } : null,
  };
}

interface CallResult {
  name: string;
  ok: boolean;
  value?: unknown;
  error?: string;
}

export async function runReadingScenario(): Promise<FreezeTranscript> {
  const scratchDir = mkdtempSync(join(tmpdir(), 'bookfish-freeze-'));
  const ctx: AliasContext = { scratchDir, dataDir: join(scratchDir, 'deployment', 'data'), ids: new Map(), books: new Map(), nextId: 1, nextBook: 1 };
  const worldContext = fakeWorldContext(BOOKFISH, { scratchDir });
  ctx.dataDir = worldContext.dataDir;
  Object.assign(worldContext.cfg, {
    automaticReading: false,
    readingMode: 'main',
    realRoutineEnabled: false,
    readingBatchSegments: 1,
    storyMemoryEnabled: false,
    automaticSharing: false,
    automaticReview: false,
    voiceOutputEnabled: false,
    allowNetwork: true,
  });

  const steps: FreezeStep[] = [];
  const world = BOOKFISH.create(worldContext);
  const host = new FakeHost();
  const events = attachRecorder(host, ctx);
  const callTool = async (name: string, args: Record<string, unknown>): Promise<CallResult> => {
    const tool = world.tools().find(item => item.name === name);
    if (!tool) return { name, ok: false, error: `missing tool ${name}` };
    try {
      const raw = await tool.handler(args, {} as ToolCallContext);
      return { name, ok: true, value: JSON.parse(typeof raw === 'string' ? raw : raw.text) };
    } catch (error) {
      return { name, ok: false, error: String((error as Error)?.message ?? error) };
    }
  };
  const pushStep = (name: string, result: CallResult, summarize?: (value: unknown) => unknown) => {
    if (result.ok) steps.push({ name, ok: true, value: summarize ? summarize(result.value) : sanitize(result.value, ctx) });
    else steps.push({ name, ok: false, error: String(sanitize(result.error ?? 'unknown error', ctx)) });
  };

  try {
    await world.start(host);
    const invoke = world.webUi!('zh').invoke!;

    const imported = await invoke('status', 'import', [{
      filename: 'freeze.txt', title: '冻结样本', author: '测试作者',
      base64: Buffer.from('海边的小鱼看着潮水。'.repeat(600)).toString('base64'),
    }]);
    const importedValue = imported as { book?: { key?: string } };
    const bookKey = String(importedValue.book?.key ?? '');
    pushStep('import', { name: 'import', ok: true, value: imported }, value => summarizeImport(value, ctx));

    pushStep('select', { name: 'select', ok: true, value: await invoke('status', 'select', [bookKey]) }, value => {
      const view = value as { key?: string; frontier?: number; confirmedChars?: number; complete?: boolean };
      return { bookKey: view.key ? aliasBook(ctx, view.key) : null, frontier: view.frontier ?? null, confirmedChars: view.confirmedChars ?? null, complete: view.complete === true };
    });
    pushStep('status:after-select', await callTool('bookfish_get_status', {}), modelStatus);

    for (const round of [1, 2] as const) {
      const opportunity = await invoke('status', 'read_now', [bookKey]) as { opportunityId?: string; accepted?: boolean; duplicate?: boolean };
      pushStep(`read_now:${round}`, { name: 'read_now', ok: true, value: opportunity });
      const read = await callTool('bookfish_read_next', { opportunityId: opportunity.opportunityId });
      pushStep(`read_next:${round}`, read, value => summarizeRead(value, ctx));
      if (!read.ok) continue;
      const value = read.value as { taskId?: string; bookKey?: string; segmentId?: number };
      const confirmation = { taskId: value.taskId, bookKey: value.bookKey, segmentId: value.segmentId, understanding: '潮水退去以后，她记住了这一刻。' };
      pushStep(`finish:${round}`, await callTool('bookfish_finish_reading', confirmation), result => summarizeFinish(result, ctx));
      if (round === 1) {
        pushStep('finish:1-replay', await callTool('bookfish_finish_reading', confirmation), result => summarizeFinish(result, ctx));
      }
    }
    pushStep('status:after-two-segments', await callTool('bookfish_get_status', {}), modelStatus);

    pushStep('pause:true', { name: 'pause', ok: true, value: await invoke('status', 'pause', [true]) });
    pushStep('read_next:paused', await callTool('bookfish_read_next', {}));
    pushStep('pause:false', { name: 'pause', ok: true, value: await invoke('status', 'pause', [false]) });

    await world.stop();
    pushStep('world:stopped', { name: 'world.stop', ok: true, value: null });
    const rawFile = rawFileSnapshot(ctx.dataDir, ctx);

    const restarted = BOOKFISH.create(worldContext);
    const restartHost = new FakeHost();
    const restartEvents = attachRecorder(restartHost, ctx);
    await restarted.start(restartHost);
    const panel = await restarted.webUi!('zh').invoke!('status', 'get', []);
    const persisted = { file: rawFile, panel: panelSnapshot(panel, ctx) };
    const restartStatus = await (async () => {
      const tool = restarted.tools().find(item => item.name === 'bookfish_get_status');
      if (!tool) return { ok: false, error: 'missing status tool' };
      const raw = await tool.handler({}, {} as ToolCallContext);
      return { name: 'restart:status', ok: true, value: JSON.parse(typeof raw === 'string' ? raw : raw.text) };
    })();
    const restartRead = await (async () => {
      const tool = restarted.tools().find(item => item.name === 'bookfish_read_next');
      if (!tool) return { name: 'restart:read_next', ok: false, error: 'missing read tool' };
      try {
        const raw = await tool.handler({}, {} as ToolCallContext);
        return { name: 'restart:read_next', ok: true, value: JSON.parse(typeof raw === 'string' ? raw : raw.text) };
      } catch (error) {
        return { name: 'restart:read_next', ok: false, error: String((error as Error)?.message ?? error) };
      }
    })();
    await restarted.stop();

    return {
      version: 1,
      scenario: 'reading-freeze',
      events,
      steps,
      persisted,
      restart: {
        events: restartEvents,
        status: restartStatus.ok ? modelStatus(restartStatus.value) : { error: restartStatus.error },
        readNext: restartRead.ok ? summarizeRead(restartRead.value, ctx) : { error: String(sanitize(restartRead.error ?? '', ctx)) },
      },
    };
  } finally {
    try { rmSync(scratchDir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

export function writeFixture(transcript: FreezeTranscript): void {
  mkdirSync(dirname(FIXTURE_PATH), { recursive: true });
  writeFileSync(FIXTURE_PATH, `${JSON.stringify(transcript, null, 2)}\n`, 'utf8');
}

export function readFixture(): FreezeTranscript {
  return JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as FreezeTranscript;
}
