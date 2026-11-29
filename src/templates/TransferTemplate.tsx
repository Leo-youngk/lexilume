import type { ScenePayloadV1 } from "../schemas/scene";

interface Props {
  scene: ScenePayloadV1;
  activeViewId: string;
  onSelectView: (viewId: string) => void;
  confidential: boolean;
  /** Optional temporary animation when learner reversed role direction in free-form input (Section 09) */
  reversedPreview?: boolean;
}

/**
 * Template 1: Role Handover / Transfer (角色交接)
 * Physical item flow ALWAYS moves left (from) -> right (to).
 * Tapping either character or the bottom segmented pill changes ONLY narrator spotlight & sentence.
 */
export function TransferTemplate({
  scene,
  activeViewId,
  onSelectView,
  confidential,
  reversedPreview,
}: Props) {
  if (scene.facts.kind !== "transfer") return null;
  const { from, to, actors, item, itemZh, eventType } = scene.facts;
  const activeView = scene.views.find((v) => v.viewId === activeViewId) ?? scene.views[0];
  const activeActorKey = activeView?.actorKey ?? from;

  const leftView = scene.views.find((v) => v.actorKey === from);
  const rightView = scene.views.find((v) => v.actorKey === to);

  const isLeftFocused = activeActorKey === from;
  const isRightFocused = activeActorKey === to;

  // In confidential unrevealed review, mask actor role hints that might spoil lend vs borrow
  const leftLabel = confidential ? "左侧人物" : actors[from];
  const rightLabel = confidential ? "右侧人物" : actors[to];
  const eventNote =
    eventType === "loan"
      ? "暂借 · 需归还"
      : eventType === "trade"
        ? "交易 · 含付款"
        : "交接";

  const handleActorClick = (targetViewId?: string) => (e: React.MouseEvent) => {
    e.stopPropagation();
    if (confidential || !targetViewId) return;
    onSelectView(targetViewId);
  };

  return (
    <div className="template-canvas" data-template="transfer">
      <span className="scene-tag-chip">
        {reversedPreview ? "演示作答方向（与题目相反）" : eventNote}
      </span>

      <svg
        className="template-svg"
        viewBox="0 0 380 250"
        role="img"
        aria-label={
          confidential
            ? `人物物品交接场景：物品从左侧传递到右侧`
            : `${actors[from]}将${itemZh || item}交给${actors[to]}`
        }
      >
        <defs>
          <linearGradient id="stageGlow" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--bg-scene)" />
            <stop offset="100%" stopColor="var(--bg-subtle)" />
          </linearGradient>
        </defs>
        <rect width="380" height="250" fill="url(#stageGlow)" />

        {/* Subtle floor line */}
        <line
          x1="36"
          y1="176"
          x2="344"
          y2="176"
          stroke="var(--border-strong)"
          strokeWidth="1.5"
          strokeDasharray="4 4"
        />

        {/* Constant physical item flow arrow: ALWAYS left -> right unless showing learner reversed preview */}
        <g>
          {reversedPreview ? (
            <>
              <path
                d="M 244 108 Q 190 76 136 108"
                fill="none"
                stroke="var(--again)"
                strokeWidth="3"
                strokeDasharray="6 4"
                strokeLinecap="round"
              />
              <polygon points="130,111 144,102 142,115" fill="var(--again)" />
            </>
          ) : (
            <>
              <path
                d="M 134 108 Q 190 76 246 108"
                fill="none"
                stroke="var(--accent)"
                strokeWidth="3"
                strokeLinecap="round"
              />
              <polygon points="252,111 238,102 240,115" fill="var(--accent)" />
            </>
          )}

          {/* Object badge floating on transfer arc */}
          <rect
            x="150"
            y="62"
            width="80"
            height="30"
            rx="15"
            fill="var(--bg-elevated)"
            stroke={reversedPreview ? "var(--again)" : "var(--accent)"}
            strokeWidth="1.5"
          />
          <text
            x="190"
            y="81"
            textAnchor="middle"
            fontSize="12.5"
            fontWeight="700"
            fill="var(--ink-primary)"
          >
            {itemZh || item}
          </text>
        </g>

        {/* Left Actor (Giver / From) */}
        <g opacity={isLeftFocused ? 1 : 0.48}>
          {isLeftFocused && (
            <circle
              cx="92"
              cy="118"
              r="46"
              fill="var(--accent-soft)"
              stroke="var(--accent)"
              strokeWidth="2"
            />
          )}
          <circle cx="92" cy="96" r="18" fill={isLeftFocused ? "var(--accent)" : "var(--ink-tertiary)"} />
          <path
            d="M 64 156 C 64 130, 120 130, 120 156 Z"
            fill={isLeftFocused ? "var(--accent)" : "var(--ink-tertiary)"}
          />
          <text
            x="92"
            y="194"
            textAnchor="middle"
            fontSize="12.5"
            fontWeight={isLeftFocused ? "700" : "500"}
            fill="var(--ink-primary)"
          >
            {leftLabel}
          </text>
        </g>

        {/* Right Actor (Receiver / To) */}
        <g opacity={isRightFocused ? 1 : 0.48}>
          {isRightFocused && (
            <circle
              cx="288"
              cy="118"
              r="46"
              fill="var(--accent-soft)"
              stroke="var(--accent)"
              strokeWidth="2"
            />
          )}
          <circle cx="288" cy="96" r="18" fill={isRightFocused ? "var(--accent)" : "var(--ink-tertiary)"} />
          <path
            d="M 260 156 C 260 130, 316 130, 316 156 Z"
            fill={isRightFocused ? "var(--accent)" : "var(--ink-tertiary)"}
          />
          <text
            x="288"
            y="194"
            textAnchor="middle"
            fontSize="12.5"
            fontWeight={isRightFocused ? "700" : "500"}
            fill="var(--ink-primary)"
          >
            {rightLabel}
          </text>
        </g>
      </svg>

      {/* Normalized interactive character hotspots (only active when not confidential) */}
      {!confidential && leftView && (
        <button
          type="button"
          className="hotspot-btn"
          style={{ left: "10%", top: "24%", width: "28%", height: "54%" }}
          aria-label={`切换视角至${leftLabel}`}
          aria-pressed={isLeftFocused}
          data-testid="hotspot-left"
          onClick={handleActorClick(leftView.viewId)}
        />
      )}
      {!confidential && rightView && (
        <button
          type="button"
          className="hotspot-btn"
          style={{ left: "62%", top: "24%", width: "28%", height: "54%" }}
          aria-label={`切换视角至${rightLabel}`}
          aria-pressed={isRightFocused}
          data-testid="hotspot-right"
          onClick={handleActorClick(rightView.viewId)}
        />
      )}

      {/* Synchronized bottom glass segmented pill (hidden during unrevealed review to prevent spoilers A22) */}
      {!confidential && scene.views.length > 1 && (
        <div className="glass-segment-wrap" onClick={(e) => e.stopPropagation()}>
          <div className="glass-segment" role="tablist" aria-label="切换叙述视角">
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
