import type { FeedbackResponseV1, ScenePayloadV1 } from "../schemas/scene";

export interface FeedbackEvaluationInput {
  attemptId: string;
  targetSenseId: string;
  targetWord: string;
  userText: string;
  scene: ScenePayloadV1;
}

const NEGATION_RE = /\b(didn'?t|did\s+not|never|not|haven'?t|hasn'?t|wouldn'?t|couldn'?t|can'?t|cannot|won'?t)\b/i;

/**
 * Deterministic linguistic & semantic evaluator used for:
 * 1) Local offline development and graceful fallback when LLM is unavailable
 * 2) Baseline rule checks inside the Worker & 40-case regression suite (A17)
 *
 * Strictly separates:
 * - Semantic truth ("meaning": match / reversed / partial / uncertain)
 * - Target expression usage ("targetUse": target_sense / valid_alternative / not_shown)
 */
export function evaluateLearnerAttemptLocally(
  input: FeedbackEvaluationInput,
): FeedbackResponseV1 {
  const raw = input.userText.trim();
  const text = raw.replace(/[’‘]/g, "'").replace(/\s+/g, " ");
  const lower = text.toLowerCase();

  if (!text || text.length < 3 || !/[a-z]/i.test(text)) {
    return {
      schemaVersion: 1,
      attemptId: input.attemptId,
      meaning: "uncertain",
      targetUse: "not_shown",
      explanationZh: "未能识别完整的英文表达，请试着用一句完整英文描述这个场景。",
    };
  }

  // Reject negation contradicting an affirmative scene event
  if (NEGATION_RE.test(lower) && !/\bwithout\b/i.test(lower)) {
    return {
      schemaVersion: 1,
      attemptId: input.attemptId,
      meaning: "reversed",
      targetUse: "not_shown",
      errorType: "other",
      quotedSpan: text.match(NEGATION_RE)?.[0],
      explanationZh: "句子里包含否定表达，与画面中已经发生的动作相反。试着用肯定句再说一次。",
    };
  }

  // 1. Transfer template evaluation (borrow / lend / sell / buy / pick up / drop off)
  if (input.scene.facts.kind === "transfer") {
    return evaluateTransferAttempt(input, text, lower);
  }

  // 2. Direction template evaluation (toward / past / into)
  if (input.scene.facts.kind === "direction") {
    return evaluateDirectionAttempt(input, text, lower);
  }

  // 3. State template evaluation (run out of / damp / soaked / level off / leak / spill)
  if (input.scene.facts.kind === "state") {
    return evaluateStateAttempt(input, text, lower);
  }

  // 4. General dialogue / vocabulary evaluation
  return evaluateGeneralAttempt(input, text, lower);
}

function evaluateTransferAttempt(
  input: FeedbackEvaluationInput,
  text: string,
  lower: string,
): FeedbackResponseV1 {
  const { targetSenseId, attemptId, scene } = input;
  const facts = scene.facts.kind === "transfer" ? scene.facts : null;
  if (!facts) return evaluateGeneralAttempt(input, text, lower);

  const isBorrowTarget = targetSenseId.includes("borrow");
  const isLendTarget = targetSenseId.includes("lend");
  const isPickUpTarget = targetSenseId.includes("pick_up");
  const isDropOffTarget = targetSenseId.includes("drop_off");

  if (isBorrowTarget || isLendTarget) {
    const hasBorrow = /\b(borrow|borrowed|borrowing|borrows)\b/i.test(lower);
    const hasLend = /\b(lend|lent|lending|lends|loan|loaned)\b/i.test(lower);
    const hasVagueTransfer = /\b(got|get|took|take|had|have|used|use|gave|give)\b/i.test(lower);

    // Detect subject = learner ("I / we / me") vs other ("my coworker / colleague / she / he / friend")
    const learnerIsSubject = /^(yesterday,?\s*)?(i|we)\b/i.test(lower) || /\bi\s+(just\s+|recently\s+|yesterday\s+)?(borrow|borrowed|lend|lent|loaned|got|took|used)/i.test(lower);
    const otherIsSubject = /^(yesterday,?\s*)?(my\s+)?(coworker|colleague|friend|he|she|they|someone|a\s+coworker|a\s+colleague)\b/i.test(lower);

    // Check wrong preposition with borrow ("borrowed ... to" instead of "from")
    const wrongBorrowPrep = /\b(borrow|borrowed)\b[^.?!]*\b(to|for|by)\s+(my\s+)?(coworker|colleague|him|her|them|friend)\b/i.exec(text);
    if (hasBorrow && wrongBorrowPrep && learnerIsSubject && isBorrowTarget) {
      return {
        schemaVersion: 1,
        attemptId,
        meaning: "partial",
        targetUse: "target_sense",
        errorType: "wrong_preposition",
        quotedSpan: wrongBorrowPrep[0],
        explanationZh: "意思和借入方向对上了，但“向某人借”要用 borrow ... from someone，而不是 to/for。",
        suggestedEn: `I borrowed a ${facts.item} from my coworker.`,
      };
    }

    // Check wrong preposition with lend ("lent from" instead of "to")
    const wrongLendPrep = /\b(lend|lent)\b[^.?!]*\bfrom\b/i.exec(text);
    if (hasLend && wrongLendPrep) {
      return {
        schemaVersion: 1,
        attemptId,
        meaning: "partial",
        targetUse: isLendTarget ? "target_sense" : "valid_alternative",
        errorType: "wrong_preposition",
        quotedSpan: wrongLendPrep[0],
        explanationZh: "lend 表示借出，介词应搭配 to（lend something to someone），不能用 from。",
      };
    }

    // Target is BORROW (facts: A=other lends -> B=learner borrows)
    if (isBorrowTarget) {
      if (hasBorrow && learnerIsSubject) {
        return {
          schemaVersion: 1,
          attemptId,
          meaning: "match",
          targetUse: "target_sense",
          explanationZh: "语义准确，且准确用出了目标表达 borrow（借入方向正确）。",
        };
      }
      if (hasLend && otherIsSubject && /\b(me|us)\b/i.test(lower)) {
        return {
          schemaVersion: 1,
          attemptId,
          meaning: "match",
          targetUse: "valid_alternative",
          explanationZh: "含义完全正确！你用了交出者视角（lend）。可点“我”切回接收者视角，再试着用 borrow 说一次。",
          suggestedEn: `I borrowed a ${facts.item} from my coworker.`,
          learnerDirection: { from: facts.from, to: facts.to },
        };
      }
      if (hasLend && learnerIsSubject) {
        return {
          schemaVersion: 1,
          attemptId,
          meaning: "reversed",
          targetUse: "not_shown",
          errorType: "reversed_direction",
          quotedSpan: text.match(/\bi\s+\w*\s*(lend|lent|loaned)\b/i)?.[0],
          explanationZh: "句法成立，但角色方向说反了：I lent 表示“我借给对方”。本题是对方把物品交给你，试试用 borrow。",
          suggestedEn: `I borrowed a ${facts.item} from my coworker.`,
          learnerDirection: { from: facts.to, to: facts.from },
        };
      }
      if (hasBorrow && otherIsSubject) {
        return {
          schemaVersion: 1,
          attemptId,
          meaning: "reversed",
          targetUse: "not_shown",
          errorType: "reversed_direction",
          quotedSpan: text.match(/\b(coworker|colleague|he|she|friend)\s+\w*\s*(borrow|borrowed)\b/i)?.[0],
          explanationZh: "角色方向反了：这句变成“对方从你这里借”。本题是你向对方借用。",
          suggestedEn: `I borrowed a ${facts.item} from my coworker.`,
          learnerDirection: { from: facts.to, to: facts.from },
        };
      }
      if (hasVagueTransfer) {
        return {
          schemaVersion: 1,
          attemptId,
          meaning: "partial",
          targetUse: "not_shown",
          errorType: "underspecified",
          quotedSpan: text.match(/\b(got|get|took|take|had|have|used|use|gave|give)\b/i)?.[0],
          explanationZh: "来源说清了，但“借用（需要归还）还是直接拿/获赠”还不明确。试着用 borrow 点明暂借关系。",
          suggestedEn: `I borrowed a ${facts.item} from my coworker.`,
        };
      }
    }

    // Target is LEND (facts: A=learner lends -> B=other borrows)
    if (isLendTarget) {
      if (hasLend && learnerIsSubject) {
        return {
          schemaVersion: 1,
          attemptId,
          meaning: "match",
          targetUse: "target_sense",
          explanationZh: "语义与角色方向完全正确，准确用出了 lend（借出）。",
        };
      }
      if (hasBorrow && otherIsSubject && /\bfrom\s+(me|us)\b/i.test(lower)) {
        return {
          schemaVersion: 1,
          attemptId,
          meaning: "match",
          targetUse: "valid_alternative",
          explanationZh: "意思完全正确！你从收书人的视角用了 borrow。可点左侧角色，再用 lend 说一次。",
          suggestedEn: `I lent her the ${facts.item}.`,
          learnerDirection: { from: facts.from, to: facts.to },
        };
      }
      if (hasBorrow && learnerIsSubject) {
        return {
          schemaVersion: 1,
          attemptId,
          meaning: "reversed",
          targetUse: "not_shown",
          errorType: "reversed_direction",
          quotedSpan: text.match(/\bi\s+\w*\s*(borrow|borrowed)\b/i)?.[0],
          explanationZh: "角色方向说反了：I borrowed 表示“我向别人借”。本题是你把东西借给对方，应用 lend / lent。",
          suggestedEn: `I lent her the ${facts.item}.`,
          learnerDirection: { from: facts.to, to: facts.from },
        };
      }
      if (hasLend && otherIsSubject) {
        return {
          schemaVersion: 1,
          attemptId,
          meaning: "reversed",
          targetUse: "not_shown",
          errorType: "reversed_direction",
          explanationZh: "主语方向相反：这句成了对方借给你。试着以自己为主语用 lent。",
          learnerDirection: { from: facts.to, to: facts.from },
        };
      }
      if (hasVagueTransfer) {
        return {
          schemaVersion: 1,
          attemptId,
          meaning: "partial",
          targetUse: "not_shown",
          errorType: "underspecified",
          explanationZh: "表达了交出物品，但没说明“用完要归还”的暂借关系。试着用 lend / lent。",
        };
      }
    }
  }

  // Pick up vs Drop off
  if (isPickUpTarget || isDropOffTarget) {
    const hasPickUp = /\b(pick|picked|picking)\b[^.?!]{0,28}\bup\b/i.test(lower);
    const hasDropOff = /\b(drop|dropped|dropping)\b[^.?!]{0,28}\boff\b/i.test(lower);
    const hasCollect = /\b(collect|collected|get|fetch)\b/i.test(lower);
    const hasLeave = /\b(leave|left|deliver|send)\b/i.test(lower);

    if (isPickUpTarget) {
      if (hasPickUp) {
        return {
          schemaVersion: 1,
          attemptId,
          meaning: "match",
          targetUse: "target_sense",
          explanationZh: "表达自然准确，准确用出了 pick up（领取已备好的物品）。",
        };
      }
      if (hasDropOff) {
        return {
          schemaVersion: 1,
          attemptId,
          meaning: "reversed",
          targetUse: "not_shown",
          errorType: "reversed_direction",
          quotedSpan: text.match(/\bdrop\w*[^.?!]{0,20}\boff\b/i)?.[0],
          explanationZh: "动作方向相反：drop off 是把包裹送来放下/寄走，这里是要取走，应用 pick up。",
          suggestedEn: "I'm here to pick up a package.",
        };
      }
      if (hasCollect) {
        return {
          schemaVersion: 1,
          attemptId,
          meaning: "match",
          targetUse: "valid_alternative",
          explanationZh: "语义正确（collect/get 也能表达领取）。日常口语中也可以试试更地道的 pick up。",
          suggestedEn: "I'm here to pick up a package.",
        };
      }
    }

    if (isDropOffTarget) {
      if (hasDropOff) {
        return {
          schemaVersion: 1,
          attemptId,
          meaning: "match",
          targetUse: "target_sense",
          explanationZh: "准确用出了 drop off（顺路送到并放下）。",
        };
      }
      if (hasPickUp) {
        return {
          schemaVersion: 1,
          attemptId,
          meaning: "reversed",
          targetUse: "not_shown",
          errorType: "reversed_direction",
          explanationZh: "动作方向相反：pick up 是取走，把东西送来寄放应用 drop off。",
        };
      }
      if (hasLeave) {
        return {
          schemaVersion: 1,
          attemptId,
          meaning: "match",
          targetUse: "valid_alternative",
          explanationZh: "意思正确，口语中表达“顺路送去放下”也可以试试 drop off。",
        };
      }
    }
  }

  return evaluateGeneralAttempt(input, text, lower);
}

function evaluateDirectionAttempt(
  input: FeedbackEvaluationInput,
  text: string,
  lower: string,
): FeedbackResponseV1 {
  const { targetSenseId, attemptId } = input;
  const hasToward = /\b(toward|towards)\b/i.test(lower);
  const hasPast = /\b(past|passed\s+by|walked\s+by|went\s+by)\b/i.test(lower);
  const hasInto = /\b(into|entered|went\s+in|walked\s+in|stepped\s+in)\b/i.test(lower);

  if (targetSenseId.includes("toward")) {
    if (hasToward) {
      return {
        schemaVersion: 1,
        attemptId,
        meaning: "match",
        targetUse: "target_sense",
        explanationZh: "准确用出了 toward，清楚表达了“朝向但未必进入”的方向。",
      };
    }
    if (hasInto) {
      return {
        schemaVersion: 1,
        attemptId,
        meaning: "reversed",
        targetUse: "not_shown",
        errorType: "wrong_preposition",
        quotedSpan: text.match(/\b(into|entered)\b/i)?.[0],
        explanationZh: "边界关系不对：into 表示已经跨过入口进入内部，而本画面只是朝向目标移动，应用 toward。",
      };
    }
    if (hasPast) {
      return {
        schemaVersion: 1,
        attemptId,
        meaning: "reversed",
        targetUse: "not_shown",
        errorType: "wrong_preposition",
        explanationZh: "路线不对：past 是从旁边经过继续往前，画面是朝目标方向靠近（toward）。",
      };
    }
  }

  if (targetSenseId.includes("past")) {
    if (/\bpast\b/i.test(lower)) {
      return {
        schemaVersion: 1,
        attemptId,
        meaning: "match",
        targetUse: "target_sense",
        explanationZh: "准确用出了 past（从旁边经过且未进入）。",
      };
    }
    if (hasPast) {
      return {
        schemaVersion: 1,
        attemptId,
        meaning: "match",
        targetUse: "valid_alternative",
        explanationZh: "语义正确！也可以用更简洁的 walk/go past。",
      };
    }
    if (hasInto) {
      return {
        schemaVersion: 1,
        attemptId,
        meaning: "reversed",
        targetUse: "not_shown",
        errorType: "wrong_preposition",
        explanationZh: "进入边界说反了：into 表示进到里面去了，画面是从门外经过（past）。",
      };
    }
  }

  if (targetSenseId.includes("into")) {
    if (/\binto\b/i.test(lower)) {
      return {
        schemaVersion: 1,
        attemptId,
        meaning: "match",
        targetUse: "target_sense",
        explanationZh: "准确用出了 into（跨过边界进入内部）。",
      };
    }
    if (hasInto) {
      return {
        schemaVersion: 1,
        attemptId,
        meaning: "match",
        targetUse: "valid_alternative",
        explanationZh: "含义正确（表达了进入内部），也可以试试动词 + into 的搭配。",
      };
    }
    if (hasPast || hasToward) {
      return {
        schemaVersion: 1,
        attemptId,
        meaning: "reversed",
        targetUse: "not_shown",
        errorType: "wrong_preposition",
        explanationZh: "没有表达“跨过入口进入内部”，toward/past 都停留在外部，应用 into。",
      };
    }
  }

  return evaluateGeneralAttempt(input, text, lower);
}

function evaluateStateAttempt(
  input: FeedbackEvaluationInput,
  text: string,
  lower: string,
): FeedbackResponseV1 {
  const { targetSenseId, attemptId } = input;

  if (targetSenseId.includes("run_out_of")) {
    if (/\b(run|ran|running)\s+out\s+of\b/i.test(lower) || /\bran\s+out\b/i.test(lower)) {
      return {
        schemaVersion: 1,
        attemptId,
        meaning: "match",
        targetUse: "target_sense",
        explanationZh: "准确用出了 run out of，清晰表达存量归零。",
      };
    }
    if (/\b(out\s+of|no\s+\w+\s+left|empty|finished|used\s+up|all\s+gone)\b/i.test(lower)) {
      return {
        schemaVersion: 1,
        attemptId,
        meaning: "match",
        targetUse: "valid_alternative",
        explanationZh: "语义完全正确！也可以试试动词短语 run out of（例如 We ran out of milk.）。",
      };
    }
    if (/\b(full|plenty|bought|stocked)\b/i.test(lower)) {
      return {
        schemaVersion: 1,
        attemptId,
        meaning: "reversed",
        targetUse: "not_shown",
        errorType: "other",
        explanationZh: "状态说反了：画面是存量彻底用完归零，而不是装满/买来。",
      };
    }
  }

  if (targetSenseId.includes("spill")) {
    if (/\b(spill|spilled|spilt|spilling)\b/i.test(lower)) {
      return {
        schemaVersion: 1,
        attemptId,
        meaning: "match",
        targetUse: "target_sense",
        explanationZh: "准确用出了 spill，清楚表达液体意外洒出。",
      };
    }
    if (/\b(poured|dropped)\b/i.test(lower)) {
      return {
        schemaVersion: 1,
        attemptId,
        meaning: "partial",
        targetUse: "not_shown",
        errorType: "underspecified",
        explanationZh: "pour 通常是主动倒水，不如 spill 能体现“不小心洒出来”的意外感。",
      };
    }
  }

  if (targetSenseId.includes("leak")) {
    if (/\b(leak|leaked|leaking|leaks)\b/i.test(lower)) {
      return {
        schemaVersion: 1,
        attemptId,
        meaning: "match",
        targetUse: "target_sense",
        explanationZh: "准确用出了 leak，表达非常自然。",
      };
    }
    if (/\b(drip|dripping|water\s+is\s+coming\s+out)\b/i.test(lower)) {
      return {
        schemaVersion: 1,
        attemptId,
        meaning: "match",
        targetUse: "valid_alternative",
        explanationZh: "意思对上了，表达水管裂缝渗漏也可以直接用 leak。",
      };
    }
  }

  return evaluateGeneralAttempt(input, text, lower);
}

function evaluateGeneralAttempt(
  input: FeedbackEvaluationInput,
  text: string,
  lower: string,
): FeedbackResponseV1 {
  const targetTokens = input.targetWord.toLowerCase().split(/\s+/);
  const root = targetTokens[0].replace(/(e|y)$/, "");
  const hasRoot = root.length >= 3 && new RegExp(`\\b${root}[a-z]{0,5}\\b`, "i").test(lower);

  if (hasRoot && text.split(/\s+/).length >= 3) {
    return {
      schemaVersion: 1,
      attemptId: input.attemptId,
      meaning: "match",
      targetUse: "target_sense",
      explanationZh: `包含了目标表达 ${input.targetWord}，结构完整。可对照参考句核对搭配细节。`,
    };
  }

  return {
    schemaVersion: 1,
    attemptId: input.attemptId,
    meaning: "uncertain",
    targetUse: "not_shown",
    explanationZh: "当前语义难以仅靠本地规则完全判定，请对照下方参考表达自评或联网获取 AI 细评。",
    suggestedEn: input.scene.views[0]?.en,
  };
}
