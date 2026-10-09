import { describe, it, expect } from 'vitest';
import {
  validateNik,
  validatePcn,
  validateDocument,
  maskField,
  maskDocument,
} from '../documents';

describe('validateNik', () => {
  // NIK with day 57 (= 17 + 40) for a woman born 17-08-1990.
  const nik = '3273015708900002';

  it('accepts a well-formed female NIK', () => {
    const r = validateNik(nik, '17-08-1990', 'PEREMPUAN');
    expect(r.ok).toBe(true);
    expect(r.sex).toBe('F');
    expect(r.birthDate).toBe('17-08-1990');
  });

  it('rejects wrong length', () => {
    expect(validateNik('123').ok).toBe(false);
  });

  it('rejects a DOB mismatch', () => {
    const r = validateNik(nik, '01-01-1990', 'PEREMPUAN');
    expect(r.ok).toBe(false);
  });
});

describe('validatePcn', () => {
  it('accepts 16 digits', () => {
    expect(validatePcn('1234-5678-9012-3456').ok).toBe(true);
  });
  it('rejects too short', () => {
    expect(validatePcn('123').ok).toBe(false);
  });
});

describe('maskField', () => {
  it('keeps ends and stars the middle', () => {
    expect(maskField('3273015708900002', 4)).toBe('3273********0002');
  });
});

describe('validateDocument', () => {
  it('requires KTP core fields', () => {
    const r = validateDocument('ktp', { nama: 'A' });
    expect(r.ok).toBe(false);
    expect(r.errors.nik).toBeTruthy();
  });

  it('accepts a complete KTP', () => {
    const r = validateDocument('ktp', {
      nik: '3273015708900002',
      nama: 'SITI',
      tanggal_lahir: '17-08-1990',
      jenis_kelamin: 'PEREMPUAN',
      alamat: 'JL MERDEKA',
      berlaku_hingga: 'SEUMUR HIDUP',
    });
    expect(r.ok).toBe(true);
  });

  it('masks NIK in stored documents', () => {
    const m = maskDocument({ nik: '3273015708900002', nama: 'SITI' }, 'ktp');
    expect(m.nik).toContain('*');
    expect(m.nama).toBe('SITI');
  });
});
