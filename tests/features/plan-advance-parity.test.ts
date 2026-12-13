import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeSync, fsyncSync, mkdtempSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Library } from '../../src/library.ts';

let dir: string;
let time: number;
let lib: Library;
let failure: Error | null = null;
const now = () => time;
const idle = { routine: null, restUntil: null, active: undefined } as const;
const SHORT = '海边有鱼。'.repeat(300);

function open(): void {
  lib = new Library({ dataDir: dir, now, write: (file, state) => {
    if (failure) throw failure;
    const temporary = `${file}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
    const fd = openSync(temporary, 'wx');
    try { writeFileSync(fd, JSON.stringify(state), 'utf8'); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(temporary, file);
  } });
  lib.open();
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bookfish-b3-'));
  time = Date.parse('2026-10-05T02:00:00Z');
  failure = null;
  open();
});
afterEach(() => {
  failure = null;
  try { lib.close(); } catch { /* already closed */ }
  rmSync(dir, { recursive: true, force: true });
});

function seed(titles: string[]) {
  return titles.map(title => lib.import({ filename: `${title}.txt`, title, base64: Buffer.from(SHORT).toString('base64') }).book);
}

function finishBook(key: string): void {
  lib.select(key);
  for (let guard = 0; guard < 20; guard++) {
    const read = lib.readNext(1);
    if (read.complete) {
      if (!lib.status().current!.complete) throw new Error('readNext completed before the book did');
      return;
    }
    lib.finish({ taskId: read.taskId, bookKey: read.bookKey, segmentId: read.segmentId, understanding: '' });
  }
  throw new Error('book did not finish');
}

describe('B3 plan advancement parity', () => {
  it('advances once and treats a repeated trigger as current_incomplete', () => {
    const [a, b] = seed(['甲', '乙']);
    lib.addToPlan([a.key, b.key], { source: 'user' });
    finishBook(a.key);
    expect(lib.advancePlan(idle)).toMatchObject({ advanced: true, from: a.key, to: b.key });
    expect(lib.status().current!.key).toBe(b.key);
    expect(lib.planView().items.map(item => item.bookKey)).toEqual([b.key]);
    expect(lib.planView().archive[0]).toMatchObject({ bookKey: a.key, status: 'completed' });
    expect(lib.planView().current?.bookKey).toBe(b.key);
    expect(lib.planView().current?.startedAt).toBe(time);
    expect(lib.advancePlan(idle)).toEqual({ advanced: false, reason: 'current_incomplete' });
    expect(lib.status().current!.key).toBe(b.key);
  });

  it('archives the last book without inventing a next selection', () => {
    const [a] = seed(['甲']);
    lib.addToPlan([a.key], { source: 'user' });
    finishBook(a.key);
    expect(lib.advancePlan(idle)).toEqual({ advanced: false, reason: 'plan_exhausted' });
    expect(lib.planView().items).toEqual([]);
    expect(lib.planView().archive[0]).toMatchObject({ bookKey: a.key, status: 'completed' });
    expect(lib.planView().current).toBeNull();
    expect(lib.status().current!.key).toBe(a.key);
    expect(lib.status().current!.complete).toBe(true);
    expect(lib.planView().reading).toMatchObject({ bookKey: a.key, complete: true, inPlan: false });
  });

  it('stops at a deferred head, then hands off exactly at expiry', () => {
    const [a, b] = seed(['甲', '乙']);
    lib.addToPlan([a.key, b.key], { source: 'user' });
    finishBook(a.key);
    lib.updatePlan(plan => {
      const item = plan.items.find(row => row.bookKey === b.key)!;
      item.notBefore = time + 1000;
      plan.revision += 1;
    });
    expect(lib.advancePlan(idle)).toEqual({ advanced: false, reason: 'deferred' });
    expect(lib.status().current!.key).toBe(a.key);
    expect(lib.planView().items.map(item => item.bookKey)).toEqual([b.key]);
    expect(lib.planView().archive[0]).toMatchObject({ bookKey: a.key, status: 'completed' });
    time += 1000;
    expect(lib.advancePlan(idle)).toMatchObject({ advanced: true, to: b.key });
    expect(lib.status().current!.key).toBe(b.key);
    expect(lib.planView().current?.bookKey).toBe(b.key);
  });

  it('leaves plan and selection untouched when the switch commit fails, then retries', () => {
    const [a, b] = seed(['甲', '乙']);
    lib.addToPlan([a.key, b.key], { source: 'user' });
    finishBook(a.key);
    failure = new Error('disk full during plan hand-off');
    expect(() => lib.advancePlan(idle)).toThrow('disk full');
    failure = null;
    expect(lib.status().current!.key).toBe(a.key);
    expect(lib.planView().items.map(item => item.bookKey)).toEqual([a.key, b.key]);
    expect(lib.planView().archive).toEqual([]);
    expect(lib.planView().current?.bookKey).toBe(a.key);
    expect(lib.advancePlan(idle)).toMatchObject({ advanced: true, to: b.key });
    expect(lib.status().current!.key).toBe(b.key);
    expect(lib.planView().items.map(item => item.bookKey)).toEqual([b.key]);
  });
});
