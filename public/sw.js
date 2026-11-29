/* LexiLume v2.1 Service Worker
 * - Dual-bucket caching: protected Today Pack (`lexilume-today-*`) + LRU prefetch media (`lexilume-lru-media-v1`)
 * - Full HTTP 206 Partial Content Range synthesis from Cache Storage (fixes iOS Safari offline MP3 playback)
 * - Controlled update: never forces skipWaiting() mid-session unless explicitly messaged
 */

const SW_VERSION = "lexilume-v2.1";
const SHELL_CACHE = `${SW_VERSION}-shell`;
const LRU_MEDIA_CACHE = `${SW_VERSION}-lru-media`;
const TODAY_PREFIX = "lexilume-today-";
const MAX_LRU_ENTRIES = 600;

const SHELL_CORE_URLS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./favicon.svg",
  "./data/manifest.json",
  "./data/index.json",
  "./data/curated-scenes.json",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) =>
      Promise.allSettled(SHELL_CORE_URLS.map((u) => cache.add(u))),
    ),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (k) =>
                k !== SHELL_CACHE &&
                k !== LRU_MEDIA_CACHE &&
                !k.startsWith(TODAY_PREFIX),
            )
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || typeof data !== "object") return;
  if (data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
  if (data.type === "PURGE_OLD_TODAY_PACKS" && typeof data.keepSessionId === "string") {
    const keepKey = `${TODAY_PREFIX}${data.keepSessionId}`;
    event.waitUntil(
      caches.keys().then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith(TODAY_PREFIX) && k !== keepKey)
            .map((k) => caches.delete(k)),
        ),
      ),
    );
  }
});

function parseByteRange(rangeHeader, totalSize) {
  if (!rangeHeader || totalSize <= 0) return null;
  const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!m) return null;
  const rawStart = m[1];
  const rawEnd = m[2];
  if (!rawStart && !rawEnd) return null;
  if (!rawStart && rawEnd) {
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    return { start: Math.max(0, totalSize - suffix), end: totalSize - 1 };
  }
  const start = Number(rawStart);
  const end = rawEnd ? Math.min(Number(rawEnd), totalSize - 1) : totalSize - 1;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalSize || end < start) {
    return null;
  }
  return { start, end };
}

async function synthesizeRangeResponse(cachedRes, rangeHeader) {
  const buf = await cachedRes.arrayBuffer();
  const total = buf.byteLength;
  const parsed = parseByteRange(rangeHeader, total);
  if (!parsed) {
    return new Response(null, {
      status: 416,
      statusText: "Range Not Satisfiable",
      headers: {
        "Content-Range": `bytes */${total}`,
        "Accept-Ranges": "bytes",
      },
    });
  }
  const slice = buf.slice(parsed.start, parsed.end + 1);
  return new Response(slice, {
    status: 206,
    statusText: "Partial Content",
    headers: {
      "Content-Type": cachedRes.headers.get("Content-Type") || "audio/mpeg",
      "Content-Range": `bytes ${parsed.start}-${parsed.end}/${total}`,
      "Content-Length": String(slice.byteLength),
      "Accept-Ranges": "bytes",
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}

async function findInAnyCache(url) {
  const keys = await caches.keys();
  // Priority: protected Today Packs first, then LRU media, then shell
  const ordered = [
    ...keys.filter((k) => k.startsWith(TODAY_PREFIX)),
    LRU_MEDIA_CACHE,
    SHELL_CACHE,
  ];
  for (const name of ordered) {
    const c = await caches.open(name);
    const hit = await c.match(url, { ignoreVary: true });
    if (hit) return hit;
  }
  return null;
}

async function trimLruCache() {
  const cache = await caches.open(LRU_MEDIA_CACHE);
  const keys = await cache.keys();
  if (keys.length <= MAX_LRU_ENTRIES) return;
  const excess = keys.length - MAX_LRU_ENTRIES;
  for (let i = 0; i < excess; i++) {
    await cache.delete(keys[i]);
  }
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;

  // Handle Range requests (crucial for iOS Safari offline <audio> MP3 playback!)
  const rangeHeader = req.headers.get("range");
  if (rangeHeader) {
    event.respondWith(
      (async () => {
        const cleanUrl = url.href;
        const cached = await findInAnyCache(cleanUrl);
        if (cached) {
          return synthesizeRangeResponse(cached, rangeHeader);
        }
        try {
          // Fetch full un-ranged file once, store in LRU cache, then slice 206
          const fullRes = await fetch(cleanUrl);
          if (fullRes.ok && fullRes.status === 200) {
            const copy = fullRes.clone();
            const cache = await caches.open(LRU_MEDIA_CACHE);
            cache.put(cleanUrl, copy).then(trimLruCache);
            return synthesizeRangeResponse(fullRes, rangeHeader);
          }
          return fullRes;
        } catch {
          return new Response("Offline audio unavailable", { status: 503 });
        }
      })(),
    );
    return;
  }

  // Navigation & manifest: network-first with offline shell fallback
  const isNavOrManifest =
    req.mode === "navigate" || url.pathname.endsWith("/data/manifest.json");
  if (isNavOrManifest) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(SHELL_CACHE).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(async () => {
          const hit = await findInAnyCache(req.url);
          if (hit) return hit;
          const shell = await caches.open(SHELL_CACHE);
          return (
            (await shell.match("./index.html")) ||
            (await shell.match(self.registration.scope)) ||
            new Response("Offline", { status: 503 })
          );
        }),
    );
    return;
  }

  // Static chunks, index, illustrations & audio: cache-first with LRU storage
  event.respondWith(
    (async () => {
      const hit = await findInAnyCache(req.url);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok && res.type === "basic") {
        const isMedia = url.pathname.includes("/media/v1/");
        const bucket = isMedia ? LRU_MEDIA_CACHE : SHELL_CACHE;
        const copy = res.clone();
        caches
          .open(bucket)
          .then((c) => c.put(req.url, copy))
          .then(() => (isMedia ? trimLruCache() : undefined));
      }
      return res;
    })(),
  );
});
