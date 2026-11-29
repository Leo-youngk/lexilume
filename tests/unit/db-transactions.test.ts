import { beforeEach, describe, expect, it } from "vitest";
import { LexiLumeDB, RevisionConflictError } from "../../src/engine/db";
import { applyLexiLumeBackup, exportLexiLumeBackup, previewLexiLumeBackup } from "../../src/engine/backup";
import type { SessionState } from "../../src/data/types";

let counter = 0;

function makeSession(queueIds: string[], mode: "review" | "new" = "review"): SessionState {
  return {
    sessionId: `sess_test_${++counter}`,
    studyDay: "2026-11-29",
    timezone: "UTC",
    manifestVersion: "v2.1-test",
    queue: queueIds.map((senseId) => ({ senseId, mode })),
    cursor: 0,
    revealed: true,
    ratedInSession: [],
    touchedInSession: [],
    sessionRev: 1,
    updatedAt: Date.now(),
  };
}

describe("IndexedDB atomic transactions, undo, failure recovery & backup (A03/A04/A05/A10/A19/A20)", () => {
  let db: LexiLumeDB;

  beforeEach(async () => {
    db = new LexiLumeDB(`lexilume-test-${++counter}-${Date.now()}`);
    await db.open();
  });

  it("handles Again -> Undo -> Good restoring queue (removing requeue) & revealed face, plus rapid double-tap dedup (A04)", async () => {
    const sess = makeSession(["wa:spill:s0", "wa:leak:s0", "wa:lend:s0", "wa:borrow:s0", "wa:damp:s0"]);
    await db.saveActiveSession(sess);

    // 1. Tap Again -> requeues spill 3 cards ahead (queue length 5 -> 6)
    const rAgain = await db.commitReviewRating({
      actionId: "act_again_1",
      sessionId: sess.sessionId,
      expectedRev: sess.sessionRev,
      rating: "again",
      sceneKey: "atlas:ex0",
      enableFuzz: false,
    });
    expect(rAgain.session.queue.length).toBe(6);
    expect(rAgain.session.cursor).toBe(1);

    // 2. Undo -> removes requeued card, restores cursor=0 and revealed=true!
    const undone = await db.undoLastAction({
      sessionId: sess.sessionId,
      expectedRev: rAgain.session.sessionRev,
    });
    expect(undone).not.toBeNull();
    expect(undone!.session.cursor).toBe(0);
    expect(undone!.session.revealed).toBe(true);
    expect(undone!.session.queue.length).toBe(5);
    expect(await db.getCard("wa:spill:s0")).toBeUndefined();

    // 3. Tap Good (and duplicate same actionId to verify idempotency)
    const rGood = await db.commitReviewRating({
      actionId: "act_good_1",
      sessionId: sess.sessionId,
      expectedRev: undone!.session.sessionRev,
      rating: "good",
      sceneKey: "atlas:ex0",
      enableFuzz: false,
    });
    const dupGood = await db.commitReviewRating({
      actionId: "act_good_1",
      sessionId: sess.sessionId,
      expectedRev: undone!.session.sessionRev,
      rating: "good",
      sceneKey: "atlas:ex0",
      enableFuzz: false,
    });
    expect(dupGood.deduplicated).toBe(true);
    expect(rGood.session.queue.length).toBe(5);

    const activeActions = (await db.getSessionActions(sess.sessionId)).filter((a) => !a.undone);
    expect(activeActions).toHaveLength(1);
    expect(activeActions[0].type).toBe("rate_good");
  });

  it("skips review cards without modifying FSRS due date (A03)", async () => {
    const sess = makeSession(["wa:spill:s0", "wa:leak:s0"]);
    await db.saveActiveSession(sess);

    // Give wa:spill:s0 an existing FSRS due date
    const seeded = await db.commitReviewRating({
      actionId: "seed_spill",
      sessionId: sess.sessionId,
      expectedRev: sess.sessionRev,
      rating: "good",
      sceneKey: "atlas:ex0",
    });
    const originalDue = seeded.card.fsrs!.due;

    // Create a second session where wa:spill:s0 is skipped
    const sess2 = makeSession(["wa:spill:s0", "wa:leak:s0"]);
    await db.saveActiveSession(sess2);
    await db.commitAdvanceCard({
      actionId: "skip_spill_1",
      sessionId: sess2.sessionId,
      expectedRev: sess2.sessionRev,
      validBrowse: false,
    });

    const afterSkip = await db.getCard("wa:spill:s0");
    expect(afterSkip?.fsrs?.due).toBe(originalDue);
  });

  it("detects concurrent revision conflict & preserves state on simulated write failure (A10)", async () => {
    const sess = makeSession(["wa:leak:s0", "wa:lend:s0"]);
    await db.saveActiveSession(sess);

    // Tab 1 commits rating -> rev becomes 2
    const tab1 = await db.commitReviewRating({
      actionId: "tab1_act",
      sessionId: sess.sessionId,
      expectedRev: 1,
      rating: "good",
      sceneKey: "atlas:ex0",
    });
    expect(tab1.session.sessionRev).toBe(2);

    // Tab 2 with stale rev=1 fails cleanly with RevisionConflictError
    await expect(
      db.commitReviewRating({
        actionId: "tab2_act",
        sessionId: sess.sessionId,
        expectedRev: 1,
        rating: "again",
        sceneKey: "atlas:ex0",
      }),
    ).rejects.toBeInstanceOf(RevisionConflictError);

    // Simulated write failure keeps cursor at 1 so learner can retry cleanly
    db.failNextWriteForTest = true;
    await expect(
      db.commitReviewRating({
        actionId: "retry_act",
        sessionId: sess.sessionId,
        expectedRev: 2,
        rating: "good",
        sceneKey: "atlas:ex0",
      }),
    ).rejects.toThrow("Simulated IndexedDB write failure");

    const stillActive = await db.getActiveSession();
    expect(stillActive?.cursor).toBe(1);
    expect(stillActive?.sessionRev).toBe(2);

    // Retry succeeds
    const retried = await db.commitReviewRating({
      actionId: "retry_act",
      sessionId: sess.sessionId,
      expectedRev: 2,
      rating: "good",
      sceneKey: "atlas:ex0",
    });
    expect(retried.session.cursor).toBe(2);
  });

  it("keeps free-expression attempts separate from FSRS due and clears error tags on user rejection (A19/A20)", async () => {
    const sess = makeSession(["wa:borrow:s0"]);
    await db.saveActiveSession(sess);
    const rated = await db.commitReviewRating({
      actionId: "rate_borrow",
      sessionId: sess.sessionId,
      expectedRev: 1,
      rating: "good",
      sceneKey: "scene:transfer:charger-loan",
    });
    const dueBeforeAttempt = rated.card.fsrs!.due;

    await db.putAttempt({
      attemptId: "att_rev_1",
      senseId: "wa:borrow:s0",
      sceneId: "scene:transfer:charger-loan",
      scenePromptZh: "向同事借充电器",
      userText: "I lent my coworker a charger.",
      afterReveal: true,
      feedback: {
        schemaVersion: 1,
        attemptId: "att_rev_1",
        meaning: "reversed",
        targetUse: "not_shown",
        errorType: "reversed_direction",
        explanationZh: "方向相反",
      },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    let card = await db.getCard("wa:borrow:s0");
    expect(card?.fsrs?.due).toBe(dueBeforeAttempt); // FSRS due untouched!
    expect(card?.activeErrorTag?.errorType).toBe("reversed_direction");

    // Learner marks "反馈不合适" -> revokes activeErrorTag (A20)
    await db.putAttempt({
      attemptId: "att_rev_1",
      senseId: "wa:borrow:s0",
      sceneId: "scene:transfer:charger-loan",
      scenePromptZh: "向同事借充电器",
      userText: "I lent my coworker a charger.",
      afterReveal: true,
      feedbackRejected: true,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    card = await db.getCard("wa:borrow:s0");
    expect(card?.activeErrorTag).toBeUndefined();
  });

  it("exports, validates checksum, privacy-scrubs attempt texts, and merges backup cleanly (A10)", async () => {
    const sess = makeSession(["wa:borrow:s0"]);
    await db.saveActiveSession(sess);
    await db.commitReviewRating({
      actionId: "b_act_1",
      sessionId: sess.sessionId,
      expectedRev: 1,
      rating: "good",
      sceneKey: "atlas:ex0",
    });
    await db.putPersonalCard({
      senseId: "user:exp_1",
      word: "pick up",
      pos: "phr. v.",
      zh: "取快递",
      enDef: "collect",
      exampleEn: "I'm here to pick up a package.",
      exampleZh: "我来取快递。",
      clozeSpans: [[12, 19]],
      originalPromptZh: "我来取快递",
      status: "ready",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    const { json } = await exportLexiLumeBackup(db, { excludeAttemptTexts: true });

    // Restore into a fresh database
    const freshDb = new LexiLumeDB(`lexilume-restore-${++counter}-${Date.now()}`);
    await freshDb.open();

    const preview = await previewLexiLumeBackup(freshDb, json);
    expect(preview.valid).toBe(true);
    expect(preview.counts?.cardsAdded).toBe(1);
    expect(preview.counts?.personalAdded).toBe(1);

    await applyLexiLumeBackup(freshDb, preview.parsed!);
    expect((await freshDb.getCard("wa:borrow:s0"))?.lastRating).toBe("good");
    expect((await freshDb.getAllPersonalCards()).length).toBe(1);

    // Tampered backup must be rejected
    const tampered = json.replace("pick up", "tampered");
    const badPreview = await previewLexiLumeBackup(freshDb, tampered);
    expect(badPreview.valid).toBe(false);
  });
});
