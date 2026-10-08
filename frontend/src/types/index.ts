export type Duration = 5 | 15 | 30;

export type Verdict = 'genuine' | 'review' | 'spoof' | 'fail';

export type SignalKind = 'blink' | 'mouth' | 'headPose' | 'gaze';

export type SignalStatus = 'pending' | 'pass' | 'fail' | 'warn';

export interface SignalResult {
  kind: SignalKind;
  status: SignalStatus;
  weight: number;
  observed: number;
  required: number;
  /** When the signal first became satisfied, ms since session start. */
  passedAtMs?: number;
  notes?: string;
}

export type PadKind = 'flat_texture' | 'screen_pattern' | 'rigid_framing' | 'hue_drift' | 'specular';

export interface PadFinding {
  kind: PadKind;
  fired: boolean;
  metric: number;
  threshold: number;
  notes?: string;
}

export interface ChallengeRecord {
  prompt: string;
  issuedAtMs: number;
  completedAtMs?: number;
  satisfied: boolean;
}

export interface SessionResultPayload {
  sessionId: string;
  durationS: Duration;
  startedAtIso: string;
  endedAtIso: string;
  score: number;
  verdict: Verdict;
  signals: Record<string, SignalResult>;
  pad: PadFinding[];
  challenges: ChallengeRecord[];
  provenance: Record<string, Provenance>;
}

export interface Provenance {
  label: string;
  source: string;
  method: string;
  weight: number;
  confidence?: number;
}

export type SessionPhase =
  | 'idle'
  | 'acquiring'
  | 'running'
  | 'scoring'
  | 'done'
  | 'error';

export interface SessionState {
  phase: SessionPhase;
  durationS: Duration;
  startedAtMs?: number;
  endsAtMs?: number;
  currentChallenge?: ChallengeRecord;
  signals: Record<SignalKind, SignalResult>;
  pad: PadFinding[];
  score?: number;
  verdict?: Verdict;
  errorMessage?: string;
}