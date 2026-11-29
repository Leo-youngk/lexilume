#!/usr/bin/env tsx
/**
 * Incremental bulk uploader for Word Atlas CC BY 4.0 media assets (37,501 files)
 * into Cloudflare R2 under prefix `media/v1/` with immutable Cache-Control headers.
 *
 * Usage:
 *   R2_BUCKET=lexilume-media WORD_ATLAS_DIR=../word-atlas/public/atlas npm run upload:r2 -- --dry-run
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const CONTENT_TYPES: Record<string, string> = {
  ".webp": "image/webp",
  ".mp3": "audio/mpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

const SUBDIRS = ["img", "thumb", "audio/uk", "audio/us", "audio/ex", "audio/ex2"];

function walkMedia(baseDir: string): Array<{ relPath: string; absPath: string; contentType: string }> {
  const out: Array<{ relPath: string; absPath: string; contentType: string }> = [];
  for (const sub of SUBDIRS) {
    const dir = path.join(baseDir, sub);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      const absPath = path.join(dir, name);
      if (!fs.statSync(absPath).isFile()) continue;
      const ext = path.extname(name).toLowerCase();
      const contentType = CONTENT_TYPES[ext];
      if (!contentType) continue;
      out.push({ relPath: `${sub}/${name}`, absPath, contentType });
    }
  }
  return out;
}

function main() {
  const bucket = process.env.R2_BUCKET || "lexilume-media";
  const srcDir = process.env.WORD_ATLAS_DIR;
  const dryRun = process.argv.includes("--dry-run");

  if (!srcDir || !fs.existsSync(srcDir)) {
    console.error("Set WORD_ATLAS_DIR to a local checkout of word-atlas/public/atlas.");
    process.exit(1);
  }

  const files = walkMedia(srcDir);
  console.log(`Discovered ${files.length} media files in ${srcDir} targeting R2 bucket "${bucket}" (dryRun=${dryRun}).`);

  if (dryRun) {
    console.log("Sample keys:", files.slice(0, 5).map((f) => `media/v1/${f.relPath}`));
    return;
  }

  let uploaded = 0;
  for (const file of files) {
    const key = `media/v1/${file.relPath}`;
    execFileSync(
      "npx",
      [
        "wrangler",
        "r2",
        "object",
        "put",
        `${bucket}/${key}`,
        "--file",
        file.absPath,
        "--content-type",
        file.contentType,
        "--cache-control",
        "public, max-age=31536000, immutable",
      ],
      { stdio: "inherit" },
    );
    uploaded++;
    if (uploaded % 200 === 0) {
      console.log(`Uploaded ${uploaded}/${files.length}...`);
    }
  }
  console.log(`Completed uploading ${uploaded} immutable objects to ${bucket}/media/v1/.`);
}

main();
