#!/usr/bin/env tsx
/**
 * Builds LexiLume's versioned offline data artifacts from:
 * - Layer 0: Pinned Word Atlas (7,298 words, 14,596 examples)
 * - Layer 1: Curated phrasal verbs & interactive scene seeds (data/seeds/)
 *
 * Outputs:
 * - data/sense-registry.json (append-only persistent senseId table)
 * - public/data/manifest.json
 * - public/data/index.json (compact Day-1 searchable full-library index)
 * - public/data/entries/<n>.json (chunked full entries with offline cloze audit)
 * - public/data/curated-scenes.json (Zod-validated ScenePayloadV1 list)
 * - public/data/missing-media-report.json
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { auditSentenceCloze } from "../src/engine/cloze.ts";
import { ScenePayloadV1Schema, type ScenePayloadV1 } from "../src/schemas/scene.ts";

const UPSTREAM_COMMIT = "0f1bae41fe5428f0f44781e60282525407b5ae46";
const CHUNK_SIZE = 100;

const ROOT = path.resolve(import.meta.dirname, "..");
const CACHE_DIR = path.join(ROOT, ".cache", "word-atlas");
const SEEDS_DIR = path.join(ROOT, "data", "seeds");
const REGISTRY_PATH = path.join(ROOT, "data", "sense-registry.json");
const OUT_DIR = path.join(ROOT, "public", "data");

interface UpstreamEntry {
  id: string;
  w: string;
  uk: string;
  us: string;
  senses: Array<{ pos: string; zh: string; en: string }>;
  ex: Array<{ en: string; zh: string }>;
  col: string[];
  fam: string[];
  syn: string[];
  ant: string[];
  tip: string;
  cefr: string;
  topic: string;
  note?: string;
}

interface UpstreamIndex {
  id: string;
  name: string;
  count: number;
  examples: number;
  illustrated: number;
  chunk: number;
  topics: [string, string][];
  cefr: string[];
  words: Array<[string, string, string, string, number, number, number]>;
}

interface CuratedSeed {
  senseId: string;
  entryId: string;
  word: string;
  uk: string;
  us: string;
  pos: string;
  zh: string;
  en: string;
  cefr: string;
  topic: string;
  tip: string;
  separable?: boolean;
  aliasesZh?: string[];
  examples: Array<{ en: string; zh: string; targetForm?: string }>;
  col?: string[];
  syn?: string[];
  ant?: string[];
}

export interface AuditedExample {
  en: string;
  zh: string;
  clozeSpans: [number, number][];
  clozeSafe: boolean;
  leakReason?: string;
  senseIndex: number;
}

export interface CompiledSense {
  senseId: string;
  senseIndex: number;
  pos: string;
  zh: string;
  en: string;
  imageMatch: "verified_primary" | "unverified" | "none";
  hasScene: boolean;
}

export interface CompiledEntry {
  entryId: string;
  primarySenseId: string;
  layer: "atlas" | "curated";
  w: string;
  uk: string;
  us: string;
  senses: CompiledSense[];
  ex: AuditedExample[];
  col: string[];
  fam: string[];
  syn: string[];
  ant: string[];
  tip: string;
  cefr: string;
  topic: string;
  note?: string;
  media: number;
  separable?: boolean;
  aliasesZh?: string[];
  sceneIds: string[];
}

/**
 * Compact search index row:
 * [primarySenseId, entryId, word, zh, ipa, cefrIdx, topicIdx, mediaBits, flags, chunkId]
 * flags bitmask: 1=curated, 2=hasInteractiveScene, 4=multiSense, 8=hasClozeSafeEx0
 */
export type CompactIndexRow = [
  string,
  string,
  string,
  string,
  string,
  number,
  number,
  number,
  number,
  number,
];

interface SenseRegistryRecord {
  senseId: string;
  entryId: string;
  layer: "atlas" | "curated";
  word: string;
  pos: string;
  zh: string;
  sourceCommit: string;
}

function main() {
  const upstreamJsonPath = path.join(CACHE_DIR, "word-atlas.json");
  const upstreamIndexPath = path.join(CACHE_DIR, "index.json");

  if (!fs.existsSync(upstreamJsonPath) || !fs.existsSync(upstreamIndexPath)) {
    throw new Error(
      `Missing cached upstream dataset in ${CACHE_DIR}. Run "npm run sync:upstream" first.`,
    );
  }

  const upstreamEntries = JSON.parse(fs.readFileSync(upstreamJsonPath, "utf8")) as UpstreamEntry[];
  const upstreamIndex = JSON.parse(fs.readFileSync(upstreamIndexPath, "utf8")) as UpstreamIndex;
  const curatedSeeds = JSON.parse(
    fs.readFileSync(path.join(SEEDS_DIR, "curated-senses.json"), "utf8"),
  ) as CuratedSeed[];
  const rawScenes = JSON.parse(
    fs.readFileSync(path.join(SEEDS_DIR, "scenes-20.json"), "utf8"),
  ) as unknown[];

  // 1. Validate all 20 curated scenes with Zod
  const scenes: ScenePayloadV1[] = [];
  const scenesBySense = new Map<string, string[]>();
  const scenesByEntry = new Map<string, string[]>();
  for (const raw of rawScenes) {
    const parsed = ScenePayloadV1Schema.parse(raw);
    scenes.push(parsed);
    const list = scenesBySense.get(parsed.senseId) ?? [];
    list.push(parsed.sceneId);
    scenesBySense.set(parsed.senseId, list);
    for (const v of parsed.views) {
      if (v.focusSenseId && v.focusSenseId !== parsed.senseId) {
        const focusList = scenesBySense.get(v.focusSenseId) ?? [];
        if (!focusList.includes(parsed.sceneId)) focusList.push(parsed.sceneId);
        scenesBySense.set(v.focusSenseId, focusList);
      }
    }
  }

  // Build upstream media map from upstream index.json
  const mediaById = new Map<string, number>();
  for (const row of upstreamIndex.words) {
    mediaById.set(row[0], row[6]);
  }

  const cefrIndexMap = new Map(upstreamIndex.cefr.map((c, i) => [c, i]));
  const topicIndexMap = new Map(upstreamIndex.topics.map((t, i) => [t[0], i]));

  // Load existing sense registry to guarantee append-only immutability
  const existingRegistry = new Map<string, SenseRegistryRecord>();
  if (fs.existsSync(REGISTRY_PATH)) {
    const prev = JSON.parse(fs.readFileSync(REGISTRY_PATH, "utf8")) as {
      records: SenseRegistryRecord[];
    };
    for (const rec of prev.records) {
      existingRegistry.set(rec.senseId, rec);
    }
  }

  const compiledEntries: CompiledEntry[] = [];
  const registryRecords: SenseRegistryRecord[] = [];
  const seenSenseIds = new Set<string>();
  const seenEntryIds = new Set<string>();

  const stats = {
    upstreamWords: upstreamEntries.length,
    curatedWords: curatedSeeds.length,
    totalSenses: 0,
    multiSenseWords: 0,
    totalExamples: 0,
    clozeSafeExamples: 0,
    clozeUnsafeReasons: {
      not_found: 0,
      duplicate_occurrence: 0,
      too_short_context: 0,
    } as Record<string, number>,
    mediaCoverage: {
      img: 0,
      uk: 0,
      us: 0,
      ex: 0,
      ex2: 0,
      missingImgIds: [] as string[],
      missingUkIds: [] as string[],
      missingUsIds: [] as string[],
    },
  };

  // 2. Compile Layer 1 curated phrasal verbs & contrast words first (chunk 0)
  for (const seed of curatedSeeds) {
    if (seenEntryIds.has(seed.entryId)) {
      throw new Error(`Duplicate entryId in curated seeds: ${seed.entryId}`);
    }
    seenEntryIds.add(seed.entryId);
    seenSenseIds.add(seed.senseId);

    const auditedEx: AuditedExample[] = seed.examples.map((ex) => {
      const audit = auditSentenceCloze(ex.en, seed.word, { separable: seed.separable });
      stats.totalExamples++;
      if (audit.clozeSafe) {
        stats.clozeSafeExamples++;
      } else if (audit.leakReason) {
        stats.clozeUnsafeReasons[audit.leakReason] =
          (stats.clozeUnsafeReasons[audit.leakReason] ?? 0) + 1;
      }
      return {
        en: ex.en,
        zh: ex.zh,
        clozeSpans: audit.clozeSpans,
        clozeSafe: audit.clozeSafe,
        leakReason: audit.leakReason,
        senseIndex: 0,
      };
    });

    const linkedScenes = scenesBySense.get(seed.senseId) ?? [];
    stats.totalSenses++;

    compiledEntries.push({
      entryId: seed.entryId,
      primarySenseId: seed.senseId,
      layer: "curated",
      w: seed.word,
      uk: seed.uk,
      us: seed.us,
      senses: [
        {
          senseId: seed.senseId,
          senseIndex: 0,
          pos: seed.pos,
          zh: seed.zh,
          en: seed.en,
          imageMatch: linkedScenes.length > 0 ? "verified_primary" : "none",
          hasScene: linkedScenes.length > 0,
        },
      ],
      ex: auditedEx,
      col: seed.col ?? [],
      fam: [],
      syn: seed.syn ?? [],
      ant: seed.ant ?? [],
      tip: seed.tip,
      cefr: seed.cefr,
      topic: seed.topic,
      media: 0,
      separable: seed.separable,
      aliasesZh: seed.aliasesZh,
      sceneIds: linkedScenes,
    });

    registryRecords.push({
      senseId: seed.senseId,
      entryId: seed.entryId,
      layer: "curated",
      word: seed.word,
      pos: seed.pos,
      zh: seed.zh,
      sourceCommit: "lexilume-curated-v1",
    });
  }

  // 3. Compile Layer 0 upstream Word Atlas entries (7,298 words)
  for (const e of upstreamEntries) {
    if (seenEntryIds.has(e.id)) {
      throw new Error(`Duplicate entryId: ${e.id}`);
    }
    seenEntryIds.add(e.id);

    const mediaBits = mediaById.get(e.id) ?? 0;
    if (mediaBits & 1) stats.mediaCoverage.img++;
    else stats.mediaCoverage.missingImgIds.push(e.id);
    if (mediaBits & 2) stats.mediaCoverage.uk++;
    else stats.mediaCoverage.missingUkIds.push(e.id);
    if (mediaBits & 4) stats.mediaCoverage.us++;
    else stats.mediaCoverage.missingUsIds.push(e.id);
    if (mediaBits & 8) stats.mediaCoverage.ex++;
    if (mediaBits & 16) stats.mediaCoverage.ex2++;

    if (e.senses.length > 1) stats.multiSenseWords++;

    const entrySceneIds = new Set<string>();
    const compiledSenses: CompiledSense[] = e.senses.map((s, idx) => {
      const senseId = `wa:${e.id}:s${idx}`;
      if (seenSenseIds.has(senseId)) {
        throw new Error(`Duplicate senseId: ${senseId}`);
      }
      seenSenseIds.add(senseId);
      stats.totalSenses++;

      const linked = scenesBySense.get(senseId) ?? [];
      for (const sid of linked) entrySceneIds.add(sid);

      registryRecords.push({
        senseId,
        entryId: e.id,
        layer: "atlas",
        word: e.w,
        pos: s.pos,
        zh: s.zh,
        sourceCommit: UPSTREAM_COMMIT,
      });

      // Only primary sense s0 inherits upstream illustration verification; secondary senses
      // remain unverified so review never pairs a physical image with an abstract sense (A09).
      const imageMatch: CompiledSense["imageMatch"] =
        idx === 0 && (mediaBits & 1) ? "verified_primary" : mediaBits & 1 ? "unverified" : "none";

      return {
        senseId,
        senseIndex: idx,
        pos: s.pos,
        zh: s.zh,
        en: s.en,
        imageMatch,
        hasScene: linked.length > 0,
      };
    });

    const auditedEx: AuditedExample[] = e.ex.map((ex) => {
      const audit = auditSentenceCloze(ex.en, e.w, { separable: false });
      stats.totalExamples++;
      if (audit.clozeSafe) {
        stats.clozeSafeExamples++;
      } else if (audit.leakReason) {
        stats.clozeUnsafeReasons[audit.leakReason] =
          (stats.clozeUnsafeReasons[audit.leakReason] ?? 0) + 1;
      }
      return {
        en: ex.en,
        zh: ex.zh,
        clozeSpans: audit.clozeSpans,
        clozeSafe: audit.clozeSafe,
        leakReason: audit.leakReason,
        senseIndex: 0,
      };
    });

    scenesByEntry.set(e.id, [...entrySceneIds]);

    compiledEntries.push({
      entryId: e.id,
      primarySenseId: compiledSenses[0].senseId,
      layer: "atlas",
      w: e.w,
      uk: e.uk,
      us: e.us,
      senses: compiledSenses,
      ex: auditedEx,
      col: e.col,
      fam: e.fam,
      syn: e.syn,
      ant: e.ant,
      tip: e.tip,
      cefr: e.cefr,
      topic: e.topic,
      note: e.note || undefined,
      media: mediaBits,
      sceneIds: [...entrySceneIds],
    });
  }

  // Verify append-only immutability against prior sense-registry.json
  for (const prevId of existingRegistry.keys()) {
    if (!seenSenseIds.has(prevId)) {
      throw new Error(
        `Append-only invariant violated: previously registered senseId "${prevId}" disappeared!`,
      );
    }
  }

  // 4. Write chunked entries and build compact full-library search index
  fs.rmSync(path.join(OUT_DIR, "entries"), { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT_DIR, "entries"), { recursive: true });

  const compactRows: CompactIndexRow[] = [];
  const totalChunks = Math.ceil(compiledEntries.length / CHUNK_SIZE);

  for (let c = 0; c < totalChunks; c++) {
    const slice = compiledEntries.slice(c * CHUNK_SIZE, (c + 1) * CHUNK_SIZE);
    fs.writeFileSync(path.join(OUT_DIR, "entries", `${c}.json`), JSON.stringify(slice));

    for (const entry of slice) {
      const s0 = entry.senses[0];
      const cefrIdx = cefrIndexMap.get(entry.cefr) ?? 2;
      const topicIdx = topicIndexMap.get(entry.topic) ?? 14;
      const flags =
        (entry.layer === "curated" ? 1 : 0) |
        (entry.sceneIds.length > 0 ? 2 : 0) |
        (entry.senses.length > 1 ? 4 : 0) |
        (entry.ex[0]?.clozeSafe ? 8 : 0);

      compactRows.push([
        entry.primarySenseId,
        entry.entryId,
        entry.w,
        `${s0.pos} ${s0.zh}`.trim(),
        entry.us || entry.uk,
        cefrIdx,
        topicIdx,
        entry.media,
        flags,
        c,
      ]);
    }
  }

  const indexPayload = {
    schemaVersion: 1,
    upstreamCommit: UPSTREAM_COMMIT,
    chunkSize: CHUNK_SIZE,
    totalEntries: compiledEntries.length,
    upstreamEntries: stats.upstreamWords,
    curatedEntries: stats.curatedWords,
    totalSenses: stats.totalSenses,
    topics: upstreamIndex.topics,
    cefr: upstreamIndex.cefr,
    rows: compactRows,
  };

  const indexJson = JSON.stringify(indexPayload);
  const scenesJson = JSON.stringify(scenes, null, 2);
  const contentHash = crypto
    .createHash("sha256")
    .update(indexJson)
    .update(scenesJson)
    .digest("hex")
    .slice(0, 12);

  const manifest = {
    schemaVersion: 1,
    version: `v2.1-${contentHash}`,
    builtAt: new Date().toISOString(),
    upstreamRepo: "designfuchen/word-atlas",
    upstreamCommit: UPSTREAM_COMMIT,
    attribution: "Word Atlas contributors — CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/)",
    chunkSize: CHUNK_SIZE,
    chunkCount: totalChunks,
    counts: {
      entries: compiledEntries.length,
      upstreamWords: stats.upstreamWords,
      curatedWords: stats.curatedWords,
      senses: stats.totalSenses,
      multiSenseWords: stats.multiSenseWords,
      examples: stats.totalExamples,
      clozeSafeExamples: stats.clozeSafeExamples,
      curatedScenes: scenes.length,
    },
    files: {
      index: "data/index.json",
      curatedScenes: "data/curated-scenes.json",
      entriesPrefix: "data/entries/",
      mediaBase: "/media/v1",
    },
  };

  fs.writeFileSync(path.join(OUT_DIR, "index.json"), indexJson);
  fs.writeFileSync(path.join(OUT_DIR, "curated-scenes.json"), scenesJson);
  fs.writeFileSync(path.join(OUT_DIR, "manifest.json"), JSON.stringify(manifest, null, 2));
  fs.writeFileSync(
    path.join(OUT_DIR, "missing-media-report.json"),
    JSON.stringify(
      {
        upstreamCommit: UPSTREAM_COMMIT,
        generatedAt: manifest.builtAt,
        ...stats,
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(
    REGISTRY_PATH,
    JSON.stringify(
      {
        schemaVersion: 1,
        upstreamCommit: UPSTREAM_COMMIT,
        count: registryRecords.length,
        records: registryRecords,
      },
      null,
      0,
    ),
  );

  const safePct = ((stats.clozeSafeExamples / stats.totalExamples) * 100).toFixed(2);
  console.log(
    JSON.stringify(
      {
        version: manifest.version,
        entries: compiledEntries.length,
        upstreamWords: stats.upstreamWords,
        curatedWords: stats.curatedWords,
        senses: stats.totalSenses,
        multiSenseWords: stats.multiSenseWords,
        examples: stats.totalExamples,
        clozeSafeExamples: `${stats.clozeSafeExamples} (${safePct}%)`,
        clozeUnsafeReasons: stats.clozeUnsafeReasons,
        curatedScenes: scenes.length,
        chunks: totalChunks,
        indexKB: Number((Buffer.byteLength(indexJson) / 1024).toFixed(1)),
      },
      null,
      2,
    ),
  );
}

main();
