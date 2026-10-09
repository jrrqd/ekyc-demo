import { describe, it, expect } from 'vitest';
import { decide } from '../decision';
import type { DocumentResult, MatchResult } from '../../types';

const goodDoc: DocumentResult = {
  docType: 'ktp',
  fields: {
    nik: '3273015708900002',
    nama: 'SITI',
    tanggal_lahir: '17-08-1990',
    jenis_kelamin: 'PEREMPUAN',
    alamat: 'JL',
    berlaku_hingga: 'SEUMUR HIDUP',
  },
  warnings: [],
  edited: false,
  quality: { blur: 100, glare: 0.01, ok: true },
};

const goodMatch: MatchResult = {
  score: 0.55,
  band: 'accept',
  thresholdAccept: 0.42,
  thresholdReview: 0.32,
};

describe('decide', () => {
  it('approves a clean run', () => {
    const d = decide({
      document: goodDoc,
      match: goodMatch,
      livenessVerdict: 'genuine',
      confirmMatched: true,
    });
    expect(d.overall).toBe('approved');
  });

  it('reviews when the user edited a field', () => {
    const d = decide({
      document: { ...goodDoc, edited: true },
      match: goodMatch,
      livenessVerdict: 'genuine',
      confirmMatched: true,
    });
    expect(d.overall).toBe('review');
  });

  it('rejects when face match fails', () => {
    const d = decide({
      document: goodDoc,
      match: { ...goodMatch, score: 0.1, band: 'reject' },
      livenessVerdict: 'genuine',
      confirmMatched: true,
    });
    expect(d.overall).toBe('rejected');
  });

  it('rejects when confirm face does not match', () => {
    const d = decide({
      document: goodDoc,
      match: goodMatch,
      livenessVerdict: 'genuine',
      confirmMatched: false,
    });
    expect(d.overall).toBe('rejected');
  });
});
