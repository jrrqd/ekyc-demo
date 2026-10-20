import { useRef, useState } from 'react';
import type { DocType } from '../../types';
import { prepareIdImage } from '../../ekyc/imagePrep';

export function UploadStep({
  docType,
  onDocType,
  onReady,
  onBack,
}: {
  docType: DocType;
  onDocType: (t: DocType) => void;
  onReady: (
    dataUrl: string,
    quality: { blur: number; glare: number; ok: boolean },
    ocrDataUrl: string,
  ) => void;
  onBack: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [quality, setQuality] = useState<{ blur: number; glare: number; ok: boolean } | null>(
    null,
  );
  const [ocrPreview, setOcrPreview] = useState<string | null>(null);

  async function handleFile(file: File | null) {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const prepared = await prepareIdImage(file);
      setPreview(prepared.dataUrl);
      setOcrPreview(prepared.ocrDataUrl);
      setQuality(prepared.quality);
      if (!prepared.quality.ok) {
        setError(
          prepared.quality.blur < 40
            ? 'The photo looks blurry. Retake it in better light.'
            : 'Too much glare on the card. Tilt it slightly and retake.',
        );
        // Stay on this step so the user can retake or override.
        return;
      }
      onReady(prepared.dataUrl, prepared.quality, prepared.ocrDataUrl);
    } catch {
      setError('Could not read that image. Try another photo.');
      setPreview(null);
      setOcrPreview(null);
      setQuality(null);
    } finally {
      setBusy(false);
    }
  }

  function useAnyway() {
    if (!preview || !quality || !ocrPreview) return;
    onReady(preview, quality, ocrPreview);
  }

  function retake() {
    setPreview(null);
    setOcrPreview(null);
    setQuality(null);
    setError(null);
    cameraRef.current?.click();
  }

  return (
    <div className="step-card">
      <h1>Upload your ID</h1>
      <p className="lede">Take a clear photo of the front of your card.</p>

      <div className="doc-tabs" role="tablist" aria-label="Document type">
        <button
          type="button"
          role="tab"
          aria-selected={docType === 'ktp'}
          className={docType === 'ktp' ? 'active' : ''}
          onClick={() => onDocType('ktp')}
        >
          Indonesian KTP
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={docType === 'philsys'}
          className={docType === 'philsys' ? 'active' : ''}
          onClick={() => onDocType('philsys')}
        >
          PhilSys ID
        </button>
      </div>

      <div
        className="dropzone"
        role="button"
        tabIndex={0}
        onClick={() => {
          if (!preview) inputRef.current?.click();
        }}
        onKeyDown={(e) => {
          if (!preview && (e.key === 'Enter' || e.key === ' ')) inputRef.current?.click();
        }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          void handleFile(e.dataTransfer.files[0] ?? null);
        }}
      >
        {preview ? (
          <img src={preview} alt="ID preview" className="id-preview" />
        ) : (
          <>
            <div className="dropzone-icon" aria-hidden="true">
              ↑
            </div>
            <p>Upload {docType === 'ktp' ? 'KTP' : 'PhilSys'} photo</p>
            <p className="muted">JPEG or PNG, under 5 MB</p>
          </>
        )}
      </div>

      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => void handleFile(e.target.files?.[0] ?? null)}
      />
      <input
        ref={cameraRef}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        onChange={(e) => void handleFile(e.target.files?.[0] ?? null)}
      />

      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}

      <div className="actions-row sticky-actions">
        <button type="button" className="ghost" onClick={onBack} disabled={busy}>
          Back
        </button>
        {preview && quality && !quality.ok ? (
          <>
            <button type="button" className="ghost" disabled={busy} onClick={retake}>
              Retake
            </button>
            <button type="button" className="primary" disabled={busy} onClick={useAnyway}>
              Use photo anyway
            </button>
          </>
        ) : (
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => cameraRef.current?.click()}
          >
            {busy ? 'Working…' : 'Take photo'}
          </button>
        )}
      </div>
    </div>
  );
}
