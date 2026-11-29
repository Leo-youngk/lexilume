import { useState } from "react";
import { RotateCcw } from "lucide-react";
import type { ScenePayloadV1 } from "../schemas/scene";

interface Props {
  scene: ScenePayloadV1;
  activeViewId: string;
  onSelectView: (viewId: string) => void;
  confidential: boolean;
}

/**
 * Template 3: Before / After State (前后状态)
 * Visualizes visible change in level, moisture, or trend:
 * - container (milk carton / pipe leak / juice cup)
 * - tray (printer paper tray depleted to 0)
 * - moisture (towel damp vs soaked & dripping)
 * - trend (rising curve that levels off flat)
 * Renders side-by-side static comparison automatically under prefers-reduced-motion.
 */
export function StateTemplate({ scene, activeViewId, onSelectView, confidential }: Props) {
  const [phase, setPhase] = useState<"before" | "after">("after");
  const facts = scene.facts.kind === "state" ? scene.facts : null;

  const reducedMotion =
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

  if (!facts) return null;

  const hasTwoViews = scene.views.length > 1;
  const effectivePhase: "before" | "after" = hasTwoViews
    ? activeViewId === scene.views[0].viewId
      ? "before"
      : "after"
    : phase;

  const level = effectivePhase === "before" ? facts.levelBefore : facts.levelAfter;
  const beforeLabel = confidential ? "变化前" : facts.beforeLabelZh;
  const afterLabel = confidential ? "变化后" : facts.afterLabelZh;

  const toggleOrReplay = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (hasTwoViews && !confidential) {
      const next = effectivePhase === "before" ? scene.views[1].viewId : scene.views[0].viewId;
      onSelectView(next);
      return;
    }
    setPhase((p) => (p === "before" ? "after" : "before"));
  };

  return (
    <div className="template-canvas" data-template="state" data-phase={effectivePhase}>
      <span className="scene-tag-chip">
        {facts.entity} · {effectivePhase === "before" ? beforeLabel : afterLabel}
      </span>

      {reducedMotion ? (
        /* Reduced-motion side-by-side before/after comparison */
        <svg
          className="template-svg"
          viewBox="0 0 380 250"
          role="img"
          aria-label={`${facts.entity}前后状态并列对比：${beforeLabel}到${afterLabel}`}
        >
          <rect width="380" height="250" fill="var(--bg-scene)" />
          <g>
            <rect x="34" y="64" width="136" height="116" rx="14" fill="var(--bg-elevated)" stroke="var(--border-hairline)" />
            <text x="102" y="88" textAnchor="middle" fontSize="12" fontWeight="600" fill="var(--ink-secondary)">
              {beforeLabel}
            </text>
            <rect x="66" y="104" width="72" height="52" rx="8" fill="var(--bg-subtle)" stroke="var(--border-strong)" />
            <rect
              x="68"
              y={104 + (50 * (100 - facts.levelBefore)) / 100}
              width="68"
              height={(50 * facts.levelBefore) / 100}
              rx="6"
              fill="var(--accent)"
              opacity="0.7"
            />
          </g>
          <text x="190" y="128" textAnchor="middle" fontSize="18" fontWeight="700" fill="var(--accent)">
            →
          </text>
          <g>
            <rect x="210" y="64" width="136" height="116" rx="14" fill="var(--bg-elevated)" stroke="var(--accent)" strokeWidth="1.5" />
            <text x="278" y="88" textAnchor="middle" fontSize="12" fontWeight="700" fill="var(--accent)">
              {afterLabel}
            </text>
            <rect x="242" y="104" width="72" height="52" rx="8" fill="var(--bg-subtle)" stroke="var(--border-strong)" />
            <rect
              x="244"
              y={104 + (50 * (100 - facts.levelAfter)) / 100}
              width="68"
              height={(50 * facts.levelAfter) / 100}
              rx="6"
              fill={facts.levelAfter === 0 ? "var(--again)" : "var(--accent)"}
            />
          </g>
        </svg>
      ) : (
        <svg
          className="template-svg"
          viewBox="0 0 380 250"
          role="img"
          aria-label={`${facts.entity}状态演示：${effectivePhase === "before" ? beforeLabel : afterLabel}`}
        >
          <rect width="380" height="250" fill="var(--bg-scene)" />

          {facts.variant === "trend" ? (
            /* Trend line: rises sharply then flattens (level off) */
            <g>
              <line x1="52" y1="176" x2="328" y2="176" stroke="var(--border-strong)" strokeWidth="1.5" />
              <line x1="52" y1="68" x2="52" y2="176" stroke="var(--border-strong)" strokeWidth="1.5" />
              <path
                d={
                  effectivePhase === "before"
                    ? "M 58 164 L 122 126 L 182 88"
                    : "M 58 164 L 122 126 L 182 88 L 320 88"
                }
                fill="none"
                stroke="var(--accent)"
                strokeWidth="4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              {effectivePhase === "after" && (
                <circle cx="320" cy="88" r="7" fill="var(--accent)" />
              )}
            </g>
          ) : facts.variant === "moisture" ? (
            /* Towel moisture contrast: damp spot vs soaked & dripping */
            <g>
              <rect
                x="118"
                y="62"
                width="144"
                height="104"
                rx="14"
                fill="var(--bg-elevated)"
                stroke="var(--border-strong)"
                strokeWidth="2"
              />
              <rect
                x="122"
                y={66 + ((96 * (100 - level)) / 100)}
                width="136"
                height={(96 * level) / 100}
                rx="10"
                fill="var(--accent)"
                opacity={effectivePhase === "after" ? 0.55 : 0.25}
                style={{ transition: "all 240ms cubic-bezier(0.25, 0.9, 0.3, 1)" }}
              />
              {effectivePhase === "after" && (
                <>
                  <circle cx="152" cy="182" r="5" fill="var(--accent)" />
                  <circle cx="192" cy="190" r="6" fill="var(--accent)" />
                  <circle cx="228" cy="180" r="4.5" fill="var(--accent)" />
                </>
              )}
              <text x="190" y="118" textAnchor="middle" fontSize="14" fontWeight="700" fill="var(--ink-primary)">
                含水量 {level}%
              </text>
            </g>
          ) : (
            /* Container / Tray depletion meter (milk / paper / leak) */
            <g>
              <rect
                x="130"
                y="56"
                width="120"
                height="122"
                rx="16"
                fill="var(--bg-elevated)"
                stroke={level === 0 ? "var(--again)" : "var(--border-strong)"}
                strokeWidth="2"
              />
              <rect
                x="136"
                y={62 + ((110 * (100 - level)) / 100)}
                width="108"
                height={(110 * level) / 100}
                rx="10"
                fill="var(--accent)"
                opacity="0.34"
                style={{ transition: "all 260ms cubic-bezier(0.25, 0.9, 0.3, 1)" }}
              />
              <text
                x="190"
                y="124"
                textAnchor="middle"
                fontSize="24"
                fontWeight="700"
                fill={level === 0 ? "var(--again)" : "var(--ink-primary)"}
              >
                {level}%
              </text>
              <text
                x="190"
                y="148"
                textAnchor="middle"
                fontSize="12"
                fill="var(--ink-secondary)"
              >
                {effectivePhase === "before" ? beforeLabel : afterLabel}
              </text>
            </g>
          )}
        </svg>
      )}

      {/* Bottom segmented toggle or before/after replay pill */}
      {!confidential && (
        <div className="glass-segment-wrap" onClick={(e) => e.stopPropagation()}>
          {hasTwoViews ? (
            <div className="glass-segment" role="tablist" aria-label="切换前后状态">
              {scene.views.map((v) => (
                <button
                  key={v.viewId}
                  type="button"
                  role="tab"
                  aria-selected={v.viewId === activeViewId}
                  className={`glass-segment-btn ${v.viewId === activeViewId ? "active" : ""}`}
                  onClick={() => onSelectView(v.viewId)}
                >
                  {v.labelZh}
                </button>
              ))}
            </div>
          ) : (
            <div className="glass-segment" role="group" aria-label="状态前后切换">
              <button
                type="button"
                className={`glass-segment-btn ${effectivePhase === "before" ? "active" : ""}`}
                onClick={() => setPhase("before")}
              >
                变化前
              </button>
              <button
                type="button"
                className={`glass-segment-btn ${effectivePhase === "after" ? "active" : ""}`}
                onClick={() => setPhase("after")}
              >
                变化后
              </button>
              <button
                type="button"
                className="glass-segment-btn"
                aria-label="重播状态变化"
                onClick={toggleOrReplay}
              >
                <RotateCcw size={14} />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
