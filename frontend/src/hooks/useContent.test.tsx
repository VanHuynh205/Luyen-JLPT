import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type {
  AvailableLevelMeta,
  LoadPackOptions,
} from "@/adapters/content-pack/packSource";
import { miniPack } from "@/core/content/__fixtures__/mini-pack";
import type { ContentPack, Level, PackProfile } from "@/core/content/types";
import { QueryClient } from "@tanstack/react-query";
import { createElement, isValidElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContentProvider, type ContentState } from "./useContent";

type Cleanup = () => void;
type EffectEntry = {
  deps: readonly unknown[] | undefined;
  effect: () => Cleanup | undefined;
  cleanup?: Cleanup;
  pending: boolean;
};

const hookHarness = vi.hoisted(() => ({
  active: false,
  cursor: 0,
  states: [] as unknown[],
  refs: [] as Array<{ current: unknown }>,
  effects: new Map<number, EffectEntry>(),
  queryClient: null as QueryClient | null,
  scheduleRender: null as (() => void) | null,
  runEffects() {
    for (const entry of this.effects.values()) {
      if (!entry.pending) continue;
      entry.pending = false;
      if (entry.cleanup) {
        entry.cleanup();
        entry.cleanup = undefined;
      }
      const cleanup = entry.effect();
      if (typeof cleanup === "function") {
        entry.cleanup = cleanup;
      }
    }
  },
  reset() {
    for (const entry of this.effects.values()) {
      entry.cleanup?.();
    }
    this.active = false;
    this.cursor = 0;
    this.states = [];
    this.refs = [];
    this.effects.clear();
    this.queryClient = null;
    this.scheduleRender = null;
  },
}));

function depsChanged(
  prev: readonly unknown[] | undefined,
  next: readonly unknown[] | undefined,
): boolean {
  if (!prev || !next) return true;
  if (prev.length !== next.length) return true;
  return prev.some((value, idx) => !Object.is(value, next[idx]));
}

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const realUseState = actual.useState;
  const realUseEffect = actual.useEffect;
  const realUseContext = actual.useContext;
  const realUseRef = actual.useRef;
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)) => {
      if (!hookHarness.active) return realUseState(initial);
      const idx = hookHarness.cursor++;
      if (!(idx in hookHarness.states)) {
        hookHarness.states[idx] =
          typeof initial === "function" ? (initial as () => T)() : initial;
      }
      const setState = (next: T | ((prev: T) => T)) => {
        const prev = hookHarness.states[idx] as T;
        const resolved =
          typeof next === "function" ? (next as (p: T) => T)(prev) : next;
        if (!Object.is(prev, resolved)) {
          hookHarness.states[idx] = resolved;
          hookHarness.scheduleRender?.();
        }
      };
      return [hookHarness.states[idx] as T, setState] as const;
    },
    useRef: <T,>(initial: T) => {
      if (!hookHarness.active) return realUseRef(initial);
      const idx = hookHarness.cursor++;
      if (!(idx in hookHarness.refs)) {
        hookHarness.refs[idx] = { current: initial };
      }
      return hookHarness.refs[idx] as { current: T };
    },
    useEffect: (
      effect: () => Cleanup | undefined,
      deps?: readonly unknown[],
    ) => {
      if (!hookHarness.active) return realUseEffect(effect, deps);
      const idx = hookHarness.cursor++;
      const existing = hookHarness.effects.get(idx);
      if (!existing) {
        hookHarness.effects.set(idx, { deps, effect, pending: true });
      } else if (depsChanged(existing.deps, deps)) {
        existing.deps = deps;
        existing.effect = effect;
        existing.pending = true;
      }
    },
    useContext: <T,>(context: React.Context<T>) => {
      if (!hookHarness.active) return realUseContext(context);
      return hookHarness.queryClient as unknown as T;
    },
  };
});

const mocks = vi.hoisted(() => ({
  authState: {
    session: null as {
      user: { id: string; email_confirmed_at?: string | null };
    } | null,
    authReady: true,
  },
  supabase: null as Record<string, unknown> | null,
  listAvailableLevelMeta: vi.fn<() => Promise<AvailableLevelMeta>>(),
  loadPack:
    vi.fn<
      (
        level: Level,
        baseUrl?: string,
        options?: LoadPackOptions,
      ) => Promise<
        | { ok: true; value: ContentPack }
        | { ok: false; error: { code: "schema"; detail: string } }
      >
    >(),
  readLevelPreference: vi.fn<
    (owner?: string) => Promise<{ level: Level; pending: boolean } | null>
  >(async () => null),
  saveLevelPreference: vi.fn(async () => undefined),
  syncLevelPreference: vi.fn(async () => true),
  clearExamIndexNegativeCache: vi.fn(),
  clearReadIndexCache: vi.fn(),
  preferenceSubscriber: null as
    | ((value: { level: Level; pending: boolean } | null) => void)
    | null,
}));

vi.mock("@/adapters/auth/client", () => ({
  get supabase() {
    return mocks.supabase;
  },
}));
vi.mock("@/adapters/auth/session", () => ({
  useAuth: () => mocks.authState,
}));
vi.mock("@/adapters/content-pack/examSource", () => ({
  clearExamIndexNegativeCache: mocks.clearExamIndexNegativeCache,
}));
vi.mock("@/adapters/content-pack/packSource", () => ({
  listAvailableLevelMeta: mocks.listAvailableLevelMeta,
  loadPack: mocks.loadPack,
}));
vi.mock("@/adapters/content-pack/packTransport", () => ({
  clearReadIndexCache: mocks.clearReadIndexCache,
}));
vi.mock("dexie", () => ({
  liveQuery: (fn: () => Promise<unknown>) => ({
    subscribe: (observer: {
      next: (value: { level: Level; pending: boolean } | null) => void;
    }) => {
      mocks.preferenceSubscriber = observer.next;
      void fn().then((value) =>
        observer.next(
          (value as { level: Level; pending: boolean } | null) ?? null,
        ),
      );
      return {
        unsubscribe: () => {
          if (mocks.preferenceSubscriber === observer.next) {
            mocks.preferenceSubscriber = null;
          }
        },
      };
    },
  }),
}));
vi.mock("./levelPreference", () => ({
  createLevelProfile: vi.fn(() => ({ read: vi.fn(), write: vi.fn() })),
  readLevelPreference: mocks.readLevelPreference,
  saveLevelPreference: mocks.saveLevelPreference,
  syncLevelPreference: mocks.syncLevelPreference,
}));

function makePack(
  version: string,
  profile: PackProfile,
  level: Level = "n4",
): ContentPack {
  const pack: ContentPack = structuredClone(miniPack);
  pack.manifest.level = level;
  pack.manifest.version = version;
  pack.manifest.profile = profile;
  return pack;
}

function createFakeWindow() {
  const listeners = new Map<string, Set<EventListener>>();
  const fakeWindow = {
    addEventListener(type: string, listener: EventListener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: EventListener) {
      listeners.get(type)?.delete(listener);
    },
    dispatchEvent(event: Event) {
      for (const listener of listeners.get(event.type) ?? []) {
        listener(event);
      }
      return true;
    },
    setInterval: (...args: Parameters<typeof setInterval>) =>
      globalThis.setInterval(...args),
    clearInterval: (...args: Parameters<typeof clearInterval>) =>
      globalThis.clearInterval(...args),
  };
  return fakeWindow;
}

function mountContentProvider() {
  const snapshots: ContentState[] = [];
  const outerKeys: Array<string | null> = [];
  const render = () => {
    hookHarness.cursor = 0;
    const outer = ContentProvider({ children: createElement("div") });
    if (!isValidElement(outer)) throw new Error("Expected React element");
    outerKeys.push(outer.key);
    const ownerFn = outer.type as (
      props: Record<string, unknown>,
    ) => ReturnType<typeof ContentProvider>;
    const inner = ownerFn(outer.props as Record<string, unknown>);
    if (!isValidElement(inner)) throw new Error("Expected provider element");
    const value = (inner.props as { value: ContentState }).value;
    snapshots.push(value);
    hookHarness.runEffects();
    return value;
  };

  let queued = false;
  hookHarness.scheduleRender = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (hookHarness.active) render();
    });
  };
  hookHarness.active = true;
  render();
  return { snapshots, outerKeys, rerender: render };
}

async function flushMicrotasks() {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve();
  }
}

beforeEach(() => {
  hookHarness.reset();
  vi.stubGlobal("window", createFakeWindow());
  mocks.authState = { session: null, authReady: true };
  mocks.supabase = null;
  mocks.preferenceSubscriber = null;
  mocks.listAvailableLevelMeta.mockReset();
  mocks.loadPack.mockReset();
  mocks.readLevelPreference.mockReset().mockResolvedValue(null);
  mocks.saveLevelPreference.mockReset().mockResolvedValue(undefined);
  mocks.syncLevelPreference.mockReset().mockResolvedValue(true);
  mocks.clearExamIndexNegativeCache.mockReset();
  mocks.clearReadIndexCache.mockReset();
});

afterEach(() => {
  hookHarness.reset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ContentProvider online background refresh & atomic switching", () => {
  it("never nulls pack or unmounts children on online event with identical pack, and swaps smoothly on upgrade", async () => {
    const queryClient = new QueryClient();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    hookHarness.queryClient = queryClient;

    const publicN4 = makePack("1.0.0", "public-open");
    const personalN4 = makePack("1.1.1", "personal-study");

    mocks.listAvailableLevelMeta.mockResolvedValue({
      levels: ["n4", "n3"],
      hasExamsByLevel: { n4: true, n3: false },
      sourceKey: "/packs",
    });
    mocks.loadPack.mockResolvedValue({ ok: true, value: publicN4 });

    const { snapshots } = mountContentProvider();
    await flushMicrotasks();

    const readyIndex = snapshots.findIndex((s) => s.status === "ready");
    expect(readyIndex).toBeGreaterThanOrEqual(0);
    expect(snapshots[readyIndex].pack).toEqual(publicN4);
    expect(snapshots[readyIndex].hasExamsByLevel).toEqual({
      n4: true,
      n3: false,
    });

    // 1. Dispatch online with identical pack -> pack must NEVER become null
    const beforeOnlineCount = snapshots.length;
    mocks.loadPack.mockResolvedValue({
      ok: true,
      value: makePack("1.0.0", "public-open"),
    });
    window.dispatchEvent(new Event("online"));
    await flushMicrotasks();

    const afterIdenticalOnline = snapshots.slice(beforeOnlineCount);
    expect(afterIdenticalOnline.every((s) => s.pack !== null)).toBe(true);
    expect(afterIdenticalOnline.every((s) => s.status === "ready")).toBe(true);
    expect(snapshots[snapshots.length - 1].pack?.manifest.profile).toBe(
      "public-open",
    );

    // 2. Dispatch online with upgraded personal-study pack -> swaps smoothly without nulling pack
    const beforeUpgradeCount = snapshots.length;
    invalidateSpy.mockClear();
    mocks.loadPack.mockResolvedValue({ ok: true, value: personalN4 });
    window.dispatchEvent(new Event("online"));
    await flushMicrotasks();

    const afterUpgrade = snapshots.slice(beforeUpgradeCount);
    expect(afterUpgrade.every((s) => s.pack !== null)).toBe(true);
    expect(afterUpgrade.every((s) => s.status === "ready")).toBe(true);
    expect(snapshots[snapshots.length - 1].pack).toEqual(personalN4);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["exams"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["exam-index"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["exam-document"] });

    // 3. Dispatch online when background refresh fails -> keeps existing personal-study pack
    const beforeFailureCount = snapshots.length;
    mocks.loadPack.mockResolvedValue({
      ok: false,
      error: { code: "schema", detail: "Offline" },
    });
    window.dispatchEvent(new Event("online"));
    await flushMicrotasks();

    const afterFailure = snapshots.slice(beforeFailureCount);
    expect(afterFailure.every((s) => s.pack !== null)).toBe(true);
    expect(snapshots[snapshots.length - 1].pack).toEqual(personalN4);
  });

  it("keys Layout PageTransition and Outlet by pack.manifest.level only so 1.0.0 -> 1.1.1 upgrade does not unmount routes", () => {
    const layoutSource = readFileSync(
      fileURLToPath(new URL("../components/Layout.tsx", import.meta.url)),
      "utf8",
    );
    expect(layoutSource).toContain(
      "routeKey={`${routeKey}:${pack.manifest.level}`}",
    );
    expect(layoutSource).toContain("<Outlet key={pack.manifest.level} />");
    expect(layoutSource).not.toContain("pack.manifest.version");
  });

  it("keeps OwnerContentProvider unkeyed across session owner changes so children never remount", async () => {
    const n4Pack = makePack("1.0.0", "public-open", "n4");
    mocks.listAvailableLevelMeta.mockResolvedValue({
      levels: ["n4"],
      hasExamsByLevel: { n4: false },
      sourceKey: "/packs",
    });
    mocks.loadPack.mockResolvedValue({ ok: true, value: n4Pack });

    const { outerKeys, rerender } = mountContentProvider();
    await flushMicrotasks();

    mocks.authState = {
      session: { user: { id: "u1", email_confirmed_at: "2026-01-01" } },
      authReady: true,
    };
    rerender();
    await flushMicrotasks();

    mocks.authState = { session: null, authReady: true };
    rerender();
    await flushMicrotasks();

    expect(outerKeys.every((key) => key === null)).toBe(true);
  });

  it("publishes { level, pack, profile, hasExamsByLevel } atomically during level switch with isRefreshing=true", async () => {
    const n4Pack = makePack("1.0.0", "public-open", "n4");
    const n3Pack = makePack("1.2.0", "personal-study", "n3");

    let resolveN3:
      | ((value: { ok: true; value: ContentPack }) => void)
      | undefined;

    mocks.listAvailableLevelMeta.mockResolvedValue({
      levels: ["n4", "n3"],
      hasExamsByLevel: { n4: true, n3: false },
      sourceKey: "/packs",
    });
    mocks.loadPack.mockImplementation((level) => {
      if (level === "n4") return Promise.resolve({ ok: true, value: n4Pack });
      return new Promise((resolve) => {
        resolveN3 = resolve;
      });
    });

    const { snapshots } = mountContentProvider();
    await flushMicrotasks();

    const readyN4 = snapshots[snapshots.length - 1];
    expect(readyN4.level).toBe("n4");
    expect(readyN4.pack?.manifest.level).toBe("n4");
    expect(readyN4.isRefreshing).toBe(false);

    // Trigger preference change to n3 while loadPack("n3") is still pending
    mocks.preferenceSubscriber?.({ level: "n3", pending: false });
    await flushMicrotasks();

    const midSwitch = snapshots[snapshots.length - 1];
    // Consumers must NEVER see level="n3" with n4Pack!
    expect(midSwitch.level).toBe("n4");
    expect(midSwitch.pack?.manifest.level).toBe("n4");
    expect(midSwitch.profile).toBe("public-open");
    expect(midSwitch.isRefreshing).toBe(true);
    expect(midSwitch.status).toBe("ready");

    // Now resolve n3 pack
    resolveN3?.({ ok: true, value: n3Pack });
    await flushMicrotasks();

    const afterSwitch = snapshots[snapshots.length - 1];
    expect(afterSwitch.level).toBe("n3");
    expect(afterSwitch.pack?.manifest.level).toBe("n3");
    expect(afterSwitch.profile).toBe("personal-study");
    expect(afterSwitch.hasExamsByLevel).toEqual({ n4: true, n3: false });
    expect(afterSwitch.isRefreshing).toBe(false);
    expect(afterSwitch.status).toBe("ready");

    // Invariant across ALL snapshots where pack is non-null: level === pack.manifest.level
    for (const snap of snapshots) {
      if (snap.pack) {
        expect(snap.level).toBe(snap.pack.manifest.level);
      }
    }
  });

  it("blocks setLevel writes while authReady is false so guest preference is not mutated while pending", async () => {
    mocks.authState = { session: null, authReady: false };
    mocks.listAvailableLevelMeta.mockResolvedValue({
      levels: ["n4", "n3"],
      hasExamsByLevel: { n4: false, n3: false },
      sourceKey: "/packs",
    });
    mocks.loadPack.mockResolvedValue({
      ok: true,
      value: makePack("1.0.0", "public-open", "n4"),
    });

    const { snapshots } = mountContentProvider();
    await flushMicrotasks();

    snapshots[snapshots.length - 1].setLevel("n3");
    expect(mocks.saveLevelPreference).not.toHaveBeenCalled();
  });

  it("pauses level preference sync when document.hidden is true and uses 60s background interval", async () => {
    vi.useFakeTimers();
    const docListeners = new Map<string, Set<EventListener>>();
    const fakeDocument = {
      hidden: true,
      addEventListener(type: string, listener: EventListener) {
        let set = docListeners.get(type);
        if (!set) {
          set = new Set();
          docListeners.set(type, set);
        }
        set.add(listener);
      },
      removeEventListener(type: string, listener: EventListener) {
        docListeners.get(type)?.delete(listener);
      },
      dispatchEvent(event: Event) {
        for (const listener of docListeners.get(event.type) ?? []) {
          listener(event);
        }
        return true;
      },
    };
    vi.stubGlobal("document", fakeDocument);
    vi.stubGlobal("navigator", { onLine: true });

    mocks.supabase = {};
    mocks.authState = {
      session: { user: { id: "u1", email_confirmed_at: "2026-01-01" } },
      authReady: true,
    };
    mocks.listAvailableLevelMeta.mockResolvedValue({
      levels: ["n4"],
      hasExamsByLevel: {},
      sourceKey: "/packs",
    });
    mocks.loadPack.mockResolvedValue({
      ok: true,
      value: makePack("1.0.0", "public-open", "n4"),
    });

    mountContentProvider();
    await flushMicrotasks();

    // Hidden for 180s -> 0 sync calls
    vi.advanceTimersByTime(180_000);
    await flushMicrotasks();
    expect(mocks.syncLevelPreference).toHaveBeenCalledTimes(0);

    // Become visible -> syncs immediately
    fakeDocument.hidden = false;
    fakeDocument.dispatchEvent(new Event("visibilitychange"));
    await flushMicrotasks();
    expect(mocks.syncLevelPreference).toHaveBeenCalledTimes(1);

    // 10s later -> still 1 (not polling every 10s)
    vi.advanceTimersByTime(10_000);
    await flushMicrotasks();
    expect(mocks.syncLevelPreference).toHaveBeenCalledTimes(1);

    // 60s later -> 2nd background sync
    vi.advanceTimersByTime(50_000);
    await flushMicrotasks();
    expect(mocks.syncLevelPreference).toHaveBeenCalledTimes(2);

    vi.useRealTimers();
  });

  it("loads cached pack immediately in parallel with a stalled listAvailableLevelMeta and merges metadata when it settles", async () => {
    const cachedN3 = makePack("1.0.0", "personal-study", "n3");
    mocks.readLevelPreference.mockResolvedValue({
      level: "n3",
      pending: false,
    });

    let resolveMeta!: (meta: AvailableLevelMeta) => void;
    mocks.listAvailableLevelMeta.mockImplementation(
      () =>
        new Promise<AvailableLevelMeta>((resolve) => {
          resolveMeta = resolve;
        }),
    );
    mocks.loadPack.mockResolvedValue({ ok: true, value: cachedN3 });

    const { snapshots } = mountContentProvider();
    await flushMicrotasks();

    // Even though listAvailableLevelMeta is still stalled, cached N3 pack is already ready
    const readyBeforeMeta = snapshots[snapshots.length - 1];
    expect(readyBeforeMeta.status).toBe("ready");
    expect(readyBeforeMeta.level).toBe("n3");
    expect(readyBeforeMeta.pack).toEqual(cachedN3);
    expect(mocks.loadPack).toHaveBeenCalledTimes(1);
    expect(mocks.loadPack).toHaveBeenCalledWith(
      "n3",
      undefined,
      expect.objectContaining({ preferCache: true }),
    );

    // When metadata settles, levels and hasExamsByLevel merge without redundant loadPack
    resolveMeta({
      levels: ["n4", "n3"],
      hasExamsByLevel: { n4: true, n3: true },
      profile: "personal-study",
      sourceKey: "/packs",
    });
    await flushMicrotasks();

    const afterMeta = snapshots[snapshots.length - 1];
    expect(afterMeta.status).toBe("ready");
    expect(afterMeta.available).toEqual(["n4", "n3"]);
    expect(afterMeta.hasExamsByLevel).toEqual({ n4: true, n3: true });
    expect(afterMeta.pack).toEqual(cachedN3);
    expect(mocks.loadPack).toHaveBeenCalledTimes(1);
  });

  it("reruns syncLevelPreference immediately in finally when triggered again while in-flight", async () => {
    vi.stubGlobal("navigator", { onLine: true });
    mocks.supabase = {};
    mocks.authState = {
      session: { user: { id: "u1", email_confirmed_at: "2026-01-01" } },
      authReady: true,
    };
    mocks.listAvailableLevelMeta.mockResolvedValue({
      levels: ["n4", "n3", "n5"],
      hasExamsByLevel: {},
      sourceKey: "/packs",
    });
    mocks.loadPack.mockResolvedValue({
      ok: true,
      value: makePack("1.0.0", "public-open", "n4"),
    });

    let resolveFirstSync!: (value: boolean) => void;
    let callCount = 0;
    mocks.syncLevelPreference.mockImplementation(async () => {
      callCount += 1;
      if (callCount === 1) {
        return await new Promise<boolean>((resolve) => {
          resolveFirstSync = resolve;
        });
      }
      return true;
    });

    mountContentProvider();
    await flushMicrotasks();
    expect(mocks.syncLevelPreference).toHaveBeenCalledTimes(1);

    // Rapid level switch triggers preference pending while first sync is still in-flight
    mocks.preferenceSubscriber?.({ level: "n3", pending: true });
    await flushMicrotasks();
    expect(mocks.syncLevelPreference).toHaveBeenCalledTimes(1);

    // Completing the first sync must immediately trigger the queued rerun
    resolveFirstSync(true);
    await flushMicrotasks();
    expect(mocks.syncLevelPreference).toHaveBeenCalledTimes(2);
  });

  it("clears negative exam cache and refreshes hasExamsByLevel on background pack upgrade", async () => {
    const publicN4 = makePack("1.0.0", "public-open", "n4");
    const personalN4 = makePack("1.1.1", "personal-study", "n4");
    let triggerBgUpdate: ((pack: ContentPack) => void) | undefined;

    mocks.listAvailableLevelMeta
      .mockResolvedValueOnce({
        levels: ["n4"],
        hasExamsByLevel: { n4: false },
        profile: "public-open",
        sourceKey: "/packs",
      })
      .mockResolvedValue({
        levels: ["n4", "n3"],
        hasExamsByLevel: { n4: true, n3: false },
        profile: "personal-study",
        sourceKey: "/packs",
      });
    mocks.loadPack.mockImplementation(async (_level, _baseUrl, options) => {
      triggerBgUpdate = options?.onBackgroundUpdate;
      return { ok: true, value: publicN4 };
    });

    const { snapshots } = mountContentProvider();
    await flushMicrotasks();

    const initial = snapshots[snapshots.length - 1];
    expect(initial.pack).toEqual(publicN4);
    expect(initial.hasExamsByLevel).toEqual({ n4: false });

    mocks.clearExamIndexNegativeCache.mockClear();
    triggerBgUpdate?.(personalN4);
    await flushMicrotasks();

    expect(mocks.clearExamIndexNegativeCache).toHaveBeenCalled();
    expect(mocks.listAvailableLevelMeta).toHaveBeenCalledTimes(2);
    const updated = snapshots[snapshots.length - 1];
    expect(updated.pack).toEqual(personalN4);
    expect(updated.hasExamsByLevel).toEqual({ n4: true, n3: false });
    expect(updated.available).toEqual(["n4", "n3"]);

    mocks.clearExamIndexNegativeCache.mockClear();
    updated.retry();
    expect(mocks.clearExamIndexNegativeCache).toHaveBeenCalledTimes(1);
  });

  it("triggers throttled refresh on visibilitychange when visible and online", async () => {
    vi.useFakeTimers();
    const docListeners = new Map<string, Set<EventListener>>();
    const fakeDocument = {
      hidden: false,
      addEventListener(type: string, listener: EventListener) {
        let set = docListeners.get(type);
        if (!set) {
          set = new Set();
          docListeners.set(type, set);
        }
        set.add(listener);
      },
      removeEventListener(type: string, listener: EventListener) {
        docListeners.get(type)?.delete(listener);
      },
      dispatchEvent(event: Event) {
        for (const listener of docListeners.get(event.type) ?? []) {
          listener(event);
        }
        return true;
      },
    };
    const fakeNavigator = { onLine: true };
    vi.stubGlobal("document", fakeDocument);
    vi.stubGlobal("navigator", fakeNavigator);

    mocks.listAvailableLevelMeta.mockResolvedValue({
      levels: ["n4"],
      hasExamsByLevel: { n4: true },
      sourceKey: "/packs",
    });
    mocks.loadPack.mockResolvedValue({
      ok: true,
      value: makePack("1.0.0", "personal-study", "n4"),
    });

    mountContentProvider();
    await flushMicrotasks();
    expect(mocks.loadPack).toHaveBeenCalledTimes(1);
    expect(mocks.clearReadIndexCache).toHaveBeenCalledTimes(0);

    // Within 60s throttle window -> ignored
    vi.advanceTimersByTime(30_000);
    fakeDocument.dispatchEvent(new Event("visibilitychange"));
    await flushMicrotasks();
    expect(mocks.clearReadIndexCache).toHaveBeenCalledTimes(0);
    expect(mocks.loadPack).toHaveBeenCalledTimes(1);

    // After 60s -> clears index cache and triggers refresh
    vi.advanceTimersByTime(30_000);
    fakeDocument.dispatchEvent(new Event("visibilitychange"));
    await flushMicrotasks();
    expect(mocks.clearReadIndexCache).toHaveBeenCalledTimes(1);
    expect(mocks.loadPack).toHaveBeenCalledTimes(2);

    // Immediate repeat -> throttled
    fakeDocument.dispatchEvent(new Event("visibilitychange"));
    await flushMicrotasks();
    expect(mocks.clearReadIndexCache).toHaveBeenCalledTimes(1);

    // Offline after 60s -> skipped
    vi.advanceTimersByTime(60_000);
    fakeNavigator.onLine = false;
    fakeDocument.dispatchEvent(new Event("visibilitychange"));
    await flushMicrotasks();
    expect(mocks.clearReadIndexCache).toHaveBeenCalledTimes(1);

    vi.useRealTimers();
  });
});
