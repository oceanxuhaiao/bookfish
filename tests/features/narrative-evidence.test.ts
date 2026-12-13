import { describe, expect, it } from 'vitest';
import { recall, validateEvidence, validateStoryChange } from '../../src/story/core.ts';

function makeBook() {
  const texts = [
    '她在雨里等他。他终于来了。',
    '他他他走了。',
    '林平之拔剑。',
    '另一个林平之出现。',
    '𠮷野家的门开了。',
    '甲乙丙丁戊己庚辛壬癸',
    '子丑寅卯辰巳午未申酉',
    '故事在这里转向。',
    '旧的关系开始破裂。',
    '新的关系尚未命名。',
    '结尾之前还有一段路。',
    '这是最后一句话。',
  ];
  let start = 0;
  const segments = texts.map((text, id) => {
    const end = start + Array.from(text).length;
    const segment = { id, chapter: `第${Math.floor(id / 4) + 1}章`, start, end, text };
    start = end;
    return segment;
  });
  return { bookKey: 'book:test', revision: 'rev-1', frontier: segments.length, segments };
}

function events(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `e${index + 1}`,
    revealedAt: (index + 1) * 10,
    storyOrder: index + 1,
    summary: `第 ${index + 1} 件事发生在雨里`,
    action: '发生',
    participantIds: ['p1'],
    evidence: [{ segmentId: 0, start: 0, end: 7, quote: '她在雨里等他。' }],
    status: 'evidence_linked',
  }));
}

describe('B4 story evidence, tested without a story store', () => {
  it('accepts exact evidence and never reaches past the confirmed frontier', () => {
    const book = makeBook();
    expect(validateEvidence(book, [{ segmentId: 0, quote: '他终于来了。' }])).toEqual([{ segmentId: 0, start: 7, end: 13, quote: '他终于来了。' }]);
    expect(() => validateEvidence(book, [{ segmentId: 7, quote: '故事在这里转向。' }], { frontier: 7 })).toThrow(/confirmed range/);
    expect(() => validateEvidence(book, [{ segmentId: 99, quote: 'x' }])).toThrow(/confirmed range|missing/);
    expect(() => validateEvidence(book, [{ segmentId: 0, quote: '他终于来了。', revision: 'rev-2' }])).toThrow(/different book revision/);
  });

  it('rejects ambiguous, offset-mismatched and over-long quotations', () => {
    const book = makeBook();
    expect(() => validateEvidence(book, [{ segmentId: 1, quote: '他' }])).toThrow(/ambiguous/);
    expect(() => validateEvidence(book, [{ segmentId: 0, quote: '他终于来了。', start: 0 }])).toThrow(/do not match/);
    expect(() => validateEvidence(book, [{ segmentId: 0, quote: '雨'.repeat(301) }])).toThrow(/exceeds 300/);
  });

  it('keeps story-change evidence inside the read boundary', () => {
    const book = makeBook();
    const change = { kind: 'event', summary: '她仍在等待', evidenceSegmentIds: [7], quote: '故事在这里转向。', names: ['她'] };
    expect(() => validateStoryChange(change, book, { frontier: 7 })).toThrow(/unread segment/);
    expect(validateStoryChange(change, book, { frontier: 8 })).toBeTruthy();
  });

  it('recall never returns events beyond atFrontier and pages deterministically', () => {
    const all = events(10);
    const first = recall({ query: '雨', events: all, relations: [], atFrontier: 100, budgetChars: 6000, maxItems: 2 });
    expect(first.items.map((item: { id: string }) => item.id)).toEqual(['e1', 'e2']);
    expect(first.items.every((item: { evidence?: Array<{ segmentId: number }> }) => (item.evidence ?? []).every(ev => ev.segmentId < 100))).toBe(true);
    expect(first.nextCursor).not.toBeNull();
    const second = recall({ query: '雨', events: all, relations: [], atFrontier: 100, budgetChars: 6000, maxItems: 2, cursor: first.nextCursor });
    expect(second.items.map((item: { id: string }) => item.id)).toEqual(['e3', 'e4']);
    expect(new Set([...first.items, ...second.items].map((item: { id: string }) => item.id)).size).toBe(4);
    const bounded = recall({ query: '雨', events: all, relations: [], atFrontier: 100, budgetChars: 1200, maxItems: 8 });
    expect(JSON.stringify(bounded).length).toBeLessThanOrEqual(1200);
    expect(bounded.items.length).toBeGreaterThan(0);
    const beyond = recall({ query: '雨', events: all, relations: [], atFrontier: 15, budgetChars: 6000, maxItems: 5 });
    expect(beyond.items.map((item: { id: string }) => item.id)).toEqual(['e1']);
  });

  it('invalidates a cursor when the query or frontier changes', () => {
    const all = events(6);
    const first = recall({ query: '雨', events: all, relations: [], atFrontier: 60, budgetChars: 1200, maxItems: 2 });
    expect(() => recall({ query: '雨', events: all, relations: [], atFrontier: 50, budgetChars: 1200, maxItems: 2, cursor: first.nextCursor })).toThrow(/cursor does not belong/);
    expect(() => recall({ query: '海', events: all, relations: [], atFrontier: 60, budgetChars: 1200, maxItems: 2, cursor: first.nextCursor })).toThrow(/cursor does not belong/);
  });
});
