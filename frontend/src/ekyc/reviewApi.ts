import { apiUrl } from '../session/api';
import type { AuditEntry, CaseRecord, QueueItem } from '../types';

export function apiReviewUrl(path: string): string {
  return apiUrl(`/api/review${path.startsWith('/') ? path : `/${path}`}`);
}

export async function reviewLogin(displayName: string, passcode: string): Promise<string> {
  const r = await fetch(apiReviewUrl('/login'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ displayName, passcode }),
  });
  if (!r.ok) throw new Error(r.status === 401 ? 'Invalid passcode' : `Login failed (${r.status})`);
  const body = (await r.json()) as { displayName: string };
  return body.displayName;
}

export async function reviewLogout(): Promise<void> {
  await fetch(apiReviewUrl('/logout'), { method: 'POST', credentials: 'include' });
}

export async function reviewMe(): Promise<string | null> {
  const r = await fetch(apiReviewUrl('/me'), { credentials: 'include' });
  if (r.status === 401) return null;
  if (!r.ok) throw new Error(`Session check failed (${r.status})`);
  const body = (await r.json()) as { displayName: string };
  return body.displayName;
}

export async function fetchQueue(status: 'pending' | 'decided' | 'all'): Promise<QueueItem[]> {
  const r = await fetch(apiReviewUrl(`/queue?status=${status}`), { credentials: 'include' });
  if (!r.ok) throw new Error(`Queue failed (${r.status})`);
  const body = (await r.json()) as { items: QueueItem[] };
  return body.items;
}

export async function fetchReviewCase(caseId: string): Promise<CaseRecord> {
  const r = await fetch(apiReviewUrl(`/cases/${encodeURIComponent(caseId)}`), {
    credentials: 'include',
  });
  if (!r.ok) throw new Error(`Case failed (${r.status})`);
  return (await r.json()) as CaseRecord;
}

export async function decideTask(
  taskId: string,
  decision: 'approved' | 'rejected',
  reason?: string,
): Promise<void> {
  const r = await fetch(apiReviewUrl(`/tasks/${encodeURIComponent(taskId)}/decision`), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ decision, reason }),
  });
  if (!r.ok) throw new Error(`Decision failed (${r.status})`);
}

export async function deleteReviewCase(caseId: string): Promise<void> {
  const r = await fetch(apiReviewUrl(`/cases/${encodeURIComponent(caseId)}`), {
    method: 'DELETE',
    credentials: 'include',
  });
  if (!r.ok) throw new Error(`Delete failed (${r.status})`);
}

export async function fetchAudit(): Promise<AuditEntry[]> {
  const r = await fetch(apiReviewUrl('/audit'), { credentials: 'include' });
  if (!r.ok) throw new Error(`Audit failed (${r.status})`);
  const body = (await r.json()) as { items: AuditEntry[] };
  return body.items;
}
