import type { IntegrityReport, IntegritySummary } from '../content-integrity/model.ts';

type QualityBook = { integrity?: unknown; qualityReport?: unknown; integrityUnavailable?: unknown };
/** Display persisted evidence only; never infer full-book proof from a clean scan. */
export function renderQuality(parent: HTMLElement, book: QualityBook, say: (zh: string, en: string) => string): void {
  const candidate = book.qualityReport as IntegrityReport | undefined;
  const report = candidate && typeof candidate === 'object' && candidate.coverage && candidate.summary ? candidate : undefined;
  const value = report?.summary ?? book.integrity;
  const summary = value && typeof value === 'object' && typeof (value as IntegritySummary).state === 'string' && typeof (value as IntegritySummary).reportId === 'string' ? value as IntegritySummary : undefined;
  const section = document.createElement('details'); section.className = 'bf-quality'; parent.append(section);
  const heading = document.createElement('summary'); heading.textContent = say('内容质量与完整性', 'Content quality and completeness'); section.append(heading);
  const line = (value: string) => { const p = document.createElement('p'); p.textContent = value; section.append(p); };
  if (!summary) { line(say('尚无有效质量报告；不能视为质量正常或全本完整。', 'No valid quality report; quality and completeness remain unverified.')); return; }
  const labels: Record<string, string> = {
    N0_NORMAL: say('当前审查范围未发现异常', 'No anomaly in the reviewed scope'),
    N1_WARNING: say('轻微提示', 'Minor warnings'), N2_UNCERTAIN: say('疑似异常，保留复核', 'Uncertain; review retained'),
    N3_CONFIRMED_PARTIAL: say('已确认存在缺陷，按可读残本保留', 'Confirmed defects; readable partial copy'),
    N4_UNUSABLE: say('正文不可用', 'Unusable content'),
  };
  line(summary.state + ' · ' + (labels[summary.state] ?? say('状态未知', 'Unknown state')));
  const status = summary.completeBookStatus;
  line(say('完整性：', 'Completeness: ') + (status === 'VERIFIED_COMPLETE' ? say('已证实完整', 'Verified complete') : status === 'CONFIRMED_INCOMPLETE' ? say('已确认不完整', 'Confirmed incomplete') : say('尚未证实', 'Unverified')));
  line(say('审查范围：', 'Review scope: ') + (summary.wholeWorkScanned ? say('本次提供的全部正文', 'All supplied content') : say('部分内容；不能代表全书', 'Partial content; not the whole book')) + say('；已扫描单元 ', '; scanned units ') + (summary.unitsScanned ?? summary.units));
  if (report?.coverage.missingEvidence.length) line(say('缺少证据：', 'Missing evidence: ') + report.coverage.missingEvidence.join('、'));
  if (summary.reportTruncated) line(say('报告明细已截限，扫描统计单独保留。', 'Report details are capped; scan totals are retained separately.'));
  line(say('报告 ID：', 'Report ID: ') + summary.reportId);
  line(say('质量审查不代表已经阅读，不改变阅读进度。', 'Quality review is not reading and does not change reading progress.'));
}
