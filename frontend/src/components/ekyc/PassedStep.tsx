import type { MatchResult } from '../../types';
import { FaceMatchCard } from './FaceMatchCard';

export function PassedStep({
  onContinue,
  match,
  idPortraitUrl,
  selfieUrl,
}: {
  onContinue: () => void;
  match: MatchResult | null;
  idPortraitUrl: string | null;
  selfieUrl: string | null;
}) {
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
      <FaceMatchCard
        idPortraitUrl={idPortraitUrl}
        selfieUrl={selfieUrl}
        match={match}
      />
      <button type="button" className="primary block" onClick={onContinue}>
        Continue
      </button>
    </div>
  );
}
