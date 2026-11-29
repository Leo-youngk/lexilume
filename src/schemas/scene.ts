import { z } from "zod";

/** Whitelist of safe local media asset IDs that AI-generated scenes may reference. */
export const ALLOWED_ASSET_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export const ClozeSpanSchema = z.tuple([
  z.number().int().nonnegative(),
  z.number().int().positive(),
]).refine(([start, end]) => end > start, {
  message: "Cloze span end must be greater than start",
});

export const HotspotSchema = z.object({
  viewId: z.string().min(1),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  w: z.number().gt(0).max(1),
  h: z.number().gt(0).max(1),
  a11yLabelZh: z.string().min(1).max(80),
});

export const SceneViewSchema = z.object({
  viewId: z.string().min(1).max(40),
  actorKey: z.string().min(1).max(20).optional(),
  labelZh: z.string().min(1).max(40),
  blindLabelZh: z.string().min(1).max(40),
  focusSenseId: z.string().min(1).max(80).optional(),
  focusWord: z.string().min(1).max(64).optional(),
  en: z.string().min(1).max(280),
  zh: z.string().min(1).max(280),
  clozeSpans: z.array(ClozeSpanSchema).default([]),
  audioUrl: z.string().regex(/^\/media\/v1\/[a-z0-9/_.-]+\.mp3$/).optional(),
});

export const TransferFactsSchema = z.object({
  kind: z.literal("transfer"),
  eventType: z.enum(["loan", "trade", "handover", "give"]),
  from: z.string().min(1).max(20),
  to: z.string().min(1).max(20),
  item: z.string().min(1).max(40),
  itemZh: z.string().min(1).max(40).optional(),
  actors: z.record(z.string().min(1).max(20), z.string().min(1).max(40)),
});

export const DirectionFactsSchema = z.object({
  kind: z.literal("direction"),
  mover: z.string().min(1).max(40),
  landmark: z.string().min(1).max(40),
  boundary: z.string().min(1).max(40),
  modes: z
    .array(
      z.object({
        viewId: z.string().min(1).max(40),
        pathType: z.enum(["toward", "past", "into"]),
      }),
    )
    .min(1)
    .max(3),
});

export const StateFactsSchema = z.object({
  kind: z.literal("state"),
  variant: z.enum(["container", "tray", "moisture", "trend"]).default("container"),
  entity: z.string().min(1).max(40),
  actionZh: z.string().min(1).max(80),
  beforeLabelZh: z.string().min(1).max(40),
  afterLabelZh: z.string().min(1).max(40),
  levelBefore: z.number().min(0).max(100),
  levelAfter: z.number().min(0).max(100),
});

export const DialogueFactsSchema = z.object({
  kind: z.literal("dialogue"),
  speakerA: z.string().min(1).max(40),
  speakerB: z.string().min(1).max(40),
  contextZh: z.string().min(1).max(160),
});

export const SceneFactsSchema = z.discriminatedUnion("kind", [
  TransferFactsSchema,
  DirectionFactsSchema,
  StateFactsSchema,
  DialogueFactsSchema,
]);

export const ScenePayloadV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    sceneId: z.string().min(1).max(120),
    senseId: z.string().min(1).max(100),
    template: z.enum(["transfer", "direction", "state", "dialogue"]),
    source: z.enum(["curated", "atlas", "ai", "manual"]),
    promptZh: z.string().min(1).max(240),
    assetRef: z
      .object({
        imageId: z.string().regex(ALLOWED_ASSET_ID_RE),
        version: z.string().min(1).max(32),
        hotspots: z.array(HotspotSchema).optional(),
      })
      .optional(),
    facts: SceneFactsSchema,
    views: z.array(SceneViewSchema).min(1).max(4),
    defaultViewId: z.string().min(1).max(40),
  })
  .superRefine((scene, ctx) => {
    if (scene.template !== scene.facts.kind) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Template "${scene.template}" does not match facts.kind "${scene.facts.kind}"`,
      });
    }
    if (scene.facts.kind === "transfer") {
      const { from, to, actors } = scene.facts;
      if (!(from in actors) || !(to in actors) || from === to) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Transfer facts must reference two distinct existing actors (from="${from}", to="${to}")`,
        });
      }
    }
    const viewIds = new Set(scene.views.map((v) => v.viewId));
    if (!viewIds.has(scene.defaultViewId)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `defaultViewId "${scene.defaultViewId}" missing from views`,
      });
    }
    for (const v of scene.views) {
      for (const [start, end] of v.clozeSpans) {
        if (end > v.en.length) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `clozeSpan [${start}, ${end}] out of bounds for "${v.en}"`,
          });
        }
      }
      if (scene.facts.kind === "transfer" && v.actorKey && !(v.actorKey in scene.facts.actors)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `view "${v.viewId}" references nonexistent actor "${v.actorKey}"`,
        });
      }
    }
    if (scene.facts.kind === "direction") {
      for (const mode of scene.facts.modes) {
        if (!viewIds.has(mode.viewId)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `direction mode references nonexistent viewId "${mode.viewId}"`,
          });
        }
      }
    }
  });

export type ScenePayloadV1 = z.infer<typeof ScenePayloadV1Schema>;
export type SceneView = z.infer<typeof SceneViewSchema>;
export type SceneTemplateKind = ScenePayloadV1["template"];

export const FeedbackResponseV1Schema = z.object({
  schemaVersion: z.literal(1),
  attemptId: z.string().min(1).max(120),
  meaning: z.enum(["match", "reversed", "partial", "uncertain"]),
  targetUse: z.enum(["target_sense", "valid_alternative", "not_shown"]),
  errorType: z
    .enum(["reversed_direction", "wrong_preposition", "underspecified", "tense_or_form", "other"])
    .optional(),
  quotedSpan: z.string().max(120).optional(),
  explanationZh: z.string().min(1).max(240),
  suggestedEn: z.string().max(240).optional(),
  learnerDirection: z
    .object({
      from: z.string().min(1).max(20),
      to: z.string().min(1).max(20),
    })
    .optional(),
});

export type FeedbackResponseV1 = z.infer<typeof FeedbackResponseV1Schema>;

export const ExpressionResolveResponseV1Schema = z.object({
  schemaVersion: z.literal(1),
  requestId: z.string().min(1).max(120),
  matchedSenseId: z.string().min(1).max(100).optional(),
  ambiguousCandidates: z
    .array(
      z.object({
        senseId: z.string().min(1),
        word: z.string().min(1),
        zh: z.string().min(1),
      }),
    )
    .max(4)
    .optional(),
  draft: z.object({
    word: z.string().min(1).max(80),
    pos: z.string().max(24).default("phr."),
    zh: z.string().min(1).max(160),
    enDef: z.string().max(220).default(""),
    exampleEn: z.string().min(1).max(260),
    exampleZh: z.string().min(1).max(260),
    clozeSpans: z.array(ClozeSpanSchema).default([]),
    recommendedTemplate: z.enum(["transfer", "direction", "state", "dialogue"]).optional(),
  }),
});

export type ExpressionResolveResponseV1 = z.infer<typeof ExpressionResolveResponseV1Schema>;

export const TaskStatusV1Schema = z.object({
  requestId: z.string().min(1),
  kind: z.enum(["resolve", "scene", "feedback"]),
  status: z.enum(["pending", "done", "failed"]),
  result: z.unknown().optional(),
  error: z.string().optional(),
  updatedAt: z.number(),
});

export type TaskStatusV1 = z.infer<typeof TaskStatusV1Schema>;

/**
 * Safely validates untrusted AI/external scene payloads.
 * If validation fails (bad template, missing actor, non-whitelisted asset, etc.),
 * degrades cleanly into a readable text/dialogue scene so the UI never breaks (A21).
 */
export function validateOrDowngradeScene(
  raw: unknown,
  fallback: {
    sceneId: string;
    senseId: string;
    promptZh: string;
    en: string;
    zh: string;
    focusWord?: string;
    clozeSpans?: [number, number][];
  },
): { scene: ScenePayloadV1; downgraded: boolean; reason?: string } {
  const parsed = ScenePayloadV1Schema.safeParse(raw);
  if (parsed.success) {
    return { scene: parsed.data, downgraded: false };
  }
  // Try salvaging readable text if raw object contains usable sentence fields
  const rawObj = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const rawViews = Array.isArray(rawObj.views) ? rawObj.views : [];
  const firstView =
    typeof rawViews[0] === "object" && rawViews[0] !== null
      ? (rawViews[0] as Record<string, unknown>)
      : {};
  const salvagedEn =
    typeof firstView.en === "string" && firstView.en.trim().length > 0 && firstView.en.length <= 280
      ? firstView.en.trim()
      : fallback.en;
  const salvagedZh =
    typeof firstView.zh === "string" && firstView.zh.trim().length > 0 && firstView.zh.length <= 280
      ? firstView.zh.trim()
      : fallback.zh;
  const salvagedPrompt =
    typeof rawObj.promptZh === "string" && rawObj.promptZh.trim().length > 0 && rawObj.promptZh.length <= 240
      ? rawObj.promptZh.trim()
      : fallback.promptZh;

  const safeScene: ScenePayloadV1 = {
    schemaVersion: 1,
    sceneId: fallback.sceneId,
    senseId: fallback.senseId,
    template: "dialogue",
    source: "ai",
    promptZh: salvagedPrompt,
    facts: {
      kind: "dialogue",
      speakerA: "语境",
      speakerB: "参考",
      contextZh: salvagedPrompt,
    },
    views: [
      {
        viewId: "main",
        labelZh: "参考表达",
        blindLabelZh: "场景提示",
        focusSenseId: fallback.senseId,
        focusWord: fallback.focusWord,
        en: salvagedEn,
        zh: salvagedZh,
        clozeSpans: salvagedEn === fallback.en ? (fallback.clozeSpans ?? []) : [],
      },
    ],
    defaultViewId: "main",
  };
  return {
    scene: safeScene,
    downgraded: true,
    reason: parsed.error.issues.map((i) => i.message).join("; "),
  };
}
