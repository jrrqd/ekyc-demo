import { useCallback, useEffect, useRef, useState } from 'react';
import { CameraPicker } from './components/CameraPicker';
import { DurationSelect } from './components/DurationSelect';
import { CaptureView } from './components/CaptureView';
import { ResultView } from './components/ResultView';
import { openStream, stopStream } from './session/camera';
import { abortMessage } from './session/constants';
import { apiSessionUrl, apiSessionsUrl, isValidSessionId, sessionIdFromPath } from './session/api';
import type { Duration, SessionResultPayload } from './types';

function newSessionId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `s_${Date.now().toString(36)}_${rand}`;
}

export function App() {
  const [cameraId, setCameraId] = useState<string | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [duration, setDuration] = useState<Duration>(15);
  const [phase, setPhase] = useState<'setup' | 'capture' | 'submitting' | 'result'>('setup');
  // Lazy initialiser: newSessionId must not run on every render.
  const [sessionId, setSessionId] = useState(newSessionId);
  const [payload, setPayload] = useState<SessionResultPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Why the last session ended without a verdict, so the bounce back to setup
  // is explained rather than silent.
  const [notice, setNotice] = useState<string | null>(null);
  // Shareable results route: /<base>/s/<sessionId>
  const [sharedId] = useState(() => sessionIdFromPath(window.location.pathname));
  const [shared, setShared] = useState<SessionResultPayload | null>(null);
  const [sharedState, setSharedState] = useState<'idle' | 'loading' | 'ready' | 'missing' | 'error'>('idle');

  // App owns the camera stream. CameraPicker only hands one over; ending the
  // tracks here is what actually releases the device.
  const streamRef = useRef<MediaStream | null>(null);

  const adoptStream = useCallback((next: MediaStream) => {
    const prev = streamRef.current;
    if (prev && prev !== next) stopStream(prev);
    streamRef.current = next;
    setStream(next);
  }, []);

  useEffect(() => () => stopStream(streamRef.current), []);

  // A shareable results page loads its payload from the API instead of
  // re-running detection. Previously /s/{id} rendered the setup form.
  useEffect(() => {
    if (!sharedId) return;
    let cancelled = false;
    if (!isValidSessionId(sharedId)) {
      // A results path with an unusable id. Show not-found rather than
      // silently rendering the live camera app.
      setSharedState('missing');
      return;
    }
    setSharedState('loading');
    fetch(apiSessionUrl(sharedId))
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((data: SessionResultPayload) => {
        if (cancelled) return;
        setShared(data);
        setSharedState('ready');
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

  // Release the camera before CameraPicker reopens one, otherwise the device
  // is still held and getUserMedia can fail on some platforms.
  // A stable callback ref. An inline arrow would re-run on every render and
  // reassign srcObject, which can stall playback mid-preview.
  const previewRef = useCallback((el: HTMLVideoElement | null) => {
    const current = streamRef.current;
    if (!el || !current) return;
    if (el.srcObject === current) return;
    el.srcObject = current;
    el.play().catch(() => {
      /* autoplay refused; the capture view retries on loadeddata */
    });
  }, []);

  // Reopen the stream on the newly selected device. The dropdown previously
  // only changed a label while the feed stayed on the original camera.
  const switchCamera = useCallback(
    async (deviceId: string) => {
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
        // Permission revoked or device busy: fall back to no preview. The
        // picker will re-list on the next devicechange.
        setStream(null);
      }
    },
    [],
  );

  /**
   * Open a dedicated track for the capture phase.
   *
   * The preview and the capture view each own their own <video> element, so
   * going to capture unmounts the element the stream was playing in. Handing
   * the existing stream to a fresh element can leave that element live but
   * black: the track stays `active` and still reports valid dimensions, while
   * every decoded frame is empty. Re-opening the track sidesteps the re-bind
   * entirely. MediaPipe stays warm, since the landmarker is a module singleton.
   */
  async function startCapture() {
    setNotice(null);
    let next: MediaStream;
    try {
      next = await openStream(cameraId);
    } catch {
      setNotice('Could not start the camera. Check browser permissions and close any other app using it.');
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

  // Session ended without a verdict (no face, camera pulled). Return to setup
  // but keep the live stream so a retry is immediate.
  const handleAbort = useCallback((reason: string) => {
    setPhase('setup');
    setSessionId(newSessionId());
    setNotice(abortMessage(reason));
  }, []);

  async function onComplete(p: SessionResultPayload) {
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
      // Results still render locally; only persistence failed.
      setError(e instanceof Error ? e.message : 'network error');
    } finally {
      setPhase('result');
    }
  }

  // Shareable results page. Renders instead of the live app so a shared link
  // never asks for camera access.
  if (sharedId) {
    return (
      <div className="app">
        <SiteHeader />
        {sharedState === 'loading' && <p className="status-line">Loading result</p>}
        {sharedState === 'missing' && (
          <div className="shared-missing">
            <h1>Result not found</h1>
            <p>
              No session with the id <code>{sharedId}</code> is stored on this
              server. It may have been created on a different deployment, or the
              link may be incomplete.
            </p>
            <button onClick={leaveSharedView}>Run your own session</button>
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
              <button onClick={leaveSharedView}>Run your own session</button>
            </div>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="app">
      <SiteHeader />

      <div className="hero">
        <h1>
          Liveness, on the <em>edge</em>
        </h1>
        <p className="lede">
          A browser-side proof-of-life detector. Every inference runs on your
          device. No images leave the page.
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
              <video
                ref={previewRef}
                autoPlay
                playsInline
                muted
                aria-label="Live camera preview"
              />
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
                  className="primary"
                  disabled={!stream || !cameraId}
                  onClick={() => void startCapture()}
                >
                  Start session
                </button>
              </div>
            </div>
            <div className="panel">
              <p>
                Pick a duration, then follow the on-screen prompts. A
                randomized prompt is what makes this not a video replay.
              </p>
              <p>
                Everything runs locally. The result is the only thing sent to
                the server, and only when a backend is reachable.
              </p>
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
            onComplete={onComplete}
            onAbort={handleAbort}
          />
          <div className="side">
            <div className="panel">
              <p className="session-meta">{duration}s session</p>
              <p>
                Hold steady and follow the on-screen prompts. The countdown
                starts once your face is framed.
              </p>
            </div>
          </div>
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
              onClick={() => {
                // Keep the live stream: MediaPipe is already warm, so the next
                // run starts immediately instead of re-acquiring the camera.
                setPayload(null);
                setSessionId(newSessionId());
                setPhase('setup');
              }}
            >
              Run another
            </button>
            <a className="button-link" href={`/s/${payload.sessionId}`}>Open shareable link</a>
          </div>
          {error && <p className="submit-error">Not saved to the server: {error}</p>}
        </div>
      )}

      <div className="colophon">
        <div className="disclaimer" id="method" role="note" aria-label="Demo disclaimer">
          <div>
            <strong>Demo only.</strong>{' '}
            This page performs a <span className="accent">liveness</span> check:
            it confirms the person in front of the camera is a live human and
            not a printout, a screen, or a held photo. It does not match a face
            to any template, enroll you, or verify identity.
            <span className="method">
              Method: 478 landmarks plus 52 blendshapes drive four active signals
              (blink, mouth, head turn, gaze) and randomized on-screen challenges.
              Five presentation-attack heuristics inspect the cropped face ROI.
              Hover any score on the result page for the source and threshold
              behind it.
            </span>
          </div>
        </div>
        <p className="limits-note" id="limits">
          Heuristic presentation-attack detection, not a trained model. It catches
          flat printouts and naive screen replay. High-quality masks and angled
          displays can still pass. Desktop browsers only.
        </p>
      </div>
    </div>
  );
}

function SiteHeader() {
  return (
    <header className="site-header">
      <div className="brand">
        <div className="brand-mark" aria-hidden="true">L</div>
        <div className="brand-name">
          liveness<span className="dim">.demo</span>
        </div>
      </div>
      <nav className="nav-links" aria-label="Primary">
        <a href="#method">Method</a>
        <a href="#limits">Limits</a>
      </nav>
    </header>
  );
}
