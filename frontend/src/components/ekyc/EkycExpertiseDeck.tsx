import { useCallback, useState } from 'react';

interface DeckSlide {
  shortTab: string;
  tag: string;
  title: string;
  summary: string;
  points: { label: string; text: string }[];
  callout?: string;
  nikVisual?: boolean;
  archVisual?: boolean;
}

const SLIDES: DeckSlide[] = [
  {
    shortTab: '01 Problem',
    tag: '01 / Core Problem',
    title: 'eKYC Without a Single Source of Truth',
    summary:
      'In markets without a live authoritative register (no Dukcapil API), identity cannot be checked upstream. Every claim must be proven from the document itself, biometrics, and human judgement.',
    points: [
      {
        label: 'Internal consistency',
        text: 'Every field, visual cue, photo, and ID checksum becomes primary evidence.',
      },
      {
        label: 'Evidence beats intent',
        text: 'A policy that says "we verify" is not a control. Each check must produce verifiable proof.',
      },
      {
        label: 'Human-in-the-loop rule',
        text: 'Automation reduces reviewer load, but it does not remove the reviewer when no live register exists.',
      },
      {
        label: 'Risk over checklist',
        text: 'A 95% control score still fails if one uncovered path lets an attacker walk through.',
      },
    ],
    callout:
      'Design principle: treat every automated signal as structured evidence feeding a verifiable decision trail.',
  },
  {
    shortTab: '02 Forensics',
    tag: '02 / Document Forensics',
    title: 'Manual KTP Checks & NIK Arithmetic',
    summary:
      'Before automation, reviewers audited physical card cues and decoded the 16-digit Nomor Induk Kependudukan (NIK) by hand to catch forged entries.',
    nikVisual: true,
    points: [
      {
        label: 'Visual & watermark cues',
        text: 'Blue gradient with faint Indonesia map and repeated KTP watermark; photo background color by birth year (odd = blue, even = red).',
      },
      {
        label: 'Expiry red flag',
        text: 'Modern e-KTPs are valid for life (SEUMUR HIDUP). A printed expiry date on a modern e-KTP signals tampering or a legacy card.',
      },
      {
        label: 'Gender-encoded DOB',
        text: 'Digits 7 to 12 encode DDMMYY with +40 added to the day for women (e.g. 17 Aug 1990 becomes 570890). Must match printed DOB and sex.',
      },
      {
        label: 'Degraded capture handling',
        text: 'Blurry or glared photos fail before OCR via client-side blur and glare quality gates.',
      },
    ],
  },
  {
    shortTab: '03 Threats',
    tag: '03 / Threat Landscape',
    title: 'Fraud Vectors & Production Reality',
    summary:
      'Classic manual fraud patterns have industrialized with generative AI, while real-world emerging-market deployments face strict device constraints.',
    points: [
      {
        label: 'Forged NIK & altered fields',
        text: 'Edited text that breaks NIK date/sex checksums or shows font and alignment anomalies.',
      },
      {
        label: 'Replaced photo & AI faces',
        text: 'Stolen IDs paired with swapped portraits or AI-generated faces, scaling from dozens to thousands of synthetic accounts.',
      },
      {
        label: 'Presentation attacks',
        text: 'Printed photos, screen replays, and deepfake injections targeting camera capture.',
      },
      {
        label: 'Low-end hardware & false rejects',
        text: 'Up to 40% of users run budget Android phones, and legacy KTPs trigger false negatives if rules are naive.',
      },
    ],
    callout:
      'Three hard constraints to balance at once: the document alone is not evidence, biometrics must run on modest phones, and regulatory clocks are days, not quarters.',
  },
  {
    shortTab: '04 Architecture',
    tag: '04 / System Architecture',
    title: 'How This Demo Automates the Checklist',
    summary:
      'This live demo translates manual eyeballing into deterministic checks, on-device biometrics, and a structured dual-task review queue.',
    archVisual: true,
    points: [
      {
        label: 'Local OCR (Zero LLM)',
        text: 'Self-hosted Tesseract 5 (ind+eng) piped over stdin (images never touch disk) with deterministic KTP/PhilSys parsers and NIK checksum validation.',
      },
      {
        label: 'On-device face matching',
        text: 'Browser-side ONNX MobileFaceNet (112x112 aligned cosine similarity) compares the ID portrait to live session selfies.',
      },
      {
        label: 'Active liveness & PAD',
        text: 'MediaPipe FaceLandmarker runs randomized challenges (blink, head pose, gaze, mouth) plus PAD heuristics (genuine, review, spoof, fail).',
      },
      {
        label: 'Advisory decision + review',
        text: 'Automated scores guide two manual tasks (Liveness check + Card matching) with an immutable audit log.',
      },
    ],
  },
  {
    shortTab: '05 Governance',
    tag: '05 / Privacy & Governance',
    title: 'Compliance by Design (ASEAN & Global)',
    summary:
      'Biometric identity data is high-risk, sensitive personal data. Legal obligations must shape the architecture before launch, not after an audit.',
    points: [
      {
        label: 'Indonesia UU PDP 27/2022',
        text: '3x24h breach notice from discovery; Art. 56 cross-border transfer rules (upheld by MK 137/PUU-XXIII/2025); independent DPO required at scale.',
      },
      {
        label: 'POJK 38/2016 & regional bar',
        text: 'Non-persistence pattern (keep results and aggregates, purge raw media); aligns with Malaysia PDPA 2024 and EU AI Act 2024/1689 transparency.',
      },
      {
        label: 'Controls built in this demo',
        text: '7-day media auto-purge synced to SQLite, SHA-256 hashed visitor tokens, HttpOnly HMAC reviewer cookies, and one-click Delete my data now.',
      },
      {
        label: 'Operational metrics',
        text: 'Track false-accept rate (stolen-ID pass rate), false-reject rate on legacy KTPs, and reviewer minutes per verified identity.',
      },
    ],
    callout:
      'Strictest-market core + modular per-country legal playbook keeps one technical baseline compliant across jurisdictions.',
  },
];

export function EkycExpertiseDeck() {
  const [index, setIndex] = useState(0);
  const slide = SLIDES[index];
  const total = SLIDES.length;

  const prev = useCallback(() => setIndex((i) => (i > 0 ? i - 1 : total - 1)), [total]);
  const next = useCallback(() => setIndex((i) => (i < total - 1 ? i + 1 : 0)), [total]);

  function onKeyDown(e: React.KeyboardEvent<HTMLElement>) {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      next();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      prev();
    }
  }

  return (
    <section
      className="deck-card"
      aria-label="Domain presentation: Manual eKYC Without a Single Source of Truth"
      tabIndex={0}
      onKeyDown={onKeyDown}
    >
      <div className="deck-top">
        <div className="deck-top-left">
          <p className="eyebrow">Domain Brief</p>
          <span className="deck-subtitle">
            Manual eKYC Without a Single Source of Truth
          </span>
        </div>
        <span className="deck-counter" aria-live="polite">
          Slide {index + 1} / {total}
        </span>
      </div>

      <div className="deck-tabs" role="tablist" aria-label="Presentation topics">
        {SLIDES.map((s, i) => (
          <button
            key={s.shortTab}
            type="button"
            role="tab"
            aria-selected={i === index}
            className={`deck-tab${i === index ? ' active' : ''}`}
            onClick={() => setIndex(i)}
          >
            {s.shortTab}
          </button>
        ))}
      </div>

      <div className="deck-stage" key={slide.tag}>
        <div className="deck-stage-head">
          <span className="deck-tag">{slide.tag}</span>
          <h2 className="deck-title">{slide.title}</h2>
          <p className="deck-summary">{slide.summary}</p>
        </div>

        {slide.nikVisual && (
          <div className="nik-panel" aria-label="16-digit NIK structure">
            <div className="nik-diagram">
              <div className="nik-seg">
                <code>32</code>
                <span>Province</span>
              </div>
              <div className="nik-seg">
                <code>73</code>
                <span>City</span>
              </div>
              <div className="nik-seg">
                <code>01</code>
                <span>District</span>
              </div>
              <div className="nik-seg nik-seg-accent">
                <code>570890</code>
                <span>DDMMYY (+40 F)</span>
              </div>
              <div className="nik-seg">
                <code>0002</code>
                <span>Sequence</span>
              </div>
            </div>
            <p className="nik-caption">
              Example decode: <code>57</code> minus <code>40</code> = Day <strong>17</strong> (Female), Month <strong>08</strong>, Year <strong>1990</strong>.
            </p>
          </div>
        )}

        {slide.archVisual && (
          <div className="arch-flow" aria-label="Automated eKYC flow">
            <div className="arch-node">
              <span className="arch-kicker">Browser</span>
              <strong>Blur/Glare Gate</strong>
            </div>
            <span className="arch-arrow" aria-hidden="true">-&gt;</span>
            <div className="arch-node">
              <span className="arch-kicker">FastAPI + stdin</span>
              <strong>Tesseract 5 OCR</strong>
            </div>
            <span className="arch-arrow" aria-hidden="true">-&gt;</span>
            <div className="arch-node arch-node-accent">
              <span className="arch-kicker">WASM / ONNX</span>
              <strong>Liveness + Match</strong>
            </div>
            <span className="arch-arrow" aria-hidden="true">-&gt;</span>
            <div className="arch-node">
              <span className="arch-kicker">Back-Office</span>
              <strong>Dual Human Review</strong>
            </div>
          </div>
        )}

        <div className="deck-bento">
          {slide.points.map((pt) => (
            <div key={pt.label} className="deck-bento-item">
              <h3>{pt.label}</h3>
              <p>{pt.text}</p>
            </div>
          ))}
        </div>

        {slide.callout && <p className="deck-callout">{slide.callout}</p>}
      </div>

      <div className="deck-controls">
        <button type="button" className="ghost deck-btn" onClick={prev}>
          Prev slide
        </button>
        <span className="deck-hint">Use arrow keys or tabs to navigate</span>
        <button type="button" className="primary deck-btn" onClick={next}>
          Next slide
        </button>
      </div>
    </section>
  );
}
