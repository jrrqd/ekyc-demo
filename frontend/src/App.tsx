import { useCallback, useEffect, useRef, useState } from 'react';
import { CameraPicker } from './components/CameraPicker';
import { DurationSelect } from './components/DurationSelect';
import { CaptureView } from './components/CaptureView';
import { ResultView } from './components/ResultView';
import { Stepper } from './components/Stepper';
import { LandingStep } from './components/ekyc/LandingStep';
import { UploadStep } from './components/ekyc/UploadStep';
import { ReviewFieldsStep } from './components/ekyc/ReviewFieldsStep';
import { PassedStep } from './components/ekyc/PassedStep';
import { ConfirmStep } from './components/ekyc/ConfirmStep';
import { SubmittedStep } from './components/ekyc/SubmittedStep';
import { CasePage } from './components/case/CasePage';
import { ReviewApp } from './components/review/ReviewApp';
import { openStream, stopStream } from './session/camera';
import { abortMessage } from './session/constants';
import {
  apiSessionUrl,
  apiSessionsUrl,
  caseTokenFromPath,
  isReviewPath,
  isValidSessionId,
  sessionIdFromPath,
} from './session/api';
import { runOcr } from './ekyc/ocr';
import { decide, type DecisionBreakdown } from './ekyc/decision';
import { createCase } from './ekyc/cases';
import { maskDocument } from './ekyc/documents';
import {
  detectFaceInImage,
  getFaceLandmarker,
  getImageFaceLandmarker,
} from './session/landmarker';
import { embedFace, getEmbedderSession } from './face/embedder';
import { bestMatch, matchEmbeddings, MATCH_ACCEPT } from './face/match';
import { faceBoundingBox } from './pad/roi';
import { cropNormalizedBox } from './ekyc/imagePrep';
import { lastCrop, canAttemptMatch, fallbackConfirmed } from './ekyc/confirm';
import { embedSelfieCrops } from './ekyc/embedSelfies';
import type {
  DocType,
  DocumentFields,
  Duration,
  MatchResult,
  SelfieCrop,
  SessionResultPayload,
  Verdict,
} from './types';

type Flow = 'landing' | 'ekyc' | 'liveness';
type EkycStep =
  | 'upload'
  | 'fields'
  | 'liveness'
  | 'passed'
  | 'confirm'
  | 'confirm_capture'
  | 'submitted';

function newSessionId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `s_${Date.now().toString(36)}_${rand}`;
}

function stepIndex(step: EkycStep): number {
  switch (step) {
    case 'upload':
      return 1;
    case 'fields':
      return 2;
    case 'liveness':
    case 'passed':
      return 3;
    case 'confirm':
    case 'confirm_capture':
      return 4;
    case 'submitted':
      return 5;
    default:
      return 0;
  }
}

export function App() {
  const [sharedId] = useState(() => sessionIdFromPath(window.location.pathname));
  const [caseToken] = useState(() => caseTokenFromPath(window.location.pathname));
  const [isReview] = useState(() => isReviewPath(window.location.pathname));

  const [shared, setShared] = useState<SessionResultPayload | null>(null);
  const [sharedState, setSharedState] = useState<'idle' | 'loading' | 'ready' | 'missing'>('idle');

  const [flow, setFlow] = useState<Flow>('landing');
  const [ekycStep, setEkycStep] = useState<EkycStep>('upload');
  const [docType, setDocType] = useState<DocType>('ktp');
  const [idDataUrl, setIdDataUrl] = useState<string | null>(null);
  const [idPortraitUrl, setIdPortraitUrl] = useState<string | null>(null);
  const [idQuality, setIdQuality] = useState<{ blur: number; glare: number; ok: boolean } | null>(
    null,
  );
  const [fields, setFields] = useState<DocumentFields>({});
  const [fieldsEdited, setFieldsEdited] = useState(false);
  const [ocrLoading, setOcrLoading] = useState(false);
  const [ocrError, setOcrError] = useState<string | null>(null);
  const [ocrWarnings, setOcrWarnings] = useState<string[]>([]);
  const cardEmbeddingRef = useRef<Float32Array | null>(null);
  const [selfieCrops, setSelfieCrops] = useState<SelfieCrop[]>([]);
  // Confirm crops travel with onComplete; we no longer keep a parallel state slot
  // that raced the completion handler.
  const selfieEmbeddingsRef = useRef<Float32Array[]>([]);
  const [match, setMatch] = useState<MatchResult | null>(null);
  const [bestSelfieUrl, setBestSelfieUrl] = useState<string | null>(null);
  const [livenessPayload, setLivenessPayload] = useState<SessionResultPayload | null>(null);
  const [decision, setDecision] = useState<DecisionBreakdown | null>(null);
  const [caseLink, setCaseLink] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Liveness-only state (kept for the secondary entry point).
  const [cameraId, setCameraId] = useState<string | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [duration, setDuration] = useState<Duration>(15);
  const [phase, setPhase] = useState<'setup' | 'capture' | 'submitting' | 'result'>('setup');
  const [sessionId, setSessionId] = useState(newSessionId);
  const [payload, setPayload] = useState<SessionResultPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const streamRef = useRef<MediaStream | null>(null);

  const adoptStream = useCallback((next: MediaStream) => {
    const prev = streamRef.current;
    if (prev && prev !== next) stopStream(prev);
    streamRef.current = next;
    setStream(next);
  }, []);

  useEffect(() => () => stopStream(streamRef.current), []);

  // Pre-warm MediaPipe + ORT while the user is still on landing/upload so the
  // first camera frame and face match do not pay cold-start latency.
  useEffect(() => {
    if (flow !== 'ekyc') return;
    void getFaceLandmarker().catch(() => {});
    void getImageFaceLandmarker().catch(() => {});
    void getEmbedderSession().catch(() => {});
  }, [flow]);

  useEffect(() => {
    if (!sharedId) return;
    if (!isValidSessionId(sharedId)) {
      setSharedState('missing');
      return;
    }
    setSharedState('loading');
    let cancelled = false;
    fetch(apiSessionUrl(sharedId))
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((data: SessionResultPayload) => {
        if (!cancelled) {
          setShared(data);
          setSharedState('ready');
        }
      })
      .catch(() => {
        if (!cancelled) setSharedState('missing');
      });
    return () => {
      cancelled = true;
    };
  }, [sharedId]);

  const leaveSharedView = useCallback(() => {
    window.history.replaceState(null, '', `${import.meta.env.BASE_URL}`);
    window.location.reload();
  }, []);

  const previewRef = useCallback((el: HTMLVideoElement | null) => {
    const current = streamRef.current;
    if (!el || !current) return;
    if (el.srcObject === current) return;
    el.srcObject = current;
    el.play().catch(() => {});
  }, []);

  const switchCamera = useCallback(async (deviceId: string) => {
    if (deviceId === streamRef.current?.getVideoTracks()[0]?.getSettings().deviceId) return;
    stopStream(streamRef.current);
    streamRef.current = null;
    setStream(null);
    try {
      const next = await openStream(deviceId);
      if (!next.active) {
        stopStream(next);
        return;
      }
      streamRef.current = next;
      setStream(next);
    } catch {
      setStream(null);
    }
  }, []);

  async function startCapture() {
    setNotice(null);
    let next: MediaStream;
    try {
      next = await openStream(cameraId);
    } catch {
      setNotice(
        'Could not start the camera. Check browser permissions and close any other app using it.',
      );
      return;
    }
    if (!next.active) {
      stopStream(next);
      setNotice('The camera could not be started. Close any other app that might be using it.');
      return;
    }
    stopStream(streamRef.current);
    streamRef.current = next;
    setStream(next);
    if (phase === 'result') setSessionId(newSessionId());
    setPhase('capture');
  }

  const handleAbort = useCallback((reason: string) => {
    setPhase('setup');
    setSessionId(newSessionId());
    setNotice(abortMessage(reason));
    if (flow === 'ekyc') {
      setEkycStep('fields');
      setNotice(abortMessage(reason));
    }
  }, [flow]);

  async function onLivenessComplete(p: SessionResultPayload, crops: SelfieCrop[] = []) {
    if (flow === 'liveness') {
      setPayload(p);
      setPhase('submitting');
      try {
        const r = await fetch(apiSessionsUrl(), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(p),
        });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        setError(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'network error');
      } finally {
        setPhase('result');
      }
      return;
    }

    // eKYC path: embed the crops that just finished, then match against the card.
    // Awaiting here avoids the race where React state still held an empty list.
    setLivenessPayload(p);
    setSelfieCrops(crops);
    const embeds = await embedSelfieCrops(crops);
    selfieEmbeddingsRef.current = embeds;
    const card = cardEmbeddingRef.current;
    if (card && embeds.length > 0) {
      const result = bestMatch(card, embeds);
      setMatch(result);
      // Pair the best selfie crop with the card for the visual match card.
      if (result) {
        let bestIdx = 0;
        let bestScore = -1;
        for (let i = 0; i < embeds.length; i++) {
          const s = matchEmbeddings(card, embeds[i]).score;
          if (s > bestScore) {
            bestScore = s;
            bestIdx = i;
          }
        }
        setBestSelfieUrl(crops[bestIdx]?.dataUrl ?? null);
      }
    } else {
      setMatch(null);
      setBestSelfieUrl(crops[0]?.dataUrl ?? null);
    }
    setEkycStep('passed');
  }

  async function onIdReady(
    dataUrl: string,
    quality: { blur: number; glare: number; ok: boolean },
    ocrDataUrl: string,
  ) {
    setIdDataUrl(dataUrl);
    setIdQuality(quality);
    setOcrLoading(true);
    setOcrError(null);
    setEkycStep('fields');

    // Fire OCR and card-face embedding in parallel.
    const ocrPromise = runOcr(docType, ocrDataUrl)
      .then((res) => {
        setFields(res.fields);
        setOcrWarnings(res.warnings);
        setFieldsEdited(false);
      })
      .catch((e: Error) => {
        setOcrError(e.message || 'OCR failed');
        setFields({});
      })
      .finally(() => setOcrLoading(false));

    const embedPromise = (async () => {
      try {
        const img = await loadImage(dataUrl);
        const det = await detectFaceInImage(img);
        const lms = det.faceLandmarks?.[0];
        if (lms && lms.length > 0) {
          const box = faceBoundingBox(lms);
          setIdPortraitUrl(cropNormalizedBox(img, img.width, img.height, box, 224));
          const emb = await embedFace(img, lms, img.width, img.height);
          cardEmbeddingRef.current = emb;
        }
      } catch {
        /* card face optional until confirm */
      }
    })();

    await Promise.all([ocrPromise, embedPromise]);
  }

  async function beginEkycLiveness() {
    setNotice(null);
    setSessionId(newSessionId());
    try {
      const next = await openStream(cameraId);
      if (!next.active) {
        stopStream(next);
        setNotice('Could not start the camera.');
        return;
      }
      stopStream(streamRef.current);
      streamRef.current = next;
      setStream(next);
      setEkycStep('liveness');
    } catch {
      setNotice('Could not start the camera.');
    }
  }

  async function beginConfirmCapture() {
    setConfirmBusy(true);
    setNotice(null);
    try {
      const next = await openStream(cameraId);
      if (!next.active) {
        stopStream(next);
        setNotice('Could not start the camera.');
        return;
      }
      stopStream(streamRef.current);
      streamRef.current = next;
      setStream(next);
      setEkycStep('confirm_capture');
    } catch {
      setNotice('Could not start the camera.');
    } finally {
      setConfirmBusy(false);
    }
  }

  async function onConfirmComplete(p: SessionResultPayload, crops: SelfieCrop[] = []) {
    // Confirm mode: the same person must appear in the 5s confirm shoot and in the
    // 15s liveness session. Crops arrive with the payload so we never race setState.
    const confirmCrop = lastCrop(crops);
    const sessionAnchor = selfieEmbeddingsRef.current[0] ?? null;

    let matched: boolean;
    if (
      confirmCrop &&
      sessionAnchor &&
      canAttemptMatch({ verdict: p.verdict, confirmCrop, sessionAnchor })
    ) {
      try {
        const embeds = await embedSelfieCrops([confirmCrop]);
        matched =
          embeds.length > 0 &&
          matchEmbeddings(sessionAnchor, embeds[0]).score >= MATCH_ACCEPT;
      } catch {
        matched = false;
      }
    } else {
      matched = fallbackConfirmed(p.verdict, p.signals.blink?.status);
    }
    const breakdown = decide({
      document: {
        docType,
        fields,
        warnings: ocrWarnings,
        edited: fieldsEdited,
        quality: idQuality ?? undefined,
      },
      match,
      livenessVerdict: (livenessPayload?.verdict as Verdict) ?? null,
      confirmMatched: matched,
    });
    setDecision(breakdown);

    // Submit case for human review.
    setSubmitError(null);
    try {
      const images: Record<string, string | undefined> = {
        id_full: idDataUrl ?? undefined,
        id_portrait: idPortraitUrl ?? undefined,
        // The confirm slot is the 5s shoot, not a frame from the liveness session.
        confirm: confirmCrop?.dataUrl,
      };
      selfieCrops.slice(0, 4).forEach((c, i) => {
        images[`selfie_${i}` as 'selfie_0'] = c.dataUrl;
      });
      const created = await createCase({
        docType,
        automatedDecision: breakdown.overall,
        matchScore: match?.score,
        livenessVerdict: livenessPayload?.verdict,
        livenessScore: livenessPayload?.score,
        document: maskDocument(fields, docType),
        signals: livenessPayload?.signals,
        pad: livenessPayload?.pad,
        challenges: livenessPayload?.challenges,
        session: {
          sessionId: livenessPayload?.sessionId,
          durationS: livenessPayload?.durationS,
        },
        images,
      });
      const link = `${window.location.origin}${import.meta.env.BASE_URL}case/${created.token}`;
      setCaseLink(link);
    } catch (e) {
      setSubmitError(e instanceof Error ? e.message : 'Submit failed');
    }

    stopStream(streamRef.current);
    streamRef.current = null;
    setStream(null);
    setEkycStep('submitted');
  }

  // ---------- Special routes ----------
  if (isReview) {
    return (
      <div className="app">
        <SiteHeader />
        <ReviewApp />
      </div>
    );
  }

  if (caseToken) {
    return (
      <div className="app phone-shell">
        <SiteHeader />
        <CasePage token={caseToken} onHome={leaveSharedView} />
      </div>
    );
  }

  if (sharedId) {
    return (
      <div className="app">
        <SiteHeader />
        {sharedState === 'loading' && <p className="status-line">Loading result</p>}
        {sharedState === 'missing' && (
          <div className="shared-missing">
            <h1>Result not found</h1>
            <p>
              No session with the id <code>{sharedId}</code> is stored on this server.
            </p>
            <button type="button" onClick={leaveSharedView}>
              Run your own session
            </button>
          </div>
        )}
        {sharedState === 'ready' && shared && (
          <>
            <ResultView
              durationS={shared.durationS}
              score={shared.score}
              verdict={shared.verdict}
              signals={shared.signals}
              pad={shared.pad}
              challenges={shared.challenges}
            />
            <div className="actions-row">
              <button type="button" onClick={leaveSharedView}>
                Run your own session
              </button>
            </div>
          </>
        )}
      </div>
    );
  }

  // ---------- Landing ----------
  if (flow === 'landing') {
    return (
      <div className="app landing-shell">
        <SiteHeader />
        <LandingStep
          onStart={() => {
            setFlow('ekyc');
            setEkycStep('upload');
          }}
          onLivenessOnly={() => setFlow('liveness')}
        />
        <p className="footer-note">
          Demo only. Not a regulated KYC product. Face model weights are for
          research and demo use.
        </p>
      </div>
    );
  }

  // ---------- eKYC journey ----------
  if (flow === 'ekyc') {
    return (
      <div className="app phone-shell">
        <SiteHeader />
        <Stepper current={stepIndex(ekycStep)} />
        {notice && (
          <p className="notice" role="alert">
            {notice}
          </p>
        )}

        {ekycStep === 'upload' && (
          <UploadStep
            docType={docType}
            onDocType={setDocType}
            onReady={(url, q, ocr) => void onIdReady(url, q, ocr)}
            onBack={() => setFlow('landing')}
          />
        )}


        {ekycStep === 'fields' && (
          <ReviewFieldsStep
            docType={docType}
            fields={fields}
            loading={ocrLoading}
            ocrError={ocrError}
            idPreviewUrl={idDataUrl}
            idPortraitUrl={idPortraitUrl}
            onChange={(next, edited) => {
              setFields(next);
              if (edited) setFieldsEdited(true);
            }}
            onContinue={() => void beginEkycLiveness()}
            onBack={() => setEkycStep('upload')}
          />
        )}

        {ekycStep === 'liveness' && stream && (
          <div className="step-card capture-step">
            <h1>Face check</h1>
            <p className="lede">Keep your face inside the circle and follow the prompts.</p>
            <CaptureView
              stream={stream}
              duration={15}
              sessionId={sessionId}
              onComplete={(p, crops) => void onLivenessComplete(p, crops)}
              onAbort={handleAbort}
              compact
            />
          </div>
        )}

        {ekycStep === 'passed' && (
          <PassedStep
            onContinue={() => setEkycStep('confirm')}
            match={match}
            idPortraitUrl={idPortraitUrl}
            selfieUrl={bestSelfieUrl}
          />
        )}

        {ekycStep === 'confirm' && (
          <ConfirmStep onConfirm={() => void beginConfirmCapture()} busy={confirmBusy} />
        )}

        {ekycStep === 'confirm_capture' && stream && (
          <div className="step-card capture-step">
            <h1>Confirm with your face</h1>
            <CaptureView
              stream={stream}
              duration={5}
              sessionId={sessionId}
              mode="confirm"
              onComplete={(p, crops) => void onConfirmComplete(p, crops)}
              onAbort={handleAbort}
              compact
            />
          </div>
        )}

        {ekycStep === 'submitted' && decision && (
          <>
            {submitError && (
              <p className="notice" role="alert">
                Saved locally, but submit failed: {submitError}
              </p>
            )}
            <SubmittedStep
              decision={decision}
              match={match}
              livenessVerdict={livenessPayload?.verdict ?? null}
              caseLink={caseLink}
              idPortraitUrl={idPortraitUrl}
              selfieUrl={bestSelfieUrl}
              onDone={() => {
                setFlow('landing');
                setEkycStep('upload');
                setFields({});
                setIdDataUrl(null);
                setIdPortraitUrl(null);
                setDecision(null);
                setCaseLink(null);
                setSelfieCrops([]);
                selfieEmbeddingsRef.current = [];
                cardEmbeddingRef.current = null;
                setMatch(null);
                setBestSelfieUrl(null);
              }}
            />
          </>
        )}
      </div>
    );
  }

  // ---------- Liveness-only (legacy demo) ----------
  return (
    <div className="app">
      <SiteHeader />
      <div className="hero">
        <h1>
          Liveness, on the <em>edge</em>
        </h1>
        <p className="lede">
          A browser-side proof-of-life detector. Every inference runs on your device.
        </p>
      </div>

      {phase === 'setup' && notice && (
        <p className="notice" role="alert">
          {notice}
        </p>
      )}

      {phase === 'setup' && (
        <div className="stage">
          <div className="video-card">
            {stream ? (
              <video ref={previewRef} autoPlay playsInline muted aria-label="Live camera preview" />
            ) : (
              <div className="preview-placeholder">Awaiting camera</div>
            )}
          </div>
          <div className="side">
            <div className="panel">
              <span className="panel-label">Session</span>
              <div className="field">
                <span className="field-label">Camera</span>
                <CameraPicker
                  value={cameraId}
                  onChange={setCameraId}
                  onStream={adoptStream}
                  onSwitch={switchCamera}
                />
              </div>
              <div className="field">
                <span className="field-label">Duration</span>
                <DurationSelect value={duration} onChange={setDuration} />
              </div>
              <div className="actions">
                <button
                  type="button"
                  className="primary"
                  disabled={!stream || !cameraId}
                  onClick={() => void startCapture()}
                >
                  Start session
                </button>
                <button type="button" className="ghost" onClick={() => setFlow('landing')}>
                  Back to eKYC
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {phase === 'capture' && stream && (
        <div className="stage">
          <CaptureView
            stream={stream}
            duration={duration}
            sessionId={sessionId}
            onComplete={(p) => void onLivenessComplete(p)}
            onAbort={handleAbort}
            compact={false}
          />
        </div>
      )}

      {phase === 'submitting' && (
        <div className="results-page">
          <p className="status-line">Saving result</p>
        </div>
      )}

      {phase === 'result' && payload && (
        <div>
          <ResultView
            durationS={payload.durationS}
            score={payload.score}
            verdict={payload.verdict}
            signals={payload.signals}
            pad={payload.pad}
            challenges={payload.challenges}
          />
          <div className="actions-row">
            <button
              type="button"
              onClick={() => {
                setPayload(null);
                setSessionId(newSessionId());
                setPhase('setup');
              }}
            >
              Run another
            </button>
            <a className="button-link" href={`${import.meta.env.BASE_URL}s/${payload.sessionId}`}>
              Open shareable link
            </a>
          </div>
          {error && <p className="submit-error">Not saved to the server: {error}</p>}
        </div>
      )}
    </div>
  );
}

function SiteHeader() {
  return (
    <header className="site-header">
      <div className="brand">
        <div className="brand-mark" aria-hidden="true">
          e
        </div>
        <div className="brand-name">
          ekyc<span className="dim">.demo</span>
        </div>
      </div>
      <nav className="nav-links" aria-label="Primary">
        <a href={`${import.meta.env.BASE_URL}review`}>Review</a>
      </nav>
    </header>
  );
}

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image load failed'));
    img.src = dataUrl;
  });
}
