import { describe, expect, it } from "vitest";
import {
  applyFsrsRating,
  buildSessionQueue,
  checkCrossSceneRecall,
  computeLearningStats,
  computeRatedCardProgress,
  isCardDue,
  maybeRequeueInSession,
} from "../../src/engine/fsrs";
import { DEFAULT_PREFS, type ActionRecord, type CardProgress, type WordRef } from "../../src/data/types";

function makeWord(i: number, overrides?: Partial<WordRef>): WordRef {
  return {
    senseId: `wa:w${i}:s0`,
    entryId: `w${i}`,
    word: `word${i}`,
    zh: `词${i}`,
    ipa: "",
    cefrIdx: 1,
    topicIdx: 14,
    media: 15,
    flags: 8,
    chunkId: 0,
    order: i,
    ...overrides,
  };
}

describe("FSRS-6 v2.1 scheduling & cross-scene metrics (A12)", () => {
  it("graduates Day-1 first recall Good directly via FSRS S0 (> 1 day, NOT 10 minutes!)", () => {
    const now = Date.UTC(2026, 10, 29, 10, 0, 0);
    const first = applyFsrsRating(undefined, "good", now, { enableFuzz: false });
    const intervalHours = (first.due - now) / (60 * 60 * 1000);
    expect(intervalHours).toBeGreaterThanOrEqual(24);
  });

  it("keeps introduced new cards dormant today and surfaces them due on the next study day", () => {
    const introduced: CardProgress = {
      senseId: "wa:leak:s0",
      lifecycle: "introduced",
      firstSeenStudyDay: "2026-11-29",
      firstSeenAt: Date.UTC(2026, 10, 29, 23, 50, 0),
      updatedAt: Date.UTC(2026, 10, 29, 23, 50, 0),
    };
    expect(isCardDue(introduced, Date.UTC(2026, 10, 29, 23, 59, 0), "2026-11-29")).toBe(false);
    // Even only 8 hours later on the next calendar day, it is due!
    expect(isCardDue(introduced, Date.UTC(2026, 10, 30, 8, 0, 0), "2026-11-30")).toBe(true);
  });

  it("prevents FSRS difficulty/lapses explosion on intra-session Again requeue remediation", () => {
    const now = Date.UTC(2026, 10, 29, 10, 0, 0);
    const firstAgain = computeRatedCardProgress({
      prev: undefined,
      senseId: "wa:spill:s0",
      rating: "again",
      now,
      studyDay: "2026-11-29",
      sceneKey: "atlas:ex0",
      isRequeue: false,
      alreadyRatedInSession: false,
      enableFuzz: false,
    });
    const dAfterFirstAgain = firstAgain.fsrs!.d;
    const lapsesAfterFirst = firstAgain.fsrs!.lapses;

    // 30 seconds later, requeued in same session: rated Again once more -> must NOT compound difficulty/lapses
    const secondAgain = computeRatedCardProgress({
      prev: firstAgain,
      senseId: "wa:spill:s0",
      rating: "again",
      now: now + 30_000,
      studyDay: "2026-11-29",
      sceneKey: "atlas:ex0",
      isRequeue: true,
      alreadyRatedInSession: true,
      enableFuzz: false,
    });
    expect(secondAgain.fsrs!.d).toBe(dAfterFirstAgain);
    expect(secondAgain.fsrs!.lapses).toBe(lapsesAfterFirst);

    // Then recalled Good on requeue -> graduates out to >= 20 hours later without wiping FSRS stability
    const graduated = computeRatedCardProgress({
      prev: secondAgain,
      senseId: "wa:spill:s0",
      rating: "good",
      now: now + 60_000,
      studyDay: "2026-11-29",
      sceneKey: "atlas:ex0",
      isRequeue: true,
      alreadyRatedInSession: true,
      enableFuzz: false,
    });
    expect(graduated.fsrs!.due).toBeGreaterThanOrEqual(now + 20 * 60 * 60 * 1000);
    expect(graduated.preferAltScene).toBe(false);
  });

  it("spaces Again requeue >= 3 cards ahead and skips immediate repeat when < 3 cards remain", () => {
    const queue = [0, 1, 2, 3, 4].map((i) => ({ senseId: `wa:w${i}:s0`, mode: "review" as const }));
    const withRequeue = maybeRequeueInSession(queue, 0, "wa:w0:s0");
    expect(withRequeue.length).toBe(6);
    expect(withRequeue[4]).toEqual({ senseId: "wa:w0:s0", mode: "review", isRequeue: true });

    // Only 2 cards left after cursor=2 -> must NOT force back-to-back repeat
    const nearEnd = maybeRequeueInSession(queue, 2, "wa:w2:s0");
    expect(nearEnd.length).toBe(5);
  });

  it("interleaves at most 3 review cards per 1 new card and respects daily new cap = 0", () => {
    const catalog = Array.from({ length: 20 }, (_, i) => makeWord(i));
    const cards = new Map<string, CardProgress>();
    const now = Date.UTC(2026, 10, 30, 10, 0, 0);
    for (let i = 0; i < 6; i++) {
      cards.set(`wa:w${i}:s0`, {
        senseId: `wa:w${i}:s0`,
        lifecycle: "introduced",
        firstSeenStudyDay: "2026-11-29",
        firstSeenAt: now - 86_400_000 + i * 1000,
        updatedAt: now - 86_400_000,
      });
    }

    const sess = buildSessionQueue({
      catalog,
      cards,
      prefs: { ...DEFAULT_PREFS, dailyNewLimit: 2 },
      now,
      studyDay: "2026-11-30",
      timezone: "UTC",
      manifestVersion: "v2.1-test",
      newIntroducedToday: 0,
    });
    expect(sess.queue.map((q) => q.mode)).toEqual([
      "review",
      "review",
      "review",
      "new",
      "review",
      "review",
      "review",
      "new",
    ]);

    const zeroNew = buildSessionQueue({
      catalog,
      cards,
      prefs: { ...DEFAULT_PREFS, dailyNewLimit: 0 },
      now,
      studyDay: "2026-11-30",
      timezone: "UTC",
      manifestVersion: "v2.1-test",
      newIntroducedToday: 0,
    });
    expect(zeroNew.queue.every((q) => q.mode === "review")).toBe(true);
  });

  it("tracks cross-scene unprompted first-attempt recall accurately and excludes redos & undone (A12)", () => {
    const now = Date.UTC(2026, 10, 30, 10, 0, 0);
    const prevAfterAgain: CardProgress = {
      senseId: "wa:borrow:s0",
      lifecycle: "active",
      preferAltScene: true,
      lastAgainAt: now - 2 * 86_400_000,
      lastAgainSceneKey: "scene:transfer:book-loan",
      updatedAt: now - 2 * 86_400_000,
    };

    // Same scene redo -> NOT cross-scene
    expect(
      checkCrossSceneRecall({
        prevCard: prevAfterAgain,
        sceneKey: "scene:transfer:book-loan",
        usedHint: false,
        isFirstAttemptToday: true,
        now,
      }),
    ).toBe(false);

    // Different scene + unprompted + first today -> YES cross-scene!
    expect(
      checkCrossSceneRecall({
        prevCard: prevAfterAgain,
        sceneKey: "scene:transfer:charger-loan",
        usedHint: false,
        isFirstAttemptToday: true,
        now,
      }),
    ).toBe(true);

    // Prompted -> NO
    expect(
      checkCrossSceneRecall({
        prevCard: prevAfterAgain,
        sceneKey: "scene:transfer:charger-loan",
        usedHint: true,
        isFirstAttemptToday: true,
        now,
      }),
    ).toBe(false);

    const dummySession = {
      sessionId: "s1",
      studyDay: "2026-11-30",
      timezone: "UTC",
      manifestVersion: "v2.1",
      queue: [],
      cursor: 0,
      revealed: false,
      ratedInSession: [],
      touchedInSession: [],
      sessionRev: 1,
      updatedAt: now,
    };

    const actions: ActionRecord[] = [
      {
        actionId: "a1",
        sessionId: "s1",
        studyDay: "2026-11-30",
        senseId: "wa:borrow:s0",
        mode: "review",
        type: "rate_good",
        ts: now,
        sceneKey: "scene:transfer:charger-loan",
        sceneSentence: "I borrowed a charger from my coworker.",
        isCrossSceneRecall: true,
        undone: false,
        snapshot: { prevCard: prevAfterAgain, prevSession: dummySession },
      },
      {
        actionId: "a2",
        sessionId: "s1",
        studyDay: "2026-11-30",
        senseId: "wa:borrow:s0",
        mode: "review",
        type: "rate_again",
        ts: now + 1000,
        sceneKey: "scene:transfer:book-loan",
        isCrossSceneRecall: false,
        undone: true, // undone must be excluded!
        snapshot: { prevCard: prevAfterAgain, prevSession: dummySession },
      },
    ];

    const stats = computeLearningStats({
      actions,
      cards: new Map([["wa:borrow:s0", { ...prevAfterAgain, preferAltScene: false }]]),
      todayStudyDay: "2026-11-30",
      now,
    });
    expect(stats.todayUniqueReviewed).toBe(1);
    expect(stats.crossSceneRecall.goodCount).toBe(1);
    expect(stats.crossSceneRecall.validCount).toBe(1);
    expect(stats.crossSceneRecall.traces[0].sceneSentence).toContain("charger");
  });

  it("builds continuous structured learning batches without ever dead-ending and isolates opt-in Review Box", async () => {
    const { buildLearningSession, buildReviewBoxSession, SCENARIO_PACKS } = await import(
      "../../src/engine/fsrs"
    );
    const catalog = [
      ...SCENARIO_PACKS.flatMap((p, pi) =>
        p.senseIds.map((sid, si) =>
          makeWord(pi * 10 + si, { senseId: sid, entryId: sid, cefrIdx: 2, topicIdx: 14 }),
        ),
      ),
      ...Array.from({ length: 25 }, (_, i) =>
        makeWord(100 + i, { cefrIdx: i < 5 ? 0 : 2, topicIdx: i % 2 === 0 ? 2 : 14 }),
      ),
    ];
    const topics: [string, string][] = Array.from({ length: 15 }, (_, i) => [`topic${i}`, `话题${i}`]);
    const cefr = ["A1", "A2", "B1", "B2", "C1", "C2"];
    const cards = new Map<string, CardProgress>();
    const now = Date.UTC(2026, 10, 29, 10, 0, 0);

    // 1. First batch starts with Scenario Pack 1 ("渗漏与状态变化")
    const s1 = buildLearningSession({
      catalog,
      topics,
      cefrLabels: cefr,
      cards,
      prefs: DEFAULT_PREFS,
      now,
      studyDay: "2026-11-29",
      timezone: "UTC",
      manifestVersion: "v2.1",
    });
    expect(s1.kind).toBe("learn");
    expect(s1.routeLabel).toBe("渗漏与状态变化");
    expect(s1.queue.every((q) => q.mode === "new")).toBe(true);

    // Mark all Pack 1–3 words seen AND save 2 of them into Review Box
    for (const sid of SCENARIO_PACKS.flatMap((p) => p.senseIds)) {
      cards.set(sid, {
        senseId: sid,
        lifecycle: "introduced",
        inReviewBox: sid === "wa:leak:s0" || sid === "wa:borrow:s0",
        savedToReviewAt: now,
        firstSeenStudyDay: "2026-11-29",
        firstSeenAt: now,
        updatedAt: now,
      });
    }

    // 2. Next batch seamlessly moves to B1 continuous batches (skipping A1 words) and NEVER forces review cards!
    const s2 = buildLearningSession({
      catalog,
      topics,
      cefrLabels: cefr,
      cards,
      prefs: { ...DEFAULT_PREFS, startCefrIdx: 2, batchSize: 10 },
      now,
      studyDay: "2026-11-29",
      timezone: "UTC",
      manifestVersion: "v2.1",
    });
    expect(s2.queue.length).toBe(10);
    expect(s2.queue.every((q) => q.mode === "new")).toBe(true);
    // Ensure A1 words (100..104) were skipped since startCefrIdx=2 (B1)
    expect(s2.queue.some((q) => q.senseId === "wa:w100:s0")).toBe(false);

    // 3. Opt-in Review Box contains ONLY the 2 explicitly saved senses!
    const rBox = buildReviewBoxSession({
      catalog,
      cards,
      now,
      studyDay: "2026-11-29",
      timezone: "UTC",
      manifestVersion: "v2.1",
    });
    expect(rBox.kind).toBe("review_box");
    expect(rBox.queue.map((q) => q.senseId).sort()).toEqual(["wa:borrow:s0", "wa:leak:s0"]);
  });
});
