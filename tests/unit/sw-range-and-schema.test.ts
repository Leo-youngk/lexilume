import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { validateOrDowngradeScene } from "../../src/schemas/scene";
import { parseByteRangeHeader, synthesizeRangeResponse } from "../../src/sw/rangeHelper";

const ROOT = path.resolve(import.meta.dirname, "../..");

describe("Invalid AI scene downgrade (A21) & SW 206 Range audio synthesis (A23)", () => {
  it("downgrades invalid template, nonexistent actor, or untrusted URL cleanly to dialogue card (A21)", () => {
    const maliciousRaw = {
      schemaVersion: 1,
      sceneId: "bad_scene",
      senseId: "wa:borrow:s0",
      template: "transfer",
      source: "ai",
      promptZh: "向同事借充电器",
      assetRef: { imageId: "https://evil.example/xss.svg", version: "1" },
      facts: {
        kind: "transfer",
        eventType: "loan",
        from: "A",
        to: "GHOST_ACTOR",
        item: "charger",
        actors: { A: "同事", B: "我" },
      },
      views: [{ viewId: "v1", labelZh: "借", blindLabelZh: "A", en: "I borrowed a charger.", zh: "我借了充电器。", clozeSpans: [] }],
      defaultViewId: "v1",
    };

    const res = validateOrDowngradeScene(maliciousRaw, {
      sceneId: "fallback_1",
      senseId: "wa:borrow:s0",
      promptZh: "向同事借充电器",
      en: "I borrowed a charger from my coworker.",
      zh: "我向同事借了充电器。",
    });

    expect(res.downgraded).toBe(true);
    expect(res.scene.template).toBe("dialogue");
    expect(res.scene.assetRef).toBeUndefined();
    expect(res.scene.views[0].en).toBe("I borrowed a charger.");
  });

  it("synthesizes valid HTTP 206 Partial Content Range slices from real CC BY 4.0 MP3 (A23)", async () => {
    const mp3Path = path.join(ROOT, "public/media/v1/audio/us/leak.mp3");
    const bytes = fs.readFileSync(mp3Path);
    expect(bytes.byteLength).toBeGreaterThan(1000);

    // Safari iOS probe: Range: bytes=0-1
    const probeRes = await synthesizeRangeResponse(
      new Response(bytes, { headers: { "Content-Type": "audio/mpeg" } }),
      "bytes=0-1",
    );
    expect(probeRes.status).toBe(206);
    expect(probeRes.headers.get("Content-Range")).toBe(`bytes 0-1/${bytes.byteLength}`);
    expect(probeRes.headers.get("Content-Length")).toBe("2");
    expect(probeRes.headers.get("Accept-Ranges")).toBe("bytes");
    const probeBuf = new Uint8Array(await probeRes.arrayBuffer());
    expect(probeBuf[0]).toBe(bytes[0]);
    expect(probeBuf[1]).toBe(bytes[1]);

    // Suffix range: bytes=-256
    const suffixRes = await synthesizeRangeResponse(
      new Response(bytes, { headers: { "Content-Type": "audio/mpeg" } }),
      "bytes=-256",
    );
    expect(suffixRes.status).toBe(206);
    expect((await suffixRes.arrayBuffer()).byteLength).toBe(256);

    // Out-of-bounds range -> 416
    expect(parseByteRangeHeader("bytes=99999999-", bytes.byteLength)).toBeNull();
    const oobRes = await synthesizeRangeResponse(
      new Response(bytes, { headers: { "Content-Type": "audio/mpeg" } }),
      "bytes=99999999-",
    );
    expect(oobRes.status).toBe(416);
  });
});
