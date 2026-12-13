/**
 * Product-facing integrity service. Every route funnels through here so the
 * state, report id, cache and token budget are consistent.
 */
import { adjudicateReport, type AdjudicationOptions } from './adjudicate.ts';
import { verifyChapterCatalog, verifyDirectText, verifyEngineVerdict, verifyFinalizedBook, verifyUnusableSource, type ChapterEvidenceInput, type DirectTextInput, type EngineVerdictInput, type FinalizedBookInput, type UnusableInput } from './adapters.ts';
import { integrityCacheDir, taskIntegritySummary, writeIntegrityReport } from './store.ts';
import { recomputeState } from './verify.ts';
import { mainSessionTokenUsage, summarize, type IntegrityReport, type IntegritySummary } from './model.ts';

export interface IntegrityServiceOptions {
  /** Report directory, e.g. <dataDir>/bookfish/content-integrity. */
  dir: string;
  /** Optional model seam. Absent means deterministic-only (UNCERTAIN stays UNCERTAIN). */
  adjudication?: Omit<AdjudicationOptions, 'cacheDir'> & { cacheDir?: string };
  /** Optional main-session review hook; must never block a readable import. */
  onReport?: (report: IntegrityReport, summary: IntegrityAttach['summary'], snippets?: ReadonlyMap<string, { firstLine: string; tail: string }>) => IntegrityAttach['summary'] | void | Promise<IntegrityAttach['summary'] | void>;
  /**
   * Explicit route selection: defer model review to the host main session.
   * No in-process cognition call is attempted, so the same anomaly group is
   * never sent to two model routes and no meaningless cognition failure record
   * is produced.
   */
  mainSessionReview?: boolean;
}

export interface IntegrityAttach {
  report: IntegrityReport;
  summary: IntegritySummary & { reportPath: string; reportSha256: string };
}

export class ContentIntegrityService {
  readonly cacheDir: string;
  constructor(readonly options: IntegrityServiceOptions) {
    this.cacheDir = options.adjudication?.cacheDir ?? integrityCacheDir(options.dir);
  }

  /** Synchronous deterministic path for Library transactions. Model review is queued. */
  attachSync(report: IntegrityReport, snippets?: ReadonlyMap<string, { firstLine: string; tail: string }>): IntegrityAttach {
    recomputeState(report);
    if (this.options.mainSessionReview) report.tokenUsage = mainSessionTokenUsage(report);
    report.summary = summarize(report);
    const stored = writeIntegrityReport({ dir: this.options.dir }, report);
    let summary = taskIntegritySummary(report, stored);
    if (this.options.onReport) {
      try {
        const result = this.options.onReport(report, summary, snippets);
        if (result && typeof (result as Promise<unknown>).then === 'function') {
          // Queue adapters should be synchronous. Async adapters remain advisory;
          // observe rejection so it never becomes an unhandled process failure.
          void Promise.resolve(result).catch(() => {});
        } else if (result) summary = result as IntegrityAttach['summary'];
      } catch {
        // Review notification is advisory: a failed queue must not block a readable import.
      }
    }
    return { report, summary };
  }

  verifyDirectSync(input: DirectTextInput): IntegrityAttach {
    const { report, snippets } = verifyDirectText(input);
    return this.attachSync(report, snippets);
  }

  verifyFinalizedSync(input: FinalizedBookInput): IntegrityAttach {
    return this.attachSync(verifyFinalizedBook(input));
  }

  private async finish(report: IntegrityReport, snippets?: ReadonlyMap<string, { firstLine: string; tail: string }>): Promise<IntegrityAttach> {
    recomputeState(report);
    if (this.options.adjudication) {
      await adjudicateReport(report, { ...this.options.adjudication, ...(snippets ? { snippets } : {}), cacheDir: this.cacheDir });
    } else if (this.options.mainSessionReview) {
      // Main-session route: the host owns context, model and budget. BookFish
      // cannot observe the real token counts, so they are marked unavailable
      // rather than written as measured zero. Cases are offered after storage.
      report.tokenUsage = mainSessionTokenUsage(report);
      report.summary = summarize(report);
    } else {
      // Explicitly record that no model was available; ambiguity remains UNCERTAIN.
      await adjudicateReport(report, snippets ? { snippets } : {});
    }
    const stored = writeIntegrityReport({ dir: this.options.dir }, report);
    let summary = taskIntegritySummary(report, stored);
    if (this.options.onReport) {
      try { const next = await this.options.onReport(report, summary, snippets); if (next) summary = next; }
      catch { /* main-session review is advisory; it must not block the import */ }
    }
    return { report, summary };
  }

  async verifyDirect(input: DirectTextInput): Promise<IntegrityAttach> {
    const { report, snippets } = verifyDirectText(input);
    return this.finish(report, snippets);
  }

  async verifyUnusable(input: UnusableInput): Promise<IntegrityAttach> {
    return this.finish(verifyUnusableSource(input));
  }

  async verifyChapter(input: ChapterEvidenceInput): Promise<IntegrityAttach> {
    return this.finish(verifyChapterCatalog(input));
  }

  async verifyFinalized(input: FinalizedBookInput): Promise<IntegrityAttach> {
    return this.finish(verifyFinalizedBook(input));
  }

  async verifyEngine(input: EngineVerdictInput): Promise<IntegrityAttach> {
    return this.finish(verifyEngineVerdict(input));
  }
}
