export function PassedStep({ onContinue }: { onContinue: () => void }) {
  return (
    <div className="step-card center-card">
      <div className="success-mark" aria-hidden="true">
        ✓
      </div>
      <h1>Liveness check passed</h1>
      <p className="lede">
        You followed the prompts and look like a live person. Next, confirm with
        your face and accept the terms.
      </p>
      <button type="button" className="primary block" onClick={onContinue}>
        Continue
      </button>
    </div>
  );
}
