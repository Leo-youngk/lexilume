import type { FeedbackResponseV1, ScenePayloadV1 } from "../schemas/scene";

export type Accent = "us" | "uk";

export const MEDIA_BITS = {
  img: 1,
  uk: 2,
  us: 4,
  ex: 8,
  ex2: 16,
} as const;

export const INDEX_FLAGS = {
  curated: 1,
  hasScene: 2,
  multiSense: 4,
  hasClozeSafeEx0: 8,
} as const;

/** Compact row from public/data/index.json */
export type CompactIndexRow = [
  string, // 0: primarySenseId
  string, // 1: entryId
  string, // 2: word
  string, // 3: pos + zh
  string, // 4: ipa
  number, // 5: cefrIdx
  number, // 6: topicIdx
  number, // 7: mediaBits
  number, // 8: flags
  number, // 9: chunkId
];

export interface DataManifest {
  schemaVersion: 1;
  version: string;
  builtAt: string;
  upstreamRepo: string;
  upstreamCommit: string;
  attribution: string;
  chunkSize: number;
  chunkCount: number;
  counts: {
    entries: number;
    upstreamWords: number;
    curatedWords: number;
    senses: number;
    multiSenseWords: number;
    examples: number;
    clozeSafeExamples: number;
    curatedScenes: number;
  };
  files: {
    index: string;
    curatedScenes: string;
    entriesPrefix: string;
    mediaBase: string;
  };
}

export interface CompactIndexFile {
  schemaVersion: 1;
  upstreamCommit: string;
  chunkSize: number;
  totalEntries: number;
  upstreamEntries: number;
  curatedEntries: number;
  totalSenses: number;
  topics: [string, string][];
  cefr: string[];
  rows: CompactIndexRow[];
}

export interface WordRef {
  senseId: string;
  entryId: string;
  word: string;
  zh: string;
  ipa: string;
  cefrIdx: number;
  topicIdx: number;
  media: number;
  flags: number;
  chunkId: number;
  order: number;
  isPersonal?: boolean;
}

export interface AuditedExample {
  en: string;
  zh: string;
  clozeSpans: [number, number][];
  clozeSafe: boolean;
  leakReason?: string;
  senseIndex: number;
}

export interface CompiledSense {
  senseId: string;
  senseIndex: number;
  pos: string;
  zh: string;
  en: string;
  imageMatch: "verified_primary" | "unverified" | "none";
  hasScene: boolean;
}

export interface CompiledEntry {
  entryId: string;
  primarySenseId: string;
  layer: "atlas" | "curated" | "personal";
  w: string;
  uk: string;
  us: string;
  senses: CompiledSense[];
  ex: AuditedExample[];
  col: string[];
  fam: string[];
  syn: string[];
  ant: string[];
  tip: string;
  cefr: string;
  topic: string;
  note?: string;
  media: number;
  separable?: boolean;
  aliasesZh?: string[];
  sceneIds: string[];
}

/** Serialized FSRS-6 state (epoch ms for compact JSON safety). */
export interface SerializedFsrsCard {
  due: number;
  s: number;
  d: number;
  el: number;
  sd: number;
  ls: number;
  reps: number;
  lapses: number;
  st: 0 | 1 | 2 | 3;
  last?: number;
}

export type CardLifecycle = "unseen" | "introduced" | "active";

export interface CardProgress {
  senseId: string;
  lifecycle: CardLifecycle;
  /** True when the learner explicitly saved this sense into their optional Review Box ("复习本"). */
  inReviewBox?: boolean;
  savedToReviewAt?: number;
  /** Study day YYYY-MM-DD when the sense first received a valid browse (>=800ms / tap / audio). */
  firstSeenStudyDay?: string;
  firstSeenAt?: number;
  fsrs?: SerializedFsrsCard;
  lastRating?: "good" | "again";
  lastReviewedAt?: number;
  lastReviewedStudyDay?: string;
  /** Set true after Again so next review prefers an alternative scene/example. */
  preferAltScene?: boolean;
  /** Last scene key shown in review (e.g. "atlas:ex0", "atlas:ex1", or sceneId). */
  lastSceneKey?: string;
  /** Timestamp of most recent Again for 7-day cross-scene recall metric. */
  lastAgainAt?: number;
  lastAgainSceneKey?: string;
  /** Active error tag backed by learner attempt evidence (can be revoked by user). */
  activeErrorTag?: {
    attemptId: string;
    errorType: string;
    createdAt: number;
  };
  updatedAt: number;
}

export type SessionCardMode = "new" | "review";
export type SessionKind = "learn" | "review_box";

export interface SessionQueueItem {
  senseId: string;
  mode: SessionCardMode;
  /** True when re-queued inside the same session after Again. */
  isRequeue?: boolean;
  /** Scene key locked when the card enters display. */
  sceneKey?: string;
}

export interface SessionState {
  sessionId: string;
  /** Separates default continuous learning stream from opt-in Review Box sessions. */
  kind?: SessionKind;
  /** Human-readable thematic label (e.g. "借还与交接", "B1 进阶", "复习本"). */
  routeLabel?: string;
  packId?: string;
  studyDay: string;
  timezone: string;
  manifestVersion: string;
  queue: SessionQueueItem[];
  cursor: number;
  /** Whether current card's example (new) or answer (review) is expanded/revealed. */
  revealed: boolean;
  /** Active sceneId override if user switched scene on current card. */
  activeSceneId?: string;
  /** Active viewId inside an interactive template. */
  activeViewId?: string;
  /** Senses that already had their first formal FSRS rating in this session. */
  ratedInSession: string[];
  /** Senses skipped or seen in this session (dedup). */
  touchedInSession: string[];
  /** Monotonic revision for optimistic concurrency & multi-tab sync. */
  sessionRev: number;
  completedAt?: number;
  updatedAt: number;
}

export type ActionType = "browse" | "skip" | "save_review" | "rate_good" | "rate_again";

export interface ActionSnapshot {
  prevCard: CardProgress | null;
  prevSession: SessionState;
}

export interface ActionRecord {
  actionId: string;
  sessionId: string;
  studyDay: string;
  senseId: string;
  mode: SessionCardMode;
  type: ActionType;
  ts: number;
  /** Exact scene/example shown when this action occurred (for traceable metrics). */
  sceneKey?: string;
  sceneSentence?: string;
  /** Whether user saw answer/hint before this action (always false for standard unprompted Good/Again). */
  usedHint?: boolean;
  /** Whether this was the first attempt for this sense today. */
  isFirstAttemptToday?: boolean;
  /** Whether this action satisfies cross-scene unprompted recall after prior Again. */
  isCrossSceneRecall?: boolean;
  /** True if this action was later reverted by Undo. */
  undone: boolean;
  /** Complete pre-action snapshot enabling deterministic O(1) multi-step undo. */
  snapshot: ActionSnapshot;
}

export interface PersonalCard {
  senseId: string;
  word: string;
  pos: string;
  zh: string;
  enDef: string;
  exampleEn: string;
  exampleZh: string;
  clozeSpans: [number, number][];
  originalPromptZh: string;
  recommendedTemplate?: "transfer" | "direction" | "state" | "dialogue";
  matchedSenseId?: string;
  status: "draft" | "ready" | "needs_choice";
  requestId?: string;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
}

export interface StoredScene {
  sceneId: string;
  senseId: string;
  cacheKey: string;
  payload: ScenePayloadV1;
  createdAt: number;
  updatedAt: number;
}

export interface AttemptRecord {
  attemptId: string;
  senseId: string;
  sceneId: string;
  scenePromptZh: string;
  userText: string;
  /** Whether learner submitted after seeing the revealed answer (tracked separately from blind recall). */
  afterReveal: boolean;
  feedback?: FeedbackResponseV1;
  /** Learner can mark AI feedback inappropriate, revoking any derived error tag. */
  feedbackRejected?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface AiTaskRecord {
  requestId: string;
  kind: "resolve" | "scene" | "feedback";
  targetId: string;
  status: "draft" | "queued" | "pending" | "done" | "failed";
  payload: Record<string, unknown>;
  result?: unknown;
  error?: string;
  attempts: number;
  createdAt: number;
  updatedAt: number;
}

export interface UserPrefs {
  accent: Accent;
  autoPlayNew: boolean;
  dailyNewLimit: number;
  maxDuePerSession: number;
  /** Starting CEFR difficulty index (0=A1, 1=A2, 2=B1, 3=B2, 4=C1, 5=C2). */
  startCefrIdx: number;
  /** Optional topic filter key (null = all topics). */
  selectedTopic: string | null;
  /** Cards per continuous learning batch (never a hard daily lock). */
  batchSize: number;
  solidSurfaceMode: boolean;
  aiEnabled: boolean;
  aiPaired: boolean;
  lastBackupAt?: number;
  personalCardsSinceBackup: number;
  activeSessionId?: string;
  /** Preserves the main learning stream session while inside optional Review Box mode. */
  activeLearnSessionId?: string;
}

export const DEFAULT_PREFS: UserPrefs = {
  accent: "us",
  autoPlayNew: false,
  dailyNewLimit: 5,
  maxDuePerSession: 15,
  startCefrIdx: 2, // B1 default so learners aren't spammed with A1 basics like Thursday
  selectedTopic: null,
  batchSize: 10,
  solidSurfaceMode: false,
  aiEnabled: true,
  aiPaired: false,
  personalCardsSinceBackup: 0,
};

export interface CrossSceneTraceRow {
  actionId: string;
  senseId: string;
  word?: string;
  ts: number;
  rating: "good" | "again";
  sceneKey: string;
  sceneSentence?: string;
  fromSceneKey?: string;
}

export interface LearningStats {
  todayStudyDay: string;
  todayUniqueReviewed: number;
  todayTotalReviewActions: number;
  todayNewIntroduced: number;
  totalActiveCards: number;
  masteredCards: number;
  crossSceneRecall: {
    goodCount: number;
    validCount: number;
    pendingCount: number;
    traces: CrossSceneTraceRow[];
  };
  sameSceneRedoCount: number;
}
