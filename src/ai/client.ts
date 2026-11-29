import type { LexiLumeCatalog } from "../data/catalog";
import type { AiTaskRecord, AttemptRecord, PersonalCard, StoredScene } from "../data/types";
import { auditSentenceCloze } from "../engine/cloze";
import type { LexiLumeDB } from "../engine/db";
import {
  ExpressionResolveResponseV1Schema,
  FeedbackResponseV1Schema,
  TaskStatusV1Schema,
  validateOrDowngradeScene,
  type ExpressionResolveResponseV1,
  type FeedbackResponseV1,
  type ScenePayloadV1,
} from "../schemas/scene";
import { evaluateLearnerAttemptLocally } from "./feedbackEvaluator";

const REQUEST_TIMEOUT_MS = 12_000;

function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal, credentials: "same-origin" });
  } finally {
    clearTimeout(timer);
  }
}

export interface PairStatus {
  paired: boolean;
  provider?: string;
  dailyRemaining?: number;
}

export async function checkWorkerAuthStatus(): Promise<PairStatus> {
  try {
    const res = await fetchWithTimeout("/api/auth/status", { method: "GET" }, 4000);
    if (!res.ok) return { paired: false };
    const ct = res.headers.get("content-type") || "";
    if (!ct.includes("application/json")) return { paired: false };
    return (await res.json()) as PairStatus;
  } catch {
    return { paired: false };
  }
}

export async function pairWithWorker(passphrase: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetchWithTimeout(
      "/api/auth/pair",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passphrase }),
      },
      6000,
    );
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      return { ok: false, error: data.error || `鉴权失败 (${res.status})` };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: "当前未连接私有 AI Worker，离线及本地模板功能仍可正常使用。" };
  }
}

/**
 * Queries an existing task by requestId (used after timeout or iOS background disconnect)
 * so the client recovers completed results without triggering duplicate LLM billing (A18, A25).
 */
export async function pollWorkerTask(requestId: string): Promise<{
  status: "pending" | "done" | "failed" | "unavailable";
  result?: unknown;
  error?: string;
}> {
  try {
    const res = await fetchWithTimeout(`/api/tasks/${encodeURIComponent(requestId)}`, {
      method: "GET",
    });
    if (!res.ok) return { status: "unavailable" };
    const ct = res.headers.get("content-type") || "";
    if (!ct.includes("application/json")) return { status: "unavailable" };
    const parsed = TaskStatusV1Schema.safeParse(await res.json());
    if (!parsed.success) return { status: "unavailable" };
    return {
      status: parsed.data.status,
      result: parsed.data.result,
      error: parsed.data.error,
    };
  } catch {
    return { status: "unavailable" };
  }
}

/**
 * Step-by-step Personal Expression resolution (Section 07, A08):
 * 1. Immediately persists local draft + stable requestId in IndexedDB (never loses learner text)
 * 2. Checks local catalog & Chinese alias matches first (zero network when matched)
 * 3. If AI enabled & online, calls POST /api/expressions/resolve with X-Idempotency-Key
 * 4. On timeout/offline, keeps draft intact so learner can edit manually or retry same requestId
 */
export async function resolvePersonalExpression(params: {
  database: LexiLumeDB;
  catalog: LexiLumeCatalog;
  chineseText: string;
  existingRequestId?: string;
  aiEnabled: boolean;
}): Promise<{
  mode: "local_match" | "ai_resolved" | "draft_saved";
  requestId: string;
  personalCard: PersonalCard;
  candidates?: Array<{ senseId: string; word: string; zh: string }>;
  notice?: string;
}> {
  const { database, catalog, chineseText, aiEnabled } = params;
  const trimmed = chineseText.trim();
  const requestId = params.existingRequestId || makeId("req_exp");
  const now = Date.now();
  const personalSenseId = `user:${requestId}`;

  // 1. Check existing task for idempotent retry (A08: never duplicate cards)
  const existingTask = await database.getTask(requestId);
  if (existingTask?.status === "done" && existingTask.result) {
    const parsed = ExpressionResolveResponseV1Schema.safeParse(existingTask.result);
    if (parsed.success) {
      const card = buildCardFromResolve(personalSenseId, trimmed, requestId, parsed.data, now);
      await database.putPersonalCard(card);
      return { mode: "ai_resolved", requestId, personalCard: card };
    }
  }

  // Save draft immediately so offline / crash never loses user text
  const localHits = catalog.findLocalAliasMatch(trimmed);
  const draftCard: PersonalCard = {
    senseId: personalSenseId,
    word: localHits[0]?.word ?? "",
    pos: "",
    zh: trimmed,
    enDef: "",
    exampleEn: "",
    exampleZh: trimmed,
    clozeSpans: [],
    originalPromptZh: trimmed,
    matchedSenseId: localHits[0]?.senseId,
    status: localHits.length > 0 ? "needs_choice" : "draft",
    requestId,
    createdAt: existingTask?.createdAt ?? now,
    updatedAt: now,
  };
  await database.putPersonalCard(draftCard);

  const taskRecord: AiTaskRecord = {
    requestId,
    kind: "resolve",
    targetId: personalSenseId,
    status: "queued",
    payload: { chineseText: trimmed },
    attempts: (existingTask?.attempts ?? 0) + 1,
    createdAt: existingTask?.createdAt ?? now,
    updatedAt: now,
  };
  await database.putTask(taskRecord);

  // 2. If there is a clear local alias match, return candidates immediately for zero-latency reuse
  if (localHits.length > 0 && !params.existingRequestId) {
    return {
      mode: "local_match",
      requestId,
      personalCard: draftCard,
      candidates: localHits.map((h) => ({ senseId: h.senseId, word: h.word, zh: h.zh })),
      notice: `在本地词库找到 ${localHits.length} 个相近表达，可直接复用或继续生成个人卡。`,
    };
  }

  // 3. Try Worker if AI enabled and online
  if (aiEnabled && (typeof navigator === "undefined" || navigator.onLine !== false)) {
    try {
      await database.putTask({ ...taskRecord, status: "pending", updatedAt: Date.now() });
      const res = await fetchWithTimeout("/api/expressions/resolve", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": requestId,
        },
        body: JSON.stringify({
          requestId,
          chineseText: trimmed,
          localCandidates: localHits.map((h) => ({ senseId: h.senseId, word: h.word, zh: h.zh })),
        }),
      });

      if (res.ok && (res.headers.get("content-type") || "").includes("application/json")) {
        const parsed = ExpressionResolveResponseV1Schema.safeParse(await res.json());
        if (parsed.success) {
          const resolvedCard = buildCardFromResolve(
            personalSenseId,
            trimmed,
            requestId,
            parsed.data,
            Date.now(),
          );
          await database.putPersonalCard(resolvedCard);
          await database.putTask({
            ...taskRecord,
            status: "done",
            result: parsed.data,
            updatedAt: Date.now(),
          });
          return {
            mode: "ai_resolved",
            requestId,
            personalCard: resolvedCard,
            candidates: parsed.data.ambiguousCandidates,
          };
        }
      }
      throw new Error(`服务响应状态 ${res.status}`);
    } catch (err) {
      // Check if Worker actually completed the task before network timeout
      const recovered = await pollWorkerTask(requestId);
      if (recovered.status === "done") {
        const parsed = ExpressionResolveResponseV1Schema.safeParse(recovered.result);
        if (parsed.success) {
          const resolvedCard = buildCardFromResolve(
            personalSenseId,
            trimmed,
            requestId,
            parsed.data,
            Date.now(),
          );
          await database.putPersonalCard(resolvedCard);
          await database.putTask({
            ...taskRecord,
            status: "done",
            result: parsed.data,
            updatedAt: Date.now(),
          });
          return { mode: "ai_resolved", requestId, personalCard: resolvedCard };
        }
      }
      const errMsg = err instanceof Error ? err.message : "网络或服务暂不可用";
      const failedCard: PersonalCard = {
        ...draftCard,
        lastError: errMsg,
        updatedAt: Date.now(),
      };
      await database.putPersonalCard(failedCard);
      await database.putTask({
        ...taskRecord,
        status: "failed",
        error: errMsg,
        updatedAt: Date.now(),
      });
      return {
        mode: "draft_saved",
        requestId,
        personalCard: failedCard,
        candidates: localHits.map((h) => ({ senseId: h.senseId, word: h.word, zh: h.zh })),
        notice: "已保存本地草稿。可手动填写英文例句立即成卡，或联网后点击重试。",
      };
    }
  }

  return {
    mode: "draft_saved",
    requestId,
    personalCard: draftCard,
    candidates: localHits.map((h) => ({ senseId: h.senseId, word: h.word, zh: h.zh })),
    notice: "已保存本地草稿，离线也可直接手动填写英文与例句成卡。",
  };
}

function buildCardFromResolve(
  senseId: string,
  originalPromptZh: string,
  requestId: string,
  data: ExpressionResolveResponseV1,
  now: number,
): PersonalCard {
  const audit =
    data.draft.clozeSpans.length > 0
      ? data.draft.clozeSpans
      : auditSentenceCloze(data.draft.exampleEn, data.draft.word, {
          separable: data.draft.word.includes(" "),
        }).clozeSpans;
  return {
    senseId,
    word: data.draft.word,
    pos: data.draft.pos,
    zh: data.draft.zh,
    enDef: data.draft.enDef,
    exampleEn: data.draft.exampleEn,
    exampleZh: data.draft.exampleZh,
    clozeSpans: audit,
    originalPromptZh,
    recommendedTemplate: data.draft.recommendedTemplate,
    matchedSenseId: data.matchedSenseId,
    status: "ready",
    requestId,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Generates or retrieves a cached alternative scene ("换个场景", Section 08, A16, A21).
 * Always checks local IndexedDB cache first so replay/offline costs zero inference calls.
 */
export async function generateOrReuseScene(params: {
  database: LexiLumeDB;
  senseId: string;
  word: string;
  zhDef: string;
  contextZh: string;
  aiEnabled: boolean;
  existingRequestId?: string;
}): Promise<{ scene: ScenePayloadV1; fromCache: boolean; downgraded: boolean; notice?: string }> {
  const { database, senseId, word, zhDef, contextZh, aiEnabled } = params;
  const normContext = contextZh.trim().toLowerCase().replace(/\s+/g, " ");
  const cacheKey = `v1:${senseId}:${normContext}`;

  // 1. Check local IndexedDB scene cache first (A16: zero repeat inference)
  const existingScenes = await database.getScenesBySense(senseId);
  const cached = existingScenes.find((s) => s.cacheKey === cacheKey);
  if (cached) {
    return { scene: cached.payload, fromCache: true, downgraded: false };
  }

  const requestId = params.existingRequestId || makeId("req_scene");
  const sceneId = `scene:ai:${requestId}`;
  const now = Date.now();

  const localFallbackScene = buildLocalFallbackScene({
    sceneId,
    senseId,
    word,
    zhDef,
    contextZh: contextZh.trim(),
  });

  if (aiEnabled && (typeof navigator === "undefined" || navigator.onLine !== false)) {
    const task: AiTaskRecord = {
      requestId,
      kind: "scene",
      targetId: senseId,
      status: "pending",
      payload: { senseId, word, contextZh: contextZh.trim() },
      attempts: 1,
      createdAt: now,
      updatedAt: now,
    };
    await database.putTask(task);

    try {
      const res = await fetchWithTimeout("/api/scenes", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": requestId,
        },
        body: JSON.stringify({
          requestId,
          senseId,
          word,
          zhDef,
          contextZh: contextZh.trim(),
          allowedTemplates: ["transfer", "direction", "state", "dialogue"],
        }),
      });

      if (res.ok && (res.headers.get("content-type") || "").includes("application/json")) {
        const raw = await res.json();
        const validated = validateOrDowngradeScene(raw, {
          sceneId,
          senseId,
          promptZh: contextZh.trim(),
          en: localFallbackScene.views[0].en,
          zh: localFallbackScene.views[0].zh,
          focusWord: word,
          clozeSpans: localFallbackScene.views[0].clozeSpans,
        });
        const stored: StoredScene = {
          sceneId: validated.scene.sceneId,
          senseId,
          cacheKey,
          payload: validated.scene,
          createdAt: now,
          updatedAt: Date.now(),
        };
        await database.putScene(stored);
        await database.putTask({ ...task, status: "done", result: validated.scene, updatedAt: Date.now() });
        return {
          scene: validated.scene,
          fromCache: false,
          downgraded: validated.downgraded,
          notice: validated.downgraded ? "模型返回结构已自动降级为清晰文字场景。" : undefined,
        };
      }
    } catch {
      await database.putTask({
        ...task,
        status: "failed",
        error: "离线或服务不可达，已生成本地场景模板",
        updatedAt: Date.now(),
      });
    }
  }

  // Local deterministic template builder (works completely offline so user can always switch scenes!)
  const storedLocal: StoredScene = {
    sceneId: localFallbackScene.sceneId,
    senseId,
    cacheKey,
    payload: localFallbackScene,
    createdAt: now,
    updatedAt: now,
  };
  await database.putScene(storedLocal);
  return {
    scene: localFallbackScene,
    fromCache: false,
    downgraded: false,
    notice: aiEnabled ? "当前离线或未配置 AI Worker，已按本地场景模板创建并缓存。" : "已按本地场景模板创建并缓存。",
  };
}

function buildLocalFallbackScene(params: {
  sceneId: string;
  senseId: string;
  word: string;
  zhDef: string;
  contextZh: string;
}): ScenePayloadV1 {
  const { sceneId, senseId, word, contextZh } = params;
  const ctx = contextZh || "日常换场景练习";

  // Smart transfer scene template for borrow/lend contexts like "向同事借充电器"
  if (senseId.includes("borrow") || senseId.includes("lend")) {
    const isCharger = ctx.includes("充电器") || ctx.includes("charger");
    const isUmbrella = ctx.includes("伞") || ctx.includes("umbrella");
    const item = isCharger ? "charger" : isUmbrella ? "umbrella" : "notebook";
    const itemZh = isCharger ? "充电器" : isUmbrella ? "雨伞" : "笔记本";
    const enBorrow = `I borrowed a ${item} from my coworker.`;
    const enLend = `I lent you my ${item}.`;
    return {
      schemaVersion: 1,
      sceneId,
      senseId,
      template: "transfer",
      source: "ai",
      promptZh: ctx,
      facts: {
        kind: "transfer",
        eventType: "loan",
        from: "A",
        to: "B",
        item,
        itemZh,
        actors: { A: "同事 (借出)", B: "我 (借入)" },
      },
      views: [
        {
          viewId: "receiver",
          actorKey: "B",
          labelZh: "我借入 · borrow",
          blindLabelZh: "接收者视角",
          focusSenseId: "wa:borrow:s0",
          focusWord: "borrow",
          en: enBorrow,
          zh: `我向同事借了一个${itemZh}。`,
          clozeSpans: auditSentenceCloze(enBorrow, "borrow").clozeSpans,
        },
        {
          viewId: "giver",
          actorKey: "A",
          labelZh: "同事借出 · lend",
          blindLabelZh: "交出者视角",
          focusSenseId: "wa:lend:s0",
          focusWord: "lend",
          en: enLend,
          zh: `我把${itemZh}借给你了。`,
          clozeSpans: auditSentenceCloze(enLend, "lend").clozeSpans,
        },
      ],
      defaultViewId: senseId.includes("borrow") ? "receiver" : "giver",
    };
  }

  const en = `In this situation, try using "${word}" naturally.`;
  return {
    schemaVersion: 1,
    sceneId,
    senseId,
    template: "dialogue",
    source: "ai",
    promptZh: ctx,
    facts: {
      kind: "dialogue",
      speakerA: "场景",
      speakerB: "我",
      contextZh: ctx,
    },
    views: [
      {
        viewId: "main",
        labelZh: `新场景 · ${word}`,
        blindLabelZh: "新语境提示",
        focusSenseId: senseId,
        focusWord: word,
        en,
        zh: `${ctx}（用 ${word} 表达）`,
        clozeSpans: [],
      },
    ],
    defaultViewId: "main",
  };
}

/**
 * Submits a learner's free-form sentence ("我来说一句", Section 09, A17, A18, A19):
 * - Persists attempt immediately under stable attemptId
 * - NEVER alters FSRS due date
 * - Guards against stale out-of-order responses via attemptId matching
 * - Falls back seamlessly to local deterministic semantic evaluator offline
 */
export async function submitFreeExpressionAttempt(params: {
  database: LexiLumeDB;
  senseId: string;
  targetWord: string;
  scene: ScenePayloadV1;
  userText: string;
  afterReveal: boolean;
  aiEnabled: boolean;
  existingAttemptId?: string;
}): Promise<{ attempt: AttemptRecord; feedback: FeedbackResponseV1; viaWorker: boolean }> {
  const { database, senseId, targetWord, scene, userText, afterReveal, aiEnabled } = params;
  const attemptId = params.existingAttemptId || makeId("att");
  const now = Date.now();

  const initialAttempt: AttemptRecord = {
    attemptId,
    senseId,
    sceneId: scene.sceneId,
    scenePromptZh: scene.promptZh,
    userText: userText.trim(),
    afterReveal,
    createdAt: now,
    updatedAt: now,
  };
  await database.putAttempt(initialAttempt);

  let feedback: FeedbackResponseV1 | null = null;
  let viaWorker = false;

  if (aiEnabled && (typeof navigator === "undefined" || navigator.onLine !== false)) {
    try {
      const res = await fetchWithTimeout("/api/attempts/feedback", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": attemptId,
        },
        body: JSON.stringify({
          attemptId,
          senseId,
          targetWord,
          scene,
          userText: userText.trim(),
        }),
      });
      if (res.ok && (res.headers.get("content-type") || "").includes("application/json")) {
        const parsed = FeedbackResponseV1Schema.safeParse(await res.json());
        if (parsed.success && parsed.data.attemptId === attemptId) {
          feedback = parsed.data;
          viaWorker = true;
        }
      }
    } catch {
      // Fallback to local deterministic evaluator below
    }
  }

  if (!feedback) {
    feedback = evaluateLearnerAttemptLocally({
      attemptId,
      targetSenseId: senseId,
      targetWord,
      userText: userText.trim(),
      scene,
    });
  }

  const finalAttempt: AttemptRecord = {
    ...initialAttempt,
    feedback,
    updatedAt: Date.now(),
  };
  await database.putAttempt(finalAttempt);

  return { attempt: finalAttempt, feedback, viaWorker };
}
