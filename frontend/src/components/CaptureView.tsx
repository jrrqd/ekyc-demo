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

export function CaptureView({ stream, duration, sessionId, onComplete, onAbort }: CaptureViewProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const padCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const startMsRef = useRef<number | null>(null);
  const startIsoRef = useRef<string | null>(null);
  const phaseRef = useRef<'acquiring' | 'running'>('acquiring');
  const completedRef = useRef(false);
  const faceReadyRef = useRef(false);
  const acquiredAtMsRef = useRef<number | null>(null);
  const mountMsRef = useRef<number | null>(null);
  const pausedAtRef = useRef<number | null>(null);
  const landmarkerErrorRef = useRef<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // onComplete is a fresh closure on every App render. Holding it in a ref keeps
  // it out of the effect deps so the detection loop is never torn down mid-session.
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const [remainingMs, setRemainingMs] = useState(duration * 1000);
  const [faceReady, setFaceReady] = useState(false);
  const [liveSignals, setLiveSignals] = useState<Partial<Record<SignalKind, LiveSignal>>>({});
  const [framingState, setFramingState] = useState<'lost' | 'unsteady' | 'stable'>('lost');
  const [prompt, setPrompt] = useState<PromptState | null>(null);
  const [debugInfo, setDebugInfo] = useState<string>('');
  const [landmarkerError, setLandmarkerError] = useState<string | null>(null);
  const [cameraLost, setCameraLost] = useState(false);
  const [acquireExpired, setAcquireExpired] = useState(false);
  const [paused, setPaused] = useState(false);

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
      if (!acquiredAtMsRef.current) {
        onAbortRef.current?.(reason ?? 'no_face_acquired');
        return;
      }
      const r = runtime.finalize();
      onCompleteRef.current({
        sessionId,
        durationS: duration,
        startedAtIso: startIsoRef.current!,
        endedAtIso: new Date().toISOString(),
        score: r.score,
        verdict: forcedVerdict ?? r.verdict,
        signals: r.signals,
        pad: r.pad,
        challenges: r.challenges,
        provenance: PROVENANCE,
      });
    };

    // Wall-clock countdown on an interval rather than the RAF loop, so it keeps
    // ticking if the video stalls. It is paused while the tab is hidden so a
    // backgrounded tab cannot silently burn the session.
    const startCountdown = () => {
      if (timerRef.current) return;
      timerRef.current = setInterval(() => {
        if (phaseRef.current !== 'running' || startMsRef.current === null) return;
        if (document.hidden) {
          pausedAtRef.current = performance.now();
          return;
        }
        // Account for time spent hidden so the pause is not counted against
        // the user when they come back.
        if (pausedAtRef.current !== null) {
          startMsRef.current += performance.now() - pausedAtRef.current;
          pausedAtRef.current = null;
        }
        const left = Math.max(0, startMsRef.current + duration * 1000 - performance.now());
        setRemainingMs(left);
        if (left <= 0) finish();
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
      if (landmarks.length > 0) {
        drawLandmarks(ctx, landmarks, true);
        if (!faceReadyRef.current) {
          faceReadyRef.current = true;
          setFaceReady(true);
        }
      }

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
      const faceUsable =
        out.faceDetected &&
        out.frameAreaPct > 0.04 &&
        out.framingStatus !== 'lost';
      if (faceUsable && !acquiredAtMsRef.current) {
        acquiredAtMsRef.current = nowMs;
        startMsRef.current = nowMs;
        startIsoRef.current = new Date().toISOString();
        phaseRef.current = 'running';
        startCountdown();
      } else if (!acquiredAtMsRef.current && mountMsRef.current !== null) {
        // Never acquired a face. Give up rather than sitting here forever with
        // the timer frozen at the full duration.
        const waited = nowMs - mountMsRef.current;
        if (waited > ACQUIRE_TIMEOUT_MS) {
          setAcquireExpired(true);
          finish('fail', 'no_face_acquired');
        }
      }
      setFramingState(out.framingStatus);
      setDebugInfo(
        out.faceDetected
          ? `face ${(out.frameAreaPct * 100).toFixed(1)}% of frame`
          : 'no face detected',
      );

      const activeIndex = out.challenges.findIndex(
        (c) => c.issuedAtMs <= nowMs && !c.satisfied,
      );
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

  const bannerContent = computeBannerContent(prompt, faceReady);

  const blocking = landmarkerError || cameraLost || acquireExpired;

  return (
    <div className="video-card">
      <video ref={videoRef} autoPlay playsInline muted />
      <canvas ref={overlayRef} className="overlay" />
      <div className={`face-guide ${framingState}`} aria-hidden="true" />
      <InstructionBanner content={bannerContent} />
      <div className="hud-row">
        <div className="timer">{(remainingMs / 1000).toFixed(1)}s</div>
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
          {acquireExpired && (
            <>
              <strong>No face detected.</strong> Make sure you are in good light and
              face the camera, then start a new session.
            </>
          )}
        </div>
      )}
      {!blocking && <div className="capture-debug">{debugInfo}</div>}
    </div>
  );
}

function computeBannerContent(
  prompt: PromptState | null,
  faceReady: boolean,
): { prompt: string; hint: string; urgent: boolean } {
  if (prompt) {
    return {
      prompt: prompt.text,
      hint: `Challenge ${prompt.index} of ${prompt.total}`,
      urgent: true,
    };
  }
  if (!faceReady) {
    return {
      prompt: 'Position your face in the circle',
      hint: 'Move back until your face fits inside the outline',
      urgent: false,
    };
  }
  return {
    prompt: 'Get ready',
    hint: 'A challenge is coming. Keep your face in the circle.',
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