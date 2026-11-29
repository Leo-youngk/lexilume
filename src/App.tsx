import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, RefreshCw, Sparkles, Undo2 } from "lucide-react";
import { loadLexiLumeCatalog, type LexiLumeCatalog } from "./data/catalog";
import {
  DEFAULT_PREFS,
  type ActionRecord,
  type AttemptRecord,
  type CardProgress,
  type CompiledEntry,
  type PersonalCard,
  type SessionState,
  type StoredScene,
  type UserPrefs,
} from "./data/types";
import { audioController } from "./engine/audio";
import { db, RevisionConflictError } from "./engine/db";
import {
  buildSessionQueue,
  computeLearningStats,
  getLocalStudyDay,
  VALID_BROWSE_MS,
} from "./engine/fsrs";
import {
  downloadAndVerifyTodayPack,
  inspectTodayPackStatus,
  requestPersistentStorage,
  type OfflinePackProgress,
} from "./engine/offlinePack";
import type { ScenePayloadV1 } from "./schemas/scene";
import { DetailSheet } from "./ui/DetailSheet";
import { AddExpressionSheet, FreeSpeakSheet, SwitchSceneSheet } from "./ui/InputSheets";
import { LibrarySheet } from "./ui/LibrarySheet";
import { StudyCard } from "./ui/StudyCard";

const BACKUP_REMIND_MS = 7 * 24 * 60 * 60 * 1000;

function makeActionId(): string {
  return `act_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function App() {
  const [catalog, setCatalog] = useState<LexiLumeCatalog | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [prefs, setPrefs] = useState<UserPrefs>(DEFAULT_PREFS);
  const [cards, setCards] = useState<Map<string, CardProgress>>(new Map());
  const [actions, setActions] = useState<ActionRecord[]>([]);
  const [personalCards, setPersonalCards] = useState<PersonalCard[]>([]);
  const [storedScenes, setStoredScenes] = useState<StoredScene[]>([]);
  const [attempts, setAttempts] = useState<AttemptRecord[]>([]);
  const [session, setSession] = useState<SessionState | null>(null);

  const [currentEntry, setCurrentEntry] = useState<CompiledEntry | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [audioPlaying, setAudioPlaying] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [swUpdateReady, setSwUpdateReady] = useState(false);
  const [reversedPreview, setReversedPreview] = useState(false);

  const [libraryOpen, setLibraryOpen] = useState(false);
  const [addExprOpen, setAddExprOpen] = useState(false);
  const [switchSceneOpen, setSwitchSceneOpen] = useState(false);
  const [freeSpeakOpen, setFreeSpeakOpen] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);

  const [offlineProgress, setOfflineProgress] = useState<OfflinePackProgress>({
    status: "idle",
    totalAssets: 0,
    verifiedAssets: 0,
    missingAssets: [],
    totalBytes: 0,
  });
  const [storageInfo, setStorageInfo] = useState<{
    persisted: boolean;
    usageMB?: number;
    quotaMB?: number;
  }>({ persisted: false });

  // Track visible dwell time & active interaction for valid browse (>= 800ms or tap/audio)
  const cardShownAtRef = useRef<number>(Date.now());
  const cardInteractedRef = useRef<boolean>(false);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  // Apply manual Solid Surface override cleanly on root element
  useEffect(() => {
    document.documentElement.dataset.solidSurface = prefs.solidSurfaceMode ? "true" : "false";
  }, [prefs.solidSurfaceMode]);

  const reloadDbState = useCallback(async (cat: LexiLumeCatalog) => {
    const [p, cMap, actList, pCards, scList, attList, activeSess] = await Promise.all([
      db.getPrefs(),
      db.getAllCards(),
      db.getAllActions(),
      db.getAllPersonalCards(),
      db.getAllScenes(),
      db.getAllAttempts(),
      db.getActiveSession(),
    ]);

    cat.mergePersonalCards(pCards);
    setPrefs(p);
    setCards(cMap);
    setActions(actList);
    setPersonalCards(pCards);
    setStoredScenes(scList);
    setAttempts(attList);

    const now = Date.now();
    const { studyDay, timezone } = getLocalStudyDay(now);

    // Resume unfinished session across midnight/travel before starting a new one (Section 10, A05)
    if (activeSess && !activeSess.completedAt && activeSess.cursor < activeSess.queue.length) {
      setSession(activeSess);
      const packStatus = await inspectTodayPackStatus({
        session: activeSess,
        catalog: cat,
        accent: p.accent,
      });
      setOfflineProgress(packStatus);
      return;
    }

    const newToday = new Set(
      actList
        .filter((a) => !a.undone && a.studyDay === studyDay && a.type === "browse")
        .map((a) => a.senseId),
    ).size;

    const fresh = buildSessionQueue({
      catalog: cat.words,
      cards: cMap,
      prefs: p,
      now,
      studyDay,
      timezone,
      manifestVersion: cat.manifest.version,
      newIntroducedToday: newToday,
    });
    await db.saveActiveSession(fresh);
    setSession(fresh);
  }, []);

  // Initial Boot
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const pCards = await db.getAllPersonalCards();
        const cat = await loadLexiLumeCatalog(pCards);
        if (!alive) return;
        setCatalog(cat);
        await reloadDbState(cat);
        const persistInfo = await requestPersistentStorage();
        if (alive) setStorageInfo(persistInfo);
      } catch (err) {
        if (alive) setLoadError(err instanceof Error ? err.message : "启动失败");
      }
    })();

    const onSwUpdate = () => setSwUpdateReady(true);
    window.addEventListener("lexilume-sw-update", onSwUpdate);
    return () => {
      alive = false;
      window.removeEventListener("lexilume-sw-update", onSwUpdate);
    };
  }, [reloadDbState]);

  // Live multi-tab sync via BroadcastChannel (Section 11, A10)
  useEffect(() => {
    if (!catalog) return;
    return db.onSync(() => {
      reloadDbState(catalog).catch(() => undefined);
    });
  }, [catalog, reloadDbState]);

  const currentItem = session && session.cursor < session.queue.length
    ? session.queue[session.cursor]
    : null;

  // Load full entry for active card & prefetch next 2 cards' entries, images, and audio (Section 12)
  useEffect(() => {
    if (!catalog || !currentItem || !session) {
      setCurrentEntry(null);
      return;
    }
    let alive = true;
    cardShownAtRef.current = Date.now();
    cardInteractedRef.current = false;
    setReversedPreview(false);
    audioController.stop();
    setAudioPlaying(false);

    catalog.getEntry(currentItem.senseId).then((entry) => {
      if (alive) setCurrentEntry(entry);
    });

    // Prefetch next 2 cards (entries + images + preferred audio)
    const nextUrls: Array<string | null> = [];
    for (let offset = 1; offset <= 2; offset++) {
      const nextItem = session.queue[session.cursor + offset];
      if (!nextItem) continue;
      catalog.getEntry(nextItem.senseId).catch(() => undefined);
      const ref = catalog.bySenseId.get(nextItem.senseId);
      if (ref) {
        nextUrls.push(catalog.mediaImgUrl(ref, "full"));
        nextUrls.push(catalog.mediaAudioUrl(ref, prefs.accent));
      }
    }
    audioController.prefetchUrls(nextUrls);

    return () => {
      alive = false;
    };
  }, [catalog, currentItem?.senseId, currentItem?.mode, session?.cursor, prefs.accent]);

  // Gather available scenes (curated + cached AI scenes) for current sense
  const availableScenes = useMemo<ScenePayloadV1[]>(() => {
    if (!catalog || !currentItem) return [];
    const curated = catalog.scenesBySenseId.get(currentItem.senseId) ?? [];
    const custom = storedScenes
      .filter((s) => s.senseId === currentItem.senseId)
      .map((s) => s.payload);
    return [...custom, ...curated];
  }, [catalog, currentItem, storedScenes]);

  // Select active scene & example index (automatically switches scene/ex[1] after Again for cross-scene recall!)
  const {
    activeScene,
    activeViewId,
    exampleIndex,
    activeSceneKey,
    activeSceneSentence,
    focusedRef,
  } = useMemo(() => {
    if (!currentItem || !currentEntry) {
      return {
        activeScene: null as ScenePayloadV1 | null,
        activeViewId: "",
        exampleIndex: 0,
        activeSceneKey: "atlas:ex0",
        activeSceneSentence: "",
        focusedRef: null,
      };
    }

    const prog = cards.get(currentItem.senseId);

    // 1. Explicit scene override stored in session
    if (session?.activeSceneId === "__ATLAS__") {
      const exIdx =
        prog?.preferAltScene && currentEntry.ex[1]?.clozeSafe && prog.lastSceneKey === "atlas:ex0"
          ? 1
          : 0;
      return {
        activeScene: null,
        activeViewId: "",
        exampleIndex: exIdx,
        activeSceneKey: `atlas:ex${exIdx}`,
        activeSceneSentence: currentEntry.ex[exIdx]?.en ?? "",
        focusedRef: null,
      };
    }

    let picked: ScenePayloadV1 | null = null;
    if (session?.activeSceneId) {
      picked = availableScenes.find((s) => s.sceneId === session.activeSceneId) ?? null;
    }

    // 2. If preferAltScene is set (after Again), pick a scene different from lastAgainSceneKey / lastSceneKey!
    if (!picked && currentItem.mode === "review" && prog?.preferAltScene) {
      const avoidKey = prog.lastAgainSceneKey ?? prog.lastSceneKey;
      const altScene = availableScenes.find((s) => s.sceneId !== avoidKey);
      if (altScene) {
        picked = altScene;
      } else if (avoidKey === "atlas:ex0" && currentEntry.ex[1]?.clozeSafe) {
        return {
          activeScene: null,
          activeViewId: "",
          exampleIndex: 1,
          activeSceneKey: "atlas:ex1",
          activeSceneSentence: currentEntry.ex[1].en,
          focusedRef: null,
        };
      }
    }

    // 3. Default selection:
    // - Always prefer interactive templates for transfer, direction, multi-view state contrast,
    //   and curated Layer 1 senses without upstream illustrations.
    // - For single-view illustrated words like leak & spill (Section 02), show their rich CC BY 4.0
    //   illustration first; alternate scenes remain one tap away in the scene switcher!
    const hasVerifiedPrimaryImg =
      currentEntry.senses.find((s) => s.senseId === currentItem.senseId)?.imageMatch ===
      "verified_primary";

    if (!picked) {
      picked =
        availableScenes.find(
          (s) =>
            s.senseId === currentItem.senseId &&
            (s.template === "transfer" ||
              s.template === "direction" ||
              (s.template === "state" && (!hasVerifiedPrimaryImg || s.views.length > 1))),
        ) ??
        (!hasVerifiedPrimaryImg
          ? availableScenes.find((s) => s.senseId === currentItem.senseId && s.template === "dialogue") ??
            null
          : null);
    }

    if (picked) {
      const vId =
        session?.activeViewId && picked.views.some((v) => v.viewId === session.activeViewId)
          ? session.activeViewId
          : picked.defaultViewId;
      const view = picked.views.find((v) => v.viewId === vId) ?? picked.views[0];
      const fRef =
        view?.focusSenseId && catalog
          ? (catalog.bySenseId.get(view.focusSenseId) ?? null)
          : null;
      return {
        activeScene: picked,
        activeViewId: vId,
        exampleIndex: 0,
        activeSceneKey: picked.sceneId,
        activeSceneSentence: view?.en ?? "",
        focusedRef: fRef,
      };
    }

    return {
      activeScene: null,
      activeViewId: "",
      exampleIndex: 0,
      activeSceneKey: "atlas:ex0",
      activeSceneSentence: currentEntry.ex[0]?.en ?? "",
      focusedRef: null,
    };
  }, [currentItem, currentEntry, availableScenes, session?.activeSceneId, session?.activeViewId, cards, catalog]);

  // Auto-read for settled new cards when enabled (strictly disabled on review unrevealed!)
  useEffect(() => {
    if (!prefs.autoPlayNew || !currentItem || !currentEntry || !catalog) return;
    if (currentItem.mode !== "new") return;
    const timer = window.setTimeout(() => {
      if (document.visibilityState !== "visible") return;
      audioController.playWord({
        preferredAccent: prefs.accent,
        usUrl: catalog.mediaAudioUrl(currentEntry, "us"),
        ukUrl: catalog.mediaAudioUrl(currentEntry, "uk"),
        text: currentEntry.w,
        confidentialBlocked: false,
      });
    }, 500);
    return () => window.clearTimeout(timer);
  }, [prefs.autoPlayNew, prefs.accent, currentItem?.senseId, currentItem?.mode, currentEntry, catalog]);

  const canUndo = useMemo(() => {
    if (!session) return false;
    return actions.some((a) => a.sessionId === session.sessionId && !a.undone);
  }, [actions, session]);

  const wordLookup = useMemo(() => {
    const m = new Map<string, string>();
    if (catalog) {
      for (const w of catalog.words) m.set(w.senseId, w.word);
    }
    return m;
  }, [catalog]);

  const stats = useMemo(() => {
    const now = Date.now();
    const { studyDay } = getLocalStudyDay(now);
    return computeLearningStats({
      actions,
      cards,
      wordLookup,
      todayStudyDay: studyDay,
      now,
    });
  }, [actions, cards, wordLookup]);

  const needsBackupReminder = useMemo(() => {
    const overdue =
      cards.size >= 5 && (!prefs.lastBackupAt || Date.now() - prefs.lastBackupAt > BACKUP_REMIND_MS);
    return overdue || prefs.personalCardsSinceBackup >= 5;
  }, [cards.size, prefs.lastBackupAt, prefs.personalCardsSinceBackup]);

  const handleToggleReveal = async () => {
    if (!session || !currentItem) return;
    cardInteractedRef.current = true;
    const nextRevealed = currentItem.mode === "review" ? true : !session.revealed;
    if (nextRevealed === session.revealed) return;
    try {
      const updated = await db.persistSessionViewState({
        sessionId: session.sessionId,
        expectedRev: session.sessionRev,
        revealed: nextRevealed,
      });
      setSession(updated);
    } catch (err) {
      if (err instanceof RevisionConflictError) {
        setSession(err.currentSession);
      }
    }
  };

  const handleSelectScene = async (sceneId: string | null) => {
    if (!session) return;
    try {
      const updated = await db.persistSessionViewState({
        sessionId: session.sessionId,
        expectedRev: session.sessionRev,
        activeSceneId: sceneId ?? "__ATLAS__",
        activeViewId: null,
      });
      setSession(updated);
    } catch (err) {
      if (err instanceof RevisionConflictError) setSession(err.currentSession);
    }
  };

  const handleSelectView = async (viewId: string) => {
    if (!session) return;
    cardInteractedRef.current = true;
    try {
      const updated = await db.persistSessionViewState({
        sessionId: session.sessionId,
        expectedRev: session.sessionRev,
        activeViewId: viewId,
      });
      setSession(updated);
    } catch (err) {
      if (err instanceof RevisionConflictError) setSession(err.currentSession);
    }
  };

  const handlePlayWordAudio = async () => {
    if (!currentEntry || !catalog || !currentItem || !session) return;
    const confidential = currentItem.mode === "review" && !session.revealed;
    if (confidential) return;
    cardInteractedRef.current = true;
    const audioTarget = focusedRef ?? currentEntry;
    setAudioPlaying(true);
    const res = await audioController.playWord({
      preferredAccent: prefs.accent,
      usUrl: catalog.mediaAudioUrl(audioTarget, "us"),
      ukUrl: catalog.mediaAudioUrl(audioTarget, "uk"),
      text: focusedRef?.word ?? currentEntry.w,
      confidentialBlocked: confidential,
    });
    setAudioPlaying(false);
    if (res.fallbackNotice) showToast(res.fallbackNotice);
  };

  const handlePlaySentenceAudio = async () => {
    if (!currentEntry || !catalog || !currentItem || !session) return;
    const confidential = currentItem.mode === "review" && !session.revealed;
    if (confidential) return;
    cardInteractedRef.current = true;
    const url = catalog.mediaAudioUrl(currentEntry, exampleIndex === 1 ? "ex2" : "ex");
    await audioController.playSentence({ url, confidentialBlocked: confidential });
  };

  const handleAdvanceSwipe = async () => {
    if (!session || !currentItem || submitting) return;
    setSubmitting(true);
    audioController.stop();
    try {
      const dwellMs = Date.now() - cardShownAtRef.current;
      const validBrowse =
        currentItem.mode === "new" &&
        (dwellMs >= VALID_BROWSE_MS || cardInteractedRef.current || session.revealed);
      const res = await db.commitAdvanceCard({
        actionId: makeActionId(),
        sessionId: session.sessionId,
        expectedRev: session.sessionRev,
        validBrowse,
        sceneKey: activeSceneKey,
        sceneSentence: activeSceneSentence,
      });
      setSession(res.session);
      if (res.card) {
        setCards((prev) => new Map(prev).set(res.card!.senseId, res.card!));
      }
      setActions((prev) => [...prev, res.action]);
    } catch (err) {
      if (err instanceof RevisionConflictError && catalog) {
        await reloadDbState(catalog);
        showToast("已同步其他窗口的最新进度。");
      } else {
        showToast("本地保存失败，当前卡片已保留，请重试。");
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleRate = async (rating: "good" | "again") => {
    if (!session || !currentItem || submitting) return;
    setSubmitting(true);
    audioController.stop();
    try {
      const res = await db.commitReviewRating({
        actionId: makeActionId(),
        sessionId: session.sessionId,
        expectedRev: session.sessionRev,
        rating,
        sceneKey: activeSceneKey,
        sceneSentence: activeSceneSentence,
        usedHint: false,
      });
      setSession(res.session);
      setCards((prev) => new Map(prev).set(res.card.senseId, res.card));
      setActions((prev) => [...prev, res.action]);
    } catch (err) {
      if (err instanceof RevisionConflictError && catalog) {
        await reloadDbState(catalog);
        showToast("已同步其他窗口的最新评分。");
      } else {
        showToast("评分写入失败，已停留在当前揭晓页，请点击重试。");
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleUndo = async () => {
    if (!session || !canUndo || submitting) return;
    setSubmitting(true);
    audioController.stop();
    try {
      const res = await db.undoLastAction({
        sessionId: session.sessionId,
        expectedRev: session.sessionRev,
      });
      if (res && catalog) {
        await reloadDbState(catalog);
        showToast("已撤销上一步操作。");
      }
    } catch (err) {
      if (err instanceof RevisionConflictError && catalog) {
        await reloadDbState(catalog);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleJumpToSense = async (senseId: string) => {
    if (!catalog) return;
    const now = Date.now();
    const { studyDay, timezone } = getLocalStudyDay(now);
    const fresh = buildSessionQueue({
      catalog: catalog.words,
      cards,
      prefs,
      now,
      studyDay,
      timezone,
      manifestVersion: catalog.manifest.version,
      newIntroducedToday: stats.todayNewIntroduced,
      forcedSenseIds: [senseId, ...(session?.queue.slice(session.cursor).map((q) => q.senseId).filter((id) => id !== senseId) ?? [])],
    });
    await db.saveActiveSession(fresh);
    setSession(fresh);
  };

  const handleStartNewSession = async (reviewOnly = false) => {
    if (!catalog) return;
    const now = Date.now();
    const { studyDay, timezone } = getLocalStudyDay(now);
    const fresh = buildSessionQueue({
      catalog: catalog.words,
      cards,
      prefs,
      now,
      studyDay,
      timezone,
      manifestVersion: catalog.manifest.version,
      newIntroducedToday: stats.todayNewIntroduced,
      reviewOnly,
    });
    await db.saveActiveSession(fresh);
    setSession(fresh);
    setOfflineProgress({
      status: "idle",
      totalAssets: 0,
      verifiedAssets: 0,
      missingAssets: [],
      totalBytes: 0,
    });
  };

  const handleUpdatePrefs = async (patch: Partial<UserPrefs>) => {
    setPrefs((prev) => ({ ...prev, ...patch }));
    const next = await db.savePrefs(patch);
    setPrefs(next);
  };

  const handleDownloadTodayPack = async () => {
    if (!session || !catalog) return;
    const res = await downloadAndVerifyTodayPack({
      session,
      catalog,
      accent: prefs.accent,
      onProgress: setOfflineProgress,
    });
    if (res.status === "verified") {
      showToast("今日离线包已校验完成，断网也能完整刷完本组。");
    } else {
      showToast(`仍有 ${res.missingAssets.length} 项资源未完成下载，暂未标记可离线。`);
    }
  };

  const handleApplySwUpdate = () => {
    navigator.serviceWorker?.getRegistration().then((reg) => {
      reg?.waiting?.postMessage({ type: "SKIP_WAITING" });
      window.location.reload();
    });
  };

  // Fallback dialogue scene for FreeSpeakSheet when card has no template scene
  const freeSpeakScene = useMemo<ScenePayloadV1 | null>(() => {
    if (activeScene) return activeScene;
    if (!currentEntry || !currentItem) return null;
    const sense = currentEntry.senses.find((s) => s.senseId === currentItem.senseId) ?? currentEntry.senses[0];
    const ex = currentEntry.ex[exampleIndex] ?? currentEntry.ex[0];
    return {
      schemaVersion: 1,
      sceneId: `atlas:${currentItem.senseId}:ex${exampleIndex}`,
      senseId: currentItem.senseId,
      template: "dialogue",
      source: "atlas",
      promptZh: `试着用 ${currentEntry.w}（${sense.zh}）造一句你自己的日常英文。`,
      facts: {
        kind: "dialogue",
        speakerA: "日常情境",
        speakerB: "我",
        contextZh: ex?.zh || sense.zh,
      },
      views: [
        {
          viewId: "main",
          labelZh: currentEntry.w,
          blindLabelZh: "场景",
          focusSenseId: currentItem.senseId,
          focusWord: currentEntry.w,
          en: ex?.en || currentEntry.w,
          zh: ex?.zh || sense.zh,
          clozeSpans: ex?.clozeSpans ?? [],
        },
      ],
      defaultViewId: "main",
    };
  }, [activeScene, currentEntry, currentItem, exampleIndex]);

  if (loadError) {
    return (
      <div className="app-viewport">
        <main className="app-frame">
          <div className="done-card">
            <h2>无法加载词库</h2>
            <p>{loadError}</p>
            <button type="button" className="primary-cta" onClick={() => window.location.reload()}>
              重新加载
            </button>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="app-viewport">
      <div className="app-frame" data-testid="app-frame">
        {/* Whisper-quiet iOS Top Bar */}
        <header className="top-bar">
          <div className="top-bar-left">
            {currentItem ? (
              <>
                <span className={`mode-badge ${currentItem.mode}`} data-testid="mode-badge">
                  {currentItem.mode === "review" ? "复习" : "新词"}
                </span>
                <span className="progress-counter" data-testid="progress-counter">
                  {Math.min(session!.cursor + 1, session!.queue.length)} / {session!.queue.length}
                </span>
              </>
            ) : (
              <span className="mode-badge">本组完成</span>
            )}
          </div>

          <div className="top-bar-right">
            {canUndo && (
              <button
                type="button"
                className="icon-pill-btn subtle"
                data-testid="undo-btn"
                aria-label="撤销上一步"
                disabled={submitting}
                onClick={handleUndo}
              >
                <Undo2 size={17} />
                <span>撤销</span>
              </button>
            )}
            <button
              type="button"
              className="icon-pill-btn"
              data-testid="library-btn"
              aria-label="打开词库与设置"
              onClick={() => setLibraryOpen(true)}
            >
              <BookOpen size={17} />
              <span>词库</span>
              {needsBackupReminder && <span className="backup-dot" aria-label="建议导出备份" />}
            </button>
          </div>
        </header>

        {/* Main Card Deck */}
        <main className="card-deck">
          {!catalog || !session ? (
            <div className="done-card">
              <p>正在恢复上次的词卡…</p>
            </div>
          ) : currentItem && currentEntry ? (
            <StudyCard
              senseId={currentItem.senseId}
              entry={currentEntry}
              focusedRef={focusedRef}
              mode={currentItem.mode}
              revealed={session.revealed}
              imageUrl={catalog.mediaImgUrl(currentEntry, "full")}
              accent={prefs.accent}
              audioPlaying={audioPlaying}
              activeScene={activeScene}
              availableScenes={availableScenes}
              activeViewId={activeViewId}
              exampleIndex={exampleIndex}
              exAudioUrl={catalog.mediaAudioUrl(currentEntry, exampleIndex === 1 ? "ex2" : "ex")}
              reversedPreview={reversedPreview}
              onSelectScene={handleSelectScene}
              onSelectView={handleSelectView}
              onToggleReveal={handleToggleReveal}
              onPlayWordAudio={handlePlayWordAudio}
              onPlaySentenceAudio={handlePlaySentenceAudio}
              onAdvanceSwipe={handleAdvanceSwipe}
              onRate={handleRate}
              onOpenSwitchScene={() => setSwitchSceneOpen(true)}
              onOpenFreeSpeak={() => setFreeSpeakOpen(true)}
              onOpenDetail={() => setDetailOpen(true)}
              submitting={submitting}
            />
          ) : (
            <div className="done-card" data-testid="session-done">
              <Sparkles size={36} color="var(--accent)" />
              <h2>这一组刷完了</h2>
              <p>
                今日已复习 {stats.todayUniqueReviewed} 个不同义项，初见 {stats.todayNewIntroduced} 个新表达。
              </p>
              {swUpdateReady && (
                <button type="button" className="secondary-chip-btn" onClick={handleApplySwUpdate}>
                  <RefreshCw size={15} />
                  <span>发现新版本内容，点此平滑切换</span>
                </button>
              )}
              <button
                type="button"
                className="primary-cta"
                style={{ maxWidth: 260 }}
                data-testid="start-next-session-btn"
                onClick={() => handleStartNewSession(false)}
              >
                再来一组
              </button>
              <button
                type="button"
                className="secondary-chip-btn"
                onClick={() => setLibraryOpen(true)}
              >
                去词库搜词或查看成效
              </button>
            </div>
          )}
        </main>

        {/* Quiet Inline Toast */}
        {toast && (
          <div className="inline-toast" role="status" aria-live="polite" data-testid="inline-toast">
            <span>{toast}</span>
          </div>
        )}

        {/* Secondary Sheets */}
        {catalog && (
          <>
            <LibrarySheet
              open={libraryOpen}
              onClose={() => setLibraryOpen(false)}
              catalog={catalog}
              database={db}
              session={session}
              cards={cards}
              personalCards={personalCards}
              stats={stats}
              prefs={prefs}
              offlineProgress={offlineProgress}
              storageInfo={storageInfo}
              onJumpToSense={handleJumpToSense}
              onOpenAddExpression={() => setAddExprOpen(true)}
              onDeletePersonalCard={async (sid) => {
                await db.deletePersonalCard(sid);
                await reloadDbState(catalog);
                showToast("已删除个人表达。");
              }}
              onUpdatePrefs={handleUpdatePrefs}
              onDownloadTodayPack={handleDownloadTodayPack}
              onBackupRestored={() => reloadDbState(catalog)}
              onStartNewSession={handleStartNewSession}
            />

            <AddExpressionSheet
              open={addExprOpen}
              onClose={() => setAddExprOpen(false)}
              database={db}
              catalog={catalog}
              aiEnabled={prefs.aiEnabled}
              onSelectExistingSense={handleJumpToSense}
              onSavedPersonalCard={async (card) => {
                await reloadDbState(catalog);
                if (card.word) {
                  await handleJumpToSense(card.senseId);
                }
                showToast("已保存个人表达。");
              }}
            />

            {currentEntry && currentItem && (
              <>
                <SwitchSceneSheet
                  open={switchSceneOpen}
                  onClose={() => setSwitchSceneOpen(false)}
                  database={db}
                  senseId={currentItem.senseId}
                  word={currentEntry.w}
                  zhDef={
                    (
                      currentEntry.senses.find((s) => s.senseId === currentItem.senseId) ??
                      currentEntry.senses[0]
                    ).zh
                  }
                  aiEnabled={prefs.aiEnabled}
                  onSceneReady={async (scene, notice) => {
                    const updatedScenes = await db.getAllScenes();
                    setStoredScenes(updatedScenes);
                    await handleSelectScene(scene.sceneId);
                    if (notice) showToast(notice);
                  }}
                />

                {freeSpeakScene && (
                  <FreeSpeakSheet
                    open={freeSpeakOpen}
                    onClose={() => {
                      setFreeSpeakOpen(false);
                      db.getAllAttempts().then(setAttempts);
                    }}
                    database={db}
                    senseId={currentItem.senseId}
                    targetWord={currentEntry.w}
                    scene={freeSpeakScene}
                    afterReveal={session?.revealed ?? false}
                    aiEnabled={prefs.aiEnabled}
                    onTriggerReversedPreview={setReversedPreview}
                  />
                )}

                <DetailSheet
                  open={detailOpen}
                  onClose={() => setDetailOpen(false)}
                  entry={currentEntry}
                  activeSenseId={currentItem.senseId}
                  cards={cards}
                  attempts={attempts.filter((a) => a.senseId === currentItem.senseId)}
                  onPracticeSense={handleJumpToSense}
                />
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export default App;
