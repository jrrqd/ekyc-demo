import { apiUrl } from '../session/api';
import type { CaseRecord, DocType, DocumentFields, EkycDecision, Verdict } from '../types';

export function apiCasesUrl(): string {
  return apiUrl('/api/cases');
}

export function apiCaseByTokenUrl(token: string): string {
  return `${apiCasesUrl()}/by-token/${encodeURIComponent(token)}`;
}

export function apiCaseMediaUrl(caseId: string, name: string, token?: string): string {
  const base = `${apiCasesUrl()}/${encodeURIComponent(caseId)}/media/${encodeURIComponent(name)}`;
  return token ? `${base}?token=${encodeURIComponent(token)}` : base;
}

export interface CreateCaseInput {
  docType: DocType;
  automatedDecision: EkycDecision;
  matchScore?: number;
  livenessVerdict?: Verdict;
  livenessScore?: number;
  document?: DocumentFields;
  signals?: unknown;
  pad?: unknown;
  challenges?: unknown;
  session?: unknown;
  images: {
    id_full?: string;
    id_portrait?: string;
    selfie_0?: string;
    selfie_1?: string;
    selfie_2?: string;
    selfie_3?: string;
    confirm?: string;
  };
}

export async function createCase(
  input: CreateCaseInput,
): Promise<{ caseId: string; token: string }> {
  const r = await fetch(apiCasesUrl(), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!r.ok) throw new Error(`Could not submit case (${r.status})`);
  return (await r.json()) as { caseId: string; token: string };
}

export async function fetchCaseByToken(token: string): Promise<CaseRecord> {
  const r = await fetch(apiCaseByTokenUrl(token));
  if (!r.ok) throw new Error(`Case not found (${r.status})`);
  return (await r.json()) as CaseRecord;
}

export async function deleteCaseByToken(token: string): Promise<void> {
  const r = await fetch(apiCaseByTokenUrl(token), { method: 'DELETE' });
  if (!r.ok) throw new Error(`Could not delete case (${r.status})`);
}
