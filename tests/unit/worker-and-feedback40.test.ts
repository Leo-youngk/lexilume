import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { evaluateLearnerAttemptLocally } from "../../src/ai/feedbackEvaluator";
import type { ScenePayloadV1 } from "../../src/schemas/scene";
import { handleWorkerFetch, type KVNamespaceLike, type WorkerEnv } from "../../worker/src/index";

const ROOT = path.resolve(import.meta.dirname, "../..");

interface FeedbackFixture {
  id: string;
  category: string;
  sceneId: string;
  targetSenseId: string;
  targetWord: string;
  userText: string;
  expectMeaning: "match" | "reversed" | "partial" | "uncertain";
  expectTargetUse: "target_sense" | "valid_alternative" | "not_shown";
  expectErrorType?: string;
}

class MemoryKV {
  private map = new Map<string, string>();
  async get(key: string, type?: "text" | "json"): Promise<unknown> {
    const v = this.map.get(key) ?? null;
    if (v === null) return null;
    return type === "json" ? JSON.parse(v) : v;
  }
  async put(key: string, value: string): Promise<void> {
    this.map.set(key, value);
  }
}

describe("40-case Semantic Feedback Regression Gate (Section 14, A17) & Worker API (A18/A25)", () => {
  const scenes = JSON.parse(
    fs.readFileSync(path.join(ROOT, "data/seeds/scenes-20.json"), "utf8"),
  ) as ScenePayloadV1[];
  const sceneMap = new Map(scenes.map((s) => [s.sceneId, s]));
  const fixtures = JSON.parse(
    fs.readFileSync(path.join(ROOT, "tests/fixtures/feedback-40.json"), "utf8"),
  ) as FeedbackFixture[];

  it("contains exactly 40 annotated regression samples and passes 100% with zero blocking errors", () => {
    expect(fixtures).toHaveLength(40);

    let reversedMarkedCorrect = 0;
    let validParaphraseMarkedWrong = 0;

    for (const fx of fixtures) {
      const scene = sceneMap.get(fx.sceneId);
      expect(scene, `Missing scene ${fx.sceneId} for ${fx.id}`).toBeDefined();

      const out = evaluateLearnerAttemptLocally({
        attemptId: `att_${fx.id}`,
        targetSenseId: fx.targetSenseId,
        targetWord: fx.targetWord,
        userText: fx.userText,
        scene: scene!,
      });

      if (fx.category === "reversed_direction" && out.meaning === "match") {
        reversedMarkedCorrect++;
      }
      if (fx.category === "valid_paraphrase" && out.meaning !== "match") {
        validParaphraseMarkedWrong++;
      }

      expect(out.meaning, `[${fx.id}] meaning mismatch for "${fx.userText}"`).toBe(fx.expectMeaning);
      expect(out.targetUse, `[${fx.id}] targetUse mismatch for "${fx.userText}"`).toBe(
        fx.expectTargetUse,
      );
      if (fx.expectErrorType) {
        expect(out.errorType, `[${fx.id}] errorType mismatch`).toBe(fx.expectErrorType);
      }
    }

    // Release blocking gate from Section 14
    expect(reversedMarkedCorrect).toBe(0);
    expect(validParaphraseMarkedWrong).toBe(0);
  });

  it("enforces Worker auth (401 -> pair -> 200), X-Idempotency-Key dedup, GET /api/tasks recovery & quota (A18/A25)", async () => {
    const kv = new MemoryKV();
    const env: WorkerEnv = {
      TASKS_KV: kv as unknown as KVNamespaceLike,
      ACCESS_PASSPHRASE: "secret-lexilume-pass",
      SESSION_SECRET: "hmac-signing-key",
      LLM_PROVIDER: "local",
      DAILY_QUOTA: "2",
    };

    // 1. Unauthenticated request blocked with 401
    const unauth = await handleWorkerFetch(
      new Request("https://lexilume.app/api/scenes", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Idempotency-Key": "k1" },
        body: JSON.stringify({ senseId: "wa:borrow:s0", word: "borrow", contextZh: "借充电器" }),
      }),
      env,
    );
    expect(unauth.status).toBe(401);

    // 2. Pair via passphrase -> receives HttpOnly Secure SameSite=Strict cookie
    const pairRes = await handleWorkerFetch(
      new Request("https://lexilume.app/api/auth/pair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passphrase: "secret-lexilume-pass" }),
      }),
      env,
    );
    expect(pairRes.status).toBe(200);
    const setCookie = pairRes.headers.get("set-cookie") || "";
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Strict");
    const cookieHeader = setCookie.split(";")[0];

    // 3. Submit feedback with X-Idempotency-Key
    const chargerScene = sceneMap.get("scene:transfer:charger-loan")!;
    const reqInit = {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookieHeader,
        "X-Idempotency-Key": "att_idem_99",
      },
      body: JSON.stringify({
        attemptId: "att_idem_99",
        senseId: "wa:borrow:s0",
        targetWord: "borrow",
        scene: chargerScene,
        userText: "I lent my coworker a charger.",
      }),
    };

    const first = await handleWorkerFetch(new Request("https://lexilume.app/api/attempts/feedback", reqInit), env);
    expect(first.status).toBe(200);
    const firstJson = (await first.json()) as { meaning: string; errorType: string };
    expect(firstJson.meaning).toBe("reversed");
    expect(firstJson.errorType).toBe("reversed_direction");

    // 4. Duplicate request with same X-Idempotency-Key returns cached response without consuming quota!
    const dup = await handleWorkerFetch(new Request("https://lexilume.app/api/attempts/feedback", reqInit), env);
    expect(dup.status).toBe(200);
    expect(dup.headers.get("x-lexilume-idempotent")).toBe("hit");

    // 5. Disconnect recovery via GET /api/tasks/:requestId
    const taskRes = await handleWorkerFetch(
      new Request("https://lexilume.app/api/tasks/att_idem_99", {
        method: "GET",
        headers: { Cookie: cookieHeader },
      }),
      env,
    );
    expect(taskRes.status).toBe(200);
    const taskJson = (await taskRes.json()) as { status: string };
    expect(taskJson.status).toBe("done");

    // 6. Quota enforcement (limit=2: 1st used by att_idem_99, 2nd by req_2, 3rd gets 429)
    const second = await handleWorkerFetch(
      new Request("https://lexilume.app/api/scenes", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookieHeader, "X-Idempotency-Key": "req_2" },
        body: JSON.stringify({ senseId: "wa:borrow:s0", word: "borrow", contextZh: "借雨伞" }),
      }),
      env,
    );
    expect(second.status).toBe(200);

    const third = await handleWorkerFetch(
      new Request("https://lexilume.app/api/scenes", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookieHeader, "X-Idempotency-Key": "req_3" },
        body: JSON.stringify({ senseId: "wa:borrow:s0", word: "borrow", contextZh: "借笔" }),
      }),
      env,
    );
    expect(third.status).toBe(429);
  });
});
