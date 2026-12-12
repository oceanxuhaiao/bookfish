import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ContentProcessor } from '../src/content-processing/index.ts';
import { ContentIntegrityService } from '../src/content-integrity/service.ts';

const body = '这是有效小说正文，可以进行正常阅读。'.repeat(40);
const text = `第1章 开始\n${body}\n第2章 继续\n${body}另一段\n`;
const source = { kind: 'manual_import' as const, id: 'local:file.txt' };
const candidate = { text, sha256: 'a'.repeat(64), bytes: Buffer.byteLength(text), source };

describe('shared synchronous content processing', () => {
  function run(test: (dir: string) => void) { const dir = mkdtempSync(join(tmpdir(), 'bf-process-')); try { test(dir); } finally { rmSync(dir, { recursive: true, force: true }); } }
  it('stores the sole review before offering the main-session queue, with real token limits', () => run(dir => {
    let offers = 0;
    const service = new ContentIntegrityService({ dir, mainSessionReview: true, onReport(report, summary) {
      offers++;
      expect(JSON.parse(readFileSync(join(dir, summary.reportPath), 'utf8')).document.sha256).toBe(candidate.sha256);
      expect(report.tokenUsage.usageAvailable).toBe(false);
      return summary;
    } });
    const processed = new ContentProcessor({ service }).processDirect(candidate);
    expect(offers).toBe(1);
    expect(processed.admission.importable).toBe(true);
    expect(processed.report.completeBookStatus).toBe('UNVERIFIED');
  }));
  it('keeps directly evidenced N3 readable and blocks only N4', () => run(dir => {
    const processor = new ContentProcessor({ dir });
    const partial = processor.processDirect({ ...candidate, observations: [{ type: 'missing_chapter_number', detail: '目录第3章有记录，但抓取记录明确失败', confirmed: true, chapterNumber: 3 }] });
    expect(partial.report.state).toBe('N3_CONFIRMED_PARTIAL');
    expect(partial.report.completeBookStatus).toBe('CONFIRMED_INCOMPLETE');
    expect(partial.admission.importable).toBe(true);
    const unusable = processor.processDirect({ ...candidate, text: '', sha256: 'b'.repeat(64) });
    expect(unusable.admission.blocked).toBe(true);
    expect(unusable.report.state).toBe('N4_UNUSABLE');
    expect(processor.processDirect({ ...candidate, text: ' \n\uFFFD\u0000\t', sha256: 'c'.repeat(64) }).report.state).toBe('N4_UNUSABLE');
    expect(processor.processDirect({ ...candidate, text: '书名：海边的信\n作者：小鱼\n\n# 第1章 开始\n\n# 第2章 继续\n', sha256: 'd'.repeat(64) }).report.state).toBe('N4_UNUSABLE');
  }));
  it('scans a canonical file without rebuilding book text and preserves uncertain observations', () => run(dir => {
    const file = join(dir, 'canonical.txt'); writeFileSync(file, text);
    const processed = new ContentProcessor({ dir }).processDirect({ ...candidate, text: undefined, file, observations: [{ type: 'catalog_partial', detail: '来源目录发生变化，未获得直接缺章证据', confirmed: false }] });
    expect(processed.report.state).toBe('N2_UNCERTAIN');
    expect(processed.admission.importable).toBe(true);
    expect(processed.report.completeBookStatus).toBe('UNVERIFIED');
  }));
  it('does not return a clean attachment when report persistence fails', () => run(dir => {
    const blockedPath = join(dir, 'not-a-directory'); writeFileSync(blockedPath, 'x');
    expect(() => new ContentProcessor({ dir: blockedPath }).processDirect(candidate)).toThrow();
  }));
  it('retains decoder damage as unified evidence instead of silently assigning N0', () => run(dir => {
    const processor = new ContentProcessor({ dir });
    expect(processor.processDirect({ ...candidate, replacements: 1 }).report.anomalies.some(anomaly => anomaly.type === 'encoding_damage' && anomaly.severity === 'warning')).toBe(true);
    const truncated = processor.processDirect({ ...candidate, truncatedTail: true });
    expect(truncated.report.state).toBe('N3_CONFIRMED_PARTIAL');
    expect(truncated.admission.importable).toBe(true);
    expect(truncated.report.anomalies.some(anomaly => anomaly.type === 'truncated_tail' && anomaly.severity === 'confirmed')).toBe(true);
  }));
});
