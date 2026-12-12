/**
 * Shared catalog identity: work-independent chapter/volume parsing plus
 * source-record level resolution. The work and edition identities belong to the
 * caller (title/author/source); this module keeps the parts that all catalog
 * consumers must agree on:
 *
 *   source record -> chapter label -> volume identity -> chapter identity
 *
 * The resolver never deletes a raw record. A record that cannot be confirmed is
 * returned in `quarantined` with its original title, URL and evidence; accepted
 * records keep a stable reading order. This is deliberately independent of any
 * one website selector.
 */

export type IdentityStatus = 'CONFIRMED' | 'PROVISIONAL' | 'AMBIGUOUS' | 'UNRESOLVED';
export type VolumeResolution = 'EXPLICIT' | 'INFERRED' | 'UNRESOLVED';
export type SectionType = 'chapter' | 'prologue' | 'extra' | 'announcement' | 'announcement_suspect' | 'unknown';

const NUMBER_CHARS = '0-9０-９零〇一二三四五六七八九十百千万两';
const DEFAULT_UNITS = ['章', '回'] as const;

export interface ChapterMarker {
  index: number;
  end: number;
  unit: string;
  raw: string;
  value: number | undefined;
}

export interface ChapterLabel {
  number: number | undefined;
  unit: string | undefined;
  title: string;
  markers: ChapterMarker[];
  ambiguous: boolean;
  malformed: boolean;
  announcementRisk: boolean;
  sectionType: SectionType;
  evidence: string[];
}

export interface VolumePrefix {
  marker: string | undefined;
  number: number | undefined;
  unit: '卷' | '部' | '篇' | '季' | undefined;
  name: string | undefined;
  named: boolean;
  evidence: string[];
}

export interface CatalogRawRecord {
  sourcePage: number;
  pageOrder: number;
  rawTitle: string;
  url: string;
  volumeHint?: string;
}

export interface CatalogVolumeIdentity {
  volumeId: string | undefined;
  number: number | undefined;
  label: string | undefined;
  name: string | undefined;
  resolution: VolumeResolution;
  evidence: string[];
}

export interface CatalogChapterIdentity {
  number: number | undefined;
  unit: string | undefined;
  title: string;
  sectionType: SectionType;
  announcementRisk: boolean;
  resolution: IdentityStatus;
  evidence: string[];
}

export interface ResolvedCatalogRecord extends CatalogRawRecord {
  sourceRecordId: string;
  canonicalUrl: string;
  chapter: CatalogChapterIdentity;
  volume: CatalogVolumeIdentity;
  status: IdentityStatus;
  warnings: string[];
  /** Stable 1-based position among accepted records; absent when quarantined. */
  ordinal?: number;
}

export type QuarantineReason =
  | 'announcement'
  | 'announcement_suspect'
  | 'exact_url_duplicate'
  | 'same_volume_collision'
  | 'ambiguous_identity'
  | 'unresolved_identity'
  | 'mixed_edition';

export interface QuarantinedCatalogRecord extends ResolvedCatalogRecord {
  reason: QuarantineReason;
}

export interface CatalogIdentitySummary {
  rawRecords: number;
  uniqueCanonicalUrls: number;
  parsedChapterMarkers: number;
  explicitVolumes: number;
  inferredVolumes: number;
  unresolvedVolumes: number;
  confirmedIdentities: number;
  provisionalIdentities: number;
  ambiguousIdentities: number;
  unresolvedIdentities: number;
  exactUrlDuplicates: number;
  sameVolumeCollisions: number;
  sameVolumeCollisionRecords: number;
  crossVolumeSameNumber: number;
  volumeNameConflicts: number;
  duplicateTitles: number;
  quarantinedRecords: number;
  acceptedRecords: number;
  mixedEditionSuspected: boolean;
}

export interface CatalogConflictGroup {
  id: string;
  volumeId: string | undefined;
  chapterNumber: number | undefined;
  unit: string | undefined;
  part: string;
  candidates: Array<{ sourceRecordId: string; rawTitle: string; url: string; risk: boolean; status: IdentityStatus }>;
  disposition: 'MERGED' | 'PROVISIONAL_BODY' | 'ISOLATED';
  acceptedSourceRecordId?: string;
  reason: string;
}
export interface CatalogSequenceVolume {
  volumeId: string | undefined;
  numbers: number[];
  missingNumbers: number[];
  orderRegressions: Array<{ sourceRecordId: string; previousNumber: number; currentNumber: number }>;
  duplicateNumbers: number[];
  startKnown: boolean;
  missingLimited?: boolean;
}
export interface CatalogSequenceReport {
  missingNumbers: number[];
  orderRegressions: Array<{ volumeId: string | undefined; sourceRecordId: string; previousNumber: number; currentNumber: number }>;
  duplicateNumbers: number[];
  startUnknownVolumes: string[];
  volumeResets: number;
  missingLimited?: boolean;
  volumes: CatalogSequenceVolume[];
}
export interface CatalogIdentityResult {
  records: ResolvedCatalogRecord[];
  accepted: ResolvedCatalogRecord[];
  quarantined: QuarantinedCatalogRecord[];
  conflictGroups: CatalogConflictGroup[];
  sequence: CatalogSequenceReport;
  summary: CatalogIdentitySummary;
  warnings: string[];
}

const CN_DIGITS: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};

/** Parse a bounded Arabic/Chinese number. Returns undefined rather than guessing. */
export function parseCatalogNumber(raw: string, legacy = false): number | undefined {
  const normalized = raw.replace(/[０-９]/gu, char => String('０１２３４５６７８９'.indexOf(char)));
  if (/^\d+$/u.test(normalized)) {
    const value = Number(normalized);
    return Number.isSafeInteger(value) ? value : undefined;
  }
  if (!normalized || [...normalized].some(char => !(char in CN_DIGITS) && !/[十百千万]/u.test(char))) return undefined;
  if (!/[十百千万]/u.test(normalized)) {
    const value = Number([...normalized].map(char => CN_DIGITS[char]).join(''));
    return Number.isSafeInteger(value) ? value : undefined;
  }
  if (legacy) {
    let total = 0, section = 0, digit = 0, last = 10000;
    for (const char of normalized) {
      if (char in CN_DIGITS) { digit = CN_DIGITS[char]!; continue; }
      const unit = ({ 十: 10, 百: 100, 千: 1000, 万: 10000 } as Record<string, number>)[char];
      if (!unit) return undefined;
      if (unit === 10000) { total += (section + digit) * unit; section = 0; digit = 0; last = 10000; }
      else { if (unit >= last) return undefined; section += (digit || 1) * unit; digit = 0; last = unit; }
    }
    const value = total + section + digit;
    return Number.isSafeInteger(value) ? value : undefined;
  }
  let total = 0, section = 0, digit = 0, last = 10000, previousDigit = false, previousZero = false;
  for (const char of normalized) {
    if (char in CN_DIGITS) {
      const value = CN_DIGITS[char]!;
      // Reject malformed runs such as 第五二十章 or 第一百一十章's 一〇 pair.
      if (previousDigit && !previousZero && value !== 0) return undefined;
      digit = value;
      previousDigit = true;
      previousZero = value === 0;
      continue;
    }
    previousDigit = false;
    previousZero = false;
    const unit = ({ 十: 10, 百: 100, 千: 1000, 万: 10000 } as Record<string, number>)[char];
    if (!unit) return undefined;
    if (unit === 10000) {
      total += (section + digit) * unit;
      section = 0;
      digit = 0;
      last = 10000;
    } else {
      if (unit >= last) return undefined;
      // A unit without an explicit digit is only legal at the very start
      // (十/百/千...). 一千百八零 and similar implicit-unit runs are malformed.
      if (digit === 0 && last !== 10000 && !(unit === 10 && last === 100)) return undefined;
      section += (digit || 1) * unit;
      digit = 0;
      last = unit;
    }
  }
  const value = total + section + digit;
  return Number.isSafeInteger(value) ? value : undefined;
}

function chapterMarkerRegex(units: readonly string[]): RegExp {
  return new RegExp(`第\\s*([${NUMBER_CHARS}]+)\\s*([${units.join('')}])`, 'gu');
}

export interface ChapterParseOptions {
  units?: readonly string[];
  /** 'same' refuses different markers; 'first' keeps the first (legacy engine). */
  multiple?: 'same' | 'first';
  /** 'boundary' keeps web navigation text from becoming chapter 1. */
  fallback?: 'boundary' | 'any' | 'start';
  /** Legacy engine numeric semantics accept malformed Chinese digit runs. */
  numeric?: 'strict' | 'legacy';
}

/** Parse a chapter label with one shared implementation for every consumer. */
export function parseChapterLabel(raw: string, options: ChapterParseOptions = {}): ChapterLabel {
  const units = options.units ?? DEFAULT_UNITS;
  const multiple = options.multiple ?? 'same';
  const source = raw.trim();
  const markers: ChapterMarker[] = [];
  for (const match of source.matchAll(chapterMarkerRegex(units))) {
    markers.push({ index: match.index ?? 0, end: (match.index ?? 0) + match[0].length, unit: match[2]!, raw: match[1]!, value: parseCatalogNumber(match[1]!, options.numeric === 'legacy') });
  }
  const values = new Set(markers.map(marker => marker.value));
  let chosen: ChapterMarker | undefined;
  let ambiguous = false;
  if (markers.length > 1) {
    if (multiple === 'first') chosen = markers[0];
    else if (values.size === 1 && markers.every(marker => marker.value !== undefined)) chosen = markers[0];
    else ambiguous = true;
  } else chosen = markers[0];
  if (chosen && options.fallback === 'boundary' && markers.length === 1) {
    const volumePrefixed = /^\s*第\s*[0-9０-９零〇一二两三四五六七八九十百千万两]+\s*[卷部篇季]\s*/u.test(source);
    const before = source[chosen.index - 1] ?? '';
    if (!volumePrefixed && chosen.index !== 0 && !/[\s\-—_:：·|/、，,;；)）\]】\[【（(]/u.test(before)) chosen = undefined;
  }
  if (chosen && options.fallback === 'start' && chosen.index !== 0) chosen = undefined;
  const number = chosen?.value;
  const malformed = markers.length > 0 && number === undefined && markers.every(marker => marker.value === undefined);
  const title = chosen ? source.slice(chosen.end).trim() : sectionTitle(source);
  const coreTitle = title.replace(/[（(][^）)]*[）)]/gu, '').trim();
  const announcementRisk = NUMBERED_ANNOUNCEMENT_RISK.test(coreTitle.replace(/\s+/gu, ''));
  const sectionType = classifySection(source, number, ambiguous, announcementRisk);
  return {
    number,
    unit: chosen?.unit,
    title,
    markers,
    ambiguous,
    malformed,
    announcementRisk,
    sectionType,
    evidence: chosen ? [`marker:${chosen.raw}${chosen.unit}`] : markers.length ? ['marker_unparseable'] : [],
  };
}

function sectionTitle(source: string): string {
  return source.replace(/^\s*第\s*[0-9０-９零〇一二两三四五六七八九十百千万两]+\s*[卷部篇季]\s*/u, '').replace(/^\s*(?:正文|免费|最新章节)\s*/u, '').trim();
}

const PROLOGUE = /(?:楔子|序章|序言|引子|前言)/u;
const EXTRA = /(?:番外|外传|后记|尾声|终章|特别篇|大结局|完结感言)/u;
/** A numbered title can still advertise an update/promotion. Risk is not proof. */
const NUMBERED_ANNOUNCEMENT_RISK = /^(?:求月票|求推荐票|求订阅|求收藏|求打赏|月票|推荐票|打赏|请假|停更|断更|无更|今天不更|更新通知|更新时间|更新说明|更新调整|延迟更新|推迟更新|公告|通知|上架感言|感言|新书|已发|周年|抽奖|中奖|名单|活动|福利|作者的话|加更|补更|更过|感谢(?:大家|书友|支持|投票)|抱歉|感冒|停电|ps)/iu;
const ANNOUNCEMENT_ENTRY = /(?:请假|请[^。！？]{0,6}假|请个假|请病假|病假|停更|断更|无更|今天不更|今晚不更|休息|调整作息|调整状态|恢复更新|推迟|延期|延时|更新时间|更新说明|更新调整|延迟更新|推迟更新|单章|公告|通知|感言|上架|新书|已发|周年|两周年|三周年|后记|作者的话|求票|求月票|求推荐票|求订阅|求收藏|求打赏|拉票|月票|推荐票|打赏|加更|补更|感谢|谢谢|鸣谢|致谢|中奖|抽奖|名单|活动|福利|周边|实体|卷终|卷尾|结卷|新年|春节|中秋|国庆|端午|元旦|元宵|七夕|圣诞|除夕|冬至|安康|快乐|抱歉|感冒|病倒|发烧|停电|感想|总结|说明|注意|修改|台历|卡牌|发布|微调|稍晚|回应|后续安排|(?:晚点|明天|今晚|稍后|马上|今天|这两天).{0,4}更新|(?:^|\s)ps(?:\s|$))/u;

export function classifySection(rawTitle: string, number: number | undefined, ambiguous = false, announcementRisk = false): SectionType {
  if (ambiguous) return 'unknown';
  if (number !== undefined) return announcementRisk ? 'announcement_suspect' : 'chapter';
  const compact = rawTitle.replace(/\s+/gu, '');
  if (PROLOGUE.test(compact)) return 'prologue';
  if (EXTRA.test(compact)) return 'extra';
  if (isAnnouncementLabel(rawTitle) || ANNOUNCEMENT_ENTRY.test(compact)) return 'announcement';
  return 'unknown';
}

/**
 * Announcement classification shared by direct text and engine catalog paths. A
 * title with a chapter marker is never treated as an announcement, even when its
 * number is malformed (第一一〇章 is a real chapter with an upstream typo).
 */
export function isAnnouncementLabel(rawTitle: string): boolean {
  const trimmed = rawTitle.trim();
  if (!trimmed) return false;
  if (new RegExp(`第\\s*[${NUMBER_CHARS}]+\\s*[章回节篇]`, 'u').test(trimmed)) return false;
  const compact = trimmed.replace(/\s+/gu, '');
  if (compact.length > 30) return false;
  if (/^[\p{P}\p{S}\p{M}\s]+$/u.test(trimmed)) return true;
  return ANNOUNCEMENT_ENTRY.test(compact);
}

/** Extract an explicit leading volume marker and optional volume name. */
export function parseVolumePrefix(rawTitle: string): VolumePrefix {
  const numbered = rawTitle.match(new RegExp(`^\\s*(?:第\\s*)?([${NUMBER_CHARS}]+)\\s*([卷部篇季])\\s*([^第]{0,24}?)\\s*(?=第\\s*[${NUMBER_CHARS}]+\\s*[章回节篇])`, 'u'));
  if (numbered) {
    return {
      marker: numbered[0].trim().slice(0, 20).replace(/\s+/gu, ''),
      number: parseCatalogNumber(numbered[1]!),
      unit: numbered[2] as '卷' | '部' | '篇',
      name: normalizedVolumeName(numbered[3] ?? ''),
      named: false,
      evidence: ['explicit_volume_marker'],
    };
  }
  const named = rawTitle.match(new RegExp(`^\\s*([^第]{1,40}?)\\s*(?=第\\s*[${NUMBER_CHARS}]+\\s*[章回节篇])`, 'u'));
  if (named) {
    const name = normalizedVolumeName(named[1]!);
    if (name && /^[0-9]+$/u.test(name)) return { marker: undefined, number: Number(name), unit: undefined, name: undefined, named: false, evidence: ['bare_volume_number'] };
    if (name && !GENERIC_VOLUME_NAME.test(name)) return { marker: undefined, number: undefined, unit: undefined, name, named: true, evidence: ['explicit_volume_name'] };
  }
  return { marker: undefined, number: undefined, unit: undefined, name: undefined, named: false, evidence: [] };
}

const GENERIC_VOLUME_NAME = /^(?:正文|免费|最新章节|目录|章节|全部章节|更新时间|更新说明|无弹窗|笔趣阁|小说|全文阅读|手机版|首页|今天|明天|今晚|昨天|抱歉|感谢|请假|公告|通知|说明|关于)$/u;
function normalizedVolumeName(value: string): string | undefined {
  const name = value.normalize('NFKC').replace(/\s+/gu, '').replace(/[·:：,，、]/gu, '').replace(/(?:篇|卷|部)$/u, '');
  return name ? name.slice(0, 40) : undefined;
}

function normalizedTitle(value: string): string {
  return value.replace(/\s+/gu, '').replace(/[_—·,，。.、:：;；!！?？'"“”‘’()（）\[\]【】]/gu, '').toLowerCase();
}

function volumeNameSimilar(left: string, right: string): boolean {
  if (left === right) return true;
  if (left.length >= 2 && right.length >= 2 && (left.startsWith(right) || right.startsWith(left))) return true;
  if (left.length < 4 || right.length < 4) return false;
  const a = [...left], b = [...right];
  if (Math.abs(a.length - b.length) > 1) return false;
  let edits = 0;
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    if (a[i] === b[j]) { i++; j++; continue; }
    edits++;
    if (edits > (Math.max(a.length, b.length) >= 4 ? 2 : 1)) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else { i++; j++; }
  }
  return edits > 0;
}

function volumeSlug(number: number | undefined, name: string | undefined): string {
  const suffix = name ? `:${name.slice(0, 60)}` : '';
  return number !== undefined ? `volume-${number}${suffix}` : `volume-name:${name ?? 'unknown'}`;
}

function followingNumbers(records: readonly CatalogRawRecord[], index: number, current: number): number[] {
  const found: number[] = [];
  for (let cursor = index + 1; cursor < records.length && cursor <= index + 6 && found.length < 2; cursor += 1) {
    const value = parseChapterLabel(records[cursor]!.rawTitle, { units: ['章', '回'], multiple: 'same' }).number;
    if (value === undefined || value === current || found.includes(value)) continue;
    found.push(value);
  }
  return found;
}

function sequenceReport(accepted: readonly ResolvedCatalogRecord[]): CatalogSequenceReport {
  const groups = new Map<string, ResolvedCatalogRecord[]>();
  for (const record of accepted) {
    const key = record.volume.volumeId ?? '__unresolved';
    const list = groups.get(key);
    if (list) list.push(record); else groups.set(key, [record]);
  }
  const volumes: CatalogSequenceVolume[] = [];
  const missingNumbers: number[] = [];
  const orderRegressions: CatalogSequenceReport['orderRegressions'] = [];
  const duplicateNumbers: number[] = [];
  const startUnknownVolumes: string[] = [];
  let previousVolumeLast: number | undefined;
  for (const [key, records] of groups) {
    const numbers: number[] = [];
    const seen = new Set<number>();
    const seenParts = new Set<string>();
    const volumeDuplicates: number[] = [];
    let previous: number | undefined;
    for (const record of records) {
      const number = record.chapter.number;
      if (number === undefined) continue;
      const part = partKey(record.rawTitle);
      numbers.push(number);
      if (previous !== undefined && number < previous) orderRegressions.push({ volumeId: key === '__unresolved' ? undefined : key, sourceRecordId: record.sourceRecordId, previousNumber: previous, currentNumber: number });
      const partKeyValue = `${number}#${part}`;
      if (seenParts.has(partKeyValue)) volumeDuplicates.push(number);
      seenParts.add(partKeyValue);
      seen.add(number);
      previous = number;
    }
    const startKnown = numbers.length === 0 || numbers[0] === 1 || (previousVolumeLast !== undefined && numbers[0] === previousVolumeLast + 1);
    if (!startKnown) startUnknownVolumes.push(key);
    if (numbers.length) previousVolumeLast = numbers[numbers.length - 1]!;
    const sorted = [...new Set(numbers)].sort((left, right) => left - right);
    const missing: number[] = [];
    let missingLimited = false;
    if (sorted.length) for (let value = sorted[0]!; value <= sorted[sorted.length - 1]!; value += 1) {
      if (!seen.has(value)) {
        if (missing.length >= 5000) { missingLimited = true; break; }
        missing.push(value);
      }
    }
    missingNumbers.push(...missing);
    duplicateNumbers.push(...volumeDuplicates);
    volumes.push({ volumeId: key === '__unresolved' ? undefined : key, numbers, missingNumbers: missing, orderRegressions: orderRegressions.filter(item => (item.volumeId ?? '__unresolved') === key), duplicateNumbers: [...new Set(duplicateNumbers)], startKnown });
  }
  return { missingNumbers: [...new Set(missingNumbers)], orderRegressions, duplicateNumbers: [...new Set(duplicateNumbers)], startUnknownVolumes, ...(volumes.some(v => v.missingLimited) ? { missingLimited: true } : {}), volumeResets: new Set(accepted.filter(record => record.volume.resolution === 'INFERRED').map(record => record.volume.volumeId)).size, volumes };
}

/**
 * Resolve all source records into volume/chapter identities and separate
 * accepted records from quarantined ones. Original records are never mutated.
 * Groups are evaluated as a whole; order alone never decides a conflict.
 */
export function resolveCatalogIdentity(rawRecords: readonly CatalogRawRecord[]): CatalogIdentityResult {
  const records: ResolvedCatalogRecord[] = [];
  let currentVolume: CatalogVolumeIdentity | undefined;
  let currentSegment = 0;
  let previousNumber: number | undefined;
  let run = 0;
  const warnings: string[] = [];
  const volumeRegistry = new Map<string, Array<{ id: string; name?: string }>>();
  let volumeNameConflicts = 0;

  const volumeFor = (prefix: VolumePrefix): CatalogVolumeIdentity => {
    if (prefix.number !== undefined) {
      const key = String(prefix.number);
      const entries = volumeRegistry.get(key) ?? [];
      let existing = prefix.name ? entries.find(entry => entry.name && (entry.name === prefix.name || volumeNameSimilar(entry.name, prefix.name!))) : undefined;
      if (!existing && prefix.name === undefined) existing = entries[0];
      if (existing && !existing.name && prefix.name) existing.name = prefix.name;
      if (!existing && prefix.name) {
        existing = { id: volumeSlug(prefix.number, prefix.name), name: prefix.name };
        entries.push(existing);
        volumeRegistry.set(key, entries);
      }
      if (!existing) {
        existing = { id: volumeSlug(prefix.number, undefined) };
        entries.push(existing);
        volumeRegistry.set(key, entries);
      }
      return { volumeId: existing.id, number: prefix.number, label: prefix.marker, name: existing.name, resolution: 'EXPLICIT', evidence: [...prefix.evidence] };
    }
    if (prefix.name) {
      const key = `name:${prefix.name}`;
      const entries = volumeRegistry.get(key) ?? [];
      let existing = entries[0];
      if (!existing) { existing = { id: volumeSlug(undefined, prefix.name), name: prefix.name }; entries.push(existing); volumeRegistry.set(key, entries); }
      return { volumeId: existing.id, number: undefined, label: prefix.marker, name: existing.name, resolution: 'EXPLICIT', evidence: [...prefix.evidence] };
    }
    return { volumeId: undefined, number: undefined, label: undefined, name: undefined, resolution: 'UNRESOLVED', evidence: [] };
  };

  for (const [index, raw] of rawRecords.entries()) {
    const chapter = parseChapterLabel(raw.rawTitle, { units: ['章', '回'], multiple: 'same', fallback: 'boundary' });
    let prefix = parseVolumePrefix(raw.rawTitle);
    if (!prefix.number && !prefix.name && raw.volumeHint) {
      const numberedHint = raw.volumeHint.match(new RegExp(`^\\s*第\\s*([${'0-9０-９零〇一二三四五六七八九十百千万两'}]+)\\s*[卷部篇季]\\s*(.*)$`, 'u'));
      const hintName = normalizedVolumeName(numberedHint?.[2] ?? raw.volumeHint);
      if (numberedHint) prefix = { marker: numberedHint[0].slice(0, 20), number: parseCatalogNumber(numberedHint[1]!), unit: undefined, name: hintName, named: false, evidence: ['container_volume_heading'] };
      else if (hintName) prefix = { marker: raw.volumeHint.slice(0, 20), number: undefined, unit: undefined, name: hintName, named: true, evidence: ['container_volume_heading'] };
    }
    let volume = currentVolume;
    if (prefix.number !== undefined || prefix.name) {
      volume = volumeFor(prefix);
      const prior = currentVolume;
      if (prior && prior.volumeId && volume.volumeId && prior.number === volume.number && prior.volumeId !== volume.volumeId) volumeNameConflicts += 1;
      currentVolume = volume;
      previousNumber = undefined;
      run = 0;
    } else if (chapter.number !== undefined) {
      const following = followingNumbers(rawRecords, index, chapter.number);
      const reset = currentVolume !== undefined && previousNumber !== undefined && run >= 2 && chapter.number <= 3 && chapter.number < previousNumber && following.length === 2 && following[0] === chapter.number + 1 && following[1] === chapter.number + 2;
      if (reset) {
        currentSegment += 1;
        volume = { volumeId: `volume-inferred:${currentSegment}`, number: undefined, label: undefined, name: undefined, resolution: 'INFERRED', evidence: ['number_reset_with_contiguous_run'] };
        currentVolume = volume;
        previousNumber = undefined;
        run = 0;
      } else if (!volume) {
        if (chapter.number === 1 && run === 0) {
          volume = { volumeId: 'volume-inferred:1', number: undefined, label: undefined, name: undefined, resolution: 'INFERRED', evidence: ['continuous_run_from_1'] };
          currentVolume = volume;
          currentSegment = 1;
        } else volume = { volumeId: undefined, number: undefined, label: undefined, name: undefined, resolution: 'UNRESOLVED', evidence: ['no_volume_evidence'] };
      }
      previousNumber = chapter.number;
      run += 1;
    } else if (!volume) {
      volume = { volumeId: undefined, number: undefined, label: undefined, name: undefined, resolution: 'UNRESOLVED', evidence: ['no_volume_evidence'] };
    }
    let status: IdentityStatus;
    if (chapter.ambiguous) status = 'AMBIGUOUS';
    else if (chapter.sectionType === 'announcement_suspect') status = 'AMBIGUOUS';
    else if (chapter.number === undefined) status = chapter.sectionType === 'unknown' ? 'PROVISIONAL' : 'CONFIRMED';
    else status = 'CONFIRMED';
    const warningsForRecord: string[] = [];
    if (chapter.ambiguous) warningsForRecord.push('multiple_different_chapter_markers');
    if (chapter.malformed) warningsForRecord.push('chapter_marker_unparseable');
    if (chapter.announcementRisk) warningsForRecord.push('numbered_announcement_risk');
    if (chapter.number === undefined && chapter.sectionType === 'unknown') warningsForRecord.push('unnumbered_unknown_entry');
    records.push({
      ...raw,
      sourceRecordId: `${raw.sourcePage}:${raw.pageOrder}:${index}`,
      canonicalUrl: raw.url,
      volume,
      chapter: { number: chapter.number, unit: chapter.unit, title: chapter.title, sectionType: chapter.sectionType, announcementRisk: chapter.announcementRisk, resolution: status, evidence: [...chapter.evidence, ...volume.evidence] },
      status,
      warnings: warningsForRecord,
    });
  }

  const summary: CatalogIdentitySummary = {
    rawRecords: records.length,
    uniqueCanonicalUrls: new Set(records.map(record => record.canonicalUrl)).size,
    parsedChapterMarkers: records.filter(record => record.chapter.number !== undefined).length,
    explicitVolumes: new Set(records.filter(record => record.volume.resolution === 'EXPLICIT').map(record => record.volume.volumeId)).size,
    inferredVolumes: new Set(records.filter(record => record.volume.resolution === 'INFERRED').map(record => record.volume.volumeId)).size,
    unresolvedVolumes: records.filter(record => record.volume.resolution === 'UNRESOLVED').length,
    confirmedIdentities: 0,
    provisionalIdentities: 0,
    ambiguousIdentities: 0,
    unresolvedIdentities: 0,
    exactUrlDuplicates: 0,
    sameVolumeCollisions: 0,
    sameVolumeCollisionRecords: 0,
    crossVolumeSameNumber: 0,
    volumeNameConflicts,
    duplicateTitles: 0,
    quarantinedRecords: 0,
    acceptedRecords: 0,
    mixedEditionSuspected: false,
  };
  const quarantined: QuarantinedCatalogRecord[] = [];
  const acceptedBeforeSort: ResolvedCatalogRecord[] = [];
  const conflictGroups: CatalogConflictGroup[] = [];
  const seenUrls = new Set<string>();
  const candidates = new Map<string, ResolvedCatalogRecord[]>();
  const numberVolumes = new Map<number, Set<string>>();
  const order = new Map<ResolvedCatalogRecord, number>();
  records.forEach((record, index) => order.set(record, index));

  for (const record of records) {
    if (record.chapter.sectionType === 'announcement') { quarantined.push({ ...record, reason: 'announcement' }); continue; }
    if (seenUrls.has(record.canonicalUrl)) { summary.exactUrlDuplicates += 1; quarantined.push({ ...record, reason: 'exact_url_duplicate' }); continue; }
    seenUrls.add(record.canonicalUrl);
    if (record.status === 'AMBIGUOUS' && record.chapter.sectionType === 'unknown') { quarantined.push({ ...record, reason: 'ambiguous_identity' }); continue; }
    if (record.status === 'UNRESOLVED') { quarantined.push({ ...record, reason: 'unresolved_identity' }); continue; }
    const number = record.chapter.number;
    const groupKey = number !== undefined
      ? `${record.volume.volumeId ?? 'unresolved'}#${number}#${record.chapter.unit ?? ''}#${partKey(record.rawTitle)}`
      : `title:${record.volume.volumeId ?? 'unresolved'}#${normalizedTitle(record.chapter.title || record.rawTitle)}`;
    const list = candidates.get(groupKey);
    if (list) list.push(record); else candidates.set(groupKey, [record]);
    if (number !== undefined) {
      const prior = numberVolumes.get(number) ?? new Set<string>();
      const currentVolumeId = record.volume.volumeId ?? 'unresolved';
      if ([...prior].some(volumeId => volumeId !== currentVolumeId)) summary.crossVolumeSameNumber += 1;
      prior.add(currentVolumeId);
      numberVolumes.set(number, prior);
    }
  }

  for (const [key, group] of candidates) {
    const risk = group.filter(record => record.chapter.announcementRisk || record.chapter.sectionType === 'announcement_suspect');
    const body = group.filter(record => !risk.includes(record));
    if (group.length === 1) {
      const record = group[0]!;
      if (risk.length) {
        record.status = 'AMBIGUOUS'; record.chapter.resolution = 'AMBIGUOUS';
        quarantined.push({ ...record, reason: 'announcement_suspect' });
      } else acceptedBeforeSort.push(record);
      continue;
    }
    summary.sameVolumeCollisions += 1;
    summary.sameVolumeCollisionRecords += group.length;
    if (risk.length && body.length === 1) {
      const winner = body[0]!;
      winner.status = 'PROVISIONAL'; winner.chapter.resolution = 'PROVISIONAL';
      acceptedBeforeSort.push(winner);
      for (const record of risk) { record.status = 'AMBIGUOUS'; record.chapter.resolution = 'AMBIGUOUS'; quarantined.push({ ...record, reason: 'announcement_suspect' }); }
      conflictGroups.push({ id: `conflict:${key}`, volumeId: winner.volume.volumeId, chapterNumber: winner.chapter.number, unit: winner.chapter.unit, part: partKey(winner.rawTitle), candidates: group.map(record => ({ sourceRecordId: record.sourceRecordId, rawTitle: record.rawTitle, url: record.canonicalUrl, risk: risk.includes(record), status: record.status })), disposition: 'PROVISIONAL_BODY', acceptedSourceRecordId: winner.sourceRecordId, reason: 'one numbered announcement-risk candidate, one body candidate; body kept provisional pending verification' });
    } else {
      for (const record of group) { record.status = 'AMBIGUOUS'; record.chapter.resolution = 'AMBIGUOUS'; quarantined.push({ ...record, reason: 'same_volume_collision' }); }
      conflictGroups.push({ id: `conflict:${key}`, volumeId: group[0]!.volume.volumeId, chapterNumber: group[0]!.chapter.number, unit: group[0]!.chapter.unit, part: partKey(group[0]!.rawTitle), candidates: group.map(record => ({ sourceRecordId: record.sourceRecordId, rawTitle: record.rawTitle, url: record.canonicalUrl, risk: risk.includes(record), status: record.status })), disposition: 'ISOLATED', reason: 'same-volume candidates cannot be resolved from available evidence' });
    }
  }
  acceptedBeforeSort.sort((left, right) => (order.get(left) ?? 0) - (order.get(right) ?? 0));
  for (const [index, record] of acceptedBeforeSort.entries()) {
    record.ordinal = index + 1;
    if (record.status === 'CONFIRMED') summary.confirmedIdentities += 1;
    else summary.provisionalIdentities += 1;
  }
  for (const record of quarantined) {
    if (record.status === 'AMBIGUOUS') summary.ambiguousIdentities += 1;
    if (record.status === 'UNRESOLVED') summary.unresolvedIdentities += 1;
  }
  // A mixed edition is a repeated *sequence*, not a coincidental title.
  const numbered = acceptedBeforeSort.filter(record => record.chapter.number !== undefined);
  const titleSequence = numbered.map(record => normalizedTitle(record.chapter.title || record.rawTitle));
  const volumeSequence = numbered.map(record => record.volume.volumeId);
  const positions = new Map<string, number[]>();
  titleSequence.forEach((title, index) => { if (title.length >= 2) { const list = positions.get(title); if (list) list.push(index); else positions.set(title, [index]); } });
  let repeatedRun = 0;
  for (const indexes of positions.values()) {
    for (let a = 0; a < indexes.length; a += 1) for (let b = a + 1; b < indexes.length; b += 1) {
      const left = indexes[a]!, right = indexes[b]!;
      if (volumeSequence[left] === volumeSequence[right]) continue;
      let run = 0;
      while (run < 12 && left + run < titleSequence.length && right + run < titleSequence.length && titleSequence[left + run] === titleSequence[right + run] && volumeSequence[left + run] !== volumeSequence[right + run]) run += 1;
      if (run > repeatedRun) repeatedRun = run;
    }
  }
  if (repeatedRun >= 5) {
    summary.mixedEditionSuspected = true;
    warnings.push(`cross_volume_title_run:${repeatedRun}`);
  }
  const sequence = sequenceReport(acceptedBeforeSort);
  summary.acceptedRecords = acceptedBeforeSort.length;
  summary.quarantinedRecords = quarantined.length;
  return { records, accepted: acceptedBeforeSort, quarantined, conflictGroups, sequence, summary, warnings };
}

function partKey(title: string): string {
  const match = title.match(/[（(]\s*([一二三四五六七八九十百0-9]+|[上中下])\s*[)）]\s*[!！。.…]*$/u);
  return match ? match[1]! : '';
}

/** Map accepted identity records to the existing catalog entry shape. */
export function acceptedEntry(record: ResolvedCatalogRecord, ordinal: number, keepChapterNumber: boolean): { number: number; title: string; url: string; chapterNumber?: number; volumeId?: string; identityStatus?: 'CONFIRMED'|'PROVISIONAL'; sectionType?: 'chapter'|'prologue'|'extra'|'unknown' } {
  return {
    number: keepChapterNumber && record.chapter.number !== undefined ? record.chapter.number : ordinal,
    title: record.rawTitle.slice(0, 160),
    url: record.canonicalUrl,
    ...(record.chapter.number !== undefined ? { chapterNumber: record.chapter.number } : {}),
    ...(record.volume.volumeId ? { volumeId: record.volume.volumeId } : {}),
    identityStatus: record.status === 'CONFIRMED' ? 'CONFIRMED' : 'PROVISIONAL',
    sectionType: record.chapter.sectionType === 'chapter' ? 'chapter' : record.chapter.sectionType === 'prologue' ? 'prologue' : record.chapter.sectionType === 'extra' ? 'extra' : 'unknown',
  };
}
