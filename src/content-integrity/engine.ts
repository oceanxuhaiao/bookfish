/**
 * Deterministic content-integrity engine.
 *
 * This module discovers anomalies; it does not decide what they mean. Every
 * anomaly starts `unexplained` with only weak/structural evidence unless a
 * direct proof exists (identical body text, an explicit next-page marker).
 * Volume resets, chapter collection, split chapters and title variants stay
 * UNCERTAIN until validated adjudication or external evidence explains them.
 */
import { createHash } from 'node:crypto';
import { closeSync, openSync, readSync } from 'node:fs';
import { parseChapterLabel, parseVolumePrefix } from '../content-processing/catalog-identity.ts';
import { createChapterClassifier, englishChapterHeading } from '../chapter-heading.ts';
import { isAnnouncementTitle } from '../novel-text.ts';
import { CONTENT_INTEGRITY_RULES_VERSION, completeBookIsVerified, summarize, type AnomalyType, type AnomalySeverity, type AnomalyStatus, type CompleteBookStatus, type CompletenessEvidence, type CompletenessProof, type ContentDocument, type ContentEvidence, type ContentSource, type ContentUnit, type IntegrityAnomaly, type IntegrityCheckCoverage, type IntegrityCoverage, type IntegrityReport, type UnitSectionType } from './model.ts';

const HEADING_MAX_CHARS = 120;
const BODY_HASH_MIN_CHARS = 40;
const SNIPPET_CHARS = 200;
const MAX_GAP_NUMBERS = 5000;
/** Detail retention limit; scanning and statistics are never stopped by this. */
const MAX_UNITS = 6000;
const MAX_GAP_ANOMALIES = 20;
const MAX_CONTEXT_UNITS = 6;

const PAGE_MARKER = /本章未完|点击下一页|點擊下一頁|请点击下一页|翻頁繼續|翻页继续|第\s*[（(]?\s*\d+\s*[/／]\s*\d+\s*[)）]?\s*页/u;
const AD_LINE = /(www\.|http:\/\/|https:\/\/|最新章节|请记住本站|手机版阅读网址|一秒记住|加入书签|免费阅读|笔趣阁|无弹窗)/iu;
const ENDING_PUNCT = /[。！？…”』」】)\]!?."'~～）]$/u;

export interface TextScanOptions {
  source: ContentSource;
  document: ContentDocument;
  wanted?: { title?: string; author?: string };
  declared?: { title?: string; author?: string };
  catalog?: CatalogCoverageFacts;
  /** Optional external segment comparison metrics (no body text). */
  external?: ExternalCheck;
  /** Caller-proven catalog/version fingerprint stability; absence stays unproven. */
  versionConsistent?: boolean;
}

/**
 * R1.3.1: not every comparison is independent evidence. A same-source catalog
 * tail re-read can prove the snapshot was stable; only a genuinely independent
 * source may satisfy the whole-book external cross-check. Caller-supplied
 * metrics are recorded as evidence but can never prove completeness.
 */
export type ExternalEvidenceKind = 'INDEPENDENT_SECOND_SOURCE' | 'SOURCE_TAIL_RECHECKED' | 'CALLER_SUPPLIED';

export interface ExternalCheck {
  segments: number;
  comparedChapters: number;
  /** Chapters whose length is close; never call this body matching. */
  lengthSimilar: number;
  exactHashMatched: number;
  normalizedHashMatched: number;
  titleMatched: number;
  numberMatched: number;
  tailMatched: boolean;
  missingAbsentInSource?: number[];
  headingOnlyInSource?: number[];
  /** Provenance of this comparison; required for a production whole-book claim. */
  source?: string;
  collectedAt?: string;
  /** How the independent evidence was obtained. */
  comparison?: 'second_source' | 'catalog_tail' | 'segmented' | 'caller';
  /** Independent / same-source / caller classification; only INDEPENDENT may prove a whole book. */
  evidenceKind?: ExternalEvidenceKind;
  /** SHA-256 of the compared catalog/segment fingerprint when available. */
  hash?: string;
  /** Traceable independent source address/domain; required for a whole-book claim. */
  sourceUrl?: string;
  sourceHost?: string;
  /** Bounded chapter-level provenance keyed to catalog entries. */
  evidenceChapters?: Array<{ catalogEntryId?: string; ordinal?: number; chapterNumber?: number; volumeId?: string; title?: string; textHash?: string; chars?: number }>;
  /** A re-read catalog fingerprint matched the finalized batch. */
  catalogFingerprintMatched?: boolean;
  /** The source-declared total matched the verified chapter count. */
  declaredTotalMatched?: boolean;
}

export interface CatalogCoverageFacts {
  present: boolean;
  partial: boolean;
  ambiguous: boolean;
  mixedEdition: boolean;
  missingNumbers: number;
  orderRegressions: number;
  startUnknown: number;
  conflicts: number;
  quarantined: number;
  declaredChapters?: number;
  entries: number;
  /** Every verified catalog entry, with a stable id for one-to-one body mapping. */
  catalogEntries?: Array<{ id: string; chapterNumber?: number; volumeId?: string; title?: string; sectionType?: string; identityStatus?: string }>;
  /** Body evidence keyed to exactly one catalog entry. */
  bodySamples?: Array<{ catalogEntryId?: string; ordinal?: number; chapterNumber?: number; volumeId?: string; textHash?: string; chars?: number }>;
}

interface UnitAccumulator {
  sourceOrdinal: number;
  rawTitle: string;
  number?: number;
  unit?: string;
  volumeId?: string;
  volumeResolution?: 'EXPLICIT' | 'INFERRED' | 'UNRESOLVED';
  volumeOrigin?: 'heading' | 'inline';
  sectionType: UnitSectionType;
  identityStatus: ContentUnit['identityStatus'];
  bodyStart: number;
  hash: ReturnType<typeof createHash>;
  normalizedHash: ReturnType<typeof createHash>;
  chars: number;
  firstLine: string;
  tail: string;
  pageMarker: boolean;
  adLines: number;
  headingMismatch?: string;
  bodyEnd: number;
}

export interface UnitSnippet { firstLine: string; tail: string; pageMarker: boolean; adLines: number }

export interface ScanOutcome {
  units: ContentUnit[];
  snippets: Map<string, UnitSnippet>;
  headingSeen: boolean;
  adLines: number;
  /** UTF-16 code units consumed by the scanner; the offset unit of every unit. */
  offsetChars: number;
  scanComplete: boolean;
  readableText: boolean;
}

function sectionFor(parsed: ReturnType<typeof parseChapterLabel>): UnitSectionType {
  if (parsed.ambiguous) return 'unknown';
  if (parsed.sectionType === 'announcement_suspect' || parsed.sectionType === 'announcement') return 'announcement';
  if (parsed.sectionType === 'prologue' || parsed.sectionType === 'extra') return parsed.sectionType;
  if (parsed.number !== undefined) return 'chapter';
  return 'unknown';
}

class TextScanner {
  private current: UnitAccumulator | undefined;
  /** Absolute UTF-16 offset of the first character not yet consumed. */
  private offset = 0;
  /** Incomplete line carried over from the previous chunk. */
  private pending = '';
  private pendingStart = 0;
  private ordinal = 0;
  private pendingVolume: { id: string; origin: 'heading' | 'inline' } | undefined;
  private sawHeading = false;
  private totalAdLines = 0;
  private readableText = false;
  private readonly units: ContentUnit[] = [];
  private readonly snippets = new Map<string, UnitSnippet>();
  /** Same stateful rules as the Library parser: TOC skipping and English headings. */
  private readonly classifier = createChapterClassifier();

  push(text: string): void {
    if (!text) return;
    this.readableText ||= /[\p{L}\p{N}]/u.test(text);
    const data = this.pending ? this.pending + text : text;
    const base = this.pendingStart;
    let start = 0;
    for (;;) {
      const newline = data.indexOf('\n', start);
      if (newline < 0) break;
      const raw = data.slice(start, newline);
      const lineStart = base + start;
      const lineEnd = base + newline;
      this.line(raw, lineStart, lineEnd, lineEnd + 1);
      start = newline + 1;
    }
    this.pending = data.slice(start);
    this.pendingStart = base + start;
    this.offset = base + data.length;
  }

  finish(): ScanOutcome {
    if (this.pending) {
      const end = this.offset;
      this.line(this.pending, this.pendingStart, end, end);
      this.pending = '';
    }
    this.closeUnit(this.offset);
    return { units: this.units, snippets: this.snippets, headingSeen: this.sawHeading, adLines: this.totalAdLines, offsetChars: this.offset, scanComplete: true, readableText: this.readableText };
  }

  private line(raw: string, lineStart: number, lineEnd: number, nextOffset: number): void {
    const line = raw.replace(/\r$/u, '').replace(/\u00a0/gu, ' ').trim();
    const indented = /^[ \t]/u.test(raw);
    if (!line) {
      // Blank runs drive the classifier's TOC state; skipping them would make
      // the integrity parser count the table of contents as chapters.
      this.classifier('', indented);
      return;
    }
    const label = this.classifier(line, indented);
    const detected = label && label.length <= HEADING_MAX_CHARS ? detectHeading(label) : detectHeading(line);
    // The classifier owns TOC/body decisions. When it rejects a line, only a
    // non-story announcement heading may still become a unit; otherwise a TOC
    // entry would be counted as a second chapter.
    const heading = detected && (label || (detected.kind === 'chapter' && detected.sectionType === 'announcement')) ? detected : undefined;
    if (heading) {
      this.sawHeading = true;
      if (heading.kind === 'chapter' && this.current && this.current.sectionType === 'chapter' && heading.sectionType === 'chapter') {
        // Exported TXT often repeats the heading before the body (Arabic + Chinese,
        // sometimes with a source-side numbering slip). An inner non-Arabic heading
        // is a duplicate label even when it appears after some body, so it must not
        // cut the chapter in two. Two *Arabic* headings remain separate chapters.
        const currentArabic = /^\s*第\s*[0-9０-９]+\s*[章回]/u.test(this.current.rawTitle);
        const nextArabic = /^\s*第\s*[0-9０-９]+\s*[章回]/u.test(line);
        const sameNumber = this.current.number === heading.number;
        const mergeInner = currentArabic && !nextArabic;
        const mergeAtStart = this.current.chars === 0 && sameNumber;
        if (mergeInner || mergeAtStart) {
          if (this.current.number !== undefined && heading.number !== undefined && this.current.number !== heading.number) {
            this.current.headingMismatch = `${this.current.number}->${heading.number}`;
          }
          if (mergeAtStart) {
            this.current.bodyStart = nextOffset;
            this.current.bodyEnd = nextOffset;
          }
          return;
        }
      }
      // The previous unit ends where its last body line ended, never at an
      // arbitrary chunk boundary.
      this.closeUnit(lineStart);
      if (heading.kind === 'volume') { this.pendingVolume = { id: `volume:${heading.label}`, origin: 'heading' }; return; }
      this.ordinal += 1;
      const identityStatus: ContentUnit['identityStatus'] = heading.number !== undefined ? 'CONFIRMED' : heading.sectionType === 'unknown' ? 'PROVISIONAL' : 'CONFIRMED';
      this.current = {
        sourceOrdinal: this.ordinal,
        rawTitle: line,
        ...(heading.number !== undefined ? { number: heading.number } : {}),
        ...(heading.unit ? { unit: heading.unit } : {}),
        ...(heading.volumeId ? { volumeId: heading.volumeId } : this.pendingVolume ? { volumeId: this.pendingVolume.id } : {}),
        ...(heading.volumeId ? { volumeOrigin: 'inline' as const } : this.pendingVolume ? { volumeOrigin: this.pendingVolume.origin } : {}),
        ...(heading.volumeId || this.pendingVolume ? { volumeResolution: 'EXPLICIT' as const } : {}),
        sectionType: heading.sectionType,
        identityStatus,
        bodyStart: nextOffset,
        bodyEnd: nextOffset,
        hash: createHash('sha256'),
        normalizedHash: createHash('sha256'),
        chars: 0,
        firstLine: '',
        tail: '',
        pageMarker: false,
        adLines: 0,
      };
      return;
    }
    if (!this.current) return;
    const body = raw.replace(/\r$/u, '').replace(/\u00a0/gu, ' ');
    if (PAGE_MARKER.test(body)) this.current.pageMarker = true;
    if (AD_LINE.test(body)) { this.current.adLines += 1; this.totalAdLines += 1; }
    if (body) {
      this.current.hash.update(body);
      this.current.normalizedHash.update(normalizeBodyForHash(body));
      this.current.chars += [...body].length;
      this.current.bodyEnd = lineEnd;
      if (!this.current.firstLine && body.trim()) this.current.firstLine = body.trim().slice(0, SNIPPET_CHARS);
      this.current.tail = (this.current.tail + body).slice(-SNIPPET_CHARS);
    }
  }

  private closeUnit(endOffset: number): void {
    if (!this.current) return;
    const acc = this.current;
    this.current = undefined;
    const end = Math.max(acc.bodyStart, acc.bodyEnd, endOffset);
    const unit: ContentUnit = {
      id: `u${acc.sourceOrdinal}`,
      sourceOrdinal: acc.sourceOrdinal,
      rawTitle: acc.rawTitle.slice(0, 200),
      ...(acc.number !== undefined ? { chapterNumber: acc.number } : {}),
      ...(acc.unit ? { unit: acc.unit } : {}),
      ...(acc.volumeId ? { volumeId: acc.volumeId } : {}),
      ...(acc.volumeOrigin ? { volumeOrigin: acc.volumeOrigin } : {}),
      ...(acc.volumeResolution ? { volumeResolution: acc.volumeResolution } : {}),
      sectionType: acc.sectionType,
      identityStatus: acc.identityStatus,
      startOffset: acc.bodyStart,
      endOffset: end,
      chars: acc.chars,
      ...(acc.chars >= BODY_HASH_MIN_CHARS ? { textHash: acc.hash.digest('hex'), normalizedHash: acc.normalizedHash.digest('hex') } : {}),
      ...(acc.headingMismatch ? { warnings: [`inner_heading_number:${acc.headingMismatch}`] } : {}),
    };
    this.units.push(unit);
    this.snippets.set(unit.id, { firstLine: acc.firstLine, tail: acc.tail.trim(), pageMarker: acc.pageMarker, adLines: acc.adLines });
  }
}

function detectHeading(line: string): { kind: 'chapter'; number?: number; unit?: string; volumeId?: string; sectionType: UnitSectionType } | { kind: 'volume'; label: string } | undefined {
  const english = englishChapterHeading(line);
  if (english) {
    if (english.kind === 'volume') return { kind: 'volume', label: english.label };
    return { kind: 'chapter', sectionType: english.sectionType, ...(english.number !== undefined ? { number: english.number } : {}) };
  }
  const parsed = parseChapterLabel(line, { units: ['章', '回', '节', '篇'], multiple: 'same', fallback: 'boundary', numeric: 'strict' });
  const marker = parsed.markers[0];
  const prefix = parseVolumePrefix(line);
  const volumeMarkerAtStart = /^\s*第\s*[0-9０-９零〇一二三四五六七八九十百千万两]+\s*[卷部篇季]/u.test(line);
  const prefixText = marker ? line.slice(0, marker.index).trim() : '';
  const namedPrefixOk = prefix.named && prefixText.length > 0 && prefixText.length <= 20 && !/[，。！？、；：“”‘’（）()「」『』]/u.test(prefixText);
  const atStart = Boolean(marker) && prefixText === '';
  if (parsed.markers.length && (atStart || volumeMarkerAtStart || namedPrefixOk)) {
    const volumeId = prefix.number !== undefined && volumeMarkerAtStart ? `volume-${prefix.number}` : prefix.name && namedPrefixOk ? `volume-name:${prefix.name}` : undefined;
    return {
      kind: 'chapter',
      ...(parsed.number !== undefined ? { number: parsed.number } : {}),
      ...(parsed.unit ? { unit: parsed.unit } : {}),
      ...(volumeId ? { volumeId } : {}),
      sectionType: sectionFor(parsed),
    };
  }
  const volumeOnly = /^\s*(?:第\s*[0-9０-９零〇一二三四五六七八九十百千万两]+\s*[卷部篇季]|[上中下]部)(?:\s+[^第]{0,40})?\s*$/u.exec(line);
  if (volumeOnly) return { kind: 'volume', label: volumeOnly[0].trim() };
  if (/^(?:楔子|序章|序言|引子|前言|番外|外传|后记|尾声|终章|大结局|完本感言)/u.test(line) && line.length <= 60 && /[一-鿿]/u.test(line)) {
    return { kind: 'chapter', sectionType: 'extra' };
  }
  if (line.length <= 20 && /[一-鿿]/u.test(line) && /^(?:请假|停更|断更|无更|更新|公告|通知|感言|上架|新书|完本|感谢|抱歉|ps|说明|番外说明|卷终|卷尾|结卷)/iu.test(line)) return { kind: 'chapter', sectionType: 'announcement' };
  return undefined;
}

class AnomalyBuilder {
  readonly anomalies: IntegrityAnomaly[] = [];
  readonly evidence: ContentEvidence[] = [];
  private evidenceSeq = 0;
  add(type: AnomalyType, severity: AnomalySeverity, detail: string, unitIds: string[], evidence: Array<{ type: ContentEvidence['type']; value: string; unitId?: string; strength: ContentEvidence['strength']; hash?: string }>, clusterKey: string, needsAdjudication: boolean, status: AnomalyStatus = 'unexplained'): IntegrityAnomaly {
    const evidenceIds = evidence.map(item => {
      this.evidenceSeq += 1;
      const id = `ev${this.evidenceSeq}`;
      this.evidence.push({ id, type: item.type, strength: item.strength, value: item.value.slice(0, 240), ...(item.unitId ? { unitId: item.unitId } : {}), ...(item.hash ? { hash: item.hash } : {}) });
      return id;
    });
    const anomaly: IntegrityAnomaly = { id: `an${this.anomalies.length + 1}`, type, severity, unitIds, evidenceIds, detail: detail.slice(0, 400), status, needsAdjudication, clusterKey };
    this.anomalies.push(anomaly);
    return anomaly;
  }
}

/** The one normalization used for cross-version body comparison. */
export function normalizeBodyForHash(text: string): string {
  return text.normalize('NFKC').replace(/\s+/gu, '').replace(/[\p{P}\p{S}]/gu, '');
}

export function normalizeHeading(title: string): string {
  return title.replace(/\s+/gu, '').replace(/[_—·,，。.、:：;；!！?？'"“”‘’()（）\[\]【】]/gu, '').toLowerCase();
}

function detectUnitAnomalies(units: readonly ContentUnit[], snippets: Map<string, UnitSnippet>, builder: AnomalyBuilder): void {
  const indexById = new Map(units.map((unit, index) => [unit.id, index]));
  const contextOf = (ids: readonly string[]): string[] => {
    const indexes = ids.map(id => indexById.get(id)).filter((index): index is number => index !== undefined).sort((a, b) => a - b);
    if (!indexes.length) return [];
    const picked: string[] = [];
    for (const index of indexes) {
      for (const at of [index - 1, index, index + 1]) {
        if (at >= 0 && at < units.length && !picked.includes(units[at]!.id)) picked.push(units[at]!.id);
      }
    }
    return picked.slice(0, MAX_CONTEXT_UNITS);
  };
  const withContext = (anomaly: IntegrityAnomaly, ids: readonly string[], extra: string[] = []): IntegrityAnomaly => {
    anomaly.contextWindowIds = [...new Set([...contextOf(ids), ...extra])].slice(0, MAX_CONTEXT_UNITS);
    return anomaly;
  };
  const rawVolume = new Map<string, ContentUnit[]>();
  for (const unit of units) {
    const key = unit.volumeId ?? '__unresolved';
    const list = rawVolume.get(key);
    if (list) list.push(unit); else rawVolume.set(key, [unit]);
  }
  // A stray inline volume marker (1-4 chapters) is not a sequence boundary; fold it
  // into the unresolved sequence so its numbers still participate in order checks.
  const byVolume = new Map<string, ContentUnit[]>();
  for (const [key, list] of rawVolume) {
    const numberedCount = list.filter(unit => unit.chapterNumber !== undefined && unit.sectionType !== 'announcement').length;
    const inlineOnly = list.every(unit => !unit.volumeId || unit.volumeOrigin === 'inline');
    const target = key !== '__unresolved' && numberedCount < 5 && inlineOnly ? '__unresolved' : key;
    const merged = byVolume.get(target);
    if (merged) merged.push(...list); else byVolume.set(target, [...list]);
  }
  const bodyByHash = new Map<string, ContentUnit[]>();
  for (const unit of units) {
    if (!unit.textHash || unit.sectionType === 'announcement') continue;
    const list = bodyByHash.get(unit.textHash);
    if (list) list.push(unit); else bodyByHash.set(unit.textHash, [unit]);
  }
  for (const [hash, list] of bodyByHash) {
    if (list.length < 2) continue;
    builder.add('duplicate_body', 'confirmed', `章节正文完全相同（${list.length} 处）`, list.map(unit => unit.id),
      list.map(unit => ({ type: 'body_hash' as const, value: unit.rawTitle ?? unit.id, unitId: unit.id, strength: 'direct' as const, hash })),
      `duplicate_body:${hash.slice(0, 12)}`, false);
  }
  for (const [volumeId, list] of byVolume) {
    const numbered = list.filter(unit => unit.chapterNumber !== undefined && unit.sectionType !== 'announcement');
    const seen = new Map<string, ContentUnit>();
    for (const unit of numbered) {
      const key = `${unit.chapterNumber}#${unit.unit ?? ''}`;
      const prior = seen.get(key);
      if (!prior) { seen.set(key, unit); continue; }
      const sameBody = Boolean(prior.textHash && unit.textHash && prior.textHash === unit.textHash);
      const duplicate = builder.add('duplicate_chapter_number', sameBody ? 'confirmed' : 'suspected', `第${unit.chapterNumber}章在同一卷出现多次`, [prior.id, unit.id],
        [{ type: 'title', value: prior.rawTitle ?? prior.id, unitId: prior.id, strength: 'structural' }, { type: 'title', value: unit.rawTitle ?? unit.id, unitId: unit.id, strength: 'structural' }],
        `duplicate_number:${volumeId}:${unit.chapterNumber}`, !sameBody);
      withContext(duplicate, [prior.id, unit.id]);
    }
    // Announcement entries do not create gaps: their number still occupies the
    // sequence, but they never count as chapter bodies or duplicate chapters.
    const present = new Set(list.filter(unit => unit.chapterNumber !== undefined).map(unit => unit.chapterNumber!));
    const sorted = [...present].sort((a, b) => a - b);
    if (sorted.length >= 2) {
      const gaps: number[] = [];
      for (let value = sorted[0]!; value <= sorted[sorted.length - 1]! && gaps.length < MAX_GAP_NUMBERS; value += 1) if (!present.has(value)) gaps.push(value);
      // Each gap run names the units immediately before and after it. A model can
      // then judge a merge/split from titles, lengths and snippets instead of a
      // bare number list. Runs are bounded; the full gap count stays in coverage.
      const runs: number[][] = [];
      for (const value of gaps) {
        const run = runs.at(-1);
        if (run && value === run[1]! + 1) run[1] = value; else runs.push([value, value]);
      }
      for (const [runStart, runEnd] of runs.slice(0, MAX_GAP_ANOMALIES)) {
        const prior = [...numbered].reverse().find(unit => unit.chapterNumber! < runStart);
        const next = numbered.find(unit => unit.chapterNumber! > runEnd);
        const ids = [prior?.id, next?.id].filter((id): id is string => Boolean(id));
        const gapNumbers: number[] = [];
        for (let value = runStart; value <= runEnd && gapNumbers.length < 40; value += 1) gapNumbers.push(value);
        const anomaly = builder.add('missing_chapter_number', 'suspected', `卷 ${volumeId} 缺少编号 ${runStart === runEnd ? runStart : `${runStart}-${runEnd}`}（共 ${runEnd - runStart + 1} 个）；前后章节已附上，不能仅凭编号跳号认定正文缺失`, ids,
          [
            { type: 'sequence', value: `missing=${gapNumbers.join(',')}${runEnd - runStart + 1 > gapNumbers.length ? '...' : ''}`, strength: 'structural' },
            ...(prior ? [{ type: 'title' as const, value: prior.rawTitle ?? prior.id, unitId: prior.id, strength: 'structural' as const }] : []),
            ...(next ? [{ type: 'title' as const, value: next.rawTitle ?? next.id, unitId: next.id, strength: 'structural' as const }] : []),
          ], `missing_numbers:${volumeId}:${runStart}`, true);
        anomaly.expectedGapNumbers = gapNumbers;
        withContext(anomaly, ids);
      }
      if (sorted[0] !== 1 && volumeId === '__unresolved' && list[0]?.sectionType !== 'prologue') {
        const startAnomaly = builder.add('start_unknown', 'suspected', `卷 ${volumeId} 从第 ${sorted[0]} 章开始，无法确认是否缺少开头`, [list[0]!.id],
          [{ type: 'sequence', value: `first=${sorted[0]}`, strength: 'structural' }], `start_unknown:${volumeId}`, true);
        withContext(startAnomaly, [list[0]!.id]);
      }
    }
    let previous: ContentUnit | undefined;
    for (const unit of numbered) {
      if (previous && unit.chapterNumber! < previous.chapterNumber!) {
        const regression = builder.add('order_regression', 'suspected', `第${unit.chapterNumber}章出现在第${previous.chapterNumber}章之后`, [previous.id, unit.id],
          [{ type: 'sequence', value: `${previous.chapterNumber}->${unit.chapterNumber}`, strength: 'structural' }, { type: 'title', value: unit.rawTitle ?? unit.id, unitId: unit.id, strength: 'structural' }],
          `order_regression:${volumeId}`, true);
        withContext(regression, [previous.id, unit.id]);
      }
      previous = unit;
    }
  }
  const titleByVolume = new Map<string, Map<string, ContentUnit>>();
  for (const unit of units) {
    if (!unit.rawTitle || unit.sectionType !== 'chapter') continue;
    const key = unit.volumeId ?? '__unresolved';
    const map = titleByVolume.get(key) ?? new Map<string, ContentUnit>();
    const title = normalizeHeading(unit.rawTitle);
    if (!title) continue;
    const prior = map.get(title);
    if (prior && prior.textHash !== unit.textHash) {
      const duplicateTitle = builder.add('duplicate_chapter_title', 'suspected', `同一卷重复标题：${unit.rawTitle.slice(0, 80)}`, [prior.id, unit.id],
        [{ type: 'title', value: prior.rawTitle ?? prior.id, unitId: prior.id, strength: 'structural' }, { type: 'title', value: unit.rawTitle, unitId: unit.id, strength: 'structural' }],
        `duplicate_title:${key}`, true);
      withContext(duplicateTitle, [prior.id, unit.id]);
    } else map.set(title, unit);
    titleByVolume.set(key, map);
  }
  const emptyUnits = units.filter(unit => unit.sectionType === 'chapter' && (unit.chars ?? 0) === 0);
  for (const unit of emptyUnits.slice(0, 20)) withContext(builder.add('empty_body', 'suspected', `章节没有正文：${unit.rawTitle ?? unit.id}`, [unit.id], [{ type: 'offset', value: `${unit.startOffset}-${unit.endOffset}`, unitId: unit.id, strength: 'structural' }], 'empty_body', false), [unit.id]);
  const shortUnits = units.filter(unit => unit.sectionType === 'chapter' && (unit.chars ?? 0) > 0 && (unit.chars ?? 0) < 200);
  for (const unit of shortUnits.slice(0, 20)) builder.add('short_chapter', 'warning', `章节较短（${unit.chars} 字）：${unit.rawTitle ?? unit.id}`, [unit.id], [{ type: 'offset', value: String(unit.chars), unitId: unit.id, strength: 'weak' }], 'short_chapter', false);
  let announcements = 0;
  for (const unit of units) {
    if (unit.sectionType !== 'announcement') continue;
    announcements += 1;
    if (announcements <= 20) builder.add('announcement', 'info', `非正文条目：${unit.rawTitle ?? unit.id}`, [unit.id], [{ type: 'title', value: unit.rawTitle ?? unit.id, unitId: unit.id, strength: 'weak' }], 'announcement', false);
  }
  if (announcements > 20) builder.add('announcement', 'info', `目录共含 ${announcements} 个非正文条目`, [], [], 'announcement_summary', false);
  const last = units.at(-1);
  if (last) {
    const snippet = snippets.get(last.id);
    const lastChar = [...(snippet?.tail ?? '')].at(-1) ?? '';
    if (snippet?.pageMarker) withContext(builder.add('page_marker', 'confirmed', '末尾章节包含下一页标记，后续页面未取得', [last.id], [{ type: 'snippet', value: snippet.tail.slice(-120), unitId: last.id, strength: 'direct' }], `page_marker:${last.id}`, false), [last.id]);
    else if ((last.chars ?? 0) > 80 && lastChar && !ENDING_PUNCT.test(lastChar)) withContext(builder.add('truncated_tail', 'suspected', '文件末尾像被截断：最后一章没有结束标点', [last.id], [{ type: 'snippet', value: snippet?.tail.slice(-120) ?? '', unitId: last.id, strength: 'structural' }], `truncated_tail:${last.id}`, true), [last.id]);
  }
  const adLines = [...snippets.values()].reduce((sum, item) => sum + item.adLines, 0);
  if (adLines) builder.add('advertisement', 'warning', `正文区域出现 ${adLines} 行疑似站点广告/导航`, [], [{ type: 'quality', value: `ad_lines=${adLines}`, strength: 'weak' }], 'advertisement', false);
  if (!units.length) builder.add('no_chapter_headings', 'warning', '未识别到章节标题；按连续正文保留', [], [{ type: 'quality', value: 'no_headings', strength: 'weak' }], 'no_headings', false);
  const unparsed = units.filter(unit => unit.chapterNumber === undefined && unit.sectionType === 'unknown');
  for (const unit of unparsed.slice(0, 20)) withContext(builder.add('unparseable_heading', 'suspected', `章节标题无法确认编号：${unit.rawTitle ?? unit.id}`, [unit.id], [{ type: 'title', value: unit.rawTitle ?? unit.id, unitId: unit.id, strength: 'weak' }], 'unparseable_heading', true), [unit.id]);
  const mismatches = units.filter(unit => unit.warnings?.some(warning => warning.startsWith('inner_heading_number:')));
  for (const unit of mismatches.slice(0, 20)) withContext(builder.add('heading_number_mismatch', 'warning', `同一章节出现两个不同编号：${unit.warnings!.find(warning => warning.startsWith('inner_heading_number:'))!.slice('inner_heading_number:'.length)}`, [unit.id], [{ type: 'title', value: unit.rawTitle ?? unit.id, unitId: unit.id, strength: 'structural' }], 'heading_number_mismatch', false), [unit.id]);
  const volumes = new Set(units.map(unit => unit.volumeId).filter(Boolean));
  if (volumes.size > 1) builder.add('volume_reset', 'info', `识别到 ${volumes.size} 个卷结构；卷内编号重置属于正常结构`, [], [{ type: 'sequence', value: String(volumes.size), strength: 'structural' }], 'volume_reset', false);
}

export interface DirectScanResult { report: IntegrityReport; snippets: Map<string, UnitSnippet> }

export function scanDirectText(text: string, options: TextScanOptions): DirectScanResult {
  const scanner = new TextScanner();
  scanner.push(text);
  const scan = scanner.finish();
  return { report: finalizeDirect(scan, options), snippets: scan.snippets };
}

export function analyzeDirectText(text: string, options: TextScanOptions): IntegrityReport {
  return scanDirectText(text, options).report;
}

export function scanDirectFile(file: string, options: TextScanOptions, chunkBytes = 64 * 1024): DirectScanResult {
  const scanner = new TextScanner();
  const fd = openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(chunkBytes);
    const decoder = new TextDecoder('utf-8');
    let n: number;
    while ((n = readSync(fd, buffer, 0, buffer.length, null))) scanner.push(decoder.decode(buffer.subarray(0, n), { stream: true }));
    const tail = decoder.decode();
    if (tail) scanner.push(tail);
  } finally { closeSync(fd); }
  const scan = scanner.finish();
  return { report: finalizeDirect(scan, options), snippets: scan.snippets };
}

export function analyzeDirectFile(file: string, options: TextScanOptions, chunkBytes = 64 * 1024): IntegrityReport {
  return scanDirectFile(file, options, chunkBytes).report;
}

function finalizeDirect(scan: ScanOutcome, options: TextScanOptions): IntegrityReport {
  // The scanner, rather than caller metadata, establishes whether text exists.
  options = { ...options, document: { ...options.document, decodedChars: scan.offsetChars } };
  const builder = new AnomalyBuilder();
  detectUnitAnomalies(scan.units, scan.snippets, builder);
  if (options.document.truncatedTail) builder.add('truncated_tail', 'confirmed', '原始文件末尾存在未完成编码字符，已保留原件及修复证据', [], [{type:'quality',strength:'direct',value:'decoder:truncated_tail'}], 'decoder:truncated_tail', false);
  if ((options.document.replacementChars ?? 0) > 0) builder.add('encoding_damage', 'warning', `解码发现 ${options.document.replacementChars} 个替换字符，正文保留并记录编码损伤`, [], [{type:'quality',strength:'direct',value:`replacement_chars=${options.document.replacementChars}`}], 'decoder:replacement_chars', false);
  if (options.catalog) detectCatalogAnomalies(options.catalog, builder);
  if (options.external) detectExternal(options.external, builder);
  if (options.wanted?.title && options.declared?.title) {
    const norm = (value: string) => value.replace(/\s+/gu, '').toLowerCase();
    if (!norm(options.declared.title).includes(norm(options.wanted.title)) && !norm(options.wanted.title).includes(norm(options.declared.title))) {
      builder.add('identity_mismatch', 'suspected', `来源声明《${options.declared.title.slice(0, 80)}》与目标《${options.wanted.title.slice(0, 80)}》不完全一致`, [], [{ type: 'identity', value: `${options.declared.title.slice(0, 80)} != ${options.wanted.title.slice(0, 80)}`, strength: 'weak' }], 'identity_mismatch', false);
    }
  }
  const coverage: IntegrityCoverage = {
    checks: coverageFacts(options, scan),
    missingEvidence: missingEvidenceFor(options),
    wholeWorkScanned: scan.scanComplete && options.catalog?.partial !== true,
    unitsScanned: scan.units.length,
    unitsRetained: Math.min(scan.units.length, MAX_UNITS),
    anomaliesDetected: builder.anomalies.length,
    anomaliesRetained: builder.anomalies.length,
    reportTruncated: scan.units.length > MAX_UNITS,
    scanComplete: scan.scanComplete,
  };
  coverage.checks.decodedText = coverage.checks.decodedText && scan.readableText;
  if (scan.units.length && scan.units.every(unit => (unit.chars ?? 0) === 0)) coverage.checks.decodedText = false;
  const report = buildReport(scan.units, builder, coverage, proofFacts(options), options);
  report.document = { ...report.document, offsetChars: scan.offsetChars, offsetUnit: 'utf16' };
  report.summary = summarize(report);
  return report;
}

export function analyzeUnits(units: readonly ContentUnit[], options: TextScanOptions): IntegrityReport {
  const builder = new AnomalyBuilder();
  detectUnitAnomalies(units, new Map(), builder);
  if (options.catalog) detectCatalogAnomalies(options.catalog, builder);
  if (options.external) detectExternal(options.external, builder);
  const checks: IntegrityCheckCoverage = { decodedText: true, chapterHeadings: units.length > 0, chapterNumbers: units.length > 0, chapterOrder: units.length > 0, bodyHashes: true, duplicateNumbers: units.length > 0, missingNumbers: units.length > 0, truncation: false, advertisements: false, identity: false, catalogSequence: options.catalog?.present === true, catalogBodies: true, externalSegments: false };
  const coverage: IntegrityCoverage = { checks, missingEvidence: missingEvidenceFor(options), wholeWorkScanned: units.length > 0, unitsScanned: units.length, unitsRetained: Math.min(units.length, MAX_UNITS), anomaliesDetected: builder.anomalies.length, anomaliesRetained: builder.anomalies.length, reportTruncated: units.length > MAX_UNITS, scanComplete: true };
  return buildReport([...units], builder, coverage, proofFacts(options), options);
}

/**
 * N4 closure: keep a unified record for a file the quality gate refused, without
 * reading or storing its body. The missing decoded text is what defines N4.
 */
export function analyzeUnusable(options: TextScanOptions, reason: string): IntegrityReport {
  const builder = new AnomalyBuilder();
  builder.add('unusable_source', 'info', `文件不能作为正常小说使用：${reason.slice(0, 200)}`, [], [{ type: 'quality', value: reason.slice(0, 160), strength: 'direct' }], 'unusable_source', false);
  const checks: IntegrityCheckCoverage = { decodedText: false, chapterHeadings: false, chapterNumbers: false, chapterOrder: false, bodyHashes: false, duplicateNumbers: false, missingNumbers: false, truncation: false, advertisements: false, identity: false, catalogSequence: false, catalogBodies: false, externalSegments: false };
  const coverage: IntegrityCoverage = { checks, missingEvidence: ['decoded_text'], wholeWorkScanned: true, unitsScanned: 0, unitsRetained: 0, anomaliesDetected: builder.anomalies.length, anomaliesRetained: builder.anomalies.length, reportTruncated: false, scanComplete: true };
  return buildReport([], builder, coverage, proofFacts(options), options);
}

export function analyzeCatalogOnly(options: TextScanOptions, facts: CatalogCoverageFacts, units: readonly ContentUnit[] = []): IntegrityReport {
  const builder = new AnomalyBuilder();
  detectCatalogAnomalies(facts, builder);
  const checks: IntegrityCheckCoverage = { decodedText: true, chapterHeadings: units.length > 0, chapterNumbers: units.length > 0, chapterOrder: units.length > 0, bodyHashes: false, duplicateNumbers: units.length > 0, missingNumbers: true, truncation: false, advertisements: false, identity: false, catalogSequence: true, catalogBodies: false, externalSegments: false };
  const coverage: IntegrityCoverage = { checks, missingEvidence: ['direct_txt_body', 'external_segment_comparison'], wholeWorkScanned: false, unitsScanned: units.length, unitsRetained: Math.min(units.length, MAX_UNITS), anomaliesDetected: builder.anomalies.length, anomaliesRetained: builder.anomalies.length, reportTruncated: units.length > MAX_UNITS, scanComplete: true };
  return buildReport([...units], builder, coverage, proofFacts({ ...options, catalog: facts }), options);
}

function buildReport(units: ContentUnit[], builder: AnomalyBuilder, coverage: IntegrityCoverage, proof: CompletenessProof, options: TextScanOptions): IntegrityReport {
  const state = decideState(builder.anomalies, coverage);
  proof.noUnexplainedConflicts = !builder.anomalies.some(item => item.severity === 'confirmed' || item.severity === 'suspected');
  // A confirmed or suspected content defect is not a verified whole book even
  // when every catalog/body/version/external condition happens to be present.
  if (!proof.noUnexplainedConflicts && proof.status === 'VERIFIED_COMPLETE') {
    proof.status = 'UNVERIFIED';
    proof.missingEvidence = [...(proof.missingEvidence ?? []), 'unexplained_conflicts'];
  }
  if (state === 'N3_CONFIRMED_PARTIAL') proof.status = 'CONFIRMED_INCOMPLETE';
  else if (state === 'N2_UNCERTAIN' && proof.status === 'VERIFIED_COMPLETE') proof.status = 'UNVERIFIED';
  const report: IntegrityReport = {
    id: `uci-${options.document.sha256.slice(0, 16)}-${units.length}`,
    version: 1,
    rulesVersion: CONTENT_INTEGRITY_RULES_VERSION,
    createdAt: options.source.fetchedAt ?? new Date().toISOString(),
    state,
    stateReasons: stateReasons(state, builder.anomalies),
    source: options.source,
    document: options.document,
    units,
    evidence: builder.evidence,
    anomalies: builder.anomalies,
    adjudications: [],
    coverage,
    reviewScope: { kind: !coverage.checks.decodedText ? 'unusable_source' : !coverage.checks.bodyHashes ? 'catalog_only' : options.document.offsetChars !== undefined || coverage.checks.truncation ? 'supplied_document' : 'chapter_bodies', contentSha256: options.document.sha256, scannedUnits: coverage.unitsScanned ?? units.length, scanComplete: coverage.scanComplete === true, wholeBookProven: proof.status === 'VERIFIED_COMPLETE' },
    completenessProof: proof,
    completeBook: completeBookIsVerified(proof.status),
    completeBookStatus: proof.status,
    tokenUsage: { model: null, calls: 0, inputTokens: 0, outputTokens: 0, tokensEstimated: false, budgetNormal: 10000, budgetHard: 30000, budgetExceeded: false, cacheHits: 0, clusters: 0, anomaliesConsidered: 0, anomaliesAdjudicated: 0 },
    summary: undefined as never,
  };
  report.summary = summarize(report);
  return report;
}

function decideState(anomalies: readonly IntegrityAnomaly[], coverage: IntegrityCoverage): IntegrityReport['state'] {
  if (!coverage.checks.decodedText) return 'N4_UNUSABLE';
  if (anomalies.some(item => item.severity === 'confirmed')) return 'N3_CONFIRMED_PARTIAL';
  if (anomalies.some(item => item.severity === 'suspected')) return 'N2_UNCERTAIN';
  if (anomalies.some(item => item.severity === 'warning' || item.severity === 'info')) return 'N1_WARNING';
  return 'N0_NORMAL';
}

function stateReasons(state: IntegrityReport['state'], anomalies: readonly IntegrityAnomaly[]): IntegrityReport['stateReasons'] {
  const base = state === 'N0_NORMAL' ? '未发现明显异常；这不等同于完整性已被证明' : state === 'N1_WARNING' ? '仅有轻微格式/结构提示，不影响正常阅读' : state === 'N2_UNCERTAIN' ? '存在无法定性的结构异常，保留待确认' : state === 'N3_CONFIRMED_PARTIAL' ? '存在直接证据确认的内容缺陷' : '文件无法作为正常小说使用';
  const reasons: IntegrityReport['stateReasons'] = [{ state, anomalyIds: [], note: base }];
  for (const severity of ['confirmed', 'suspected', 'warning', 'info'] as const) {
    const ids = anomalies.filter(item => item.severity === severity).map(item => item.id);
    if (ids.length) reasons.push({ state: severity === 'confirmed' ? 'N3_CONFIRMED_PARTIAL' : severity === 'suspected' ? 'N2_UNCERTAIN' : 'N1_WARNING', anomalyIds: ids.slice(0, 40), note: `${severity} 异常 ${ids.length} 条` });
  }
  return reasons;
}

function coverageFacts(options: TextScanOptions, scan: ScanOutcome): IntegrityCheckCoverage {
  return {
    decodedText: (options.document.decodedChars ?? 1) > 0,
    chapterHeadings: scan.headingSeen,
    chapterNumbers: scan.headingSeen,
    chapterOrder: scan.headingSeen,
    bodyHashes: true,
    duplicateNumbers: scan.headingSeen,
    missingNumbers: scan.headingSeen,
    truncation: true,
    advertisements: true,
    identity: Boolean(options.wanted?.title || options.declared?.title),
    catalogSequence: options.catalog?.present === true,
    catalogBodies: options.catalog?.present === true,
    externalSegments: options.external !== undefined,
  };
}

function missingEvidenceFor(options: TextScanOptions): string[] {
  const missing: string[] = [];
  if (!options.catalog?.present) missing.push('no_catalog');
  if (!options.wanted?.title) missing.push('no_wanted_identity');
  if (!options.external) missing.push('no_external_segment_comparison');
  return missing;
}

/**
 * Only a recorded independent second source can satisfy the external
 * cross-check. Same-source catalog tail re-reads and caller-supplied metrics
 * are evidence, but they are deliberately not proof of whole-book completeness.
 */
export function externalEvidenceIsIndependent(external: ExternalCheck | undefined, primarySourceId: string): boolean {
  return Boolean(external
    && external.evidenceKind === 'INDEPENDENT_SECOND_SOURCE'
    && typeof external.source === 'string' && external.source.trim().length > 0
    && external.source !== 'caller_supplied_evidence'
    && external.source !== primarySourceId);
}

function hostOf(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try { return new URL(value).hostname.toLowerCase(); } catch { return undefined; }
}

function proofFacts(options: TextScanOptions): CompletenessProof {
  const catalog = options.catalog;
  const entries = catalog?.catalogEntries ?? [];
  // Announcements and provisional identities never count as verified chapters.
  const validEntries = entries.filter(entry => entry.id && entry.sectionType !== 'announcement' && entry.identityStatus !== 'PROVISIONAL');
  const entryIds = new Set(validEntries.map(entry => entry.id));
  const samples = catalog?.bodySamples ?? [];
  const sampleIds = samples.map(sample => sample.catalogEntryId);
  // One body hash per catalog entry, no duplicate coverage, no empty bodies.
  // A count alone is not proof: ids must form an exact bijection.
  const bodyCoverageVerified = Boolean(catalog?.present && validEntries.length > 0 && catalog.entries === entries.length
    && entryIds.size === validEntries.length
    && samples.length === validEntries.length
    && samples.every(sample => typeof sample.catalogEntryId === 'string' && entryIds.has(sample.catalogEntryId)
      && typeof sample.textHash === 'string' && sample.textHash.length > 0 && (sample.chars ?? 0) > 0)
    && new Set(sampleIds).size === samples.length);
  const external = options.external;
  const evidence = external?.evidenceChapters ?? [];
  const evidenceIds = evidence.map(row => row.catalogEntryId);
  const evidenceUnique = evidenceIds.every(id => typeof id === 'string' && id.length > 0) && new Set(evidenceIds).size === evidence.length;
  const primaryHashes = new Map(samples.map(sample => [sample.catalogEntryId, sample.textHash]));
  const evidenceCovers = Boolean(validEntries.length > 0 && evidence.length === validEntries.length && evidenceUnique
    && evidence.every(row => typeof row.catalogEntryId === 'string' && entryIds.has(row.catalogEntryId)
      && typeof row.textHash === 'string' && row.textHash.length > 0 && primaryHashes.get(row.catalogEntryId) === row.textHash)
    && validEntries.every(entry => evidenceIds.includes(entry.id)));
  const independentExternal = externalEvidenceIsIndependent(external, options.source.id);
  const primaryHost = hostOf(options.source.sourceUrl ?? options.source.finalUrl);
  const externalHost = external?.sourceHost?.toLowerCase() ?? hostOf(external?.sourceUrl);
  // A different label is not a different source. Both hosts must be traceable
  // and distinct; otherwise completeness stays unverified.
  const sourceIndependent = Boolean(independentExternal && primaryHost && externalHost && primaryHost !== externalHost
    && (external?.sourceUrl || external?.sourceHost));
  const comparedMatches = Boolean(external && external.comparedChapters === evidence.length);
  const externalHashRatio = external && evidence.length ? external.normalizedHashMatched / evidence.length : 0;
  const catalogFingerprintVerified = external?.catalogFingerprintMatched === true;
  const declaredTotalVerified = catalog?.declaredChapters !== undefined
    ? catalog.declaredChapters === catalog.entries
    : external?.declaredTotalMatched === true;
  const externalCoverageVerified = Boolean(sourceIndependent && external && evidenceCovers && comparedMatches
    && externalHashRatio >= 0.9 && external.tailMatched && catalogFingerprintVerified
    && external.declaredTotalMatched === true && typeof external.hash === 'string' && external.hash.length > 0);
  const externalCrossCheck = externalCoverageVerified;
  const catalogVerified = Boolean(catalog && catalog.present && !catalog.partial && !catalog.ambiguous && !catalog.mixedEdition
    && catalog.missingNumbers === 0 && catalog.orderRegressions === 0 && catalog.startUnknown === 0
    && catalog.conflicts === 0 && catalog.quarantined === 0
    && (catalog.declaredChapters === undefined || catalog.declaredChapters === catalog.entries));
  // A caller boolean alone is not version evidence; it must be tied to the
  // independent catalog fingerprint and comparison hash.
  const versionConsistent = Boolean(options.versionConsistent === true && catalogFingerprintVerified && external?.hash);
  const sourceDeclaredComplete = catalog?.declaredChapters !== undefined;
  const confirmedIncomplete = Boolean(catalog && (catalog.partial
    || (catalog.declaredChapters !== undefined && catalog.entries < catalog.declaredChapters)));
  const status: CompleteBookStatus = catalogVerified && bodyCoverageVerified && versionConsistent && externalCoverageVerified
    && declaredTotalVerified && catalogFingerprintVerified
    ? 'VERIFIED_COMPLETE'
    : confirmedIncomplete ? 'CONFIRMED_INCOMPLETE' : 'UNVERIFIED';
  const evidenceRows: CompletenessEvidence[] = [];
  const at = options.source.fetchedAt;
  evidenceRows.push({ type: 'catalog', source: options.source.id, at, matched: catalogVerified, detail: catalog ? `present=${catalog.present} partial=${catalog.partial} ambiguous=${catalog.ambiguous} mixed=${catalog.mixedEdition} gaps=${catalog.missingNumbers} order=${catalog.orderRegressions} startUnknown=${catalog.startUnknown} conflicts=${catalog.conflicts} quarantined=${catalog.quarantined} entries=${catalog.entries} declared=${catalog.declaredChapters ?? 'unknown'}` : 'no_catalog' });
  evidenceRows.push({ type: 'body_coverage', source: options.source.id, at, matched: bodyCoverageVerified, detail: `samples=${samples.length} entries=${validEntries.length} catalogEntries=${entries.length}` });
  evidenceRows.push({ type: 'version', source: options.source.id, at, matched: versionConsistent, detail: versionConsistent ? 'catalog fingerprint and comparison hash stable' : 'no_traceable_version_evidence' });
  if (external) {
    evidenceRows.push({
      type: 'external', source: external.source ?? 'unspecified_external', at: external.collectedAt ?? at,
      matched: externalCoverageVerified,
      detail: `${external.comparison ?? 'unknown'} kind=${external.evidenceKind ?? 'unclassified'} independent=${independentExternal} host=${externalHost ?? 'unknown'} segments=${external.segments} compared=${external.comparedChapters} evidence=${evidence.length} normalized=${external.normalizedHashMatched} tail=${external.tailMatched} catalogFingerprint=${external.catalogFingerprintMatched ?? 'n/a'} declaredTotal=${external.declaredTotalMatched ?? 'n/a'}`,
      scope: sourceIndependent ? 'independent_second_source' : external.evidenceKind === 'SOURCE_TAIL_RECHECKED' ? 'same_source_tail_recheck' : 'caller_evidence',
      ...(evidence.length ? { samples: evidence.slice(0, 40).map(row => ({ ...(row.catalogEntryId ? { catalogEntryId: row.catalogEntryId } : {}), ...(row.chapterNumber !== undefined ? { chapterNumber: row.chapterNumber } : {}), ...(row.title ? { title: row.title.slice(0, 160) } : {}), ...(row.textHash ? { textHash: row.textHash } : {}) })) } : {}),
      ...(external.hash ? { hash: external.hash } : {}),
    });
  } else {
    evidenceRows.push({ type: 'external', source: 'none', matched: false, detail: 'no_external_comparison', scope: 'none' });
  }
  if (confirmedIncomplete) evidenceRows.push({ type: 'partial', source: options.source.id, at, matched: true, detail: `declared=${catalog?.declaredChapters ?? 'unknown'} entries=${catalog?.entries ?? 0} partial=${catalog?.partial ?? false}` });
  const missingEvidence: string[] = [];
  if (!catalogVerified) missingEvidence.push(catalog ? 'catalog_not_verified' : 'no_catalog');
  if (!bodyCoverageVerified) missingEvidence.push('body_coverage_not_verified');
  if (!versionConsistent) missingEvidence.push('version_consistency_not_proven');
  if (!catalogFingerprintVerified) missingEvidence.push('catalog_fingerprint_not_matched');
  if (!declaredTotalVerified) missingEvidence.push('declared_total_not_verified');
  if (!externalCoverageVerified) missingEvidence.push(!external ? 'no_external_crosscheck' : sourceIndependent ? 'external_full_catalog_coverage_not_verified' : 'independent_second_source_required');
  return {
    sourceDeclaredComplete,
    catalogVerified,
    bodyCoverageVerified,
    versionConsistent,
    externalCrossCheck,
    externalCoverageVerified,
    catalogFingerprintVerified,
    declaredTotalVerified,
    noUnexplainedConflicts: true,
    status,
    evidence: evidenceRows,
    missingEvidence,
  };
}

function detectExternal(external: ExternalCheck, builder: AnomalyBuilder): void {
  if (!external.comparedChapters) return;
  const lengthRatio = external.lengthSimilar / external.comparedChapters;
  const normalizedRatio = external.normalizedHashMatched / external.comparedChapters;
  builder.evidence.push({
    id: `ev${builder.evidence.length + 1}`, type: 'external', strength: 'structural',
    value: `segments=${external.segments} compared=${external.comparedChapters} title=${external.titleMatched} number=${external.numberMatched} lengthSimilar=${external.lengthSimilar} exactHash=${external.exactHashMatched} normalizedHash=${external.normalizedHashMatched} tail=${external.tailMatched ? 'matched' : 'unmatched'}`,
  });
  const absent = external.missingAbsentInSource ?? [];
  const onlySource = external.headingOnlyInSource ?? [];
  if (normalizedRatio < 0.9 || !external.tailMatched || absent.length || onlySource.length) builder.add('external_crosscheck_mismatch', 'suspected', `分段对照：标题 ${external.titleMatched}/${external.comparedChapters}、编号 ${external.numberMatched}/${external.comparedChapters}、长度接近 ${external.lengthSimilar}/${external.comparedChapters}、精确哈希 ${external.exactHashMatched}/${external.comparedChapters}、规范化哈希 ${external.normalizedHashMatched}/${external.comparedChapters}；尾部${external.tailMatched ? '吻合' : '不吻合'}；源站也缺少的编号 ${absent.length} 个，源站存在但本文件未形成独立章节的编号 ${onlySource.length} 个；不能证明整书完整`, [], [{ type: 'external', value: `lengthRatio=${lengthRatio.toFixed(2)} normalizedRatio=${normalizedRatio.toFixed(2)} tail=${external.tailMatched} absent=${absent.join(',')} onlySource=${onlySource.join(',')}`, strength: 'structural' }], 'external_crosscheck', true);
}

function detectCatalogAnomalies(catalog: CatalogCoverageFacts, builder: AnomalyBuilder): void {
  if (catalog.partial) builder.add('catalog_partial', 'suspected', '在线目录被标记为部分目录', [], [{ type: 'catalog_entry', value: `entries=${catalog.entries}`, strength: 'structural' }], 'catalog_partial', true);
  if (catalog.ambiguous) builder.add('catalog_conflict', 'suspected', '在线目录存在未解决的章节身份冲突', [], [{ type: 'catalog_entry', value: `conflicts=${catalog.conflicts}`, strength: 'structural' }], 'catalog_conflict', true);
  if (catalog.missingNumbers > 0) builder.add('catalog_gap', 'suspected', `在线目录有 ${catalog.missingNumbers} 个编号缺口`, [], [{ type: 'catalog_entry', value: `gaps=${catalog.missingNumbers}`, strength: 'structural' }], 'catalog_gap', true);
  if (catalog.orderRegressions > 0) builder.add('order_regression', 'suspected', `在线目录有 ${catalog.orderRegressions} 处顺序回退`, [], [{ type: 'catalog_entry', value: `regressions=${catalog.orderRegressions}`, strength: 'structural' }], 'catalog_order', true);
  if (catalog.startUnknown > 0) builder.add('start_unknown', 'suspected', `在线目录有 ${catalog.startUnknown} 个卷无法确认起点`, [], [{ type: 'catalog_entry', value: `startUnknown=${catalog.startUnknown}`, strength: 'structural' }], 'catalog_start', true);
  if (catalog.mixedEdition) builder.add('mixed_edition_suspected', 'suspected', '在线目录疑似混版（连续重复标题序列）', [], [{ type: 'catalog_entry', value: 'mixedEditionSuspected', strength: 'structural' }], 'mixed_edition', true);
  const sampleHashes = new Map<string, number>();
  for (const sample of catalog.bodySamples ?? []) {
    if (!sample.textHash) continue;
    sampleHashes.set(sample.textHash, (sampleHashes.get(sample.textHash) ?? 0) + 1);
  }
  for (const [hash, count] of sampleHashes) if (count > 1) builder.add('duplicate_body', 'confirmed', `正文样本哈希重复 ${count} 次`, [], [{ type: 'body_hash', value: 'body sample', strength: 'direct', hash }], `duplicate_body_sample:${hash.slice(0, 12)}`, false);
}

export const CONTENT_INTEGRITY_LIMITS = { MAX_UNITS, SNIPPET_CHARS, HEADING_MAX_CHARS, BODY_HASH_MIN_CHARS };
