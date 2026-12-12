import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifyDirectText, verifyFinalizedBook } from '../src/content-integrity/adapters.ts';
import type { CatalogCoverageFacts, ExternalCheck } from '../src/content-integrity/engine.ts';
import { recomputeState } from '../src/content-integrity/verify.ts';

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const source = { kind: 'chapter_batch' as const, id: 'primary-1', sourceUrl: 'https://primary.example/book/1', declaredChapters: 3 };
const chapters = [1, 2, 3].map(ordinal => ({ ordinal, chapterNumber: ordinal, title: `第${ordinal}章 海边来信`, textHash: sha(`chapter-${ordinal}`), chars: 1200 }));
const evidence = chapters.map(chapter => ({ catalogEntryId: `u${chapter.ordinal}`, ordinal: chapter.ordinal, chapterNumber: chapter.chapterNumber, title: chapter.title, textHash: chapter.textHash, chars: chapter.chars }));
const external = (overrides: Partial<ExternalCheck> = {}): ExternalCheck => ({
  segments: 3, comparedChapters: 3, lengthSimilar: 3, exactHashMatched: 3, normalizedHashMatched: 3,
  titleMatched: 3, numberMatched: 3, tailMatched: true,
  source: 'second-source', sourceUrl: 'https://second.example/book/1', sourceHost: 'second.example',
  comparison: 'second_source', evidenceKind: 'INDEPENDENT_SECOND_SOURCE', hash: sha('catalog'),
  evidenceChapters: evidence, catalogFingerprintMatched: true, declaredTotalMatched: true,
  ...overrides,
});
const report = (overrides: Partial<ExternalCheck> = {}, extra: { versionConsistent?: boolean; declaredChapters?: number } = {}) => verifyFinalizedBook({
  source, sha256: sha('whole'), bytes: 4096, chapters,
  declaredChapters: extra.declaredChapters ?? 3, versionConsistent: extra.versionConsistent ?? true,
  external: external(overrides),
});

function direct(facts: Partial<CatalogCoverageFacts>) {
  const text = `第一章 一\n${'海风。'.repeat(60)}\n第二章 二\n${'船灯。'.repeat(60)}\n第三章 三\n${'归途。'.repeat(60)}`;
  const catalog: CatalogCoverageFacts = {
    present: true, partial: false, ambiguous: false, mixedEdition: false, missingNumbers: 0, orderRegressions: 0,
    startUnknown: 0, conflicts: 0, quarantined: 0, declaredChapters: 3, entries: 3,
    catalogEntries: [1, 2, 3].map(n => ({ id: `u${n}`, chapterNumber: n, title: `第${n}章`, sectionType: 'chapter', identityStatus: 'CONFIRMED' })),
    bodySamples: [1, 2, 3].map(n => ({ catalogEntryId: `u${n}`, chapterNumber: n, textHash: sha(`body-${n}`), chars: 100 })),
    ...facts,
  };
  return verifyDirectText({ source, text, sha256: sha('direct'), bytes: 512, catalog, external: external() }).report;
}

describe('completeness proof: strict positive path', () => {
  it('requires catalog, one-to-one body coverage, version, full external coverage, fingerprint and declared total', () => {
    const result = report();
    expect(result.completenessProof.catalogVerified).toBe(true);
    expect(result.completenessProof.bodyCoverageVerified).toBe(true);
    expect(result.completenessProof.versionConsistent).toBe(true);
    expect(result.completenessProof.externalCoverageVerified).toBe(true);
    expect(result.completenessProof.catalogFingerprintVerified).toBe(true);
    expect(result.completenessProof.declaredTotalVerified).toBe(true);
    expect(result.completenessProof.noUnexplainedConflicts).toBe(true);
    expect(result.completeBookStatus).toBe('VERIFIED_COMPLETE');
    expect(result.completeBook).toBe(true);
    expect(result.state).toBe('N0_NORMAL');
  });
});

describe('completeness proof: external coverage cannot be a sample', () => {
  it('rejects one compared chapter out of a full catalog', () => {
    const result = report({ comparedChapters: 1, evidenceChapters: evidence.slice(0, 1), normalizedHashMatched: 1 });
    expect(result.completeBookStatus).toBe('UNVERIFIED');
    expect(result.completenessProof.missingEvidence).toContain('external_full_catalog_coverage_not_verified');
  });
  it('rejects partial external coverage', () => {
    expect(report({ comparedChapters: 2, evidenceChapters: evidence.slice(0, 2), normalizedHashMatched: 2 }).completeBookStatus).toBe('UNVERIFIED');
  });
  it('rejects duplicate external mappings', () => {
    expect(report({ evidenceChapters: [evidence[0]!, evidence[0]!, evidence[1]!], comparedChapters: 3, normalizedHashMatched: 3 }).completeBookStatus).toBe('UNVERIFIED');
  });
  it('rejects a missing tail match', () => {
    expect(report({ tailMatched: false }).completeBookStatus).toBe('UNVERIFIED');
  });
  it('rejects an unmatched declared total', () => {
    expect(report({ declaredTotalMatched: false }).completeBookStatus).toBe('UNVERIFIED');
  });
  it('rejects an unmatched catalog fingerprint', () => {
    expect(report({ catalogFingerprintMatched: false }).completeBookStatus).toBe('UNVERIFIED');
  });
  it('rejects a missing comparison hash', () => {
    expect(report({ hash: undefined }).completeBookStatus).toBe('UNVERIFIED');
  });
  it('rejects same-host or untraceable external sources', () => {
    expect(report({ sourceUrl: 'https://primary.example/other/1', sourceHost: 'primary.example' }).completeBookStatus).toBe('UNVERIFIED');
    expect(report({ sourceUrl: undefined, sourceHost: undefined }).completeBookStatus).toBe('UNVERIFIED');
  });
  it('rejects caller evidence and same-source tail rechecks', () => {
    expect(report({ evidenceKind: 'CALLER_SUPPLIED', source: 'caller_supplied_evidence' }).completeBookStatus).toBe('UNVERIFIED');
    expect(report({ evidenceKind: 'SOURCE_TAIL_RECHECKED' }).completeBookStatus).toBe('UNVERIFIED');
  });
  it('rejects a caller version flag without fingerprint evidence', () => {
    expect(report({ catalogFingerprintMatched: false }, { versionConsistent: true }).completeBookStatus).toBe('UNVERIFIED');
  });
  it('rejects a modified external chapter hash', () => {
    const modified = evidence.map((row, index) => index === 0 ? { ...row, textHash: sha('tampered') } : row);
    expect(report({ evidenceChapters: modified }).completeBookStatus).toBe('UNVERIFIED');
  });
  it('downgrades a tampered stored VERIFIED_COMPLETE proof', () => {
    const tampered = report();
    tampered.completenessProof.externalCoverageVerified = false;
    tampered.completeBookStatus = 'VERIFIED_COMPLETE';
    tampered.completeBook = true;
    recomputeState(tampered);
    expect(tampered.completeBookStatus).toBe('UNVERIFIED');
    expect(tampered.completeBook).toBe(false);
  });
});

describe('completeness proof: catalog and body coverage', () => {
  it('rejects duplicate body coverage', () => {
    const result = direct({ bodySamples: [{ catalogEntryId: 'u1', textHash: sha('a'), chars: 10 }, { catalogEntryId: 'u1', textHash: sha('b'), chars: 10 }, { catalogEntryId: 'u2', textHash: sha('c'), chars: 10 }] });
    expect(result.completenessProof.bodyCoverageVerified).toBe(false);
    expect(result.completeBookStatus).toBe('UNVERIFIED');
  });
  it('rejects empty hashes and empty bodies', () => {
    expect(direct({ bodySamples: [{ catalogEntryId: 'u1', textHash: '', chars: 10 }, { catalogEntryId: 'u2', textHash: sha('b'), chars: 10 }, { catalogEntryId: 'u3', textHash: sha('c'), chars: 10 }] }).completeBookStatus).toBe('UNVERIFIED');
    expect(direct({ bodySamples: [{ catalogEntryId: 'u1', textHash: sha('a'), chars: 0 }, { catalogEntryId: 'u2', textHash: sha('b'), chars: 10 }, { catalogEntryId: 'u3', textHash: sha('c'), chars: 10 }] }).completeBookStatus).toBe('UNVERIFIED');
  });
  it('rejects a catalog entry without body coverage', () => {
    expect(direct({ bodySamples: [{ catalogEntryId: 'u1', textHash: sha('a'), chars: 10 }, { catalogEntryId: 'u2', textHash: sha('b'), chars: 10 }] }).completeBookStatus).toBe('UNVERIFIED');
  });
  it('rejects quarantined entries and a declared-total mismatch', () => {
    expect(direct({ quarantined: 1 }).completenessProof.catalogVerified).toBe(false);
    expect(direct({ declaredChapters: 4 }).completeBookStatus).toBe('CONFIRMED_INCOMPLETE');
  });
  it('never promotes N2 or N3 to VERIFIED_COMPLETE', () => {
    const n2 = verifyDirectText({ source, text: '第一章 一\n海风。\n第一章 二\n船灯。', sha256: sha('n2'), bytes: 100, catalog: { present: true, partial: true, ambiguous: false, mixedEdition: false, missingNumbers: 1, orderRegressions: 0, startUnknown: 0, conflicts: 0, quarantined: 0, declaredChapters: 2, entries: 2, catalogEntries: [{ id: 'u1', chapterNumber: 1, sectionType: 'chapter', identityStatus: 'CONFIRMED' }, { id: 'u2', chapterNumber: 1, sectionType: 'chapter', identityStatus: 'CONFIRMED' }], bodySamples: [{ catalogEntryId: 'u1', textHash: sha('a'), chars: 10 }, { catalogEntryId: 'u2', textHash: sha('b'), chars: 10 }] }, external: external() }).report;
    expect(n2.completeBookStatus).not.toBe('VERIFIED_COMPLETE');
    const n3 = verifyFinalizedBook({ source, sha256: sha('n3'), bytes: 100, chapters: [{ ...chapters[0]! }, { ...chapters[1]!, textHash: chapters[0]!.textHash }, chapters[2]!], declaredChapters: 3, versionConsistent: true, external: external() });
    expect(n3.state).toBe('N3_CONFIRMED_PARTIAL');
    expect(n3.completeBookStatus).toBe('CONFIRMED_INCOMPLETE');
  });
});
