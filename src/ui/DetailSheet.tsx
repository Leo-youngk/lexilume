import { Plus, X } from "lucide-react";
import type { AttemptRecord, CardProgress, CompiledEntry } from "../data/types";

interface Props {
  open: boolean;
  onClose: () => void;
  entry: CompiledEntry | null;
  activeSenseId: string;
  cards: Map<string, CardProgress>;
  attempts: AttemptRecord[];
  onPracticeSense: (senseId: string) => void;
}

/**
 * Secondary Word Detail sheet:
 * - Shows ALL senses (letting learner explicitly opt into secondary senses like leak -> "泄露秘密")
 * - Shows collocations, word family, synonyms/antonyms, usage tips/notes
 * - Lists scene-level expression attempt history
 */
export function DetailSheet({
  open,
  onClose,
  entry,
  activeSenseId,
  cards,
  attempts,
  onPracticeSense,
}: Props) {
  if (!open || !entry) return null;

  return (
    <div className="sheet-backdrop" onClick={onClose} data-testid="detail-sheet">
      <div className="sheet-panel" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-header">
          <div>
            <h2 className="sheet-title">{entry.w}</h2>
            <div style={{ fontSize: 12, color: "var(--ink-tertiary)", marginTop: 2 }}>
              {entry.cefr} · {entry.us || entry.uk} · {entry.layer === "atlas" ? "词光基线" : entry.layer === "curated" ? "策展短语" : "个人词卡"}
            </div>
          </div>
          <button type="button" className="icon-pill-btn subtle" aria-label="关闭" onClick={onClose}>
            <X size={20} />
          </button>
        </div>

        <div className="sheet-body">
          <section>
            <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>
              全部义项（共 {entry.senses.length} 个）
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {entry.senses.map((s) => {
                const isCurrent = s.senseId === activeSenseId;
                const prog = cards.get(s.senseId);
                return (
                  <div
                    key={s.senseId}
                    className="list-item"
                    style={isCurrent ? { borderColor: "var(--accent)" } : undefined}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 14, fontWeight: 600 }}>
                        <span className="pos-chip" style={{ marginRight: 6 }}>
                          {s.pos}
                        </span>
                        {s.zh}
                      </div>
                      {s.en && (
                        <div style={{ fontSize: 13, color: "var(--ink-secondary)", marginTop: 4 }}>
                          {s.en}
                        </div>
                      )}
                      <div style={{ fontSize: 12, color: "var(--ink-tertiary)", marginTop: 4 }}>
                        {s.imageMatch === "verified_primary"
                          ? "插画匹配已核对"
                          : s.hasScene
                            ? "含独立语境场景"
                            : "抽象/次要义项：复习优先用语境提示，不混用主图"}
                      </div>
                    </div>
                    {!isCurrent && (
                      <button
                        type="button"
                        className="secondary-chip-btn"
                        data-testid={`optin-sense-${s.senseIndex}`}
                        onClick={() => {
                          onPracticeSense(s.senseId);
                          onClose();
                        }}
                      >
                        <Plus size={14} />
                        <span>{prog ? "练习" : "加入"}</span>
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          {entry.tip && (
            <section className="example-box">
              <div style={{ fontSize: 12, fontWeight: 700, color: "var(--ink-tertiary)", marginBottom: 4 }}>
                用法提示
              </div>
              <div style={{ fontSize: 14, lineHeight: 1.5 }}>{entry.tip}</div>
              {entry.note && (
                <div style={{ fontSize: 13, color: "var(--warn)", marginTop: 6 }}>{entry.note}</div>
              )}
            </section>
          )}

          {entry.col.length > 0 && (
            <section>
              <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>常用搭配</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {entry.col.map((c, i) => (
                  <span key={i} className="scene-mini-pill">
                    {c.replace("｜", " · ")}
                  </span>
                ))}
              </div>
            </section>
          )}

          {(entry.syn.length > 0 || entry.ant.length > 0 || entry.fam.length > 0) && (
            <section style={{ fontSize: 13, color: "var(--ink-secondary)", display: "flex", flexDirection: "column", gap: 4 }}>
              {entry.fam.length > 0 && <div>词族：{entry.fam.join(" / ")}</div>}
              {entry.syn.length > 0 && <div>近义：{entry.syn.join(" / ")}</div>}
              {entry.ant.length > 0 && <div>反义：{entry.ant.join(" / ")}</div>}
            </section>
          )}

          {attempts.length > 0 && (
            <section>
              <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>
                我的自由表达记录（{attempts.length}）
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {attempts.slice(0, 8).map((a) => (
                  <div key={a.attemptId} className="list-item" style={{ flexDirection: "column", alignItems: "flex-start", gap: 4 }}>
                    <div style={{ fontSize: 14, fontWeight: 600 }}>{a.userText}</div>
                    <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
                      {a.scenePromptZh} · {a.feedback?.explanationZh || "已记录"}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
