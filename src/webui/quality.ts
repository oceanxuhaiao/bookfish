import type { CompletenessProof, IntegrityAnomaly, IntegrityReport, IntegrityReportDigest, IntegritySummary } from '../content-integrity/model.ts';

type QualityBook = {
  integrity?: unknown;
  qualityReport?: unknown;
  qualityReportDigest?: unknown;
  integrityUnavailable?: unknown;
  identity?: unknown;
  importSource?: unknown;
};

const anomalyLabels: Record<string, [string, string]> = {
  missing_chapter_number: ['疑似缺章', 'Possible missing chapter'],
  duplicate_chapter_number: ['章节编号重复', 'Duplicate chapter number'],
  duplicate_body: ['章节正文重复', 'Duplicate chapter body'],
  catalog_partial: ['目录不完整', 'Partial catalog'],
  catalog_gap: ['目录编号缺口', 'Catalog gap'],
  short_chapter: ['章节过短', 'Short chapter'],
  empty_chapter: ['空章节', 'Empty chapter'],
  identity_mismatch: ['身份不一致', 'Identity mismatch'],
  unusable_source: ['正文不可用', 'Unusable text'],
  external_crosscheck_mismatch: ['外部对照不一致', 'External cross-check mismatch'],
};

const stateLabels: Record<string, [string, string]> = {
  N0_NORMAL: ['当前审查范围未发现异常', 'No anomaly in the reviewed scope'],
  N1_WARNING: ['存在轻微提示或警告', 'Minor warnings'],
  N2_UNCERTAIN: ['存在疑似异常，等待复核', 'Uncertain; review pending'],
  N3_CONFIRMED_PARTIAL: ['已确认存在内容缺陷，按可读残本处理', 'Confirmed defects; readable partial copy'],
  N4_UNUSABLE: ['正文不可正常阅读', 'Text is not usable as a normal novel'],
};

const proofLabels: Array<[keyof CompletenessProof, string, string]> = [
  ['catalogVerified', '目录验证', 'Catalog verified'],
  ['bodyCoverageVerified', '正文一一覆盖', 'One-to-one body coverage'],
  ['versionConsistent', '版本一致', 'Version consistency'],
  ['externalCrossCheck', '独立来源完整对照', 'Independent full-catalog comparison'],
  ['catalogFingerprintVerified', '目录指纹匹配', 'Catalog fingerprint matched'],
  ['declaredTotalVerified', '声明总数匹配', 'Declared total matched'],
  ['noUnexplainedConflicts', '无未解释冲突', 'No unexplained conflicts'],
];

/** Display persisted evidence only; never infer whole-book proof from a clean scan. */
export function renderQuality(parent: HTMLElement, book: QualityBook, say: (zh: string, en: string) => string, loadReport?: () => Promise<unknown>): void {
  const candidate = book.qualityReport as IntegrityReport | undefined;
  const report = candidate && typeof candidate === 'object' && candidate.coverage && candidate.summary ? candidate : undefined;
  const digestRaw = book.qualityReportDigest;
  const digest = !report && digestRaw && typeof digestRaw === 'object' && typeof (digestRaw as { state?: unknown }).state === 'string'
    ? digestRaw as IntegrityReportDigest : undefined;
  const stored = book.integrity && typeof book.integrity === 'object' ? book.integrity as Partial<IntegritySummary> : undefined;
  const summary = mergeSummary(report?.summary ?? digest?.summary, stored);
  const unavailable = book.integrityUnavailable && typeof book.integrityUnavailable === 'object' ? book.integrityUnavailable as Record<string, unknown> : undefined;
  const section = document.createElement('details'); section.className = 'bf-quality'; parent.append(section);
  const heading = document.createElement('summary');
  heading.textContent = say('内容质量与完整性', 'Content quality and completeness') + (summary ? ` · ${summary.state}` : '');
  section.append(heading);
  const line = (value: string, className = '') => { const p = document.createElement('p'); if (className) p.className = className; p.textContent = value; section.append(p); return p; };
  const sub = (title: string) => { const h = document.createElement('p'); h.className = 'bf-quality-sub'; h.textContent = title; section.append(h); return h; };
  const yes = (value: boolean | undefined) => value === true ? say('已验证', 'verified') : value === false ? say('未验证', 'not verified') : say('未提供', 'not provided');

  if (!summary) {
    if (unavailable) {
      line(say('审查未完成，不能视为质量正常或全本完整。', 'Review did not finish; do not treat this as normal or complete.'));
      line(say('失败阶段：', 'Failure stage: ') + String(unavailable.stage ?? say('未知', 'unknown')));
      line(say('原因：', 'Reason: ') + String(unavailable.message ?? say('未记录', 'not recorded')));
      line(say('可重试：', 'Retryable: ') + (unavailable.retryable === true ? say('是', 'yes') : say('否/未知', 'no/unknown')));
      line(say('原始文件：', 'Original file: ') + say('已保留（以书架记录为准）', 'retained (see shelf record)'));
    } else {
      line(say('尚无有效质量报告；不能视为质量正常或全本完整。', 'No valid quality report; quality and completeness remain unverified.'));
    }
    return;
  }

  const stateLabel = stateLabels[summary.state];
  line(summary.state + ' · ' + (stateLabel ? say(stateLabel[0], stateLabel[1]) : say('状态未知', 'Unknown state')), 'bf-quality-state');
  if (summary.state === 'N0_NORMAL') line(say('未发现异常只代表当前审查范围；不代表已经证明全本完整。', 'No anomaly only means the reviewed scope; it does not prove the whole book is complete.'));

  sub(say('完整性', 'Completeness'));
  const proof = (report?.completenessProof ?? digest?.completenessProof) as Partial<CompletenessProof> | undefined;
  const proofVerified = Boolean(proof && proof.catalogVerified && proof.bodyCoverageVerified && proof.versionConsistent
    && proof.externalCrossCheck && proof.externalCoverageVerified === true && proof.catalogFingerprintVerified === true
    && proof.declaredTotalVerified === true && proof.noUnexplainedConflicts !== false);
  const declaredStatus = summary.completeBookStatus;
  const status = declaredStatus === 'CONFIRMED_INCOMPLETE' ? 'CONFIRMED_INCOMPLETE' : proofVerified ? 'VERIFIED_COMPLETE' : 'UNVERIFIED';
  line(say('结论：', 'Result: ') + (status === 'VERIFIED_COMPLETE' ? say('已证实完整', 'Verified complete') : status === 'CONFIRMED_INCOMPLETE' ? say('已确认不完整', 'Confirmed incomplete') : say('尚未证实', 'Unverified')));
  if (declaredStatus === 'VERIFIED_COMPLETE' && !proofVerified) line(say('报告状态与证明字段不一致；按未验证显示。', 'The stored status disagrees with its proof fields; showing unverified.'));
  line(say('审查范围：', 'Review scope: ') + (summary.wholeWorkScanned ? say('本次提供的全部正文', 'All supplied content') : say('部分内容；不能代表全书', 'Partial content; not the whole book')) + say('；已扫描单元 ', '; scanned units ') + (summary.unitsScanned ?? summary.units));
  if (proof) {
    for (const [key, zh, en] of proofLabels) line(say(zh + '：', en + ': ') + yes(proof[key] as boolean | undefined));
    if (proof.missingEvidence?.length) line(say('缺少证据：', 'Missing evidence: ') + proof.missingEvidence.join('、'));
  } else line(say('证明明细：报告未提供', 'Proof detail: not present in this report'));

  sub(say('异常与复核', 'Anomalies and review'));
  line(say('异常总数：', 'Anomalies: ') + summary.anomalies + say('；已裁定：', '; adjudicated: ') + summary.adjudicated + say('；无效裁定：', '; invalid adjudications: ') + summary.adjudicationInvalid + say('；未解释：', '; unexplained: ') + summary.unexplained);
  const types = Object.entries(summary.anomalyTypes ?? {});
  if (types.length) line(say('分类：', 'Types: ') + types.map(([type, count]) => { const label = anomalyLabels[type]; return (label ? say(label[0], label[1]) : type) + '×' + count; }).join('；'));
  if (summary.reviewTotal !== undefined) {
    line(say('复核队列：待处理 ', 'Review queue: pending ') + (summary.reviewPending ?? 0) + say('；已应用 ', '; applied ') + (summary.reviewApplied ?? 0) + say('；需人工 ', '; manual ') + (summary.reviewManual ?? 0) + say('；状态 ', '; status ') + (summary.reviewStatus ?? 'unknown') + (summary.reviewUpdatedAt ? say('；更新 ', '; updated ') + summary.reviewUpdatedAt : ''));
  } else line(say('复核队列：尚未记录', 'Review queue: not recorded'));
  const coverage = report?.coverage ?? digest?.coverage;
  if (coverage && coverage.anomaliesDetected !== undefined && (coverage.anomaliesDetected !== summary.anomalies || coverage.reportTruncated)) {
    line(say('报告记录：检出 ' + coverage.anomaliesDetected + '，保留 ' + coverage.anomaliesRetained + (coverage.reportTruncated ? '；明细已截限' : ''), 'Report detected ' + coverage.anomaliesDetected + ', retained ' + coverage.anomaliesRetained + (coverage.reportTruncated ? '; details capped' : '')));
  }

  const anomalyCount = report ? report.anomalies.length : (digest?.anomalyCount ?? 0);
  if (report?.anomalies.length) {
    const details = document.createElement('details'); details.className = 'bf-quality-anomalies'; section.append(details);
    const summaryEl = document.createElement('summary'); summaryEl.textContent = say('查看异常与证据', 'View anomalies and evidence'); details.append(summaryEl);
    appendAnomalies(details, report, say);
  } else if (!report && digest && anomalyCount > 0) {
    // The compact snapshot carries counts only; the full anomaly detail is
    // fetched on demand the first time the user opens this section.
    const details = document.createElement('details'); details.className = 'bf-quality-anomalies'; section.append(details);
    const summaryEl = document.createElement('summary'); summaryEl.textContent = say('查看异常与证据', 'View anomalies and evidence'); details.append(summaryEl);
    let loading = false, loaded = false;
    if (!loadReport) {
      const note = document.createElement('p'); note.textContent = say('完整报告未加载。', 'Full report not loaded.'); details.append(note);
    } else {
      details.addEventListener('toggle', () => {
        if (!details.open || loading || loaded) return;
        loading = true;
        void (async () => {
          try {
            const full = await loadReport();
            if (!section.parentNode || !details.parentNode) return;
            const loadedReport = full && typeof full === 'object' && Array.isArray((full as IntegrityReport).anomalies)
              ? full as IntegrityReport : undefined;
            if (loadedReport) {
              loaded = true;
              details.replaceChildren(summaryEl);
              appendAnomalies(details, loadedReport, say);
            } else {
              const note = document.createElement('p'); note.textContent = say('完整质量报告不可用。', 'The full quality report is unavailable.'); details.append(note);
            }
          } catch (error) {
            if (!section.parentNode || !details.parentNode) return;
            const note = document.createElement('p'); note.textContent = say('无法加载完整质量报告：', 'Could not load the full quality report: ') + String(error).replace(/^(?:(?:WebUiInvokeError|Error):\s*)+/u, ''); details.append(note);
          } finally { loading = false; }
        })();
      });
    }
  }

  sub(say('来源与报告', 'Source and report'));
  const source = report?.source ?? digest?.source;
  if (source) {
    line(say('来源：', 'Source: ') + source.kind + ' · ' + source.id + (source.sourceUrl ? ' · ' + source.sourceUrl : ''));
    if (source.declaredTitle || source.declaredAuthor) line(say('来源声明：', 'Declared: ') + [source.declaredTitle, source.declaredAuthor].filter(Boolean).join(' / '));
  } else line(say('来源：未记录', 'Source: not recorded'));
  const identityConflict = report ? report.anomalies.some(item => item.type === 'identity_mismatch') : digest?.identityConflict === true;
  line(say('身份：', 'Identity: ') + identityText(book.identity, identityConflict, say));
  line(say('审查时间：', 'Reviewed at: ') + (summary.createdAt ?? say('未记录', 'not recorded')) + say('；规则版本：', '; rules: ') + (summary.rulesVersion ?? 'unknown'));
  line(say('报告 ID：', 'Report ID: ') + summary.reportId);
  line(say('质量审查不代表已经阅读，不改变阅读进度。', 'Quality review is not reading and does not change reading progress.'));
}

function appendAnomalies(container: HTMLElement, report: IntegrityReport, say: (zh: string, en: string) => string): void {
  for (const anomaly of report.anomalies.slice(0, 20)) renderAnomaly(container, anomaly, report, say);
  if (report.anomalies.length > 20) { const more = document.createElement('p'); more.textContent = say('其余异常已截限；完整数量见上方统计。', 'More anomalies are capped; see the totals above.'); container.append(more); }
}

function mergeSummary(reportSummary: IntegritySummary | undefined, stored: Partial<IntegritySummary> | undefined): IntegritySummary | undefined {
  const value = { ...(reportSummary ?? {}), ...(stored ?? {}) } as Partial<IntegritySummary>;
  return typeof value.state === 'string' && typeof value.reportId === 'string' ? value as IntegritySummary : undefined;
}

function identityText(identity: unknown, conflict: boolean, say: (zh: string, en: string) => string): string {
  if (conflict) return say('来源声明与目标身份存在不一致；不能视为已确认身份。', 'Source declaration conflicts with the target identity; identity is not confirmed.');
  if (identity && typeof identity === 'object') return say('已有身份记录；仍需独立核验，不能从 N0 推导身份已确认。', 'An identity record exists; independent verification is still required and N0 does not confirm identity.');
  return say('未提供独立身份确认。', 'No independent identity confirmation is available.');
}

function renderAnomaly(parent: HTMLElement, anomaly: IntegrityAnomaly, report: IntegrityReport, say: (zh: string, en: string) => string): void {
  const block = document.createElement('div'); block.className = 'bf-quality-anomaly'; parent.append(block);
  const label = anomalyLabels[anomaly.type];
  const p = document.createElement('p'); p.textContent = (label ? say(label[0], label[1]) : anomaly.type) + ' · ' + anomaly.severity + ' · ' + anomaly.status; block.append(p);
  const detail = document.createElement('small'); detail.textContent = anomaly.detail.slice(0, 400); block.append(detail);
  const evidence = report.evidence.filter(item => anomaly.evidenceIds.includes(item.id)).slice(0, 6);
  if (evidence.length) {
    const list = document.createElement('ul'); block.append(list);
    for (const item of evidence) { const li = document.createElement('li'); li.textContent = item.id + ' · ' + item.type + ' · ' + item.strength + ' · ' + item.value.slice(0, 200); list.append(li); }
  }
}
