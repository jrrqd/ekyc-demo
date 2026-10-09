import type { DocType, DocumentFields } from '../types';

export interface FieldSchema {
  key: string;
  label: string;
  required: boolean;
}

export const KTP_FIELDS: FieldSchema[] = [
  { key: 'nik', label: 'NIK', required: true },
  { key: 'nama', label: 'Full name', required: true },
  { key: 'tempat_lahir', label: 'Place of birth', required: false },
  { key: 'tanggal_lahir', label: 'Date of birth', required: true },
  { key: 'jenis_kelamin', label: 'Sex', required: true },
  { key: 'alamat', label: 'Address', required: true },
  { key: 'rt_rw', label: 'RT/RW', required: false },
  { key: 'kel_desa', label: 'Village', required: false },
  { key: 'kecamatan', label: 'District', required: false },
  { key: 'agama', label: 'Religion', required: false },
  { key: 'status_perkawinan', label: 'Marital status', required: false },
  { key: 'pekerjaan', label: 'Occupation', required: false },
  { key: 'kewarganegaraan', label: 'Citizenship', required: false },
  { key: 'berlaku_hingga', label: 'Valid until', required: false },
  { key: 'provinsi', label: 'Province', required: false },
  { key: 'kota', label: 'City', required: false },
];

export const PHILSYS_FIELDS: FieldSchema[] = [
  { key: 'pcn', label: 'PCN', required: true },
  { key: 'full_name', label: 'Full name', required: true },
  { key: 'date_of_birth', label: 'Date of birth', required: true },
  { key: 'sex', label: 'Sex', required: true },
  { key: 'address', label: 'Address', required: true },
  { key: 'nationality', label: 'Nationality', required: false },
  { key: 'blood_type', label: 'Blood type', required: false },
  { key: 'marital_status', label: 'Marital status', required: false },
];

export function fieldsFor(docType: DocType): FieldSchema[] {
  return docType === 'ktp' ? KTP_FIELDS : PHILSYS_FIELDS;
}

export function displayName(fields: DocumentFields, docType: DocType): string {
  if (docType === 'ktp') return String(fields.nama ?? '');
  return String(fields.full_name ?? '');
}

/** Mask a sensitive value for storage / display. Keeps ends, stars the middle. */
export function maskField(value: string | null | undefined, keep = 4): string {
  if (!value) return '';
  const v = value.replace(/\s+/g, '');
  if (v.length <= keep * 2) return '*'.repeat(Math.max(4, v.length));
  return v.slice(0, keep) + '*'.repeat(Math.max(4, v.length - keep * 2)) + v.slice(-keep);
}

export function maskDocument(fields: DocumentFields, docType: DocType): DocumentFields {
  const out: DocumentFields = { ...fields };
  if (docType === 'ktp') {
    if (out.nik) out.nik = maskField(String(out.nik), 4);
    if (out.alamat) out.alamat = maskField(String(out.alamat), 3);
  } else {
    if (out.pcn) out.pcn = maskField(String(out.pcn), 4);
    if (out.address) out.address = maskField(String(out.address), 3);
  }
  return out;
}

export interface NikCheck {
  ok: boolean;
  sex?: 'M' | 'F';
  birthDate?: string;
  reason?: string;
}

/**
 * Indonesian NIK: 16 digits. Positions 7-12 encode DDMMYY with day+40 for women.
 * Returns the decoded birth date as DD-MM-YYYY when valid.
 */
export function validateNik(nik: string, expectedDob?: string, expectedSex?: string): NikCheck {
  const digits = nik.replace(/\D/g, '');
  if (digits.length !== 16) {
    return { ok: false, reason: 'NIK must be 16 digits' };
  }
  let day = parseInt(digits.slice(6, 8), 10);
  const month = parseInt(digits.slice(8, 10), 10);
  const year2 = parseInt(digits.slice(10, 12), 10);
  let sex: 'M' | 'F' = 'M';
  if (day > 40) {
    sex = 'F';
    day -= 40;
  }
  if (day < 1 || day > 31 || month < 1 || month > 12) {
    return { ok: false, reason: 'NIK date segment is invalid' };
  }
  const fullYear = year2 >= 50 ? 1900 + year2 : 2000 + year2;
  const birthDate = `${pad2(day)}-${pad2(month)}-${fullYear}`;

  if (expectedDob) {
    const norm = normalizeDate(expectedDob);
    const nikNorm = normalizeDate(birthDate);
    if (norm && nikNorm && norm !== nikNorm) {
      return { ok: false, sex, birthDate, reason: 'NIK date does not match date of birth' };
    }
  }
  if (expectedSex) {
    const s = expectedSex.toUpperCase();
    // Match whole tokens only. A naive includes('M') would hit PEREMPUAN.
    const wantF =
      /\b(P|F|FEMALE|WOMAN|PEREMPUAN)\b/.test(s) || s === 'P' || s === 'F';
    const wantM =
      /\b(L|M|MALE|MAN|PRIA|LAKI(?:-LAKI)?)\b/.test(s) || s === 'L' || s === 'M';
    if (wantF && !wantM && sex !== 'F') {
      return { ok: false, sex, birthDate, reason: 'NIK sex does not match' };
    }
    if (wantM && !wantF && sex !== 'M') {
      return { ok: false, sex, birthDate, reason: 'NIK sex does not match' };
    }
  }
  return { ok: true, sex, birthDate };
}

export function validatePcn(pcn: string): { ok: boolean; reason?: string } {
  const digits = pcn.replace(/\D/g, '');
  // PhilSys PCN is commonly 16 digits (sometimes printed with spaces/dashes).
  if (digits.length < 12 || digits.length > 16) {
    return { ok: false, reason: 'PCN should be 12 to 16 digits' };
  }
  return { ok: true };
}

export function validateDocument(
  docType: DocType,
  fields: DocumentFields,
): { ok: boolean; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  for (const f of fieldsFor(docType)) {
    if (f.required && !String(fields[f.key] ?? '').trim()) {
      errors[f.key] = 'Required';
    }
  }
  if (docType === 'ktp' && fields.nik) {
    const check = validateNik(
      String(fields.nik),
      fields.tanggal_lahir ? String(fields.tanggal_lahir) : undefined,
      fields.jenis_kelamin ? String(fields.jenis_kelamin) : undefined,
    );
    if (!check.ok && check.reason) errors.nik = check.reason;
  }
  if (docType === 'philsys' && fields.pcn) {
    const check = validatePcn(String(fields.pcn));
    if (!check.ok && check.reason) errors.pcn = check.reason;
  }
  if (docType === 'ktp' && fields.berlaku_hingga) {
    const v = String(fields.berlaku_hingga).toUpperCase();
    if (!v.includes('SEUMUR') && !v.includes('HIDUP')) {
      const exp = parseLooseDate(v);
      if (exp && exp.getTime() < Date.now()) {
        errors.berlaku_hingga = 'Document appears expired';
      }
    }
  }
  return { ok: Object.keys(errors).length === 0, errors };
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** Normalize DD-MM-YYYY / YYYY-MM-DD / DD/MM/YYYY to YYYY-MM-DD. */
export function normalizeDate(raw: string): string | null {
  const s = raw.trim().replace(/\//g, '-');
  const m1 = /^(\d{2})-(\d{2})-(\d{4})$/.exec(s);
  if (m1) return `${m1[3]}-${m1[2]}-${m1[1]}`;
  const m2 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m2) return s;
  return null;
}

function parseLooseDate(raw: string): Date | null {
  const norm = normalizeDate(raw);
  if (!norm) return null;
  const d = new Date(`${norm}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}
