import { useState } from 'react';

export function ConfirmStep({
  onConfirm,
  busy,
}: {
  onConfirm: () => void;
  busy: boolean;
}) {
  const [agreed, setAgreed] = useState(false);

  return (
    <div className="step-card center-card">
      <div className="success-mark" aria-hidden="true">
        ✓
      </div>
      <h1>Your identity is ready for review</h1>
      <p className="lede">
        This is a sample scenario for when face matching or liveness fails and
        manual verification is needed. Accept the terms and sign with your face
        so a person can review your submission.
      </p>
      <label className="checkbox-row">
        <input
          type="checkbox"
          checked={agreed}
          onChange={(e) => setAgreed(e.target.checked)}
        />
        <span>
          I agree to the demo terms. My ID image is processed on the backend to
          read the text and is not stored for that step. I can delete any review
          photos any time.
        </span>
      </label>
      <button
        type="button"
        className="primary block"
        disabled={!agreed || busy}
        onClick={onConfirm}
      >
        {busy ? 'Opening camera…' : 'Confirm with my face'}
      </button>
    </div>
  );
}
