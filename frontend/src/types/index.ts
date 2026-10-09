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

export type DocType = 'ktp' | 'philsys';

export type EkycDecision = 'approved' | 'review' | 'rejected';

export type CaseStatus = 'pending_review' | 'verified' | 'rejected' | 'deleted';

export type MatchBand = 'accept' | 'review' | 'reject';

export interface MatchResult {
  score: number;
  band: MatchBand;
  thresholdAccept: number;
  thresholdReview: number;
}

export interface DocumentFields {
  [key: string]: string | null | undefined;
}

export interface DocumentResult {
  docType: DocType;
  fields: DocumentFields;
  warnings: string[];
  edited: boolean;
  quality?: { blur: number; glare: number; ok: boolean };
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
  flow?: 'liveness' | 'ekyc';
  docType?: DocType;
  matchScore?: number;
  decision?: EkycDecision;
  document?: DocumentFields;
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

export interface SelfieCrop {
  dataUrl: string;
  atMs: number;
  yawDeg: number;
}

export interface ReviewTask {
  taskId: string;
  caseId: string;
  kind: 'liveness' | 'card_match';
  status: 'pending' | 'approved' | 'rejected';
  decidedAt?: number | null;
  decidedBy?: string | null;
  reason?: string | null;
}

export interface CaseRecord {
  caseId: string;
  createdAt: number;
  status: CaseStatus;
  docType?: DocType | null;
  automatedDecision?: EkycDecision | null;
  matchScore?: number | null;
  livenessVerdict?: Verdict | null;
  livenessScore?: number | null;
  document?: DocumentFields | null;
  signals?: Record<string, SignalResult> | null;
  pad?: PadFinding[] | null;
  challenges?: ChallengeRecord[] | null;
  media: string[];
  mediaDeleted: boolean;
  tasks?: ReviewTask[];
  audit?: AuditEntry[];
}

export interface AuditEntry {
  id: number;
  caseId?: string | null;
  taskId?: string | null;
  actor: string;
  action: string;
  detail?: string | null;
  createdAt: number;
}

export interface QueueItem {
  caseId: string;
  taskId: string;
  taskKind: 'liveness' | 'card_match';
  taskStatus: string;
  caseStatus: CaseStatus;
  createdAt: number;
  docType?: string | null;
  automatedDecision?: string | null;
  maskedName?: string | null;
}
