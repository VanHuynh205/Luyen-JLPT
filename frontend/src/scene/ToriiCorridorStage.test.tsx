import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { MotionState } from "@/hooks/useMotionPreference";
import type { ResolvedTheme } from "@/hooks/useThemePreference";
import {
  Fragment,
  type ReactElement,
  type ReactNode,
  Suspense,
  useEffect,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resetCorridorRouteStoreForTests,
  setCorridorPathname,
} from "./corridorRouteStore";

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

interface SubscriptionSlot {
  subscribe: unknown;
  unsubscribe: () => void;
}

interface FiberInstance {
  type: unknown;
  states: unknown[];
  refs: Array<{ current: unknown }>;
  effects: Map<number, EffectSlot>;
  memos: Map<number, MemoSlot>;
  subscriptions: Map<number, SubscriptionSlot>;
  mounted: boolean;
}

function depsChanged(
  prev: readonly unknown[] | undefined,
  next: readonly unknown[] | undefined,
): boolean {
  if (!prev || !next) return true;
  if (prev.length !== next.length) return true;
  return prev.some((value, idx) => !Object.is(value, next[idx]));
}

const reconciler = vi.hoisted(() => {
  const fibers = new Map<string, FiberInstance>();
  let active = false;
  let currentFiber: FiberInstance | null = null;
  let hookCursor = 0;
  let onExternalChange: (() => void) | null = null;
  let pendingRerender = false;
  let renderedDivClasses: string[] = [];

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
    set currentFiber(fiber: FiberInstance | null) {
      currentFiber = fiber;
    },
    get onExternalChange() {
      return onExternalChange;
    },
    set onExternalChange(fn: (() => void) | null) {
      onExternalChange = fn;
    },
    get pendingRerender() {
      return pendingRerender;
    },
    set pendingRerender(next: boolean) {
      pendingRerender = next;
    },
    get renderedDivClasses() {
      return renderedDivClasses;
    },
    set renderedDivClasses(next: string[]) {
      renderedDivClasses = next;
    },
    triggerRerender() {
      if (active) {
        pendingRerender = true;
      } else {
        onExternalChange?.();
      }
    },
    nextCursor() {
      return hookCursor++;
    },
    resetCursor() {
      hookCursor = 0;
    },
    fibers,
    unmountFiber(key: string) {
      const fiber = fibers.get(key);
      if (!fiber) return;
      for (const slot of fiber.effects.values()) {
        slot.cleanup?.();
      }
      for (const sub of fiber.subscriptions.values()) {
        sub.unsubscribe();
      }
      fibers.delete(key);
    },
    reset() {
      for (const key of Array.from(fibers.keys())) {
        this.unmountFiber(key);
      }
      active = false;
      currentFiber = null;
      hookCursor = 0;
      onExternalChange = null;
      pendingRerender = false;
      renderedDivClasses = [];
    },
  };
});

const mocks = vi.hoisted(() => ({
  motion: {
    preference: "auto",
    mode: "full",
    qualityPreference: "auto",
    qualityTier: "high",
    autoStep: 0,
    osReduced: false,
    webglSupported: true as boolean | null,
    lowPerf: false,
    setPreference: vi.fn(),
    setQualityPreference: vi.fn(),
    markLowPerf: vi.fn(),
    stepDownQualityTier: vi.fn(),
  } as MotionState,
  theme: "light" as ResolvedTheme,
  examLocked: false,
  isQuickLookupOverlay: false,
  checkMotionWebGL: vi.fn(),
  canvasModuleEvaluations: 0,
  canvasMountCount: 0,
  canvasUnmountCount: 0,
  canvasRenderProps: [] as Array<{
    target: { pathname: string; gateIndex: number };
    pathname: string;
    gateIndex: number;
    reducedMotion: boolean;
  }>,
  latestCanvasProps: null as {
    target: { pathname: string; gateIndex: number };
    budget: { tier: string; secondaryShadows: boolean };
    reducedMotion: boolean;
    onReady: () => void;
    onAssetLoaded?: (assetKey: string) => void;
    onContextLost: () => void;
  } | null,
  latestBoundaryOnError: null as (() => void) | null,
  stageMountCount: 0,
  siblingMountCount: 0,
  siblingUnmountCount: 0,
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const realUseState = actual.useState;
  const realUseRef = actual.useRef;
  const realUseMemo = actual.useMemo;
  const realUseCallback = actual.useCallback;
  const realUseEffect = actual.useEffect;
  const realUseSyncExternalStore = actual.useSyncExternalStore;
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)) => {
      if (!reconciler.active || !reconciler.currentFiber) {
        return realUseState(initial);
      }
      const fiber = reconciler.currentFiber;
      const idx = reconciler.nextCursor();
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
          reconciler.triggerRerender();
        }
      };
      return [fiber.states[idx] as T, setState] as const;
    },
    useRef: <T,>(initial: T) => {
      if (!reconciler.active || !reconciler.currentFiber) {
        return realUseRef(initial);
      }
      const fiber = reconciler.currentFiber;
      const idx = reconciler.nextCursor();
      if (!(idx in fiber.refs)) {
        fiber.refs[idx] = { current: initial };
      }
      return fiber.refs[idx] as { current: T };
    },
    useMemo: <T,>(factory: () => T, deps: readonly unknown[]) => {
      if (!reconciler.active || !reconciler.currentFiber) {
        return realUseMemo(factory, deps);
      }
      const fiber = reconciler.currentFiber;
      const idx = reconciler.nextCursor();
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
      if (!reconciler.active || !reconciler.currentFiber) {
        return realUseCallback(fn, deps);
      }
      const fiber = reconciler.currentFiber;
      const idx = reconciler.nextCursor();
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
      if (!reconciler.active || !reconciler.currentFiber) {
        return realUseEffect(effect, deps);
      }
      const fiber = reconciler.currentFiber;
      const idx = reconciler.nextCursor();
      const existing = fiber.effects.get(idx);
      if (!existing) {
        fiber.effects.set(idx, { deps, effect, pending: true });
      } else if (depsChanged(existing.deps, deps)) {
        existing.deps = deps;
        existing.effect = effect;
        existing.pending = true;
      }
    },
    useSyncExternalStore: <T,>(
      subscribe: (onStoreChange: () => void) => () => void,
      getSnapshot: () => T,
      getServerSnapshot?: () => T,
    ) => {
      if (!reconciler.active || !reconciler.currentFiber) {
        return realUseSyncExternalStore(
          subscribe,
          getSnapshot,
          getServerSnapshot,
        );
      }
      const fiber = reconciler.currentFiber;
      const idx = reconciler.nextCursor();
      const existing = fiber.subscriptions.get(idx);
      if (!existing || existing.subscribe !== subscribe) {
        existing?.unsubscribe();
        const unsubscribe = subscribe(() => {
          reconciler.triggerRerender();
        });
        fiber.subscriptions.set(idx, { subscribe, unsubscribe });
      }
      return getSnapshot();
    },
  };
});

vi.mock("@/adapters/native/windowContext", () => ({
  isQuickLookupOverlayWindow: () => mocks.isQuickLookupOverlay,
}));

vi.mock("@/hooks/useMotionPreference", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/useMotionPreference")>();
  return {
    ...actual,
    useMotionPreference: () => mocks.motion,
    checkMotionWebGL: () => mocks.checkMotionWebGL(),
  };
});

vi.mock("@/hooks/useThemePreference", () => ({
  useThemePreference: () => ({
    preference: mocks.theme,
    resolved: mocks.theme,
    setPreference: vi.fn(),
  }),
}));

vi.mock("@/hooks/useExamTimedLock", () => ({
  useExamTimedLock: () => mocks.examLocked,
}));

vi.mock("./ToriiCorridorCanvas", () => {
  mocks.canvasModuleEvaluations += 1;
  function MockToriiCorridorCanvas(props: {
    target: { pathname: string; gateIndex: number };
    budget: { tier: string; secondaryShadows: boolean };
    reducedMotion: boolean;
    onReady: () => void;
    onAssetLoaded?: (assetKey: string) => void;
    onContextLost: () => void;
  }) {
    mocks.latestCanvasProps = props;
    mocks.canvasRenderProps.push({
      target: props.target,
      pathname: props.target.pathname,
      gateIndex: props.target.gateIndex,
      reducedMotion: props.reducedMotion,
    });
    useEffect(() => {
      mocks.canvasMountCount += 1;
      return () => {
        mocks.canvasUnmountCount += 1;
      };
    }, []);
    return <div data-ocid="torii.canvas" data-gate={props.target.gateIndex} />;
  }
  return {
    __esModule: true,
    default: MockToriiCorridorCanvas,
    ToriiCorridorCanvas: MockToriiCorridorCanvas,
  };
});

import {
  ASSETS_3D_MAX_AGE_MS,
  ToriiCorridorStage,
  canFetch3DAssetsOfflineSafe,
  hasCached3DAssetsOffline,
  isCachedResponseFresh,
} from "./ToriiCorridorStage";
import {
  ASSETS_3D,
  ASSETS_3D_CACHE_NAME,
  RENDERED_TORII_MODEL_PATHS,
} from "./assetManifest";

const LAZY_SYMBOL = Symbol.for("react.lazy");

interface LazyComponentType {
  $$typeof: symbol;
  _payload: unknown;
  _init: (payload: unknown) => (props: Record<string, unknown>) => ReactNode;
}

async function renderTree(rootNode: ReactNode): Promise<void> {
  const seenKeys = new Set<string>();
  const pendingPromises: Promise<unknown>[] = [];

  const visit = (node: ReactNode, path: string): void => {
    if (node === null || node === undefined || typeof node === "boolean") {
      return;
    }
    if (typeof node === "string" || typeof node === "number") {
      return;
    }
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        visit(node[i], `${path}.${i}`);
      }
      return;
    }
    if (typeof node !== "object" || !("type" in node)) {
      return;
    }

    const element = node as ReactElement<Record<string, unknown>>;
    const keyPart = element.key !== null ? String(element.key) : "";
    const fiberKey = `${path}::${keyPart}`;

    if (element.type === Fragment || element.type === Suspense) {
      visit(element.props.children as ReactNode, `${fiberKey}:c`);
      return;
    }

    if (typeof element.type === "string") {
      if (
        element.type === "div" &&
        typeof element.props.className === "string"
      ) {
        reconciler.renderedDivClasses.push(element.props.className);
      }
      visit(element.props.children as ReactNode, `${fiberKey}:h`);
      return;
    }

    if (
      typeof element.type === "object" &&
      element.type !== null &&
      (element.type as LazyComponentType).$$typeof === LAZY_SYMBOL
    ) {
      const lazyType = element.type as LazyComponentType;
      try {
        const Resolved = lazyType._init(lazyType._payload);
        visit(
          {
            ...element,
            type: Resolved,
          },
          path,
        );
      } catch (thrown) {
        if (thrown instanceof Promise) {
          pendingPromises.push(thrown);
        } else {
          throw thrown;
        }
      }
      return;
    }

    if (typeof element.type === "function") {
      const proto = element.type.prototype as { isReactComponent?: unknown };
      if (proto?.isReactComponent) {
        if (typeof element.props.onError === "function") {
          mocks.latestBoundaryOnError = element.props.onError as () => void;
        }
        visit(element.props.children as ReactNode, `${fiberKey}:cls`);
        return;
      }

      seenKeys.add(fiberKey);
      let fiber = reconciler.fibers.get(fiberKey);
      if (!fiber || fiber.type !== element.type) {
        if (fiber) {
          reconciler.unmountFiber(fiberKey);
        }
        fiber = {
          type: element.type,
          states: [],
          refs: [],
          effects: new Map(),
          memos: new Map(),
          subscriptions: new Map(),
          mounted: false,
        };
        reconciler.fibers.set(fiberKey, fiber);
      }

      const prevFiber = reconciler.currentFiber;
      reconciler.currentFiber = fiber;
      reconciler.resetCursor();
      const rendered = (
        element.type as (p: Record<string, unknown>) => ReactNode
      )(element.props);
      reconciler.currentFiber = prevFiber;

      visit(rendered, `${fiberKey}:r`);
    }
  };

  reconciler.onExternalChange = () => {
    void renderTree(rootNode);
  };

  let passes = 0;
  do {
    reconciler.pendingRerender = false;
    reconciler.renderedDivClasses = [];
    seenKeys.clear();
    pendingPromises.length = 0;

    reconciler.active = true;
    try {
      visit(rootNode, "root");
      if (pendingPromises.length > 0) {
        await Promise.all(pendingPromises);
        seenKeys.clear();
        reconciler.renderedDivClasses = [];
        visit(rootNode, "root");
      }

      // Unmount fibers no longer in the rendered tree.
      for (const key of Array.from(reconciler.fibers.keys())) {
        if (!seenKeys.has(key)) {
          reconciler.unmountFiber(key);
        }
      }

      // Commit pending effects.
      for (const fiber of reconciler.fibers.values()) {
        fiber.mounted = true;
        for (const slot of fiber.effects.values()) {
          if (!slot.pending) continue;
          slot.pending = false;
          slot.cleanup?.();
          slot.cleanup = slot.effect() ?? undefined;
        }
      }
    } finally {
      reconciler.active = false;
      reconciler.currentFiber = null;
    }
    passes += 1;
  } while (reconciler.pendingRerender && passes < 5);
}

describe("ToriiCorridorStage", () => {
  const originalDocument = globalThis.document;
  let mockDataset: Record<string, string | undefined>;

  beforeEach(() => {
    reconciler.reset();
    resetCorridorRouteStoreForTests("/");
    mockDataset = {};

    Object.defineProperty(globalThis, "document", {
      configurable: true,
      writable: true,
      value: {
        documentElement: {
          dataset: mockDataset,
        },
      },
    });

    mocks.motion = {
      preference: "auto",
      mode: "full",
      qualityPreference: "auto",
      qualityTier: "high",
      autoStep: 0,
      osReduced: false,
      webglSupported: true,
      lowPerf: false,
      setPreference: vi.fn(),
      setQualityPreference: vi.fn(),
      markLowPerf: vi.fn(),
      stepDownQualityTier: vi.fn(),
    };
    mocks.theme = "light";
    mocks.examLocked = false;
    mocks.isQuickLookupOverlay = false;
    mocks.checkMotionWebGL.mockReset();
    mocks.canvasMountCount = 0;
    mocks.canvasUnmountCount = 0;
    mocks.canvasRenderProps = [];
    mocks.latestCanvasProps = null;
    mocks.latestBoundaryOnError = null;
    mocks.stageMountCount = 0;
    mocks.siblingMountCount = 0;
    mocks.siblingUnmountCount = 0;
  });

  afterEach(() => {
    reconciler.reset();
    resetCorridorRouteStoreForTests("/");
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      writable: true,
      value: originalDocument,
    });
  });

  it("renders static2d / reduced fallback image and NEVER probes WebGL or triggers lazy canvas import", async () => {
    const importsBefore = mocks.canvasModuleEvaluations;
    mocks.motion.mode = "reduced";
    mocks.motion.preference = "reduced";
    mocks.motion.qualityPreference = "static2d";
    mocks.motion.qualityTier = "static2d";
    mocks.motion.osReduced = true;

    const html = renderToStaticMarkup(<ToriiCorridorStage pathname="/" />);

    expect(html).toContain('data-ocid="torii.stage"');
    expect(html).toContain('data-ocid="torii.fallback"');
    expect(html).toContain('data-backdrop-mode="static2d"');
    expect(html).toContain('data-ocid="torii.fallback.scrim"');
    expect(html).toContain("/assets/backgrounds/torii-corridor-portrait.webp");
    expect(html).toContain("/assets/backgrounds/torii-corridor-landscape.webp");
    expect(html).toContain('data-scene-theme="light"');
    expect(html).toContain('data-quality-tier="static2d"');
    expect(html).not.toContain('data-ocid="torii.canvas"');
    expect(mocks.canvasModuleEvaluations).toBe(importsBefore);
    expect(mocks.canvasMountCount).toBe(0);

    await renderTree(<ToriiCorridorStage pathname="/" />);
    expect(mocks.checkMotionWebGL).not.toHaveBeenCalled();
    expect(mocks.canvasMountCount).toBe(0);
  });

  it("renders eco 2D fallback image without probing WebGL or lazy-importing canvas", async () => {
    const importsBefore = mocks.canvasModuleEvaluations;
    mocks.motion.mode = "full";
    mocks.motion.preference = "auto";
    mocks.motion.qualityPreference = "eco";
    mocks.motion.qualityTier = "eco";
    mocks.motion.webglSupported = null;

    const html = renderToStaticMarkup(<ToriiCorridorStage pathname="/" />);
    expect(html).toContain('data-ocid="torii.fallback"');
    expect(html).toContain('data-backdrop-mode="eco"');
    expect(html).toContain('data-quality-tier="eco"');
    expect(html).toContain("/assets/backgrounds/torii-corridor-portrait.webp");
    expect(html).toContain("/assets/backgrounds/torii-corridor-landscape.webp");
    expect(html).not.toContain('data-ocid="torii.canvas"');

    await renderTree(<ToriiCorridorStage pathname="/" />);
    expect(mocks.checkMotionWebGL).not.toHaveBeenCalled();
    expect(mocks.canvasModuleEvaluations).toBe(importsBefore);
    expect(mocks.canvasMountCount).toBe(0);
  });

  it("returns null for /tra-nhanh and removes data-torii-stage from documentElement", async () => {
    mockDataset.toriiStage = "active";

    const html = renderToStaticMarkup(
      <ToriiCorridorStage pathname="/tra-nhanh" />,
    );
    expect(html).toBe("");

    await renderTree(<ToriiCorridorStage pathname="/tra-nhanh" />);
    expect(mockDataset.toriiStage).toBeUndefined();
  });

  it("sets print:hidden and torii-stage-root on the persistent stage container", () => {
    mocks.motion.qualityPreference = "static2d";
    const html = renderToStaticMarkup(<ToriiCorridorStage pathname="/" />);

    expect(html).toContain("torii-stage-root");
    expect(html).toContain("print:hidden");
    expect(html).toContain('data-ocid="torii.stage"');
  });

  it("sets data-scene-atmosphere='night' on Gate 7 (/luyen-de) even in light mode", () => {
    mocks.theme = "light";
    mocks.motion.qualityPreference = "static2d";

    const examHtml = renderToStaticMarkup(
      <ToriiCorridorStage pathname="/luyen-de" />,
    );
    expect(examHtml).toContain('data-gate-index="6"');
    expect(examHtml).toContain('data-gate-id="exam"');
    expect(examHtml).toContain('data-scene-atmosphere="night"');

    const homeHtml = renderToStaticMarkup(<ToriiCorridorStage pathname="/" />);
    expect(homeHtml).toContain('data-gate-index="0"');
    expect(homeHtml).toContain('data-scene-atmosphere="morning"');
  });

  it("keeps ToriiCorridorCanvas mountCount === 1 across route changes '/' -> '/tu-vung' -> '/kanji' via real store subscription", async () => {
    setCorridorPathname("/");
    await renderTree(<ToriiCorridorStage />);
    expect(mockDataset.toriiStage).toBe("active");
    expect(mockDataset.assetTier).toBe("desktop");
    expect(mocks.canvasMountCount).toBe(1);
    expect(mocks.canvasUnmountCount).toBe(0);

    // Real store subscription triggers re-render automatically without manual renderTree
    setCorridorPathname("/tu-vung");
    expect(mocks.canvasMountCount).toBe(1);
    expect(mocks.canvasUnmountCount).toBe(0);

    setCorridorPathname("/kanji");
    expect(mocks.canvasMountCount).toBe(1);
    expect(mocks.canvasUnmountCount).toBe(0);
    expect(mocks.canvasRenderProps.map((p) => p.pathname)).toEqual([
      "/",
      "/tu-vung",
      "/kanji",
    ]);
  });

  it("keeps target object reference identical across theme and canvasReady updates on the same pathname", async () => {
    setCorridorPathname("/tu-vung");
    await renderTree(<ToriiCorridorStage />);

    const initialTarget = mocks.canvasRenderProps[0]?.target;
    expect(initialTarget).toBeDefined();

    // Trigger canvasReady update
    mocks.latestCanvasProps?.onReady();
    const afterReadyTarget =
      mocks.canvasRenderProps[mocks.canvasRenderProps.length - 1]?.target;
    expect(afterReadyTarget).toBe(initialTarget);

    // Trigger theme update on the same pathname
    mocks.theme = "dark";
    await renderTree(<ToriiCorridorStage />);
    const afterThemeTarget =
      mocks.canvasRenderProps[mocks.canvasRenderProps.length - 1]?.target;
    expect(afterThemeTarget).toBe(initialTarget);
  });

  it("layers fallback wrapper at z-10 above canvas (z-0) and fades to opacity-0 once ready", async () => {
    setCorridorPathname("/");
    await renderTree(<ToriiCorridorStage />);

    expect(
      reconciler.renderedDivClasses.some((cls) => cls.includes("z-0")),
    ).toBe(true);
    expect(
      reconciler.renderedDivClasses.some(
        (cls) => cls.includes("z-10") && cls.includes("opacity-100"),
      ),
    ).toBe(true);

    mocks.latestCanvasProps?.onReady();
    expect(
      reconciler.renderedDivClasses.some(
        (cls) => cls.includes("z-10") && cls.includes("opacity-0"),
      ),
    ).toBe(true);
  });

  it("recovers 3D rendering after context loss when qualityPreference changes", async () => {
    setCorridorPathname("/kanji");
    await renderTree(<ToriiCorridorStage />);
    expect(mocks.canvasMountCount).toBe(1);
    expect(mocks.canvasUnmountCount).toBe(0);

    // Simulate WebGL context loss -> falls back to 2D
    mocks.latestCanvasProps?.onContextLost();
    expect(mocks.motion.markLowPerf).toHaveBeenCalledTimes(1);
    expect(mocks.canvasUnmountCount).toBe(1);

    // Explicitly choosing a quality preference recovers 3D rendering
    mocks.motion.qualityPreference = "high";
    await renderTree(<ToriiCorridorStage />);
    expect(mocks.canvasMountCount).toBe(2);
  });

  it("resets canvasReady when navigating to /tra-nhanh so returning does not skip fallback", async () => {
    setCorridorPathname("/tu-vung");
    await renderTree(<ToriiCorridorStage />);

    mocks.latestCanvasProps?.onReady();
    expect(
      reconciler.renderedDivClasses.some(
        (cls) => cls.includes("z-10") && cls.includes("opacity-0"),
      ),
    ).toBe(true);

    // Navigate to /tra-nhanh (stage inactive -> unmounts canvas & resets canvasReady)
    setCorridorPathname("/tra-nhanh");
    expect(mocks.canvasUnmountCount).toBe(1);

    // Return to /tu-vung -> fallback must be opacity-100 until new canvas calls onReady
    setCorridorPathname("/tu-vung");
    expect(mocks.canvasMountCount).toBe(2);
    expect(
      reconciler.renderedDivClasses.some(
        (cls) => cls.includes("z-10") && cls.includes("opacity-100"),
      ),
    ).toBe(true);
  });

  it("keeps ToriiCorridorStage mountCount === 1 when sibling AccountProgress remounts on key change", async () => {
    function TrackedStage() {
      useEffect(() => {
        mocks.stageMountCount += 1;
      }, []);
      return <ToriiCorridorStage pathname="/tu-vung" />;
    }

    function AccountProgressSibling() {
      useEffect(() => {
        mocks.siblingMountCount += 1;
        return () => {
          mocks.siblingUnmountCount += 1;
        };
      }, []);
      return <div data-ocid="app.content" />;
    }

    function Shell({ accountKey }: { accountKey: string }) {
      return (
        <Fragment>
          <TrackedStage />
          <AccountProgressSibling key={accountKey} />
        </Fragment>
      );
    }

    await renderTree(<Shell accountKey="guest" />);
    expect(mocks.stageMountCount).toBe(1);
    expect(mocks.canvasMountCount).toBe(1);
    expect(mocks.siblingMountCount).toBe(1);
    expect(mocks.siblingUnmountCount).toBe(0);

    // Simulate sign-in/out remounting AccountProgress sibling via key change.
    await renderTree(<Shell accountKey="user-123" />);
    expect(mocks.siblingMountCount).toBe(2);
    expect(mocks.siblingUnmountCount).toBe(1);
    expect(mocks.stageMountCount).toBe(1);
    expect(mocks.canvasMountCount).toBe(1);
    expect(mocks.canvasUnmountCount).toBe(0);
  });

  it("mounts <ToriiCorridorStage /> inside QueryClientProvider before AuthProvider in main.tsx", () => {
    const mainSource = readFileSync(resolve(__dirname, "../main.tsx"), "utf8");
    const queryIdx = mainSource.indexOf("<QueryClientProvider");
    const stageIdx = mainSource.indexOf("<ToriiCorridorStage");
    const authIdx = mainSource.indexOf("<AuthProvider");
    expect(queryIdx).toBeGreaterThan(-1);
    expect(stageIdx).toBeGreaterThan(queryIdx);
    expect(authIdx).toBeGreaterThan(stageIdx);
  });

  it("forces mobile budget when VITE_ASSET_TIER === 'mobile' even when MOBILE_QUERY is false and fires change events", async () => {
    vi.stubEnv("VITE_ASSET_TIER", "mobile");

    const changeListeners = new Set<(event: { matches: boolean }) => void>();
    vi.stubGlobal("window", {
      matchMedia: () => ({
        matches: false,
        addEventListener: (
          type: string,
          listener: (event: { matches: boolean }) => void,
        ) => {
          if (type === "change") {
            changeListeners.add(listener);
          }
        },
        removeEventListener: (
          type: string,
          listener: (event: { matches: boolean }) => void,
        ) => {
          if (type === "change") {
            changeListeners.delete(listener);
          }
        },
      }),
    });

    setCorridorPathname("/");
    mocks.motion.qualityPreference = "auto";
    await renderTree(<ToriiCorridorStage />);

    expect(mockDataset.assetTier).toBe("mobile");
    expect(mocks.latestCanvasProps?.budget.tier).toBe("balanced");

    for (const listener of changeListeners) {
      listener({ matches: false });
    }
    expect(mocks.latestCanvasProps?.budget.tier).toBe("balanced");

    mocks.motion.qualityPreference = "high";
    await renderTree(<ToriiCorridorStage />);
    expect(mocks.latestCanvasProps?.budget.secondaryShadows).toBe(false);

    for (const listener of changeListeners) {
      listener({ matches: false });
    }
    expect(mocks.latestCanvasProps?.budget.secondaryShadows).toBe(false);
  });

  it("canFetch3DAssetsOfflineSafe returns false offline in browser even with SW controller, and true when online", () => {
    vi.stubGlobal("navigator", {
      onLine: false,
      serviceWorker: { controller: null },
    });
    expect(canFetch3DAssetsOfflineSafe()).toBe(false);

    vi.stubGlobal("navigator", {
      onLine: true,
      serviceWorker: { controller: null },
    });
    expect(canFetch3DAssetsOfflineSafe()).toBe(true);

    vi.stubGlobal("navigator", {
      onLine: false,
      serviceWorker: { controller: { state: "activated" } },
    });
    expect(canFetch3DAssetsOfflineSafe()).toBe(false);
  });

  it("hasCached3DAssetsOffline checks SW controller, exact cache name, and only active tier/env rendered assets", async () => {
    const requiredUrls = [
      ...RENDERED_TORII_MODEL_PATHS,
      ...Object.values(ASSETS_3D.textures["stone-2k"]),
      ...Object.values(ASSETS_3D.textures.ground),
      ASSETS_3D.env.morning,
    ];
    const cachedSet = new Set<string>(requiredUrls);

    const makeCachesMock = (cacheNames: Set<string>, entries: Set<string>) => ({
      has: vi.fn(async (name: string) => cacheNames.has(name)),
      open: vi.fn(async (name: string) => ({
        match: vi.fn(async (url: string) =>
          cacheNames.has(name) && entries.has(url)
            ? ({ ok: true } as Response)
            : undefined,
        ),
      })),
    });

    // 1. Returns false when navigator.serviceWorker.controller is missing even if cache has entries.
    vi.stubGlobal("navigator", {
      onLine: false,
      serviceWorker: { controller: null },
    });
    vi.stubGlobal(
      "caches",
      makeCachesMock(new Set([ASSETS_3D_CACHE_NAME]), cachedSet),
    );
    expect(
      await hasCached3DAssetsOffline({
        textureTier: "stone-2k",
        envKey: "morning",
      }),
    ).toBe(false);

    // 2. Returns false when entries only exist in a stale cache name (not ASSETS_3D_CACHE_NAME).
    vi.stubGlobal("navigator", {
      onLine: false,
      serviceWorker: { controller: { state: "activated" } },
    });
    const staleCaches = makeCachesMock(new Set(["assets-3d-stale"]), cachedSet);
    vi.stubGlobal("caches", staleCaches);
    expect(
      await hasCached3DAssetsOffline({
        textureTier: "stone-2k",
        envKey: "morning",
      }),
    ).toBe(false);
    expect(staleCaches.open).not.toHaveBeenCalled();

    // 3. Returns true when ASSETS_3D_CACHE_NAME has ONLY the 4 rendered lod0 models + active textureTier + active envKey
    //    (no LOD1 GLBs or opposite HDRI needed).
    const activeCaches = makeCachesMock(
      new Set([ASSETS_3D_CACHE_NAME]),
      cachedSet,
    );
    vi.stubGlobal("caches", activeCaches);
    expect(
      await hasCached3DAssetsOffline({
        textureTier: "stone-2k",
        envKey: "morning",
      }),
    ).toBe(true);
    expect(activeCaches.open).toHaveBeenCalledWith(ASSETS_3D_CACHE_NAME);

    // 4. Returns false when any required asset is missing.
    const incompleteSet = new Set(requiredUrls.slice(0, -1));
    vi.stubGlobal(
      "caches",
      makeCachesMock(new Set([ASSETS_3D_CACHE_NAME]), incompleteSet),
    );
    expect(
      await hasCached3DAssetsOffline({
        textureTier: "stone-2k",
        envKey: "morning",
      }),
    ).toBe(false);
  });

  it("falls back to 2D without throwing when offline with SW controller and uncached /assets/3d/**", async () => {
    vi.stubGlobal("navigator", {
      onLine: false,
      serviceWorker: { controller: { state: "activated" } },
    });
    const hasMock = vi.fn(async () => false);
    const openMock = vi.fn();
    vi.stubGlobal("caches", {
      has: hasMock,
      open: openMock,
    });

    setCorridorPathname("/");
    await renderTree(<ToriiCorridorStage />);
    await Promise.resolve();
    await Promise.resolve();

    expect(hasMock).toHaveBeenCalledWith(ASSETS_3D_CACHE_NAME);
    expect(openMock).not.toHaveBeenCalled();
    expect(mocks.canvasMountCount).toBe(0);
    expect(
      reconciler.renderedDivClasses.some(
        (cls) => cls.includes("z-10") && cls.includes("opacity-100"),
      ),
    ).toBe(true);
  });

  it("hasCached3DAssetsOffline rejects cached responses whose Date header is >= 30 days old and accepts fresh ones", async () => {
    const requiredUrlSet = new Set<string>([
      ...RENDERED_TORII_MODEL_PATHS,
      ...Object.values(ASSETS_3D.textures["stone-2k"]),
      ...Object.values(ASSETS_3D.textures.ground),
      ASSETS_3D.env.morning,
    ]);
    const now = Date.now();
    const expiredDate = new Date(
      now - ASSETS_3D_MAX_AGE_MS - 1000,
    ).toUTCString();
    const freshDate = new Date(
      now - ASSETS_3D_MAX_AGE_MS + 60_000,
    ).toUTCString();

    const makeResponse = (dateHeader: string) =>
      ({
        ok: true,
        headers: {
          get: (name: string) =>
            name.toLowerCase() === "date" ? dateHeader : null,
        },
      }) as unknown as Response;

    expect(isCachedResponseFresh(makeResponse(expiredDate), now)).toBe(false);
    expect(isCachedResponseFresh(makeResponse(freshDate), now)).toBe(true);

    vi.stubGlobal("navigator", {
      onLine: false,
      serviceWorker: { controller: { state: "activated" } },
    });

    const makeDatedCaches = (dateHeader: string) => ({
      has: vi.fn(async (name: string) => name === ASSETS_3D_CACHE_NAME),
      open: vi.fn(async () => ({
        match: vi.fn(async (url: string) =>
          requiredUrlSet.has(url) ? makeResponse(dateHeader) : undefined,
        ),
      })),
    });

    // Expired (>= 30 days old) -> false
    vi.stubGlobal("caches", makeDatedCaches(expiredDate));
    expect(
      await hasCached3DAssetsOffline({
        textureTier: "stone-2k",
        envKey: "morning",
      }),
    ).toBe(false);

    // Fresh (< 30 days old) -> true
    vi.stubGlobal("caches", makeDatedCaches(freshDate));
    expect(
      await hasCached3DAssetsOffline({
        textureTier: "stone-2k",
        envKey: "morning",
      }),
    ).toBe(true);

    // Exact 30-day boundary (age === ASSETS_3D_MAX_AGE_MS) -> accepted to match Workbox 7.4.1
    const exactNow = Date.UTC(2026, 11, 10, 12, 0, 0);
    const exactBoundaryDate = new Date(
      exactNow - ASSETS_3D_MAX_AGE_MS,
    ).toUTCString();
    expect(
      isCachedResponseFresh(
        new Response("ok", { headers: { date: exactBoundaryDate } }),
        exactNow,
      ),
    ).toBe(true);
    expect(
      isCachedResponseFresh(
        new Response("ok", {
          headers: {
            date: new Date(
              exactNow - ASSETS_3D_MAX_AGE_MS - 1000,
            ).toUTCString(),
          },
        }),
        exactNow,
      ),
    ).toBe(false);
  });

  it("starts offline with only stone-1k cached, mounts after cache verifies, then unmounts cleanly when switching to uncached stone-2k", async () => {
    const listeners = new Map<string, Set<() => void>>();
    const mediaListeners = new Set<() => void>();
    let isMobileMatches = true;
    const mockNavigator = {
      onLine: false,
      serviceWorker: { controller: { state: "activated" } },
    };

    const cached1kUrls = new Set<string>([
      ...RENDERED_TORII_MODEL_PATHS,
      ...Object.values(ASSETS_3D.textures["stone-1k"]),
      ...Object.values(ASSETS_3D.textures.ground),
      ASSETS_3D.env.morning,
    ]);
    const freshDate = new Date(Date.now() - 60_000).toUTCString();

    vi.stubGlobal("navigator", mockNavigator);
    vi.stubGlobal("caches", {
      has: vi.fn(async (name: string) => name === ASSETS_3D_CACHE_NAME),
      open: vi.fn(async (name: string) => ({
        match: vi.fn(async (url: string) =>
          name === ASSETS_3D_CACHE_NAME && cached1kUrls.has(url)
            ? new Response("ok", { headers: { date: freshDate } })
            : undefined,
        ),
      })),
    });
    vi.stubGlobal("window", {
      matchMedia: () => ({
        get matches() {
          return isMobileMatches;
        },
        addEventListener: (_type: string, fn: () => void) => {
          mediaListeners.add(fn);
        },
        removeEventListener: (_type: string, fn: () => void) => {
          mediaListeners.delete(fn);
        },
      }),
      addEventListener: (type: string, fn: () => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)?.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        listeners.get(type)?.delete(fn);
      },
    });

    setCorridorPathname("/");
    mocks.motion.qualityPreference = "auto";
    await renderTree(<ToriiCorridorStage />);
    expect(mocks.canvasMountCount).toBe(0);

    // Flush async cache check until mobile stone-1k mounts (proves verifiedOfflineAssetKey === "stone-1k:morning").
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.canvasMountCount).toBe(1);
    expect(mocks.canvasUnmountCount).toBe(0);

    // Switch to desktop High (stone-2k, uncached) while offline -> unmounts immediately to 2D WITHOUT markLowPerf().
    isMobileMatches = false;
    for (const fn of mediaListeners) fn();
    mocks.motion.qualityPreference = "high";
    await renderTree(<ToriiCorridorStage />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.canvasUnmountCount).toBe(1);
    expect(mocks.motion.markLowPerf).not.toHaveBeenCalled();

    // Reconnect online -> 3D remounts automatically.
    mockNavigator.onLine = true;
    for (const fn of listeners.get("online") ?? []) {
      fn();
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.canvasMountCount).toBe(2);
    expect(mocks.motion.markLowPerf).not.toHaveBeenCalled();
  });

  it("unmounts cleanly without markLowPerf if user switches stone-1k -> stone-2k online and disconnects while 2k textures are still pending", async () => {
    const listeners = new Map<string, Set<() => void>>();
    const mediaListeners = new Set<() => void>();
    let isMobileMatches = true;
    const mockNavigator = {
      onLine: true,
      serviceWorker: { controller: { state: "activated" } },
    };

    vi.stubGlobal("navigator", mockNavigator);
    vi.stubGlobal("caches", {
      has: vi.fn(async () => false),
      open: vi.fn(),
    });
    vi.stubGlobal("window", {
      matchMedia: () => ({
        get matches() {
          return isMobileMatches;
        },
        addEventListener: (_type: string, fn: () => void) => {
          mediaListeners.add(fn);
        },
        removeEventListener: (_type: string, fn: () => void) => {
          mediaListeners.delete(fn);
        },
      }),
      addEventListener: (type: string, fn: () => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)?.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        listeners.get(type)?.delete(fn);
      },
    });

    setCorridorPathname("/");
    mocks.motion.qualityPreference = "auto";
    await renderTree(<ToriiCorridorStage />);
    expect(mocks.canvasMountCount).toBe(1);

    // Confirm stone-1k loaded.
    mocks.latestCanvasProps?.onReady();
    mocks.latestCanvasProps?.onAssetLoaded?.("stone-1k:morning");

    // Switch to desktop High (stone-2k) while online, but DO NOT call onAssetLoaded("stone-2k:morning").
    isMobileMatches = false;
    for (const fn of mediaListeners) fn();
    mocks.motion.qualityPreference = "high";
    await renderTree(<ToriiCorridorStage />);
    expect(mocks.canvasMountCount).toBe(1);
    expect(mocks.canvasUnmountCount).toBe(0);

    // Disconnect while High textures are pending -> High was NOT recorded in loadedAssetKeys, so it unmounts cleanly.
    mockNavigator.onLine = false;
    for (const fn of listeners.get("offline") ?? []) {
      fn();
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.canvasUnmountCount).toBe(1);
    expect(mocks.motion.markLowPerf).not.toHaveBeenCalled();

    // Reconnect online -> 3D remounts automatically.
    mockNavigator.onLine = true;
    for (const fn of listeners.get("online") ?? []) {
      fn();
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.canvasMountCount).toBe(2);
    expect(mocks.motion.markLowPerf).not.toHaveBeenCalled();

    // Confirm High assets loaded after reconnect -> stays mounted if disconnected again.
    mocks.latestCanvasProps?.onReady();
    mocks.latestCanvasProps?.onAssetLoaded?.("stone-2k:morning");

    mockNavigator.onLine = false;
    for (const fn of listeners.get("offline") ?? []) {
      fn();
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.canvasMountCount).toBe(2);
    expect(mocks.canvasUnmountCount).toBe(1);
    expect(mocks.motion.markLowPerf).not.toHaveBeenCalled();
  });

  it("unmounts cleanly without markLowPerf when navigating to /luyen-de (night) online and disconnecting before night HDRI confirms", async () => {
    const listeners = new Map<string, Set<() => void>>();
    const mockNavigator = {
      onLine: true,
      serviceWorker: { controller: { state: "activated" } },
    };

    vi.stubGlobal("navigator", mockNavigator);
    vi.stubGlobal("caches", {
      has: vi.fn(async () => false),
      open: vi.fn(),
    });
    vi.stubGlobal("window", {
      addEventListener: (type: string, fn: () => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)?.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        listeners.get(type)?.delete(fn);
      },
    });

    setCorridorPathname("/");
    mocks.motion.qualityPreference = "high";
    await renderTree(<ToriiCorridorStage />);
    expect(mocks.canvasMountCount).toBe(1);

    // Confirm morning assets loaded.
    mocks.latestCanvasProps?.onReady();
    mocks.latestCanvasProps?.onAssetLoaded?.("stone-2k:morning");

    // Navigate to /luyen-de (night) while online; even if onReady() fires, night HDRI has NOT confirmed yet.
    setCorridorPathname("/luyen-de");
    mocks.latestCanvasProps?.onReady();
    expect(mocks.canvasMountCount).toBe(1);
    expect(mocks.canvasUnmountCount).toBe(0);

    // Disconnect offline before onAssetLoaded("stone-2k:night") -> unmounts cleanly to 2D without markLowPerf().
    mockNavigator.onLine = false;
    for (const fn of listeners.get("offline") ?? []) {
      fn();
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.canvasUnmountCount).toBe(1);
    expect(mocks.motion.markLowPerf).not.toHaveBeenCalled();

    // Reconnect online -> remounts cleanly.
    mockNavigator.onLine = true;
    for (const fn of listeners.get("online") ?? []) {
      fn();
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.canvasMountCount).toBe(2);
    expect(mocks.motion.markLowPerf).not.toHaveBeenCalled();
  });

  it("recovers from an offline missing-chunk lazy import failure without markLowPerf and remounts on reconnect", async () => {
    const listeners = new Map<string, Set<() => void>>();
    const mockNavigator = {
      onLine: false,
      serviceWorker: { controller: { state: "activated" } },
    };

    const cachedHighUrls = new Set<string>([
      ...RENDERED_TORII_MODEL_PATHS,
      ...Object.values(ASSETS_3D.textures["stone-2k"]),
      ...Object.values(ASSETS_3D.textures.ground),
      ASSETS_3D.env.morning,
    ]);
    const freshDate = new Date(Date.now() - 60_000).toUTCString();

    vi.stubGlobal("navigator", mockNavigator);
    vi.stubGlobal("caches", {
      has: vi.fn(async (name: string) => name === ASSETS_3D_CACHE_NAME),
      open: vi.fn(async (name: string) => ({
        match: vi.fn(async (url: string) =>
          name === ASSETS_3D_CACHE_NAME && cachedHighUrls.has(url)
            ? new Response("ok", { headers: { date: freshDate } })
            : undefined,
        ),
      })),
    });
    vi.stubGlobal("window", {
      addEventListener: (type: string, fn: () => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)?.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        listeners.get(type)?.delete(fn);
      },
    });

    setCorridorPathname("/");
    mocks.motion.qualityPreference = "high";
    await renderTree(<ToriiCorridorStage />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.canvasMountCount).toBe(1);
    expect(mocks.latestBoundaryOnError).toBeTypeOf("function");

    // Simulate ErrorBoundary3D catching an offline missing-chunk lazy import failure.
    mocks.latestBoundaryOnError?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.motion.markLowPerf).not.toHaveBeenCalled();
    expect(mocks.canvasUnmountCount).toBe(1);

    // Reconnect online -> fresh lazy import retries and remounts cleanly.
    mockNavigator.onLine = true;
    for (const fn of listeners.get("online") ?? []) {
      fn();
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.canvasMountCount).toBe(2);
    expect(mocks.motion.markLowPerf).not.toHaveBeenCalled();
  });

  it("unmounts stone-1k canvas cleanly to 2D without markLowPerf when switching offline to uncached stone-2k, and remounts on reconnect", async () => {
    const listeners = new Map<string, Set<() => void>>();
    const mediaListeners = new Set<() => void>();
    let isMobileMatches = true;
    const mockNavigator = {
      onLine: true,
      serviceWorker: { controller: { state: "activated" } },
    };

    vi.stubGlobal("navigator", mockNavigator);
    vi.stubGlobal("caches", {
      has: vi.fn(async () => false),
      open: vi.fn(),
    });
    vi.stubGlobal("window", {
      matchMedia: () => ({
        get matches() {
          return isMobileMatches;
        },
        addEventListener: (_type: string, fn: () => void) => {
          mediaListeners.add(fn);
        },
        removeEventListener: (_type: string, fn: () => void) => {
          mediaListeners.delete(fn);
        },
      }),
      addEventListener: (type: string, fn: () => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)?.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        listeners.get(type)?.delete(fn);
      },
    });

    setCorridorPathname("/");
    mocks.motion.qualityPreference = "auto";
    await renderTree(<ToriiCorridorStage />);
    expect(mocks.canvasMountCount).toBe(1);
    expect(mocks.canvasUnmountCount).toBe(0);

    // Mark stone-1k:morning canvas ready and assets confirmed loaded.
    mocks.latestCanvasProps?.onReady();
    mocks.latestCanvasProps?.onAssetLoaded?.("stone-1k:morning");

    // Go offline -> canvas stays mounted because stone-1k:morning is already loaded.
    mockNavigator.onLine = false;
    for (const fn of listeners.get("offline") ?? []) {
      fn();
    }
    await Promise.resolve();
    await Promise.resolve();
    expect(mocks.canvasMountCount).toBe(1);
    expect(mocks.canvasUnmountCount).toBe(0);

    // Switch to desktop High (stone-2k, uncached) while offline -> unmounts cleanly to 2D WITHOUT markLowPerf().
    isMobileMatches = false;
    for (const fn of mediaListeners) fn();
    mocks.motion.qualityPreference = "high";
    await renderTree(<ToriiCorridorStage />);
    await Promise.resolve();
    await Promise.resolve();
    expect(mocks.canvasUnmountCount).toBe(1);
    expect(mocks.motion.markLowPerf).not.toHaveBeenCalled();

    // Reconnect online -> 3D remounts automatically.
    mockNavigator.onLine = true;
    for (const fn of listeners.get("online") ?? []) {
      fn();
    }
    await Promise.resolve();
    await Promise.resolve();
    expect(mocks.canvasMountCount).toBe(2);
    expect(mocks.motion.markLowPerf).not.toHaveBeenCalled();
  });

  it("requires offline cache verification when revisiting morning after night disposed its PMREM", async () => {
    const listeners = new Map<string, Set<() => void>>();
    const mockNavigator = {
      onLine: true,
      serviceWorker: { controller: { state: "activated" } },
    };
    const freshDate = new Date().toUTCString();
    const cachedUrls = new Set<string>([
      ...RENDERED_TORII_MODEL_PATHS,
      ...Object.values(ASSETS_3D.textures["stone-2k"]),
      ...Object.values(ASSETS_3D.textures.ground),
      ASSETS_3D.env.night,
      // morning-1k.hdr intentionally missing from cache
    ]);

    vi.stubGlobal("navigator", mockNavigator);
    vi.stubGlobal("caches", {
      has: vi.fn(async (name: string) => name === ASSETS_3D_CACHE_NAME),
      open: vi.fn(async () => ({
        match: vi.fn(async (url: string) =>
          cachedUrls.has(url)
            ? new Response("ok", { headers: { date: freshDate } })
            : undefined,
        ),
      })),
    });
    vi.stubGlobal("window", {
      addEventListener: (type: string, fn: () => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)?.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        listeners.get(type)?.delete(fn);
      },
    });

    setCorridorPathname("/");
    mocks.motion.qualityPreference = "high";
    await renderTree(<ToriiCorridorStage />);
    expect(mocks.canvasMountCount).toBe(1);

    // Load morning online.
    mocks.latestCanvasProps?.onReady();
    mocks.latestCanvasProps?.onAssetLoaded?.("stone-2k:morning");

    // Navigate to night (/luyen-de) online -> night loads and disposes morning PMREM.
    setCorridorPathname("/luyen-de");
    await renderTree(<ToriiCorridorStage />);
    mocks.latestCanvasProps?.onAssetLoaded?.("stone-2k:night");
    expect(mocks.canvasUnmountCount).toBe(0);

    // Go offline on /luyen-de -> stays mounted because night is resident.
    mockNavigator.onLine = false;
    for (const fn of listeners.get("offline") ?? []) {
      fn();
    }
    await Promise.resolve();
    await Promise.resolve();
    expect(mocks.canvasUnmountCount).toBe(0);

    // Revisit morning (/) offline while morning-1k.hdr is missing from cache -> must unmount cleanly to 2D!
    setCorridorPathname("/");
    await renderTree(<ToriiCorridorStage />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.canvasUnmountCount).toBe(1);
    expect(mocks.motion.markLowPerf).not.toHaveBeenCalled();

    // Reconnect online -> remounts cleanly.
    mockNavigator.onLine = true;
    for (const fn of listeners.get("online") ?? []) {
      fn();
    }
    await Promise.resolve();
    await Promise.resolve();
    expect(mocks.canvasMountCount).toBe(2);
    expect(mocks.motion.markLowPerf).not.toHaveBeenCalled();
  });

  it("verifies required 3D JS chunks from meta[name=torii-3d-chunks] before attempting an offline import", async () => {
    const chunkPaths = [
      "/assets/ToriiCorridorCanvas-abc123.js",
      "/assets/three-vendor-def456.js",
    ];
    const freshDate = new Date().toUTCString();
    const expiredDate = new Date(
      Date.now() - ASSETS_3D_MAX_AGE_MS - 60_000,
    ).toUTCString();

    const listeners = new Map<string, Set<() => void>>();
    const mockNavigator = {
      onLine: false,
      serviceWorker: { controller: { state: "activated" } },
    };
    const cachedResponses = new Map<string, Response>();
    for (const url of [
      ...RENDERED_TORII_MODEL_PATHS,
      ...Object.values(ASSETS_3D.textures["stone-2k"]),
      ...Object.values(ASSETS_3D.textures.ground),
      ASSETS_3D.env.morning,
      chunkPaths[1], // three-vendor cached, ToriiCorridorCanvas intentionally missing
    ]) {
      cachedResponses.set(
        url,
        new Response("ok", { headers: { date: freshDate } }),
      );
    }

    vi.stubGlobal("navigator", mockNavigator);
    vi.stubGlobal("document", {
      documentElement: { dataset: {} },
      querySelector: (selector: string) =>
        selector === 'meta[name="torii-3d-chunks"]'
          ? { getAttribute: () => chunkPaths.join(",") }
          : null,
    });
    const matchMock = vi.fn(async (url: string) => cachedResponses.get(url));
    vi.stubGlobal("caches", {
      has: vi.fn(async (name: string) => name === ASSETS_3D_CACHE_NAME),
      open: vi.fn(async () => ({
        match: matchMock,
      })),
    });
    vi.stubGlobal("window", {
      addEventListener: (type: string, fn: () => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)?.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        listeners.get(type)?.delete(fn);
      },
    });

    // Missing ToriiCorridorCanvas chunk -> helper returns false (matching with ignoreVary: true for CORS entries).
    await expect(
      hasCached3DAssetsOffline({
        textureTier: "stone-2k",
        envKey: "morning",
      }),
    ).resolves.toBe(false);
    expect(matchMock).toHaveBeenCalledWith(chunkPaths[0], {
      ignoreVary: true,
    });

    // Stage stays on 2D fallback offline without attempting dynamic import or markLowPerf.
    setCorridorPathname("/");
    mocks.motion.qualityPreference = "high";
    await renderTree(<ToriiCorridorStage />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.canvasMountCount).toBe(0);
    expect(mocks.motion.markLowPerf).not.toHaveBeenCalled();

    // Expired ToriiCorridorCanvas chunk -> helper still returns false.
    cachedResponses.set(
      chunkPaths[0],
      new Response("stale", { headers: { date: expiredDate } }),
    );
    await expect(
      hasCached3DAssetsOffline({
        textureTier: "stone-2k",
        envKey: "morning",
      }),
    ).resolves.toBe(false);

    // Fresh ToriiCorridorCanvas chunk -> helper returns true.
    cachedResponses.set(
      chunkPaths[0],
      new Response("fresh", { headers: { date: freshDate } }),
    );
    await expect(
      hasCached3DAssetsOffline({
        textureTier: "stone-2k",
        envKey: "morning",
      }),
    ).resolves.toBe(true);

    // Reconnect online -> mounts cleanly without any poisoned module rejection.
    mockNavigator.onLine = true;
    for (const fn of listeners.get("online") ?? []) {
      fn();
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.canvasMountCount).toBe(1);
    expect(mocks.motion.markLowPerf).not.toHaveBeenCalled();
  });

  it("keeps the live WebGL2 canvas mounted without fetching unverified destination assets during a cached offline route change", async () => {
    const listeners = new Map<string, Set<() => void>>();
    const mockNavigator = {
      onLine: true,
      serviceWorker: { controller: { state: "activated" } },
    };
    const freshDate = new Date().toUTCString();
    const cachedUrls = new Set<string>([
      ...RENDERED_TORII_MODEL_PATHS,
      ...Object.values(ASSETS_3D.textures["stone-2k"]),
      ...Object.values(ASSETS_3D.textures.ground),
      ASSETS_3D.env.morning,
      ASSETS_3D.env.night,
    ]);
    const deferred: { resolve: (() => void) | null } = { resolve: null };
    let deferCacheOpen = false;

    vi.stubGlobal("navigator", mockNavigator);
    vi.stubGlobal("caches", {
      has: vi.fn(async (name: string) => name === ASSETS_3D_CACHE_NAME),
      open: vi.fn(async () => {
        if (deferCacheOpen) {
          await new Promise<void>((resolve) => {
            deferred.resolve = resolve;
          });
        }
        return {
          match: vi.fn(async (url: string) =>
            cachedUrls.has(url)
              ? new Response("ok", { headers: { date: freshDate } })
              : undefined,
          ),
        };
      }),
    });
    vi.stubGlobal("window", {
      addEventListener: (type: string, fn: () => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)?.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        listeners.get(type)?.delete(fn);
      },
    });

    setCorridorPathname("/");
    mocks.motion.qualityPreference = "high";
    await renderTree(<ToriiCorridorStage />);
    expect(mocks.canvasMountCount).toBe(1);
    mocks.latestCanvasProps?.onReady();
    mocks.latestCanvasProps?.onAssetLoaded?.("stone-2k:morning");

    // Go offline on morning (stays mounted).
    mockNavigator.onLine = false;
    for (const fn of listeners.get("offline") ?? []) {
      fn();
    }
    await Promise.resolve();
    await Promise.resolve();
    expect(mocks.canvasUnmountCount).toBe(0);

    // Navigate offline to cached /luyen-de (night) while cache check is in flight.
    deferCacheOpen = true;
    setCorridorPathname("/luyen-de");
    await renderTree(<ToriiCorridorStage />);
    await Promise.resolve();

    // Canvas stays mounted (0 unmounts) AND still receives committed "/" props while verifying!
    expect(mocks.canvasMountCount).toBe(1);
    expect(mocks.canvasUnmountCount).toBe(0);
    expect(mocks.latestCanvasProps?.target.pathname).toBe("/");

    // Resolve the cache check -> same canvas transitions to "/luyen-de" with 0 remounts!
    deferred.resolve?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.canvasMountCount).toBe(1);
    expect(mocks.canvasUnmountCount).toBe(0);
    expect(mocks.latestCanvasProps?.target.pathname).toBe("/luyen-de");
    expect(mocks.motion.markLowPerf).not.toHaveBeenCalled();
  });

  it("prunes evicted inactive texture tier residency on online reconnect so a later offline switch still verifies cache", async () => {
    const listeners = new Map<string, Set<() => void>>();
    const mediaListeners = new Set<() => void>();
    let isMobileMatches = false;
    const mockNavigator = {
      onLine: true,
      serviceWorker: { controller: { state: "activated" } },
    };
    const freshDate = new Date().toUTCString();
    const cachedUrls = new Set<string>([
      ...RENDERED_TORII_MODEL_PATHS,
      ...Object.values(ASSETS_3D.textures["stone-1k"]),
      ...Object.values(ASSETS_3D.textures.ground),
      ASSETS_3D.env.morning,
      // stone-2k intentionally absent/expired in cache
    ]);

    vi.stubGlobal("navigator", mockNavigator);
    vi.stubGlobal("caches", {
      has: vi.fn(async (name: string) => name === ASSETS_3D_CACHE_NAME),
      open: vi.fn(async () => ({
        match: vi.fn(async (url: string) =>
          cachedUrls.has(url)
            ? new Response("ok", { headers: { date: freshDate } })
            : undefined,
        ),
      })),
    });
    vi.stubGlobal("window", {
      matchMedia: () => ({
        get matches() {
          return isMobileMatches;
        },
        addEventListener: (_type: string, fn: () => void) => {
          mediaListeners.add(fn);
        },
        removeEventListener: (_type: string, fn: () => void) => {
          mediaListeners.delete(fn);
        },
      }),
      addEventListener: (type: string, fn: () => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)?.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        listeners.get(type)?.delete(fn);
      },
    });

    // Load High (stone-2k) then Mobile Balanced (stone-1k) online.
    setCorridorPathname("/");
    mocks.motion.qualityPreference = "high";
    await renderTree(<ToriiCorridorStage />);
    mocks.latestCanvasProps?.onReady();
    mocks.latestCanvasProps?.onAssetLoaded?.("stone-2k:morning");

    isMobileMatches = true;
    for (const fn of mediaListeners) fn();
    mocks.motion.qualityPreference = "auto";
    await renderTree(<ToriiCorridorStage />);
    mocks.latestCanvasProps?.onAssetLoaded?.("stone-1k:morning");

    // Go offline then reconnect on stone-1k -> scene evicts stone-2k AND stage prunes stone-2k residency.
    mockNavigator.onLine = false;
    for (const fn of listeners.get("offline") ?? []) {
      fn();
    }
    await Promise.resolve();
    mockNavigator.onLine = true;
    for (const fn of listeners.get("online") ?? []) {
      fn();
    }
    await Promise.resolve();

    // Go offline again on stone-1k and switch to uncached High (stone-2k) -> must verify cache and unmount cleanly to 2D!
    mockNavigator.onLine = false;
    for (const fn of listeners.get("offline") ?? []) {
      fn();
    }
    await Promise.resolve();
    isMobileMatches = false;
    for (const fn of mediaListeners) fn();
    mocks.motion.qualityPreference = "high";
    await renderTree(<ToriiCorridorStage />);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mocks.canvasUnmountCount).toBe(1);
    expect(mocks.motion.markLowPerf).not.toHaveBeenCalled();
  });

  it("ignores stale offline cache check results completing out of order across offline -> online -> offline", async () => {
    const freshDate = new Date().toUTCString();
    const allMorningUrls = new Set<string>([
      ...RENDERED_TORII_MODEL_PATHS,
      ...Object.values(ASSETS_3D.textures["stone-2k"]),
      ...Object.values(ASSETS_3D.textures.ground),
      ASSETS_3D.env.morning,
    ]);

    // Direction 1: offline #1 (slow missing) -> online -> offline #2 (fast verified) -> resolve #1 => stays mounted.
    const listeners1 = new Map<string, Set<() => void>>();
    const nav1 = {
      onLine: false,
      serviceWorker: { controller: { state: "activated" } },
    };
    const pending1: Array<() => void> = [];
    let callIdx1 = 0;

    vi.stubGlobal("navigator", nav1);
    vi.stubGlobal("caches", {
      has: vi.fn(async (name: string) => name === ASSETS_3D_CACHE_NAME),
      open: vi.fn(async () => {
        const idx = ++callIdx1;
        if (idx === 1) {
          await new Promise<void>((resolve) => {
            pending1.push(resolve);
          });
          return {
            match: vi.fn(async () => undefined), // stale missing
          };
        }
        return {
          match: vi.fn(async (url: string) =>
            allMorningUrls.has(url)
              ? new Response("ok", { headers: { date: freshDate } })
              : undefined,
          ),
        };
      }),
    });
    vi.stubGlobal("window", {
      addEventListener: (type: string, fn: () => void) => {
        if (!listeners1.has(type)) listeners1.set(type, new Set());
        listeners1.get(type)?.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        listeners1.get(type)?.delete(fn);
      },
    });

    setCorridorPathname("/");
    mocks.motion.qualityPreference = "high";
    await renderTree(<ToriiCorridorStage />);
    await Promise.resolve();
    expect(pending1).toHaveLength(1);
    expect(mocks.canvasMountCount).toBe(0);

    // Go online then offline again -> check #2 completes verified and mounts canvas.
    nav1.onLine = true;
    for (const fn of listeners1.get("online") ?? []) fn();
    await Promise.resolve();
    nav1.onLine = false;
    for (const fn of listeners1.get("offline") ?? []) fn();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.canvasMountCount).toBe(1);
    expect(mocks.canvasUnmountCount).toBe(0);

    // Now resolve stale check #1 (missing) -> must be ignored so canvas stays mounted!
    pending1[0]?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.canvasMountCount).toBe(1);
    expect(mocks.canvasUnmountCount).toBe(0);

    // Direction 2: offline #1 (slow verified) -> online -> offline #2 (fast missing) -> resolve #1 => stays unmounted.
    reconciler.reset();
    mocks.canvasMountCount = 0;
    mocks.canvasUnmountCount = 0;

    const listeners2 = new Map<string, Set<() => void>>();
    const nav2 = {
      onLine: false,
      serviceWorker: { controller: { state: "activated" } },
    };
    const pending2: Array<() => void> = [];
    let callIdx2 = 0;

    vi.stubGlobal("navigator", nav2);
    vi.stubGlobal("caches", {
      has: vi.fn(async (name: string) => name === ASSETS_3D_CACHE_NAME),
      open: vi.fn(async () => {
        const idx = ++callIdx2;
        if (idx === 1) {
          await new Promise<void>((resolve) => {
            pending2.push(resolve);
          });
          return {
            match: vi.fn(async (url: string) =>
              allMorningUrls.has(url)
                ? new Response("ok", { headers: { date: freshDate } })
                : undefined,
            ), // stale verified
          };
        }
        return {
          match: vi.fn(async () => undefined), // newer missing
        };
      }),
    });
    vi.stubGlobal("window", {
      addEventListener: (type: string, fn: () => void) => {
        if (!listeners2.has(type)) listeners2.set(type, new Set());
        listeners2.get(type)?.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        listeners2.get(type)?.delete(fn);
      },
    });

    await renderTree(<ToriiCorridorStage />);
    await Promise.resolve();
    expect(pending2).toHaveLength(1);
    expect(mocks.canvasMountCount).toBe(0);

    // Go online briefly (without letting assets finish loading) then offline again -> check #2 completes missing.
    nav2.onLine = true;
    for (const fn of listeners2.get("online") ?? []) fn();
    nav2.onLine = false;
    for (const fn of listeners2.get("offline") ?? []) fn();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const mountsBeforeStale = mocks.canvasMountCount;
    const unmountsBeforeStale = mocks.canvasUnmountCount;
    expect(mountsBeforeStale).toBe(unmountsBeforeStale);

    // Now resolve stale check #1 (verified) -> must be ignored so canvas does NOT mount!
    pending2[0]?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.canvasMountCount).toBe(mountsBeforeStale);
    expect(mocks.canvasUnmountCount).toBe(unmountsBeforeStale);
  });
});
