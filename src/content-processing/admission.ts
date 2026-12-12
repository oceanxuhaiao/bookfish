/**
 * Single production admission decision for every acquisition route.
 *
 * The decision only answers "may these bytes stay on the shelf". Completeness,
 * identity and whole-book proof are deliberately separate: an unknown identity
 * or an unproven completeBook never becomes N4, and N3 is a readable partial
 * book, not a refusal.
 */
import { completeBookIsVerified, isImportableState, type CompleteBookStatus, type IntegrityState } from '../content-integrity/model.ts';

export type AdmissionState = IntegrityState | 'UNKNOWN';

export interface AdmissionIdentity {
  /** CONFIRMED / UNCONFIRMED / CONFLICTED (or an equivalent route status). */
  status?: string;
  /** exact / partial / unknown / conflicted, when the route records a match. */
  match?: string;
}

export interface AdmissionInput {
  /** Missing/UNKNOWN means the integrity review could not run. */
  state?: AdmissionState;
  quality?: 'clean' | 'warning' | 'partial';
  legacyBlocking?: boolean;
  identity?: AdmissionIdentity;
  completeBookStatus?: CompleteBookStatus;
}

export interface AdmissionDecision {
  importable: boolean;
  /** True only for N4. No other state, identity or proof gap blocks the shelf. */
  blocked: boolean;
  state: AdmissionState;
  reason: string;
  reasons: string[];
  identityIndependent: true;
  completeBookBlocks: false;
  completeBookStatus: CompleteBookStatus;
  labels: string[];
}

export function stateExplanation(state: AdmissionState): string {
  switch (state) {
    case 'N0_NORMAL': return '未发现明显异常；这不等于已证明全本';
    case 'N1_WARNING': return '只有轻微格式/结构提示，不影响正常阅读';
    case 'N2_UNCERTAIN': return '存在无法定性的结构异常，已保留正文并标记待复核';
    case 'N3_CONFIRMED_PARTIAL': return '有直接证据确认内容缺陷，正文仍可阅读，按部分/未确认保留';
    case 'N4_UNUSABLE': return '正文不可读或无法作为正常小说使用，拒绝入架并保留原件';
    default: return '完整性审查未完成；不伪装为 N0，也不自动判为 N4，保留正文并标记复核';
  }
}

export function assessAdmission(input: AdmissionInput): AdmissionDecision {
  const state: AdmissionState = input.state ?? 'UNKNOWN';
  const reasons: string[] = [];
  const labels: string[] = [];
  const blocked = state === 'N4_UNUSABLE';
  if (blocked) reasons.push('n4_unusable');
  else if (state === 'UNKNOWN') reasons.push('integrity_review_unavailable');
  else if (!isImportableState(state)) reasons.push('state_not_importable');
  else reasons.push('importable');

  if (state === 'N3_CONFIRMED_PARTIAL') labels.push('partial');
  else if (state === 'N2_UNCERTAIN') labels.push('needs_review');
  else if (state === 'N1_WARNING') labels.push('warning');
  else if (state === 'N0_NORMAL') labels.push('normal');
  else labels.push('review_unavailable');

  if (input.quality === 'partial') labels.push('text_partial');
  else if (input.quality === 'warning') labels.push('text_warning');
  if (input.legacyBlocking) labels.push('legacy_gate_rejected');
  if (input.identity?.status === 'CONFLICTED' || input.identity?.match === 'conflicted') labels.push('identity_conflicted');
  else if (input.identity?.status === 'UNCONFIRMED' || input.identity?.match === 'unknown') labels.push('identity_unconfirmed');
  else if (input.identity?.match === 'partial') labels.push('identity_partial');

  const completeBookStatus = input.completeBookStatus ?? 'UNVERIFIED';
  if (!completeBookIsVerified(completeBookStatus)) labels.push(completeBookStatus === 'CONFIRMED_INCOMPLETE' ? 'confirmed_incomplete' : 'completeness_unverified');

  // Identity, legacy quality issues and missing whole-book evidence are
  // recorded but never turn a readable N0–N3 file into a refusal.
  return {
    importable: !blocked,
    blocked,
    state,
    reason: reasons[0]!,
    reasons,
    identityIndependent: true,
    completeBookBlocks: false,
    completeBookStatus,
    labels: [...new Set(labels)],
  };
}
