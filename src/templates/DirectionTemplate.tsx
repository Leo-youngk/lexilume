import { useEffect, useState } from "react";
import type { ScenePayloadV1 } from "../schemas/scene";

interface Props {
  scene: ScenePayloadV1;
  activeViewId: string;
  onSelectView: (viewId: string) => void;
  confidential: boolean;
}

/**
 * Template 2: Direction & Boundary Path (方向路径)
 * Visualizes mover relative to landmark & entry boundary:
 * - toward: approaches direction, stops before boundary (direction only)
 * - past: moves alongside landmark and continues beyond without crossing boundary
 * - into: crosses boundary into landmark interior
 * Interruptible on rapid pill taps; static clear start/end markers in reduced-motion.
 */
export function DirectionTemplate({ scene, activeViewId, onSelectView, confidential }: Props) {
  const [animPhase, setAnimPhase] = useState(1);

  const facts = scene.facts.kind === "direction" ? scene.facts : null;
  const activeView = scene.views.find((v) => v.viewId === activeViewId) ?? scene.views[0];
  const activeMode =
    facts?.modes.find((m) => m.viewId === activeView.viewId)?.pathType ?? "toward";

  const reducedMotion =
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

  useEffect(() => {
    if (reducedMotion) {
      setAnimPhase(1);
      return;
    }
    setAnimPhase(0);
    const raf = requestAnimationFrame(() => setAnimPhase(1));
    return () => cancelAnimationFrame(raf);
  }, [activeMode, activeView.viewId, reducedMotion]);

  if (!facts) return null;

  const pathGeometry: Record<
    "toward" | "past" | "into",
    { d: string; endX: number; endY: number; caption: string }
  > = {
    toward: {
      d: "M 54 148 L 154 128",
      endX: 154,
      endY: 128,
      caption: "朝向目标（未跨边界）",
    },
    past: {
      d: "M 54 166 Q 190 164 328 166",
      endX: 328,
      endY: 166,
      caption: "从外侧经过（不进入）",
    },
    into: {
      d: "M 54 132 L 194 114 L 254 114",
      endX: 254,
      endY: 114,
      caption: "跨过边界进入内部",
    },
  };

  const geo = pathGeometry[activeMode];

  return (
    <div className="template-canvas" data-template="direction" data-path={activeMode}>
      <span className="scene-tag-chip">
        {confidential ? "观察路线与入口边界" : geo.caption}
      </span>

      <svg
        className="template-svg"
        viewBox="0 0 380 250"
        role="img"
        aria-label={
          confidential
            ? `方向路径示意图：从起点相对${facts.landmark}的移动路线`
            : `${facts.mover}相对于${facts.landmark}（${geo.caption}）`
        }
      >
        <rect width="380" height="250" fill="var(--bg-scene)" />

        {/* Landmark building box */}
        <rect
          x="196"
          y="58"
          width="130"
          height="92"
          rx="14"
          fill="var(--bg-elevated)"
          stroke="var(--border-strong)"
          strokeWidth="2"
        />
        <text
          x="261"
          y="86"
          textAnchor="middle"
          fontSize="14"
          fontWeight="700"
          fill="var(--ink-primary)"
        >
          {facts.landmark}
        </text>
        <text
          x="261"
          y="104"
          textAnchor="middle"
          fontSize="11"
          fill="var(--ink-tertiary)"
        >
          室内区域
        </text>

        {/* Explicit Entry Boundary line */}
        <line
          x1="196"
          y1="88"
          x2="196"
          y2="138"
          stroke="var(--accent)"
          strokeWidth="4"
          strokeDasharray="5 4"
          strokeLinecap="round"
        />
        <text
          x="196"
          y="48"
          textAnchor="middle"
          fontSize="11"
          fontWeight="600"
          fill="var(--accent)"
        >
          {facts.boundary}
        </text>

        {/* Start point */}
        <circle cx="54" cy={activeMode === "past" ? 166 : activeMode === "into" ? 132 : 148} r="7" fill="var(--ink-tertiary)" />
        <text
          x="54"
          y={activeMode === "past" ? 188 : 172}
          textAnchor="middle"
          fontSize="11"
          fill="var(--ink-secondary)"
        >
          起点
        </text>

        {/* Predefined Route */}
        <path
          d={geo.d}
          fill="none"
          stroke="var(--accent)"
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeDasharray="320"
          strokeDashoffset={animPhase === 1 ? 0 : 320}
          style={{
            transition: reducedMotion ? "none" : "stroke-dashoffset 280ms cubic-bezier(0.25, 0.9, 0.3, 1)",
          }}
        />

        {/* Mover endpoint dot */}
        <circle
          cx={geo.endX}
          cy={geo.endY}
          r="10"
          fill="var(--accent)"
          stroke="var(--bg-elevated)"
          strokeWidth="3"
        />
        <text
          x={geo.endX}
          y={geo.endY + 24}
          textAnchor="middle"
          fontSize="11.5"
          fontWeight="700"
          fill="var(--accent)"
        >
          终点
        </text>
      </svg>

      {!confidential && scene.views.length > 1 && (
        <div className="glass-segment-wrap" onClick={(e) => e.stopPropagation()}>
          <div className="glass-segment" role="tablist" aria-label="切换方向路径">
            {scene.views.map((v) => (
              <button
                key={v.viewId}
                type="button"
                role="tab"
                aria-selected={v.viewId === activeView.viewId}
                className={`glass-segment-btn ${v.viewId === activeView.viewId ? "active" : ""}`}
                onClick={() => onSelectView(v.viewId)}
              >
                {v.labelZh}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
