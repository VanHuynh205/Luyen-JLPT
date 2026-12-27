import { afterEach, describe, expect, it, vi } from "vitest";
import type { QualityEnvironment, QualityTier } from "./corridorTypes";
import { MAX_AUTO_QUALITY_STEP, resolveQualityBudget } from "./qualityTier";
import {
  ActivePerfWindowTracker,
  type RecordFrameInput,
  ScenePerfMonitor,
  TELEMETRY_RING_CAPACITY,
  ToriiTelemetryRecorder,
  clearToriiTelemetry,
  computeFrameStats,
  computePerfWindowSlots,
  computeWindowFpsFromFrames,
  publishToriiTelemetry,
} from "./toriiTelemetry";

function makeFrame(
  overrides: Partial<RecordFrameInput> = {},
): RecordFrameInput {
  return {
    deltaSec: 1 / 60,
    active: true,
    activeTier: "high",
    gateIndex: 2,
    cameraZ: -24,
    atmosphereBlend: 0.5,
    petalsPaused: false,
    drawCalls: 14,
    triangles: 18500,
    ...overrides,
  };
}

describe("toriiTelemetry", () => {
  afterEach(() => {
    clearToriiTelemetry();
    vi.unstubAllGlobals();
  });

  it("computes ~60 avgFps and accurate p95FrameMs from frame samples", () => {
    const recorder = new ToriiTelemetryRecorder();

    // First active frame wakes the recorder without entering the FPS ring buffer.
    recorder.recordFrame(makeFrame({ deltaSec: 0.25 }));

    for (let i = 0; i < 19; i += 1) {
      recorder.recordFrame(makeFrame({ deltaSec: 0.01667 }));
    }
    const snap = recorder.recordFrame(makeFrame({ deltaSec: 0.03 }));

    expect(snap.lastFrameMs).toBeCloseTo(30, 4);
    expect(snap.avgFps).toBeGreaterThan(56);
    expect(snap.avgFps).toBeLessThan(60);
    expect(snap.p95FrameMs).toBeCloseTo(16.67, 2);

    const pure60 = new Float64Array(20).fill(16.67);
    const stats = computeFrameStats(pure60, 20);
    expect(stats.avgFps).toBeCloseTo(60, 1);
    expect(stats.p95FrameMs).toBeCloseTo(16.67, 2);
  });

  it("evicts old samples cleanly when ring buffer wraps past 120 frames", () => {
    const recorder = new ToriiTelemetryRecorder();

    recorder.recordFrame(makeFrame({ deltaSec: 0.05 }));
    for (let i = 0; i < TELEMETRY_RING_CAPACITY; i += 1) {
      recorder.recordFrame(makeFrame({ deltaSec: 0.05 }));
    }
    expect(recorder.getSnapshot().avgFps).toBeCloseTo(20, 1);
    expect(recorder.getSnapshot().p95FrameMs).toBeCloseTo(50, 2);

    for (let i = 0; i < TELEMETRY_RING_CAPACITY; i += 1) {
      recorder.recordFrame(makeFrame({ deltaSec: 1 / 60 }));
    }
    const snap = recorder.getSnapshot();
    expect(snap.avgFps).toBeCloseTo(60, 1);
    expect(snap.p95FrameMs).toBeCloseTo(1000 / 60, 2);
  });

  it("skips first idle-to-active wake delta and non-positive deltas, while recording real consecutive active stalls > 0.5s", () => {
    const recorder = new ToriiTelemetryRecorder();

    // Initial wake frame (250ms) must not enter the ring buffer.
    recorder.recordFrame(makeFrame({ active: true, deltaSec: 0.25 }));
    expect(recorder.getSnapshot().avgFps).toBe(0);
    expect(recorder.getSnapshot().lastFrameMs).toBe(0);

    for (let i = 0; i < 10; i += 1) {
      recorder.recordFrame(makeFrame({ active: true, deltaSec: 0.01667 }));
    }
    const beforeIdle = {
      avgFps: recorder.getSnapshot().avgFps,
      p95FrameMs: recorder.getSnapshot().p95FrameMs,
      lastFrameMs: recorder.getSnapshot().lastFrameMs,
    };

    // Enter idle, then wake with a 250ms gap: wake delta must be skipped.
    recorder.recordFrame(makeFrame({ active: false, deltaSec: 0.01667 }));
    recorder.recordFrame(makeFrame({ active: true, deltaSec: 0.25 }));
    expect(recorder.getSnapshot().avgFps).toBe(beforeIdle.avgFps);
    expect(recorder.getSnapshot().p95FrameMs).toBe(beforeIdle.p95FrameMs);
    expect(recorder.getSnapshot().lastFrameMs).toBe(beforeIdle.lastFrameMs);

    // Non-positive and non-finite deltas are still ignored.
    recorder.recordFrame(makeFrame({ active: true, deltaSec: 0 }));
    recorder.recordFrame(makeFrame({ active: true, deltaSec: -0.016 }));
    recorder.recordFrame(makeFrame({ active: true, deltaSec: Number.NaN }));
    expect(recorder.getSnapshot().avgFps).toBe(beforeIdle.avgFps);
    expect(recorder.getSnapshot().p95FrameMs).toBe(beforeIdle.p95FrameMs);
    expect(recorder.getSnapshot().lastFrameMs).toBe(beforeIdle.lastFrameMs);

    // Consecutive active frame with a real 600ms stall MUST be recorded.
    const afterStall = recorder.recordFrame(
      makeFrame({ active: true, deltaSec: 0.6 }),
    );
    expect(afterStall.lastFrameMs).toBeCloseTo(600, 4);
    expect(afterStall.p95FrameMs).toBeCloseTo(600, 4);
    expect(afterStall.avgFps).toBeLessThan(beforeIdle.avgFps);
  });

  it("updates drawCalls and triangles in-place via updateRenderStats without replacing snapshot reference", () => {
    const win = {} as Window;
    vi.stubGlobal("window", win);

    const recorder = new ToriiTelemetryRecorder();
    const initial = recorder.recordFrame(
      makeFrame({ drawCalls: 12, triangles: 10000 }),
    );

    recorder.updateRenderStats(16, 24500);

    expect(recorder.getSnapshot()).toBe(initial);
    expect(win.__toriiTelemetry).toBe(initial);
    expect(initial.drawCalls).toBe(16);
    expect(initial.triangles).toBe(24500);
  });

  it("tracks renderedFramesWhenIdle: 0 on settling frame, increments on idle leaks, resets on active -> idle", () => {
    const recorder = new ToriiTelemetryRecorder();

    recorder.recordFrame(makeFrame({ active: true }));
    expect(recorder.getSnapshot().renderedFramesWhenIdle).toBe(0);

    // Settling frame (active -> idle) is not an idle leak
    recorder.recordFrame(makeFrame({ active: false, petalsPaused: true }));
    expect(recorder.getSnapshot().renderedFramesWhenIdle).toBe(0);

    // Subsequent idle frames count as leaks
    recorder.recordFrame(makeFrame({ active: false, petalsPaused: true }));
    recorder.recordFrame(makeFrame({ active: false, petalsPaused: true }));
    expect(recorder.getSnapshot().renderedFramesWhenIdle).toBe(2);

    // Explicit counter reset
    recorder.resetIdleFrameCounter();
    expect(recorder.getSnapshot().renderedFramesWhenIdle).toBe(0);

    recorder.recordFrame(makeFrame({ active: false, petalsPaused: true }));
    expect(recorder.getSnapshot().renderedFramesWhenIdle).toBe(1);

    // Active -> idle transition resets counter again
    recorder.recordFrame(makeFrame({ active: true }));
    recorder.recordFrame(makeFrame({ active: false, petalsPaused: true }));
    expect(recorder.getSnapshot().renderedFramesWhenIdle).toBe(0);
  });

  it("publishes and clears window.__toriiTelemetry and reuses snapshot reference", () => {
    const win = {} as Window;
    vi.stubGlobal("window", win);

    const recorder = new ToriiTelemetryRecorder();
    const first = recorder.recordFrame(makeFrame({ gateIndex: 1 }));
    expect(win.__toriiTelemetry).toBe(first);
    expect(win.__toriiTelemetry?.gateIndex).toBe(1);

    const second = recorder.recordFrame(makeFrame({ gateIndex: 4 }));
    expect(second).toBe(first);
    expect(win.__toriiTelemetry?.gateIndex).toBe(4);

    clearToriiTelemetry();
    expect(win.__toriiTelemetry).toBeUndefined();

    publishToriiTelemetry(second);
    expect(win.__toriiTelemetry).toBe(second);

    recorder.reset();
    expect(win.__toriiTelemetry).toBeUndefined();
    expect(recorder.getSnapshot().avgFps).toBe(0);
    expect(recorder.getSnapshot().renderedFramesWhenIdle).toBe(0);
  });

  it("progresses quality step-down from high -> balanced -> eco -> static2d via resolveQualityBudget and stepDownQualityTier", async () => {
    const desktopEnv: QualityEnvironment = {
      isMobile: false,
      osReduced: false,
      webglSupported: true,
      deviceMemoryGb: 8,
    };

    const budgetTiers: QualityTier[] = [];
    for (let step = 0; step <= MAX_AUTO_QUALITY_STEP; step += 1) {
      const tier = resolveQualityBudget("auto", desktopEnv, step).tier;
      if (budgetTiers[budgetTiers.length - 1] !== tier) {
        budgetTiers.push(tier);
      }
    }
    expect(budgetTiers).toEqual(["high", "balanced", "eco", "static2d"]);

    const storageMap = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => storageMap.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storageMap.set(key, value);
        },
        removeItem: (key: string) => {
          storageMap.delete(key);
        },
      },
      matchMedia: () => ({
        matches: false,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
      addEventListener: () => {},
    });
    vi.stubGlobal("document", {
      documentElement: {
        classList: { toggle: () => {} },
        dataset: {} as Record<string, string>,
      },
    });
    vi.stubGlobal("navigator", { deviceMemory: 8 });

    vi.resetModules();
    const motion = await import("@/hooks/useMotionPreference");
    motion.setQualityPreference("auto");

    const storeTiers: QualityTier[] = [motion.getMotionSnapshot().qualityTier];
    for (let i = 0; i < MAX_AUTO_QUALITY_STEP; i += 1) {
      motion.stepDownQualityTier();
      const tier = motion.getMotionSnapshot().qualityTier;
      if (storeTiers[storeTiers.length - 1] !== tier) {
        storeTiers.push(tier);
      }
    }

    expect(storeTiers).toEqual(["high", "balanced", "eco", "static2d"]);
    expect(motion.getMotionSnapshot().lowPerf).toBe(true);
  });

  it("skips wake delta after markInactive() without incrementing renderedFramesWhenIdle and resumes normal recording", () => {
    const recorder = new ToriiTelemetryRecorder();

    // Wake and record steady 60 FPS active frames.
    recorder.recordFrame(makeFrame({ active: true, deltaSec: 0.2 }));
    for (let i = 0; i < 10; i += 1) {
      recorder.recordFrame(makeFrame({ active: true, deltaSec: 1 / 60 }));
    }

    const beforeHide = {
      lastFrameMs: recorder.getSnapshot().lastFrameMs,
      avgFps: recorder.getSnapshot().avgFps,
      p95FrameMs: recorder.getSnapshot().p95FrameMs,
      renderedFramesWhenIdle: recorder.getSnapshot().renderedFramesWhenIdle,
    };

    // Simulate hidden tab via markInactive(); must not increment idle counter.
    recorder.markInactive();
    expect(recorder.getSnapshot().renderedFramesWhenIdle).toBe(
      beforeHide.renderedFramesWhenIdle,
    );

    // First active frame after returning from hidden tab has a 60s gap; must be skipped.
    const wakeSnap = recorder.recordFrame(
      makeFrame({ active: true, deltaSec: 60 }),
    );
    expect(wakeSnap.lastFrameMs).toBe(beforeHide.lastFrameMs);
    expect(wakeSnap.avgFps).toBe(beforeHide.avgFps);
    expect(wakeSnap.p95FrameMs).toBe(beforeHide.p95FrameMs);
    expect(wakeSnap.renderedFramesWhenIdle).toBe(0);

    // Next active frame records normally.
    const resumedSnap = recorder.recordFrame(
      makeFrame({ active: true, deltaSec: 0.02 }),
    );
    expect(resumedSnap.lastFrameMs).toBeCloseTo(20, 4);
    expect(resumedSnap.avgFps).toBeGreaterThan(55);
    expect(resumedSnap.avgFps).toBeLessThan(60);
  });

  describe("ActivePerfWindowTracker", () => {
    const replayDreiBurstWindows = (
      startMs: number,
      durationMs: number,
      targetFps: number,
      windowMs = 250,
    ): number[][] => {
      const dt = 1000 / targetFps;
      const completed: number[][] = [];
      let frames: number[] = [];
      for (let t = startMs; t <= startMs + durationMs + 1e-6; t += dt) {
        frames.push(t);
        const spanMs = frames[frames.length - 1] - frames[0];
        if (spanMs >= windowMs) {
          completed.push(frames);
          // Match Drei PerformanceMonitor: clear frames so the next window
          // starts on the next rendered frame rather than reusing the endpoint.
          frames = [];
        }
      }
      return completed;
    };

    it("judges each window against the floor of its own situation", () => {
      const walking = new ActivePerfWindowTracker();
      const resting = new ActivePerfWindowTracker();
      const declines = { walking: 0, resting: 0 };
      for (let i = 0; i < 20; i++) {
        if (walking.recordWindow(40, 45)) declines.walking++;
        if (resting.recordWindow(28, 15)) declines.resting++;
      }
      expect(declines).toEqual({ walking: 2, resting: 0 });
    });

    it("keeps steady 30 FPS in 3D and triggers decline on burst 3 across 100 bursts at 20 FPS", () => {
      const steadyTracker = new ActivePerfWindowTracker();
      const slowTracker = new ActivePerfWindowTracker();
      let steadyDeclines = 0;
      const declineBursts: number[] = [];
      let cursorMs = 1000;

      for (let burst = 1; burst <= 100; burst += 1) {
        for (const frames of replayDreiBurstWindows(cursorMs, 1330, 30)) {
          const fps = computeWindowFpsFromFrames(frames, 0);
          expect(fps).toBeCloseTo(30, 4);
          if (steadyTracker.recordWindow(fps)) {
            steadyDeclines += 1;
          }
        }
        const slowWindows = replayDreiBurstWindows(cursorMs, 1330, 20);
        expect(slowWindows).toHaveLength(4);
        for (const frames of slowWindows) {
          const fps = computeWindowFpsFromFrames(frames, 0);
          expect(fps).toBeCloseTo(20, 4);
          if (slowTracker.recordWindow(fps)) {
            declineBursts.push(burst);
          }
        }
        cursorMs += 1330 + 5000;
      }

      expect(steadyDeclines).toBe(0);
      expect(declineBursts[0]).toBe(3);
      expect(declineBursts).toHaveLength(40);
    });

    it("triggers 0 declines across 100 separate 1.33s Drei-style bursts at 60 FPS", () => {
      const tracker = new ActivePerfWindowTracker();
      let declines = 0;
      let cursorMs = 1000;

      for (let burst = 1; burst <= 100; burst += 1) {
        const windows = replayDreiBurstWindows(cursorMs, 1330, 60);
        for (const frames of windows) {
          const fps = computeWindowFpsFromFrames(frames, 0);
          expect(fps).toBeCloseTo(60, 4);
          if (tracker.recordWindow(fps)) {
            declines += 1;
          }
        }
        cursorMs += 1330 + 5000;
      }

      expect(declines).toBe(0);
    });

    it("returns false for 7 slow + 3 fast, true for 8 slow + 2 fast, ignores non-positive/non-finite, and resets cleanly", () => {
      const tracker = new ActivePerfWindowTracker();

      // Non-finite and <= 0 values must be ignored.
      expect(tracker.recordWindow(0)).toBe(false);
      expect(tracker.recordWindow(-10)).toBe(false);
      expect(tracker.recordWindow(Number.NaN)).toBe(false);
      expect(tracker.recordWindow(Number.POSITIVE_INFINITY)).toBe(false);

      // 7 slow (< 26) + 3 fast (>= 26) => false (7 <= 7.5).
      let result = false;
      for (let i = 0; i < 7; i += 1) {
        result = tracker.recordWindow(18);
        expect(result).toBe(false);
      }
      for (let i = 0; i < 3; i += 1) {
        result = tracker.recordWindow(60);
      }
      expect(result).toBe(false);

      // 8 slow + 2 fast => true on the 10th window (8 > 7.5) and resets count to 0.
      for (let i = 0; i < 8; i += 1) {
        expect(tracker.recordWindow(18)).toBe(false);
      }
      expect(tracker.recordWindow(60)).toBe(false);
      expect(tracker.recordWindow(60)).toBe(true);

      // After automatic reset, 9 slow windows alone must not trigger yet.
      for (let i = 0; i < 9; i += 1) {
        expect(tracker.recordWindow(18)).toBe(false);
      }
      expect(tracker.recordWindow(18)).toBe(true);
    });

    it("falls back to fallbackFps when frames are missing, too short, or have non-positive span", () => {
      expect(computeWindowFpsFromFrames(undefined, 52)).toBe(52);
      expect(computeWindowFpsFromFrames([], 52)).toBe(52);
      expect(computeWindowFpsFromFrames([100], 52)).toBe(52);
      expect(computeWindowFpsFromFrames([100, 100], 52)).toBe(52);
      expect(computeWindowFpsFromFrames([200, 100], 52)).toBe(52);
      expect(computeWindowFpsFromFrames([Number.NaN, 250], 52)).toBe(52);
    });

    it("computes unbiased 24 FPS from 250ms Drei-style frame streams and triggers decline on burst 3 across 100 1.33s bursts", () => {
      const replayBurstWindows = (
        startMs: number,
        durationMs: number,
        targetFps: number,
        windowMs = 250,
      ): number[][] => {
        const dt = 1000 / targetFps;
        const completed: number[][] = [];
        let frames: number[] = [];
        for (let t = startMs; t <= startMs + durationMs + 1e-6; t += dt) {
          frames.push(t);
          const spanMs = frames[frames.length - 1] - frames[0];
          if (spanMs >= windowMs) {
            completed.push(frames);
            // Match Drei PerformanceMonitor: clear frames so the next window
            // starts on the next rendered frame rather than reusing the endpoint.
            frames = [];
          }
        }
        return completed;
      };

      const tracker = new ActivePerfWindowTracker();
      const naiveTracker = new ActivePerfWindowTracker();
      const declineBursts: number[] = [];
      let naiveDeclines = 0;
      let cursorMs = 1000;

      for (let burst = 1; burst <= 100; burst += 1) {
        const windows = replayBurstWindows(cursorMs, 1330, 24);
        expect(windows).toHaveLength(4);

        for (const frames of windows) {
          const spanMs = frames[frames.length - 1] - frames[0];
          const naiveFps = (frames.length / spanMs) * 1000;
          const unbiasedFps = computeWindowFpsFromFrames(frames, naiveFps);

          expect(naiveFps).toBeGreaterThan(26);
          expect(unbiasedFps).toBeCloseTo(24, 4);

          if (naiveTracker.recordWindow(naiveFps)) {
            naiveDeclines += 1;
          }
          if (tracker.recordWindow(unbiasedFps)) {
            declineBursts.push(burst);
          }
        }
        cursorMs += 1330 + 5000;
      }

      expect(naiveDeclines).toBe(0);
      expect(declineBursts[0]).toBe(3);
      expect(declineBursts).toHaveLength(40);
    });

    it("triggers 0 declines across 100 Drei-style 1.33s bursts at 60 FPS", () => {
      const tracker = new ActivePerfWindowTracker();
      const dt = 1000 / 60;
      let declines = 0;
      let cursorMs = 1000;

      for (let burst = 1; burst <= 100; burst += 1) {
        let frames: number[] = [];
        for (let t = cursorMs; t <= cursorMs + 1330 + 1e-6; t += dt) {
          frames.push(t);
          const spanMs = frames[frames.length - 1] - frames[0];
          if (spanMs >= 250) {
            const naiveFps = (frames.length / spanMs) * 1000;
            const unbiasedFps = computeWindowFpsFromFrames(frames, naiveFps);
            expect(unbiasedFps).toBeCloseTo(60, 4);
            if (tracker.recordWindow(unbiasedFps)) {
              declines += 1;
            }
            frames = [];
          }
        }
        cursorMs += 1330 + 5000;
      }

      expect(declines).toBe(0);
    });

    it("weights severely stalled <10 FPS multi-second windows up to 2 slots without affecting >=10 FPS streams", () => {
      expect(computePerfWindowSlots([0, 260], 45)).toBe(1);
      expect(computePerfWindowSlots([0, 260], 12)).toBe(1);
      expect(computePerfWindowSlots([0, 400], 5)).toBe(1);
      expect(computePerfWindowSlots([0, 600], 3)).toBe(2);
      expect(computePerfWindowSlots([0, 1400], 0.7)).toBe(2);
      expect(computePerfWindowSlots([0, 5000], 0.2)).toBe(2);
      expect(computePerfWindowSlots(undefined, 1)).toBe(1);
    });
  });
});

describe("ScenePerfMonitor", () => {
  /** Feeds the monitor the 250 ms windows that PerformanceMonitor would close. */
  function session(precision = 0) {
    const monitor = new ScenePerfMonitor();
    const round = (ms: number) =>
      precision ? Math.round(ms / precision) * precision : ms;
    let now = 1_000;
    let frames: number[] = [];
    let steps = 0;
    const run = (
      ms: number,
      fps: number,
      walking: boolean,
      effects = false,
    ) => {
      for (const end = now + ms; now < end; now += 1000 / fps) {
        frames.push(round(now));
        if (frames[frames.length - 1] - frames[0] < 250) continue;
        if (monitor.record({ fps, frames }, walking, effects)) steps++;
        frames = [];
      }
    };
    return {
      /** A short walk between neighbouring gates, a settled page, then a nap. */
      visit(walkFps: number, restFps: number, effects = false) {
        run(1_231, walkFps, true, effects);
        run(2_000, restFps, false);
        monitor.sleep(round(now));
        now += 8_000;
      },
      run,
      /** The view drifts with the page between two rests at the capped rate. */
      scroll(ms: number, fps: number) {
        run(700, 30, false, true);
        monitor.setMoving(true, round(now));
        run(ms, fps, false, true);
        monitor.setMoving(false, round(now));
        run(700, 30, false, true);
      },
      get steps() {
        return steps;
      },
    };
  }

  it("steps down after a few short walks at 20 fps, however long the rests", () => {
    const scene = session();
    for (let i = 0; i < 4; i++) scene.visit(20, 20);
    expect(scene.steps).toBeGreaterThan(0);
  });

  it("never counts capped rests as slow", () => {
    const scene = session();
    for (let i = 0; i < 40; i++) scene.visit(60, 20);
    expect(scene.steps).toBe(0);
  });

  it.each([
    [20, true],
    [45, false],
    [60, false],
  ])("judges scrolling at %i fps like a walk", (fps, slow) => {
    const scene = session();
    for (let i = 0; i < 6; i++) scene.scroll(1_500, fps);
    expect(scene.steps > 0).toBe(slow);
  });

  it("does not blame short drifts for the capped frames around them", () => {
    const scene = session();
    for (let i = 0; i < 60; i++) scene.scroll(300, 60);
    expect(scene.steps).toBe(0);
  });

  it("drops the window around a nap, and only that one", () => {
    const monitor = new ScenePerfMonitor();
    const slow = (at: number) => ({
      fps: 10,
      frames: [at, at + 100, at + 200],
    });
    const nap = (at: number) => ({ fps: 1, frames: [at, at + 33, at + 9_000] });
    for (let i = 0; i < 40; i++) {
      monitor.sleep(i * 10_000 + 40);
      expect(monitor.record(nap(i * 10_000), true, false)).toBe(false);
    }
    // Ten full windows are due from here on, none lost to the last nap.
    const results = Array.from({ length: 10 }, (_, i) =>
      monitor.record(slow(500_000 + i * 300), true, false),
    );
    expect(results.indexOf(true)).toBe(9);
  });

  it.each([
    [45, true],
    [26, false],
  ])("keeps a steady %i fps walk with timers rounded to 0.1 ms", (fps, fx) => {
    for (const precision of [0.1, 1]) {
      const scene = session(precision);
      for (let i = 0; i < 40; i++) scene.visit(fps, 30, fx);
      expect(scene.steps).toBe(0);
    }
  });

  it("sheds effects below 45 fps, but keeps 3D down to 26", () => {
    for (const effects of [true, false]) {
      const scene = session();
      scene.run(6_000, 35, true, effects);
      expect(scene.steps > 0).toBe(effects);
    }
  });
});
