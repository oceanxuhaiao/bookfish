/**
 * Shared chapter-heading classifier for both the whole-string parser
 * (`books.ts`) and the bounded streaming indexer (`stream-index.ts`).
 * It recognizes Chinese 第X章/回 and English CHAPTER I / I. / Chapter 1,
 * distinguishes a Contents list from real body headings, and keeps a bare
 * Roman numeral as a section marker when the edition titles chapters as
 * "I. A SCANDAL IN BOHEMIA".
 */
const CN_CHAPTER_LINE = /^第[零〇一二三四五六七八九十百千万两\d]+[章节卷回部篇]/u;
/**
 * A body sentence can start with a chapter reference ("第四回中既将..."). A
 * real heading is a short marker, optionally followed by a space/title; it is
 * not a full sentence and not a long unseparated continuation.
 */
export function chineseChapterHeading(line: string): boolean {
  const text = line.trim();
  const marker = CN_CHAPTER_LINE.exec(text);
  if (!marker) return false;
  if (/[。！？]/u.test(text)) return false;
  const rest = text.slice(marker[0].length);
  if (rest && !/^\s/u.test(rest) && rest.length > 24) return false;
  return true;
}
const CN_SECTION_LINE = /^(?:序章|楔子|序言|引子|前言|番外|后记|尾声|终章|附录)(?:\s|$|[:：])/u;
const CN_MARKER_ONLY = /^第[零〇一二三四五六七八九十百千万两\d]+[章节卷回部篇]\s*$/u;
const EN_NUMBER = String.raw`(?:[IVXLCDM]+|\d+|(?:THE\s+)?(?:FIRST|SECOND|THIRD|FOURTH|FIFTH|SIXTH|SEVENTH|EIGHTH|NINTH|TENTH|ELEVENTH|TWELFTH|THIRTEENTH|FOURTEENTH|FIFTEENTH|SIXTEENTH|SEVENTEENTH|EIGHTEENTH|NINETEENTH|TWENTIETH|LAST|FINAL|ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|NINE|TEN|ELEVEN|TWELVE))`;
const EN_CHAPTER_MARKER = new RegExp(`^(?:CHAPTER|Chapter)\\s+${EN_NUMBER}\\.?\\s*$`, 'u');
const EN_CHAPTER_TITLE = new RegExp(`^(?:CHAPTER|Chapter)\\s+${EN_NUMBER}\\.?\\s+\\S`, 'u');
const EN_ROMAN_MARKER = /^(?:[IVXLCDM]+)\.\s*$/u;
const EN_ROMAN_TITLE = /^(?:[IVXLCDM]+)\.\s+\S/u;
const EN_VOLUME_LINE = new RegExp(`^(?:Book|BOOK|Volume|VOLUME|Part|PART)\\s+${EN_NUMBER}\\b`, 'u');
const EN_SECTION_LINE = /^(?:Prologue|Epilogue|Introduction|Appendix|Afterword)\s*$/iu;
const TOC_LINE = /^(?:Contents|CONTENTS|Table of Contents|目录)[.:：]?\s*$/u;
const TOC_ENTRY_LINE = /^(?:[IVXLCDM]+|\d+)[.)]?\s+\S/u;
const MARKDOWN = /^#{1,6}\s+\S/u;
const ROMAN_TITLE_PROBE = /^[ \t]*[IVXLCDM]+\.\s+[A-Z][A-Z0-9 .,'’\-]+$/mu;

export function hasRomanTitleChapters(prelude: string): boolean {
  return ROMAN_TITLE_PROBE.test(prelude);
}

export function markerOnly(text: string): boolean {
  return EN_CHAPTER_MARKER.test(text) || EN_ROMAN_MARKER.test(text) || CN_MARKER_ONLY.test(text);
}

const ROMAN_VALUE: Readonly<Record<string, number>> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
const EN_WORD_VALUE: Readonly<Record<string, number>> = {
  ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5, SIX: 6, SEVEN: 7, EIGHT: 8, NINE: 9, TEN: 10,
  ELEVEN: 11, TWELVE: 12, THIRTEEN: 13, FOURTEEN: 14, FIFTEEN: 15, SIXTEEN: 16, SEVENTEEN: 17,
  EIGHTEEN: 18, NINETEEN: 19, TWENTIETH: 20, LAST: Number.MAX_SAFE_INTEGER, FINAL: Number.MAX_SAFE_INTEGER,
  FIRST: 1, SECOND: 2, THIRD: 3, FOURTH: 4, FIFTH: 5, SIXTH: 6, SEVENTH: 7, EIGHTH: 8, NINTH: 9,
  TENTH: 10, ELEVENTH: 11, TWELFTH: 12, THIRTEENTH: 13, FOURTEENTH: 14, FIFTEENTH: 15, SIXTEENTH: 16,
  SEVENTEENTH: 17, EIGHTEENTH: 18, NINETEENTH: 19,
};

/** Convert a standard Roman numeral. Non-numerals and zero return undefined. */
export function romanToNumber(value: string): number | undefined {
  const text = value.trim().toUpperCase();
  if (!text || !/^[IVXLCDM]+$/u.test(text)) return undefined;
  let total = 0;
  let previous = 0;
  for (let index = text.length - 1; index >= 0; index -= 1) {
    const current = ROMAN_VALUE[text[index]!];
    if (!current) return undefined;
    if (current < previous) total -= current;
    else { total += current; previous = current; }
  }
  return total > 0 ? total : undefined;
}

function englishNumber(value: string): number | undefined {
  const text = value.trim().toUpperCase().replace(/^THE\s+/u, '');
  if (/^\d+$/u.test(text)) return Number(text);
  if (/^[IVXLCDM]+$/u.test(text)) return romanToNumber(text);
  return EN_WORD_VALUE[text];
}

export type EnglishHeading =
  | { kind: 'chapter'; number?: number; sectionType: 'chapter' | 'prologue' | 'extra' }
  | { kind: 'volume'; label: string };

/**
 * Parse an English chapter heading already accepted by the shared classifier.
 * This keeps the integrity scanner and the Library on the same regexes and the
 * same TOC rules; it only adds the numeric interpretation the scanner needs.
 */
export function englishChapterHeading(line: string): EnglishHeading | undefined {
  const text = line.trim();
  if (!text || text.length > 200) return undefined;
  const chapter = /^(?:CHAPTER|Chapter)\s+([IVXLCDM]+|\d+|(?:THE\s+)?[A-Z]+)\.?(?:\s+.*)?$/u.exec(text)
    ?? /^([IVXLCDM]+)\.(?:\s+.*)?$/u.exec(text);
  if (chapter) {
    const number = englishNumber(chapter[1]!);
    return { kind: 'chapter', sectionType: 'chapter', ...(number !== undefined ? { number } : {}) };
  }
  const volume = /^(?:BOOK|Book|VOLUME|Volume|PART|Part)\s+([IVXLCDM]+|\d+)\b/u.exec(text);
  if (volume) return { kind: 'volume', label: text };
  if (/^(?:Prologue|Introduction)$/iu.test(text)) return { kind: 'chapter', sectionType: 'prologue' };
  if (/^(?:Epilogue|Appendix|Afterword)$/iu.test(text)) return { kind: 'chapter', sectionType: 'extra' };
  return undefined;
}

export function chapterHeading(line: string): string | undefined {
  const text = line.trim();
  if (!text || text.length > 200 || TOC_LINE.test(text)) return undefined;
  if (MARKDOWN.test(text)) return text.replace(/^#{1,6}\s+/u, '').slice(0, 200);
  if (chineseChapterHeading(text) || CN_SECTION_LINE.test(text)) return text;
  if (EN_CHAPTER_MARKER.test(text) || EN_ROMAN_MARKER.test(text) || EN_ROMAN_TITLE.test(text) || EN_VOLUME_LINE.test(text) || EN_SECTION_LINE.test(text)) return text;
  return undefined;
}

export interface ChapterClassifierOptions {
  /** An edition whose body headings are "I. TITLE" uses bare "II." as a section marker. */
  romanTitleChapters?: boolean;
}

/** Stateful line classifier; returns a new chapter label or undefined. */
export function createChapterClassifier(options: ChapterClassifierOptions = {}): (line: string, indented?: boolean) => string | undefined {
  const romanTitleChapters = options.romanTitleChapters === true;
  let inToc = false;
  let pendingTitle = false;
  let skipRomanMarker: string | undefined;
  let blankRun = 0;
  let sawTocEntry = false;
  return (line: string, indented = false): string | undefined => {
    const text = line.trim();
    if (!text) {
      if (inToc) blankRun++;
      return undefined;
    }
    const afterBlank = blankRun;
    blankRun = 0;
    if (skipRomanMarker) {
      const roman = text.match(/^([IVXLCDM]+)\./u)?.[1];
      if (markerOnly(text) && roman === skipRomanMarker) {
        skipRomanMarker = undefined;
        return undefined;
      }
      skipRomanMarker = undefined;
    }
    if (pendingTitle) {
      const newHeading = markerOnly(text) || EN_CHAPTER_TITLE.test(text) || chineseChapterHeading(text) || TOC_LINE.test(text);
      pendingTitle = false;
      if (!newHeading && text.length <= 80) {
        // A short line after a bare `CHAPTER I.` / `I.` is the subtitle; it
        // stays body text so the chapter boundary remains unique.
        return undefined;
      }
    }
    if (TOC_LINE.test(text)) {
      inToc = true;
      sawTocEntry = false;
      return undefined;
    }
    let heading: string | undefined;
    if (inToc) {
      if (afterBlank >= 2 && sawTocEntry) {
        // The contents list is followed by a blank run. Everything before it,
        // including marker-only entries such as "CHAPTER I." and wrapped
        // lines, belongs to the list, not to the body.
        inToc = false;
        heading = chapterHeading(text) ?? (EN_CHAPTER_TITLE.test(text) ? text : undefined);
      } else if (EN_ROMAN_TITLE.test(text) && !indented) {
        inToc = false;
        heading = text;
      } else {
        sawTocEntry = true;
        return undefined;
      }
    } else if (!(romanTitleChapters && EN_ROMAN_MARKER.test(text))) {
      heading = chapterHeading(text) ?? (EN_CHAPTER_TITLE.test(text) ? text : undefined);
    }
    if (!heading) return undefined;
    pendingTitle = markerOnly(heading);
    const roman = heading.match(/^([IVXLCDM]+)\./u)?.[1];
    skipRomanMarker = roman && EN_ROMAN_TITLE.test(heading) ? roman : undefined;
    return heading.slice(0, 200);
  };
}
