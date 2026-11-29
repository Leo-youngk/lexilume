import { createEmptyCard, fsrs, Rating, State, type Card, type Grade } from "ts-fsrs";
import type {
  ActionRecord,
  CardProgress,
  CrossSceneTraceRow,
  LearningStats,
  SerializedFsrsCard,
  SessionQueueItem,
  SessionState,
  UserPrefs,
  WordRef,
} from "../data/types";
import { INDEX_FLAGS } from "../data/types";

export const MASTERED_STABILITY_DAYS = 21;
export const VALID_BROWSE_MS = 800;
export const MIN_REQUEUE_GAP = 3;
export const CROSS_SCENE_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Formats a timestamp into a device-local calendar day string (YYYY-MM-DD).
 */
export function getLocalStudyDay(now = Date.now(), timeZone?: string): {
  studyDay: string;
  timezone: string;
} {
  const tz = timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date(now));
    const y = parts.find((p) => p.type === "year")?.value ?? "2026";
    const m = parts.find((p) => p.type === "month")?.value ?? "01";
    const d = parts.find((p) => p.type === "day")?.value ?? "01";
    return { studyDay: `${y}-${m}-${d}`, timezone: tz };
  } catch {
    const dt = new Date(now);
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, "0");
    const d = String(dt.getDate()).padStart(2, "0");
    return { studyDay: `${y}-${m}-${d}`, timezone: tz };
  }
}

/**
 * FSRS-6 scheduler tuned for LexiLume v2.1:
 * - enable_short_term: false (learning_steps / relearning_steps managed explicitly by our
 *   session engine so Day-1 first recall "Good" graduates directly via FSRS S0 rather than
 *   bouncing back 10 minutes later, and intra-session Again re-queue does not explode difficulty).
 */
export function createScheduler(opts?: { retention?: number; enableFuzz?: boolean }) {
  return fsrs({
    request_retention: opts?.retention ?? 0.9,
    enable_fuzz: opts?.enableFuzz ?? false,
    enable_short_term: false,
  });
}

function toFsrsCard(c: SerializedFsrsCard): Card {
  return {
    due: new Date(c.due),
    stability: c.s,
    difficulty: c.d,
    elapsed_days: c.el,
    scheduled_days: c.sd,
    learning_steps: c.ls,
    reps: c.reps,
    lapses: c.lapses,
    state: c.st as State,
    last_review: c.last ? new Date(c.last) : undefined,
  };
}

function fromFsrsCard(c: Card): SerializedFsrsCard {
  return {
    due: c.due.getTime(),
    s: c.stability,
    d: c.difficulty,
    el: c.elapsed_days,
    sd: c.scheduled_days,
    ls: c.learning_steps,
    reps: c.reps,
    lapses: c.lapses,
    st: c.state as SerializedFsrsCard["st"],
    last: c.last_review?.getTime(),
  };
}

export function applyFsrsRating(
  prev: SerializedFsrsCard | undefined,
  rating: "good" | "again",
  now: number,
  opts?: { retention?: number; enableFuzz?: boolean },
): SerializedFsrsCard {
  const sched = createScheduler(opts);
  const card = prev ? toFsrsCard(prev) : createEmptyCard(new Date(now));
  const grade: Grade = rating === "good" ? Rating.Good : Rating.Again;
  const next = sched.next(card, new Date(now), grade).card;
  return fromFsrsCard(next);
}

export function isCardMastered(progress?: CardProgress): boolean {
  if (!progress?.fsrs) return false;
  return progress.fsrs.st === State.Review && progress.fsrs.s >= MASTERED_STABILITY_DAYS;
}

/**
 * Determines whether a card is due for review at `now` on `studyDay`.
 * - "introduced" cards become due starting on the next local study day (firstSeenStudyDay < studyDay).
 * - "active" cards become due when fsrs.due <= now.
 */
export function isCardDue(
  progress: CardProgress | undefined,
  now: number,
  studyDay: string,
): boolean {
  if (!progress) return false;
  if (progress.lifecycle === "introduced") {
    return !!progress.firstSeenStudyDay && progress.firstSeenStudyDay < studyDay;
  }
  if (progress.lifecycle === "active" && progress.fsrs) {
    return progress.fsrs.due <= now;
  }
  return false;
}

/**
 * Computes next card state after a formal review button tap ("good" or "again").
 * Enforces v2.1 single-penalty rule:
 * - First formal rating in a session updates FSRS normally.
 * - Intra-session requeued card (after an Earlier Again):
 *   - If rated Good: graduates out of this session without overwriting FSRS difficulty/lapses;
 *     sets due to at least tomorrow (or keeps FSRS due if already >= 12h away).
 *   - If rated Again: records another attempt without double-incrementing FSRS lapses.
 */
export function computeRatedCardProgress(params: {
  prev: CardProgress | undefined;
  senseId: string;
  rating: "good" | "again";
  now: number;
  studyDay: string;
  sceneKey: string;
  isRequeue: boolean;
  alreadyRatedInSession: boolean;
  enableFuzz?: boolean;
}): CardProgress {
  const { prev, senseId, rating, now, studyDay, sceneKey, isRequeue, alreadyRatedInSession, enableFuzz } =
    params;

  let nextFsrs: SerializedFsrsCard;
  if (isRequeue && alreadyRatedInSession && prev?.fsrs) {
    // Intra-session remediation: preserve single FSRS penalty from initial Again.
    nextFsrs = {
      ...prev.fsrs,
      last: now,
      // When finally recalled in-session, ensure next due is at least tomorrow (~20h) if due was immediate.
      due: rating === "good" ? Math.max(prev.fsrs.due, now + 20 * 60 * 60 * 1000) : prev.fsrs.due,
    };
  } else {
    nextFsrs = applyFsrsRating(prev?.fsrs, rating, now, { enableFuzz });
  }

  return {
    ...(prev ?? { senseId, lifecycle: "active", updatedAt: now }),
    senseId,
    lifecycle: "active",
    fsrs: nextFsrs,
    lastRating: rating,
    lastReviewedAt: now,
    lastReviewedStudyDay: studyDay,
    preferAltScene: rating === "again" ? true : false,
    lastSceneKey: sceneKey,
    lastAgainAt: rating === "again" ? now : prev?.lastAgainAt,
    lastAgainSceneKey: rating === "again" ? sceneKey : prev?.lastAgainSceneKey,
    updatedAt: now,
  };
}

/**
 * Inserts a requeued item into the remaining session queue spaced at least `MIN_REQUEUE_GAP` cards away.
 * If remaining items < MIN_REQUEUE_GAP, does NOT force an immediate back-to-back repeat —
 * waits for the next session or due time per section 10 spec.
 */
export function maybeRequeueInSession(
  queue: SessionQueueItem[],
  cursor: number,
  senseId: string,
): SessionQueueItem[] {
  const remaining = queue.length - (cursor + 1);
  if (remaining < MIN_REQUEUE_GAP) {
    return queue;
  }
  const insertIdx = Math.min(queue.length, cursor + 1 + MIN_REQUEUE_GAP);
  const next = [...queue];
  next.splice(insertIdx, 0, { senseId, mode: "review", isRequeue: true });
  return next;
}

/**
 * Coherent thematic Scenario Packs — words within each pack share a tight visual/semantic contrast
 * so learning feels purposeful and logical instead of a random grab-bag.
 */
export interface ScenarioPack {
  id: string;
  title: string;
  subtitle: string;
  senseIds: string[];
}

export const SCENARIO_PACKS: ScenarioPack[] = [
  {
    id: "pack:state",
    title: "渗漏与状态变化",
    subtitle: "leak · spill · damp · soaked · run out of · level off",
    senseIds: [
      "wa:leak:s0",
      "wa:spill:s0",
      "wa:damp:s0",
      "curated:soaked:drenched",
      "curated:run_out_of:deplete",
      "curated:level_off:stabilize",
    ],
  },
  {
    id: "pack:transfer",
    title: "借还与物品交接",
    subtitle: "lend · borrow · pick up · drop off · sell · buy",
    senseIds: [
      "wa:lend:s0",
      "wa:borrow:s0",
      "curated:pick_up:collect",
      "curated:drop_off:leave",
      "wa:sell:s0",
      "wa:buy:s0",
    ],
  },
  {
    id: "pack:direction",
    title: "方向路径与边界",
    subtitle: "toward · past · into",
    senseIds: ["wa:toward:s0", "curated:past:prep_motion", "wa:into:s0"],
  },
];

const PRIORITY_NEW_SENSES = SCENARIO_PACKS.flatMap((p) => p.senseIds);

export function selectNewWordCandidates(params: {
  catalog: WordRef[];
  cards: Map<string, CardProgress>;
  limit: number;
  excludeSenseIds?: Set<string>;
  startCefrIdx?: number;
  topicIdx?: number | null;
}): WordRef[] {
  const { catalog, cards, limit, excludeSenseIds, startCefrIdx, topicIdx } = params;
  if (limit <= 0) return [];

  const isEligible = (w: WordRef) => {
    if (excludeSenseIds?.has(w.senseId)) return false;
    const p = cards.get(w.senseId);
    return !p || p.lifecycle === "unseen";
  };

  const picked: WordRef[] = [];
  const pickedSet = new Set<string>();
  const add = (w: WordRef) => {
    if (picked.length >= limit || pickedSet.has(w.senseId)) return;
    if (!isEligible(w)) return;
    pickedSet.add(w.senseId);
    picked.push(w);
  };

  // When a specific topic or CEFR starting level is requested, strictly honor it in ascending CEFR order
  if (typeof topicIdx === "number" || typeof startCefrIdx === "number") {
    const minCefr = startCefrIdx ?? 0;
    const matchesTopic = (w: WordRef) => (typeof topicIdx === "number" ? w.topicIdx === topicIdx : true);

    // 1. Personal cards first if no topic filter
    if (typeof topicIdx !== "number") {
      for (const w of catalog) {
        if (w.isPersonal) add(w);
      }
    }
    // 2. Words at or above chosen CEFR level (ordered naturally from chosen level upward)
    for (const w of catalog) {
      if (w.cefrIdx >= minCefr && matchesTopic(w)) add(w);
    }
    // 3. Wrap around to lower CEFR within same topic only if higher levels are exhausted
    if (picked.length < limit) {
      for (const w of catalog) {
        if (w.cefrIdx < minCefr && matchesTopic(w)) add(w);
      }
    }
    return picked;
  }

  // Legacy default fallback
  for (const w of catalog) {
    if (w.isPersonal) add(w);
  }
  const byId = new Map(catalog.map((w) => [w.senseId, w]));
  for (const sid of PRIORITY_NEW_SENSES) {
    const w = byId.get(sid);
    if (w) add(w);
  }
  for (const w of catalog) {
    if (w.flags & (INDEX_FLAGS.curated | INDEX_FLAGS.hasScene)) add(w);
  }
  for (const w of catalog) {
    if (w.topicIdx === 14) add(w);
  }
  for (const w of catalog) {
    add(w);
  }

  return picked;
}

/**
 * Builds a continuous, structured Learning Stream session (default home experience):
 * - NEVER forces overdue review cards into the default flow
 * - NEVER dead-ends on a daily hard cap: users can keep learning batch after batch
 * - Progresses logically: Personal unseen -> Thematic Scenario Packs (unless topic chosen) -> CEFR + Topic batches
 */
export function buildLearningSession(params: {
  catalog: WordRef[];
  topics: [string, string][];
  cefrLabels: string[];
  cards: Map<string, CardProgress>;
  prefs: UserPrefs;
  now: number;
  studyDay: string;
  timezone: string;
  manifestVersion: string;
  packId?: string;
  /** Optional override to replay a pack even if already seen */
  replayPack?: boolean;
}): SessionState {
  const {
    catalog,
    topics,
    cefrLabels,
    cards,
    prefs,
    now,
    studyDay,
    timezone,
    manifestVersion,
    packId,
    replayPack,
  } = params;

  const sessionId = `learn_${studyDay}_${now.toString(36)}`;
  const byId = new Map(catalog.map((w) => [w.senseId, w]));
  const batchSize = Math.max(3, Math.min(20, prefs.batchSize || 10));

  // 1. Explicit Scenario Pack selected by user
  if (packId) {
    const pack = SCENARIO_PACKS.find((p) => p.id === packId);
    if (pack) {
      const ids = pack.senseIds.filter((id) => {
        if (!byId.has(id)) return false;
        if (replayPack) return true;
        const p = cards.get(id);
        return !p || p.lifecycle === "unseen";
      });
      const finalIds = ids.length > 0 ? ids : pack.senseIds.filter((id) => byId.has(id));
      return {
        sessionId,
        kind: "learn",
        routeLabel: pack.title,
        packId: pack.id,
        studyDay,
        timezone,
        manifestVersion,
        queue: finalIds.map((senseId) => ({ senseId, mode: "new" })),
        cursor: 0,
        revealed: false,
        ratedInSession: [],
        touchedInSession: [],
        sessionRev: 1,
        updatedAt: now,
      };
    }
  }

  // 2. If no specific topic filter is active, guide learner through unfinished Scenario Packs first
  if (!prefs.selectedTopic) {
    // Check unseen personal expressions first
    const unseenPersonal = catalog.filter((w) => {
      if (!w.isPersonal) return false;
      const p = cards.get(w.senseId);
      return !p || p.lifecycle === "unseen";
    });
    if (unseenPersonal.length > 0) {
      return {
        sessionId,
        kind: "learn",
        routeLabel: "我的个人表达",
        studyDay,
        timezone,
        manifestVersion,
        queue: unseenPersonal.slice(0, batchSize).map((w) => ({ senseId: w.senseId, mode: "new" })),
        cursor: 0,
        revealed: false,
        ratedInSession: [],
        touchedInSession: [],
        sessionRev: 1,
        updatedAt: now,
      };
    }

    for (const pack of SCENARIO_PACKS) {
      const remainingInPack = pack.senseIds.filter((id) => {
        if (!byId.has(id)) return false;
        const p = cards.get(id);
        return !p || p.lifecycle === "unseen";
      });
      if (remainingInPack.length > 0) {
        return {
          sessionId,
          kind: "learn",
          routeLabel: pack.title,
          packId: pack.id,
          studyDay,
          timezone,
          manifestVersion,
          queue: remainingInPack.map((senseId) => ({ senseId, mode: "new" })),
          cursor: 0,
          revealed: false,
          ratedInSession: [],
          touchedInSession: [],
          sessionRev: 1,
          updatedAt: now,
        };
      }
    }
  }

  // 3. Structured CEFR + Topic continuous learning batches (never hits a daily dead-end!)
  const topicIdx = prefs.selectedTopic
    ? topics.findIndex(([k]) => k === prefs.selectedTopic)
    : -1;
  const resolvedTopicIdx = topicIdx >= 0 ? topicIdx : null;
  const startCefrIdx = Math.max(0, Math.min(cefrLabels.length - 1, prefs.startCefrIdx ?? 2));

  const picked = selectNewWordCandidates({
    catalog,
    cards,
    limit: batchSize,
    startCefrIdx,
    topicIdx: resolvedTopicIdx,
  });

  const cefrName = cefrLabels[startCefrIdx] || "B1";
  const topicZh = resolvedTopicIdx !== null ? topics[resolvedTopicIdx]?.[1] : null;
  const routeLabel = topicZh ? `${cefrName} · ${topicZh}` : `${cefrName} 进阶词库`;

  return {
    sessionId,
    kind: "learn",
    routeLabel,
    studyDay,
    timezone,
    manifestVersion,
    queue: picked.map((w) => ({ senseId: w.senseId, mode: "new" })),
    cursor: 0,
    revealed: false,
    ratedInSession: [],
    touchedInSession: [],
    sessionRev: 1,
    updatedAt: now,
  };
}

/**
 * Builds an opt-in Review Box session strictly from senses the learner explicitly saved ("不太会 · 存复习").
 * Never forces un-saved words into review, and supports reviewing all saved cards even before FSRS due time.
 */
export function buildReviewBoxSession(params: {
  catalog: WordRef[];
  cards: Map<string, CardProgress>;
  now: number;
  studyDay: string;
  timezone: string;
  manifestVersion: string;
  dueOnly?: boolean;
  maxItems?: number;
}): SessionState {
  const { catalog, cards, now, studyDay, timezone, manifestVersion, dueOnly, maxItems = 20 } =
    params;
  const catalogSet = new Set(catalog.map((w) => w.senseId));

  const saved: Array<{ senseId: string; isDue: boolean; sortKey: number }> = [];
  for (const [senseId, prog] of cards.entries()) {
    if (!prog.inReviewBox || !catalogSet.has(senseId)) continue;
    const due = !prog.fsrs || prog.fsrs.due <= now;
    if (dueOnly && !due) continue;
    saved.push({
      senseId,
      isDue: due,
      sortKey: prog.fsrs?.due ?? prog.savedToReviewAt ?? prog.updatedAt,
    });
  }

  // Due cards first (oldest due first), then recently saved
  saved.sort((a, b) => {
    if (a.isDue !== b.isDue) return a.isDue ? -1 : 1;
    return a.sortKey - b.sortKey;
  });

  return {
    sessionId: `rbox_${studyDay}_${now.toString(36)}`,
    kind: "review_box",
    routeLabel: "复习本",
    studyDay,
    timezone,
    manifestVersion,
    queue: saved.slice(0, maxItems).map((item) => ({ senseId: item.senseId, mode: "review" })),
    cursor: 0,
    revealed: false,
    ratedInSession: [],
    touchedInSession: [],
    sessionRev: 1,
    updatedAt: now,
  };
}

/**
 * Builds a new learning session queue:
 * - Up to `prefs.maxDuePerSession` (default 15) due review cards (oldest due first, introduced cards included)
 * - Up to remaining daily new quota (`prefs.dailyNewLimit - newIntroducedToday`, default 5)
 * - Interleaves at most 3 review cards per 1 new card.
 */
export function buildSessionQueue(params: {
  catalog: WordRef[];
  cards: Map<string, CardProgress>;
  prefs: UserPrefs;
  now: number;
  studyDay: string;
  timezone: string;
  manifestVersion: string;
  newIntroducedToday: number;
  reviewOnly?: boolean;
  forcedSenseIds?: string[];
}): SessionState {
  const {
    catalog,
    cards,
    prefs,
    now,
    studyDay,
    timezone,
    manifestVersion,
    newIntroducedToday,
    reviewOnly,
    forcedSenseIds,
  } = params;

  const sessionId = `sess_${studyDay}_${now.toString(36)}`;

  if (forcedSenseIds && forcedSenseIds.length > 0) {
    const queue: SessionQueueItem[] = forcedSenseIds.map((senseId) => {
      const p = cards.get(senseId);
      const mode = p && p.lifecycle !== "unseen" ? "review" : "new";
      return { senseId, mode };
    });
    return {
      sessionId,
      studyDay,
      timezone,
      manifestVersion,
      queue,
      cursor: 0,
      revealed: false,
      ratedInSession: [],
      touchedInSession: [],
      sessionRev: 1,
      updatedAt: now,
    };
  }

  const catalogSet = new Set(catalog.map((w) => w.senseId));

  // Gather due cards (both active FSRS due and yesterday's introduced cards ready for first recall)
  const dueList: Array<{ senseId: string; sortKey: number }> = [];
  for (const [senseId, prog] of cards.entries()) {
    if (!catalogSet.has(senseId)) continue;
    if (!isCardDue(prog, now, studyDay)) continue;
    const sortKey =
      prog.lifecycle === "introduced"
        ? (prog.firstSeenAt ?? 0)
        : (prog.fsrs?.due ?? now);
    dueList.push({ senseId, sortKey });
  }
  dueList.sort((a, b) => a.sortKey - b.sortKey);
  const reviewItems: SessionQueueItem[] = dueList
    .slice(0, prefs.maxDuePerSession)
    .map((d) => ({ senseId: d.senseId, mode: "review" }));

  const newBudget = reviewOnly ? 0 : Math.max(0, prefs.dailyNewLimit - newIntroducedToday);
  const newWords = selectNewWordCandidates({
    catalog,
    cards,
    limit: newBudget,
  });
  const newItems: SessionQueueItem[] = newWords.map((w) => ({
    senseId: w.senseId,
    mode: "new",
  }));

  // Interleave: up to 3 review cards per 1 new card
  const queue: SessionQueueItem[] = [];
  let rIdx = 0;
  let nIdx = 0;
  while (rIdx < reviewItems.length || nIdx < newItems.length) {
    for (let k = 0; k < 3 && rIdx < reviewItems.length; k++) {
      queue.push(reviewItems[rIdx++]);
    }
    if (nIdx < newItems.length) {
      queue.push(newItems[nIdx++]);
    }
  }

  return {
    sessionId,
    studyDay,
    timezone,
    manifestVersion,
    queue,
    cursor: 0,
    revealed: false,
    ratedInSession: [],
    touchedInSession: [],
    sessionRev: 1,
    updatedAt: now,
  };
}

/**
 * Evaluates whether a review action qualifies for the core "cross-scene unprompted recall" metric:
 * - Card had an Again within the previous 7 days (`lastAgainAt`)
 * - Current scene/example (`sceneKey`) strictly differs from `lastAgainSceneKey`
 * - Action is unprompted (`!usedHint`) and is the first review attempt for this sense today
 */
export function checkCrossSceneRecall(params: {
  prevCard: CardProgress | undefined;
  sceneKey: string;
  usedHint: boolean;
  isFirstAttemptToday: boolean;
  now: number;
}): boolean {
  const { prevCard, sceneKey, usedHint, isFirstAttemptToday, now } = params;
  if (!prevCard?.lastAgainAt || !prevCard.lastAgainSceneKey) return false;
  if (usedHint || !isFirstAttemptToday) return false;
  if (now - prevCard.lastAgainAt > CROSS_SCENE_LOOKBACK_MS) return false;
  if (prevCard.lastAgainSceneKey === sceneKey) return false;
  return true;
}

/**
 * Derives reliable learning statistics directly from non-undone actions & active cards.
 * Undone actions are strictly excluded; duplicate rapid taps are prevented by actionId dedup.
 */
export function computeLearningStats(params: {
  actions: ActionRecord[];
  cards: Map<string, CardProgress>;
  wordLookup?: Map<string, string>;
  todayStudyDay: string;
  now: number;
}): LearningStats {
  const { actions, cards, wordLookup, todayStudyDay, now } = params;
  const validActions = actions.filter((a) => !a.undone);

  const todayReviewedSenses = new Set<string>();
  const todayNewSenses = new Set<string>();
  let todayTotalReviewActions = 0;

  let crossGood = 0;
  let crossValid = 0;
  let sameSceneRedoCount = 0;
  const traces: CrossSceneTraceRow[] = [];
  const testedCrossSenses = new Set<string>();

  for (const a of validActions) {
    if (a.studyDay === todayStudyDay) {
      if (a.type === "rate_good" || a.type === "rate_again") {
        todayReviewedSenses.add(a.senseId);
        todayTotalReviewActions++;
      } else if (a.type === "browse" || a.type === "save_review") {
        todayNewSenses.add(a.senseId);
      }
    }

    if ((a.type === "rate_good" || a.type === "rate_again") && a.isCrossSceneRecall) {
      crossValid++;
      testedCrossSenses.add(a.senseId);
      if (a.type === "rate_good") crossGood++;
      traces.push({
        actionId: a.actionId,
        senseId: a.senseId,
        word: wordLookup?.get(a.senseId),
        ts: a.ts,
        rating: a.type === "rate_good" ? "good" : "again",
        sceneKey: a.sceneKey ?? "unknown",
        sceneSentence: a.sceneSentence,
        fromSceneKey: a.snapshot.prevCard?.lastAgainSceneKey,
      });
    } else if (
      (a.type === "rate_good" || a.type === "rate_again") &&
      a.snapshot.prevCard?.lastAgainSceneKey &&
      a.sceneKey === a.snapshot.prevCard.lastAgainSceneKey
    ) {
      sameSceneRedoCount++;
    }
  }

  let totalActiveCards = 0;
  let masteredCards = 0;
  let pendingCross = 0;

  for (const card of cards.values()) {
    if (card.lifecycle === "active") totalActiveCards++;
    if (isCardMastered(card)) masteredCards++;
    if (
      card.lastAgainAt &&
      now - card.lastAgainAt <= CROSS_SCENE_LOOKBACK_MS &&
      card.preferAltScene &&
      !testedCrossSenses.has(card.senseId)
    ) {
      pendingCross++;
    }
  }

  traces.sort((a, b) => b.ts - a.ts);

  return {
    todayStudyDay,
    todayUniqueReviewed: todayReviewedSenses.size,
    todayTotalReviewActions,
    todayNewIntroduced: todayNewSenses.size,
    totalActiveCards,
    masteredCards,
    crossSceneRecall: {
      goodCount: crossGood,
      validCount: crossValid,
      pendingCount: pendingCross,
      traces: traces.slice(0, 30),
    },
    sameSceneRedoCount,
  };
}
