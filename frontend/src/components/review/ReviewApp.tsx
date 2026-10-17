import { useEffect, useRef, useState } from 'react';
import {
  decideTask,
  deleteReviewCase,
  fetchAudit,
  fetchQueue,
  fetchReviewCase,
  reviewLogin,
  reviewLogout,
  reviewMe,
} from '../../ekyc/reviewApi';
import { apiCaseMediaUrl } from '../../ekyc/cases';
import type {
  AuditEntry,
  CaseRecord,
  PadFinding,
  QueueItem,
  SignalResult,
} from '../../types';

type View = 'queue' | 'case' | 'audit';

export function ReviewApp() {
  const [name, setName] = useState<string | null>(null);
  const [loginName, setLoginName] = useState('');
  const [passcode, setPasscode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>('queue');
  const [filter, setFilter] = useState<'pending' | 'decided' | 'all'>('pending');
  const [items, setItems] = useState<QueueItem[]>([]);
  const [caseData, setCaseData] = useState<CaseRecord | null>(null);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [secondsLeft, setSecondsLeft] = useState(60);

  useEffect(() => {
    void reviewMe().then(setName).catch(() => setName(null));
  }, []);

  useEffect(() => {
    if (!name || view !== 'queue') return;
    void fetchQueue(filter).then(setItems).catch((e: Error) => setError(e.message));
  }, [name, view, filter]);

  useEffect(() => {
    if (!activeTaskId) return;
    setSecondsLeft(60);
    const t = setInterval(() => setSecondsLeft((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(t);
  }, [activeTaskId]);

  async function onLogin(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const n = await reviewLogin(loginName, passcode);
      setName(n);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed');
    }
  }

  async function openCase(item: QueueItem) {
    setError(null);
    try {
      const c = await fetchReviewCase(item.caseId);
      setCaseData(c);
      setActiveTaskId(item.taskId);
      setView('case');
      setReason('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open case');
    }
  }

  async function onDecide(decision: 'approved' | 'rejected') {
    if (!activeTaskId) return;
    setError(null);
    try {
      await decideTask(activeTaskId, decision, reason || undefined);
      setView('queue');
      setCaseData(null);
      setActiveTaskId(null);
      setItems(await fetchQueue(filter));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Decision failed');
    }
  }

  if (!name) {
    return (
      <div className="review-shell">
        <form className="step-card" onSubmit={(e) => void onLogin(e)}>
          <h1>Reviewer login</h1>
          <p className="lede">Enter your name and the shared passcode.</p>
          {error && <p className="notice">{error}</p>}
          <label className="field">
            <span className="field-label">Display name</span>
            <input value={loginName} onChange={(e) => setLoginName(e.target.value)} required />
          </label>
          <label className="field">
            <span className="field-label">Passcode</span>
            <input
              type="password"
              value={passcode}
              onChange={(e) => setPasscode(e.target.value)}
              required
            />
          </label>
          <button type="submit" className="primary block">
            Sign in
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="review-shell">
      <aside className="review-sidebar">
        <p className="muted">Signed in as {name}</p>
        <button type="button" className={view === 'queue' ? 'primary' : 'ghost'} onClick={() => setView('queue')}>
          Queue
        </button>
        <button
          type="button"
          className={view === 'audit' ? 'primary' : 'ghost'}
          onClick={() => {
            setView('audit');
            void fetchAudit().then(setAudit);
          }}
        >
          Audit log
        </button>
        <button
          type="button"
          className="ghost"
          onClick={() => void reviewLogout().then(() => setName(null))}
        >
          Log out
        </button>
      </aside>

      <main className="review-main">
        {error && <p className="notice">{error}</p>}

        {view === 'queue' && (
          <>
            <div className="doc-tabs">
              {(['pending', 'decided', 'all'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  className={filter === f ? 'active' : ''}
                  onClick={() => setFilter(f)}
                >
                  {f}
                </button>
              ))}
            </div>
            <table className="queue-table">
              <thead>
                <tr>
                  <th>Task</th>
                  <th>Name</th>
                  <th>Hint</th>
                  <th>When</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.taskId} onClick={() => void openCase(item)}>
                    <td>
                      MANUAL REVIEW -{' '}
                      {item.taskKind === 'liveness' ? 'Liveness Check' : 'Card Matching'}
                    </td>
                    <td>{item.maskedName ?? '-'}</td>
                    <td>{item.automatedDecision ?? '-'}</td>
                    <td>{new Date(item.createdAt * 1000).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {items.length === 0 && <p className="muted">No items in this filter.</p>}
          </>
        )}

        {view === 'case' && caseData && activeTaskId && (
          <CaseDetail
            caseData={caseData}
            taskId={activeTaskId}
            secondsLeft={secondsLeft}
            reason={reason}
            onReason={setReason}
            onApprove={() => void onDecide('approved')}
            onReject={() => void onDecide('rejected')}
            onDelete={() =>
              void deleteReviewCase(caseData.caseId).then(async () => {
                setView('queue');
                setItems(await fetchQueue(filter));
              })
            }
            onBack={() => setView('queue')}
          />
        )}

        {view === 'audit' && (
          <div className="data-card">
            {audit.map((a) => (
              <div className="data-row" key={a.id}>
                <div>
                  <div className="name">
                    {a.actor} · {a.action}
                  </div>
                  <div className="meta">
                    {a.caseId ?? ''} {a.detail ?? ''}
                  </div>
                </div>
                <div className="value">
                  {new Date(a.createdAt * 1000).toLocaleString()}
                </div>
              </div>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}

function CaseDetail({
  caseData,
  taskId,
  secondsLeft,
  reason,
  onReason,
  onApprove,
  onReject,
  onDelete,
  onBack,
}: {
  caseData: CaseRecord;
  taskId: string;
  secondsLeft: number;
  reason: string;
  onReason: (v: string) => void;
  onApprove: () => void;
  onReject: () => void;
  onDelete: () => void;
  onBack: () => void;
}) {
  const task = caseData.tasks?.find((t) => t.taskId === taskId);
  const isLiveness = task?.kind === 'liveness';
  const media = caseData.media ?? [];
  const reasonRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        if (e.key === 'Escape') {
          (e.target as HTMLElement).blur();
        }
        return;
      }
      if (e.key === 'a' || e.key === 'A') {
        e.preventDefault();
        onApprove();
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        reasonRef.current?.focus();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        onBack();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onApprove, onBack]);

  const signals = (caseData.signals ?? {}) as Record<string, SignalResult>;
  const pad = (caseData.pad ?? []) as PadFinding[];

  return (
    <div className="case-detail">
      <button type="button" className="ghost" onClick={onBack}>
        Back to queue
      </button>
      <h1>
        MANUAL REVIEW - {isLiveness ? 'Liveness Check' : 'Card Matching'}
      </h1>
      <p className="timer-warn">You have {secondsLeft} seconds left.</p>
      <p className="muted review-shortcuts">
        Shortcuts: A approve, R focus reject reason, Esc back
      </p>

      <div className="data-card">
        <div className="data-row">
          <div className="name">Case</div>
          <div className="value">{caseData.caseId}</div>
        </div>
        <div className="data-row">
          <div className="name">Name</div>
          <div className="value">
            {String(caseData.document?.nama ?? caseData.document?.full_name ?? '')}
          </div>
        </div>
        <div className="data-row">
          <div className="name">Automated hint</div>
          <div className="value">{caseData.automatedDecision}</div>
        </div>
        {!isLiveness && (
          <div className="data-row">
            <div className="name">Match score</div>
            <div className="value">
              {caseData.matchScore != null
                ? `${(caseData.matchScore * 100).toFixed(0)}%`
                : '-'}
            </div>
          </div>
        )}
      </div>

      {!isLiveness && (
        <div className="review-compare-hero">
          <h2>Card matching</h2>
          <div className="review-compare-pair">
            {(['id_portrait.jpg', 'selfie_0.jpg', 'confirm.jpg'] as const).map((name) =>
              media.includes(name) ? (
                <figure key={name}>
                  <img src={apiCaseMediaUrl(caseData.caseId, name)} alt={name} />
                  <figcaption>
                    {name === 'id_portrait.jpg'
                      ? 'ID portrait'
                      : name === 'confirm.jpg'
                        ? 'Confirm'
                        : 'Selfie'}
                  </figcaption>
                </figure>
              ) : null,
            )}
          </div>
          {caseData.matchScore != null && (
            <p className="session-meta">
              Similarity {(caseData.matchScore * 100).toFixed(0)}%
            </p>
          )}
        </div>
      )}

      {isLiveness && (Object.keys(signals).length > 0 || pad.length > 0) && (
        <div className="review-telemetry">
          <h2>Liveness telemetry</h2>
          {Object.keys(signals).length > 0 && (
            <div className="data-card">
              {Object.entries(signals).map(([kind, s]) => (
                <div className="data-row" key={kind}>
                  <div className="name">{kind}</div>
                  <div className="value">
                    <span className={`status-pill ${s.status}`}>{s.status}</span>
                    {s.observed}/{s.required}
                  </div>
                </div>
              ))}
            </div>
          )}
          {pad.length > 0 && (
            <div className="data-card review-pad-card">
              {pad.map((f) => (
                <div className="data-row" key={f.kind}>
                  <div className="name">{f.kind}</div>
                  <div className="value">
                    <span className={`status-pill ${f.fired ? 'fail' : 'pass'}`}>
                      {f.fired ? 'fired' : 'clear'}
                    </span>
                    {f.metric.toFixed(2)} / {f.threshold.toFixed(2)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="media-grid">
        {media
          .filter((n) =>
            isLiveness
              ? n.startsWith('selfie_')
              : n === 'id_full.jpg' ||
                n === 'id_portrait.jpg' ||
                n.startsWith('selfie_') ||
                n === 'confirm.jpg',
          )
          .map((name) => (
            <figure key={name}>
              <img src={apiCaseMediaUrl(caseData.caseId, name)} alt={name} />
              <figcaption>{name}</figcaption>
            </figure>
          ))}
      </div>

      <label className="field">
        <span className="field-label">Reject reason (required to reject)</span>
        <input
          ref={reasonRef}
          value={reason}
          onChange={(e) => onReason(e.target.value)}
        />
      </label>

      <div className="actions-row">
        <button type="button" className="primary" onClick={onApprove}>
          Approve
        </button>
        <button type="button" className="danger" onClick={onReject}>
          Reject
        </button>
        <button type="button" className="ghost" onClick={onDelete}>
          Delete case data
        </button>
      </div>

      {caseData.audit && caseData.audit.length > 0 && (
        <div className="section">
          <h2>Audit log</h2>
          <div className="data-card">
            {caseData.audit.map((a) => (
              <div className="data-row" key={a.id}>
                <div className="name">
                  {a.actor} · {a.action}
                </div>
                <div className="value">{a.detail ?? ''}</div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
