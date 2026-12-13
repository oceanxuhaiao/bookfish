import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assessAdmission } from '../../src/content-processing/admission.ts';
import { ContentProcessor } from '../../src/content-processing/index.ts';
import { ContentIntegrityService } from '../../src/content-integrity/service.ts';
import { verifyEngineVerdict } from '../../src/content-integrity/adapters.ts';
import { digest } from '../../src/books.ts';

const BODY = '这是有效小说正文，可以进行正常阅读。'.repeat(40);
const CLEAN = `第1章 开始\n${BODY}\n第2章 继续\n${BODY}\n第3章 结束\n${BODY}\n`;
const SOURCE = { kind: 'manual_import' as const, id: 'local:parity.txt' };

function withDir<T>(run: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'bookfish-c2-'));
  try { return run(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

describe('C2 integrity policy across entry routes', () => {
  it('keeps identity, completeness and quality separate from admission', () => {
    const base = { state: 'N0_NORMAL' as const, completeBookStatus: 'UNVERIFIED' as const };
    expect(assessAdmission(base)).toMatchObject({ importable: true, blocked: false, identityIndependent: true, completeBookBlocks: false });
    expect(assessAdmission({ ...base, identity: { status: 'CONFLICTED' }, completeBookStatus: 'CONFIRMED_INCOMPLETE' })).toMatchObject({ importable: true, blocked: false });
    expect(assessAdmission({ state: 'N3_CONFIRMED_PARTIAL', completeBookStatus: 'CONFIRMED_INCOMPLETE', quality: 'partial' })).toMatchObject({ importable: true, blocked: false, state: 'N3_CONFIRMED_PARTIAL' });
    expect(assessAdmission({ state: 'N4_UNUSABLE', completeBookStatus: 'UNVERIFIED' })).toMatchObject({ importable: false, blocked: true });
    expect(assessAdmission({ state: 'UNKNOWN', completeBookStatus: 'UNVERIFIED' })).toMatchObject({ importable: true, blocked: false });
  });

  it('admits the same clean fixture through direct and finalized routes without claiming completeness', () => withDir(dir => {
    const processor = new ContentProcessor({ dir });
    const direct = processor.processDirect({ text: CLEAN, sha256: digest(CLEAN), bytes: Buffer.byteLength(CLEAN), source: SOURCE });
    const chapters = ['第1章 开始', '第2章 继续', '第3章 结束'].map((title, index) => ({ ordinal: index, chapterNumber: index + 1, title, textHash: digest(BODY), chars: Array.from(BODY).length }));
    const finalized = processor.processFinalized({ source: SOURCE, sha256: digest(CLEAN), bytes: Buffer.byteLength(CLEAN), chapters, declaredChapters: 3, versionConsistent: true });
    const engine = verifyEngineVerdict({ source: SOURCE, sha256: digest(CLEAN), bytes: Buffer.byteLength(CLEAN), catalogChapters: 3, downloadedChapters: 3, complete: true, issues: [], warnings: [] });
    for (const state of [direct.report.state, finalized.report.state, engine.state]) expect(state).not.toBe('N4_UNUSABLE');
    expect(direct.admission.importable).toBe(true);
    expect(finalized.admission.importable).toBe(true);
    expect(direct.report.completeBook).toBe(false);
    expect(finalized.report.completeBook).toBe(false);
  }));

  it('blocks only unusable sources and keeps partial/catalog evidence readable', () => withDir(dir => {
    const processor = new ContentProcessor({ dir });
    const unusable = processor.processDirect({ text: ' \n\uFFFD\u0000\t', sha256: 'a'.repeat(64), bytes: 8, source: SOURCE });
    expect(unusable.report.state).toBe('N4_UNUSABLE');
    expect(unusable.admission.blocked).toBe(true);
    const partial = processor.processDirect({ text: CLEAN, sha256: digest(CLEAN), bytes: Buffer.byteLength(CLEAN), source: SOURCE,
      observations: [{ type: 'catalog_partial', detail: '来源目录发生变化，未获得直接缺章证据', confirmed: false }] });
    expect(partial.admission.importable).toBe(true);
    // The direct-observation route records catalog_partial as directly retained partial evidence.
    expect(partial.report.state).toBe('N3_CONFIRMED_PARTIAL');
    expect(partial.report.completeBookStatus).toBe('CONFIRMED_INCOMPLETE');
  }));

  it('still returns a readable admission when the review notification fails', () => withDir(dir => {
    const service = new ContentIntegrityService({ dir, mainSessionReview: true, onReport: () => { throw new Error('review queue unavailable'); } });
    const processed = new ContentProcessor({ service }).processDirect({ text: CLEAN, sha256: digest(CLEAN), bytes: Buffer.byteLength(CLEAN), source: SOURCE });
    expect(processed.admission.importable).toBe(true);
    expect(processed.report.state).not.toBe('N4_UNUSABLE');
  }));

  it('replays the Issue #5 shape: 397 entries with short notes stay readable warnings', () => withDir(dir => {
    const short = new Set([71, 190, 360]);
    const parts: string[] = [];
    for (let chapter = 1; chapter <= 397; chapter++) {
      parts.push(`第${chapter}章 第${chapter}节`);
      parts.push(short.has(chapter) ? '作者短记。' : `${BODY}这是第 ${chapter} 章的正文。`);
    }
    const text = parts.join('\n') + '\n';
    const processed = new ContentProcessor({ dir }).processDirect({ text, sha256: digest(text), bytes: Buffer.byteLength(text), source: { kind: 'manual_import', id: 'issue-5' } });
    expect(processed.report.units.filter(unit => unit.sectionType === 'chapter')).toHaveLength(397);
    const shortAnomalies = processed.report.anomalies.filter(anomaly => anomaly.type === 'short_chapter');
    expect(shortAnomalies.length).toBeGreaterThanOrEqual(3);
    expect(shortAnomalies.every(anomaly => anomaly.severity === 'warning')).toBe(true);
    expect(processed.report.state).not.toBe('N4_UNUSABLE');
    expect(processed.admission.importable).toBe(true);
    expect(processed.report.completeBook).toBe(false);
  }));
});
