import type { LexiLumeCatalog } from "../data/catalog";
import type { Accent, SessionState } from "../data/types";

const TODAY_PREFIX = "lexilume-today-";
const BASE = (import.meta.env.BASE_URL || "/").replace(/\/$/, "");

export interface OfflinePackProgress {
  status: "idle" | "downloading" | "verified" | "incomplete" | "unsupported";
  sessionId?: string;
  totalAssets: number;
  verifiedAssets: number;
  missingAssets: string[];
  totalBytes: number;
  verifiedAt?: number;
}

/**
 * Collects all required asset URLs for the active learning session:
 * - App shell + data manifest + search index + curated scenes
 * - Required entry chunks for every queued sense
 * - Illustration & preferred accent audio (plus fallback accent if primary missing)
 */
export function collectTodayPackUrls(params: {
  session: SessionState;
  catalog: LexiLumeCatalog;
  accent: Accent;
}): { requiredUrls: string[]; optionalMediaUrls: string[] } {
  const { session, catalog, accent } = params;
  const required = new Set<string>([
    `${BASE}/`,
    `${BASE}/index.html`,
    `${BASE}/manifest.webmanifest`,
    `${BASE}/data/manifest.json`,
    `${BASE}/data/index.json`,
    `${BASE}/data/curated-scenes.json`,
  ]);
  const optionalMedia = new Set<string>();

  for (const item of session.queue) {
    const ref = catalog.bySenseId.get(item.senseId);
    if (!ref) continue;
    if (ref.chunkId >= 0) {
      required.add(`${BASE}/data/entries/${ref.chunkId}.json`);
    }
    const imgUrl = catalog.mediaImgUrl(ref, "full");
    if (imgUrl) optionalMedia.add(imgUrl);

    const primaryAudio = catalog.mediaAudioUrl(ref, accent);
    if (primaryAudio) optionalMedia.add(primaryAudio);
    else {
      const alt = catalog.mediaAudioUrl(ref, accent === "us" ? "uk" : "us");
      if (alt) optionalMedia.add(alt);
    }
  }

  return {
    requiredUrls: [...required],
    optionalMediaUrls: [...optionalMedia],
  };
}

/**
 * Explicitly downloads and verifies every item in the Today Pack into a protected
 * Cache Storage bucket (`lexilume-today-<sessionId>`).
 * Strictly refuses to claim "verified" ("可离线") if interrupted mid-download (A07).
 */
export async function downloadAndVerifyTodayPack(params: {
  session: SessionState;
  catalog: LexiLumeCatalog;
  accent: Accent;
  onProgress?: (p: OfflinePackProgress) => void;
  signal?: AbortSignal;
}): Promise<OfflinePackProgress> {
  if (typeof caches === "undefined") {
    const res: OfflinePackProgress = {
      status: "unsupported",
      totalAssets: 0,
      verifiedAssets: 0,
      missingAssets: [],
      totalBytes: 0,
    };
    params.onProgress?.(res);
    return res;
  }

  const { requiredUrls, optionalMediaUrls } = collectTodayPackUrls(params);
  const allUrls = [...requiredUrls, ...optionalMediaUrls];
  const bucketName = `${TODAY_PREFIX}${params.session.sessionId}`;
  const cache = await caches.open(bucketName);

  let verifiedAssets = 0;
  let totalBytes = 0;
  const missingAssets: string[] = [];

  const emit = (status: OfflinePackProgress["status"]) => {
    params.onProgress?.({
      status,
      sessionId: params.session.sessionId,
      totalAssets: allUrls.length,
      verifiedAssets,
      missingAssets: [...missingAssets],
      totalBytes,
      verifiedAt: status === "verified" ? Date.now() : undefined,
    });
  };

  emit("downloading");

  for (const url of allUrls) {
    if (params.signal?.aborted) {
      const aborted: OfflinePackProgress = {
        status: "incomplete",
        sessionId: params.session.sessionId,
        totalAssets: allUrls.length,
        verifiedAssets,
        missingAssets: [...missingAssets, "下载已中断"],
        totalBytes,
      };
      params.onProgress?.(aborted);
      return aborted;
    }

    try {
      const existing = await cache.match(url, { ignoreVary: true });
      if (existing && existing.ok) {
        const blob = await existing.clone().blob();
        if (blob.size > 0) {
          verifiedAssets++;
          totalBytes += blob.size;
          emit("downloading");
          continue;
        }
      }

      const res = await fetch(url, { credentials: "same-origin", signal: params.signal });
      const ct = res.headers.get("content-type") || "";
      const isMedia = url.includes("/media/v1/");
      if (!res.ok || (isMedia && ct.includes("text/html"))) {
        missingAssets.push(url);
      } else {
        const blob = await res.clone().blob();
        if (blob.size === 0) {
          missingAssets.push(url);
        } else {
          await cache.put(url, res);
          verifiedAssets++;
          totalBytes += blob.size;
        }
      }
    } catch {
      missingAssets.push(url);
    }
    emit("downloading");
  }

  // Strictly verify every required URL exists in cache; fail if network dropped mid-pack (A07)
  let requiredAllPresent = true;
  for (const reqUrl of requiredUrls) {
    const hit = await cache.match(reqUrl, { ignoreVary: true });
    if (!hit) requiredAllPresent = false;
  }

  // Purge stale previous session today packs once new pack completes cleanly
  if (requiredAllPresent && missingAssets.length === 0) {
    try {
      navigator.serviceWorker?.controller?.postMessage({
        type: "PURGE_OLD_TODAY_PACKS",
        keepSessionId: params.session.sessionId,
      });
    } catch {
      /* ignore */
    }
  }

  const finalStatus: OfflinePackProgress["status"] =
    requiredAllPresent && missingAssets.length === 0 ? "verified" : "incomplete";

  const finalProgress: OfflinePackProgress = {
    status: finalStatus,
    sessionId: params.session.sessionId,
    totalAssets: allUrls.length,
    verifiedAssets,
    missingAssets,
    totalBytes,
    verifiedAt: finalStatus === "verified" ? Date.now() : undefined,
  };
  params.onProgress?.(finalProgress);
  return finalProgress;
}

/**
 * Checks whether the current session already has a fully verified Today Pack cached.
 */
export async function inspectTodayPackStatus(params: {
  session: SessionState;
  catalog: LexiLumeCatalog;
  accent: Accent;
}): Promise<OfflinePackProgress> {
  if (typeof caches === "undefined") {
    return {
      status: "unsupported",
      totalAssets: 0,
      verifiedAssets: 0,
      missingAssets: [],
      totalBytes: 0,
    };
  }
  const { requiredUrls, optionalMediaUrls } = collectTodayPackUrls(params);
  const allUrls = [...requiredUrls, ...optionalMediaUrls];
  const bucketName = `${TODAY_PREFIX}${params.session.sessionId}`;
  const hasBucket = await caches.has(bucketName);
  if (!hasBucket) {
    return {
      status: "idle",
      sessionId: params.session.sessionId,
      totalAssets: allUrls.length,
      verifiedAssets: 0,
      missingAssets: allUrls,
      totalBytes: 0,
    };
  }
  const cache = await caches.open(bucketName);
  let verifiedAssets = 0;
  const missingAssets: string[] = [];
  for (const u of allUrls) {
    const hit = await cache.match(u, { ignoreVary: true });
    if (hit) verifiedAssets++;
    else missingAssets.push(u);
  }
  return {
    status: missingAssets.length === 0 ? "verified" : "incomplete",
    sessionId: params.session.sessionId,
    totalAssets: allUrls.length,
    verifiedAssets,
    missingAssets,
    totalBytes: 0,
  };
}

export async function requestPersistentStorage(): Promise<{
  persisted: boolean;
  usageMB?: number;
  quotaMB?: number;
}> {
  if (typeof navigator === "undefined" || !navigator.storage) {
    return { persisted: false };
  }
  let persisted = false;
  try {
    persisted = (await navigator.storage.persisted?.()) ?? false;
    if (!persisted && navigator.storage.persist) {
      persisted = await navigator.storage.persist();
    }
  } catch {
    persisted = false;
  }
  try {
    const est = await navigator.storage.estimate?.();
    return {
      persisted,
      usageMB: est?.usage ? Number((est.usage / (1024 * 1024)).toFixed(1)) : undefined,
      quotaMB: est?.quota ? Number((est.quota / (1024 * 1024)).toFixed(0)) : undefined,
    };
  } catch {
    return { persisted };
  }
}
