import { apiUrl } from '../session/api';
import type { DocType, DocumentFields } from '../types';

export interface OcrResponse {
  docType: DocType;
  fields: DocumentFields;
  warnings: string[];
}

export function apiOcrUrl(): string {
  return apiUrl('/api/ocr');
}

export async function runOcr(docType: DocType, imageDataUrl: string): Promise<OcrResponse> {
  const r = await fetch(apiOcrUrl(), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ docType, image: imageDataUrl }),
  });
  if (!r.ok) {
    const detail = await r.text().catch(() => '');
    throw new Error(detail || `OCR failed (${r.status})`);
  }
  return (await r.json()) as OcrResponse;
}
