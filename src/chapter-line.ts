const CN_CHAPTER_LINE = /^第[零〇一二三四五六七八九十百千万两\d]+[章节卷回部篇]/u;
export type ChapterIndexVersion = 1 | 2 | 3;

/**
 * A body sentence can start with a chapter reference ("第四回中既将..."). A
 * real heading is a short marker, optionally followed by a space/title; it is
 * not a full sentence and not a long unseparated continuation.
 *
 * Version 2 was an unreleased local guard that rejected every sentence mark,
 * including legitimate titles such as "第46章 我？晒太阳？". Version 3 keeps
 * those separated titles while still rejecting unseparated body sentences.
 *
 * Kept separate from the rest of chapter-heading.ts so legacy full-file and
 * streaming importers can share the guard without adding legacy-to-legacy
 * dependency edges.
 */
export function chineseChapterHeading(line: string, version: 2 | 3 = 3): boolean {
  const text = line.trim();
  if (!text || text.length > 200) return false;
  const marker = CN_CHAPTER_LINE.exec(text);
  if (!marker) return false;
  const rest = text.slice(marker[0].length);
  const separated = rest.length === 0 || /^\s/u.test(rest);
  if (version === 2) {
    if (/[。！？]/u.test(text)) return false;
    if (rest && !separated && rest.length > 24) return false;
    return true;
  }
  if (!separated) {
    // "第一回合..." is the common body phrase mistaken for "第一回 ...".
    if (marker[0]!.endsWith('回') && rest.startsWith('合')) return false;
    if (/[。！？]/u.test(text)) return false;
    if (rest.length > 24) return false;
  }
  return true;
}
