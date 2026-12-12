import { ContentIntegrityService, type IntegrityAttach, type IntegrityServiceOptions } from '../content-integrity/service.ts';
import type { DirectTextInput, FinalizedBookInput } from '../content-integrity/adapters.ts';
import { assessAdmission, type AdmissionDecision } from './admission.ts';

export type { DirectTextInput, FinalizedBookInput } from '../content-integrity/adapters.ts';
export * from './admission.ts';
export interface ProcessedContent extends IntegrityAttach { admission: AdmissionDecision }
export type ContentProcessorOptions = { service: ContentIntegrityService } | IntegrityServiceOptions;

/** One local scan and one persisted report; entry adapters supply facts only. */
export class ContentProcessor {
  readonly service: ContentIntegrityService;
  constructor(options: ContentProcessorOptions) {
    this.service = 'service' in options ? options.service : new ContentIntegrityService(options);
  }
  private result(attachment: IntegrityAttach): ProcessedContent {
    return { ...attachment, admission: assessAdmission({ state: attachment.report.state, completeBookStatus: attachment.report.completeBookStatus }) };
  }
  processDirect(input: DirectTextInput): ProcessedContent { return this.result(this.service.verifyDirectSync(input)); }
  processFinalized(input: FinalizedBookInput): ProcessedContent { return this.result(this.service.verifyFinalizedSync(input)); }
}
