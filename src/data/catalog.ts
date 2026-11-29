import { auditSentenceCloze } from "../engine/cloze";
import type { ScenePayloadV1 } from "../schemas/scene";
import {
  INDEX_FLAGS,
  MEDIA_BITS,
  type Accent,
  type CompactIndexFile,
  type CompiledEntry,
  type DataManifest,
  type PersonalCard,
  type WordRef,
} from "./types";

const BASE = (import.meta.env.BASE_URL || "/").replace(/\/$/, "");
const MEDIA_BASE = (import.meta.env.VITE_MEDIA_BASE || `${BASE}/media/v1`).replace(/\/$/, "");

export interface LexiLumeCatalog {
  manifest: DataManifest;
  topics: [string, string][];
  cefr: string[];
  words: WordRef[];
  bySenseId: Map<string, WordRef>;
  byEntryId: Map<string, WordRef>;
  curatedScenes: ScenePayloadV1[];
  scenesBySenseId: Map<string, ScenePayloadV1[]>;
  getEntry: (senseOrEntryId: string) => Promise<CompiledEntry | null>;
  peekEntry: (entryId: string) => CompiledEntry | undefined;
  search: (query: string, limit?: number) => WordRef[];
  findLocalAliasMatch: (chineseInput: string) => WordRef[];
  mediaImgUrl: (entry: WordRef | CompiledEntry, size?: "full" | "thumb") => string | null;
  mediaAudioUrl: (
    entry: WordRef | CompiledEntry,
    kind: Accent | "ex" | "ex2",
  ) => string | null;
  mergePersonalCards: (personalCards: PersonalCard[]) => void;
}

function personalCardToEntry(card: PersonalCard): CompiledEntry {
  const audit =
    card.clozeSpans.length > 0
      ? { clozeSpans: card.clozeSpans, clozeSafe: true, leakReason: undefined }
      : auditSentenceCloze(card.exampleEn, card.word, { separable: card.word.includes(" ") });

  return {
    entryId: card.senseId,
    primarySenseId: card.senseId,
    layer: "personal",
    w: card.word,
    uk: "",
    us: "",
    senses: [
      {
        senseId: card.senseId,
        senseIndex: 0,
        pos: card.pos || "phr.",
        zh: card.zh,
        en: card.enDef,
        imageMatch: "none",
        hasScene: false,
      },
    ],
    ex: [
      {
        en: card.exampleEn,
        zh: card.exampleZh,
        clozeSpans: audit.clozeSpans,
        clozeSafe: audit.clozeSafe,
        leakReason: audit.leakReason,
        senseIndex: 0,
      },
    ],
    col: [],
    fam: [],
    syn: [],
    ant: [],
    tip: `个人表达 · 原话：「${card.originalPromptZh}」`,
    cefr: "B1",
    topic: "daily",
    media: 0,
    separable: card.word.includes(" "),
    aliasesZh: [card.originalPromptZh],
    sceneIds: [],
  };
}

export async function loadLexiLumeCatalog(
  initialPersonalCards: PersonalCard[] = [],
): Promise<LexiLumeCatalog> {
  const [manifestRes, indexRes, scenesRes] = await Promise.all([
    fetch(`${BASE}/data/manifest.json`),
    fetch(`${BASE}/data/index.json`),
    fetch(`${BASE}/data/curated-scenes.json`),
  ]);

  if (!manifestRes.ok || !indexRes.ok || !scenesRes.ok) {
    throw new Error("词库索引加载失败，请确认网络或离线缓存状态。");
  }

  const [manifest, idx, curatedScenes] = (await Promise.all([
    manifestRes.json(),
    indexRes.json(),
    scenesRes.json(),
  ])) as [DataManifest, CompactIndexFile, ScenePayloadV1[]];

  const baseWords: WordRef[] = idx.rows.map((r, order) => ({
    senseId: r[0],
    entryId: r[1],
    word: r[2],
    zh: r[3],
    ipa: r[4],
    cefrIdx: r[5],
    topicIdx: r[6],
    media: r[7],
    flags: r[8],
    chunkId: r[9],
    order,
  }));

  let words: WordRef[] = [...baseWords];
  const bySenseId = new Map<string, WordRef>();
  const byEntryId = new Map<string, WordRef>();
  const personalEntries = new Map<string, CompiledEntry>();

  const rebuildLookups = () => {
    bySenseId.clear();
    byEntryId.clear();
    for (const w of words) {
      bySenseId.set(w.senseId, w);
      byEntryId.set(w.entryId, w);
    }
  };

  const mergePersonalCards = (personalCards: PersonalCard[]) => {
    personalEntries.clear();
    const personalRefs: WordRef[] = [];
    for (const card of personalCards) {
      if (card.status === "draft" && !card.word.trim()) continue;
      const entry = personalCardToEntry(card);
      personalEntries.set(card.senseId, entry);
      personalRefs.push({
        senseId: card.senseId,
        entryId: card.senseId,
        word: card.word,
        zh: `${card.pos ? `${card.pos} ` : ""}${card.zh}`.trim(),
        ipa: "",
        cefrIdx: 2,
        topicIdx: 14,
        media: 0,
        flags: INDEX_FLAGS.curated,
        chunkId: -1,
        order: -1,
        isPersonal: true,
      });
    }
    words = [...personalRefs, ...baseWords];
    rebuildLookups();
  };

  mergePersonalCards(initialPersonalCards);

  const scenesBySenseId = new Map<string, ScenePayloadV1[]>();
  for (const scene of curatedScenes) {
    const add = (sid: string) => {
      const list = scenesBySenseId.get(sid) ?? [];
      if (!list.some((x) => x.sceneId === scene.sceneId)) {
        list.push(scene);
        scenesBySenseId.set(sid, list);
      }
    };
    add(scene.senseId);
    for (const v of scene.views) {
      if (v.focusSenseId) add(v.focusSenseId);
    }
  }

  const chunkCache = new Map<string, CompiledEntry>();
  const pendingChunks = new Map<number, Promise<void>>();

  const loadChunk = (chunkId: number) => {
    let p = pendingChunks.get(chunkId);
    if (!p) {
      p = fetch(`${BASE}/data/entries/${chunkId}.json`)
        .then((r) => {
          if (!r.ok) throw new Error(`词条分块 ${chunkId} 加载失败 (${r.status})`);
          return r.json() as Promise<CompiledEntry[]>;
        })
        .then((list) => {
          for (const entry of list) {
            chunkCache.set(entry.entryId, entry);
            chunkCache.set(entry.primarySenseId, entry);
            for (const s of entry.senses) {
              chunkCache.set(s.senseId, entry);
            }
          }
        })
        .catch((err) => {
          pendingChunks.delete(chunkId);
          throw err;
        });
      pendingChunks.set(chunkId, p);
    }
    return p;
  };

  const getEntry = async (senseOrEntryId: string): Promise<CompiledEntry | null> => {
    const personal = personalEntries.get(senseOrEntryId);
    if (personal) return personal;

    const cached = chunkCache.get(senseOrEntryId);
    if (cached) return cached;

    // Handle secondary sense IDs like "wa:leak:s2" -> entryId "leak"
    let ref = bySenseId.get(senseOrEntryId) ?? byEntryId.get(senseOrEntryId);
    if (!ref && senseOrEntryId.startsWith("wa:")) {
      const entryId = senseOrEntryId.split(":")[1];
      ref = byEntryId.get(entryId);
    }
    if (!ref || ref.chunkId < 0) return null;

    await loadChunk(ref.chunkId);
    return chunkCache.get(senseOrEntryId) ?? chunkCache.get(ref.entryId) ?? null;
  };

  const search = (query: string, limit = 40): WordRef[] => {
    const q = query.trim().toLowerCase();
    if (!q) return words.slice(0, limit);

    const exact: WordRef[] = [];
    const prefix: WordRef[] = [];
    const substring: WordRef[] = [];

    for (const w of words) {
      const wl = w.word.toLowerCase();
      const zl = w.zh.toLowerCase();
      if (wl === q) {
        exact.push(w);
      } else if (wl.startsWith(q)) {
        prefix.push(w);
      } else if (wl.includes(q) || zl.includes(q)) {
        substring.push(w);
      }
      if (exact.length + prefix.length + substring.length >= limit * 4) break;
    }

    return [...exact, ...prefix, ...substring].slice(0, limit);
  };

  // Curated Chinese phrase alias map for instant offline personal-expression matching (Section 07)
  const ALIAS_RULES: Array<{ keywords: string[]; senseId: string }> = [
    { keywords: ["取快递", "拿快递", "取包裹", "取眼镜", "领取"], senseId: "curated:pick_up:collect" },
    { keywords: ["寄快递", "顺路放下", "放前台", "寄放"], senseId: "curated:drop_off:leave" },
    { keywords: ["借充电器", "向同事借", "借书", "借用", "借入"], senseId: "wa:borrow:s0" },
    { keywords: ["借给", "借出"], senseId: "wa:lend:s0" },
    { keywords: ["喝光", "用完", "没纸", "用光", "耗尽"], senseId: "curated:run_out_of:deplete" },
    { keywords: ["漏水", "漏气", "泄漏"], senseId: "wa:leak:s0" },
    { keywords: ["洒了", "洒出", "打翻"], senseId: "wa:spill:s0" },
    { keywords: ["湿透", "淋透"], senseId: "curated:soaked:drenched" },
    { keywords: ["微湿", "潮湿"], senseId: "wa:damp:s0" },
    { keywords: ["走平", "趋于平稳"], senseId: "curated:level_off:stabilize" },
    { keywords: ["路过", "经过"], senseId: "curated:past:prep_motion" },
  ];

  const findLocalAliasMatch = (chineseInput: string): WordRef[] => {
    const text = chineseInput.trim();
    if (!text) return [];
    const hits: WordRef[] = [];
    const seen = new Set<string>();

    for (const rule of ALIAS_RULES) {
      if (rule.keywords.some((kw) => text.includes(kw))) {
        const ref = bySenseId.get(rule.senseId);
        if (ref && !seen.has(ref.senseId)) {
          seen.add(ref.senseId);
          hits.push(ref);
        }
      }
    }

    // Fallback to Chinese definition search
    if (hits.length < 3) {
      const stripped = text.replace(/[我你他她它来了的吧呢啊吗请想把在]/g, "").trim();
      if (stripped.length >= 2) {
        for (const w of search(stripped, 6)) {
          if (!seen.has(w.senseId)) {
            seen.add(w.senseId);
            hits.push(w);
          }
        }
      }
    }
    return hits.slice(0, 4);
  };

  const getMediaBits = (item: WordRef | CompiledEntry) => item.media ?? 0;
  const getEntryId = (item: WordRef | CompiledEntry) => item.entryId;

  const mediaImgUrl = (
    item: WordRef | CompiledEntry,
    size: "full" | "thumb" = "full",
  ): string | null => {
    if (!(getMediaBits(item) & MEDIA_BITS.img)) return null;
    return `${MEDIA_BASE}/${size === "thumb" ? "thumb" : "img"}/${getEntryId(item)}.webp`;
  };

  const mediaAudioUrl = (
    item: WordRef | CompiledEntry,
    kind: Accent | "ex" | "ex2",
  ): string | null => {
    const bits = getMediaBits(item);
    const bit = MEDIA_BITS[kind];
    if (!(bits & bit)) return null;
    return `${MEDIA_BASE}/audio/${kind}/${getEntryId(item)}.mp3`;
  };

  return {
    manifest,
    topics: idx.topics,
    cefr: idx.cefr,
    get words() {
      return words;
    },
    bySenseId,
    byEntryId,
    curatedScenes,
    scenesBySenseId,
    getEntry,
    peekEntry: (id) => personalEntries.get(id) ?? chunkCache.get(id),
    search,
    findLocalAliasMatch,
    mediaImgUrl,
    mediaAudioUrl,
    mergePersonalCards,
  };
}
