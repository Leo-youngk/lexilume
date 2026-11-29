import { useState } from "react";
import { AlertTriangle, CheckCircle2, Flag, RotateCcw, Send, X } from "lucide-react";
import type { LexiLumeCatalog } from "../data/catalog";
import type { AttemptRecord, PersonalCard } from "../data/types";
import type { LexiLumeDB } from "../engine/db";
import {
  generateOrReuseScene,
  resolvePersonalExpression,
  submitFreeExpressionAttempt,
} from "../ai/client";
import type { FeedbackResponseV1, ScenePayloadV1 } from "../schemas/scene";
import { auditSentenceCloze } from "../engine/cloze";
import { useVisualViewportKeyboard } from "./useVisualViewport";

/* ============================================================================
 * 1. Add Personal Expression Sheet (＋表达, Section 07, A08)
 * ========================================================================== */

interface AddExprProps {
  open: boolean;
  onClose: () => void;
  database: LexiLumeDB;
  catalog: LexiLumeCatalog;
  aiEnabled: boolean;
  onSelectExistingSense: (senseId: string) => void;
  onSavedPersonalCard: (card: PersonalCard) => void;
}

export function AddExpressionSheet({
  open,
  onClose,
  database,
  catalog,
  aiEnabled,
  onSelectExistingSense,
  onSavedPersonalCard,
}: AddExprProps) {
  const [chineseText, setChineseText] = useState("");
  const [manualMode, setManualMode] = useState(false);
  const [word, setWord] = useState("");
  const [zhDef, setZhDef] = useState("");
  const [exampleEn, setExampleEn] = useState("");
  const [exampleZh, setExampleZh] = useState("");
  const [busy, setBusy] = useState(false);
  const [requestId, setRequestId] = useState<string | undefined>();
  const [notice, setNotice] = useState<string | undefined>();
  const [candidates, setCandidates] = useState<Array<{ senseId: string; word: string; zh: string }>>([]);

  const { keyboardInset } = useVisualViewportKeyboard(open);

  if (!open) return null;

  const handleResolve = async (retrySameRequest = false) => {
    if (!chineseText.trim() || busy) return;
    setBusy(true);
    setNotice(undefined);
    try {
      const res = await resolvePersonalExpression({
        database,
        catalog,
        chineseText,
        existingRequestId: retrySameRequest ? requestId : undefined,
        aiEnabled,
      });
      setRequestId(res.requestId);
      setCandidates(res.candidates ?? []);
      setNotice(res.notice);
      if (res.mode === "ai_resolved") {
        onSavedPersonalCard(res.personalCard);
        setWord(res.personalCard.word);
        setZhDef(res.personalCard.zh);
        setExampleEn(res.personalCard.exampleEn);
        setExampleZh(res.personalCard.exampleZh);
      } else {
        setZhDef(chineseText.trim());
        setExampleZh(chineseText.trim());
      }
    } finally {
      setBusy(false);
    }
  };

  const handleManualSave = async () => {
    if (!word.trim() || !exampleEn.trim()) {
      setNotice("请至少填写英文表达与一条例句。");
      return;
    }
    const now = Date.now();
    const id = requestId || `manual_${now.toString(36)}`;
    const senseId = `user:${id}`;
    const audit = auditSentenceCloze(exampleEn.trim(), word.trim(), {
      separable: word.trim().includes(" "),
    });
    const card: PersonalCard = {
      senseId,
      word: word.trim(),
      pos: "phr.",
      zh: (zhDef || chineseText || word).trim(),
      enDef: "",
      exampleEn: exampleEn.trim(),
      exampleZh: (exampleZh || chineseText || zhDef).trim(),
      clozeSpans: audit.clozeSpans,
      originalPromptZh: (chineseText || zhDef || word).trim(),
      status: "ready",
      requestId: id,
      createdAt: now,
      updatedAt: now,
    };
    await database.putPersonalCard(card);
    onSavedPersonalCard(card);
    onClose();
  };

  return (
    <div className="sheet-backdrop" onClick={onClose} data-testid="add-expression-sheet">
      <div
        className="sheet-panel"
        style={keyboardInset > 0 ? { marginBottom: keyboardInset } : undefined}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-header">
          <h2 className="sheet-title">＋ 添加个人表达</h2>
          <button type="button" className="icon-pill-btn subtle" aria-label="关闭" onClick={onClose}>
            <X size={20} />
          </button>
        </div>

        <div className="sheet-body">
          <label>
            <div style={{ fontSize: 13, color: "var(--ink-secondary)", marginBottom: 6 }}>
              从一句想说的中文开始（离线也会先存本地草稿）
            </div>
            <input
              type="text"
              className="text-input"
              data-testid="add-expression-input"
              placeholder="例如：我来取快递 / 昨天我向同事借了充电器"
              value={chineseText}
              onChange={(e) => setChineseText(e.target.value)}
            />
          </label>

          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              className="primary-cta"
              data-testid="save-expression-btn"
              disabled={busy || !chineseText.trim()}
              onClick={() => handleResolve(false)}
            >
              {busy ? "正在保存与匹配..." : "保存并匹配表达"}
            </button>
            {requestId && (
              <button
                type="button"
                className="icon-pill-btn"
                aria-label="按原任务重试"
                disabled={busy}
                onClick={() => handleResolve(true)}
              >
                <RotateCcw size={16} />
                <span>重试</span>
              </button>
            )}
          </div>

          {notice && (
            <div style={{ fontSize: 13, color: "var(--ink-secondary)", lineHeight: 1.45 }}>
              {notice}
            </div>
          )}

          {candidates.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ fontSize: 13, fontWeight: 600 }}>词库中已有的对应义项（直接复用）：</div>
              {candidates.map((c) => (
                <button
                  key={c.senseId}
                  type="button"
                  className="list-item"
                  onClick={() => {
                    onSelectExistingSense(c.senseId);
                    onClose();
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 700 }}>{c.word}</div>
                    <div style={{ fontSize: 13, color: "var(--ink-secondary)" }}>{c.zh}</div>
                  </div>
                  <span style={{ fontSize: 13, color: "var(--accent)", fontWeight: 600 }}>直接学习</span>
                </button>
              ))}
            </div>
          )}

          <button
            type="button"
            className="secondary-chip-btn"
            style={{ alignSelf: "flex-start" }}
            onClick={() => setManualMode((v) => !v)}
          >
            {manualMode ? "收起手动填写" : "离线 / 无模型：手动填写英文与例句"}
          </button>

          {manualMode && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <input
                type="text"
                className="text-input"
                placeholder="英文表达（如 pick up）"
                value={word}
                onChange={(e) => setWord(e.target.value)}
              />
              <input
                type="text"
                className="text-input"
                placeholder="中文释义（如 去取；领取）"
                value={zhDef}
                onChange={(e) => setZhDef(e.target.value)}
              />
              <textarea
                className="text-area"
                placeholder="英文例句（如 I'm here to pick up a package.）"
                value={exampleEn}
                onChange={(e) => setExampleEn(e.target.value)}
              />
              <input
                type="text"
                className="text-input"
                placeholder="例句中文译文"
                value={exampleZh}
                onChange={(e) => setExampleZh(e.target.value)}
              />
              <button
                type="button"
                className="primary-cta"
                data-testid="manual-save-card-btn"
                onClick={handleManualSave}
              >
                立即生成个人词卡
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * 2. Switch Scene Sheet (换个场景, Section 08, A16)
 * ========================================================================== */

interface SwitchSceneProps {
  open: boolean;
  onClose: () => void;
  database: LexiLumeDB;
  senseId: string;
  word: string;
  zhDef: string;
  aiEnabled: boolean;
  onSceneReady: (scene: ScenePayloadV1, notice?: string) => void;
}

export function SwitchSceneSheet({
  open,
  onClose,
  database,
  senseId,
  word,
  zhDef,
  aiEnabled,
  onSceneReady,
}: SwitchSceneProps) {
  const [contextZh, setContextZh] = useState("");
  const [busy, setBusy] = useState(false);
  const { keyboardInset } = useVisualViewportKeyboard(open);

  if (!open) return null;

  const submit = async () => {
    if (!contextZh.trim() || busy) return;
    setBusy(true);
    try {
      const res = await generateOrReuseScene({
        database,
        senseId,
        word,
        zhDef,
        contextZh: contextZh.trim(),
        aiEnabled,
      });
      onSceneReady(res.scene, res.fromCache ? "已命中本地缓存场景（零额外推理）。" : res.notice);
      setContextZh("");
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sheet-backdrop" onClick={onClose} data-testid="switch-scene-sheet">
      <div
        className="sheet-panel"
        style={keyboardInset > 0 ? { marginBottom: keyboardInset } : undefined}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-header">
          <h2 className="sheet-title">换个场景 · {word}</h2>
          <button type="button" className="icon-pill-btn subtle" aria-label="关闭" onClick={onClose}>
            <X size={20} />
          </button>
        </div>

        <div className="sheet-body">
          <div style={{ fontSize: 13, color: "var(--ink-secondary)", lineHeight: 1.5 }}>
            输入一行生活场景，保持同一义项（{zhDef}），生成并缓存新题面。原场景可随时一键切回。
          </div>
          <input
            type="text"
            className="text-input"
            data-testid="switch-scene-input"
            placeholder="例如：昨天我向同事借了一个充电器"
            value={contextZh}
            onChange={(e) => setContextZh(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && submit()}
          />
          <button
            type="button"
            className="primary-cta"
            data-testid="switch-scene-submit"
            disabled={busy || !contextZh.trim()}
            onClick={submit}
          >
            {busy ? "正在生成并缓存..." : "切换到这个新场景"}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * 3. Free Expression Input & Semantic Feedback Sheet (我来说一句, Section 09, A17–A20)
 * ========================================================================== */

interface FreeSpeakProps {
  open: boolean;
  onClose: () => void;
  database: LexiLumeDB;
  senseId: string;
  targetWord: string;
  scene: ScenePayloadV1;
  afterReveal: boolean;
  aiEnabled: boolean;
  onTriggerReversedPreview: (show: boolean) => void;
}

export function FreeSpeakSheet({
  open,
  onClose,
  database,
  senseId,
  targetWord,
  scene,
  afterReveal,
  aiEnabled,
  onTriggerReversedPreview,
}: FreeSpeakProps) {
  const [userText, setUserText] = useState("");
  const [busy, setBusy] = useState(false);
  const [latestAttempt, setLatestAttempt] = useState<AttemptRecord | null>(null);
  const [feedback, setFeedback] = useState<FeedbackResponseV1 | null>(null);
  const { keyboardInset } = useVisualViewportKeyboard(open);

  if (!open) return null;

  const submit = async () => {
    if (!userText.trim() || busy) return;
    setBusy(true);
    try {
      const res = await submitFreeExpressionAttempt({
        database,
        senseId,
        targetWord,
        scene,
        userText,
        afterReveal,
        aiEnabled,
      });
      setLatestAttempt(res.attempt);
      setFeedback(res.feedback);
      if (res.feedback.meaning === "reversed" && scene.template === "transfer") {
        onTriggerReversedPreview(true);
        window.setTimeout(() => onTriggerReversedPreview(false), 2600);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRejectFeedback = async () => {
    if (!latestAttempt) return;
    const updated: AttemptRecord = {
      ...latestAttempt,
      feedbackRejected: true,
      updatedAt: Date.now(),
    };
    await database.putAttempt(updated);
    setLatestAttempt(updated);
  };

  const meaningBadge = (m: FeedbackResponseV1["meaning"]) => {
    if (m === "match") return "语义准确";
    if (m === "reversed") return "方向 / 含义相反";
    if (m === "partial") return "部分到位 · 可更精确";
    return "待自评确认";
  };

  const targetBadge = (t: FeedbackResponseV1["targetUse"]) => {
    if (t === "target_sense") return `已用出目标表达 (${targetWord})`;
    if (t === "valid_alternative") return "有效替代表达（语义正例）";
    return `尚未体现 ${targetWord}`;
  };

  return (
    <div className="sheet-backdrop" onClick={onClose} data-testid="free-speak-sheet">
      <div
        className="sheet-panel"
        style={keyboardInset > 0 ? { marginBottom: keyboardInset } : undefined}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-header">
          <h2 className="sheet-title">我来说一句</h2>
          <button type="button" className="icon-pill-btn subtle" aria-label="关闭" onClick={onClose}>
            <X size={20} />
          </button>
        </div>

        <div className="sheet-body">
          <div style={{ fontSize: 14, fontWeight: 500, lineHeight: 1.5 }}>
            {scene.promptZh}
          </div>
          <div style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
            表达练习独立记录，不会改变本题 FSRS 复习到期时间。支持键盘输入或系统语音听写。
          </div>

          <textarea
            className="text-area"
            data-testid="free-speak-input"
            placeholder={`试着用英文说出这个场景（目标表达：${targetWord}）`}
            value={userText}
            onChange={(e) => setUserText(e.target.value)}
          />

          <button
            type="button"
            className="primary-cta"
            data-testid="free-speak-submit"
            disabled={busy || !userText.trim()}
            onClick={submit}
          >
            <Send size={16} />
            <span>{busy ? "正在评估语义..." : "提交这句话"}</span>
          </button>

          {feedback && (
            <div className={`feedback-card ${feedback.meaning}`} data-testid="feedback-card">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <strong style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 15 }}>
                  {feedback.meaning === "match" ? (
                    <CheckCircle2 size={18} color="var(--good)" />
                  ) : (
                    <AlertTriangle size={18} color="var(--again)" />
                  )}
                  {meaningBadge(feedback.meaning)}
                </strong>
                <span style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-secondary)" }}>
                  {targetBadge(feedback.targetUse)}
                </span>
              </div>

              <div style={{ fontSize: 14, lineHeight: 1.5 }}>{feedback.explanationZh}</div>

              {feedback.quotedSpan && (
                <div style={{ fontSize: 13, color: "var(--ink-secondary)" }}>
                  对应片段：<code style={{ fontFamily: "var(--font-mono)" }}>{feedback.quotedSpan}</code>
                </div>
              )}

              {feedback.suggestedEn && (
                <div style={{ fontSize: 14, fontWeight: 600 }}>
                  参考表达：{feedback.suggestedEn}
                </div>
              )}

              <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
                <button
                  type="button"
                  className="secondary-chip-btn"
                  onClick={() => {
                    setUserText("");
                    setFeedback(null);
                  }}
                >
                  再说一次
                </button>
                {latestAttempt && !latestAttempt.feedbackRejected ? (
                  <button
                    type="button"
                    className="secondary-chip-btn"
                    data-testid="reject-feedback-btn"
                    onClick={handleRejectFeedback}
                  >
                    <Flag size={14} />
                    <span>反馈不合适</span>
                  </button>
                ) : (
                  <span style={{ fontSize: 12, color: "var(--ink-tertiary)", alignSelf: "center" }}>
                    已撤销该错因标签
                  </span>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
