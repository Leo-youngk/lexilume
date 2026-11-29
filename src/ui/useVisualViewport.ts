import { useEffect, useState } from "react";

/**
 * Tracks iOS visualViewport keyboard height so input sheets keep their Save button
 * comfortably above the soft keyboard and restore scroll offset to 0 on dismiss.
 */
export function useVisualViewportKeyboard(active: boolean): { keyboardInset: number } {
  const [keyboardInset, setKeyboardInset] = useState(0);

  useEffect(() => {
    if (!active || typeof window === "undefined") {
      setKeyboardInset(0);
      return;
    }
    const vv = window.visualViewport;
    if (!vv) return;

    const update = () => {
      const diff = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
      setKeyboardInset(diff);
    };

    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);

    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      setKeyboardInset(0);
      // Eliminate iOS Safari post-keyboard stuck scroll offset (A11)
      window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
    };
  }, [active]);

  return { keyboardInset };
}
