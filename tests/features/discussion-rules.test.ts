import { describe, expect, it } from 'vitest';
import {
  DISCUSSION_BUBBLE_GAP_MS, DISCUSSION_SEGMENT_LIMIT, DISCUSSION_TOTAL_LIMIT,
  Discussions, discussionPauseMs, discussionSpokenText,
} from '../../src/discussions.ts';

describe('B5 discussion rules and transcript, without a desktop channel', () => {
  it('strips stage directions and trims spoken text', () => {
    expect(discussionSpokenText('【轻声】她其实早就知道了。')).toBe('她其实早就知道了。');
    expect(discussionSpokenText('<停顿> 我没想到。')).toBe('我没想到。');
    expect(discussionSpokenText('  （不是括号）正文。  ')).toBe('（不是括号）正文。');
  });

  it('keeps pacing inside the configured floor and ceiling', () => {
    expect(discussionPauseMs(0)).toBe(4100);
    expect(discussionPauseMs(20)).toBeGreaterThanOrEqual(3000 + DISCUSSION_BUBBLE_GAP_MS - 1);
    expect(discussionPauseMs(200)).toBe(12000);
    expect(discussionPauseMs(10_000)).toBe(12000);
    expect(discussionPauseMs(80)).toBeGreaterThan(discussionPauseMs(20));
  });

  it('records exact appended lines and finalizes the same spoken transcript', () => {
    const discussions = new Discussions();
    const item = discussions.create('book-1', 'episode-1', '你怎么看？');
    discussions.append({ discussionId: item.id, segment: '【轻声】先说第一句。' });
    discussions.append({ discussionId: item.id, segment: '再说第二句。' });
    const reply = discussions.reply({ discussionId: item.id, delivery: 'spoken', segments: ['先说第一句。', '再说第二句。'] });
    expect(reply).toEqual({ saved: true, discussionId: item.id, delivery: 'spoken', segments: ['先说第一句。', '再说第二句。'] });
    expect(() => discussions.append({ discussionId: item.id, segment: '第三句。' })).toThrow(/finalized/);
    expect(() => discussions.reply({ discussionId: item.id, delivery: 'spoken', segments: ['第一句被改写。'] })).toThrow(/do not overwrite|does not match/);
    expect(discussions.list()[0]).toMatchObject({ delivery: 'spoken', segments: ['先说第一句。', '再说第二句。'] });
  });

  it('keeps already spoken lines when the final delivery is unavailable', () => {
    const discussions = new Discussions();
    const item = discussions.create('book-1', 'episode-1', '还在吗？');
    discussions.append({ discussionId: item.id, segment: '我先说一句。' });
    const reply = discussions.reply({ discussionId: item.id, delivery: 'unavailable', reason: 'pet_say 没有可用工具' });
    expect(reply.delivery).toBe('unavailable');
    expect(reply.segments).toEqual(['我先说一句。']);
    expect(() => discussions.reply({ discussionId: item.id, delivery: 'unavailable', segments: ['不能补写。'] })).toThrow(/must not contain spoken segments|do not overwrite/);
  });

  it('bounds each bubble and the whole reply', () => {
    const discussions = new Discussions();
    const item = discussions.create('book-1', 'episode-1', '长一点？');
    expect(() => discussions.append({ discussionId: item.id, segment: '长'.repeat(DISCUSSION_SEGMENT_LIMIT + 1) })).toThrow(/exceeds/);
    const tooLong = Array.from({ length: 5 }, () => '长'.repeat(DISCUSSION_SEGMENT_LIMIT));
    expect(tooLong.join('').length).toBeGreaterThan(DISCUSSION_TOTAL_LIMIT);
    for (let index = 0; index < 4; index++) discussions.append({ discussionId: item.id, segment: tooLong[index]! });
    expect(() => discussions.append({ discussionId: item.id, segment: tooLong[4]! })).toThrow(/too long/);
  });
});
