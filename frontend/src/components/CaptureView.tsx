import { useEffect, useRef, useState } from 'react';
import {
  getFaceLandmarker,
  type FaceDetectionResult,
  type FaceLandmarkerLike,
} from '../session/landmarker';
import { drawLandmarks } from '../pad/roi';
import { createSessionRuntime } from '../session/runtime';
import type {
  Duration,
  Provenance,
  SessionResultPayload,
  SignalKind,
  SignalStatus,
  Verdict,
} from '../types';
import { SIGNAL_LABEL } from '../session/constants';
import { InfoTip, ProvenanceBody } from './InfoTip';
import { PROVENANCE } from './provenance';
import { drawRoi } from '../pad/roi';

export interface CaptureViewProps {
  stream: MediaStream;
  duration: Duration;
  sessionId: string;
  onComplete: (payload: SessionResultPayload) => void;
  /** Called when the session ends without a verdict (camera lost, user gave up). */
  onAbort?: (reason: string) => void;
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

export function CaptureView({ stream, duration, sessionId, onComplete, onAbort }: CaptureViewProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const padCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const probeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const startMsRef = useRef<number | null>(null);
  const startIsoRef = useRef<string | null>(null);
  const phaseRef = useRef<CapturePhase>('acquiring');
  const completedRef = useRef(false);
  const acquiredAtMsRef = useRef<number | null>(null);
  const mountMsRef = useRef<number | null>(null);
  const getReadyUntilRef = useRef<number | null>(null);
  const getReadyLostAtRef = useRef<number | null>(null);
  // Tracks whether the detector ever returned any landmarks during this step.
  // Used at the 12s timeout to choose between 'no_face_acquired' and
  // 'face_too_small', which point the user at different fixes.
  const faceEverDetectedRef = useRef(false);
  const pausedAtRef = useRef<number | null>(null);
  const landmarkerErrorRef = useRef<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // onComplete is a fresh closure on every App render. Holding it in a ref keeps
  // it out of the effect deps so the detection loop is never torn down mid-session.
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const [remainingMs, setRemainingMs] = useState(duration * 1000);
  const [liveSignals, setLiveSignals] = useState<Partial<Record<SignalKind, LiveSignal>>>({});
  const [framingState, setFramingState] = useState<'lost' | 'unsteady' | 'stable'>('lost');
  const [prompt, setPrompt] = useState<PromptState | null>(null);
  const [debugInfo, setDebugInfo] = useState<string>('');
  const [landmarkerError, setLandmarkerError] = useState<string | null>(null);
  const [cameraLost, setCameraLost] = useState(false);
  const [acquireExpired, setAcquireExpired] = useState(false);
  const [abortReason, setAbortReason] = useState<string>('no_face_acquired');
  const [paused, setPaused] = useState(false);
  const [cameraBlack, setCameraBlack] = useState(false);
  const [capturePhase, setCapturePhase] = useState<CapturePhase>('acquiring');
  const [getReadyLeft, setGetReadyLeft] = useState(0);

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
    const runtime = createSessionRuntime(duration, performance.now());
    let detector: FaceLandmarkerLike | null = null;
    let lastVideoTime = -1;
    let lastSignalEmit = 0;
    let lastRoiDrawMs = 0;
    let lastPromptKey: string | null = null;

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
      onCompleteRef.current({
        sessionId,
        durationS: duration,
        startedAtIso: startIsoRef.current,
        endedAtIso: new Date().toISOString(),
        score: r.score,
        verdict: forcedVerdict ?? r.verdict,
        signals: r.signals,
        pad: r.pad,
        challenges: r.challenges,
        provenance: PROVENANCE,
      });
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
          if (left <= 0) {
            // Arm the measured session exactly now, so challenge timing and the
            // score both measure from here.
            runtime.beginSession(now);
            startMsRef.current = now;
            startIsoRef.current = new Date().toISOString();
            phaseRef.current = 'running';
            setCapturePhase('running');
          }
          return;
        }

        if (phaseRef.current === 'running' && startMsRef.current !== null) {
          const left = Math.max(0, startMsRef.current + duration * 1000 - now);
          setRemainingMs(left);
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
      if (landmarks.length > 0) drawLandmarks(ctx, landmarks, true);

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

      // Start the countdown only once the face is actually inside the oval.
      // The 0.04 area threshold is deliberately low — anyone with a face
      // visible enough to draw landmarks should also have enough area to
      // start the timer. This means the user doesn't lose seconds waiting
      // for MediaPipe to warm up.
      // framingStatus is the single source of truth. The previous literal
      // `frameAreaPct > 0.04` silently disagreed with framing.ts (which gates
      // 'lost' on areaEMA < 0.06) and produced a no-face error for a face that
      // was detected but at the wrong distance.
      const faceUsable = out.faceDetected && out.framingStatus !== 'lost';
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
        // Never acquired a usable face. Give up rather than sitting here forever
        // with the timer frozen at the full duration. The reason depends on
        // whether the detector ever returned any landmarks: a face that was
        // never seen points the user at lighting or permission; a face that
        // was found but did not fill the frame points them at distance.
        const waited = nowMs - mountMsRef.current;
        if (waited > ACQUIRE_TIMEOUT_MS) {
          setAcquireExpired(true);
          setAbortReason(faceEverDetectedRef.current ? 'face_too_small' : 'no_face_acquired');
          finish('fail', faceEverDetectedRef.current ? 'face_too_small' : 'no_face_acquired');
        }
      }
      setFramingState(out.framingStatus);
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
  }, [stream, duration, sessionId]);

  const bannerContent = computeBannerContent(capturePhase, getReadyLeft, prompt);

  const blocking = landmarkerError || cameraLost || acquireExpired || cameraBlack;

  return (
    <div className="video-card">
      <video ref={videoRef} autoPlay playsInline muted />
      <canvas ref={overlayRef} className="overlay" />
      <div className={`face-guide ${framingState}`} aria-hidden="true" />
      <InstructionBanner content={bannerContent} />
      <div className="hud-row">
        <div className="hud-left">
          <span className={`phase-chip ${capturePhase}`}>{PHASE_LABEL[capturePhase]}</span>
          <div className="timer">
            {capturePhase === 'running' ? `${(remainingMs / 1000).toFixed(1)}s` : `${duration}s`}
          </div>
        </div>
        <SignalHUD signals={liveSignals} />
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
              <strong>{abortReason === 'face_too_small' ? 'Move closer' : 'No face detected'}.</strong>{' '}
              {abortReason === 'face_too_small'
                ? 'Your face was found but it did not fill enough of the frame. Move closer to the camera and start a new session.'
                : 'Make sure you are in good light and face the camera, then start a new session.'}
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
): { prompt: string; hint: string; urgent: boolean } {
  // An active challenge always wins: it is the thing the user must do next.
  if (phase === 'running' && prompt) {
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
      prompt: 'Position your face in the circle',
      hint: 'The session starts once your face is framed.',
      urgent: false,
    };
  }

  // Running, but between challenges.
  return {
    prompt: 'Keep following the prompts',
    hint: 'Watch the screen for the next instruction.',
    urgent: false,
  };
}

function InstructionBanner({ content }: { content: { prompt: string; hint: string; urgent: boolean } }) {
  return (
    // aria-live so each new challenge is announced to screen readers. The
    // prompt is the single most important dynamic content on this screen.
    <div
      className={`instruction-banner ${content.urgent ? 'urgent' : ''}`}
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      <div className="prompt">{content.prompt}</div>
      <div className="hint">{content.hint}</div>
    </div>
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