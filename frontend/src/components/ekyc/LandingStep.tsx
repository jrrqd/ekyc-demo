export function LandingStep({
  onStart,
  onLivenessOnly,
}: {
  onStart: () => void;
  onLivenessOnly: () => void;
}) {
  return (
    <div className="step-card landing-step">
      <p className="eyebrow">Identity check</p>
      <h1>Verify your identity in a few minutes</h1>
      <p className="lede">
        Upload a national ID, confirm your details, then complete a short face
        check. A person on our team reviews every submission.
      </p>
      <ul className="bullet-list">
        <li>Indonesian KTP or Philippine PhilSys ID</li>
        <li>ID text is read by MiniMax vision. The image is sent for OCR only.</li>
        <li>Selfies and the ID image are stored for up to 7 days for human review. You can delete them any time.</li>
        <li>Face matching and liveness run on your device.</li>
      </ul>
      <button type="button" className="primary block" onClick={onStart}>
        Verify my identity
      </button>
      <button type="button" className="ghost block" onClick={onLivenessOnly}>
        Liveness only
      </button>
    </div>
  );
}
