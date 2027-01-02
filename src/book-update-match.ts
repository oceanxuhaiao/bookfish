/**
 * Deterministic chapter recognition and incremental append matching.
 *
 * Input: the existing book's trailing catalog (titles, optional sample text)
 * plus one or more new raw files. Output: a serialisable preview, the verbatim
 * new raw text, and a manual start point. No model calls, no storage, no UI.
 *
 * Rules honoured here:
 * - New input may be chapter-only, a slice overlapping the old tail, or a full
 *   book. Only genuinely new chapters are kept; a repeated import adds nothing.
 * - Seam uncertainty, gaps, conflicts, volume restarts and extras are flagged
 *   with risk codes. Nothing is silently appended and body text is never edited.
 */

import { createHash } from 'node:crypto';
import { createChapterClassifier, englishChapterHeading, chapterHeading } from './chapter-heading.ts';
import { chineseChapterHeading } from './chapter-line.ts';
import { isAnnouncementTitle } from './novel-text.ts';
import type {
  AppendOptions,
  AppendPlan,
  AppendPreview,
  DetectedChapter,
  DetectedHeadingKind,
  ExistingBookDigest,
  ExistingChapter,
  ExistingTailMatch,
  IssueEvidence,
  ManualStartResolution,
  ManualStartSpec,
  NewBookPart,
  NewChapterPreview,
  SeamEvidence,
} from './book-update-types.ts';

export function updateHash(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** Compact comparison form; used only for matching, never written back. */
export function compactText(text: string): string {
  return text.normalize('NFKC').replace(/[\s\u00a0\u3000]+/gu, '').replace(/[\u200b-\u200d\uFEFF]/gu, '').toLowerCase();
}

/** Normalise line endings and BOM so raw offsets are stable across platforms. */
export function normalizeRawText(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/^\uFEFF/u, '').replace(/\u00a0/gu, ' ');
}

interface HeadingHit {
  title: string;
  kind: DetectedHeadingKind;
  number?: number;
  volume?: string;
  /** True when the heading line is only a marker ("第X章"); the title may be on the next line. */
  markerOnly: boolean;
}

const CN_NUMBER = /^第\s*([零〇一二三四五六七八九十百千万两\d]+)\s*[章节回篇]/u;
const CN_VOLUME = /^第\s*([零〇一二三四五六七八九十百千万两\d]+)\s*卷(?:\s+(.*))?$/u;
const CN_MARKER_ONLY = /^第\s*[零〇一二三四五六七八九十百千万两\d]+\s*[章节回篇]\s*$/u;
const EXTRA_PREFIX = /^(?:序章|楔子|序言|引子|前言|番外|后记|尾声|终章|附录)/u;
const EN_EXTRA = /^(?:Prologue|Epilogue|Appendix|Afterword|Introduction)\b/iu;

const CN_DIGITS: Readonly<Record<string, number>> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};
const CN_UNITS: Readonly<Record<string, number>> = { 十: 10, 百: 100, 千: 1000, 万: 10000 };

/** Convert a Chinese or Arabic chapter numeral to a non-negative integer. */
export function chineseNumber(raw: string): number | undefined {
  const value = raw.trim();
  if (!value) return undefined;
  if (/^\d+$/u.test(value)) {
    const n = Number(value);
    return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
  }
  let total = 0;
  let section = 0;
  let number = 0;
  let sawDigit = false;
  for (const ch of value) {
    if (ch in CN_DIGITS) {
      number = CN_DIGITS[ch]!;
      sawDigit = true;
    } else if (ch in CN_UNITS) {
      const unit = CN_UNITS[ch]!;
      if (unit === 10000) {
        section = (section + number) * unit;
        total += section;
        section = 0;
      } else {
        section += (number || (unit === 10 && !sawDigit ? 1 : 0)) * unit;
      }
      number = 0;
      sawDigit = false;
    } else {
      return undefined;
    }
  }
  const n = total + section + number;
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

const ROMAN_VALUE: Readonly<Record<string, number>> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };

function romanNumber(value: string): number | undefined {
  const text = value.trim().toUpperCase();
  if (!/^[IVXLCDM]+$/u.test(text)) return undefined;
  let total = 0; let prev = 0;
  for (let i = text.length - 1; i >= 0; i -= 1) {
    const cur = ROMAN_VALUE[text[i]!]!;
    if (cur < prev) total -= cur; else { total += cur; prev = cur; }
  }
  return total > 0 ? total : undefined;
}

/**
 * Extract chapter number from a title, e.g. "第一千零一章 归途" -> 1001.
 * Only heading-shaped text is trusted: historical imports may have stored a
 * body sentence as a chapter label, and its leading "第一回..." must not turn
 * into chapter number 1 (or another small number) during update matching.
 */
export function chapterNumberFromTitle(title: string): number | undefined {
  const text = title.trim().replace(/^#{1,6}\s+/u, '').trim();
  if (!text) return undefined;
  if (text.startsWith('第') && !chineseChapterHeading(text)) return undefined;
  const cn = CN_NUMBER.exec(text);
  if (cn) return chineseNumber(cn[1]!);
  const en = englishChapterHeading(text);
  if (en && en.kind === 'chapter' && en.number !== undefined) return en.number;
  const enNumber = /^([IVXLCDM]+)\./u.exec(text);
  if (enNumber) return romanNumber(enNumber[1]!);
  return undefined;
}

/**
 * Existing chapter labels are untrusted input from older parsers. In addition
 * to the heading-shape guard above, ignore isolated small numbers that appear
 * in the middle/end of an otherwise high-numbered tail (e.g. a fake "第一回"
 * among chapters 973..1003). A real volume restart is followed by 2, 3, ...,
 * so it is not mistaken for an isolated outlier.
 */
function trustedExistingNumbers(tail: readonly ExistingChapter[]): Array<number | undefined> {
  const raw = tail.map((c) => chapterNumberFromTitle(c.title));
  return raw.map((number, index) => {
    if (number === undefined) return undefined;
    let previous: number | undefined;
    let next: number | undefined;
    for (let i = index - 1; i >= 0; i -= 1) if (raw[i] !== undefined) { previous = raw[i]; break; }
    for (let i = index + 1; i < raw.length; i += 1) if (raw[i] !== undefined) { next = raw[i]; break; }
    if (previous !== undefined && previous > number + 10 && (next === undefined || next > number + 10)) return undefined;
    if (previous === undefined && next !== undefined && next > number + 50) return undefined;
    return number;
  });
}

function isExtraTitle(title: string): boolean {
  return EXTRA_PREFIX.test(title) || EN_EXTRA.test(title);
}

function volumeLabel(text: string): string | undefined {
  const cn = CN_VOLUME.exec(text);
  if (cn) return text;
  if (/^(?:Book|BOOK|Volume|VOLUME|Part|PART)\s+\S+/u.test(text)) return text;
  return undefined;
}

/**
 * Recognise a line as a heading. Volume headings are returned with kind
 * 'volume' so they can label following chapters without becoming chapters.
 */
export function classifyUpdateHeading(line: string): HeadingHit | undefined {
  const text = line.trim();
  if (!text || text.length > 200) return undefined;
  const markdown = /^#{1,6}\s+(\S.*)$/u.exec(text);
  if (markdown) {
    const title = markdown[1]!.trim();
    const volume = volumeLabel(title);
    if (volume) return { title: volume, kind: 'volume', volume, markerOnly: false };
    return { title, kind: 'markdown', number: chapterNumberFromTitle(title), markerOnly: false };
  }
  const volume = volumeLabel(text);
  if (volume) return { title: text, kind: 'volume', volume, markerOnly: false };
  const heading = chapterHeading(text);
  if (heading) {
    return {
      title: heading,
      kind: isExtraTitle(heading) ? 'extra' : 'chapter',
      number: chapterNumberFromTitle(heading),
      markerOnly: CN_MARKER_ONLY.test(heading),
    };
  }
  return undefined;
}

export interface SplitResult {
  text: string;
  chapters: DetectedChapter[];
  /** Text before the first detected chapter (front matter / book header). */
  preamble: string;
}

interface RawLine { start: number; end: number; line: string }

function splitLines(text: string): RawLine[] {
  const lines: RawLine[] = [];
  let pos = 0;
  for (const part of text.split('\n')) {
    lines.push({ start: pos, end: pos + part.length, line: part });
    pos += part.length + 1;
  }
  return lines;
}

/**
 * Split raw new text (normalised to `\n`) into chapters. `start` is the
 * heading offset and `end` is past the last non-whitespace character, so
 * `text.slice(start, end)` reproduces the chapter verbatim.
 */
export function splitNewText(raw: string, startOrder = 0): SplitResult {
  const text = normalizeRawText(raw);
  const lines = splitLines(text);
  const probe = lines.slice(0, 200).map((l) => l.line).join('\n');
  const romanTitleChapters = /^[ \t]*[IVXLCDM]+\.\s+[A-Z][A-Z0-9 .,'’\-]+$/mu.test(probe);
  const classifier = createChapterClassifier({ romanTitleChapters });

  interface Found { lineIndex: number; title: string; kind: DetectedHeadingKind; number?: number; volume?: string; markerOnly: boolean }
  const found: Found[] = [];
  let currentVolume: string | undefined;
  let preambleVolume: string | undefined;
  let skipTitleLine = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (i === skipTitleLine) continue;
    const line = lines[i]!.line;
    const trimmed = line.trim();
    // The shared stateful classifier handles TOC suppression and marker rules.
    const label = classifier(line);
    if (!label) {
      // A standalone volume heading when it is not a sentence.
      if (trimmed.length <= 60 && !/[。！？]/u.test(trimmed)) {
        const vol = volumeLabel(trimmed);
        if (vol) {
          // A volume heading is not a chapter body line.
          if (found.length === 0) preambleVolume = vol;
          else currentVolume = vol;
          continue;
        }
      }
      continue;
    }
    const parsed = classifyUpdateHeading(label) ?? classifyUpdateHeading(trimmed);
    let title = parsed?.title ?? label;
    let markerOnly = parsed?.markerOnly ?? CN_MARKER_ONLY.test(title);
    if (parsed?.kind === 'volume') {
      if (found.length === 0) preambleVolume = parsed.volume; else currentVolume = parsed.volume;
      continue;
    }
    if (markerOnly && i + 1 < lines.length) {
      const next = lines[i + 1]!.line.trim();
      if (next && next.length <= 60 && !classifyUpdateHeading(next)) {
        title = `${title} ${next}`;
        skipTitleLine = i + 1;
        markerOnly = false;
      }
    }
    // Non-story announcement entries among unnumbered headings are not chapters.
    if (title.length > 0 && isAnnouncementTitle(title)) continue;
    const kind: DetectedHeadingKind = (parsed?.kind === 'extra' || isExtraTitle(title)) ? 'extra' : (parsed?.kind === 'markdown' ? 'markdown' : 'chapter');
    const number = parsed?.number ?? chapterNumberFromTitle(title);
    const volume = currentVolume ?? preambleVolume;
    found.push({ lineIndex: i, title, kind, ...(number !== undefined ? { number } : {}), ...(volume ? { volume } : {}), markerOnly });
  }

  const preambleEnd = found.length ? lines[found[0]!.lineIndex]!.start : text.length;
  const preamble = text.slice(0, preambleEnd);
  const chapters: DetectedChapter[] = [];
  for (let k = 0; k < found.length; k += 1) {
    const cur = found[k]!;
    const headingStart = lines[cur.lineIndex]!.start;
    const nextStart = k + 1 < found.length ? lines[found[k + 1]!.lineIndex]!.start : text.length;
    let bodyStart = lines[cur.lineIndex]!.end + 1;
    if (cur.markerOnly && cur.lineIndex + 1 < lines.length) {
      const next = lines[cur.lineIndex + 1]!.line.trim();
      if (next && next.length <= 60 && !classifyUpdateHeading(next)) bodyStart = lines[cur.lineIndex + 1]!.end + 1;
    }
    const body = text.slice(Math.min(Math.max(bodyStart, headingStart), nextStart), nextStart).replace(/^\n+/u, '').replace(/\s+$/u, '');
    let end = nextStart;
    while (end > headingStart && /\s/u.test(text[end - 1]!)) end -= 1;
    chapters.push({
      order: startOrder + chapters.length,
      title: cur.title,
      kind: cur.kind,
      ...(cur.number !== undefined ? { number: cur.number } : {}),
      ...(cur.volume ? { volume: cur.volume } : {}),
      start: headingStart,
      end,
      body,
      bodyHash: updateHash(body),
    });
  }
  return { text, chapters, preamble };
}

function bigrams(text: string): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i + 1 < text.length; i += 1) out.add(text.slice(i, i + 2));
  return out;
}

/** Dice coefficient over character bigrams; 0..1. Stable and local. */
export function similarity(a: string, b: string): number {
  const x = compactText(a); const y = compactText(b);
  if (!x.length && !y.length) return 1;
  if (!x.length || !y.length) return 0;
  if (x === y) return 1;
  const shorter = x.length <= y.length ? x : y;
  const longer = x.length <= y.length ? y : x;
  if (longer.includes(shorter)) return Math.min(1, shorter.length / longer.length);
  const A = bigrams(x); const B = bigrams(y);
  let shared = 0;
  for (const gram of A) if (B.has(gram)) shared += 1;
  return (2 * shared) / (A.size + B.size);
}

const SAME_THRESHOLD = 0.92;
const SIMILAR_THRESHOLD = 0.6;

/** Compare the bounded old-chapter sample against an equally bounded new-body prefix. */
function sampledSimilarity(oldText: string, newBody: string): number {
  if (!oldText || !newBody) return 0;
  return similarity(oldText, newBody.length > oldText.length ? newBody.slice(0, oldText.length) : newBody);
}

interface MatchInfo {
  existing?: ExistingChapter;
  score?: number;
  type: 'exact' | 'similar' | 'title' | 'conflict' | 'none';
}

function normalizeTitleKey(title: string): string {
  return title.normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
}

/**
 * Analyse one detected chapter against the existing tail.
 * - `exact`: same chapter and same body (or no body evidence to deny it).
 * - `similar`: same chapter, body close but not identical -> needs seam confirmation.
 * - `conflict`: same chapter position but clearly different body -> blocking.
 * - `none`: not present in the existing tail.
 */
function matchAgainstTail(ch: DetectedChapter, tail: ExistingChapter[], byNumber: Map<number, ExistingChapter>, byTitle: Map<string, ExistingChapter>): MatchInfo {
  const bodySearch = tail;
  const candidate = (ch.number !== undefined ? byNumber.get(ch.number) : undefined) ?? byTitle.get(normalizeTitleKey(ch.title));
  if (candidate) {
    if (candidate.text !== undefined && ch.body) {
      const score = sampledSimilarity(candidate.text, ch.body);
      if (score >= SAME_THRESHOLD) return { existing: candidate, score, type: 'exact' };
      if (score >= SIMILAR_THRESHOLD) return { existing: candidate, score, type: 'similar' };
      return { existing: candidate, score, type: 'conflict' };
    }
    return { existing: candidate, type: 'title' };
  }
  // Editions whose title format changed: fall back to body evidence only.
  // Only recent tail chapters can be the seam; the scan is bounded for cost.
  if (ch.body.length >= 40) {
    let best: { existing: ExistingChapter; score: number } | undefined;
    for (const e of bodySearch) {
      if (e.text === undefined) continue;
      const score = sampledSimilarity(e.text, ch.body);
      if (score >= SIMILAR_THRESHOLD && (!best || score > best.score)) best = { existing: e, score };
    }
    if (best) return { existing: best.existing, score: best.score, type: best.score >= SAME_THRESHOLD ? 'exact' : 'similar' };
  }
  return { type: 'none' };
}

/** Resolve a manual start specification to a chapter order and raw offset. */
export function resolveManualStart(
  chapters: DetectedChapter[],
  text: string,
  manual: ManualStartSpec | undefined,
): ManualStartResolution {
  if (!manual) return { resolved: false, message: '未提供手动起点' };
  const norm = (s: string) => s.normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
  const hit = (c: DetectedChapter, why: string): ManualStartResolution =>
    ({ resolved: true, firstChapterOrder: c.order, newStart: c.start, message: `从「${c.title}」开始（${why}）` });
  if (manual.charOffset !== undefined) {
    if (!Number.isInteger(manual.charOffset) || manual.charOffset < 0 || manual.charOffset > text.length) {
      return { resolved: false, message: '字符偏移越界' };
    }
    let pick: DetectedChapter | undefined;
    for (const c of chapters) if (c.start <= manual.charOffset) pick = c;
    if (!pick) return { resolved: false, message: '该位置之前没有检测到章节标题，无法给出起点' };
    return hit(pick, '字符偏移');
  }
  if (manual.chapterIndex !== undefined) {
    if (!Number.isInteger(manual.chapterIndex) || manual.chapterIndex < 0) return { resolved: false, message: '章节序号无效' };
    const target = chapters[manual.chapterIndex];
    if (!target) return { resolved: false, message: `检测到的章节中没有第 ${manual.chapterIndex} 项` };
    return hit(target, '章节序号');
  }
  const wantedRaw = manual.title ?? manual.heading;
  if (wantedRaw !== undefined) {
    const wanted = norm(wantedRaw);
    if (!wanted) return { resolved: false, message: '标题为空' };
    const exact = chapters.find((c) => norm(c.title) === wanted);
    if (exact) return hit(exact, '标题');
    const partial = chapters.filter((c) => norm(c.title).includes(wanted) || (manual.heading !== undefined && norm(manual.heading).includes(norm(c.title))));
    if (partial.length === 1) return hit(partial[0]!, '标题包含匹配');
    return { resolved: false, message: partial.length ? '标题匹配到多个章节，请更精确' : '未找到匹配的章节标题' };
  }
  if (manual.confirmedSeam) return { resolved: false, message: '仅确认衔接位但未指定起点' };
  return { resolved: false, message: '手动起点为空' };
}

/**
 * Build an append plan for the existing book digest and one or more new files.
 * Parts are processed in caller order, each split independently; the combined
 * text joins normalised parts with a single `\n`, so the appended text is a
 * contiguous slice of `text`.
 */
export function planAppend(existing: ExistingBookDigest, parts: NewBookPart[], options: AppendOptions = {}): AppendPlan {
  const issues: IssueEvidence[] = [];
  const addIssue = (issue: IssueEvidence) => {
    const dup = issues.some((i) => i.code === issue.code && i.chapterOrder === issue.chapterOrder && i.title === issue.title);
    if (!dup) issues.push(issue);
  };

  const text = parts.map((p) => normalizeRawText(p.text)).join('\n');
  const rawChapters: DetectedChapter[] = [];
  let base = 0;
  for (const part of parts) {
    const split = splitNewText(part.text, rawChapters.length);
    for (const c of split.chapters) rawChapters.push({ ...c, start: c.start + base, end: c.end + base });
    base += split.text.length + 1;
  }
  let chapters = rawChapters;

  // A heading-less novel body: treat as one unnumbered chapter only when it clearly is prose.
  if (!chapters.length) {
    const trimmed = text.trim();
    const firstMaybe = trimmed.split('\n')[0]?.trim() ?? '';
    if (trimmed && Array.from(trimmed).length >= 50 && !/^(?:书名|作者|简介)[：:]/u.test(firstMaybe) && !classifyUpdateHeading(firstMaybe)) {
      const start = text.indexOf(trimmed);
      chapters = [{ order: 0, title: firstMaybe.slice(0, 60), kind: 'markdown', start, end: start + trimmed.length, body: trimmed, bodyHash: updateHash(trimmed) }];
      addIssue({ code: 'unnumbered_or_extra', message: '新文本没有识别到章节标题，按单段正文处理，请核对', chapterOrder: 0, title: chapters[0]!.title, severity: 'warning' });
    }
  }

  const tail = existing.tail.slice();
  const lastExisting = tail[tail.length - 1];
  // Titles alone cannot verify a chapter when the existing tail lacks body text.
  const tailHasText = tail.some((c) => c.text !== undefined);
  const existingNumbers = trustedExistingNumbers(tail);
  const numberByExisting = new Map<ExistingChapter, number | undefined>();
  const byNumber = new Map<number, ExistingChapter>();
  const byTitle = new Map<string, ExistingChapter>();
  for (let i = 0; i < tail.length; i += 1) {
    const c = tail[i]!;
    const n = existingNumbers[i];
    numberByExisting.set(c, n);
    if (n !== undefined && !byNumber.has(n)) byNumber.set(n, c);
    byTitle.set(normalizeTitleKey(c.title), c);
  }

  const matches = chapters.map((c) => matchAgainstTail(c, tail, byNumber, byTitle));

  // ---------- Seam: leading run of chapters repeating the existing tail ----------
  // The input may be chapter-only, a slice starting anywhere in the existing
  // book, or the whole book. Anchor the run at the first chapter whose number
  // already exists in the tail (or matches a tail title), then walk forward so
  // matches must follow catalogue order. Chapters before that anchor are older
  // chapters and are simply ignored.
  const matchedAt: Array<{ index: number; existing: ExistingChapter; score?: number }> = [];
  let lastMatchedNumber: number | undefined;
  let anchored = false;
  for (let i = 0; i < chapters.length; i += 1) {
    const m = matches[i]!;
    if (!anchored) {
      if (!m.existing) continue;
      if (m.type === 'conflict') break;
      // Existing chapter without sample text cannot verify the body; it is not
      // safe to treat as a replayed chapter on title alone.
      if (m.type === 'title' && tailHasText) continue;
      const number = numberByExisting.get(m.existing);
      matchedAt.push({ index: i, existing: m.existing, ...(m.score !== undefined ? { score: m.score } : {}) });
      if (number !== undefined) lastMatchedNumber = number;
      anchored = true;
      continue;
    }
    if (!m.existing || m.type === 'conflict') break;
    if (m.type === 'title' && tailHasText) break;
    const number = numberByExisting.get(m.existing);
    if (number !== undefined && lastMatchedNumber !== undefined && number <= lastMatchedNumber) break;
    matchedAt.push({ index: i, existing: m.existing, ...(m.score !== undefined ? { score: m.score } : {}) });
    if (number !== undefined) lastMatchedNumber = number;
  }
  const overlapEnd = matchedAt.length ? matchedAt[matchedAt.length - 1]!.index + 1 : 0;
  const leadingConflict = matches[overlapEnd]?.type === 'conflict' ? overlapEnd : undefined;

  const covered = new Set<string>();
  for (const o of matchedAt) {
    const e = o.existing;
    const verified = e.text === undefined || o.score !== undefined || numberByExisting.get(e) !== undefined;
    if (verified) covered.add(e.id);
  }
  // Reaching the existing tail is a complete overlap even when the slice began
  // before the retained tail (e.g. 998..1005 against a 10-chapter tail).
  const reachesTail = lastExisting !== undefined && covered.has(lastExisting.id);
  const overlapCoverage = !tail.length ? 0 : reachesTail ? 1 : covered.size / tail.length;

  const matchedTail: ExistingTailMatch[] = matchedAt.map((o) => {
    const num = numberByExisting.get(o.existing);
    return {
      existingId: o.existing.id,
      existingTitle: o.existing.title,
      ...(num !== undefined ? { existingNumber: num } : {}),
      isTail: lastExisting?.id === o.existing.id,
      ...(o.score !== undefined ? { similarity: Number(o.score.toFixed(4)) } : {}),
    };
  });

  // A conflict at the seam (same chapter position, different body) blocks append.
  const conflicts: number[] = [];
  for (let i = 0; i < chapters.length; i += 1) {
    const m = matches[i]!;
    if (m.type !== 'conflict') continue;
    conflicts.push(i);
    const existing = m.existing!;
    const sameTitle = normalizeTitleKey(chapters[i]!.title) === normalizeTitleKey(existing.title);
    const sameNumber = chapters[i]!.number !== undefined && numberByExisting.get(existing) === chapters[i]!.number;
    const message = sameTitle
      ? `与原有章节「${existing.title}」标题相同但正文不同，不自动覆盖，请确认`
      : sameNumber
        ? `与原书章节「${existing.title}」编号相同，但标题和正文不一致，不自动覆盖，请确认`
        : `与原有章节「${existing.title}」正文不一致，不自动覆盖，请确认`;
    addIssue({
      code: 'seam_conflict',
      message,
      chapterOrder: chapters[i]!.order,
      title: chapters[i]!.title,
      ...(chapters[i]!.number !== undefined ? { chapterNumber: chapters[i]!.number } : {}),
      severity: 'blocking',
    });
  }
  const conflictAtSeam = leadingConflict !== undefined || conflicts.length > 0;

  // ---------- Manual start ----------
  const manual = options.manualStart;
  const manualStart = resolveManualStart(chapters, text, manual);
  if (manual && !manualStart.resolved) {
    addIssue({ code: 'suspicious_match', message: `无法定位手动起点：${manualStart.message}`, severity: 'blocking' });
  }
  const manualResolved = manualStart.resolved && manualStart.firstChapterOrder !== undefined;

  // ---------- Choose where new content begins ----------
  let firstOrder: number;
  if (manualResolved) {
    firstOrder = manualStart.firstChapterOrder!;
  } else if (conflictAtSeam) {
    // Do not pick around a conflict; the preview is blocked and nothing appends.
    firstOrder = chapters.length;
  } else if (matchedAt.length > 0 && !manual) {
    if (reachesTail) firstOrder = overlapEnd;
    else {
      addIssue({ code: 'suspicious_match', message: '新文本与旧书末期章节部分重合，无法确认衔接位置，请手动指定起点', severity: 'blocking' });
      firstOrder = chapters.length;
    }
  } else {
    firstOrder = 0;
  }

  // ------ Collect chapters to append ------
  const appended: DetectedChapter[] = [];
  const seenKeys = new Set<string>();
  const seenHashes = new Set<string>();
  if (!conflictAtSeam) {
    for (let i = 0; i < chapters.length; i += 1) {
      const c = chapters[i]!;
      if (c.order < firstOrder) continue;
      const m = matches[i]!;
      if (m.type === 'conflict') continue;
      if (m.existing) {
        // Still matches the existing book: repeated update or a replay after the seam.
        addIssue({ code: 'duplicate_chapter', message: `重复章节，已跳过：「${c.title}」`, chapterOrder: c.order, title: c.title, ...(c.number !== undefined ? { chapterNumber: c.number } : {}), severity: 'info' });
        continue;
      }
      const key = c.number !== undefined ? `n:${c.number}` : `t:${normalizeTitleKey(c.title)}`;
      if (seenKeys.has(key) || (c.body.length > 0 && seenHashes.has(c.bodyHash))) {
        addIssue({ code: 'duplicate_chapter', message: `重复章节，已跳过：「${c.title}」`, chapterOrder: c.order, title: c.title, ...(c.number !== undefined ? { chapterNumber: c.number } : {}), severity: 'info' });
        continue;
      }
      seenKeys.add(key);
      if (c.body.length > 0) seenHashes.add(c.bodyHash);
      appended.push(c);
    }
  }

  // ---------- Structure checks over the appended chapters ----------
  let previousNumber: number | undefined;
  for (const c of appended) {
    if (!c.body.trim()) {
      addIssue({ code: 'empty_chapter', message: `章节正文为空：「${c.title}」`, chapterOrder: c.order, title: c.title, ...(c.number !== undefined ? { chapterNumber: c.number } : {}), severity: 'warning' });
    }
    if (c.kind === 'extra' || (c.number === undefined && isExtraTitle(c.title))) {
      addIssue({ code: 'unnumbered_or_extra', message: `番外/无编号章节，支持手动追加：「${c.title}」`, chapterOrder: c.order, title: c.title, severity: 'warning' });
      continue;
    }
    if (c.number === undefined) {
      if (c.kind === 'markdown') addIssue({ code: 'unnumbered_or_extra', message: `无编号章节，需核对：「${c.title}」`, chapterOrder: c.order, title: c.title, severity: 'warning' });
      continue;
    }
    if (previousNumber !== undefined) {
      if (c.number === 1 && previousNumber > 1) {
        addIssue({ code: 'volume_restart', message: `新卷从第 1 章重新编号，需手动确认衔接位置：「${c.title}」`, chapterOrder: c.order, title: c.title, chapterNumber: c.number, severity: 'warning' });
      } else if (c.number < previousNumber) {
        addIssue({ code: 'number_regression', message: `章节编号倒退：第 ${previousNumber} 章之后出现第 ${c.number} 章，可能乱序：「${c.title}」`, chapterOrder: c.order, title: c.title, chapterNumber: c.number, severity: 'warning' });
        addIssue({ code: 'out_of_order', message: `章节乱序，请核对并允许纠正：「${c.title}」`, chapterOrder: c.order, title: c.title, chapterNumber: c.number, severity: 'warning' });
      } else if (c.number === previousNumber) {
        addIssue({ code: 'duplicate_chapter', message: `章节编号重复：第 ${c.number} 章（「${c.title}」）`, chapterOrder: c.order, title: c.title, chapterNumber: c.number, severity: 'warning' });
      } else if (c.number > previousNumber + 1) {
        addIssue({ code: 'gap_suspected', message: `第 ${previousNumber} 章后直接出现第 ${c.number} 章，可能缺章，不静默添加`, chapterOrder: c.order, title: c.title, chapterNumber: c.number, severity: 'warning' });
      }
    }
    previousNumber = c.number;
  }

  // Compare the first appended numbered chapter with the existing book's tail number.
  const lastNumber = lastExisting ? numberByExisting.get(lastExisting) : undefined;
  const firstNumbered = appended.find((c) => c.number !== undefined && c.kind !== 'extra');
  // A new volume may restart numbering at chapter 1 right after the old tail; that
  // is a supported manual seam, not a wrong-book signal.
  if (
    lastNumber !== undefined && lastNumber > 1
    && firstNumbered?.number === 1 && !manualResolved
    && !appended.slice(0, appended.indexOf(firstNumbered)).some((c) => c.number !== undefined)
    && !issues.some((i) => i.code === 'volume_restart')
  ) {
    addIssue({ code: 'volume_restart', message: `新卷从第 1 章重新编号，需手动确认衔接位置：「${firstNumbered.title}」`, chapterOrder: firstNumbered.order, title: firstNumbered.title, chapterNumber: 1, severity: 'warning' });
  }
  // A volume restart (new volume numbered from chapter 1) is an expected manual
  // flow: the user confirms the seam instead of treating it as a wrong book.
  const volumeRestart = issues.some((i) => i.code === 'volume_restart');
  if (lastNumber !== undefined && lastNumber > 0 && firstNumbered && firstNumbered.number !== undefined && !manualResolved && !volumeRestart) {
    const n = firstNumbered.number;
    if (n <= lastNumber) {
      addIssue({ code: 'suspicious_match', message: `新增首章编号 ${n} 不大于原书末章编号 ${lastNumber}，衔接位置不可靠`, chapterOrder: firstNumbered.order, title: firstNumbered.title, chapterNumber: n, severity: 'blocking' });
    } else if (n > lastNumber + 1) {
      addIssue({ code: 'gap_suspected', message: `原书末章为第 ${lastNumber} 章，新增从第 ${n} 章开始，可能缺第 ${lastNumber + 1}～${n - 1} 章`, chapterOrder: firstNumbered.order, title: firstNumbered.title, chapterNumber: n, severity: 'warning' });
    }
  }

  // ---------- Nothing new ----------
  const nothingNew = appended.length === 0 && !conflictAtSeam
    && issues.every((i) => i.severity !== 'blocking')
    && (manualStart.resolved || matchedAt.length > 0 || chapters.length === 0);

  // ---------- Seam evidence ----------
  let seamStatus: SeamEvidence['status'];
  if (manualResolved) seamStatus = 'manual';
  else if (conflictAtSeam) seamStatus = 'conflict';
  else if (issues.some((i) => i.code === 'suspicious_match' && i.severity === 'blocking')) seamStatus = 'suspicious';
  else if (matchedAt.length > 0) seamStatus = 'overlaps';
  else seamStatus = 'continues';
  const newStart = appended.length ? appended[0]!.start : (manualResolved && manualStart.newStart !== undefined ? manualStart.newStart : text.length);
  const seam: SeamEvidence = { status: seamStatus, overlapCoverage: Number(overlapCoverage.toFixed(4)), newStart, matched: matchedTail };

  // ---------- Appended raw text (verbatim slice, never edited) ----------
  const rawTail = appended.length ? text.slice(newStart).replace(/^\n+/u, '').replace(/\s+$/u, '') + '\n' : '';

  // ---------- Reading continuity ----------
  const existedCompleted = options.completed === true;
  const reading = {
    existedCompleted,
    continueAtNewChapter: existedCompleted && appended.length > 0,
    keepOriginalPosition: !existedCompleted || appended.length === 0,
    note: existedCompleted
      ? (appended.length > 0 ? '原书已读完，追加后可从未读的新增正文起继续阅读' : '原书已读完，本次没有新增章节')
      : (appended.length > 0 ? '原书尚未读完，继续从原位置阅读；新增正文在其后' : '原书尚未读完，本次没有新增章节'),
  };

  // ---------- Decision ----------
  const blocking = issues.some((i) => i.severity === 'blocking');
  const warnings = issues.some((i) => i.severity === 'warning');
  let decision: AppendPreview['decision'];
  if (blocking) decision = 'blocked';
  else if (nothingNew) decision = 'nothing_new';
  else if (manualResolved || manual !== undefined || warnings || seamStatus === 'suspicious') decision = 'confirm';
  else decision = 'append';

  // ---------- Preview ----------
  const toPreview = (c: DetectedChapter): NewChapterPreview => ({
    order: c.order,
    title: c.title,
    ...(c.number !== undefined ? { number: c.number } : {}),
    ...(c.volume ? { volume: c.volume } : {}),
    charCount: c.body.length,
    bodyHash: c.bodyHash,
    ...(c.body ? { previewStart: firstChars(c.body, 40) } : {}),
    ...(c.body ? { previewEnd: lastChars(c.body, 40) } : {}),
  });
  const previews = appended.map(toPreview);
  const reasons = [...new Set(issues.filter((i) => i.severity !== 'info').map((i) => i.code))];
  if (conflictAtSeam && !reasons.includes('seam_conflict')) reasons.push('seam_conflict');
  if (seamStatus === 'suspicious' && !reasons.includes('suspicious_match')) reasons.push('suspicious_match');

  const preview: AppendPreview = {
    version: 1,
    existingBookId: existing.bookId,
    existingChapterCount: existing.chapterCount,
    ...(lastExisting ? {
      existingLastChapter: {
        id: lastExisting.id,
        title: lastExisting.title,
        ...(numberByExisting.get(lastExisting) !== undefined ? { number: numberByExisting.get(lastExisting) } : {}),
      },
    } : {}),
    decision,
    newChapterCount: appended.length,
    ...(previews.length ? { firstNewChapter: previews[0] } : {}),
    ...(previews.length ? { lastNewChapter: previews[previews.length - 1] } : {}),
    newChapters: previews,
    addedChars: appended.reduce((sum, c) => sum + c.body.length, 0),
    seam,
    issues,
    reading,
    reasons,
  };

  const planHash = updateHash(JSON.stringify([
    existing.bookId,
    existing.chapterCount,
    appended.map((c) => [c.order, c.title, c.bodyHash]),
    rawTail,
    decision,
  ]));

  return {
    preview,
    appendedText: rawTail,
    chapters: appended,
    addedBodyHashes: appended.map((c) => c.bodyHash),
    requiresConfirmation: decision === 'confirm',
    planHash,
  };
}

function firstChars(text: string, n: number): string {
  const chars = Array.from(text);
  return chars.length <= n ? text : chars.slice(0, n).join('') + '…';
}
function lastChars(text: string, n: number): string {
  const chars = Array.from(text);
  return chars.length <= n ? text : '…' + chars.slice(chars.length - n).join('');
}

/**
 * Apply a confirmed plan. Returns the chapters to persist (existing chapters
 * were not edited) and the raw text to append. Blocks any unconfirmed
 * confirmation-required or blocked plan.
 */
export function applyAppendPlan(
  plan: AppendPlan,
  confirmed: boolean,
): { ok: true; chapters: DetectedChapter[]; text: string } | { ok: false; reason: string } {
  if (plan.preview.decision === 'nothing_new') return { ok: true, chapters: [], text: '' };
  if (plan.preview.decision === 'blocked') return { ok: false, reason: '存在阻塞风险，需用户解决冲突后才能追加' };
  if (plan.requiresConfirmation && !confirmed) return { ok: false, reason: '该追加需要用户确认（手动起点或存在风险提示）' };
  return { ok: true, chapters: plan.chapters, text: plan.appendedText };
}

/** Serialise a plan for storage/display. */
export function serializePlan(plan: AppendPlan): string {
  return JSON.stringify(plan);
}

/** Parse a serialised plan and reject malformed input. */
export function deserializePlan(raw: string): AppendPlan {
  const parsed = JSON.parse(raw) as AppendPlan;
  if (!parsed || typeof parsed !== 'object' || parsed.preview?.version !== 1 || !Array.isArray(parsed.chapters)) {
    throw new Error('Invalid append plan');
  }
  return parsed;
}
