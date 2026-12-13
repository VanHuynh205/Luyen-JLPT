import { CorridorGateRail } from "@/components/CorridorGateRail";
import { CorridorDestinationBadge } from "@/components/scene/CorridorDestinationBadge";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ToriiCorridorFallback } from "./ToriiCorridorFallback";
import {
  getCorridorRouteSnapshot,
  navigateCorridor,
  registerCorridorNavigator,
  resetCorridorRouteStoreForTests,
  resolveInitialPathname,
  setCorridorPathname,
  setCorridorWebGLActive,
  syncCorridorJourneyProgress,
} from "./corridorRouteStore";

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    children,
    ...rest
  }: {
    to: string;
    children?: React.ReactNode;
    [key: string]: unknown;
  }) => createElement("a", { href: to, ...rest }, children),
}));

describe("corridorRouteStore", () => {
  beforeEach(() => {
    resetCorridorRouteStoreForTests("/");
  });

  it("tracks forward, backward, and none directions across corridor routes", () => {
    expect(getCorridorRouteSnapshot()).toMatchObject({
      pathname: "/",
      direction: "none",
      targetGateIndex: 0,
      travelPhase: "idle",
      contentVisible: true,
    });

    // "/" (gate 0) -> "/tu-vung" (gate 1): forward
    setCorridorPathname("/tu-vung");
    expect(getCorridorRouteSnapshot()).toMatchObject({
      pathname: "/tu-vung",
      direction: "forward",
      targetGateIndex: 1,
    });

    // "/tu-vung" (gate 1) -> "/kanji" (gate 2): forward
    setCorridorPathname("/kanji");
    expect(getCorridorRouteSnapshot()).toMatchObject({
      pathname: "/kanji",
      direction: "forward",
      targetGateIndex: 2,
    });

    // "/kanji" (gate 2) -> "/luyen-de" (gate 6): forward
    setCorridorPathname("/luyen-de");
    expect(getCorridorRouteSnapshot()).toMatchObject({
      pathname: "/luyen-de",
      direction: "forward",
      targetGateIndex: 6,
    });

    // "/luyen-de" (gate 6) -> "/kanji" (gate 2): backward
    setCorridorPathname("/kanji");
    expect(getCorridorRouteSnapshot()).toMatchObject({
      pathname: "/kanji",
      direction: "backward",
      targetGateIndex: 2,
    });

    // "/kanji" (gate 2) -> "/kanji/tra-cuu" (same gate 2): none
    setCorridorPathname("/kanji/tra-cuu");
    expect(getCorridorRouteSnapshot()).toMatchObject({
      pathname: "/kanji/tra-cuu",
      direction: "none",
      targetGateIndex: 2,
    });

    // "/kanji/tra-cuu" (gate 2) -> "/tra-nhanh" (excluded, null): none
    setCorridorPathname("/tra-nhanh");
    expect(getCorridorRouteSnapshot()).toMatchObject({
      pathname: "/tra-nhanh",
      direction: "none",
    });

    // "/tra-nhanh" (null) -> "/tu-vung" (gate 1): none
    setCorridorPathname("/tu-vung");
    expect(getCorridorRouteSnapshot()).toMatchObject({
      pathname: "/tu-vung",
      direction: "none",
      targetGateIndex: 1,
    });

    // "/tu-vung" (gate 1) -> "/" (gate 0): backward
    setCorridorPathname("/");
    expect(getCorridorRouteSnapshot()).toMatchObject({
      pathname: "/",
      direction: "backward",
      targetGateIndex: 0,
    });
  });

  it("manages traveling/arriving content visibility, ignores stale journeyId, and unlocks when WebGL drops", () => {
    setCorridorWebGLActive(true);
    setCorridorPathname("/tai-khoan");
    const s1 = getCorridorRouteSnapshot();
    expect(s1.targetGateIndex).toBe(9);
    expect(s1.travelPhase).toBe("traveling");
    expect(s1.contentVisible).toBe(false);
    expect(s1.passingGateIndex).toBe(0);

    // Passing intermediate gate updates marker without revealing content early.
    syncCorridorJourneyProgress({
      journeyId: s1.journeyId,
      phase: "traveling",
      passingGateIndex: 4,
    });
    expect(getCorridorRouteSnapshot().passingGateIndex).toBe(4);
    expect(getCorridorRouteSnapshot().contentVisible).toBe(false);

    // Mid-flight retarget increments journeyId; stale completion from s1 is ignored.
    setCorridorPathname("/ngu-phap");
    const s2 = getCorridorRouteSnapshot();
    expect(s2.journeyId).toBeGreaterThan(s1.journeyId);
    expect(s2.targetGateIndex).toBe(3);

    syncCorridorJourneyProgress({
      journeyId: s1.journeyId,
      phase: "idle",
      passingGateIndex: 9,
    });
    expect(getCorridorRouteSnapshot().passingGateIndex).toBe(4);
    expect(getCorridorRouteSnapshot().travelPhase).toBe("traveling");

    // Arriving for active journey reveals destination content cleanly.
    syncCorridorJourneyProgress({
      journeyId: s2.journeyId,
      phase: "arriving",
      passingGateIndex: 3,
    });
    expect(getCorridorRouteSnapshot().contentVisible).toBe(true);
    expect(getCorridorRouteSnapshot().travelPhase).toBe("arriving");

    // Dropping WebGL mid-travel immediately restores content visibility.
    setCorridorPathname("/luyen-de");
    expect(getCorridorRouteSnapshot().contentVisible).toBe(false);
    setCorridorWebGLActive(false);
    expect(getCorridorRouteSnapshot().contentVisible).toBe(true);
    expect(getCorridorRouteSnapshot().travelPhase).toBe("idle");
  });

  it("is a no-op when pathname normalizes to the current value", () => {
    setCorridorPathname("/tu-vung");
    const before = getCorridorRouteSnapshot();

    setCorridorPathname("/tu-vung/?lesson=26#top");
    expect(getCorridorRouteSnapshot()).toBe(before);
  });

  it("resolves initial pathname using pathname on Web and hash routing on Tauri", () => {
    const originalWindow = globalThis.window;

    try {
      // Web (non-Tauri): always use window.location.pathname even if hash starts with "#/"
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: {
          location: {
            hash: "#/kanji",
            pathname: "/tra-nhanh",
          },
        },
      });
      expect(resolveInitialPathname()).toBe("/tra-nhanh");
      expect(resolveInitialPathname(false)).toBe("/tra-nhanh");

      // Tauri: interpret "#/..." hash as the route
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: {
          location: {
            hash: "#/tra-nhanh?q=%E6%BC%A2#top",
            pathname: "/index.html",
          },
        },
      });
      expect(resolveInitialPathname(true)).toBe("/tra-nhanh");

      // Web normal pathname normalization
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: {
          location: {
            hash: "",
            pathname: "/kanji/",
          },
        },
      });
      expect(resolveInitialPathname()).toBe("/kanji");
      expect(resolveInitialPathname(true)).toBe("/kanji");
    } finally {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: originalWindow,
      });
    }
  });

  it("registers, invokes, and resets the corridor navigator", () => {
    const spy = vi.fn();
    registerCorridorNavigator(spy);

    navigateCorridor("/luyen-de");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith("/luyen-de");

    registerCorridorNavigator(null);
    navigateCorridor("/kanji");
    expect(spy).toHaveBeenCalledTimes(1);

    registerCorridorNavigator(spy);
    resetCorridorRouteStoreForTests("/tu-vung");
    expect(getCorridorRouteSnapshot()).toMatchObject({
      pathname: "/tu-vung",
      direction: "none",
      targetGateIndex: 1,
      travelPhase: "idle",
      contentVisible: true,
    });
    navigateCorridor("/doc-hieu");
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("computes true physical direction from liveCameraZ on rapid mid-flight retargets (2 -> 8 -> 4) and rejects any journeyId !== current", () => {
    resetCorridorRouteStoreForTests("/tu-vung");
    setCorridorWebGLActive(true);

    // Start 2 -> 8 (/tu-vung -> /so-tay)
    setCorridorPathname("/so-tay");
    const j1 = getCorridorRouteSnapshot();
    expect(j1.direction).toBe("forward");
    expect(j1.originGateIndex).toBe(1);
    expect(j1.targetGateIndex).toBe(7);

    // Mid-flight at z = -15.0 (still before Gate 4 at -31.6)
    syncCorridorJourneyProgress({
      journeyId: j1.journeyId,
      phase: "traveling",
      passingGateIndex: 1,
      cameraZ: -15.0,
      crossedGates: [],
    });

    // Rapid click Gate 4 (/ngu-phap, stop -21.6): physical travel is FORWARD (-15 -> -21.6), NOT backward!
    setCorridorPathname("/ngu-phap");
    const j2 = getCorridorRouteSnapshot();
    expect(j2.direction).toBe("forward");
    expect(j2.originGateIndex).toBe(2);
    expect(j2.targetGateIndex).toBe(3);

    // Reject BOTH stale (< current) AND out-of-order future (> current) callbacks
    syncCorridorJourneyProgress({
      journeyId: j1.journeyId,
      phase: "idle",
      passingGateIndex: 7,
      cameraZ: -61.6,
      crossedGates: [1, 2, 3, 4, 5, 6],
    });
    syncCorridorJourneyProgress({
      journeyId: j2.journeyId + 5,
      phase: "idle",
      passingGateIndex: 9,
      cameraZ: -81.6,
      crossedGates: [8],
    });
    expect(getCorridorRouteSnapshot().travelPhase).toBe("traveling");
    expect(getCorridorRouteSnapshot().passingGateIndex).toBe(1);

    // Now test retarget from past Gate 5 (z = -42.0) to Gate 4 (-21.6): physical travel IS backward
    resetCorridorRouteStoreForTests("/tu-vung");
    setCorridorWebGLActive(true);
    setCorridorPathname("/so-tay");
    const j3 = getCorridorRouteSnapshot();
    syncCorridorJourneyProgress({
      journeyId: j3.journeyId,
      phase: "traveling",
      passingGateIndex: 4,
      cameraZ: -42.0,
      crossedGates: [1, 2, 3, 4],
    });
    setCorridorPathname("/ngu-phap");
    const j4 = getCorridorRouteSnapshot();
    expect(j4.direction).toBe("backward");
    expect(j4.originGateIndex).toBe(5);
    expect(j4.targetGateIndex).toBe(3);
  });

  it("highlights only actually crossed gates on CorridorGateRail for 2->7 and reverse 7->2", () => {
    // Forward Gate 2 -> Gate 7
    resetCorridorRouteStoreForTests("/tu-vung");
    setCorridorWebGLActive(true);
    setCorridorPathname("/luyen-de");
    const fwd = getCorridorRouteSnapshot();
    syncCorridorJourneyProgress({
      journeyId: fwd.journeyId,
      phase: "traveling",
      passingGateIndex: 4,
      cameraZ: -41.0,
      crossedGates: [2, 3, 4],
    });

    const fwdRail = renderToStaticMarkup(createElement(CorridorGateRail));
    // Gate 1 (0) and Gate 2 (1) MUST NOT be marked data-passed="true"
    expect(fwdRail).not.toMatch(
      /data-ocid="corridor\.rail\.gate\.0"[^>]*data-passed="true"/,
    );
    expect(fwdRail).not.toMatch(
      /data-ocid="corridor\.rail\.gate\.1"[^>]*data-passed="true"/,
    );
    // Crossed Gates 3, 4, 5 (2, 3, 4) ARE marked data-passed="true"
    expect(fwdRail).toMatch(
      /data-ocid="corridor\.rail\.gate\.2"[^>]*data-passed="true"/,
    );
    expect(fwdRail).toMatch(
      /data-ocid="corridor\.rail\.gate\.3"[^>]*data-passed="true"/,
    );
    expect(fwdRail).toMatch(
      /data-ocid="corridor\.rail\.gate\.4"[^>]*data-passed="true"/,
    );

    // Reverse Gate 7 -> Gate 2
    resetCorridorRouteStoreForTests("/luyen-de");
    setCorridorWebGLActive(true);
    setCorridorPathname("/tu-vung");
    const rev = getCorridorRouteSnapshot();
    syncCorridorJourneyProgress({
      journeyId: rev.journeyId,
      phase: "arriving",
      passingGateIndex: 2,
      cameraZ: -15.0,
      crossedGates: [6, 5, 4, 3, 2],
    });

    const revRail = renderToStaticMarkup(createElement(CorridorGateRail));
    // Gates 8, 9, 10 (7, 8, 9) MUST NOT be marked data-passed="true"
    expect(revRail).not.toMatch(
      /data-ocid="corridor\.rail\.gate\.7"[^>]*data-passed="true"/,
    );
    expect(revRail).not.toMatch(
      /data-ocid="corridor\.rail\.gate\.8"[^>]*data-passed="true"/,
    );
    expect(revRail).not.toMatch(
      /data-ocid="corridor\.rail\.gate\.9"[^>]*data-passed="true"/,
    );
    // Crossed Gates 7..3 (6..2) STAY highlighted during reverse arriving
    for (const idx of [6, 5, 4, 3, 2]) {
      expect(revRail).toMatch(
        new RegExp(
          `data-ocid="corridor\\.rail\\.gate\\.${idx}"[^>]*data-passed="true"`,
        ),
      );
    }
  });

  it("renders CorridorDestinationBadge with separated active/passing/ahead cues and no premature N+1 flip", () => {
    resetCorridorRouteStoreForTests("/");
    setCorridorWebGLActive(true);
    setCorridorPathname("/tai-khoan");
    const snap = getCorridorRouteSnapshot();

    // 2.6m before Gate 10 (-90): phase is arriving, still ahead of Gate 10!
    syncCorridorJourneyProgress({
      journeyId: snap.journeyId,
      phase: "arriving",
      passingGateIndex: 8,
      cameraZ: -87.4,
      crossedGates: [0, 1, 2, 3, 4, 5, 6, 7, 8],
    });
    const beforeHtml = renderToStaticMarkup(
      createElement(CorridorDestinationBadge, { pathname: "/tai-khoan" }),
    );
    expect(beforeHtml).toContain('data-gate-index="9"');
    expect(beforeHtml).toContain('data-passing-gate-index="8"');
    expect(beforeHtml).toContain('data-ahead-gate-index="9"');
    expect(beforeHtml).toContain("Trước mặt: Cổng 10 · 設");
    expect(beforeHtml).not.toContain("Cuối hành lang");

    // Immediately after crossing Gate 10 (-90.2): now Cuối hành lang!
    syncCorridorJourneyProgress({
      journeyId: snap.journeyId,
      phase: "arriving",
      passingGateIndex: 9,
      cameraZ: -90.2,
      crossedGates: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
    });
    const afterHtml = renderToStaticMarkup(
      createElement(CorridorDestinationBadge, { pathname: "/tai-khoan" }),
    );
    expect(afterHtml).toContain('data-passing-gate-index="9"');
    expect(afterHtml).toContain('data-ahead-gate-index="none"');
    expect(afterHtml).toContain("Cuối hành lang");
  });

  it("derives direction-bounded crossedGateIndices when crossedGates is omitted (fallback) for 2->7 and 7->2", () => {
    resetCorridorRouteStoreForTests("/tu-vung");
    setCorridorWebGLActive(true);
    setCorridorPathname("/luyen-de");
    const fwd = getCorridorRouteSnapshot();
    syncCorridorJourneyProgress({
      journeyId: fwd.journeyId,
      phase: "traveling",
      passingGateIndex: 4,
    });
    expect(getCorridorRouteSnapshot().crossedGateIndices).toEqual([1, 2, 3, 4]);

    resetCorridorRouteStoreForTests("/luyen-de");
    setCorridorWebGLActive(true);
    setCorridorPathname("/tu-vung");
    const rev = getCorridorRouteSnapshot();
    syncCorridorJourneyProgress({
      journeyId: rev.journeyId,
      phase: "arriving",
      passingGateIndex: 1,
    });
    expect(getCorridorRouteSnapshot().crossedGateIndices).toEqual([
      5, 4, 3, 2, 1,
    ]);

    // When cameraZ is omitted during arriving, HUD keeps destination Gate 7 ahead without jumping to Gate 8.
    resetCorridorRouteStoreForTests("/tu-vung");
    setCorridorWebGLActive(true);
    setCorridorPathname("/luyen-de");
    const j = getCorridorRouteSnapshot();
    syncCorridorJourneyProgress({
      journeyId: j.journeyId,
      phase: "arriving",
      passingGateIndex: 5,
    });
    const html = renderToStaticMarkup(
      createElement(CorridorDestinationBadge, { pathname: "/luyen-de" }),
    );
    expect(html).toContain('data-ahead-gate-index="6"');
    expect(html).toContain("Trước mặt: Cổng 7 · 試");
  });
});

describe("ToriiCorridorFallback", () => {
  it("renders responsive 2D Torii background images with theme attributes and morning atmosphere", () => {
    const html = renderToStaticMarkup(
      createElement(ToriiCorridorFallback, { theme: "light", gateIndex: 1 }),
    );

    expect(html).toContain('data-ocid="torii.fallback"');
    expect(html).toContain('data-ocid="torii.fallback.scrim"');
    expect(html).toContain('data-scene-theme="light"');
    expect(html).toContain('data-scene-atmosphere="morning"');
    expect(html).toContain('data-backdrop-mode="static2d"');
    expect(html).toContain("/assets/backgrounds/torii-corridor-portrait.webp");
    expect(html).toContain("/assets/backgrounds/torii-corridor-landscape.webp");
  });

  it("switches to night atmosphere at gateIndex 6 even in light theme", () => {
    const html = renderToStaticMarkup(
      createElement(ToriiCorridorFallback, { theme: "light", gateIndex: 6 }),
    );

    expect(html).toContain('data-scene-theme="light"');
    expect(html).toContain('data-scene-atmosphere="night"');
    expect(html).toContain("rgba(255,184,92,0.16)");
  });

  it("renders night atmosphere in dark theme", () => {
    const html = renderToStaticMarkup(
      createElement(ToriiCorridorFallback, { theme: "dark", gateIndex: 0 }),
    );

    expect(html).toContain('data-scene-theme="dark"');
    expect(html).toContain('data-scene-atmosphere="night"');
  });
});
