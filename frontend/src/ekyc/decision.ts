import type { DocumentResult, EkycDecision, MatchResult, Verdict } from '../types';
import { validateDocument } from './documents';

export interface DecisionInput {
  document: DocumentResult;
  match: MatchResult | null;
  livenessVerdict: Verdict | null;
  confirmMatched: boolean;
}

export interface DecisionBreakdown {
  document: 'pass' | 'fail';
  match: 'pass' | 'review' | 'fail' | 'missing';
  liveness: 'pass' | 'review' | 'fail' | 'missing';
  confirm: 'pass' | 'fail';
  overall: EkycDecision;
}

export function decide(input: DecisionInput): DecisionBreakdown {
  const docCheck = validateDocument(input.document.docType, input.document.fields);
  const qualityOk = input.document.quality?.ok !== false;
  const document: DecisionBreakdown['document'] =
    docCheck.ok && qualityOk && !input.document.warnings.includes('hard_fail')
      ? 'pass'
      : 'fail';

  let match: DecisionBreakdown['match'] = 'missing';
  if (input.match) {
    if (input.match.band === 'accept') match = 'pass';
    else if (input.match.band === 'review') match = 'review';
    else match = 'fail';
  }

  let liveness: DecisionBreakdown['liveness'] = 'missing';
  if (input.livenessVerdict === 'genuine') liveness = 'pass';
  else if (input.livenessVerdict === 'review') liveness = 'review';
  else if (input.livenessVerdict) liveness = 'fail';

  const confirm: DecisionBreakdown['confirm'] = input.confirmMatched ? 'pass' : 'fail';

  let overall: EkycDecision = 'approved';
  if (
    document === 'fail' ||
    match === 'fail' ||
    liveness === 'fail' ||
    confirm === 'fail' ||
    match === 'missing' ||
    liveness === 'missing'
  ) {
    overall = 'rejected';
  } else if (
    match === 'review' ||
    liveness === 'review' ||
    input.document.edited ||
    (input.document.warnings?.length ?? 0) > 0
  ) {
    overall = 'review';
  }

  return { document, match, liveness, confirm, overall };
}
