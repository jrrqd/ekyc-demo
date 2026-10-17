import type { MatchResult } from '../../types';

/** Side-by-side ID portrait vs live selfie with a cosine similarity meter. */
export function FaceMatchCard({
  idPortraitUrl,
  selfieUrl,
  match,
}: {
  idPortraitUrl: string | null;
  selfieUrl: string | null;
  match: MatchResult | null;
}) {
  if (!idPortraitUrl && !selfieUrl) return null;

  const pct = match ? Math.round(Math.max(0, Math.min(1, match.score)) * 100) : null;
  const band = match?.band ?? null;

  return (
    <div className="face-match-card">
      <div className="face-match-pair">
        <figure>
          {idPortraitUrl ? (
            <img src={idPortraitUrl} alt="ID portrait" />
          ) : (
            <div className="face-match-empty">No ID face</div>
          )}
          <figcaption>ID photo</figcaption>
        </figure>
        <figure>
          {selfieUrl ? (
            <img src={selfieUrl} alt="Live selfie" />
          ) : (
            <div className="face-match-empty">No selfie</div>
          )}
          <figcaption>Live selfie</figcaption>
        </figure>
      </div>
      {pct != null && (
        <div className={`face-match-meter ${band ?? ''}`}>
          <div className="face-match-meter-label">
            <span>Face match</span>
            <strong>{pct}%</strong>
          </div>
          <div className="face-match-bar" aria-hidden="true">
            <div className="face-match-bar-fill" style={{ width: `${pct}%` }} />
          </div>
        </div>
      )}
    </div>
  );
}
