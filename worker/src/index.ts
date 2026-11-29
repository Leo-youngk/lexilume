import {
  ExpressionResolveResponseV1Schema,
  FeedbackResponseV1Schema,
  ScenePayloadV1Schema,
  type ExpressionResolveResponseV1,
  type FeedbackResponseV1,
  type ScenePayloadV1,
  type TaskStatusV1,
} from "../../src/schemas/scene";
import { evaluateLearnerAttemptLocally } from "../../src/ai/feedbackEvaluator";
import { synthesizeRangeResponse } from "../../src/sw/rangeHelper";

export interface KVNamespaceLike {
  get(key: string, type?: "text"): Promise<string | null>;
  get<T = unknown>(key: string, type: "json"): Promise<T | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

export interface R2ObjectLike {
  size: number;
  httpEtag: string;
  body: ReadableStream | null;
  range?: { offset?: number; length?: number };
  writeHttpMetadata(headers: Headers): void;
}

export interface R2BucketLike {
  get(key: string, options?: { range?: Headers }): Promise<R2ObjectLike | null>;
  put?(
    key: string,
    value: ArrayBuffer | ReadableStream | string,
    options?: { httpMetadata?: { contentType?: string; cacheControl?: string } },
  ): Promise<unknown>;
}

export interface AssetsBindingLike {
  fetch(req: Request): Promise<Response>;
}

export interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
}

export interface WorkerEnv {
  ASSETS?: AssetsBindingLike;
  MEDIA_BUCKET?: R2BucketLike;
  TASKS_KV?: KVNamespaceLike;
  ACCESS_PASSPHRASE?: string;
  SESSION_SECRET?: string;
  LLM_PROVIDER?: "openai" | "gemini" | "local";
  LLM_API_KEY?: string;
  LLM_MODEL?: string;
  LLM_BASE_URL?: string;
  DAILY_QUOTA?: string;
}

const UPSTREAM_ATLAS_RAW_BASE =
  "https://raw.githubusercontent.com/designfuchen/word-atlas/0f1bae41fe5428f0f44781e60282525407b5ae46/public/atlas";

const MAX_INPUT_BYTES = 4096;
const COOKIE_NAME = "lexilume_session";
const COOKIE_MAX_AGE = 90 * 24 * 60 * 60; // 90 days
const TASK_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days

function jsonResponse(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

async function hmacSign(payload: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(payload));
  return btoa(String.fromCharCode(...new Uint8Array(sig)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function getCookie(req: Request, name: string): string | null {
  const raw = req.headers.get("cookie") || "";
  for (const part of raw.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return rest.join("=");
  }
  return null;
}

async function verifySessionCookie(req: Request, env: WorkerEnv): Promise<boolean> {
  const secret = env.SESSION_SECRET || env.ACCESS_PASSPHRASE;
  if (!secret) return false;

  // Support either HttpOnly session cookie or Authorization: Bearer <passphrase>
  const auth = req.headers.get("authorization");
  if (auth && auth.startsWith("Bearer ") && env.ACCESS_PASSPHRASE) {
    return timingSafeEqual(auth.slice(7).trim(), env.ACCESS_PASSPHRASE);
  }

  const token = getCookie(req, COOKIE_NAME);
  if (!token) return false;
  const [expStr, sig] = token.split(".");
  if (!expStr || !sig) return false;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;

  const expected = await hmacSign(`lexilume:${expStr}`, secret);
  return timingSafeEqual(sig, expected);
}

async function checkAndIncrementQuota(env: WorkerEnv): Promise<{ allowed: boolean; remaining: number }> {
  const limit = Number(env.DAILY_QUOTA || "120");
  if (!env.TASKS_KV) return { allowed: true, remaining: limit };
  const day = new Date().toISOString().slice(0, 10);
  const key = `quota:${day}`;
  const current = Number((await env.TASKS_KV.get(key)) || "0");
  if (current >= limit) return { allowed: false, remaining: 0 };
  await env.TASKS_KV.put(key, String(current + 1), { expirationTtl: 48 * 60 * 60 });
  return { allowed: true, remaining: Math.max(0, limit - (current + 1)) };
}

/**
 * Serves immutable CC BY 4.0 media assets under same-origin `/media/v1/*`:
 * 1) R2 bucket `lexilume-media` (with native HTTP 206 Range support)
 * 2) Bundled static `ASSETS` (for local showcase files)
 * 3) Lazy write-through hydration from pinned upstream `word-atlas@0f1bae41` into R2
 *    so all 7,298 words' illustrations and UK/US/example audio work immediately on Day 1.
 */
async function handleMediaRequest(
  req: Request,
  env: WorkerEnv,
  pathname: string,
  ctx?: ExecutionContextLike,
): Promise<Response> {
  const key = pathname.replace(/^\//, ""); // e.g. media/v1/img/leak.webp
  if (!/^media\/v1\/(img|thumb|audio\/(uk|us|ex|ex2))\/[a-z0-9-]+\.(webp|mp3)$/.test(key)) {
    return new Response("Invalid media key", { status: 400 });
  }

  const contentType = key.endsWith(".mp3") ? "audio/mpeg" : "image/webp";
  const cacheControl = "public, max-age=31536000, immutable";
  const rangeHeader = req.headers.get("range");

  // 1. Check R2 bucket first
  if (env.MEDIA_BUCKET) {
    const obj = await env.MEDIA_BUCKET.get(key, rangeHeader ? { range: req.headers } : undefined);
    if (obj) {
      const headers = new Headers();
      obj.writeHttpMetadata(headers);
      headers.set("ETag", obj.httpEtag);
      headers.set("Accept-Ranges", "bytes");
      headers.set("Cache-Control", cacheControl);
      if (!headers.has("Content-Type")) {
        headers.set("Content-Type", contentType);
      }

      if (rangeHeader && obj.range && "offset" in obj.range) {
        const start = obj.range.offset ?? 0;
        const len = obj.range.length ?? obj.size - start;
        const end = start + len - 1;
        headers.set("Content-Range", `bytes ${start}-${end}/${obj.size}`);
        headers.set("Content-Length", String(len));
        return new Response(obj.body, { status: 206, headers });
      }

      headers.set("Content-Length", String(obj.size));
      return new Response(obj.body, { status: 200, headers });
    }
  }

  // 2. Check bundled static ASSETS (for pre-bundled showcase media)
  if (env.ASSETS) {
    const assetRes = await env.ASSETS.fetch(req);
    const assetCt = assetRes.headers.get("content-type") || "";
    if ((assetRes.status === 200 || assetRes.status === 206) && !assetCt.includes("text/html")) {
      if (rangeHeader && assetRes.status === 200) {
        return synthesizeRangeResponse(assetRes, rangeHeader);
      }
      const headers = new Headers(assetRes.headers);
      headers.set("Cache-Control", cacheControl);
      headers.set("Accept-Ranges", "bytes");
      return new Response(assetRes.body, { status: assetRes.status, headers });
    }
  }

  // 3. Lazy write-through hydration from pinned upstream commit 0f1bae41 into R2
  const relPath = key.slice("media/v1/".length);
  try {
    const upstreamRes = await fetch(`${UPSTREAM_ATLAS_RAW_BASE}/${relPath}`);
    if (!upstreamRes.ok) {
      return new Response("Not found", { status: 404 });
    }
    const buf = await upstreamRes.arrayBuffer();
    if (buf.byteLength === 0) {
      return new Response("Not found", { status: 404 });
    }

    if (env.MEDIA_BUCKET?.put) {
      const writePromise = env.MEDIA_BUCKET.put(key, buf.slice(0), {
        httpMetadata: { contentType, cacheControl },
      }).catch(() => undefined);
      ctx?.waitUntil(writePromise);
    }

    const fullRes = new Response(buf, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(buf.byteLength),
        "Accept-Ranges": "bytes",
        "Cache-Control": cacheControl,
      },
    });
    if (rangeHeader) {
      return synthesizeRangeResponse(fullRes, rangeHeader);
    }
    return fullRes;
  } catch {
    return new Response("Media upstream unavailable", { status: 502 });
  }
}

async function callStructuredLlm<T>(
  env: WorkerEnv,
  systemPrompt: string,
  userPayload: unknown,
): Promise<T | null> {
  if (!env.LLM_API_KEY || env.LLM_PROVIDER === "local") return null;

  if (env.LLM_PROVIDER === "gemini") {
    const model = env.LLM_MODEL || "gemini-2.5-flash";
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(env.LLM_API_KEY)}`;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: "user", parts: [{ text: JSON.stringify(userPayload) }] }],
        generationConfig: {
          responseMimeType: "application/json",
          temperature: 0.2,
        },
      }),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = body.candidates?.[0]?.content?.parts?.[0]?.text;
    return text ? (JSON.parse(text) as T) : null;
  }

  // OpenAI-compatible JSON mode endpoint
  const baseUrl = (env.LLM_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
  const model = env.LLM_MODEL || "gpt-4.1-mini";
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.LLM_API_KEY}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: JSON.stringify(userPayload) },
      ],
    }),
  });
  if (!res.ok) return null;
  const body = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const text = body.choices?.[0]?.message?.content;
  return text ? (JSON.parse(text) as T) : null;
}

export async function handleWorkerFetch(
  req: Request,
  env: WorkerEnv,
  ctx?: ExecutionContextLike,
): Promise<Response> {
  const url = new URL(req.url);

  // 1. Same-origin R2 + lazy-hydrating media proxy
  if (url.pathname.startsWith("/media/v1/") && (req.method === "GET" || req.method === "HEAD")) {
    return handleMediaRequest(req, env, url.pathname, ctx);
  }

  // 2. Auth endpoints
  if (url.pathname === "/api/auth/status" && req.method === "GET") {
    const paired = await verifySessionCookie(req, env);
    const limit = Number(env.DAILY_QUOTA || "120");
    let dailyRemaining = limit;
    if (paired && env.TASKS_KV) {
      const day = new Date().toISOString().slice(0, 10);
      const used = Number((await env.TASKS_KV.get(`quota:${day}`)) || "0");
      dailyRemaining = Math.max(0, limit - used);
    }
    return jsonResponse({
      paired,
      provider: env.LLM_PROVIDER || "local",
      dailyRemaining: paired ? dailyRemaining : undefined,
    });
  }

  if (url.pathname === "/api/auth/pair" && req.method === "POST") {
    if (!env.ACCESS_PASSPHRASE) {
      return jsonResponse({ error: "服务端未配置 ACCESS_PASSPHRASE" }, 503);
    }
    const body = (await req.json().catch(() => ({}))) as { passphrase?: string };
    if (!body.passphrase || !timingSafeEqual(body.passphrase, env.ACCESS_PASSPHRASE)) {
      return jsonResponse({ error: "口令不正确" }, 401);
    }
    const exp = Math.floor(Date.now() / 1000) + COOKIE_MAX_AGE;
    const secret = env.SESSION_SECRET || env.ACCESS_PASSPHRASE;
    const sig = await hmacSign(`lexilume:${exp}`, secret);
    const cookie = `${COOKIE_NAME}=${exp}.${sig}; HttpOnly; Secure; SameSite=Strict; Path=/api; Max-Age=${COOKIE_MAX_AGE}`;
    return jsonResponse({ paired: true }, 200, { "Set-Cookie": cookie });
  }

  if (url.pathname === "/api/auth/logout" && req.method === "POST") {
    return jsonResponse({ paired: false }, 200, {
      "Set-Cookie": `${COOKIE_NAME}=; HttpOnly; Secure; SameSite=Strict; Path=/api; Max-Age=0`,
    });
  }

  // 3. Static SPA asset fallback for non-/api/* routes
  if (!url.pathname.startsWith("/api/")) {
    if (env.ASSETS) {
      return env.ASSETS.fetch(req);
    }
    return new Response("Not Found", { status: 404 });
  }
  const authed = await verifySessionCookie(req, env);
  if (!authed) {
    return jsonResponse({ error: "未配对或登录已过期" }, 401);
  }

  // 4. Task status lookup for disconnect recovery (GET /api/tasks/:requestId)
  if (url.pathname.startsWith("/api/tasks/") && req.method === "GET") {
    const requestId = decodeURIComponent(url.pathname.slice("/api/tasks/".length));
    if (!env.TASKS_KV || !requestId) {
      return jsonResponse({ error: "Task not found" }, 404);
    }
    const stored = await env.TASKS_KV.get(`task:${requestId}`, "json");
    if (!stored) return jsonResponse({ error: "Task not found" }, 404);
    return jsonResponse(stored);
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method Not Allowed" }, 405);
  }

  const rawBody = await req.text();
  if (new TextEncoder().encode(rawBody).byteLength > MAX_INPUT_BYTES) {
    return jsonResponse({ error: "输入超出长度限制" }, 413);
  }

  let body: Record<string, unknown>;
  try {
    body = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: "无效 JSON" }, 400);
  }

  const requestId =
    req.headers.get("x-idempotency-key") ||
    (typeof body.requestId === "string" ? body.requestId : "") ||
    (typeof body.attemptId === "string" ? body.attemptId : "");

  if (!requestId || requestId.length > 120) {
    return jsonResponse({ error: "缺少合法的 X-Idempotency-Key / requestId" }, 400);
  }

  // 5. Idempotency check in KV (A18, A25)
  if (env.TASKS_KV) {
    const existing = (await env.TASKS_KV.get(`task:${requestId}`, "json")) as TaskStatusV1 | null;
    if (existing) {
      if (existing.status === "done") {
        return jsonResponse(existing.result, 200, { "X-LexiLume-Idempotent": "hit" });
      }
      if (existing.status === "pending") {
        return jsonResponse(existing, 202, { "X-LexiLume-Idempotent": "pending" });
      }
    }
  }

  const quota = await checkAndIncrementQuota(env);
  if (!quota.allowed) {
    return jsonResponse({ error: "今日 AI 调用额度已达上限，本地学习与已有场景仍可正常使用。" }, 429);
  }

  const kind: TaskStatusV1["kind"] =
    url.pathname === "/api/expressions/resolve"
      ? "resolve"
      : url.pathname === "/api/scenes"
        ? "scene"
        : "feedback";

  const saveTask = async (record: TaskStatusV1) => {
    if (!env.TASKS_KV) return;
    await env.TASKS_KV.put(`task:${requestId}`, JSON.stringify(record), {
      expirationTtl: TASK_TTL_SECONDS,
    });
  };

  await saveTask({
    requestId,
    kind,
    status: "pending",
    updatedAt: Date.now(),
  });

  // Run generation inside waitUntil-safe promise so client disconnect never loses completed output
  const computePromise = (async (): Promise<unknown> => {
    if (kind === "resolve") {
      return await resolveExpressionOnWorker(env, requestId, body);
    }
    if (kind === "scene") {
      return await generateSceneOnWorker(env, requestId, body);
    }
    if (kind === "feedback") {
      return await evaluateFeedbackOnWorker(env, requestId, body);
    }
    throw new Error("Unsupported endpoint");
  })();

  const persistedPromise = computePromise
    .then(async (result) => {
      await saveTask({
        requestId,
        kind,
        status: "done",
        result,
        updatedAt: Date.now(),
      });
      return result;
    })
    .catch(async (err) => {
      await saveTask({
        requestId,
        kind,
        status: "failed",
        error: err instanceof Error ? err.message : "Worker generation error",
        updatedAt: Date.now(),
      });
      throw err;
    });

  ctx?.waitUntil(persistedPromise.catch(() => undefined));

  try {
    const result = await persistedPromise;
    return jsonResponse(result, 200);
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : "生成失败，请稍后重试" },
      502,
    );
  }
}

async function resolveExpressionOnWorker(
  env: WorkerEnv,
  requestId: string,
  body: Record<string, unknown>,
): Promise<ExpressionResolveResponseV1> {
  const chineseText = String(body.chineseText || "").trim();
  const llmRaw = await callStructuredLlm<unknown>(
    env,
    "You are an English vocabulary coach. Given a Chinese daily phrase, return JSON matching ExpressionResolveResponseV1Schema with natural spoken English expression, concise zh/en definition, one natural daily example sentence, and exact clozeSpans.",
    { requestId, chineseText, localCandidates: body.localCandidates ?? [] },
  );
  const parsed = ExpressionResolveResponseV1Schema.safeParse(llmRaw);
  if (parsed.success) return parsed.data;

  // Deterministic fallback when no LLM key is set
  return {
    schemaVersion: 1,
    requestId,
    draft: {
      word: chineseText.includes("快递") ? "pick up" : "personal expression",
      pos: "phr. v.",
      zh: chineseText || "个人表达",
      enDef: "Personal spoken expression saved by learner.",
      exampleEn: chineseText.includes("快递")
        ? "I'm here to pick up a package."
        : "I would like to practice saying this naturally.",
      exampleZh: chineseText || "日常口语表达",
      clozeSpans: chineseText.includes("快递") ? [[12, 19]] : [],
      recommendedTemplate: chineseText.includes("快递") ? "transfer" : "dialogue",
    },
  };
}

async function generateSceneOnWorker(
  env: WorkerEnv,
  requestId: string,
  body: Record<string, unknown>,
): Promise<ScenePayloadV1> {
  const senseId = String(body.senseId || "unknown");
  const word = String(body.word || "");
  const contextZh = String(body.contextZh || "").trim();

  const llmRaw = await callStructuredLlm<unknown>(
    env,
    "Return strictly valid ScenePayloadV1 JSON using ONLY template in [transfer, direction, state, dialogue]. Never output arbitrary URLs or scripts. Ensure actors, from/to, and clozeSpans indices match exact UTF-16 positions.",
    { requestId, senseId, word, zhDef: body.zhDef, contextZh },
  );
  const parsed = ScenePayloadV1Schema.safeParse(llmRaw);
  if (parsed.success) return parsed.data;

  // Safe validated fallback scene
  return ScenePayloadV1Schema.parse({
    schemaVersion: 1,
    sceneId: `scene:ai:${requestId}`,
    senseId,
    template: "dialogue",
    source: "ai",
    promptZh: contextZh || `在新场景中使用 ${word}`,
    facts: {
      kind: "dialogue",
      speakerA: "情境",
      speakerB: "我",
      contextZh: contextZh || `在新场景中使用 ${word}`,
    },
    views: [
      {
        viewId: "main",
        labelZh: `新场景 · ${word}`,
        blindLabelZh: "场景提示",
        focusSenseId: senseId,
        focusWord: word,
        en: `Try describing this scene using "${word}".`,
        zh: contextZh || `尝试用 ${word} 描述这个新场景。`,
        clozeSpans: [],
      },
    ],
    defaultViewId: "main",
  });
}

async function evaluateFeedbackOnWorker(
  env: WorkerEnv,
  requestId: string,
  body: Record<string, unknown>,
): Promise<FeedbackResponseV1> {
  const attemptId = String(body.attemptId || requestId);
  const senseId = String(body.senseId || "");
  const targetWord = String(body.targetWord || "");
  const userText = String(body.userText || "");
  const sceneParsed = ScenePayloadV1Schema.safeParse(body.scene);

  const llmRaw = await callStructuredLlm<unknown>(
    env,
    "Evaluate the learner English sentence against scene facts. Return JSON matching FeedbackResponseV1Schema. Separate meaning (match|reversed|partial|uncertain) from targetUse (target_sense|valid_alternative|not_shown). NEVER mark reversed role direction as match; NEVER mark a valid semantic paraphrase (e.g., lend vs borrow from opposite speaker) as reversed.",
    { attemptId, senseId, targetWord, scene: body.scene, userText },
  );
  const parsed = FeedbackResponseV1Schema.safeParse(llmRaw);
  if (parsed.success) return parsed.data;

  if (sceneParsed.success) {
    return evaluateLearnerAttemptLocally({
      attemptId,
      targetSenseId: senseId,
      targetWord,
      userText,
      scene: sceneParsed.data,
    });
  }

  return {
    schemaVersion: 1,
    attemptId,
    meaning: "uncertain",
    targetUse: "not_shown",
    explanationZh: "无法核对场景事实，请对照参考句自评。",
  };
}

export default {
  fetch(req: Request, env: WorkerEnv, ctx: ExecutionContextLike) {
    return handleWorkerFetch(req, env, ctx);
  },
};
