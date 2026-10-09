import { InfoTip, ProvenanceBody } from './InfoTip';
import { PROVENANCE } from './provenance';
import type { Duration, PadFinding, SignalResult, Verdict } from '../types';

const PAD_LABEL: Record<PadFinding['kind'], string> = {
  flat_texture: 'Flat texture',
  screen_pattern: 'Screen moire',
  rigid_framing: 'Rigid framing',
  hue_drift: 'Hue drift',
  specular: 'Specular hotspot',
};

const PAD_PROV: Record<PadFinding['kind'], (typeof PROVENANCE)[keyof typeof PROVENANCE]> = {
  flat_texture: PROVENANCE.padFlat,
  screen_pattern: PROVENANCE.padScreen,
  rigid_framing: PROVENANCE.padRigid,
  hue_drift: PROVENANCE.padHue,
  specular: PROVENANCE.padSpec,
};

const SIGNAL_LABEL: Record<string, string> = {
  blink: 'Blink',
  mouth: 'Mouth open',
  headPose: 'Head turn',
  gaze: 'Gaze shift',
};

const SIGNAL_PROV_KEY: Record<string, keyof typeof PROVENANCE> = {
  blink: 'blink',
  mouth: 'mouth',
  headPose: 'headPose',
  gaze: 'gaze',
};

const COMPOSITE_PROVENANCE = {
  label: 'Composite score',
  source: 'Weighted sum of every signal and challenge outcome',
  method:
    'Linear combination of blink (0.20), mouth (0.15), head turn (0.25), gaze (0.20) and challenge (0.20). Each term resolves to 1 on pass, 0.5 on warn and 0 on fail, so a full pass scores 1.00.',
  weight: 1,
};

export function ResultView({
  durationS,
  score,
  verdict,
  signals,
  pad,
  challenges,
}: {
  durationS: Duration;
  score: number;
  verdict: Verdict;
  signals: Record<string, SignalResult>;
  pad: PadFinding[];
  challenges: { prompt: string; satisfied: boolean; issuedAtMs: number; completedAtMs?: number }[];
}) {
  const firedCount = pad.filter((p) => p.fired).length;
  const signalList = Object.values(signals);
  return (
    <div className="results-page">
      <div className="disclaimer" role="note" aria-label="Demo disclaimer">
        <div>
          <strong>Demo only.</strong>{' '}
          Liveness result. Not identity. Not a match. No biometric data is
          stored or transmitted.
        </div>
      </div>

      <div className="results-header">
        <div>
          <div className={`verdict-large ${verdictClass(verdict)}`}>
            {verdictLabel(verdict)}
          </div>
          <div className="score-numeric">
            <InfoTip
              id="tip-score"
              label={<span>{(score * 100).toFixed(0)}<small>/100</small></span>}
              body={<ProvenanceBody provenance={COMPOSITE_PROVENANCE} />}
            />
          </div>
          <p className="session-meta">
            {durationS}s session, {firedCount} of {pad.length} PAD heuristics fired
          </p>
        </div>
        <div className="verdict-caption">
          <p>{verdictCaption(verdict, firedCount)}</p>
        </div>
      </div>

      <div className="section">
        <div className="section-head">
          <h2>Signal timeline</h2>
          <span className="section-count">{durationS}s session</span>
        </div>
        <SignalTimeline signals={signalList} durationS={durationS} />
      </div>

      <div className="section">
        <div className="section-head">
          <h2>Active signals</h2>
          <span className="section-count">
            {signalList.filter((s) => s.status === 'pass').length}/{signalList.length} passed
          </span>
        </div>
        <div className="data-card">
          {signalList.map((s) => (
            <div className="data-row" key={s.kind}>
              <div>
                <div className="name">
                  <InfoTip
                    id={`tip-signal-${s.kind}`}
                    label={SIGNAL_LABEL[s.kind] ?? s.kind}
                    body={<ProvenanceBody provenance={PROVENANCE[SIGNAL_PROV_KEY[s.kind]]} notes={s.notes} />}
                  />
                </div>
                {s.notes && <div className="meta">{s.notes}</div>}
              </div>
              <div className="value">
                <span className={`status-pill ${s.status}`}>{s.status}</span>
                <span>{s.observed}/{s.required}</span>
              </div>
            </div>
          ))}
        </div>
      </div>

      {challenges.length > 0 && (
        <div className="section">
          <div className="section-head">
            <h2>Challenges</h2>
            <span className="section-count">
              {challenges.filter((c) => c.satisfied).length}/{challenges.length} completed
            </span>
          </div>
          <div className="data-card">
            <div className="challenge-list">
              {challenges.map((c, i) => (
                <div className={`challenge-row ${c.satisfied ? 'satisfied' : ''}`} key={i}>
                  <div className="marker">{c.satisfied ? '✓' : i + 1}</div>
                  <div className="prompt">
                    <InfoTip
                      label={c.prompt}
                      body={<ProvenanceBody provenance={PROVENANCE.challenge} />}
                    />
                  </div>
                  <div className="status">{c.satisfied ? 'Done' : 'Missed'}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      <div className="section">
        <div className="section-head">
          <h2>Presentation attack heuristics</h2>
          <span className="section-count">
            {firedCount} of {pad.length} fired
          </span>
        </div>
        <div className="data-card">
          {pad.map((p) => (
            <div className={`data-row ${p.fired ? 'fired' : ''}`} key={p.kind}>
              <div>
                <div className="name">
                  <InfoTip
                    label={PAD_LABEL[p.kind]}
                    body={<ProvenanceBody provenance={PAD_PROV[p.kind]} notes={p.notes} />}
                  />
                </div>
                <div className="meta">threshold {p.threshold.toFixed(2)}</div>
              </div>
              <div className="value">
                <span className={`status-pill ${p.fired ? 'fail' : 'pass'}`}>
                  {p.fired ? 'fired' : 'clear'}
                </span>
                <span>metric {p.metric.toFixed(2)}</span>
              </div>
            </div>
          ))}
        </div>
      </div>

      <p className="footer-note">
        Five heuristic categories look for printouts, screens, and held
        photos. Two or more categories firing is treated as a likely spoof;
        one category firing is &quot;needs review.&quot;
      </p>
    </div>
  );
}

function verdictClass(v: Verdict): string {
  if (v === 'genuine') return 'pass';
  return v;
}

function verdictLabel(v: Verdict): string {
  if (v === 'genuine') return 'Likely live';
  if (v === 'review') return 'Needs review';
  if (v === 'spoof') return 'Likely spoof';
  return 'Failed checks';
}

function verdictCaption(v: Verdict, fired: number): string {
  if (v === 'genuine') return 'All required signals passed and the presentation-attack layer stayed clear.';
  if (v === 'review') return `All required signals passed but ${fired} presentation-attack heuristic${fired === 1 ? '' : 's'} fired. Worth a second look.`;
  if (v === 'spoof') return `Required signals passed but ${fired} presentation-attack heuristics fired. Looks like a replay.`;
  return 'One or more required checks did not pass. The session cannot be confirmed as live.';
}

/**
 * When each signal first passed, relative to the start of the session. Makes a
 * demo legible: you can see the order things happened, not just the final state.
 */
function SignalTimeline({ signals, durationS }: { signals: SignalResult[]; durationS: Duration }) {
  const trackMs = Math.max(1, durationS * 1000);
  const rows = signals.filter((s) => s.status === 'pass' && s.passedAtMs != null);

  if (rows.length === 0) {
    return <p className="footer-note">No signal passed, so there is no timeline to show.</p>;
  }

  return (
    <div className="timeline">
      <div className="timeline-axis" aria-hidden="true">
        <span>0s</span>
        <span>{(trackMs / 2000).toFixed(1)}s</span>
        <span>{durationS}s</span>
      </div>
      {rows.map((s) => {
        const offset = Math.min(100, Math.max(0, ((s.passedAtMs ?? 0) / trackMs) * 100));
        return (
          <div className="timeline-row" key={s.kind}>
            <span className="timeline-label">{SIGNAL_LABEL[s.kind] ?? s.kind}</span>
            <div className="timeline-track">
              <div
                className={`timeline-mark ${s.status}`}
                style={{ left: `${offset}%` }}
                title={`${SIGNAL_LABEL[s.kind] ?? s.kind} at ${((s.passedAtMs ?? 0) / 1000).toFixed(1)}s`}
              />
            </div>
            <span className="timeline-at">
              {((s.passedAtMs ?? 0) / 1000).toFixed(1)}s
            </span>
          </div>
        );
      })}
    </div>
  );
}
