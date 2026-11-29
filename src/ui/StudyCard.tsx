import { useEffect, useMemo, useRef, useState } from "react";
import {
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronUp,
  Info,
  MessageSquarePlus,
  RefreshCw,
  Sparkles,
  Volume2,
} from "lucide-react";
import type { Accent, CompiledEntry, SessionCardMode, WordRef } from "../data/types";
import { formatInflectionHint, splitByClozeSpans } from "../engine/cloze";
import type { ScenePayloadV1 } from "../schemas/scene";
import { SceneStage } from "../templates/SceneStage";
import { useCardSwipe } from "./useCardSwipe";

interface Props {
  senseId: string;
  entry: CompiledEntry;
  focusedRef?: WordRef | null;
  mode: SessionCardMode;
  revealed: boolean;
  inReviewBox: boolean;
  imageUrl: string | null;
  accent: Accent;
  audioPlaying: boolean;
  activeScene: ScenePayloadV1 | null;
  availableScenes: ScenePayloadV1[];
  activeViewId: string;
  exampleIndex: number;
  exAudioUrl: string | null;
  reversedPreview?: boolean;
  onSelectScene: (sceneId: string | null) => void;
  onSelectView: (viewId: string) => void;
  onToggleReveal: () => void;
  onPlayWordAudio: () => void;
  onPlaySentenceAudio: () => void;
  onAdvanceSwipe: () => void;
  onSaveToReview: () => void;
  onRemoveFromReview: () => void;
  onRate: (rating: "good" | "again") => void;
  onOpenSwitchScene: () => void;
  onOpenFreeSpeak: () => void;
  onOpenDetail: () => void;
  submitting: boolean;
}

/**
 * Primary single-hand iOS learning card.
 * - Learning stream (mode="new"): effortless swipe/next + 1-tap "不太会 · 存复习" into optional Review Box
 * - Review Box (mode="review"): spoiler-free blind recall -> reveal -> "再练一次 / 想起来了" (with 300ms tap shield)
 */
export function StudyCard({
  senseId,
  entry,
  focusedRef,
  mode,
  revealed,
  inReviewBox,
  imageUrl,
  accent,
  audioPlaying,
  activeScene,
  availableScenes,
  activeViewId,
  exampleIndex,
  exAudioUrl,
  reversedPreview,
  onSelectScene,
  onSelectView,
  onToggleReveal,
  onPlayWordAudio,
  onPlaySentenceAudio,
  onAdvanceSwipe,
  onSaveToReview,
  onRemoveFromReview,
  onRate,
  onOpenSwitchScene,
  onOpenFreeSpeak,
  onOpenDetail,
  submitting,
}: Props) {
  const [exiting, setExiting] = useState(false);
  const [ratingShieldActive, setRatingShieldActive] = useState(false);
  const shieldTimerRef = useRef<number | null>(null);

  const isReviewBlind = mode === "review" && !revealed;

  // 300ms post-reveal tap shield prevents double-tap from accidentally penetrating into Good/Again buttons (Section 04)
  useEffect(() => {
    if (mode === "review" && revealed) {
      setRatingShieldActive(true);
      if (shieldTimerRef.current) window.clearTimeout(shieldTimerRef.current);
      shieldTimerRef.current = window.setTimeout(() => setRatingShieldActive(false), 300);
    } else {
      setRatingShieldActive(false);
    }
    return () => {
      if (shieldTimerRef.current) window.clearTimeout(shieldTimerRef.current);
    };
  }, [senseId, mode, revealed]);

  useEffect(() => {
    setExiting(false);
  }, [senseId, mode]);

  const triggerSwipeAdvance = () => {
    if (submitting) return;
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      onAdvanceSwipe();
      return;
    }
    setExiting(true);
    window.setTimeout(() => {
      onAdvanceSwipe();
    }, 145);
  };

  const { dragY, isDragging, shouldSuppressClick, bindSwipe } = useCardSwipe({
    enabled: !submitting,
    onSwipeCommit: triggerSwipeAdvance,
  });

  // Resolve active sense (supports secondary senses like wa:leak:s2)
  const sense = useMemo(() => {
    return entry.senses.find((s) => s.senseId === senseId) ?? entry.senses[0];
  }, [entry, senseId]);

  // Resolve current displayed example (from active interactive scene view OR entry.ex[exampleIndex])
  const activeView = useMemo(() => {
    if (!activeScene) return null;
    return activeScene.views.find((v) => v.viewId === activeViewId) ?? activeScene.views[0] ?? null;
  }, [activeScene, activeViewId]);

  const fallbackExample = entry.ex[exampleIndex] ?? entry.ex[0];

  const sentenceEn = activeView?.en ?? fallbackExample?.en ?? "";
  const sentenceZh = activeView?.zh ?? fallbackExample?.zh ?? sense.zh;
  const clozeSpans: [number, number][] = activeView
    ? activeView.clozeSpans
    : (fallbackExample?.clozeSpans ?? []);
  const clozeSafe = activeView ? clozeSpans.length > 0 : !!fallbackExample?.clozeSafe;

  // Dynamic headword, IPA & definition when perspective switches (e.g. lend -> borrow, toward -> into!)
  const isAlternatePerspective = !!(focusedRef && focusedRef.senseId !== senseId);
  const displayedWord = activeView?.focusWord || focusedRef?.word || entry.w;
  const focusedZhParts = isAlternatePerspective ? focusedRef!.zh.match(/^([a-z.]+\.)\s*(.*)$/i) : null;
  const displayedPos = isAlternatePerspective ? (focusedZhParts?.[1] ?? sense.pos) : sense.pos;
  const displayedDefZh = isAlternatePerspective ? (focusedZhParts?.[2] ?? focusedRef!.zh) : sense.zh;
  const ipaText = isAlternatePerspective
    ? (focusedRef!.ipa || "")
    : (accent === "us" ? entry.us || entry.uk : entry.uk || entry.us);

  const segments = useMemo(
    () => splitByClozeSpans(sentenceEn, clozeSpans),
    [sentenceEn, clozeSpans],
  );
  const matchedTargets = useMemo(
    () => segments.filter((s) => s.isTarget).map((s) => s.text),
    [segments],
  );
  const inflectionHint = formatInflectionHint(displayedWord, matchedTargets);

  const handleStageTap = () => {
    if (shouldSuppressClick() || submitting) return;
    onToggleReveal();
  };

  return (
    <article
      className={`study-card ${isDragging ? "dragging" : ""} ${exiting ? "exiting" : ""}`}
      style={
        isDragging && dragY !== 0
          ? {
              transform: `translateY(${dragY}px) scale(${1 - Math.min(0.03, Math.abs(dragY) / 3600)})`,
              opacity: Math.max(0.75, 1 - Math.abs(dragY) / 420),
            }
          : undefined
      }
      data-testid="study-card"
      data-sense-id={senseId}
      data-mode={mode}
      data-revealed={String(revealed)}
      {...bindSwipe}
    >
      {/* Layer 1: Top Visual Scene Stage */}
      <SceneStage
        imageUrl={imageUrl}
        imageVerified={sense.imageMatch === "verified_primary"}
        scene={activeScene}
        activeViewId={activeView?.viewId ?? ""}
        onSelectView={onSelectView}
        confidential={isReviewBlind}
        word={displayedWord}
        zhFallbackCue={activeScene?.promptZh || sense.zh}
        accent={accent}
        audioPlaying={audioPlaying}
        onPlayAudio={onPlayWordAudio}
        reversedPreview={reversedPreview}
        onStageTap={handleStageTap}
      />

      {/* Layer 2: Solid Editorial Reading Plane */}
      <div className="reading-surface">
        {isReviewBlind ? (
          /* Review Unrevealed State — Strictly hides target English word & spoilers (A22) */
          <>
            <div className="reading-scroll" data-scrollable="true">
              <div className="blind-cue-card" data-testid="review-blind-cue">
                {clozeSafe && sentenceEn ? (
                  <p className="blind-cue-prompt">
                    {segments.map((seg, i) =>
                      seg.isTarget ? (
                        <span
                          key={i}
                          className="cloze-blank"
                          aria-label="待回忆的目标表达"
                        >
                          _____
                        </span>
                      ) : (
                        <span key={i}>{seg.text}</span>
                      ),
                    )}
                  </p>
                ) : (
                  <p className="blind-cue-prompt">
                    {activeScene?.promptZh || `如何用英语表达：「${sense.zh}」？`}
                  </p>
                )}
                <p className="blind-cue-zh">
                  {activeScene?.promptZh || sentenceZh}
                </p>
              </div>
            </div>

            <div className="thumb-zone">
              <div className="swipe-hint-line">上滑安静略过 · 点图或下方按钮核对答案</div>
              <button
                type="button"
                className="primary-cta"
                data-testid="reveal-answer-btn"
                onClick={() => !shouldSuppressClick() && onToggleReveal()}
              >
                核对答案
              </button>
            </div>
          </>
        ) : (
          /* New Word State OR Review Revealed State */
          <>
            <div className="reading-header" onClick={handleStageTap}>
              <div className="headword-row">
                <h1 className="headword" data-testid="card-headword">
                  {displayedWord}
                </h1>
                {mode === "review" && inflectionHint && (
                  <span className="inflection-badge" data-testid="inflection-badge">
                    {inflectionHint}
                  </span>
                )}
              </div>

              <div className="ipa-row">
                {displayedPos && <span className="pos-chip">{displayedPos}</span>}
                {ipaText && <span>{ipaText}</span>}
                {!isAlternatePerspective && entry.senses.length > 1 && (
                  <span>· 共 {entry.senses.length} 个义项</span>
                )}
              </div>

              <p className="definition-zh" data-testid="card-definition">
                {displayedDefZh}
              </p>
            </div>

            {/* Independent Scrollable Explanation & Example Zone */}
            <div className="reading-scroll" data-scrollable="true">
              {mode === "new" && !revealed ? (
                <button
                  type="button"
                  className="expand-toggle-bar"
                  data-testid="expand-example-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleReveal();
                  }}
                >
                  <span>点图或此处查看例句与用法</span>
                  <ChevronDown size={18} />
                </button>
              ) : (
                <div className="example-box" data-testid="example-box">
                  <p className="example-en" data-testid="example-en">
                    {segments.map((seg, i) =>
                      seg.isTarget ? (
                        <span key={i} className="target-highlight">
                          {seg.text}
                        </span>
                      ) : (
                        <span key={i}>{seg.text}</span>
                      ),
                    )}
                  </p>
                  <p className="example-zh">{sentenceZh}</p>

                  {/* Scene Switcher pills if multiple curated/AI scenes exist (supports switching back to original) */}
                  {availableScenes.length > 0 && (
                    <div className="scene-switcher-strip">
                      <button
                        type="button"
                        className={`scene-mini-pill ${activeScene === null ? "active" : ""}`}
                        onClick={() => onSelectScene(null)}
                      >
                        原词条例句
                      </button>
                      {availableScenes.map((sc, idx) => (
                        <button
                          key={sc.sceneId}
                          type="button"
                          className={`scene-mini-pill ${activeScene?.sceneId === sc.sceneId ? "active" : ""}`}
                          onClick={() => onSelectScene(sc.sceneId)}
                        >
                          {sc.source === "ai" ? `新场景 ${idx + 1}` : sc.views[0]?.labelZh.split("·")[0]?.trim() || `场景 ${idx + 1}`}
                        </button>
                      ))}
                    </div>
                  )}

                  {/* AI & Secondary Controls tucked cleanly inside expanded example area */}
                  <div className="ai-action-row">
                    {exAudioUrl && (
                      <button
                        type="button"
                        className="secondary-chip-btn"
                        aria-label="播放例句朗读"
                        onClick={onPlaySentenceAudio}
                      >
                        <Volume2 size={15} />
                        <span>听例句</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="secondary-chip-btn"
                      data-testid="switch-scene-btn"
                      onClick={onOpenSwitchScene}
                    >
                      <RefreshCw size={15} />
                      <span>换个场景</span>
                    </button>
                    <button
                      type="button"
                      className="secondary-chip-btn"
                      data-testid="free-speak-btn"
                      onClick={onOpenFreeSpeak}
                    >
                      <MessageSquarePlus size={15} />
                      <span>我来说一句</span>
                    </button>
                    <button
                      type="button"
                      className="secondary-chip-btn"
                      data-testid="detail-btn"
                      onClick={onOpenDetail}
                    >
                      <Info size={15} />
                      <span>详情</span>
                    </button>
                    {mode === "new" ? (
                      <button
                        type="button"
                        className="secondary-chip-btn"
                        aria-label="收起例句"
                        onClick={onToggleReveal}
                      >
                        <ChevronUp size={15} />
                        <span>收起</span>
                      </button>
                    ) : (
                      inReviewBox && (
                        <button
                          type="button"
                          className="secondary-chip-btn"
                          data-testid="remove-from-review-chip"
                          onClick={onRemoveFromReview}
                        >
                          <Check size={15} />
                          <span>已掌握 · 移出复习本</span>
                        </button>
                      )
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Bottom Thumb Zone: Effortless Discovery + 1-Tap Save to Review Box (Learn) OR Two-Button FSRS Rating (Review Box) */}
            <div className="thumb-zone">
              {mode === "new" ? (
                <>
                  <div className="swipe-hint-line">
                    上滑直接看下一张 · 不太会的点左侧存进复习本
                  </div>
                  <div className="rating-row">
                    <button
                      type="button"
                      className="rate-btn save-review"
                      data-testid="save-review-btn"
                      disabled={submitting}
                      onClick={onSaveToReview}
                    >
                      <BookmarkPlus size={17} />
                      <span>{inReviewBox ? "已在复习本" : "不太会 · 存复习"}</span>
                    </button>
                    <button
                      type="button"
                      className="primary-cta"
                      style={{ minHeight: 54 }}
                      data-testid="next-card-btn"
                      disabled={submitting}
                      onClick={triggerSwipeAdvance}
                    >
                      <span>下一张</span>
                      <Sparkles size={17} />
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="swipe-hint-line">揭晓前，我想起来了吗？（上滑可略过不计分）</div>
                  <div className="rating-row">
                    <button
                      type="button"
                      className="rate-btn again"
                      data-testid="rate-again-btn"
                      disabled={submitting || ratingShieldActive}
                      onClick={() => onRate("again")}
                    >
                      再练一次
                    </button>
                    <button
                      type="button"
                      className="rate-btn good"
                      data-testid="rate-good-btn"
                      disabled={submitting || ratingShieldActive}
                      onClick={() => onRate("good")}
                    >
                      想起来了
                    </button>
                  </div>
                </>
              )}
            </div>
          </>
        )}
      </div>
    </article>
  );
}
