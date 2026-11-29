import type { Accent } from "../data/types";

export interface PlayAudioResult {
  status: "played" | "stopped" | "blocked" | "missing";
  usedAccent?: Accent;
  fallbackNotice?: string;
  latencyMs?: number;
}

/**
 * iOS-friendly singleton audio controller:
 * - Reuses a single HTMLAudioElement to prevent overlapping audio & lock-screen clutter
 * - Monotonic playToken cancels stale loads & playback immediately on card swipe or backgrounding
 * - Prefetches next 2 cards' audio into SW Cache Storage for <300ms playback
 * - Never auto-replays upon returning to foreground
 */
class AudioController {
  private el: HTMLAudioElement | null = null;
  private token = 0;
  private activeObjectUrl: string | null = null;
  private prefetched = new Set<string>();
  private boundLifecycle = false;

  private ensureElement(): HTMLAudioElement | null {
    if (typeof window === "undefined" || typeof Audio === "undefined") return null;
    if (!this.el) {
      this.el = new Audio();
      this.el.preload = "auto";
    }
    if (!this.boundLifecycle) {
      this.boundLifecycle = true;
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") this.stop();
      });
      window.addEventListener("pagehide", () => this.stop());
    }
    return this.el;
  }

  stop(): void {
    this.token++;
    if (this.el) {
      try {
        this.el.pause();
        this.el.currentTime = 0;
      } catch {
        /* ignore */
      }
    }
    if (this.activeObjectUrl) {
      URL.revokeObjectURL(this.activeObjectUrl);
      this.activeObjectUrl = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        /* ignore */
      }
    }
  }

  /** Warms the Service Worker cache for upcoming cards without creating Audio elements. */
  prefetchUrls(urls: Array<string | null | undefined>): void {
    if (typeof fetch === "undefined") return;
    for (const u of urls) {
      if (!u || this.prefetched.has(u)) continue;
      this.prefetched.add(u);
      fetch(u, { credentials: "same-origin" }).catch(() => {
        this.prefetched.delete(u);
      });
    }
  }

  async playWord(params: {
    preferredAccent: Accent;
    usUrl?: string | null;
    ukUrl?: string | null;
    text?: string;
    confidentialBlocked?: boolean;
  }): Promise<PlayAudioResult> {
    // Hard confidentiality guard: never speak target word before reveal in review (A22)
    if (params.confidentialBlocked) {
      this.stop();
      return { status: "blocked" };
    }

    const start = performance.now();
    this.stop();
    const mine = ++this.token;

    const altAccent: Accent = params.preferredAccent === "us" ? "uk" : "us";
    const candidates: Array<{ url: string; accent: Accent; isFallback: boolean }> = [];
    const primaryUrl = params.preferredAccent === "us" ? params.usUrl : params.ukUrl;
    const secondaryUrl = altAccent === "us" ? params.usUrl : params.ukUrl;

    if (primaryUrl) candidates.push({ url: primaryUrl, accent: params.preferredAccent, isFallback: false });
    if (secondaryUrl) candidates.push({ url: secondaryUrl, accent: altAccent, isFallback: true });

    const el = this.ensureElement();

    for (const cand of candidates) {
      if (mine !== this.token) return { status: "stopped" };
      const played = await this.playUrlThroughSingleton(el, cand.url, mine);
      if (mine !== this.token) return { status: "stopped" };
      if (played) {
        return {
          status: "played",
          usedAccent: cand.accent,
          fallbackNotice: cand.isFallback
            ? `暂无${params.preferredAccent === "us" ? "美音" : "英音"}，已播放${cand.accent === "us" ? "美音" : "英音"}`
            : undefined,
          latencyMs: Math.round(performance.now() - start),
        };
      }
    }

    // Device speech synthesis fallback when recorded audio unavailable (e.g. personal cards)
    if (params.text && typeof window !== "undefined" && "speechSynthesis" in window) {
      if (mine !== this.token) return { status: "stopped" };
      const ok = await this.speakDevice(params.text, params.preferredAccent, mine);
      if (mine !== this.token) return { status: "stopped" };
      if (ok) {
        return {
          status: "played",
          usedAccent: params.preferredAccent,
          fallbackNotice: "使用系统语音朗读",
          latencyMs: Math.round(performance.now() - start),
        };
      }
    }

    return { status: "missing" };
  }

  async playSentence(params: {
    url?: string | null;
    confidentialBlocked?: boolean;
  }): Promise<PlayAudioResult> {
    if (params.confidentialBlocked) {
      this.stop();
      return { status: "blocked" };
    }
    if (!params.url) return { status: "missing" };

    const start = performance.now();
    this.stop();
    const mine = ++this.token;
    const el = this.ensureElement();
    const played = await this.playUrlThroughSingleton(el, params.url, mine);
    if (mine !== this.token) return { status: "stopped" };
    return played
      ? { status: "played", latencyMs: Math.round(performance.now() - start) }
      : { status: "missing" };
  }

  private async playUrlThroughSingleton(
    el: HTMLAudioElement | null,
    url: string,
    mine: number,
  ): Promise<boolean> {
    if (!el) return false;
    try {
      // Fetch blob when possible so iOS Safari plays directly from local memory/SW cache
      // without firing extra Range probe requests that stall offline playback.
      const res = await fetch(url, { credentials: "same-origin" });
      if (mine !== this.token) return false;
      if (!res.ok) return false;
      const contentType = res.headers.get("content-type") || "";
      if (contentType.includes("text/html")) return false;
      const blob = await res.blob();
      if (mine !== this.token || blob.size === 0) return false;
      const objUrl = URL.createObjectURL(blob);
      if (this.activeObjectUrl) URL.revokeObjectURL(this.activeObjectUrl);
      this.activeObjectUrl = objUrl;
      el.src = objUrl;
      await el.play();
      return true;
    } catch {
      return false;
    }
  }

  private speakDevice(text: string, accent: Accent, mine: number): Promise<boolean> {
    return new Promise((resolve) => {
      try {
        const u = new SpeechSynthesisUtterance(text);
        u.lang = accent === "uk" ? "en-GB" : "en-US";
        u.rate = 0.94;
        u.onstart = () => resolve(mine === this.token);
        u.onerror = () => resolve(false);
        window.speechSynthesis.speak(u);
      } catch {
        resolve(false);
      }
    });
  }
}

export const audioController = new AudioController();
