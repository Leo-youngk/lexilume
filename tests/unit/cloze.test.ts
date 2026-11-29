import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { auditSentenceCloze, formatInflectionHint, splitByClozeSpans } from "../../src/engine/cloze";

const ROOT = path.resolve(import.meta.dirname, "../..");

describe("Cloze engine & A01/A09 dataset integrity", () => {
  it("handles irregular inflections like spill -> spilled and lend -> lent", () => {
    const res = auditSentenceCloze("I spilled orange juice all over my clean shirt.", "spill");
    expect(res.clozeSafe).toBe(true);
    expect(res.matchedText).toEqual(["spilled"]);
    expect(formatInflectionHint("spill", res.matchedText)).toBe("spill → spilled");

    const lendRes = auditSentenceCloze("I lent her the book.", "lend");
    expect(lendRes.clozeSafe).toBe(true);
    expect(lendRes.matchedText).toEqual(["lent"]);
    expect(formatInflectionHint("lend", lendRes.matchedText)).toBe("lend → lent");
  });

  it("handles separable phrasal verbs like 'pick the package up' (A09)", () => {
    const res = auditSentenceCloze(
      "Could you pick the package up from the front desk?",
      "pick up",
      { separable: true },
    );
    expect(res.clozeSafe).toBe(true);
    expect(res.clozeSpans).toHaveLength(2);
    expect(res.matchedText).toEqual(["pick", "up"]);

    const segs = splitByClozeSpans(
      "Could you pick the package up from the front desk?",
      res.clozeSpans,
    );
    expect(segs.filter((s) => s.isTarget).map((s) => s.text)).toEqual(["pick", "up"]);
  });

  it("flags duplicate occurrence spoilers so review automatically switches to context prompt (A09)", () => {
    const res = auditSentenceCloze(
      "The pipe has a leak and water started to leak everywhere.",
      "leak",
    );
    expect(res.clozeSafe).toBe(false);
    expect(res.leakReason).toBe("duplicate_occurrence");
  });

  it("validates compiled full 7,298-word index, zero duplicate IDs, and sense-registry (A01)", () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(ROOT, "public/data/manifest.json"), "utf8"),
    );
    const index = JSON.parse(
      fs.readFileSync(path.join(ROOT, "public/data/index.json"), "utf8"),
    );
    const registry = JSON.parse(
      fs.readFileSync(path.join(ROOT, "data/sense-registry.json"), "utf8"),
    );

    expect(manifest.counts.upstreamWords).toBe(7298);
    expect(manifest.counts.curatedWords).toBe(6);
    expect(manifest.counts.multiSenseWords).toBe(4608);
    expect(manifest.counts.curatedScenes).toBe(20);
    expect(index.rows.length).toBe(7304);

    const entryIds = new Set<string>();
    const senseIds = new Set<string>();
    for (const row of index.rows as Array<[string, string]>) {
      expect(senseIds.has(row[0])).toBe(false);
      expect(entryIds.has(row[1])).toBe(false);
      senseIds.add(row[0]);
      entryIds.add(row[1]);
    }
    expect(registry.records.length).toBeGreaterThanOrEqual(13739);

    // Verify leak secondary abstract sense has imageMatch !== verified_primary (A09)
    const leakRow = index.rows.find((r: [string, string]) => r[1] === "leak");
    expect(leakRow).toBeTruthy();
    const leakChunk = JSON.parse(
      fs.readFileSync(path.join(ROOT, `public/data/entries/${leakRow[9]}.json`), "utf8"),
    );
    const leakEntry = leakChunk.find((e: { entryId: string }) => e.entryId === "leak");
    expect(leakEntry.senses[0].imageMatch).toBe("verified_primary");
    expect(leakEntry.senses[2].imageMatch).toBe("unverified");
  });
});
