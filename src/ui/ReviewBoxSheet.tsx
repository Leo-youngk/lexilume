import { BookmarkCheck, Check, Play, Trash2, X } from "lucide-react";
import type { LexiLumeCatalog } from "../data/catalog";
import type { CardProgress } from "../data/types";

interface Props {
  open: boolean;
  onClose: () => void;
  catalog: LexiLumeCatalog;
  cards: Map<string, CardProgress>;
  onStartReview: (dueOnly: boolean) => void;
  onRemoveFromReview: (senseId: string) => void;
}

/**
 * Dedicated optional Review Box ("复习本") sheet.
 * Learners explicitly save unfamiliar words here during continuous learning,
 * and enter blind-recall FSRS review ONLY when they choose to open it.
 */
export function ReviewBoxSheet({
  open,
  onClose,
  catalog,
  cards,
  onStartReview,
  onRemoveFromReview,
}: Props) {
  if (!open) return null;

  const now = Date.now();
  const savedItems = [...cards.values()]
    .filter((c) => c.inReviewBox)
    .sort((a, b) => (b.savedToReviewAt ?? b.updatedAt) - (a.savedToReviewAt ?? a.updatedAt));

  const dueCount = savedItems.filter((c) => !c.fsrs || c.fsrs.due <= now).length;

  return (
    <div className="sheet-backdrop" onClick={onClose} data-testid="review-box-sheet">
      <div className="sheet-panel full-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-header">
          <div>
            <h2 className="sheet-title">复习本</h2>
            <div style={{ fontSize: 12, color: "var(--ink-tertiary)", marginTop: 2 }}>
              只收你手动标记「不太会」的词，随时点进来再复习，不打扰主屏刷词
            </div>
          </div>
          <button
            type="button"
            className="icon-pill-btn subtle"
            aria-label="关闭复习本"
            onClick={onClose}
          >
            <X size={20} />
          </button>
        </div>

        <div className="sheet-body">
          {savedItems.length === 0 ? (
            <div className="done-card" style={{ padding: "40px 16px" }} data-testid="review-box-empty">
              <BookmarkCheck size={38} color="var(--accent)" />
              <h3 style={{ margin: 0, fontSize: 20 }}>复习本还是空的</h3>
              <p>
                在主屏轻松刷词时，遇到记不牢或想开口练的词，点一下左下方「不太会 · 存复习」就会自动收进这里。
              </p>
              <button type="button" className="primary-cta" style={{ maxWidth: 240 }} onClick={onClose}>
                回去继续刷词
              </button>
            </div>
          ) : (
            <>
              <section
                className="example-box"
                style={{ display: "flex", flexDirection: "column", gap: 10 }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <strong style={{ fontSize: 15 }}>共存入 {savedItems.length} 个词</strong>
                  <span style={{ fontSize: 13, color: "var(--accent)", fontWeight: 600 }}>
                    {dueCount > 0 ? `${dueCount} 个已到期` : "目前均已巩固"}
                  </span>
                </div>

                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="primary-cta"
                    style={{ flex: 1, minWidth: 160 }}
                    data-testid="start-review-box-btn"
                    onClick={() => {
                      onClose();
                      onStartReview(dueCount > 0);
                    }}
                  >
                    <Play size={17} />
                    <span>
                      {dueCount > 0
                        ? `开始盲测复习 (${dueCount})`
                        : `全部重练一遍 (${savedItems.length})`}
                    </span>
                  </button>

                  {dueCount > 0 && dueCount < savedItems.length && (
                    <button
                      type="button"
                      className="secondary-chip-btn"
                      style={{ minHeight: 52, padding: "0 14px" }}
                      onClick={() => {
                        onClose();
                        onStartReview(false);
                      }}
                    >
                      全部 ({savedItems.length})
                    </button>
                  )}
                </div>
              </section>

              <section style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: "var(--ink-secondary)" }}>
                  已存词条（点右侧可随时移出）
                </div>
                {savedItems.map((prog) => {
                  const ref = catalog.bySenseId.get(prog.senseId);
                  const isDue = !prog.fsrs || prog.fsrs.due <= now;
                  const nextDays = prog.fsrs
                    ? Math.max(1, Math.round((prog.fsrs.due - now) / (24 * 60 * 60 * 1000)))
                    : 0;
                  return (
                    <div
                      key={prog.senseId}
                      className="list-item"
                      data-testid={`review-box-item-${ref?.entryId || prog.senseId}`}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 700, fontSize: 16 }}>
                          {ref?.word || prog.senseId}
                          <span
                            className="pos-chip"
                            style={{
                              marginLeft: 8,
                              color: isDue ? "var(--accent)" : "var(--good)",
                              background: isDue ? "var(--accent-soft)" : "var(--good-soft)",
                            }}
                          >
                            {isDue ? "待复习" : `${nextDays} 天后`}
                          </span>
                        </div>
                        <div style={{ fontSize: 13, color: "var(--ink-secondary)", marginTop: 2 }}>
                          {ref?.zh || "已存义项"}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="secondary-chip-btn"
                        aria-label={`移出复习本 ${ref?.word || ""}`}
                        data-testid={`remove-review-item-${ref?.entryId || prog.senseId}`}
                        onClick={() => onRemoveFromReview(prog.senseId)}
                      >
                        <Check size={14} />
                        <span>已会</span>
                      </button>
                    </div>
                  );
                })}
              </section>

              {savedItems.length >= 2 && (
                <div style={{ fontSize: 12, color: "var(--ink-tertiary)", textAlign: "center", paddingTop: 4 }}>
                  <Trash2 size={12} style={{ verticalAlign: "-1px", marginRight: 4 }} />
                  在复习模式下点「想起来了」会自动按 FSRS 拉长间隔，彻底掌握后点「已会」即可移出。
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
