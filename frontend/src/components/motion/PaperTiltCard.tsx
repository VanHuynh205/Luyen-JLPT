import { useMotionPreference } from "@/hooks/useMotionPreference";
import { cn } from "@/lib/utils";
import gsap from "gsap";
import { type ReactNode, useEffect, useRef } from "react";

const FINE_HOVER_QUERY = "(hover: hover) and (pointer: fine)";
const MAX_SHEEN_OPACITY = 0.07;

export function PaperTiltCard({
  children,
  className,
  maxTiltDeg: _maxTiltDeg = 3,
}: {
  children: ReactNode;
  className?: string;
  maxTiltDeg?: number;
}) {
  const { mode } = useMotionPreference();
  const containerRef = useRef<HTMLDivElement>(null);
  const sheenRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    const sheen = sheenRef.current;
    if (!container || !sheen || typeof window === "undefined") {
      return;
    }

    const resetVisuals = () => {
      gsap.killTweensOf(sheen);
      gsap.set(sheen, { opacity: 0 });
    };

    if (mode !== "full" || typeof window.matchMedia !== "function") {
      resetVisuals();
      return;
    }

    const hoverMql = window.matchMedia(FINE_HOVER_QUERY);
    let detachListeners: (() => void) | null = null;

    const attach = () => {
      if (detachListeners) return;

      const sheenOpacityTo = gsap.quickTo(sheen, "opacity", {
        duration: 0.26,
        ease: "power2.out",
      });

      const onPointerMove = (event: PointerEvent) => {
        if (event.pointerType !== "mouse" && event.pointerType !== "pen") {
          return;
        }
        const rect = container.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;

        const nx = Math.max(
          -1,
          Math.min(1, ((event.clientX - rect.left) / rect.width - 0.5) * 2),
        );
        const ny = Math.max(
          -1,
          Math.min(1, ((event.clientY - rect.top) / rect.height - 0.5) * 2),
        );

        sheen.style.setProperty(
          "--paper-sheen-x",
          `${((nx + 1) * 50).toFixed(1)}%`,
        );
        sheen.style.setProperty(
          "--paper-sheen-y",
          `${((ny + 1) * 50).toFixed(1)}%`,
        );
        sheenOpacityTo(MAX_SHEEN_OPACITY);
      };

      const onPointerLeave = () => {
        sheenOpacityTo(0);
      };

      container.addEventListener("pointermove", onPointerMove);
      container.addEventListener("pointerleave", onPointerLeave);

      detachListeners = () => {
        container.removeEventListener("pointermove", onPointerMove);
        container.removeEventListener("pointerleave", onPointerLeave);
        detachListeners = null;
        resetVisuals();
      };
    };

    const syncCapability = () => {
      if (hoverMql.matches) {
        attach();
      } else {
        detachListeners?.();
        resetVisuals();
      }
    };

    syncCapability();
    hoverMql.addEventListener?.("change", syncCapability);

    return () => {
      hoverMql.removeEventListener?.("change", syncCapability);
      detachListeners?.();
      resetVisuals();
    };
  }, [mode]);

  return (
    <div
      ref={containerRef}
      className={cn("relative", mode === "full" && "hover-lift", className)}
    >
      <div className="relative h-full w-full rounded-[inherit]">
        {children}
        <span
          ref={sheenRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-[inherit] opacity-0"
          style={{
            background:
              "radial-gradient(circle at var(--paper-sheen-x, 50%) var(--paper-sheen-y, 50%), rgba(254, 253, 251, 0.9) 0%, rgba(254, 253, 251, 0) 68%)",
          }}
        />
      </div>
    </div>
  );
}
