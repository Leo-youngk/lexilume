import { useEffect, useState } from "react";
import { Volume2 } from "lucide-react";
import type { Accent } from "../data/types";
import type { ScenePayloadV1 } from "../schemas/scene";
import { DirectionTemplate } from "./DirectionTemplate";
import { StateTemplate } from "./StateTemplate";
import { TransferTemplate } from "./TransferTemplate";

interface Props {
  imageUrl: string | null;
  imageVerified: boolean;
  scene: ScenePayloadV1 | null;
  activeViewId: string;
  onSelectView: (viewId: string) => void;
  /** True during unrevealed review mode: hides audio button, target alt-text, and revealing labels (A22). */
  confidential: boolean;
  word: string;
  zhFallbackCue: string;
  accent: Accent;
  audioPlaying: boolean;
  onPlayAudio: () => void;
  reversedPreview?: boolean;
  onStageTap: () => void;
}

/**
 * Unified top visual stage rendering either:
 * 1) One of the 3 local interactive templates (transfer / direction / state)
 * 2) Illustrated CC BY 4.0 word card (with height-preserving offline/error fallback)
 * 3) Clean dialogue / context card for abstract or unverified-image senses (A09)
 */
export function SceneStage({
  imageUrl,
  imageVerified,
  scene,
  activeViewId,
  onSelectView,
  confidential,
  word,
  zhFallbackCue,
  accent,
  audioPlaying,
  onPlayAudio,
  reversedPreview,
  onStageTap,
}: Props) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [imageUrl, scene?.sceneId]);

  const showInteractiveTemplate =
    scene && (scene.template === "transfer" || scene.template === "direction" || scene.template === "state");

  const showIllustration = !showInteractiveTemplate && imageUrl && imageVerified && !imgFailed;

  const altText = confidential
    ? "词卡视觉情境图（核对答案前隐藏目标词）"
    : `${word} 场景插画`;

  return (
    <div
      className="scene-stage"
      data-testid="scene-stage"
      onClick={onStageTap}
    >
      {showInteractiveTemplate && scene.template === "transfer" && (
        <TransferTemplate
          scene={scene}
          activeViewId={activeViewId}
          onSelectView={onSelectView}
          confidential={confidential}
          reversedPreview={reversedPreview}
        />
      )}

      {showInteractiveTemplate && scene.template === "direction" && (
        <DirectionTemplate
          scene={scene}
          activeViewId={activeViewId}
          onSelectView={onSelectView}
          confidential={confidential}
        />
      )}

      {showInteractiveTemplate && scene.template === "state" && (
        <StateTemplate
          scene={scene}
          activeViewId={activeViewId}
          onSelectView={onSelectView}
          confidential={confidential}
        />
      )}

      {showIllustration && (
        <img
          src={imageUrl}
          alt={altText}
          className="scene-img"
          draggable={false}
          onError={() => setImgFailed(true)}
        />
      )}

      {!showInteractiveTemplate && !showIllustration && (
        <div className="scene-fallback" data-testid="scene-text-fallback">
          <span className="scene-fallback-kicker">
            {scene?.template === "dialogue" ? "语境对话" : "场景线索"}
          </span>
          <div className="scene-fallback-prompt">
            {scene?.promptZh || zhFallbackCue}
          </div>
          {scene?.facts.kind === "dialogue" && (
            <div className="scene-fallback-meta">
              {scene.facts.speakerA} ↔ {scene.facts.speakerB} · {scene.facts.contextZh}
            </div>
          )}
        </div>
      )}

      {/* Corner floating Liquid Glass audio button — strictly hidden before reveal in review (A22) */}
      {!confidential && (
        <button
          type="button"
          className={`glass-audio-btn ${audioPlaying ? "playing" : ""}`}
          data-testid="word-audio-btn"
          aria-label={`播放${accent === "us" ? "美式" : "英式"}发音`}
          onClick={(e) => {
            e.stopPropagation();
            onPlayAudio();
          }}
        >
          <Volume2 size={18} />
          <span>{accent === "us" ? "US" : "UK"}</span>
        </button>
      )}
    </div>
  );
}
