import {
  DEFAULT_PREFS,
  type ActionRecord,
  type AiTaskRecord,
  type AttemptRecord,
  type CardProgress,
  type PersonalCard,
  type SessionState,
  type StoredScene,
  type UserPrefs,
} from "../data/types";
import {
  checkCrossSceneRecall,
  computeRatedCardProgress,
  maybeRequeueInSession,
} from "./fsrs";

const DB_NAME = "lexilume-db";
const DB_VERSION = 1;
const SYNC_CHANNEL_NAME = "lexilume-sync";

export const STORES = {
  cards: "cards",
  sessions: "sessions",
  actions: "actions",
  personalCards: "personalCards",
  scenes: "scenes",
  attempts: "attempts",
  tasks: "tasks",
  prefs: "prefs",
} as const;

export interface SyncMessage {
  type: "session_updated" | "prefs_updated" | "backup_restored";
  sessionRev?: number;
  actionId?: string;
  ts: number;
}

export class RevisionConflictError extends Error {
  readonly currentSession: SessionState;
  constructor(currentSession: SessionState) {
    super(`Session revision conflict: server/db is at rev ${currentSession.sessionRev}`);
    this.name = "RevisionConflictError";
    this.currentSession = currentSession;
  }
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction error"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

export class LexiLumeDB {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private channel: BroadcastChannel | null = null;
  private listeners = new Set<(msg: SyncMessage) => void>();
  private dbName: string;

  /** Test hook: when true, next commit transaction aborts cleanly to verify A10 failure recovery. */
  public failNextWriteForTest = false;

  constructor(dbName = DB_NAME) {
    this.dbName = dbName;
    if (typeof BroadcastChannel !== "undefined") {
      try {
        this.channel = new BroadcastChannel(SYNC_CHANNEL_NAME);
        this.channel.onmessage = (ev: MessageEvent<SyncMessage>) => {
          for (const fn of this.listeners) fn(ev.data);
        };
      } catch {
        this.channel = null;
      }
    }
  }

  onSync(listener: (msg: SyncMessage) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private broadcast(msg: SyncMessage) {
    try {
      this.channel?.postMessage(msg);
    } catch {
      /* ignore closed channel */
    }
  }

  async open(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(this.dbName, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORES.cards)) {
          const s = db.createObjectStore(STORES.cards, { keyPath: "senseId" });
          s.createIndex("lifecycle", "lifecycle");
          s.createIndex("updatedAt", "updatedAt");
        }
        if (!db.objectStoreNames.contains(STORES.sessions)) {
          db.createObjectStore(STORES.sessions, { keyPath: "sessionId" });
        }
        if (!db.objectStoreNames.contains(STORES.actions)) {
          const s = db.createObjectStore(STORES.actions, { keyPath: "actionId" });
          s.createIndex("sessionId", "sessionId");
          s.createIndex("senseId", "senseId");
          s.createIndex("ts", "ts");
        }
        if (!db.objectStoreNames.contains(STORES.personalCards)) {
          const s = db.createObjectStore(STORES.personalCards, { keyPath: "senseId" });
          s.createIndex("updatedAt", "updatedAt");
        }
        if (!db.objectStoreNames.contains(STORES.scenes)) {
          const s = db.createObjectStore(STORES.scenes, { keyPath: "sceneId" });
          s.createIndex("senseId", "senseId");
          s.createIndex("cacheKey", "cacheKey");
        }
        if (!db.objectStoreNames.contains(STORES.attempts)) {
          const s = db.createObjectStore(STORES.attempts, { keyPath: "attemptId" });
          s.createIndex("senseId", "senseId");
          s.createIndex("ts", "createdAt");
        }
        if (!db.objectStoreNames.contains(STORES.tasks)) {
          const s = db.createObjectStore(STORES.tasks, { keyPath: "requestId" });
          s.createIndex("status", "status");
          s.createIndex("targetId", "targetId");
        }
        if (!db.objectStoreNames.contains(STORES.prefs)) {
          db.createObjectStore(STORES.prefs, { keyPath: "key" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error("Failed to open IndexedDB"));
    });
    return this.dbPromise;
  }

  async close(): Promise<void> {
    if (this.dbPromise) {
      const db = await this.dbPromise;
      db.close();
      this.dbPromise = null;
    }
    this.channel?.close();
    this.channel = null;
  }

  /* ---------------- Preferences ---------------- */

  async getPrefs(): Promise<UserPrefs> {
    const db = await this.open();
    const tx = db.transaction(STORES.prefs, "readonly");
    const row = (await reqToPromise(tx.objectStore(STORES.prefs).get("user"))) as
      | { key: string; value: Partial<UserPrefs> }
      | undefined;
    return { ...DEFAULT_PREFS, ...(row?.value ?? {}) };
  }

  async savePrefs(patch: Partial<UserPrefs>): Promise<UserPrefs> {
    const db = await this.open();
    const tx = db.transaction(STORES.prefs, "readwrite");
    const store = tx.objectStore(STORES.prefs);
    const prev = (await reqToPromise(store.get("user"))) as
      | { key: string; value: Partial<UserPrefs> }
      | undefined;
    const next: UserPrefs = { ...DEFAULT_PREFS, ...(prev?.value ?? {}), ...patch };
    store.put({ key: "user", value: next });
    await txDone(tx);
    this.broadcast({ type: "prefs_updated", ts: Date.now() });
    return next;
  }

  /* ---------------- Bulk Read Helpers ---------------- */

  async getAllCards(): Promise<Map<string, CardProgress>> {
    const db = await this.open();
    const tx = db.transaction(STORES.cards, "readonly");
    const list = (await reqToPromise(tx.objectStore(STORES.cards).getAll())) as CardProgress[];
    return new Map(list.map((c) => [c.senseId, c]));
  }

  async getCard(senseId: string): Promise<CardProgress | undefined> {
    const db = await this.open();
    const tx = db.transaction(STORES.cards, "readonly");
    return (await reqToPromise(tx.objectStore(STORES.cards).get(senseId))) as
      | CardProgress
      | undefined;
  }

  async getAllActions(): Promise<ActionRecord[]> {
    const db = await this.open();
    const tx = db.transaction(STORES.actions, "readonly");
    const list = (await reqToPromise(tx.objectStore(STORES.actions).getAll())) as ActionRecord[];
    return list.sort((a, b) => a.ts - b.ts);
  }

  async getSessionActions(sessionId: string): Promise<ActionRecord[]> {
    const db = await this.open();
    const tx = db.transaction(STORES.actions, "readonly");
    const idx = tx.objectStore(STORES.actions).index("sessionId");
    const list = (await reqToPromise(idx.getAll(sessionId))) as ActionRecord[];
    return list.sort((a, b) => a.ts - b.ts);
  }

  async getActiveSession(): Promise<SessionState | null> {
    const db = await this.open();
    const tx = db.transaction([STORES.prefs, STORES.sessions], "readonly");
    const prefRow = (await reqToPromise(tx.objectStore(STORES.prefs).get("user"))) as
      | { key: string; value: Partial<UserPrefs> }
      | undefined;
    const activeId = prefRow?.value?.activeSessionId;
    if (!activeId) return null;
    const sess = (await reqToPromise(tx.objectStore(STORES.sessions).get(activeId))) as
      | SessionState
      | undefined;
    return sess ?? null;
  }

  async getSessionById(sessionId: string): Promise<SessionState | null> {
    const db = await this.open();
    const tx = db.transaction(STORES.sessions, "readonly");
    const sess = (await reqToPromise(tx.objectStore(STORES.sessions).get(sessionId))) as
      | SessionState
      | undefined;
    return sess ?? null;
  }

  async saveActiveSession(session: SessionState): Promise<SessionState> {
    const db = await this.open();
    const tx = db.transaction([STORES.sessions, STORES.prefs], "readwrite");
    tx.objectStore(STORES.sessions).put(session);
    const prefStore = tx.objectStore(STORES.prefs);
    const prevPref = (await reqToPromise(prefStore.get("user"))) as
      | { key: string; value: Partial<UserPrefs> }
      | undefined;
    const isLearn = (session.kind ?? "learn") === "learn";
    const nextPrefs: UserPrefs = {
      ...DEFAULT_PREFS,
      ...(prevPref?.value ?? {}),
      activeSessionId: session.sessionId,
      activeLearnSessionId: isLearn ? session.sessionId : prevPref?.value?.activeLearnSessionId,
    };
    prefStore.put({ key: "user", value: nextPrefs });
    await txDone(tx);
    this.broadcast({ type: "session_updated", sessionRev: session.sessionRev, ts: Date.now() });
    return session;
  }

  /**
   * Immediately persists visible card UI state (reveal/expand, active scene/view)
   * without advancing cursor or creating an undoable scoring action (A05 crash recovery).
   */
  async persistSessionViewState(params: {
    sessionId: string;
    expectedRev: number;
    revealed?: boolean;
    activeSceneId?: string | null;
    activeViewId?: string | null;
  }): Promise<SessionState> {
    const db = await this.open();
    const tx = db.transaction(STORES.sessions, "readwrite");
    const store = tx.objectStore(STORES.sessions);
    const current = (await reqToPromise(store.get(params.sessionId))) as SessionState | undefined;
    if (!current) throw new Error(`Session ${params.sessionId} not found`);
    if (current.sessionRev !== params.expectedRev) {
      throw new RevisionConflictError(current);
    }
    const next: SessionState = {
      ...current,
      revealed: params.revealed ?? current.revealed,
      activeSceneId:
        params.activeSceneId === null
          ? undefined
          : (params.activeSceneId ?? current.activeSceneId),
      activeViewId:
        params.activeViewId === null
          ? undefined
          : (params.activeViewId ?? current.activeViewId),
      sessionRev: current.sessionRev + 1,
      updatedAt: Date.now(),
    };
    store.put(next);
    await txDone(tx);
    this.broadcast({ type: "session_updated", sessionRev: next.sessionRev, ts: next.updatedAt });
    return next;
  }

  /* ---------------- Atomic Learning Action Transactions ---------------- */

  /**
   * Single-transaction commit for rating ("good" | "again") on a review card.
   * Guarantees:
   * - Idempotent on duplicate `actionId`
   * - Optimistic concurrency check on `expectedRev`
   * - Writes full pre-action snapshot for deterministic O(1) Undo
   * - If write fails, transaction aborts completely (no phantom card flip!)
   */
  async commitReviewRating(params: {
    actionId: string;
    sessionId: string;
    expectedRev: number;
    rating: "good" | "again";
    sceneKey: string;
    sceneSentence?: string;
    usedHint?: boolean;
    now?: number;
    enableFuzz?: boolean;
  }): Promise<{
    session: SessionState;
    card: CardProgress;
    action: ActionRecord;
    deduplicated: boolean;
  }> {
    const now = params.now ?? Date.now();
    const db = await this.open();
    const tx = db.transaction([STORES.sessions, STORES.cards, STORES.actions], "readwrite");
    const sessionStore = tx.objectStore(STORES.sessions);
    const cardStore = tx.objectStore(STORES.cards);
    const actionStore = tx.objectStore(STORES.actions);

    // 1. Deduplicate actionId first
    const existingAction = (await reqToPromise(actionStore.get(params.actionId))) as
      | ActionRecord
      | undefined;
    if (existingAction) {
      const latestSession = (await reqToPromise(sessionStore.get(params.sessionId))) as SessionState;
      const latestCard = (await reqToPromise(cardStore.get(existingAction.senseId))) as CardProgress;
      await txDone(tx);
      return { session: latestSession, card: latestCard, action: existingAction, deduplicated: true };
    }

    // 2. Check session revision
    const session = (await reqToPromise(sessionStore.get(params.sessionId))) as
      | SessionState
      | undefined;
    if (!session) throw new Error(`Session ${params.sessionId} not found`);
    if (session.sessionRev !== params.expectedRev) {
      tx.abort();
      throw new RevisionConflictError(session);
    }

    const item = session.queue[session.cursor];
    if (!item) throw new Error("Session cursor out of bounds");

    const prevCard = (await reqToPromise(cardStore.get(item.senseId))) as CardProgress | undefined;

    // Determine if this is the first non-undone review attempt for this sense today
    const senseActions = (await reqToPromise(
      actionStore.index("senseId").getAll(item.senseId),
    )) as ActionRecord[];
    const alreadyReviewedToday = senseActions.some(
      (a) =>
        !a.undone &&
        a.studyDay === session.studyDay &&
        (a.type === "rate_good" || a.type === "rate_again"),
    );
    const isFirstAttemptToday = !alreadyReviewedToday;

    const alreadyRatedInSession = session.ratedInSession.includes(item.senseId);

    const nextCard = computeRatedCardProgress({
      prev: prevCard,
      senseId: item.senseId,
      rating: params.rating,
      now,
      studyDay: session.studyDay,
      sceneKey: params.sceneKey,
      isRequeue: !!item.isRequeue,
      alreadyRatedInSession,
      enableFuzz: params.enableFuzz,
    });

    const isCrossSceneRecall = checkCrossSceneRecall({
      prevCard,
      sceneKey: params.sceneKey,
      usedHint: !!params.usedHint,
      isFirstAttemptToday,
      now,
    });

    // Advance queue & maybe requeue Again >= 3 cards later
    const nextQueue =
      params.rating === "again"
        ? maybeRequeueInSession(session.queue, session.cursor, item.senseId)
        : session.queue;
    const nextCursor = session.cursor + 1;
    const nextRated = alreadyRatedInSession
      ? session.ratedInSession
      : [...session.ratedInSession, item.senseId];
    const nextTouched = session.touchedInSession.includes(item.senseId)
      ? session.touchedInSession
      : [...session.touchedInSession, item.senseId];

    const nextSession: SessionState = {
      ...session,
      queue: nextQueue,
      cursor: nextCursor,
      revealed: false,
      activeSceneId: undefined,
      activeViewId: undefined,
      ratedInSession: nextRated,
      touchedInSession: nextTouched,
      sessionRev: session.sessionRev + 1,
      completedAt: nextCursor >= nextQueue.length ? now : undefined,
      updatedAt: now,
    };

    const action: ActionRecord = {
      actionId: params.actionId,
      sessionId: session.sessionId,
      studyDay: session.studyDay,
      senseId: item.senseId,
      mode: item.mode,
      type: params.rating === "good" ? "rate_good" : "rate_again",
      ts: now,
      sceneKey: params.sceneKey,
      sceneSentence: params.sceneSentence,
      usedHint: !!params.usedHint,
      isFirstAttemptToday,
      isCrossSceneRecall,
      undone: false,
      snapshot: {
        prevCard: prevCard ? structuredClone(prevCard) : null,
        prevSession: structuredClone(session),
      },
    };

    if (this.failNextWriteForTest) {
      this.failNextWriteForTest = false;
      tx.abort();
      throw new Error("Simulated IndexedDB write failure");
    }

    cardStore.put(nextCard);
    sessionStore.put(nextSession);
    actionStore.put(action);
    await txDone(tx);

    this.broadcast({
      type: "session_updated",
      sessionRev: nextSession.sessionRev,
      actionId: action.actionId,
      ts: now,
    });

    return { session: nextSession, card: nextCard, action, deduplicated: false };
  }

  /**
   * Single-transaction commit for advancing from a New Word card (valid browse >= 800ms or quick skip)
   * or skipping a Review card without altering FSRS due time (A02, A03).
   */
  async commitAdvanceCard(params: {
    actionId: string;
    sessionId: string;
    expectedRev: number;
    validBrowse: boolean;
    sceneKey?: string;
    sceneSentence?: string;
    now?: number;
  }): Promise<{
    session: SessionState;
    card: CardProgress | null;
    action: ActionRecord;
    deduplicated: boolean;
  }> {
    const now = params.now ?? Date.now();
    const db = await this.open();
    const tx = db.transaction([STORES.sessions, STORES.cards, STORES.actions], "readwrite");
    const sessionStore = tx.objectStore(STORES.sessions);
    const cardStore = tx.objectStore(STORES.cards);
    const actionStore = tx.objectStore(STORES.actions);

    const existingAction = (await reqToPromise(actionStore.get(params.actionId))) as
      | ActionRecord
      | undefined;
    if (existingAction) {
      const latestSession = (await reqToPromise(sessionStore.get(params.sessionId))) as SessionState;
      const latestCard = (await reqToPromise(cardStore.get(existingAction.senseId))) as
        | CardProgress
        | undefined;
      await txDone(tx);
      return {
        session: latestSession,
        card: latestCard ?? null,
        action: existingAction,
        deduplicated: true,
      };
    }

    const session = (await reqToPromise(sessionStore.get(params.sessionId))) as
      | SessionState
      | undefined;
    if (!session) throw new Error(`Session ${params.sessionId} not found`);
    if (session.sessionRev !== params.expectedRev) {
      tx.abort();
      throw new RevisionConflictError(session);
    }

    const item = session.queue[session.cursor];
    if (!item) throw new Error("Session cursor out of bounds");

    const prevCard = (await reqToPromise(cardStore.get(item.senseId))) as CardProgress | undefined;
    let nextCard: CardProgress | null = prevCard ?? null;
    let actionType: ActionRecord["type"] = "skip";

    if (item.mode === "new" && params.validBrowse) {
      actionType = "browse";
      if (!prevCard || prevCard.lifecycle === "unseen") {
        nextCard = {
          senseId: item.senseId,
          lifecycle: "introduced",
          firstSeenStudyDay: session.studyDay,
          firstSeenAt: now,
          lastSceneKey: params.sceneKey,
          updatedAt: now,
        };
      } else {
        nextCard = {
          ...prevCard,
          lastSceneKey: params.sceneKey ?? prevCard.lastSceneKey,
          updatedAt: now,
        };
      }
    }
    // For review skips (both pre-reveal and post-reveal), card FSRS due time is NOT modified (A03)!

    const nextCursor = session.cursor + 1;
    const nextTouched = session.touchedInSession.includes(item.senseId)
      ? session.touchedInSession
      : [...session.touchedInSession, item.senseId];

    const nextSession: SessionState = {
      ...session,
      cursor: nextCursor,
      revealed: false,
      activeSceneId: undefined,
      activeViewId: undefined,
      touchedInSession: nextTouched,
      sessionRev: session.sessionRev + 1,
      completedAt: nextCursor >= session.queue.length ? now : undefined,
      updatedAt: now,
    };

    const action: ActionRecord = {
      actionId: params.actionId,
      sessionId: session.sessionId,
      studyDay: session.studyDay,
      senseId: item.senseId,
      mode: item.mode,
      type: actionType,
      ts: now,
      sceneKey: params.sceneKey,
      sceneSentence: params.sceneSentence,
      undone: false,
      snapshot: {
        prevCard: prevCard ? structuredClone(prevCard) : null,
        prevSession: structuredClone(session),
      },
    };

    if (this.failNextWriteForTest) {
      this.failNextWriteForTest = false;
      tx.abort();
      throw new Error("Simulated IndexedDB write failure");
    }

    if (nextCard && actionType === "browse") {
      cardStore.put(nextCard);
    }
    sessionStore.put(nextSession);
    actionStore.put(action);
    await txDone(tx);

    this.broadcast({
      type: "session_updated",
      sessionRev: nextSession.sessionRev,
      actionId: action.actionId,
      ts: now,
    });

    return { session: nextSession, card: nextCard, action, deduplicated: false };
  }

  /**
   * Single-transaction commit for saving an unfamiliar learning card into the optional Review Box
   * ("不太会 · 存复习") and advancing cleanly to the next card. Fully undoable via snapshot Undo.
   */
  async commitSaveToReviewBox(params: {
    actionId: string;
    sessionId: string;
    expectedRev: number;
    sceneKey?: string;
    sceneSentence?: string;
    now?: number;
  }): Promise<{
    session: SessionState;
    card: CardProgress;
    action: ActionRecord;
    deduplicated: boolean;
  }> {
    const now = params.now ?? Date.now();
    const db = await this.open();
    const tx = db.transaction([STORES.sessions, STORES.cards, STORES.actions], "readwrite");
    const sessionStore = tx.objectStore(STORES.sessions);
    const cardStore = tx.objectStore(STORES.cards);
    const actionStore = tx.objectStore(STORES.actions);

    const existingAction = (await reqToPromise(actionStore.get(params.actionId))) as
      | ActionRecord
      | undefined;
    if (existingAction) {
      const latestSession = (await reqToPromise(sessionStore.get(params.sessionId))) as SessionState;
      const latestCard = (await reqToPromise(cardStore.get(existingAction.senseId))) as CardProgress;
      await txDone(tx);
      return { session: latestSession, card: latestCard, action: existingAction, deduplicated: true };
    }

    const session = (await reqToPromise(sessionStore.get(params.sessionId))) as
      | SessionState
      | undefined;
    if (!session) throw new Error(`Session ${params.sessionId} not found`);
    if (session.sessionRev !== params.expectedRev) {
      tx.abort();
      throw new RevisionConflictError(session);
    }

    const item = session.queue[session.cursor];
    if (!item) throw new Error("Session cursor out of bounds");

    const prevCard = (await reqToPromise(cardStore.get(item.senseId))) as CardProgress | undefined;
    const nextCard: CardProgress = {
      ...(prevCard ?? { senseId: item.senseId, lifecycle: "introduced", updatedAt: now }),
      senseId: item.senseId,
      lifecycle: prevCard?.lifecycle === "active" ? "active" : "introduced",
      inReviewBox: true,
      savedToReviewAt: now,
      firstSeenStudyDay: prevCard?.firstSeenStudyDay ?? session.studyDay,
      firstSeenAt: prevCard?.firstSeenAt ?? now,
      lastSceneKey: params.sceneKey ?? prevCard?.lastSceneKey,
      updatedAt: now,
    };

    const nextCursor = session.cursor + 1;
    const nextTouched = session.touchedInSession.includes(item.senseId)
      ? session.touchedInSession
      : [...session.touchedInSession, item.senseId];

    const nextSession: SessionState = {
      ...session,
      cursor: nextCursor,
      revealed: false,
      activeSceneId: undefined,
      activeViewId: undefined,
      touchedInSession: nextTouched,
      sessionRev: session.sessionRev + 1,
      completedAt: nextCursor >= session.queue.length ? now : undefined,
      updatedAt: now,
    };

    const action: ActionRecord = {
      actionId: params.actionId,
      sessionId: session.sessionId,
      studyDay: session.studyDay,
      senseId: item.senseId,
      mode: item.mode,
      type: "save_review",
      ts: now,
      sceneKey: params.sceneKey,
      sceneSentence: params.sceneSentence,
      undone: false,
      snapshot: {
        prevCard: prevCard ? structuredClone(prevCard) : null,
        prevSession: structuredClone(session),
      },
    };

    cardStore.put(nextCard);
    sessionStore.put(nextSession);
    actionStore.put(action);
    await txDone(tx);

    this.broadcast({
      type: "session_updated",
      sessionRev: nextSession.sessionRev,
      actionId: action.actionId,
      ts: now,
    });

    return { session: nextSession, card: nextCard, action, deduplicated: false };
  }

  /**
   * Direct toggle for adding or removing a sense in the optional Review Box (used from Review Box sheet & search preview).
   */
  async toggleReviewBox(senseId: string, inReviewBox: boolean, studyDay?: string): Promise<CardProgress> {
    const now = Date.now();
    const db = await this.open();
    const tx = db.transaction(STORES.cards, "readwrite");
    const store = tx.objectStore(STORES.cards);
    const prev = (await reqToPromise(store.get(senseId))) as CardProgress | undefined;
    const next: CardProgress = {
      ...(prev ?? { senseId, lifecycle: "introduced", updatedAt: now }),
      senseId,
      lifecycle: prev?.lifecycle && prev.lifecycle !== "unseen" ? prev.lifecycle : "introduced",
      inReviewBox,
      savedToReviewAt: inReviewBox ? (prev?.savedToReviewAt ?? now) : undefined,
      firstSeenStudyDay: prev?.firstSeenStudyDay ?? studyDay,
      firstSeenAt: prev?.firstSeenAt ?? now,
      updatedAt: now,
    };
    store.put(next);
    await txDone(tx);
    this.broadcast({ type: "session_updated", ts: now });
    return next;
  }

  /**
   * Deterministic O(1) Undo: restores the exact card state, queue (removing any Again requeues),
   * cursor, and visible face (revealed/expanded) from the most recent non-undone action in this session.
   */
  async undoLastAction(params: {
    sessionId: string;
    expectedRev: number;
  }): Promise<{ session: SessionState; undoneAction: ActionRecord } | null> {
    const db = await this.open();
    const tx = db.transaction([STORES.sessions, STORES.cards, STORES.actions], "readwrite");
    const sessionStore = tx.objectStore(STORES.sessions);
    const cardStore = tx.objectStore(STORES.cards);
    const actionStore = tx.objectStore(STORES.actions);

    const session = (await reqToPromise(sessionStore.get(params.sessionId))) as
      | SessionState
      | undefined;
    if (!session) return null;
    if (session.sessionRev !== params.expectedRev) {
      tx.abort();
      throw new RevisionConflictError(session);
    }

    const sessionActions = (await reqToPromise(
      actionStore.index("sessionId").getAll(params.sessionId),
    )) as ActionRecord[];
    const lastActive = sessionActions
      .filter((a) => !a.undone)
      .sort((a, b) => b.ts - a.ts)[0];

    if (!lastActive) {
      await txDone(tx);
      return null;
    }

    // Restore card state cleanly (delete if card did not exist prior to action)
    if (lastActive.snapshot.prevCard) {
      cardStore.put(lastActive.snapshot.prevCard);
    } else {
      cardStore.delete(lastActive.senseId);
    }

    // Restore exact session face/queue/cursor with incremented monotonic sessionRev
    const restoredSession: SessionState = {
      ...lastActive.snapshot.prevSession,
      sessionRev: session.sessionRev + 1,
      updatedAt: Date.now(),
    };
    sessionStore.put(restoredSession);

    const markedUndone: ActionRecord = { ...lastActive, undone: true };
    actionStore.put(markedUndone);

    await txDone(tx);
    this.broadcast({
      type: "session_updated",
      sessionRev: restoredSession.sessionRev,
      actionId: markedUndone.actionId,
      ts: restoredSession.updatedAt,
    });

    return { session: restoredSession, undoneAction: markedUndone };
  }

  /* ---------------- Personal Cards, Scenes, Attempts & Tasks ---------------- */

  async putPersonalCard(card: PersonalCard): Promise<void> {
    const db = await this.open();
    const tx = db.transaction([STORES.personalCards, STORES.prefs], "readwrite");
    tx.objectStore(STORES.personalCards).put(card);
    const prefStore = tx.objectStore(STORES.prefs);
    const prev = (await reqToPromise(prefStore.get("user"))) as
      | { key: string; value: Partial<UserPrefs> }
      | undefined;
    const next: UserPrefs = {
      ...DEFAULT_PREFS,
      ...(prev?.value ?? {}),
      personalCardsSinceBackup: (prev?.value?.personalCardsSinceBackup ?? 0) + 1,
    };
    prefStore.put({ key: "user", value: next });
    await txDone(tx);
  }

  async getAllPersonalCards(): Promise<PersonalCard[]> {
    const db = await this.open();
    const tx = db.transaction(STORES.personalCards, "readonly");
    const list = (await reqToPromise(
      tx.objectStore(STORES.personalCards).getAll(),
    )) as PersonalCard[];
    return list.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async deletePersonalCard(senseId: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction([STORES.personalCards, STORES.cards], "readwrite");
    tx.objectStore(STORES.personalCards).delete(senseId);
    tx.objectStore(STORES.cards).delete(senseId);
    await txDone(tx);
  }

  async putScene(scene: StoredScene): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORES.scenes, "readwrite");
    tx.objectStore(STORES.scenes).put(scene);
    await txDone(tx);
  }

  async getAllScenes(): Promise<StoredScene[]> {
    const db = await this.open();
    const tx = db.transaction(STORES.scenes, "readonly");
    return (await reqToPromise(tx.objectStore(STORES.scenes).getAll())) as StoredScene[];
  }

  async getScenesBySense(senseId: string): Promise<StoredScene[]> {
    const db = await this.open();
    const tx = db.transaction(STORES.scenes, "readonly");
    const idx = tx.objectStore(STORES.scenes).index("senseId");
    return (await reqToPromise(idx.getAll(senseId))) as StoredScene[];
  }

  async putAttempt(attempt: AttemptRecord): Promise<void> {
    const db = await this.open();
    const tx = db.transaction([STORES.attempts, STORES.cards], "readwrite");
    tx.objectStore(STORES.attempts).put(attempt);

    // Only evidence-backed error tags from non-rejected feedback attach to the card (A20)
    const cardStore = tx.objectStore(STORES.cards);
    const card = (await reqToPromise(cardStore.get(attempt.senseId))) as CardProgress | undefined;
    if (card) {
      if (attempt.feedbackRejected && card.activeErrorTag?.attemptId === attempt.attemptId) {
        const nextCard: CardProgress = { ...card, activeErrorTag: undefined, updatedAt: Date.now() };
        cardStore.put(nextCard);
      } else if (
        !attempt.feedbackRejected &&
        attempt.feedback?.errorType &&
        (attempt.feedback.meaning === "reversed" || attempt.feedback.errorType === "wrong_preposition")
      ) {
        const nextCard: CardProgress = {
          ...card,
          activeErrorTag: {
            attemptId: attempt.attemptId,
            errorType: attempt.feedback.errorType,
            createdAt: attempt.updatedAt,
          },
          updatedAt: Date.now(),
        };
        cardStore.put(nextCard);
      }
    }
    await txDone(tx);
  }

  async getAllAttempts(): Promise<AttemptRecord[]> {
    const db = await this.open();
    const tx = db.transaction(STORES.attempts, "readonly");
    const list = (await reqToPromise(tx.objectStore(STORES.attempts).getAll())) as AttemptRecord[];
    return list.sort((a, b) => b.createdAt - a.createdAt);
  }

  async getAttemptsBySense(senseId: string): Promise<AttemptRecord[]> {
    const db = await this.open();
    const tx = db.transaction(STORES.attempts, "readonly");
    const idx = tx.objectStore(STORES.attempts).index("senseId");
    const list = (await reqToPromise(idx.getAll(senseId))) as AttemptRecord[];
    return list.sort((a, b) => b.createdAt - a.createdAt);
  }

  async putTask(task: AiTaskRecord): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORES.tasks, "readwrite");
    tx.objectStore(STORES.tasks).put(task);
    await txDone(tx);
  }

  async getTask(requestId: string): Promise<AiTaskRecord | undefined> {
    const db = await this.open();
    const tx = db.transaction(STORES.tasks, "readonly");
    return (await reqToPromise(tx.objectStore(STORES.tasks).get(requestId))) as
      | AiTaskRecord
      | undefined;
  }

  async getPendingTasks(): Promise<AiTaskRecord[]> {
    const db = await this.open();
    const tx = db.transaction(STORES.tasks, "readonly");
    const all = (await reqToPromise(tx.objectStore(STORES.tasks).getAll())) as AiTaskRecord[];
    return all.filter((t) => t.status === "draft" || t.status === "queued" || t.status === "pending");
  }

  async getAllSessions(): Promise<SessionState[]> {
    const db = await this.open();
    const tx = db.transaction(STORES.sessions, "readonly");
    return (await reqToPromise(tx.objectStore(STORES.sessions).getAll())) as SessionState[];
  }

  async getAllTasks(): Promise<AiTaskRecord[]> {
    const db = await this.open();
    const tx = db.transaction(STORES.tasks, "readonly");
    return (await reqToPromise(tx.objectStore(STORES.tasks).getAll())) as AiTaskRecord[];
  }

  /**
   * Atomically imports merged records during backup restore.
   */
  async restoreMergedSnapshot(payload: {
    cards: CardProgress[];
    sessions: SessionState[];
    actions: ActionRecord[];
    personalCards: PersonalCard[];
    scenes: StoredScene[];
    attempts: AttemptRecord[];
    prefs: UserPrefs;
  }): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(
      [
        STORES.cards,
        STORES.sessions,
        STORES.actions,
        STORES.personalCards,
        STORES.scenes,
        STORES.attempts,
        STORES.prefs,
      ],
      "readwrite",
    );
    for (const c of payload.cards) tx.objectStore(STORES.cards).put(c);
    for (const s of payload.sessions) tx.objectStore(STORES.sessions).put(s);
    for (const a of payload.actions) tx.objectStore(STORES.actions).put(a);
    for (const p of payload.personalCards) tx.objectStore(STORES.personalCards).put(p);
    for (const sc of payload.scenes) tx.objectStore(STORES.scenes).put(sc);
    for (const at of payload.attempts) tx.objectStore(STORES.attempts).put(at);
    tx.objectStore(STORES.prefs).put({ key: "user", value: payload.prefs });
    await txDone(tx);
    this.broadcast({ type: "backup_restored", ts: Date.now() });
  }
}

export const db = new LexiLumeDB();
