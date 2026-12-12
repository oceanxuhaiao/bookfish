/** Bounded persistence for integrity reports and the adjudication cache. */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { IntegrityReport, IntegritySummary } from './model.ts';

const MAX_STORED_UNITS = 6000;
const MAX_STORED_EVIDENCE = 800;
const MAX_STORED_ANOMALIES = 400;
const MAX_STORED_ADJUDICATIONS = 64;

export interface IntegrityStoreOptions {
  dir: string;
  cacheDir?: string;
}

export function integrityCacheDir(dir: string): string { return join(dir, 'cache'); }

/** A report is bounded before it is written; long books never persist unbounded text. */
export function boundedReport(report: IntegrityReport): IntegrityReport {
  return {
    ...report,
    coverage: { ...report.coverage, unitsRetained: Math.min(report.units.length, MAX_STORED_UNITS), anomaliesRetained: Math.min(report.anomalies.length, MAX_STORED_ANOMALIES), reportTruncated: report.coverage.reportTruncated === true || report.units.length > MAX_STORED_UNITS || report.anomalies.length > MAX_STORED_ANOMALIES || report.evidence.length > MAX_STORED_EVIDENCE || report.adjudications.length > MAX_STORED_ADJUDICATIONS },
    units: report.units.slice(0, MAX_STORED_UNITS),
    evidence: report.evidence.slice(0, MAX_STORED_EVIDENCE),
    anomalies: report.anomalies.slice(0, MAX_STORED_ANOMALIES),
    adjudications: report.adjudications.slice(0, MAX_STORED_ADJUDICATIONS),
  };
}

export function writeIntegrityReport(options: IntegrityStoreOptions, report: IntegrityReport): { id: string; path: string; sha256: string; bytes: number } {
  mkdirSync(options.dir, { recursive: true });
  const bounded = boundedReport(report);
  const data = JSON.stringify(bounded, null, 2) + '\n';
  const bytes = Buffer.from(data, 'utf8');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const id = `${report.id}-${sha256.slice(0, 12)}`;
  const path = join(options.dir, `${id}.json`);
  writeFileSync(path, bytes);
  return { id, path, sha256, bytes: bytes.length };
}

export function readIntegrityReport(options: IntegrityStoreOptions, id: string): IntegrityReport | undefined {
  if (!/^[A-Za-z0-9._:-]{1,120}$/u.test(id)) return undefined;
  const path = join(options.dir, `${id}.json`);
  if (!existsSync(path)) return undefined;
  try { return JSON.parse(readFileSync(path, 'utf8')) as IntegrityReport; } catch { return undefined; }
}

/** Compact summary attached to task records; never the full report. */
export function taskIntegritySummary(report: IntegrityReport, stored: { id: string; sha256: string }): IntegritySummary & { reportPath: string; reportSha256: string } {
  return { ...report.summary, reportId: stored.id, reportPath: `${stored.id}.json`, reportSha256: stored.sha256 };
}
