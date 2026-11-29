#!/usr/bin/env tsx
/**
 * Syncs pinned upstream Word Atlas (词光) commit 0f1bae41fe5428f0f44781e60282525407b5ae46
 * into local `.cache/word-atlas/` and downloads a small showcase set of CC BY 4.0
 * illustrations & audio files into `public/media/v1/` for offline local dev & E2E verification.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const UPSTREAM_REPO = "designfuchen/word-atlas";
export const UPSTREAM_COMMIT = "0f1bae41fe5428f0f44781e60282525407b5ae46";

const ROOT = path.resolve(import.meta.dirname, "..");
const CACHE_DIR = path.join(ROOT, ".cache", "word-atlas");
const MEDIA_DIR = path.join(ROOT, "public", "media", "v1");

const SHOWCASE_IDS = ["leak", "lend", "borrow", "spill", "damp", "toward", "into", "library", "sell", "buy"];

function ghApiJson<T>(endpoint: string): T {
  const out = execFileSync("gh", ["api", endpoint], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(out) as T;
}

function downloadBlobByDir(dirPath: string, fileName: string, destPath: string) {
  if (fs.existsSync(destPath) && fs.statSync(destPath).size > 0) {
    return;
  }
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const entries = ghApiJson<Array<{ name: string; sha: string; size: number }>>(
    `repos/${UPSTREAM_REPO}/contents/${dirPath}?ref=${UPSTREAM_COMMIT}`,
  );
  const item = entries.find((e) => e.name === fileName);
  if (!item) throw new Error(`Upstream file not found: ${dirPath}/${fileName}`);
  const blob = ghApiJson<{ content: string; encoding: string }>(
    `repos/${UPSTREAM_REPO}/git/blobs/${item.sha}`,
  );
  const buf = Buffer.from(blob.content.replace(/\n/g, ""), "base64");
  fs.writeFileSync(destPath, buf);
  console.log(`  downloaded ${dirPath}/${fileName} (${(buf.length / 1024).toFixed(1)} KB)`);
}

function downloadFileBase64(repoPath: string, destPath: string) {
  if (fs.existsSync(destPath) && fs.statSync(destPath).size > 0) {
    return;
  }
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  try {
    const file = ghApiJson<{ content?: string; encoding?: string }>(
      `repos/${UPSTREAM_REPO}/contents/${repoPath}?ref=${UPSTREAM_COMMIT}`,
    );
    if (!file.content) throw new Error("empty content");
    const buf = Buffer.from(file.content.replace(/\n/g, ""), "base64");
    fs.writeFileSync(destPath, buf);
    console.log(`  downloaded ${repoPath} (${(buf.length / 1024).toFixed(1)} KB)`);
  } catch (err) {
    console.warn(`  skipped missing asset ${repoPath}: ${(err as Error).message.split("\n")[0]}`);
  }
}

function main() {
  console.log(`Syncing pinned upstream ${UPSTREAM_REPO}@${UPSTREAM_COMMIT.slice(0, 8)}...`);
  fs.mkdirSync(CACHE_DIR, { recursive: true });

  downloadBlobByDir("data", "word-atlas.json", path.join(CACHE_DIR, "word-atlas.json"));
  downloadBlobByDir("public/atlas", "index.json", path.join(CACHE_DIR, "index.json"));

  const skipMedia = process.argv.includes("--no-media");
  if (!skipMedia) {
    console.log(`Fetching showcase media assets (${SHOWCASE_IDS.length} entries) for local dev & E2E...`);
    for (const id of SHOWCASE_IDS) {
      downloadFileBase64(`public/atlas/img/${id}.webp`, path.join(MEDIA_DIR, "img", `${id}.webp`));
      downloadFileBase64(`public/atlas/thumb/${id}.webp`, path.join(MEDIA_DIR, "thumb", `${id}.webp`));
      downloadFileBase64(`public/atlas/audio/us/${id}.mp3`, path.join(MEDIA_DIR, "audio", "us", `${id}.mp3`));
      downloadFileBase64(`public/atlas/audio/uk/${id}.mp3`, path.join(MEDIA_DIR, "audio", "uk", `${id}.mp3`));
      downloadFileBase64(`public/atlas/audio/ex/${id}.mp3`, path.join(MEDIA_DIR, "audio", "ex", `${id}.mp3`));
    }
  }

  console.log("Upstream sync complete.");
}

main();
