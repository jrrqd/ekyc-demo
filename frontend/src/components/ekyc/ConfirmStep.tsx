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
        For final confirmation, accept the terms and sign with your face. A
        person on our team will then verify your submission.
      </p>
      <label className="checkbox-row">
        <input
          type="checkbox"
          checked={agreed}
          onChange={(e) => setAgreed(e.target.checked)}
        />
        <span>
          I agree to the demo terms. My ID image was sent to MiniMax for OCR. My
          ID image and selfies may be stored for up to 7 days for human review,
          and I can delete them any time.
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
