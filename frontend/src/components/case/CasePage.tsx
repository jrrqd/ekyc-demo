import { useEffect, useState } from 'react';
import {
  apiCaseMediaUrl,
  deleteCaseByToken,
  fetchCaseByToken,
} from '../../ekyc/cases';
import type { CaseRecord } from '../../types';

export function CasePage({
  token,
  onHome,
}: {
  token: string;
  onHome: () => void;
}) {
  const [caseData, setCaseData] = useState<CaseRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchCaseByToken(token)
      .then((c) => {
        if (!cancelled) setCaseData(c);
      })
      .catch(() => {
        if (!cancelled) setError('Case not found');
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  async function onDelete() {
    if (!confirm('Delete your ID image and selfies now? This cannot be undone.')) {
      return;
    }
    setBusy(true);
    try {
      await deleteCaseByToken(token);
      const refreshed = await fetchCaseByToken(token);
      setCaseData(refreshed);
    } catch {
      setError('Could not delete data');
    } finally {
      setBusy(false);
    }
  }

  if (error) {
    return (
      <div className="step-card">
        <h1>Case not found</h1>
        <p className="lede">{error}</p>
        <button type="button" className="primary" onClick={onHome}>
          Home
        </button>
      </div>
    );
  }

  if (!caseData) {
    return <p className="status-line">Loading case</p>;
  }

  return (
    <div className="step-card">
      <div className={`status-banner ${caseData.status}`}>
        <strong>{statusLabel(caseData.status)}</strong>
        <p>
          {caseData.status === 'pending_review'
            ? 'A reviewer has not finished yet.'
            : caseData.status === 'verified'
              ? 'Both review tasks were approved.'
              : caseData.status === 'rejected'
                ? 'A reviewer rejected one or more checks.'
                : 'Case data was deleted.'}
        </p>
      </div>

      <h1>Your verification case</h1>
      <p className="session-meta">Case {caseData.caseId}</p>

      {!caseData.mediaDeleted && caseData.media.length > 0 && (
        <div className="media-grid">
          {caseData.media.map((name) => (
            <figure key={name}>
              <img
                src={apiCaseMediaUrl(caseData.caseId, name, token)}
                alt={name}
              />
              <figcaption>{name}</figcaption>
            </figure>
          ))}
        </div>
      )}

      {caseData.tasks && (
        <div className="data-card">
          {caseData.tasks.map((t) => (
            <div className="data-row" key={t.taskId}>
              <div className="name">
                {t.kind === 'liveness' ? 'Liveness check' : 'Card matching'}
              </div>
              <div className="value">
                <span className={`status-pill ${t.status}`}>{t.status}</span>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="actions-row">
        {!caseData.mediaDeleted && (
          <button type="button" className="ghost" disabled={busy} onClick={() => void onDelete()}>
            Delete my data now
          </button>
        )}
        <button type="button" className="primary" onClick={onHome}>
          Home
        </button>
      </div>
    </div>
  );
}

function statusLabel(s: string): string {
  if (s === 'pending_review') return 'Pending review';
  if (s === 'verified') return 'Verified';
  if (s === 'rejected') return 'Rejected';
  if (s === 'deleted') return 'Deleted';
  return s;
}
