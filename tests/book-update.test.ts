import { describe, expect, it } from 'vitest';
import {
  applyAppendPlan,
  chapterNumberFromTitle,
  chineseNumber,
  classifyUpdateHeading,
  deserializePlan,
  planAppend,
  serializePlan,
  similarity,
  splitNewText,
} from '../src/book-update-match.ts';
import type { ExistingBookDigest, ExistingChapter } from '../src/book-update-types.ts';
import { describeBookForUpdate } from '../src/book-update-storage.ts';

function cha(n: number): string {
  return String.fromCharCode(0x4e00 + ((n * 2654435761) >>> 12) % 0x5000);
}

function body(seed: string, length = 120): string {
  let out = '';
  let i = 0;
  let seedNumber = 0;
  for (const ch of seed) seedNumber = (seedNumber * 131 + ch.codePointAt(0)!) % 100003;
  while (out.length < length) {
    out += `${seed}的${i}段：${cha(i * 31 + seedNumber * 97)}${cha(i * 37 + seedNumber * 53)}${cha(i * 41 + seedNumber * 29)}${cha(i * 43 + seedNumber * 61)}，事态发展出人意料。`;
    i += 1;
  }
  return out.slice(0, length);
}

function chapterFile(from: number, to: number, overrides: Record<number, { title?: string; body?: string }> = {}): string {
  const out: string[] = [];
  for (let n = from; n <= to; n += 1) {
    const title = overrides[n]?.title ?? `第${n}章 章节${n}`;
    const text = overrides[n]?.body ?? body(`第${n}章`);
    out.push(`${title}\n\n${text}`);
  }
  return out.join('\n\n');
}

function existingTail(to: number, from = to - 9, withText = true): ExistingChapter[] {
  const list: ExistingChapter[] = [];
  for (let n = Math.max(1, from); n <= to; n += 1) {
    list.push({ id: `ch-${n}`, title: `第${n}章 章节${n}`, ...(withText ? { text: body(`第${n}章`) } : {}), charCount: 120 });
  }
  return list;
}

function digest(to = 1000, withText = true): ExistingBookDigest {
  return {
    bookId: 'book-1',
    chapterCount: to,
    totalChars: to * 120,
    tail: existingTail(to, to - 9, withText),
  };
}

describe('chapter number parsing', () => {
  it('parses Chinese numerals', () => {
    expect(chineseNumber('一')).toBe(1);
    expect(chineseNumber('十')).toBe(10);
    expect(chineseNumber('十一')).toBe(11);
    expect(chineseNumber('二十')).toBe(20);
    expect(chineseNumber('一百零五')).toBe(105);
    expect(chineseNumber('一千零一')).toBe(1001);
    expect(chineseNumber('1005')).toBe(1005);
    expect(chineseNumber('abc')).toBeUndefined();
  });

  it('extracts numbers from Chinese, Arabic and English titles', () => {
    expect(chapterNumberFromTitle('第1001章 归途')).toBe(1001);
    expect(chapterNumberFromTitle('第一千零一章 归途')).toBe(1001);
    expect(chapterNumberFromTitle('Chapter 12 The Return')).toBe(12);
    expect(chapterNumberFromTitle('番外一')).toBeUndefined();
  });

  it('keeps punctuated titles while rejecting body sentences stored as legacy chapter labels', () => {
    expect(chapterNumberFromTitle('第46章 我？晒太阳？')).toBe(46);
    expect(chapterNumberFromTitle('第1003章 露琪亚，启动电磁炮！')).toBe(1003);
    expect(chapterNumberFromTitle('第一回合交手，以茯苓的劣势告终！')).toBeUndefined();
    expect(chapterNumberFromTitle('第一回合交手结束，飒露紫的敏捷程度远超江凌意外。')).toBeUndefined();
    expect(chapterNumberFromTitle('第四回中既将话说明白了。')).toBeUndefined();
  });
});

describe('splitNewText', () => {
  it('splits Chinese chapters with exact verbatim offsets', () => {
    const raw = '第1001章 归途\n\n正文一。\n\n第1002章 再会\n\n正文二。\n';
    const { chapters, text } = splitNewText(raw);
    expect(chapters.map((c) => c.number)).toEqual([1001, 1002]);
    expect(chapters[0]!.title).toBe('第1001章 归途');
    expect(chapters[0]!.body).toBe('正文一。');
    expect(text.slice(chapters[0]!.start, chapters[0]!.end)).toBe('第1001章 归途\n\n正文一。');
    expect(text.slice(chapters[1]!.start, chapters[1]!.end)).toBe('第1002章 再会\n\n正文二。');
  });

  it('handles markdown headings and volumes', () => {
    const raw = '# 第1卷 起程\n\n## 第1章 出发\n\n正文甲\n\n## 第2章 抵达\n\n正文乙';
    const { chapters } = splitNewText(raw);
    expect(chapters).toHaveLength(2);
    expect(chapters[0]!.title).toBe('第1章 出发');
    expect(chapters[0]!.volume).toBe('第1卷 起程');
    expect(chapters[1]!.kind).toBe('chapter');
  });

  it('keeps English chapter markers intact', () => {
    const raw = 'CHAPTER I\nADVENTURE\nBody one\n\nCHAPTER II\nThe End\nBody two';
    const { chapters } = splitNewText(raw);
    expect(chapters).toHaveLength(2);
    expect(chapters[0]!.number).toBe(1);
    expect(chapters[1]!.number).toBe(2);
  });

  it('does not treat body sentences as headings', () => {
    const raw = '第1001章 章\n\n正文第一段。\n第四回中既将话说明白了。\n';
    const { chapters } = splitNewText(raw);
    expect(chapters).toHaveLength(1);
  });

  it('skips announcement entries among unnumbered titles but keeps extras', () => {
    const raw = '请假条\n\n今天请个假\n\n番外 雪夜\n\n下雪了\n\n第1章 开始\n\n正文。';
    const { chapters } = splitNewText(raw);
    expect(chapters.map((c) => c.title)).toEqual(['番外 雪夜', '第1章 开始']);
  });

  it('skips a table of contents list before real chapters', () => {
    const raw = '目录\n第1章 甲\n第2章 乙\n\n\n第1章 甲\n\n正文甲\n\n第2章 乙\n\n正文乙';
    const { chapters } = splitNewText(raw);
    expect(chapters).toHaveLength(2);
  });
});

describe('similarity', () => {
  it('is 1 for identical and 0 for disjoint', () => {
    expect(similarity('abcde', 'abcde')).toBe(1);
    expect(similarity('abcde', 'xyzq')).toBe(0);
    expect(similarity('', '')).toBe(1);
  });
});

describe('planAppend: new-only input', () => {
  it('appends 1001-1005 when only new chapters are supplied', () => {
    const plan = planAppend(digest(), [{ text: chapterFile(1001, 1005) }]);
    expect(plan.preview.decision).toBe('append');
    expect(plan.preview.newChapterCount).toBe(5);
    expect(plan.preview.firstNewChapter?.title).toBe('第1001章 章节1001');
    expect(plan.preview.lastNewChapter?.title).toBe('第1005章 章节1005');
    expect(plan.preview.existingLastChapter?.title).toBe('第1000章 章节1000');
    expect(plan.preview.newChapters.map((c) => c.number)).toEqual([1001, 1002, 1003, 1004, 1005]);
    expect(plan.preview.addedChars).toBe(5 * 120);
    expect(plan.preview.seam.status).toBe('continues');
    expect(plan.appendedText.startsWith('第1001章 章节1001')).toBe(true);
    expect(plan.requiresConfirmation).toBe(false);
  });

  it('adds exactly 1001-1005 from a slice overlapping 998-1005', () => {
    const plan = planAppend(digest(), [{ text: chapterFile(998, 1005) }]);
    expect(plan.preview.decision).toBe('append');
    expect(plan.preview.newChapters.map((c) => c.number)).toEqual([1001, 1002, 1003, 1004, 1005]);
    expect(plan.preview.seam.status).toBe('overlaps');
    expect(plan.preview.seam.overlapCoverage).toBe(1);
    expect(plan.preview.seam.matched.some((m) => m.isTail)).toBe(true);
    expect(plan.appendedText.startsWith('第1001章 章节1001')).toBe(true);
    expect(plan.appendedText).not.toContain('第1000章');
  });

  it('adds exactly 1001-1005 from a full 1-1005 book', () => {
    const plan = planAppend(digest(), [{ text: chapterFile(1, 1005) }]);
    expect(plan.preview.decision).toBe('append');
    expect(plan.preview.newChapters.map((c) => c.number)).toEqual([1001, 1002, 1003, 1004, 1005]);
    expect(plan.preview.seam.status).toBe('overlaps');
    expect(plan.preview.seam.overlapCoverage).toBe(1);
    expect(plan.appendedText.startsWith('第1001章 章节1001')).toBe(true);
  });

  it('ignores a legacy false 第一回 label in the tail and still appends from a full new book', () => {
    const corrupted: ExistingBookDigest = {
      bookId: 'book-1', chapterCount: 1003, totalChars: 1003 * 120,
      tail: existingTail(1003, 964).map((c) => c.id === 'ch-974'
        ? { ...c, title: '第一回合交手结束，飒露紫的敏捷程度远超江凌意外。' }
        : c),
    };
    const full = chapterFile(1, 1005);
    const plan = planAppend(corrupted, [{ text: full }]);
    expect(plan.preview.decision).toBe('append');
    expect(plan.preview.newChapters.map((c) => c.number)).toEqual([1004, 1005]);
    expect(plan.preview.issues.some((i) => i.code === 'seam_conflict')).toBe(false);
    expect(plan.preview.seam.status).toBe('overlaps');

    // Even a short punctuation-free false label still lands as an isolated
    // small number inside a high-numbered tail; sequence sanity must ignore it.
    const shortFalseLabel: ExistingBookDigest = {
      ...corrupted,
      tail: existingTail(1003, 964).map((c) => c.id === 'ch-974' ? { ...c, title: '第一回合交手结束' } : c),
    };
    const second = planAppend(shortFalseLabel, [{ text: full }]);
    expect(second.preview.decision).toBe('append');
    expect(second.preview.newChapters.map((c) => c.number)).toEqual([1004, 1005]);
  });

  it('keeps bounded text samples for long trailing chapters so overlap can continue', () => {
    const chapters = [
      { title: '第1章 长章', text: `第1章 长章\n\n${body('长章一', 9000)}` },
      { title: '第2章 长章二', text: `第2章 长章二\n\n${body('长章二', 7000)}` },
    ];
    const segments: Array<{ id: number; chapter: string; start: number; end: number; text: string }> = [];
    let offset = 0;
    for (const chapter of chapters) {
      for (let at = 0; at < chapter.text.length; at += 1200) {
        const text = chapter.text.slice(at, at + 1200);
        segments.push({ id: segments.length, chapter: chapter.title, start: offset, end: offset + text.length, text });
        offset += text.length;
      }
    }
    const { digest: longDigest } = describeBookForUpdate({ bookId: 'long-book', key: 'long-key', segments, totalChars: offset, chapterCount: 2 });
    expect(longDigest.tail.every((c) => (c.charCount ?? 0) > 4000 && (c.text?.length ?? 0) > 0)).toBe(true);
    const newer = `${chapters[0]!.text}\n\n${chapters[1]!.text}\n\n第3章 新章\n\n${body('新章', 120)}`;
    const plan = planAppend(longDigest, [{ text: newer }]);
    expect(plan.preview.decision).toBe('append');
    expect(plan.preview.newChapters.map((c) => c.number)).toEqual([3]);
    expect(plan.preview.seam.overlapCoverage).toBe(1);
  });

  it('works when the existing tail has no sample text (title-only)', () => {
    const plan = planAppend(digest(1000, false), [{ text: chapterFile(998, 1005) }]);
    expect(plan.preview.decision).toBe('append');
    expect(plan.preview.newChapters.map((c) => c.number)).toEqual([1001, 1002, 1003, 1004, 1005]);
    expect(plan.preview.seam.status).toBe('overlaps');
  });

  it('treats a repeated import of the same update as nothing new', () => {
    const plan = planAppend(digest(), [{ text: chapterFile(1001, 1005) }]);
    const updated: ExistingBookDigest = {
      ...digest(1005),
      tail: [
        ...digest().tail,
        ...plan.chapters.map((c) => ({ id: `new-${c.order}`, title: c.title, text: c.body, charCount: c.body.length })),
      ].slice(-10),
    };
    const second = planAppend(updated, [{ text: chapterFile(1001, 1005) }]);
    expect(second.preview.decision).toBe('nothing_new');
    expect(second.preview.newChapterCount).toBe(0);
    expect(second.appendedText).toBe('');
    expect(applyAppendPlan(second, true)).toEqual({ ok: true, chapters: [], text: '' });
  });
});

describe('planAppend: risk detection', () => {
  it('flags a gap when input starts at 1003', () => {
    const plan = planAppend(digest(), [{ text: chapterFile(1003, 1005) }]);
    expect(plan.preview.decision).toBe('confirm');
    expect(plan.preview.reasons).toContain('gap_suspected');
    expect(plan.preview.issues.some((i) => i.code === 'gap_suspected')).toBe(true);
    expect(plan.requiresConfirmation).toBe(true);
    expect(applyAppendPlan(plan, false).ok).toBe(false);
  });

  it('flags chapter order regression', () => {
    const raw = '第1001章 甲\n\n内容一。\n\n第1003章 丙\n\n内容三。\n\n第1002章 乙\n\n内容二。';
    const plan = planAppend(digest(), [{ text: raw }]);
    expect(plan.preview.decision).toBe('confirm');
    expect(plan.preview.reasons).toContain('out_of_order');
    expect(plan.preview.reasons).toContain('number_regression');
  });

  it('flags seam conflict when the same chapter number has different text', () => {
    const plan = planAppend(digest(), [{ text: chapterFile(1000, 1002, { 1000: { body: body('完全不同的内容') } }) }]);
    expect(plan.preview.decision).toBe('blocked');
    expect(plan.preview.reasons).toContain('seam_conflict');
    expect(plan.appendedText).toBe('');
    expect(applyAppendPlan(plan, true).ok).toBe(false);
  });

  it('flags volume restart from chapter 1', () => {
    const raw = '第一卷 新篇\n\n第1章 起\n\n正文一。\n\n第2章 承\n\n正文二。';
    const plan = planAppend(digest(), [{ text: raw }]);
    expect(plan.preview.reasons).toContain('volume_restart');
    expect(plan.preview.decision).toBe('confirm');
  });

  it('flags extras and unnumbered chapters', () => {
    const plan = planAppend(digest(), [{ text: chapterFile(1001, 1002) + '\n\n番外 雪夜\n\n番外正文内容。' }]);
    expect(plan.preview.reasons).toContain('unnumbered_or_extra');
    expect(plan.preview.newChapters.map((c) => c.title)).toContain('番外 雪夜');
  });

  it('flags a suspicious match for another book with wrong numbering', () => {
    const plan = planAppend(digest(), [{ text: chapterFile(2, 4, { 2: { title: '第2章 另一本书', body: body('另一本书') } }) }]);
    expect(plan.preview.decision).toBe('blocked');
    expect(plan.preview.reasons).toContain('suspicious_match');
  });

  it('flags an empty chapter body', () => {
    const raw = '第1001章 甲\n\n内容。\n\n第1002章 乙\n\n';
    const plan = planAppend(digest(), [{ text: raw }]);
    expect(plan.preview.issues.some((i) => i.code === 'empty_chapter')).toBe(true);
    expect(plan.preview.decision).toBe('confirm');
  });
});

describe('manual start point', () => {
  it('resolves the start by chapter index, title, heading, charOffset', () => {
    const text = chapterFile(1, 3);
    const d = digest();
    const byIndex = planAppend(d, [{ text }], { manualStart: { chapterIndex: 1 } });
    expect(byIndex.preview.decision).toBe('confirm');
    expect(byIndex.preview.newChapters.map((c) => c.number)).toEqual([2, 3]);
    expect(byIndex.preview.seam.status).toBe('manual');

    const byTitle = planAppend(d, [{ text }], { manualStart: { title: '第2章 章节2' } });
    expect(byTitle.preview.newChapters.map((c) => c.number)).toEqual([2, 3]);

    const byHeading = planAppend(d, [{ text }], { manualStart: { heading: '第3章 章节3' } });
    expect(byHeading.preview.newChapters.map((c) => c.number)).toEqual([3]);
    expect(byHeading.appendedText.startsWith('第3章 章节3')).toBe(true);

    const split = splitNewText(text);
    const byOffset = planAppend(d, [{ text }], { manualStart: { charOffset: split.chapters[1]!.start + 3 } });
    expect(byOffset.preview.newChapters.map((c) => c.number)).toEqual([2, 3]);
  });

  it('blocks when a manual start cannot be resolved', () => {
    const plan = planAppend(digest(), [{ text: chapterFile(1, 3) }], { manualStart: { title: '不存在的章节' } });
    expect(plan.preview.decision).toBe('blocked');
    expect(plan.preview.reasons).toContain('suspicious_match');
  });

  it('requires confirmation for a manual start even without risk', () => {
    const plan = planAppend(digest(), [{ text: chapterFile(1001, 1002) }], { manualStart: { chapterIndex: 0 } });
    expect(plan.requiresConfirmation).toBe(true);
    expect(plan.preview.decision).toBe('confirm');
    expect(applyAppendPlan(plan, false).ok).toBe(false);
    expect(applyAppendPlan(plan, true).ok).toBe(true);
  });
});

describe('reading continuity and serialisation', () => {
  it('advises continuation from new content only when the old book was completed', () => {
    const done = planAppend(digest(), [{ text: chapterFile(1001, 1002) }], { completed: true });
    expect(done.preview.reading.existedCompleted).toBe(true);
    expect(done.preview.reading.continueAtNewChapter).toBe(true);
    expect(done.preview.reading.keepOriginalPosition).toBe(false);
    const reading = planAppend(digest(), [{ text: chapterFile(1001, 1002) }], { completed: false });
    expect(reading.preview.reading.keepOriginalPosition).toBe(true);
    expect(reading.preview.reading.continueAtNewChapter).toBe(false);
  });

  it('round-trips a plan through serialize/deserialize', () => {
    const plan = planAppend(digest(), [{ text: chapterFile(1001, 1003) }]);
    const raw = serializePlan(plan);
    expect(JSON.parse(raw)).toBeTruthy();
    const back = deserializePlan(raw);
    expect(back.planHash).toBe(plan.planHash);
    expect(back.preview.newChapterCount).toBe(3);
    expect(() => deserializePlan('{"preview":{}}')).toThrow();
  });

  it('keeps body text verbatim and never rewrites it', () => {
    const special = '第1001章 「引号」\n\n　全角空格开头　\n\n第二段  两个空格。';
    const plan = planAppend(digest(), [{ text: special }]);
    expect(plan.appendedText).toContain('第二段  两个空格。');
    expect(plan.chapters[0]!.body).toContain('全角空格开头');
  });

  it('reports multiple parts as one contiguous slice', () => {
    const plan = planAppend(digest(), [{ text: chapterFile(1001, 1002) }, { text: chapterFile(1003, 1004) }]);
    expect(plan.preview.newChapters.map((c) => c.number)).toEqual([1001, 1002, 1003, 1004]);
    expect(plan.appendedText).toContain('第1002章 章节1002');
    expect(plan.appendedText).toContain('第1003章 章节1003');
  });
});

describe('classifyUpdateHeading', () => {
  it('recognises common headings', () => {
    expect(classifyUpdateHeading('第1001章 归途')?.number).toBe(1001);
    expect(classifyUpdateHeading('# 第1卷 起程')?.kind).toBe('volume');
    expect(classifyUpdateHeading('番外 雪夜')?.kind).toBe('extra');
    expect(classifyUpdateHeading('普通正文一句')).toBeUndefined();
    const marker = classifyUpdateHeading('第1001章')!;
    expect(marker.markerOnly).toBe(true);
  });
});
