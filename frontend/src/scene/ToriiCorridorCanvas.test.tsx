import { useTexture } from "@react-three/drei";
import { _roots } from "@react-three/fiber";
import { Fragment, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ErrorBoundary3D } from "./ErrorBoundary3D";
import {
  ToriiCorridorScene,
  getStoneTexturePaths,
  recoverToriiLoaderCachesIfNeeded,
  resetToriiLoaderRecoveryForTest,
} from "./ToriiCorridorScene";
import { resolveCorridorTarget } from "./corridorMap";
import { resolveQualityBudget } from "./qualityTier";

type Cleanup = () => void;

interface EffectSlot {
  deps: readonly unknown[] | undefined;
  effect: () => Cleanup | undefined;
  cleanup?: Cleanup;
  pending: boolean;
}

interface MemoSlot {
  deps: readonly unknown[] | undefined;
  value: unknown;
}

interface FiberInstance {
  states: unknown[];
  refs: Array<{ current: unknown }>;
  effects: Map<number, EffectSlot>;
  memos: Map<number, MemoSlot>;
}

function depsChanged(
  prev: readonly unknown[] | undefined,
  next: readonly unknown[] | undefined,
): boolean {
  if (!prev || !next) return true;
  if (prev.length !== next.length) return true;
  return prev.some((value, idx) => !Object.is(value, next[idx]));
}

const harness = vi.hoisted(() => {
  const fibers = new Map<string, FiberInstance>();
  let active = false;
  let currentFiber: FiberInstance | null = null;
  let hookCursor = 0;
  let pendingRerender = false;
  let throwInWebGLRenderer = false;
  let webglRendererCalls = 0;

  return {
    get active() {
      return active;
    },
    set active(next: boolean) {
      active = next;
    },
    get currentFiber() {
      return currentFiber;
    },
    set currentFiber(next: FiberInstance | null) {
      currentFiber = next;
    },
    get pendingRerender() {
      return pendingRerender;
    },
    set pendingRerender(next: boolean) {
      pendingRerender = next;
    },
    get throwInWebGLRenderer() {
      return throwInWebGLRenderer;
    },
    set throwInWebGLRenderer(next: boolean) {
      throwInWebGLRenderer = next;
    },
    get webglRendererCalls() {
      return webglRendererCalls;
    },
    incWebglRendererCalls() {
      webglRendererCalls += 1;
    },
    nextCursor() {
      return hookCursor++;
    },
    resetCursor() {
      hookCursor = 0;
    },
    fibers,
    unmountAll() {
      for (const fiber of fibers.values()) {
        for (const slot of fiber.effects.values()) {
          slot.cleanup?.();
        }
      }
      fibers.clear();
    },
    reset() {
      this.unmountAll();
      active = false;
      currentFiber = null;
      hookCursor = 0;
      pendingRerender = false;
      throwInWebGLRenderer = false;
      webglRendererCalls = 0;
    },
  };
});

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const realUseState = actual.useState;
  const realUseRef = actual.useRef;
  const realUseMemo = actual.useMemo;
  const realUseCallback = actual.useCallback;
  const realUseEffect = actual.useEffect;
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)) => {
      if (!harness.active || !harness.currentFiber) {
        return realUseState(initial);
      }
      const fiber = harness.currentFiber;
      const idx = harness.nextCursor();
      if (!(idx in fiber.states)) {
        fiber.states[idx] =
          typeof initial === "function" ? (initial as () => T)() : initial;
      }
      const setState = (next: T | ((prev: T) => T)) => {
        const prev = fiber.states[idx] as T;
        const resolved =
          typeof next === "function" ? (next as (p: T) => T)(prev) : next;
        if (!Object.is(prev, resolved)) {
          fiber.states[idx] = resolved;
          harness.pendingRerender = true;
        }
      };
      return [fiber.states[idx] as T, setState] as const;
    },
    useRef: <T,>(initial: T) => {
      if (!harness.active || !harness.currentFiber) {
        return realUseRef(initial);
      }
      const fiber = harness.currentFiber;
      const idx = harness.nextCursor();
      if (!(idx in fiber.refs)) {
        fiber.refs[idx] = { current: initial };
      }
      return fiber.refs[idx] as { current: T };
    },
    useMemo: <T,>(factory: () => T, deps: readonly unknown[]) => {
      if (!harness.active || !harness.currentFiber) {
        return realUseMemo(factory, deps);
      }
      const fiber = harness.currentFiber;
      const idx = harness.nextCursor();
      const existing = fiber.memos.get(idx);
      if (!existing || depsChanged(existing.deps, deps)) {
        const value = factory();
        fiber.memos.set(idx, { deps, value });
        return value;
      }
      return existing.value as T;
    },
    useCallback: <T extends (...args: never[]) => unknown>(
      fn: T,
      deps: readonly unknown[],
    ) => {
      if (!harness.active || !harness.currentFiber) {
        return realUseCallback(fn, deps);
      }
      const fiber = harness.currentFiber;
      const idx = harness.nextCursor();
      const existing = fiber.memos.get(idx);
      if (!existing || depsChanged(existing.deps, deps)) {
        fiber.memos.set(idx, { deps, value: fn });
        return fn;
      }
      return existing.value as T;
    },
    useEffect: (
      effect: () => Cleanup | undefined,
      deps?: readonly unknown[],
    ) => {
      if (!harness.active || !harness.currentFiber) {
        return realUseEffect(effect, deps);
      }
      const fiber = harness.currentFiber;
      const idx = harness.nextCursor();
      const existing = fiber.effects.get(idx);
      if (!existing) {
        fiber.effects.set(idx, { deps, effect, pending: true });
      } else if (depsChanged(existing.deps, deps)) {
        existing.deps = deps;
        existing.effect = effect;
        existing.pending = true;
      }
    },
  };
});

vi.mock("three", async (importOriginal) => {
  const actual = await importOriginal<typeof import("three")>();
  class MockWebGLRenderer extends actual.WebGLRenderer {
    constructor(...args: ConstructorParameters<typeof actual.WebGLRenderer>) {
      harness.incWebglRendererCalls();
      if (harness.throwInWebGLRenderer) {
        throw new Error("WebGLRenderer init failed");
      }
      super(...args);
    }
  }
  return {
    ...actual,
    WebGLRenderer: MockWebGLRenderer as unknown as typeof actual.WebGLRenderer,
  };
});

import {
  ToriiCorridorCanvas,
  type ToriiCorridorCanvasProps,
  corridorDpr,
} from "./ToriiCorridorCanvas";

interface MockDomNodes {
  container: {
    getBoundingClientRect: () => {
      width: number;
      height: number;
      top: number;
      left: number;
    };
  };
  canvas: {
    getContext: ReturnType<typeof vi.fn>;
    addEventListener: ReturnType<typeof vi.fn>;
    removeEventListener: ReturnType<typeof vi.fn>;
  };
}

function mountCanvasWithRefs(
  props: ToriiCorridorCanvasProps,
  dom: MockDomNodes,
): void {
  const attachRefs = (node: ReactNode): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const child of node) attachRefs(child);
      return;
    }
    if (!("type" in node)) return;
    const el = node as ReactElement<
      Record<string, unknown> & { ref?: { current: unknown } }
    >;
    if (el.type === Fragment) {
      attachRefs(el.props.children as ReactNode);
      return;
    }
    const refObj = (el.props.ref ??
      (el as unknown as { ref?: { current: unknown } }).ref) as
      | { current: unknown }
      | undefined;
    if (
      el.type === "div" &&
      el.props["data-ocid"] === "torii.canvas" &&
      refObj
    ) {
      refObj.current = dom.container;
    }
    if (el.type === "canvas" && refObj) {
      refObj.current = dom.canvas;
    }
    attachRefs(el.props.children as ReactNode);
  };

  let fiber = harness.fibers.get("canvas");
  if (!fiber) {
    fiber = { states: [], refs: [], effects: new Map(), memos: new Map() };
    harness.fibers.set("canvas", fiber);
  }

  let passes = 0;
  do {
    harness.pendingRerender = false;
    harness.active = true;
    harness.currentFiber = fiber;
    harness.resetCursor();
    try {
      const rendered = ToriiCorridorCanvas(props);
      attachRefs(rendered);
      for (const slot of fiber.effects.values()) {
        if (!slot.pending) continue;
        slot.pending = false;
        slot.cleanup?.();
        slot.cleanup = slot.effect() ?? undefined;
      }
    } finally {
      harness.active = false;
      harness.currentFiber = null;
    }
    passes += 1;
  } while (harness.pendingRerender && passes < 5);
}

function makeProps(
  overrides: Partial<ToriiCorridorCanvasProps> = {},
): ToriiCorridorCanvasProps {
  const target = resolveCorridorTarget("/");
  if (!target) {
    throw new Error("Expected corridor target for '/'");
  }
  const budget = resolveQualityBudget("high", {
    isMobile: false,
    osReduced: false,
    webglSupported: true,
    deviceMemoryGb: 8,
    motionReduced: false,
    lowPerf: false,
  });
  return {
    target,
    theme: "light",
    budget,
    examLocked: false,
    reducedMotion: false,
    qualityPreference: "high",
    onReady: vi.fn(),
    onStepDownQuality: vi.fn(),
    onContextLost: vi.fn(),
    ...overrides,
  };
}

describe("ToriiCorridorCanvas single-canvas R3F init", () => {
  it("bounds CPU raster work without changing hardware or unknown DPR", () => {
    const context = (name?: string) =>
      ({
        getExtension: () => (name ? { UNMASKED_RENDERER_WEBGL: 1 } : null),
        getParameter: () => name,
      }) as unknown as WebGL2RenderingContext;
    const dpr = makeProps().budget.dpr;
    expect(
      corridorDpr(context("ANGLE SwiftShader"), 1280 * 800, dpr),
    ).toBeCloseTo(0.3);
    // The scene knows a software renderer by a ratio below 1, in any window.
    expect(corridorDpr(context("llvmpipe"), 320 * 270, dpr)).toBeLessThan(1);
    expect(corridorDpr(context("NVIDIA RTX"), 1280 * 800, dpr)).toBe(dpr);
    expect(corridorDpr(context(), 1280 * 800, dpr)).toBe(dpr);
  });
  beforeEach(() => {
    harness.reset();
    _roots.clear();
  });

  afterEach(() => {
    harness.reset();
    _roots.clear();
    vi.unstubAllGlobals();
  });

  it("invokes onContextLost with 0 leaked R3F roots and 0 unhandled rejections when getContext('webgl2') returns null", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);

    try {
      const onContextLost = vi.fn();
      const getContext = vi.fn(() => null);
      mountCanvasWithRefs(makeProps({ onContextLost }), {
        container: {
          getBoundingClientRect: () => ({
            width: 800,
            height: 600,
            top: 0,
            left: 0,
          }),
        },
        canvas: {
          getContext,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        },
      });

      await new Promise((r) => setTimeout(r, 0));

      expect(getContext).toHaveBeenCalledTimes(1);
      expect(getContext).toHaveBeenCalledWith("webgl2", {
        antialias: true,
        alpha: false,
        powerPreference: "high-performance",
      });
      expect(harness.webglRendererCalls).toBe(0);
      expect(onContextLost).toHaveBeenCalledTimes(1);
      expect(_roots.size).toBe(0);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("invokes onContextLost with 0 leaked R3F roots and 0 unhandled rejections when THREE.WebGLRenderer throws", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);

    try {
      harness.throwInWebGLRenderer = true;
      const onContextLost = vi.fn();
      const fakeContext = {} as WebGL2RenderingContext;
      const getContext = vi.fn(() => fakeContext);

      mountCanvasWithRefs(makeProps({ onContextLost }), {
        container: {
          getBoundingClientRect: () => ({
            width: 1024,
            height: 768,
            top: 0,
            left: 0,
          }),
        },
        canvas: {
          getContext,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        },
      });

      await new Promise((r) => setTimeout(r, 0));

      expect(getContext).toHaveBeenCalledTimes(1);
      expect(harness.webglRendererCalls).toBe(1);
      expect(onContextLost).toHaveBeenCalledTimes(1);
      expect(_roots.size).toBe(0);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("limits post-ready ErrorBoundary3D recovery to the failed texture tier without marking GLBs dirty", () => {
    resetToriiLoaderRecoveryForTest();
    const clearTexSpy = vi
      .spyOn(useTexture, "clear")
      .mockImplementation(() => {});
    const onReady = vi.fn();
    const onAssetError = vi.fn();

    const findInSceneJsx = (
      targetType: unknown,
    ): ReactElement<Record<string, unknown>> | null => {
      const fiber = harness.fibers.get("canvas");
      if (!fiber) return null;
      const walk = (
        node: unknown,
      ): ReactElement<Record<string, unknown>> | null => {
        if (!node || typeof node !== "object") return null;
        if (Array.isArray(node)) {
          for (const item of node) {
            const hit = walk(item);
            if (hit) return hit;
          }
          return null;
        }
        const el = node as ReactElement<Record<string, unknown>>;
        if (el.type === targetType) return el;
        return walk(el.props?.children);
      };
      for (const slot of fiber.memos.values()) {
        const hit = walk(slot.value);
        if (hit) return hit;
      }
      return null;
    };

    try {
      const dom: MockDomNodes = {
        container: {
          getBoundingClientRect: () => ({
            width: 0,
            height: 0,
            top: 0,
            left: 0,
          }),
        },
        canvas: {
          getContext: vi.fn(() => null),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        },
      };

      const ecoBudget = resolveQualityBudget("eco", {
        isMobile: false,
        osReduced: false,
        webglSupported: true,
        deviceMemoryGb: 8,
        motionReduced: false,
        lowPerf: false,
      });
      const highBudget = resolveQualityBudget("high", {
        isMobile: false,
        osReduced: false,
        webglSupported: true,
        deviceMemoryGb: 8,
        motionReduced: false,
        lowPerf: false,
      });

      // 1. Mount ready on Eco (stone-1k) and confirm walkway loaded.
      mountCanvasWithRefs(
        makeProps({
          qualityPreference: "eco",
          budget: ecoBudget,
          onReady,
          onAssetError,
        }),
        dom,
      );
      const sceneEl = findInSceneJsx(ToriiCorridorScene);
      expect(sceneEl).not.toBeNull();
      (sceneEl?.props.onReady as () => void)();
      (sceneEl?.props.onStoneTierLoaded as (tier: string) => void)("stone-1k");
      expect(onReady).toHaveBeenCalledTimes(1);

      // 2. Switch to High (stone-2k) and trigger inner ErrorBoundary3D onError.
      mountCanvasWithRefs(
        makeProps({
          qualityPreference: "high",
          budget: highBudget,
          onReady,
          onAssetError,
        }),
        dom,
      );
      const boundaryEl = findInSceneJsx(ErrorBoundary3D);
      expect(boundaryEl).not.toBeNull();
      (boundaryEl?.props.onError as () => void)();

      // Evicted ONLY the failed stone-2k texture; full GLB recovery NOT triggered!
      expect(clearTexSpy).toHaveBeenCalledTimes(1);
      expect(clearTexSpy).toHaveBeenCalledWith(
        getStoneTexturePaths("stone-2k"),
      );
      expect(recoverToriiLoaderCachesIfNeeded()).toBe(false);
      expect(onAssetError).toHaveBeenCalledTimes(1);
    } finally {
      clearTexSpy.mockRestore();
      resetToriiLoaderRecoveryForTest();
    }
  });

  it("does not evict walkway-confirmed stone textures on unmount before first HDRI finishes", () => {
    resetToriiLoaderRecoveryForTest();
    const clearTexSpy = vi
      .spyOn(useTexture, "clear")
      .mockImplementation(() => {});

    const findSceneEl = (): ReactElement<Record<string, unknown>> | null => {
      const fiber = harness.fibers.get("canvas");
      if (!fiber) return null;
      const walk = (
        node: unknown,
      ): ReactElement<Record<string, unknown>> | null => {
        if (!node || typeof node !== "object") return null;
        if (Array.isArray(node)) {
          for (const item of node) {
            const hit = walk(item);
            if (hit) return hit;
          }
          return null;
        }
        const el = node as ReactElement<Record<string, unknown>>;
        if (el.type === ToriiCorridorScene) return el;
        return walk(el.props?.children);
      };
      for (const slot of fiber.memos.values()) {
        const hit = walk(slot.value);
        if (hit) return hit;
      }
      return null;
    };

    try {
      const ecoBudget = resolveQualityBudget("eco", {
        isMobile: false,
        osReduced: false,
        webglSupported: true,
        deviceMemoryGb: 8,
        motionReduced: false,
        lowPerf: false,
      });
      mountCanvasWithRefs(
        makeProps({ qualityPreference: "eco", budget: ecoBudget }),
        {
          container: {
            getBoundingClientRect: () => ({
              width: 0,
              height: 0,
              top: 0,
              left: 0,
            }),
          },
          canvas: {
            getContext: vi.fn(() => null),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
          },
        },
      );

      const sceneEl = findSceneEl();
      expect(sceneEl).not.toBeNull();
      (sceneEl?.props.onReady as () => void)();
      // Walkway confirms stone-1k BEFORE HDRI finishes (onAssetLoaded never called).
      (sceneEl?.props.onStoneTierLoaded as (tier: string) => void)("stone-1k");

      // Unmount canvas -> must NOT clear loaded stone-1k or mark GLBs dirty.
      harness.unmountAll();
      expect(clearTexSpy).not.toHaveBeenCalled();
      expect(recoverToriiLoaderCachesIfNeeded()).toBe(false);
    } finally {
      clearTexSpy.mockRestore();
      resetToriiLoaderRecoveryForTest();
    }
  });
});
