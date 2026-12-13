import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { MotionMode } from "@/hooks/useMotionPreference";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageTransition, type PageTransitionDirection } from "./PageTransition";

const mocks = vi.hoisted(() => {
  const revert = vi.fn();
  const fromTo = vi.fn();
  const killTweensOf = vi.fn();
  const set = vi.fn();
  const context = vi.fn((fn: () => void) => {
    fn();
    return { revert };
  });

  return {
    mode: "full" as MotionMode,
    el: null as { dataset: Record<string, string> } | null,
    effect: null as (() => (() => void) | undefined) | null,
    revert,
    fromTo,
    killTweensOf,
    set,
    context,
  };
});

vi.mock("gsap", () => ({
  default: {
    context: mocks.context,
    fromTo: mocks.fromTo,
    killTweensOf: mocks.killTweensOf,
    set: mocks.set,
  },
}));

vi.mock("@/hooks/useMotionPreference", () => ({
  useMotionPreference: () => ({
    mode: mocks.mode,
  }),
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useRef: <T,>(initial: T) => ({
      current: (mocks.el ?? initial) as T,
    }),
    useEffect: (effect: () => (() => void) | undefined) => {
      mocks.effect = effect;
    },
  };
});

function runTransition(props: {
  routeKey: string;
  direction?: PageTransitionDirection;
  mode?: MotionMode;
}) {
  mocks.mode = props.mode ?? "full";
  mocks.el = { dataset: {} };
  mocks.effect = null;

  PageTransition({
    routeKey: props.routeKey,
    direction: props.direction,
    children: "content",
  });

  const runEffect = mocks.effect as (() => (() => void) | undefined) | null;
  const cleanup = runEffect?.();
  return { el: mocks.el, cleanup };
}

describe("PageTransition", () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(globalThis, "window", {
      value: {},
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    if (originalWindow === undefined) {
      Reflect.deleteProperty(globalThis, "window");
    } else {
      Object.defineProperty(globalThis, "window", {
        value: originalWindow,
        configurable: true,
        writable: true,
      });
    }
  });

  it("animates forward direction with subtle depth-in start transform and sets dataset", () => {
    const { el, cleanup } = runTransition({
      routeKey: "/tu-vung",
      direction: "forward",
    });

    expect(el.dataset.routeKey).toBe("/tu-vung");
    expect(el.dataset.transitionDirection).toBe("forward");
    expect(mocks.fromTo).toHaveBeenCalledTimes(1);
    expect(mocks.fromTo).toHaveBeenCalledWith(
      el,
      { y: 10, scale: 0.985, opacity: 0.01 },
      expect.objectContaining({
        y: 0,
        scale: 1,
        opacity: 1,
        duration: 0.3,
        ease: "power2.out",
        overwrite: "auto",
        clearProps: "transform,opacity",
      }),
    );

    cleanup?.();
    expect(mocks.revert).toHaveBeenCalledTimes(1);
  });

  it("animates backward direction with subtle depth-out start transform and sets dataset", () => {
    const { el } = runTransition({
      routeKey: "/",
      direction: "backward",
    });

    expect(el.dataset.routeKey).toBe("/");
    expect(el.dataset.transitionDirection).toBe("backward");
    expect(mocks.fromTo).toHaveBeenCalledTimes(1);
    expect(mocks.fromTo).toHaveBeenCalledWith(
      el,
      { y: -8, scale: 1.015, opacity: 0.01 },
      expect.objectContaining({
        y: 0,
        scale: 1,
        opacity: 1,
        duration: 0.3,
        ease: "power2.out",
        overwrite: "auto",
        clearProps: "transform,opacity",
      }),
    );
  });

  it("animates default none direction without scale and sets dataset", () => {
    const { el } = runTransition({
      routeKey: "/ngu-phap",
    });

    expect(el.dataset.routeKey).toBe("/ngu-phap");
    expect(el.dataset.transitionDirection).toBe("none");
    expect(mocks.fromTo).toHaveBeenCalledTimes(1);
    expect(mocks.fromTo).toHaveBeenCalledWith(
      el,
      { y: 8, opacity: 0.01 },
      expect.objectContaining({
        y: 0,
        opacity: 1,
        duration: 0.3,
        ease: "power2.out",
        overwrite: "auto",
        clearProps: "transform,opacity",
      }),
    );
  });

  it("skips gsap.fromTo and clears transform/opacity in reduced motion mode", () => {
    const { el } = runTransition({
      routeKey: "/kanji",
      direction: "forward",
      mode: "reduced",
    });

    expect(el.dataset.routeKey).toBe("/kanji");
    expect(el.dataset.transitionDirection).toBe("forward");
    expect(mocks.fromTo).not.toHaveBeenCalled();
    expect(mocks.killTweensOf).toHaveBeenCalledWith(el);
    expect(mocks.set).toHaveBeenCalledWith(el, {
      clearProps: "transform,opacity",
    });
  });

  it("defines washi tokens, timed-lock opacity, desktop-blur-safe gating, and print hiding in index.css", () => {
    const cssPath = resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../../index.css",
    );
    const css = readFileSync(cssPath, "utf8");

    expect(css).toContain(".desktop-blur-safe");
    expect(css).toMatch(
      /html\[data-quality-tier="high"\]:not\(\[data-asset-tier="mobile"\]\)\s+\.desktop-blur-safe/,
    );
    expect(css).toContain("--surface-card-alpha");
    expect(css).toContain('data-exam-timed-lock="true"');

    const bgCardRuleMatch = css.match(
      /:where\(html\[data-torii-stage="active"\]\)\s+\.bg-card\s*\{([^}]*)\}/,
    );
    expect(bgCardRuleMatch).not.toBeNull();
    expect(bgCardRuleMatch?.[1]).toContain(
      "background-color: oklch(var(--card) / var(--surface-card-alpha));",
    );
    expect(bgCardRuleMatch?.[1]).not.toContain("border-color");

    const printIdx = css.indexOf("@media print");
    expect(printIdx).toBeGreaterThan(-1);
    const printBlock = css.slice(printIdx);
    expect(printBlock).toContain(".torii-stage-root");
    expect(printBlock).toContain("display: none !important;");
    expect(printBlock).toContain('[data-slot="dialog-overlay"]');
    expect(printBlock).toContain('[data-slot="dialog-close"]');
    expect(printBlock).toContain(
      'body:has([data-ocid="kanji_writing_sheet.dialog"]) #root',
    );
    expect(printBlock).toContain('[data-ocid="kanji_writing_sheet.dialog"]');
    expect(printBlock).toContain("position: static !important;");
    expect(printBlock).toContain("overflow: visible !important;");
  });
});
