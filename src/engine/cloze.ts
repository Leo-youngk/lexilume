/**
 * Offline & runtime cloze span generator and leak detector.
 * Supports irregular English inflections, separable phrasal verbs
 * (e.g. "pick the package up"), and multi-occurrence spoiler detection.
 */

const IRREGULAR = new Map<string, string[]>(
  (
    "arise arose arisen|awake awoke awoken|bear bore borne born|beat beat beaten|become became|" +
    "begin began begun beginning|bend bent|bet bet|bind bound|bite bit bitten|bleed bled|" +
    "blow blew blown|break broke broken|breed bred|bring brought|broadcast broadcast|" +
    "build built|burn burnt burned|burst burst|buy bought|catch caught|choose chose chosen|" +
    "cling clung|come came|cost cost|creep crept|cut cut cutting|deal dealt|dig dug|" +
    "do did done does|draw drew drawn|dream dreamt dreamed|drink drank drunk|drive drove driven|" +
    "eat ate eaten|fall fell fallen|feed fed|feel felt|fight fought|find found|flee fled|" +
    "fling flung|fly flew flown flies|forbid forbade forbidden|forget forgot forgotten|" +
    "forgive forgave forgiven|freeze froze frozen|get got gotten getting|give gave given|" +
    "go went gone goes|grind ground|grow grew grown|hang hung|have had has|hear heard|" +
    "hide hid hidden|hit hit hitting|hold held|hurt hurt|keep kept|kneel knelt|" +
    "know knew known|lay laid|lead led|lean leant leaned|leap leapt leaped|" +
    "learn learnt learned|leave left|lend lent|let let|lie lay lain|light lit|lose lost|" +
    "make made|mean meant|meet met|pay paid|prove proved proven|put put putting|" +
    "quit quit|read read|ride rode ridden|ring rang rung|rise rose risen|run ran running|" +
    "say said|see saw seen|seek sought|sell sold|send sent|set set|sew sewed sewn|" +
    "shake shook shaken|shed shed|shine shone|shoot shot|show showed shown|shrink shrank shrunk|" +
    "shut shut|sing sang sung|sink sank sunk|sit sat sitting|sleep slept|slide slid|" +
    "sling slung|speak spoke spoken|speed sped|spend spent|spill spilt spilled|" +
    "spin spun spinning|spy spied spies|mislead misled|spit spat|split split|spread spread|" +
    "spring sprang sprung|stand stood|steal stole stolen|stick stuck|sting stung|stink stank stunk|" +
    "stride strode|strike struck|string strung|strive strove striven|swear swore sworn|" +
    "sweep swept|swell swelled swollen|swim swam swum swimming|swing swung|take took taken|" +
    "teach taught|tear tore torn|tell told|think thought|throw threw thrown|tread trod trodden|" +
    "understand understood|undertake undertook undertaken|upset upset|wake woke woken|" +
    "wear wore worn|weave wove woven|weep wept|win won winning|wind wound|withdraw withdrew withdrawn|" +
    "write wrote written|be was were been is are am|child children|man men|woman women|" +
    "foot feet|tooth teeth|mouse mice|person people|good better best|bad worse worst|" +
    "far further farther furthest|level levelled leveled levelling leveling|" +
    "travel travelled traveled travelling traveling|cancel cancelled canceled"
  )
    .split("|")
    .map((row) => row.split(" "))
    .map(([base, ...forms]) => [base, forms] as const),
);

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function singleWordCorePattern(word: string): string {
  const w = word.trim().toLowerCase();
  const irregular = IRREGULAR.get(w);
  if (irregular) {
    const alts = [w, ...irregular].map(escapeRegExp).join("|");
    return `(?:${alts})(?:s|es|ed|ing)?`;
  }
  if (w.length <= 2) {
    return escapeRegExp(w);
  }
  const alts = new Set<string>([escapeRegExp(w)]);
  if (/[^aeiou]y$/.test(w)) {
    const base = escapeRegExp(w.slice(0, -1));
    alts.add(`${base}(?:y|ies|ied|ying)`);
  } else if (/e$/.test(w)) {
    const base = escapeRegExp(w.slice(0, -1));
    alts.add(`${base}(?:e|es|ed|ing|er|est)`);
  } else {
    const last = w.slice(-1);
    const doubled = /[^aeiou][aeiou][bdgmnprtl]$/.test(w) ? `${escapeRegExp(last)}?` : "";
    alts.add(`${escapeRegExp(w)}${doubled}(?:s|es|ed|ing|er|est)?`);
  }
  return `(?:${[...alts].join("|")})`;
}

export interface ClozeAuditResult {
  clozeSpans: [number, number][];
  matchedText: string[];
  clozeSafe: boolean;
  leakReason?: "not_found" | "duplicate_occurrence" | "too_short_context";
}

/**
 * Finds cloze spans for a headword or separable phrasal verb inside a sentence,
 * and checks whether the rest of the sentence still leaks the target word.
 */
export function auditSentenceCloze(
  sentence: string,
  headword: string,
  opts?: { separable?: boolean },
): ClozeAuditResult {
  const cleaned = headword.trim().toLowerCase();
  if (!cleaned || !sentence.trim()) {
    return { clozeSpans: [], matchedText: [], clozeSafe: false, leakReason: "not_found" };
  }

  const tokens = cleaned.split(/\s+/);
  let spans: [number, number][] = [];
  let matchedText: string[] = [];

  if (tokens.length === 1) {
    const re = new RegExp(`(?<![A-Za-z])(${singleWordCorePattern(tokens[0])})(?![A-Za-z])`, "gi");
    const matches = [...sentence.matchAll(re)];
    if (matches.length === 0) {
      return { clozeSpans: [], matchedText: [], clozeSafe: false, leakReason: "not_found" };
    }
    if (matches.length > 1) {
      // Mask first occurrence for reporting, but flag duplicate leak so review avoids spoiling.
      const first = matches[0];
      return {
        clozeSpans: [[first.index!, first.index! + first[0].length]],
        matchedText: [first[0]],
        clozeSafe: false,
        leakReason: "duplicate_occurrence",
      };
    }
    const m = matches[0];
    spans = [[m.index!, m.index! + m[0].length]];
    matchedText = [m[0]];
  } else {
    // Multi-word expression: first word may inflect (e.g., "ran out of", "picked up").
    const verbPart = singleWordCorePattern(tokens[0]);
    const restExact = tokens.slice(1).map(escapeRegExp).join("\\s+");

    // 1. Try contiguous phrase match first (e.g., "pick up a package", "ran out of milk")
    const contiguousRe = new RegExp(`(?<![A-Za-z])(${verbPart}\\s+${restExact})(?![A-Za-z])`, "gi");
    const contiguousMatches = [...sentence.matchAll(contiguousRe)];

    if (contiguousMatches.length === 1) {
      const m = contiguousMatches[0];
      spans = [[m.index!, m.index! + m[0].length]];
      matchedText = [m[0]];
    } else if (contiguousMatches.length > 1) {
      const m = contiguousMatches[0];
      return {
        clozeSpans: [[m.index!, m.index! + m[0].length]],
        matchedText: [m[0]],
        clozeSafe: false,
        leakReason: "duplicate_occurrence",
      };
    } else if (opts?.separable && tokens.length === 2) {
      // 2. Separable phrasal verb: allow 1-4 object words between verb and particle
      // e.g. "pick the package up" or "pick my new glasses up"
      const particle = escapeRegExp(tokens[1]);
      const sepRe = new RegExp(
        `(?<![A-Za-z])(${verbPart})((?:\\s+[A-Za-z'’-]+){1,4}\\s+)(${particle})(?![A-Za-z])`,
        "gi",
      );
      const sepMatches = [...sentence.matchAll(sepRe)];
      if (sepMatches.length === 0) {
        return { clozeSpans: [], matchedText: [], clozeSafe: false, leakReason: "not_found" };
      }
      if (sepMatches.length > 1) {
        const m = sepMatches[0];
        const vStart = m.index!;
        const vEnd = vStart + m[1].length;
        const pStart = vEnd + m[2].length;
        const pEnd = pStart + m[3].length;
        return {
          clozeSpans: [[vStart, vEnd], [pStart, pEnd]],
          matchedText: [m[1], m[3]],
          clozeSafe: false,
          leakReason: "duplicate_occurrence",
        };
      }
      const m = sepMatches[0];
      const vStart = m.index!;
      const vEnd = vStart + m[1].length;
      const pStart = vEnd + m[2].length;
      const pEnd = pStart + m[3].length;
      spans = [
        [vStart, vEnd],
        [pStart, pEnd],
      ];
      matchedText = [m[1], m[3]];
    } else {
      return { clozeSpans: [], matchedText: [], clozeSafe: false, leakReason: "not_found" };
    }

    // Secondary leak check: ensure the core verb doesn't appear again elsewhere outside spans
    const residual = maskSpansWithSpaces(sentence, spans);
    if (tokens[0].length >= 4) {
      const verbOnlyRe = new RegExp(`(?<![A-Za-z])(${verbPart})(?![A-Za-z])`, "i");
      if (verbOnlyRe.test(residual)) {
        return {
          clozeSpans: spans,
          matchedText,
          clozeSafe: false,
          leakReason: "duplicate_occurrence",
        };
      }
    }
  }

  // Context sanity check: ensure enough surrounding context exists
  const coveredChars = spans.reduce((sum, [s, e]) => sum + (e - s), 0);
  if (sentence.trim().length - coveredChars < 6) {
    return {
      clozeSpans: spans,
      matchedText,
      clozeSafe: false,
      leakReason: "too_short_context",
    };
  }

  return { clozeSpans: spans, matchedText, clozeSafe: true };
}

function maskSpansWithSpaces(text: string, spans: [number, number][]): string {
  const chars = [...text];
  for (const [start, end] of spans) {
    for (let i = start; i < end && i < chars.length; i++) {
      chars[i] = " ";
    }
  }
  return chars.join("");
}

export interface RenderedSegment {
  text: string;
  isTarget: boolean;
}

/**
 * Splits a sentence into ordered text/target segments from explicit clozeSpans.
 * Used both for masked cloze prompts (unrevealed review) and highlighted reveal views.
 */
export function splitByClozeSpans(
  sentence: string,
  clozeSpans: [number, number][],
): RenderedSegment[] {
  if (!clozeSpans.length) {
    return [{ text: sentence, isTarget: false }];
  }
  const sorted = [...clozeSpans]
    .filter(([s, e]) => s >= 0 && e > s && e <= sentence.length)
    .sort((a, b) => a[0] - b[0]);

  const segments: RenderedSegment[] = [];
  let cursor = 0;
  for (const [start, end] of sorted) {
    if (start < cursor) continue;
    if (start > cursor) {
      segments.push({ text: sentence.slice(cursor, start), isTarget: false });
    }
    segments.push({ text: sentence.slice(start, end), isTarget: true });
    cursor = end;
  }
  if (cursor < sentence.length) {
    segments.push({ text: sentence.slice(cursor), isTarget: false });
  }
  return segments;
}

/**
 * Formats revealed inflection mapping when surface form differs from lemma
 * (e.g. "spill" + ["spilled"] -> "spill → spilled").
 */
export function formatInflectionHint(lemma: string, matchedTargets: string[]): string | null {
  if (!matchedTargets.length) return null;
  const surface = matchedTargets.join(" ... ").trim();
  if (surface.toLowerCase() === lemma.trim().toLowerCase()) return null;
  return `${lemma} → ${surface}`;
}
