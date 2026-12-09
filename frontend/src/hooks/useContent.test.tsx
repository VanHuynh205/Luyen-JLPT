import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { miniPack } from "@/core/content/__fixtures__/mini-pack";
import type { ContentPack, Level, PackProfile } from "@/core/content/types";
import { QueryClient } from "@tanstack/react-query";
import { createElement, isValidElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContentProvider } from "./useContent";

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
  listAvailableLevels: vi.fn<() => Promise<Level[]>>(),
  loadPack:
    vi.fn<
      (
        level: Level,
      ) => Promise<
        | { ok: true; value: ContentPack }
        | { ok: false; error: { code: "schema"; detail: string } }
      >
    >(),
}));

vi.mock("@/adapters/auth/client", () => ({ supabase: null }));
vi.mock("@/adapters/auth/session", () => ({
  useAuth: () => ({ session: null }),
}));
vi.mock("@/adapters/content-pack/packSource", () => ({
  listAvailableLevels: mocks.listAvailableLevels,
  loadPack: mocks.loadPack,
}));
vi.mock("dexie", () => ({
  liveQuery: (fn: () => Promise<unknown>) => ({
    subscribe: (observer: { next: (value: unknown) => void }) => {
      void fn().then((value) => observer.next(value));
      return { unsubscribe: () => {} };
    },
  }),
}));
vi.mock("./levelPreference", () => ({
  createLevelProfile: vi.fn(),
  readLevelPreference: vi.fn(async () => null),
  saveLevelPreference: vi.fn(async () => undefined),
  syncLevelPreference: vi.fn(async () => false),
}));

function makePack(version: string, profile: PackProfile): ContentPack {
  const pack: ContentPack = structuredClone(miniPack);
  pack.manifest.level = "n4";
  pack.manifest.version = version;
  pack.manifest.profile = profile;
  return pack;
}

type ContentValue = {
  level: Level;
  available: Level[];
  pack: ContentPack | null;
  status: "loading" | "ready" | "error";
};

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
    setInterval,
    clearInterval,
  };
  return fakeWindow;
}

function mountContentProvider() {
  const snapshots: ContentValue[] = [];
  const render = () => {
    hookHarness.cursor = 0;
    const outer = ContentProvider({ children: createElement("div") });
    if (!isValidElement(outer)) throw new Error("Expected React element");
    const ownerFn = outer.type as (
      props: Record<string, unknown>,
    ) => ReturnType<typeof ContentProvider>;
    const inner = ownerFn(outer.props as Record<string, unknown>);
    if (!isValidElement(inner)) throw new Error("Expected provider element");
    const value = (inner.props as { value: ContentValue }).value;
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
  return { snapshots };
}

async function flushMicrotasks() {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve();
  }
}

beforeEach(() => {
  hookHarness.reset();
  vi.stubGlobal("window", createFakeWindow());
  mocks.listAvailableLevels.mockReset();
  mocks.loadPack.mockReset();
});

afterEach(() => {
  hookHarness.reset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ContentProvider online background refresh", () => {
  it("never nulls pack or unmounts children on online event with identical pack, and swaps smoothly on upgrade", async () => {
    const queryClient = new QueryClient();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    hookHarness.queryClient = queryClient;

    const publicN4 = makePack("1.0.0", "public-open");
    const personalN4 = makePack("1.1.1", "personal-study");

    mocks.listAvailableLevels.mockResolvedValue(["n4", "n3"]);
    mocks.loadPack.mockResolvedValue({ ok: true, value: publicN4 });

    const { snapshots } = mountContentProvider();
    await flushMicrotasks();

    const readyIndex = snapshots.findIndex((s) => s.status === "ready");
    expect(readyIndex).toBeGreaterThanOrEqual(0);
    expect(snapshots[readyIndex].pack).toEqual(publicN4);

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

  it("keeps pack non-null across 1.0.0 -> 1.1.1 upgrade on online without resetting level", async () => {
    const publicN4 = makePack("1.0.0", "public-open");
    const personalN4 = makePack("1.1.1", "personal-study");

    mocks.listAvailableLevels.mockResolvedValue(["n4", "n3"]);
    mocks.loadPack.mockResolvedValue({ ok: true, value: publicN4 });

    const { snapshots } = mountContentProvider();
    await flushMicrotasks();

    expect(snapshots[snapshots.length - 1].pack?.manifest.version).toBe(
      "1.0.0",
    );

    const beforeUpgradeCount = snapshots.length;
    mocks.loadPack.mockResolvedValue({ ok: true, value: personalN4 });
    window.dispatchEvent(new Event("online"));
    await flushMicrotasks();

    const afterUpgrade = snapshots.slice(beforeUpgradeCount);
    expect(afterUpgrade.every((s) => s.pack !== null)).toBe(true);
    expect(afterUpgrade.every((s) => s.level === "n4")).toBe(true);
    expect(snapshots[snapshots.length - 1].pack?.manifest.version).toBe(
      "1.1.1",
    );
  });
});
