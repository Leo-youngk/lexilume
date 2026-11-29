# LexiLume · 可视化英语词卡 PWA

An offline-first visual English vocabulary PWA with illustrated word cards, interactive perspective/direction/state scenes, FSRS-6 spaced repetition, and optional AI scene & semantic feedback.

## Highlights (v2.1)

- **Full-Library Day-1 Search & Offline-First**: Built on the pinned [`designfuchen/word-atlas@0f1bae41`](https://github.com/designfuchen/word-atlas/tree/0f1bae41fe5428f0f44781e60282525407b5ae46) snapshot (**7,298** upstream words, **13,739** stable `senseId`s, **14,596+** offline-audited examples) plus Layer 1 curated phrasal/contrast seeds (`pick up`, `drop off`, `run out of`, `level off`, `soaked`, `past`).
- **Single-Hand iOS Experience**: Warm editorial paper surface paired with Apple-inspired Liquid Glass floating controls (`<= 2` per card, automatic degradation under `prefers-reduced-transparency` / `prefers-contrast` / manual Solid Surface mode), Pointer Events vertical swipe-up, `300ms` post-reveal tap shield, and `visualViewport` keyboard avoidance.
- **Three Local Interactive Templates**:
  - **Role Handover (`transfer`)**: `lend / borrow`, `pick up / drop off`, `sell / buy` — constant physical item flow with clickable character hotspots & synced segmented bar.
  - **Direction & Boundary (`direction`)**: `toward / past / into` — interruptible motion paths & static reduced-motion endpoints.
  - **Before / After State (`state`)**: `run out of milk / paper`, `damp / soaked`, `level off` — interactive state toggle & side-by-side reduced-motion comparison.
- **Zero-Failure iOS Offline Audio & Protected Today Pack**: Custom Service Worker with full **HTTP `206 Partial Content` Range synthesis** from Cache Storage, singleton `<audio>` controller with monotonic `playToken`, and verified protected Today Pack caching.
- **Atomic IndexedDB + Deterministic Snapshot Undo + FSRS-6**: Single-transaction commits with `actionId` deduplication, `BroadcastChannel` multi-tab sync, O(1) multi-step Undo snapshots, v2.1 FSRS-6 tuning (no 10-min bounce on Day-1 first `Good`, intra-session single penalty), versioned JSON backup/merge with SHA-256 checksum, and traceable cross-scene recall metrics.
- **Private Cloudflare Worker (`/api/*` + `/media/v1/*`)**: Same-origin R2 media proxy, HMAC-SHA256 `HttpOnly` cookie pairing, KV-backed `X-Idempotency-Key` deduplication & `ctx.waitUntil()` disconnect recovery, plus a 40-case semantic feedback regression gate.

## Quick Start

```bash
npm install
npm run sync:upstream   # Sync pinned word-atlas@0f1bae41 dataset & showcase media
npm run build:data      # Compile 7,304 entries, sense-registry & offline cloze audit
npm run dev             # Launch local Vite dev server (http://localhost:5173)
```

## Verification & Testing

```bash
npm run typecheck       # Frontend + Cloudflare Worker TypeScript checks
npm test                # Vitest suite (FSRS, IDB transactions, SW 206 Range, 40-case feedback gate)
npm run build           # Production bundle
npm run test:e2e        # Playwright mobile E2E (390x844 & 440x956 iPhone viewports)
```

## Production Deployment (Cloudflare Pages + R2 + Worker)

1. Upload the full Word Atlas media set (37,501 WebP/MP3 files) to R2 under `media/v1/`:
   ```bash
   R2_BUCKET=lexilume-media WORD_ATLAS_DIR=/path/to/word-atlas/public/atlas npm run upload:r2
   ```
2. Configure `worker/wrangler.toml` with your R2 bucket, KV namespace, same-origin routes (`/api/*`, `/media/v1/*`), and secrets (`ACCESS_PASSPHRASE`, `SESSION_SECRET`, `LLM_API_KEY`).
3. Deploy the static Vite output (`dist/`) to Cloudflare Pages on the same domain.

## Attribution & License

- Application code: **MIT License**.
- Base dataset, illustrations, and recordings: **Word Atlas contributors — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)** (commit `0f1bae41fe5428f0f44781e60282525407b5ae46`). See [`docs/attribution.md`](docs/attribution.md) for full details and modification notes.
