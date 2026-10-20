import { apiUrl } from '../session/api';
import type { DocType, DocumentFields } from '../types';

export interface OcrResponse {
  docType: DocType;
  fields: DocumentFields;
  warnings: string[];
}

const FRIENDLY =
  'We could not read your ID right now. Type your details below, or retake the photo.';

export function apiOcrUrl(): string {
  return apiUrl('/api/ocr');
}

/** Map a backend detail code to user-facing copy. Never forwards raw text. */
export function ocrErrorMessage(status: number, detail: string): string {
  const code = detail.trim().toLowerCase();
  if (status === 429 || code === 'rate limit') {
    return 'Too many attempts. Wait a moment and try again, or type the fields by hand.';
  }
  if (status === 503 || code.includes('not configured')) {
    return 'ID reading is temporarily unavailable. Type your details below.';
  }
  if (status === 504 || code === 'ocr_timeout') {
    return 'Reading your ID took too long. Type your details below, or retake the photo.';
  }
  if (status === 502 || code === 'ocr_unavailable') {
    return FRIENDLY;
  }
  return FRIENDLY;
}

function parseDetail(body: string): string {
  try {
    const parsed: unknown = JSON.parse(body);
    if (
      parsed &&
      typeof parsed === 'object' &&
      'detail' in parsed &&
      typeof (parsed as { detail: unknown }).detail === 'string'
    ) {
      return (parsed as { detail: string }).detail;
    }
  } catch {
    /* ignore */
  }
  return '';
}

export async function runOcr(docType: DocType, imageDataUrl: string): Promise<OcrResponse> {
  const r = await fetch(apiOcrUrl(), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ docType, image: imageDataUrl }),
  });
  if (!r.ok) {
    const raw = await r.text().catch(() => '');
    throw new Error(ocrErrorMessage(r.status, parseDetail(raw)));
  }
  return (await r.json()) as OcrResponse;
}
