import { EkycExpertiseDeck } from './EkycExpertiseDeck';

const PIPELINE_STAGES = [
  {
    step: '01',
    title: 'Document OCR',
    meta: 'Tesseract 5 (ind+eng) over stdin',
    badge: '0 disk writes',
  },
  {
    step: '02',
    title: 'NIK / PCN Validation',
    meta: '16-digit DOB + gender checksum',
    badge: 'Deterministic',
  },
  {
    step: '03',
    title: 'On-Device Biometrics',
    meta: 'MediaPipe PAD + ONNX MobileFaceNet',
    badge: '100% browser',
  },
  {
    step: '04',
    title: 'Human Review Queue',
    meta: 'Dual-task console + audit log',
    badge: '7-day purge',
  },
];

export function LandingStep({
  onStart,
  onLivenessOnly,
}: {
  onStart: () => void;
  onLivenessOnly: () => void;
}) {
  return (
    <div className="landing-wrap">
      <section className="landing-hero-card">
        <div className="landing-hero-grid">
          <div className="landing-hero-copy">
            <div className="live-pill">
              <span className="live-dot" aria-hidden="true" />
              <span>Live Tech Demo · Zero-LLM OCR · On-Device PAD</span>
            </div>

            <h1 className="landing-title">
              Verify identity with{' '}
              <span className="text-gradient">on-device biometrics</span> and
              human oversight.
            </h1>

            <p className="landing-lede">
              End-to-end eKYC built for Indonesian KTP and Philippine PhilSys IDs.
              Local OCR, deterministic checksum verification, browser-side face
              matching, and a full manual review queue.
            </p>

            <div className="landing-cta-row">
              <button type="button" className="primary landing-cta-primary" onClick={onStart}>
                <span>Verify my identity</span>
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M5 12h14" />
                  <path d="m12 5 7 7-7 7" />
                </svg>
              </button>
              <button type="button" className="ghost landing-cta-secondary" onClick={onLivenessOnly}>
                Liveness only
              </button>
            </div>

            <div className="trust-pills" aria-label="Privacy and architecture highlights">
              <span className="trust-pill">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <rect x="3" y="11" width="18" height="11" rx="2" />
                  <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                </svg>
                No third-party LLM
              </span>
              <span className="trust-pill">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                </svg>
                Client-side WASM/ONNX
              </span>
              <span className="trust-pill">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <polyline points="3 6 5 6 21 6" />
                  <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                </svg>
                Instant delete-my-data
              </span>
            </div>
          </div>

          <aside className="pipeline-panel" aria-label="Verification pipeline overview">
            <div className="pipeline-panel-head">
              <span className="pipeline-label">Verification Pipeline</span>
              <span className="pipeline-env">KTP · PhilSys</span>
            </div>
            <ol className="pipeline-list">
              {PIPELINE_STAGES.map((stage) => (
                <li key={stage.step} className="pipeline-item">
                  <span className="pipeline-num">{stage.step}</span>
                  <div className="pipeline-info">
                    <strong>{stage.title}</strong>
                    <span>{stage.meta}</span>
                  </div>
                  <span className="pipeline-badge">{stage.badge}</span>
                </li>
              ))}
            </ol>
            <div className="pipeline-foot">
              <span>Advisory verdict: approved / review / rejected</span>
              <a href={`${import.meta.env.BASE_URL}review`}>Open reviewer console</a>
            </div>
          </aside>
        </div>
      </section>

      <EkycExpertiseDeck />
    </div>
  );
}
