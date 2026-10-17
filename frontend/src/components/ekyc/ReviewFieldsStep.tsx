import { useMemo, useState } from 'react';
import type { DocType, DocumentFields } from '../../types';
import { fieldsFor, validateDocument } from '../../ekyc/documents';

export function ReviewFieldsStep({
  docType,
  fields,
  loading,
  ocrError,
  idPreviewUrl,
  idPortraitUrl,
  onChange,
  onContinue,
  onBack,
}: {
  docType: DocType;
  fields: DocumentFields;
  loading: boolean;
  ocrError: string | null;
  idPreviewUrl: string | null;
  idPortraitUrl: string | null;
  onChange: (next: DocumentFields, edited: boolean) => void;
  onContinue: () => void;
  onBack: () => void;
}) {
  const schema = useMemo(() => fieldsFor(docType), [docType]);
  const [touched, setTouched] = useState(false);
  const check = validateDocument(docType, fields);

  return (
    <div className="step-card">
      <h1>Check your details</h1>
      <p className="lede">
        {loading
          ? 'Reading your ID…'
          : 'We filled these from your ID. Fix anything that looks wrong.'}
      </p>

      {(idPreviewUrl || idPortraitUrl) && (
        <div className={`id-scan-preview ${loading ? 'scanning' : ''}`}>
          {idPreviewUrl && (
            <div className="id-scan-full">
              <img src={idPreviewUrl} alt="Uploaded ID" />
              {loading && <div className="id-scan-line" aria-hidden="true" />}
            </div>
          )}
          {idPortraitUrl && (
            <img src={idPortraitUrl} alt="ID portrait" className="id-scan-portrait" />
          )}
        </div>
      )}

      {ocrError && (
        <p className="notice" role="alert">
          {ocrError} You can still type the fields by hand.
        </p>
      )}

      {loading ? (
        <div className="skeleton-form" aria-busy="true" aria-label="Loading">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="skeleton-row" />
          ))}
        </div>
      ) : (
        <form
          className="field-form"
          onSubmit={(e) => {
            e.preventDefault();
            setTouched(true);
            if (check.ok) onContinue();
          }}
        >
          {schema.map((f) => (
            <label key={f.key} className="field">
              <span className="field-label">
                {f.label}
                {f.required ? ' *' : ''}
              </span>
              <input
                value={String(fields[f.key] ?? '')}
                onChange={(e) => {
                  onChange({ ...fields, [f.key]: e.target.value }, true);
                }}
                autoComplete="off"
              />
              {touched && check.errors[f.key] ? (
                <span className="field-error">{check.errors[f.key]}</span>
              ) : null}
            </label>
          ))}

          <div className="actions-row sticky-actions">
            <button type="button" className="ghost" onClick={onBack}>
              Back
            </button>
            <button type="submit" className="primary" disabled={!check.ok && touched}>
              Continue
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
