import { z } from "zod";
import type {
  ActionRecord,
  AttemptRecord,
  CardProgress,
  PersonalCard,
  SessionState,
  StoredScene,
  UserPrefs,
} from "../data/types";
import { DEFAULT_PREFS } from "../data/types";
import type { LexiLumeDB } from "./db";

export const BACKUP_SCHEMA_VERSION = 2;

const BackupBodySchema = z.object({
  app: z.literal("lexilume"),
  schemaVersion: z.number().int().min(1).max(BACKUP_SCHEMA_VERSION),
  appVersion: z.string(),
  exportedAt: z.string(),
  excludedAttemptTexts: z.boolean().default(false),
  data: z.object({
    cards: z.array(z.any()),
    sessions: z.array(z.any()),
    actions: z.array(z.any()),
    personalCards: z.array(z.any()),
    scenes: z.array(z.any()),
    attempts: z.array(z.any()),
    prefs: z.record(z.any()),
  }),
});

export interface LexiLumeBackupFile {
  app: "lexilume";
  schemaVersion: number;
  appVersion: string;
  exportedAt: string;
  excludedAttemptTexts: boolean;
  checksum: string;
  data: {
    cards: CardProgress[];
    sessions: SessionState[];
    actions: ActionRecord[];
    personalCards: PersonalCard[];
    scenes: StoredScene[];
    attempts: AttemptRecord[];
    prefs: UserPrefs;
  };
}

export interface BackupMergePreview {
  valid: boolean;
  error?: string;
  checksumMatched?: boolean;
  excludedAttemptTexts?: boolean;
  exportedAt?: string;
  counts?: {
    cardsAdded: number;
    cardsUpdated: number;
    personalAdded: number;
    scenesAdded: number;
    actionsAdded: number;
    attemptsAdded: number;
  };
  parsed?: LexiLumeBackupFile;
}

async function computeChecksum(input: string): Promise<string> {
  if (typeof crypto !== "undefined" && crypto.subtle) {
    const bytes = new TextEncoder().encode(input);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(digest)]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  // Deterministic FNV-1a fallback for non-secure test contexts
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h = Math.imul(h ^ input.charCodeAt(i), 16777619);
  }
  return `fnv_${(h >>> 0).toString(16)}`;
}

/**
 * Exports a versioned JSON backup with integrity checksum.
 * Supports privacy mode (`excludeAttemptTexts: true`), scrubbing learner free-form text
 * and marking those attempts ineligible for error-driven re-drilling upon restore.
 */
export async function exportLexiLumeBackup(
  database: LexiLumeDB,
  opts?: { excludeAttemptTexts?: boolean },
): Promise<{ json: string; backup: LexiLumeBackupFile }> {
  const excludeTexts = !!opts?.excludeAttemptTexts;
  const [cardsMap, sessions, actions, personalCards, scenes, rawAttempts, prefs] = await Promise.all([
    database.getAllCards(),
    database.getAllSessions(),
    database.getAllActions(),
    database.getAllPersonalCards(),
    database.getAllScenes(),
    database.getAllAttempts(),
    database.getPrefs(),
  ]);

  const attempts: AttemptRecord[] = excludeTexts
    ? rawAttempts.map((a) => ({
        ...a,
        userText: "",
        feedback: a.feedback
          ? { ...a.feedback, quotedSpan: undefined, errorType: undefined }
          : undefined,
      }))
    : rawAttempts;

  const cards: CardProgress[] = [...cardsMap.values()].map((c) =>
    excludeTexts ? { ...c, activeErrorTag: undefined } : c,
  );

  const body = {
    app: "lexilume" as const,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    appVersion: "2.1.0",
    exportedAt: new Date().toISOString(),
    excludedAttemptTexts: excludeTexts,
    data: {
      cards,
      sessions,
      actions,
      personalCards,
      scenes,
      attempts,
      prefs,
    },
  };

  const checksum = await computeChecksum(JSON.stringify(body.data));
  const backup: LexiLumeBackupFile = { ...body, checksum };
  await database.savePrefs({ lastBackupAt: Date.now(), personalCardsSinceBackup: 0 });
  return { json: JSON.stringify(backup, null, 2), backup };
}

/**
 * Validates a backup JSON string and computes a dry-run merge summary before modifying IndexedDB.
 */
export async function previewLexiLumeBackup(
  database: LexiLumeDB,
  rawJson: string,
): Promise<BackupMergePreview> {
  let raw: unknown;
  try {
    raw = JSON.parse(rawJson);
  } catch {
    return { valid: false, error: "文件不是有效的 JSON 格式。" };
  }

  const parsedBody = BackupBodySchema.safeParse(raw);
  if (!parsedBody.success) {
    return { valid: false, error: "这不是有效的 LexiLume 备份文件（版本号或结构不匹配）。" };
  }

  const obj = raw as LexiLumeBackupFile;
  const expectedChecksum = await computeChecksum(JSON.stringify(obj.data));
  const checksumMatched = !obj.checksum || obj.checksum === expectedChecksum;
  if (!checksumMatched) {
    return { valid: false, error: "备份校验和不匹配，文件可能已损坏。" };
  }

  const [curCards, curPersonal, curScenes, curActions, curAttempts] = await Promise.all([
    database.getAllCards(),
    database.getAllPersonalCards(),
    database.getAllScenes(),
    database.getAllActions(),
    database.getAllAttempts(),
  ]);

  let cardsAdded = 0;
  let cardsUpdated = 0;
  for (const c of obj.data.cards) {
    const existing = curCards.get(c.senseId);
    if (!existing) cardsAdded++;
    else if ((c.updatedAt ?? 0) > (existing.updatedAt ?? 0)) cardsUpdated++;
  }

  const curPersonalIds = new Set(curPersonal.map((p) => p.senseId));
  const curSceneIds = new Set(curScenes.map((s) => s.sceneId));
  const curActionIds = new Set(curActions.map((a) => a.actionId));
  const curAttemptIds = new Set(curAttempts.map((a) => a.attemptId));

  return {
    valid: true,
    checksumMatched,
    excludedAttemptTexts: !!obj.excludedAttemptTexts,
    exportedAt: obj.exportedAt,
    counts: {
      cardsAdded,
      cardsUpdated,
      personalAdded: obj.data.personalCards.filter((p) => !curPersonalIds.has(p.senseId)).length,
      scenesAdded: obj.data.scenes.filter((s) => !curSceneIds.has(s.sceneId)).length,
      actionsAdded: obj.data.actions.filter((a) => !curActionIds.has(a.actionId)).length,
      attemptsAdded: obj.data.attempts.filter((a) => !curAttemptIds.has(a.attemptId)).length,
    },
    parsed: obj,
  };
}

/**
 * Merges a validated backup into IndexedDB using stable IDs and newer-updatedAt conflict resolution.
 * Strips error tags from attempts that were exported without learner text.
 */
export async function applyLexiLumeBackup(
  database: LexiLumeDB,
  backup: LexiLumeBackupFile,
): Promise<{ preRestoreBackupJson: string }> {
  const { json: preRestoreBackupJson } = await exportLexiLumeBackup(database);

  const [curCards, curSessions, curActions, curPersonal, curScenes, curAttempts, curPrefs] =
    await Promise.all([
      database.getAllCards(),
      database.getAllSessions(),
      database.getAllActions(),
      database.getAllPersonalCards(),
      database.getAllScenes(),
      database.getAllAttempts(),
      database.getPrefs(),
    ]);

  // Merge cards by senseId keeping newer updatedAt
  const mergedCards = new Map<string, CardProgress>(curCards);
  for (const incoming of backup.data.cards) {
    const prev = mergedCards.get(incoming.senseId);
    const sanitized: CardProgress = backup.excludedAttemptTexts
      ? { ...incoming, activeErrorTag: undefined }
      : incoming;
    if (!prev || (sanitized.updatedAt ?? 0) >= (prev.updatedAt ?? 0)) {
      mergedCards.set(sanitized.senseId, sanitized);
    }
  }

  // Merge sessions by sessionId keeping higher sessionRev/updatedAt
  const mergedSessions = new Map<string, SessionState>(curSessions.map((s) => [s.sessionId, s]));
  for (const s of backup.data.sessions) {
    const prev = mergedSessions.get(s.sessionId);
    if (!prev || s.sessionRev > prev.sessionRev || s.updatedAt > prev.updatedAt) {
      mergedSessions.set(s.sessionId, s);
    }
  }

  // Merge actions by actionId (if either side marked undone, preserve undone=true)
  const mergedActions = new Map<string, ActionRecord>(curActions.map((a) => [a.actionId, a]));
  for (const a of backup.data.actions) {
    const prev = mergedActions.get(a.actionId);
    if (!prev) mergedActions.set(a.actionId, a);
    else if (a.undone && !prev.undone) mergedActions.set(a.actionId, a);
  }

  // Merge personalCards by senseId keeping newer updatedAt
  const mergedPersonal = new Map<string, PersonalCard>(curPersonal.map((p) => [p.senseId, p]));
  for (const p of backup.data.personalCards) {
    const prev = mergedPersonal.get(p.senseId);
    if (!prev || p.updatedAt >= prev.updatedAt) mergedPersonal.set(p.senseId, p);
  }

  // Merge scenes by sceneId keeping newer updatedAt
  const mergedScenes = new Map<string, StoredScene>(curScenes.map((s) => [s.sceneId, s]));
  for (const sc of backup.data.scenes) {
    const prev = mergedScenes.get(sc.sceneId);
    if (!prev || sc.updatedAt >= prev.updatedAt) mergedScenes.set(sc.sceneId, sc);
  }

  // Merge attempts by attemptId
  const mergedAttempts = new Map<string, AttemptRecord>(curAttempts.map((a) => [a.attemptId, a]));
  for (const at of backup.data.attempts) {
    const prev = mergedAttempts.get(at.attemptId);
    const sanitized =
      backup.excludedAttemptTexts || !at.userText
        ? { ...at, feedback: at.feedback ? { ...at.feedback, errorType: undefined } : undefined }
        : at;
    if (!prev || sanitized.updatedAt >= prev.updatedAt) {
      mergedAttempts.set(sanitized.attemptId, sanitized);
    }
  }

  const mergedPrefs: UserPrefs = {
    ...DEFAULT_PREFS,
    ...curPrefs,
    ...backup.data.prefs,
    activeSessionId: backup.data.prefs.activeSessionId ?? curPrefs.activeSessionId,
    personalCardsSinceBackup: 0,
  };

  await database.restoreMergedSnapshot({
    cards: [...mergedCards.values()],
    sessions: [...mergedSessions.values()],
    actions: [...mergedActions.values()],
    personalCards: [...mergedPersonal.values()],
    scenes: [...mergedScenes.values()],
    attempts: [...mergedAttempts.values()],
    prefs: mergedPrefs,
  });

  return { preRestoreBackupJson };
}
