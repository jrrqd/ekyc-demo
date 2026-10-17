import { useEffect, useRef, useState } from 'react';
import {
  getFaceLandmarker,
  type FaceDetectionResult,
  type FaceLandmarkerLike,
} from '../session/landmarker';
import { createSessionRuntime } from '../session/runtime';
import type {
  Duration,
  Provenance,
  SelfieCrop,
  SessionResultPayload,
  SignalKind,
  SignalStatus,
  Verdict,
} from '../types';
import { SIGNAL_LABEL } from '../session/constants';
import { InfoTip, ProvenanceBody } from './InfoTip';
import { PROVENANCE } from './provenance';
import { drawRoi } from '../pad/roi';
import { DEFAULT_OVAL, faceInOval } from '../signals/framing';
import { cropNormalizedBox } from '../ekyc/imagePrep';

export interface CaptureViewProps {
  stream: MediaStream;
  duration: Duration;
  sessionId: string;
  onComplete: (payload: SessionResultPayload, selfies: SelfieCrop[]) => void;
  /** Called when the session ends without a verdict (camera lost, user gave up). */
  onAbort?: (reason: string) => void;
  /** Full liveness session, or a short confirm-with-face capture. */
  mode?: 'liveness' | 'confirm';
  /** Hide the technical signal chips behind a Details toggle. */
  compact?: boolean;
}

interface LiveSignal {
  name: string;
  status: SignalStatus;
  provenance: Provenance;
}

interface PromptState {
  text: string;
  index: number;
  total: number;
}

/** Face ROI is cropped to this size for the PAD heuristics. */
const PAD_ROI_SIZE = 96;
/** Redraw the ROI no faster than this. PAD sampling runs at the same order. */
const PAD_ROI_INTERVAL_MS = 1000;

/** Give up if no usable face is detected this long after the session mounts. */
const ACQUIRE_TIMEOUT_MS = 12_000;

/** "Stay still" countdown between face acquisition and the session start. */
const GET_READY_MS = 3_000;

/**
 * Grace period before a face lost during the get-ready countdown sends the user
 * back to framing. Short enough that drifting out feels corrected, long enough
 * that a single dropped detection frame does not restart the countdown.
 */
const GET_READY_LOSE_GRACE_MS = 600;

/**
 * Black-frame watchdog.
 *
 * A camera can stay `active` and report valid dimensions while decoding every
 * frame to black, which fires neither `ended` nor `mute`. Without this the user
 * watches an empty box for ACQUIRE_TIMEOUT_MS and is then bounced to setup with
 * no explanation. MediaPipe is also fed the empty frames and returns a
 * degenerate landmark cluster, which is what the bogus "face 0.0% of frame"
 * readout actually was.
 */
const BLACK_LUMA_THRESHOLD = 4;
const BLACK_HOLD_MS = 1_500;
const BLACK_PROBE_INTERVAL_MS = 400;
const BLACK_PROBE_SIZE = 32;

/**
 * Session lifecycle.
 *
 * acquiring -> the user has no usable face yet, nothing is timed
 * getready   -> face acquired, a "stay still" countdown is running
 * running    -> the measured session, challenges and score
 */
type CapturePhase = 'acquiring' | 'getready' | 'running';

const PHASE_LABEL: Record<CapturePhase, string> = {
  acquiring: 'Framing',
  getready: 'Get ready',
  running: 'Recording',
};

export function CaptureView({
  stream,
  duration,
  sessionId,
  onComplete,
  onAbort,
  mode = 'liveness',
  compact = true,
}: CaptureViewProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const padCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const probeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const selfieCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const selfiesRef = useRef<SelfieCrop[]>([]);
  const startMsRef = useRef<number | null>(null);
  const startIsoRef = useRef<string | null>(null);
  const phaseRef = useRef<CapturePhase>('acquiring');
  const completedRef = useRef(false);
  const acquiredAtMsRef = useRef<number | null>(null);
  const mountMsRef = useRef<number | null>(null);
  const getReadyUntilRef = useRef<number | null>(null);
  const getReadyLostAtRef = useRef<number | null>(null);
  const pausedAtRef = useRef<number | null>(null);
  const landmarkerErrorRef = useRef<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // onComplete is a fresh closure on every App render. Holding it in a ref keeps
  // it out of the effect deps so the detection loop is never torn down mid-session.
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const effectiveDuration = mode === 'confirm' ? 5 : duration;

  const [remainingMs, setRemainingMs] = useState(effectiveDuration * 1000);
  const [liveSignals, setLiveSignals] = useState<Partial<Record<SignalKind, LiveSignal>>>({});
  const [framingState, setFramingState] = useState<'lost' | 'unsteady' | 'stable'>('lost');
  const [ovalHint, setOvalHint] = useState<string>('Position your face in the circle');
  const [prompt, setPrompt] = useState<PromptState | null>(null);
  const [debugInfo, setDebugInfo] = useState<string>('');
  const [landmarkerError, setLandmarkerError] = useState<string | null>(null);
  const [cameraLost, setCameraLost] = useState(false);
  const [acquireExpired, setAcquireExpired] = useState(false);
  const [paused, setPaused] = useState(false);
  const [cameraBlack, setCameraBlack] = useState(false);
  const [capturePhase, setCapturePhase] = useState<CapturePhase>('acquiring');
  const [getReadyLeft, setGetReadyLeft] = useState(0);
  const [showDetails, setShowDetails] = useState(false);
  /** 0..1 progress for the oval SVG arc (fills in getready, depletes in running). */
  const [ovalProgress, setOvalProgress] = useState(0);
  const [challengePulse, setChallengePulse] = useState(0);
  const satisfiedCountRef = useRef(0);

  const cameraBlackRef = useRef(false);

  const onAbortRef = useRef(onAbort);
  onAbortRef.current = onAbort;

  useEffect(() => {
    const video = videoRef.current!;

    if (!stream.active) {
      setLandmarkerError('Camera stream ended before the session started.');
      return;
    }

    video.srcObject = stream;

    // play() rejects if metadata has not loaded yet, and a rejected play() on a
    // fresh srcObject leaves a black frame. Retry once the first frame lands.
    // `muted` is already on the element, so autoplay is permitted.
    let stopped = false;
    const tryPlay = () => {
      if (stopped) return;
      video.play().catch((err: unknown) => {
        // AbortError just means a newer load/play superseded this one.
        if (err instanceof DOMException && err.name === 'AbortError') return;
        console.error('[CaptureView] video.play() failed:', err);
      });
    };
    video.addEventListener('loadeddata', tryPlay);
    tryPlay();

    // If the camera is unplugged or revoked mid-session the track ends. Without
    // this the session would sit there producing zero landmarks forever.
    const videoTrack = stream.getVideoTracks()[0];
    const handleTrackEnded = () => {
      if (stopped) return;
      setCameraLost(true);
    };
    videoTrack?.addEventListener('ended', handleTrackEnded);
    videoTrack?.addEventListener('mute', handleTrackEnded);

    if (!padCanvasRef.current) {
      padCanvasRef.current = document.createElement('canvas');
      padCanvasRef.current.width = PAD_ROI_SIZE;
      padCanvasRef.current.height = PAD_ROI_SIZE;
    }
    const padCtx = padCanvasRef.current.getContext('2d', { willReadFrequently: true })!;

    if (!probeCanvasRef.current) {
      probeCanvasRef.current = document.createElement('canvas');
      probeCanvasRef.current.width = BLACK_PROBE_SIZE;
      probeCanvasRef.current.height = BLACK_PROBE_SIZE;
    }
    const probeCtx = probeCanvasRef.current.getContext('2d', { willReadFrequently: true })!;

    // Black-frame state lives in refs: the tick closure is created once, so
    // reading it from state would capture a stale value forever.
    let blackSince: number | null = null;
    let lastBlackProbeMs = 0;

    const overlay = overlayRef.current!;
    const ctx = overlay.getContext('2d')!;
    let raf = 0;
    const runtime = createSessionRuntime(effectiveDuration, performance.now());
    let detector: FaceLandmarkerLike | null = null;
    let lastVideoTime = -1;
    let lastSignalEmit = 0;
    let lastRoiDrawMs = 0;
    let lastPromptKey: string | null = null;
    selfiesRef.current = [];
    if (!selfieCanvasRef.current) {
      selfieCanvasRef.current = document.createElement('canvas');
    }

    function resizeCanvas() {
      const v = videoRef.current!;
      overlay.width = v.videoWidth;
      overlay.height = v.videoHeight;
    }
    video.addEventListener('loadedmetadata', resizeCanvas);

    const clearTimer = () => {
      if (timerRef.current !== null) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };

    const finish = (forcedVerdict?: Verdict, reason?: string) => {
      if (completedRef.current) return;
      completedRef.current = true;
      clearTimer();
      // A verdict is only meaningful once the measured session ran. Aborting
      // during acquisition or the get-ready countdown writes no row, so a
      // failed attempt never pollutes the results table.
      if (phaseRef.current !== 'running' || startIsoRef.current === null) {
        onAbortRef.current?.(reason ?? 'no_face_acquired');
        return;
      }
      const r = runtime.finalize();
      // Pass crops with the payload so the caller can await embeddings before
      // matching, instead of racing a separate onSelfies state update.
      onCompleteRef.current(
        {
          sessionId,
          durationS: effectiveDuration as Duration,
          startedAtIso: startIsoRef.current,
          endedAtIso: new Date().toISOString(),
          score: r.score,
          verdict: forcedVerdict ?? r.verdict,
          signals: r.signals,
          pad: r.pad,
          challenges: r.challenges,
          provenance: PROVENANCE,
        },
        selfiesRef.current.slice(0, 4),
      );
    };

    // One interval drives both the get-ready countdown and the session timer.
    // It runs on wall clock rather than the RAF loop so it keeps ticking if the
    // video stalls, and it pauses while the tab is hidden so a backgrounded tab
    // cannot silently burn through either phase.
    const startTicker = () => {
      if (timerRef.current) return;
      timerRef.current = setInterval(() => {
        const now = performance.now();
        if (document.hidden) {
          pausedAtRef.current = now;
          return;
        }

        // Shove both deadlines forward by however long we were hidden, so the
        // pause is not charged to the user.
        if (pausedAtRef.current !== null) {
          const hidden = now - pausedAtRef.current;
          if (getReadyUntilRef.current !== null) getReadyUntilRef.current += hidden;
          if (startMsRef.current !== null) startMsRef.current += hidden;
          pausedAtRef.current = null;
        }

        if (phaseRef.current === 'getready') {
          const left = Math.max(0, (getReadyUntilRef.current ?? now) - now);
          setGetReadyLeft(left);
          // Fill the oval arc as the countdown approaches zero.
          setOvalProgress(1 - left / GET_READY_MS);
          if (left <= 0) {
            // Arm the measured session exactly now, so challenge timing and the
            // score both measure from here.
            runtime.beginSession(now);
            startMsRef.current = now;
            startIsoRef.current = new Date().toISOString();
            phaseRef.current = 'running';
            setCapturePhase('running');
            setOvalProgress(1);
          }
          return;
        }

        if (phaseRef.current === 'running' && startMsRef.current !== null) {
          const left = Math.max(0, startMsRef.current + effectiveDuration * 1000 - now);
          setRemainingMs(left);
          // Deplete the oval arc across the measured session.
          setOvalProgress(left / (effectiveDuration * 1000));
          if (left <= 0) finish();
        }
      }, 100);
    };

    const handleVisibility = () => {
      if (document.hidden) {
        pausedAtRef.current = performance.now();
        setPaused(true);
      } else {
        setPaused(false);
        // pausedAtRef is consumed by the countdown tick above.
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    const tick = async () => {
      if (stopped) return;
      if (!stream.active) {
        finish('fail', 'camera_disconnected');
        return;
      }
      const v = videoRef.current!;
      if (v.videoWidth === 0 || v.videoHeight === 0) {
        raf = requestAnimationFrame(tick);
        return;
      }
      if (overlay.width !== v.videoWidth) resizeCanvas();
      if (lastVideoTime === v.currentTime) {
        raf = requestAnimationFrame(tick);
        return;
      }
      lastVideoTime = v.currentTime;
      const nowMs = performance.now();

      // Watch for black frames before spending any work on detection.
      if (nowMs - lastBlackProbeMs > BLACK_PROBE_INTERVAL_MS) {
        lastBlackProbeMs = nowMs;
        if (meanLuma(v, probeCanvasRef.current!, probeCtx) < BLACK_LUMA_THRESHOLD) {
          if (blackSince === null) blackSince = nowMs;
          else if (nowMs - blackSince > BLACK_HOLD_MS && !cameraBlackRef.current) {
            cameraBlackRef.current = true;
            setCameraBlack(true);
            finish('fail', 'camera_black_frames');
            return;
          }
          setDebugInfo('camera is delivering black frames');
          raf = requestAnimationFrame(tick);
          return;
        }
        blackSince = null;
      }

      // Resolve the landmarker once and cache it on the closure. Awaiting
      // getFaceLandmarker() on every frame adds a microtask hop per frame for
      // no benefit; the singleton is already memoised.
      if (!detector) {
        try {
          detector = await getFaceLandmarker();
        } catch (err: unknown) {
          if (!landmarkerErrorRef.current) {
            landmarkerErrorRef.current = errorMessage(err);
            setLandmarkerError(landmarkerErrorRef.current);
          }
          raf = requestAnimationFrame(tick);
          return;
        }
      }

      let result: FaceDetectionResult;
      try {
        result = detector.detectForVideo(v, nowMs);
      } catch (err: unknown) {
        if (!landmarkerErrorRef.current) {
          landmarkerErrorRef.current = errorMessage(err);
          setLandmarkerError(landmarkerErrorRef.current);
        }
        raf = requestAnimationFrame(tick);
        return;
      }

      ctx.clearRect(0, 0, overlay.width, overlay.height);
      const landmarks = result.faceLandmarks?.[0] ?? [];

      const out = runtime.tick({
        landmarks,
        blendshapes: result.faceBlendshapes?.[0]?.categories ?? null,
        matrix: result.facialTransformationMatrixes?.[0]?.data ?? null,
        videoEl: v,
        videoWidth: v.videoWidth,
        videoHeight: v.videoHeight,
        nowMs,
        padCanvas: padCanvasRef.current,
      });

      // The PAD ROI only needs to be redrawn when a PAD sample is due; doing it
      // every frame is a full-video drawImage at 30fps for no benefit.
      const padDue = nowMs - lastRoiDrawMs > PAD_ROI_INTERVAL_MS;
      if (out.faceDetected && padCanvasRef.current && padDue) {
        drawRoi(padCtx, v, out.bbox, PAD_ROI_SIZE);
        lastRoiDrawMs = nowMs;
      }

      // Soft in-oval gate: countdown starts only when the face is inside the
      // guide oval at a usable size. Tolerances are generous.
      const oval = faceInOval(out.bbox, DEFAULT_OVAL);
      const faceUsable = out.faceDetected && oval.inside;
      const hintText =
        oval.hint === 'ready'
          ? mode === 'confirm'
            ? 'Face ready. Hold still.'
            : 'Face ready. Follow the prompts'
          : oval.hint === 'move_closer'
            ? 'Move closer'
            : oval.hint === 'move_back'
              ? 'Move back a little'
              : oval.hint === 'center'
                ? 'Center your face'
                : 'Position your face in the circle';
      setOvalHint(hintText);

      // Collect up to 4 frontal selfie crops during the measured session.
      if (
        phaseRef.current === 'running' &&
        out.selfie.keep &&
        selfiesRef.current.length < 4 &&
        out.faceDetected
      ) {
        try {
          const dataUrl = cropNormalizedBox(v, v.videoWidth, v.videoHeight, out.bbox, 224);
          selfiesRef.current.push({
            dataUrl,
            atMs: nowMs - (startMsRef.current ?? nowMs),
            yawDeg: out.yawDeg,
          });
        } catch {
          /* crop can fail if the video has no frame yet */
        }
      }
      if (phaseRef.current === 'getready') {
        // "Stay still" is only meaningful if we actually enforce staying still:
        // if the face drifts out, send them back to framing and restart.
        if (faceUsable) {
          getReadyLostAtRef.current = null;
        } else {
          if (getReadyLostAtRef.current === null) getReadyLostAtRef.current = nowMs;
          else if (nowMs - getReadyLostAtRef.current > GET_READY_LOSE_GRACE_MS) {
            phaseRef.current = 'acquiring';
            getReadyUntilRef.current = null;
            getReadyLostAtRef.current = null;
            acquiredAtMsRef.current = null;
            setCapturePhase('acquiring');
            setGetReadyLeft(0);
            clearTimer();
          }
        }
      }

      if (faceUsable && phaseRef.current === 'acquiring') {
        // Face acquired. Enter the get-ready phase rather than starting the
        // session immediately: the user needs a beat to settle and read the
        // first instruction before timing begins.
        acquiredAtMsRef.current = nowMs;
        getReadyUntilRef.current = nowMs + GET_READY_MS;
        setGetReadyLeft(GET_READY_MS);
        phaseRef.current = 'getready';
        setCapturePhase('getready');
        startTicker();
      } else if (phaseRef.current === 'acquiring' && mountMsRef.current !== null) {
        // Never acquired a face. Give up rather than sitting here forever with
        // the timer frozen at the full duration. With the framing gate gone,
        // the only way to still be here is that MediaPipe never returned a
        // landmark, so this always means 'no face detected'.
        const waited = nowMs - mountMsRef.current;
        if (waited > ACQUIRE_TIMEOUT_MS) {
          setAcquireExpired(true);
          finish('fail', 'no_face_acquired');
        }
      }
      setFramingState(
        !out.faceDetected ? 'lost' : oval.inside ? 'stable' : 'unsteady',
      );
      setDebugInfo(
        out.faceDetected
          ? `face ${(out.frameAreaPct * 100).toFixed(1)}% of frame`
          : 'no face detected',
      );

      const activeIndex =
        phaseRef.current === 'running'
          ? out.challenges.findIndex((c) => c.issuedAtMs <= nowMs && !c.satisfied)
          : -1;
      const total = out.challenges.length;
      const satisfiedCount = out.challenges.filter((c) => c.satisfied).length;
      if (satisfiedCount > satisfiedCountRef.current) {
        satisfiedCountRef.current = satisfiedCount;
        setChallengePulse((n) => n + 1);
      }
      const next = activeIndex === -1 ? null : out.challenges[activeIndex];
      const key = next ? `${activeIndex}:${next.prompt}` : `done:${satisfiedCount}`;
      if (key !== lastPromptKey) {
        lastPromptKey = key;
        if (next) {
          setPrompt({ text: next.prompt, index: activeIndex + 1, total });
        } else {
          setPrompt(null);
        }
      }

      if (nowMs - lastSignalEmit > 120) {
        setLiveSignals({
          blink: { name: SIGNAL_LABEL.blink, status: out.signals.blink.status, provenance: PROVENANCE.blink },
          mouth: { name: SIGNAL_LABEL.mouth, status: out.signals.mouth.status, provenance: PROVENANCE.mouth },
          headPose: { name: SIGNAL_LABEL.headPose, status: out.signals.headPose.status, provenance: PROVENANCE.headPose },
          gaze: { name: SIGNAL_LABEL.gaze, status: out.signals.gaze.status, provenance: PROVENANCE.gaze },
        });
        lastSignalEmit = nowMs;
      }

      raf = requestAnimationFrame(tick);
    };

    mountMsRef.current = performance.now();

    raf = requestAnimationFrame(tick);
    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
      document.removeEventListener('visibilitychange', handleVisibility);
      video.removeEventListener('loadeddata', tryPlay);
      videoTrack?.removeEventListener('ended', handleTrackEnded);
      videoTrack?.removeEventListener('mute', handleTrackEnded);
      clearTimer();
      video.removeEventListener('loadedmetadata', resizeCanvas);
    };
  }, [stream, effectiveDuration, sessionId, mode]);

  const bannerContent = computeBannerContent(
    capturePhase,
    getReadyLeft,
    prompt,
    ovalHint,
    mode,
  );

  const blocking = landmarkerError || cameraLost || acquireExpired || cameraBlack;

  return (
    <div className="video-card face-frame-card">
      <video ref={videoRef} autoPlay playsInline muted />
      <canvas ref={overlayRef} className="overlay" />
      <div className="face-mask" aria-hidden="true" />
      <div className={`face-guide solid ${framingState}`} aria-hidden="true" />
      <OvalProgress progress={ovalProgress} phase={capturePhase} />
      {challengePulse > 0 && (
        <div
          key={challengePulse}
          className="challenge-pass-ring"
          aria-hidden="true"
        />
      )}
      <InstructionBanner
        content={bannerContent}
        justPassed={challengePulse > 0 && capturePhase === 'running'}
        pulseKey={challengePulse}
      />
      <div className="hud-row">
        <div className="hud-left">
          <span className={`phase-chip ${capturePhase}`}>{PHASE_LABEL[capturePhase]}</span>
          <div
            className={
              capturePhase === 'running' && remainingMs <= 5000 ? 'timer urgent' : 'timer'
            }
          >
            {capturePhase === 'running'
              ? `${(remainingMs / 1000).toFixed(1)}s`
              : `${effectiveDuration}s`}
          </div>
        </div>
        {compact ? (
          <button
            type="button"
            className="ghost details-toggle"
            onClick={() => setShowDetails((v) => !v)}
          >
            {showDetails ? 'Hide details' : 'Details'}
          </button>
        ) : null}
        {(!compact || showDetails) && <SignalHUD signals={liveSignals} />}
      </div>
      {paused && !blocking && (
        <div className="capture-paused" role="status">Paused while the tab is hidden</div>
      )}
      {blocking && (
        <div className="capture-error" role="alert">
          {landmarkerError && (
            <>
              <strong>Detector failed to load.</strong> {landmarkerError}
            </>
          )}
          {cameraLost && (
            <>
              <strong>Camera disconnected.</strong> Reconnect it and start a new session.
            </>
          )}
          {cameraBlack && (
            <>
              <strong>Black frames.</strong> The camera is active but every frame
              is empty. Close any other app using the camera, then start again.
            </>
          )}
          {acquireExpired && (
            <>
              <strong>No face detected.</strong> Make sure you are in good light
              and face the camera, then start a new session.
            </>
          )}
        </div>
      )}
      {!blocking && <div className="capture-debug">{debugInfo}</div>}
    </div>
  );
}

function computeBannerContent(
  phase: CapturePhase,
  getReadyLeftMs: number,
  prompt: PromptState | null,
  ovalHint: string,
  mode: 'liveness' | 'confirm',
): { prompt: string; hint: string; urgent: boolean } {
  // An active challenge always wins: it is the thing the user must do next.
  if (phase === 'running' && prompt && mode === 'liveness') {
    return {
      prompt: prompt.text,
      hint: `Challenge ${prompt.index} of ${prompt.total}`,
      urgent: true,
    };
  }

  if (phase === 'getready') {
    const seconds = Math.max(1, Math.ceil(getReadyLeftMs / 1000));
    return {
      prompt: `Starting in ${seconds}`,
      hint: 'Hold still and keep your face inside the circle.',
      urgent: true,
    };
  }

  if (phase === 'acquiring') {
    return {
      prompt: ovalHint,
      hint:
        mode === 'confirm'
          ? 'We will match this face to your earlier selfie.'
          : 'The session starts once your face is framed.',
      urgent: false,
    };
  }

  if (mode === 'confirm') {
    return {
      prompt: 'Blink once to confirm',
      hint: 'Keep your face inside the circle.',
      urgent: true,
    };
  }

  // Running, but between challenges.
  return {
    prompt: ovalHint || 'Keep following the prompts',
    hint: 'Watch the screen for the next instruction.',
    urgent: false,
  };
}

function InstructionBanner({
  content,
  justPassed,
  pulseKey,
}: {
  content: { prompt: string; hint: string; urgent: boolean };
  justPassed?: boolean;
  pulseKey?: number;
}) {
  return (
    // aria-live so each new challenge is announced to screen readers. The
    // prompt is the single most important dynamic content on this screen.
    <div
      className={`instruction-banner ${content.urgent ? 'urgent' : ''}`}
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      <div className="prompt" key={content.prompt}>
        {content.prompt}
      </div>
      <div className="hint">{content.hint}</div>
      {justPassed && pulseKey != null && pulseKey > 0 && (
        <div className="challenge-pass-pill" key={`pass-${pulseKey}`}>
          Challenge passed
        </div>
      )}
    </div>
  );
}

/** SVG ellipse that tracks get-ready fill / session depletion around the face oval. */
function OvalProgress({
  progress,
  phase,
}: {
  progress: number;
  phase: CapturePhase;
}) {
  if (phase === 'acquiring') return null;
  const clamped = Math.max(0, Math.min(1, progress));
  // Approximate circumference of the guide ellipse (rx=50, ry=62.5 in viewBox).
  const circ = 355;
  const offset = circ * (1 - clamped);
  return (
    <svg
      className="oval-progress"
      viewBox="0 0 100 125"
      aria-hidden="true"
    >
      <ellipse
        className="oval-progress-track"
        cx="50"
        cy="62.5"
        rx="48"
        ry="60"
        fill="none"
        strokeWidth="2.5"
        pathLength={circ}
      />
      <ellipse
        className="oval-progress-arc"
        cx="50"
        cy="62.5"
        rx="48"
        ry="60"
        fill="none"
        strokeWidth="2.5"
        pathLength={circ}
        strokeDasharray={circ}
        strokeDashoffset={offset}
      />
    </svg>
  );
}

const CHIP_ORDER: SignalKind[] = ['blink', 'mouth', 'headPose', 'gaze'];

/** Rec.709 mean luminance of a downscaled video frame. */
function meanLuma(video: HTMLVideoElement, canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D): number {
  try {
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) {
      sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    }
    return sum / (data.length / 4);
  } catch {
    // getImageData can throw on a tainted canvas; assume usable rather than
    // declaring the camera black on a read failure.
    return 255;
  }
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return 'Face model unavailable';
}

function SignalHUD({ signals }: { signals: Partial<Record<SignalKind, LiveSignal>> }) {
  // Fixed order so the chips never jump around as state updates land.
  const entries = CHIP_ORDER.filter((k) => signals[k]).map((k) => [k, signals[k]!] as const);
  return (
    <div className="signal-hud">
      {entries.map(([k, s]) => (
        <InfoTip
          key={k}
          id={`tip-live-${k}`}
          label={
            <span className={`chip ${s.status}`}>
              <span className="dot" /> {s.name}
            </span>
          }
          body={<ProvenanceBody provenance={s.provenance} />}
        />
      ))}
    </div>
  );
}