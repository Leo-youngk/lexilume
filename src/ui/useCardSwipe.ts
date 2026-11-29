import { useCallback, useRef, useState } from "react";

const SWIPE_COMMIT_Y = 48;
const SWIPE_RATIO = 1.25;
const TAP_TOLERANCE_PX = 8;
const SYSTEM_EDGE_PX = 18;
const CLICK_SUPPRESS_MS = 250;

export interface CardSwipeResult {
  dragY: number;
  isDragging: boolean;
  shouldSuppressClick: () => boolean;
  bindSwipe: {
    onPointerDown: (e: React.PointerEvent) => void;
    onPointerMove: (e: React.PointerEvent) => void;
    onPointerUp: (e: React.PointerEvent) => void;
    onPointerCancel: (e: React.PointerEvent) => void;
  };
}

/**
 * Single-hand vertical swipe-up gesture recognizer (Section 04):
 * - Commits on release when upward dy >= 48px and |dy| > 1.25 * |dx|
 * - Snaps back smoothly inside intermediate deadzone
 * - Never hijacks buttons, inputs, text selection, scrollable explanation regions, or iOS edge gestures
 * - Suppresses synthetic clicks for 250ms after drag release
 */
export function useCardSwipe(params: {
  enabled: boolean;
  onSwipeCommit: () => void;
}): CardSwipeResult {
  const { enabled, onSwipeCommit } = params;
  const [dragY, setDragY] = useState(0);
  const [isDragging, setIsDragging] = useState(false);

  const startRef = useRef<{
    id: number;
    x: number;
    y: number;
    moved: boolean;
  } | null>(null);
  const suppressClickUntilRef = useRef(0);

  const shouldSuppressClick = useCallback(() => {
    return Date.now() < suppressClickUntilRef.current;
  }, []);

  const isIgnoredTarget = (target: EventTarget | null): boolean => {
    if (!(target instanceof Element)) return false;
    if (target.closest("button, a, input, textarea, [role='tab'], [data-scrollable='true']")) {
      return true;
    }
    const sel = window.getSelection?.();
    if (sel && sel.toString().length > 0) return true;
    return false;
  };

  const onPointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (!enabled) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      // Preserve iOS system left/right edge-back and bottom home-indicator gestures
      if (e.clientX <= SYSTEM_EDGE_PX || e.clientX >= window.innerWidth - SYSTEM_EDGE_PX) return;
      if (e.clientY >= window.innerHeight - 28) return;
      if (isIgnoredTarget(e.target)) return;

      startRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
    },
    [enabled],
  );

  const onPointerMove = useCallback((e: React.PointerEvent) => {
    const st = startRef.current;
    if (!st || st.id !== e.pointerId) return;

    const dx = e.clientX - st.x;
    const dy = e.clientY - st.y;
    const dist = Math.hypot(dx, dy);

    if (dist > TAP_TOLERANCE_PX) {
      st.moved = true;
    }

    // Only track upward vertical pull
    if (dy < -TAP_TOLERANCE_PX && Math.abs(dy) > Math.abs(dx) * SWIPE_RATIO) {
      setIsDragging(true);
      const damped = dy < -140 ? -140 - (Math.abs(dy) - 140) * 0.25 : dy;
      setDragY(damped);
    } else if (isDragging) {
      setDragY(Math.min(0, dy * 0.4));
    }
  }, [isDragging]);

  const finishGesture = useCallback(
    (e: React.PointerEvent, cancelled: boolean) => {
      const st = startRef.current;
      if (!st || st.id !== e.pointerId) return;
      startRef.current = null;

      const dx = e.clientX - st.x;
      const dy = e.clientY - st.y;

      if (st.moved) {
        suppressClickUntilRef.current = Date.now() + CLICK_SUPPRESS_MS;
      }

      setIsDragging(false);
      setDragY(0);

      if (
        !cancelled &&
        dy <= -SWIPE_COMMIT_Y &&
        Math.abs(dy) > Math.abs(dx) * SWIPE_RATIO
      ) {
        onSwipeCommit();
      }
    },
    [onSwipeCommit],
  );

  const onPointerUp = useCallback(
    (e: React.PointerEvent) => finishGesture(e, false),
    [finishGesture],
  );

  const onPointerCancel = useCallback(
    (e: React.PointerEvent) => finishGesture(e, true),
    [finishGesture],
  );

  return {
    dragY,
    isDragging,
    shouldSuppressClick,
    bindSwipe: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
    },
  };
}
