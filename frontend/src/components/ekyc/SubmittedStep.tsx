import type { DecisionBreakdown } from '../../ekyc/decision';
import type { MatchResult, Verdict } from '../../types';
import { FaceMatchCard } from './FaceMatchCard';

export function SubmittedStep({
  decision,
  match,
  livenessVerdict,
  caseLink,
  idPortraitUrl,
  selfieUrl,
  onDone,
}: {
  decision: DecisionBreakdown;
  match: MatchResult | null;
  livenessVerdict: Verdict | null;
  caseLink: string | null;
  idPortraitUrl: string | null;
  selfieUrl: string | null;
  onDone: () => void;
}) {
  return (
    <div className="step-card">
      <div className="status-banner pending">
        <strong>Submitted for human review</strong>
        <p>
          Sample scenario: when face matching or liveness fails, a person
          confirms your verification manually.
        </p>
      </div>

      <h1>Automated checks</h1>
      <p className="lede">
        These scores are advisory for the reviewer. In a real fail path, the
        final decision is always human.
      </p>

      <FaceMatchCard
        idPortraitUrl={idPortraitUrl}
        selfieUrl={selfieUrl}
        match={match}
      />

      <div className="check-cards">
        <CheckCard
          title="Document"
          status={decision.document}
          detail="Required fields, NIK or PCN format, image quality"
        />
        <CheckCard
          title="Face match"
          status={decision.match === 'missing' ? 'fail' : decision.match}
          detail={
            match
              ? `Similarity ${(match.score * 100).toFixed(0)}% (accept ≥${(
                  match.thresholdAccept * 100
                ).toFixed(0)}%)`
              : 'No match score'
          }
        />
        <CheckCard
          title="Liveness"
          status={
            decision.liveness === 'missing' ? 'fail' : decision.liveness
          }
          detail={livenessVerdict ?? 'No liveness result'}
        />
      </div>

      <p className="session-meta">
        Overall recommendation: <strong>{decision.overall}</strong>
      </p>

      {caseLink && (
        <p className="lede">
          Track your case:{' '}
          <a href={caseLink}>{caseLink}</a>
        </p>
      )}

      <button type="button" className="primary block" onClick={onDone}>
        Done
      </button>
    </div>
  );
}

function CheckCard({
  title,
  status,
  detail,
}: {
  title: string;
  status: 'pass' | 'review' | 'fail';
  detail: string;
}) {
  return (
    <div className={`check-card ${status}`}>
      <div className="check-card-head">
        <strong>{title}</strong>
        <span className={`status-pill ${status}`}>{status}</span>
      </div>
      <p>{detail}</p>
    </div>
  );
}
