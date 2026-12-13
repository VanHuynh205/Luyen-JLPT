import { useMotionPreference } from "@/hooks/useMotionPreference";
import { cn } from "@/lib/utils";
import gsap from "gsap";
import { type ReactNode, useEffect, useRef } from "react";

export type PageTransitionDirection = "forward" | "backward" | "none";

export function PageTransition({
  routeKey,
  direction = "none",
  children,
  className,
}: {
  routeKey: string;
  direction?: PageTransitionDirection;
  children: ReactNode;
  className?: string;
}) {
  const { mode } = useMotionPreference();
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof window === "undefined") return;

    // Reference routeKey and direction so Biome tracks route transitions as triggers.
    el.dataset.routeKey = routeKey;
    el.dataset.transitionDirection = direction;

    if (mode === "reduced") {
      gsap.killTweensOf(el);
      gsap.set(el, { clearProps: "transform,opacity" });
      return;
    }

    const fromVars =
      direction === "forward"
        ? { y: 10, scale: 0.985, opacity: 0.01 }
        : direction === "backward"
          ? { y: -8, scale: 1.015, opacity: 0.01 }
          : { y: 8, opacity: 0.01 };

    const toVars =
      direction === "none"
        ? {
            y: 0,
            opacity: 1,
            duration: 0.3,
            ease: "power2.out",
            overwrite: "auto" as const,
            clearProps: "transform,opacity",
          }
        : {
            y: 0,
            scale: 1,
            opacity: 1,
            duration: 0.3,
            ease: "power2.out",
            overwrite: "auto" as const,
            clearProps: "transform,opacity",
          };

    const ctx = gsap.context(() => {
      gsap.fromTo(el, fromVars, toVars);
    }, containerRef);

    return () => {
      ctx.revert();
    };
  }, [routeKey, direction, mode]);

  return (
    <div ref={containerRef} className={cn(className)}>
      {children}
    </div>
  );
}
