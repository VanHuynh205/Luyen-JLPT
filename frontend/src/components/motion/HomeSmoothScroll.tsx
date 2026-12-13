import { useMotionPreference } from "@/hooks/useMotionPreference";
import gsap from "gsap";
import Lenis from "lenis";
import "lenis/dist/lenis.css";
import { type ReactNode, useEffect } from "react";

// Match ToriiCorridorScene lagSmoothing so leaving Home never throttles 3D glides to 33ms/tick under slow software WebGL.
const GSAP_DEFAULT_LAG_THRESHOLD = 500;
const GSAP_DEFAULT_ADJUSTED_LAG = 120;

const FINE_HOVER_QUERY = "(hover: hover) and (pointer: fine)";

export function HomeSmoothScroll({ children }: { children: ReactNode }) {
  const { mode, qualityTier } = useMotionPreference();

  useEffect(() => {
    if (mode !== "full" || qualityTier !== "high") return;
    if (
      (import.meta.env as Record<string, string | undefined>)
        .VITE_ASSET_TIER === "mobile"
    ) {
      return;
    }
    if (
      typeof window === "undefined" ||
      typeof document === "undefined" ||
      typeof window.requestAnimationFrame !== "function" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }

    const hoverMql = window.matchMedia(FINE_HOVER_QUERY);
    let lenis: Lenis | null = null;
    let onTick: ((time: number) => void) | null = null;

    const detach = () => {
      if (onTick) {
        gsap.ticker.remove(onTick);
        gsap.ticker.lagSmoothing(
          GSAP_DEFAULT_LAG_THRESHOLD,
          GSAP_DEFAULT_ADJUSTED_LAG,
        );
        onTick = null;
      }
      if (lenis) {
        lenis.destroy();
        lenis = null;
      }
    };

    const attach = () => {
      if (lenis) return;
      const instance = new Lenis({
        autoRaf: false,
        anchors: true,
        smoothWheel: true,
        syncTouch: false,
        lerp: 0.1,
        respectReducedMotion: false,
        stopInertiaOnNavigate: true,
      });
      const tick = (time: number) => {
        if (document.hidden) return;
        instance.raf(time * 1000);
      };
      lenis = instance;
      onTick = tick;
      gsap.ticker.add(tick);
      gsap.ticker.lagSmoothing(0);
    };

    const sync = (matches: boolean) => {
      if (matches) {
        attach();
      } else {
        detach();
      }
    };

    sync(hoverMql.matches);

    const onChange = (event: MediaQueryListEvent) => {
      sync(event.matches);
    };

    if (typeof hoverMql.addEventListener === "function") {
      hoverMql.addEventListener("change", onChange);
    } else if (typeof hoverMql.addListener === "function") {
      hoverMql.addListener(onChange);
    }

    return () => {
      if (typeof hoverMql.removeEventListener === "function") {
        hoverMql.removeEventListener("change", onChange);
      } else if (typeof hoverMql.removeListener === "function") {
        hoverMql.removeListener(onChange);
      }
      detach();
    };
  }, [mode, qualityTier]);

  return <>{children}</>;
}
