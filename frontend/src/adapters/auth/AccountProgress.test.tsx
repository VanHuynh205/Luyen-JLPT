import { QueryClient } from "@tanstack/react-query";
import { createElement, isValidElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountProgress } from "./AccountProgress";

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
  const realUseRef = actual.useRef;
  const realUseEffect = actual.useEffect;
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
  };
});

const mocks = vi.hoisted(() => ({
  authState: {
    session: null as {
      user: { id: string; email_confirmed_at?: string | null };
    } | null,
    authReady: true,
  },
  queryClient: null as QueryClient | null,
  outboxObserver: null as ((opIds: string[]) => void) | null,
  syncController: {
    syncNow: vi.fn(async () => undefined),
    notifyLocalMutation: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(async () => undefined),
  },
  createProgressSync: vi.fn(),
  hasGuestProgress: vi.fn(async () => false),
}));

vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  return {
    ...actual,
    useQueryClient: () => mocks.queryClient,
  };
});

vi.mock("@/adapters/native/windowContext", () => ({
  isQuickLookupOverlayWindow: () => false,
}));

vi.mock("./client", () => ({
  supabase: {},
}));

vi.mock("./session", () => ({
  useAuth: () => mocks.authState,
}));

vi.mock("@/adapters/supabase-sync", () => ({
  createSupabaseProgressRemote: () => ({
    push: vi.fn(async () => undefined),
    pull: vi.fn(async () => []),
  }),
}));

vi.mock("@/adapters/local-store/progress", () => ({
  outboxRejectedKey: (owner: string) => `rejected:${owner}`,
  progressStore: {
    hasGuestProgress: mocks.hasGuestProgress,
    mergeGuest: vi.fn(async () => undefined),
  },
}));

vi.mock("@/core/sync", () => ({
  createProgressSync: mocks.createProgressSync,
}));

vi.mock("@/adapters/local-store/db", () => ({
  db: {
    progressOutbox: {
      where: () => ({
        equals: () => ({
          primaryKeys: async () => [],
        }),
      }),
    },
    settings: {
      get: async () => undefined,
    },
  },
}));

let liveQueryCallIndex = 0;
vi.mock("dexie", () => ({
  liveQuery: () => ({
    subscribe: (observer: { next: (value: unknown) => void }) => {
      const idx = liveQueryCallIndex++;
      if (idx % 2 === 0) {
        mocks.outboxObserver = observer.next as (opIds: string[]) => void;
        queueMicrotask(() => observer.next([]));
      } else {
        queueMicrotask(() => observer.next(undefined));
      }
      return { unsubscribe: () => {} };
    },
  }),
}));

function createFakeWindow() {
  return {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
}

function mountAccountProgress() {
  let outerKey: string | null = null;
  let lastContextValue: {
    enabled: boolean;
    queued: number | null;
  } | null = null;

  const render = () => {
    hookHarness.cursor = 0;
    const outer = AccountProgress({ children: createElement("div") });
    if (!isValidElement(outer)) throw new Error("Expected OwnerProgress");
    outerKey = outer.key;
    const ownerFn = outer.type as (
      props: Record<string, unknown>,
    ) => ReturnType<typeof AccountProgress>;
    const inner = ownerFn(outer.props as Record<string, unknown>);
    if (!isValidElement(inner)) throw new Error("Expected Provider");
    lastContextValue = (
      inner.props as { value: { enabled: boolean; queued: number | null } }
    ).value;
    hookHarness.runEffects();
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
  return {
    getOuterKey: () => outerKey,
    getContext: () => lastContextValue,
    rerender: render,
  };
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
}

beforeEach(() => {
  hookHarness.reset();
  liveQueryCallIndex = 0;
  mocks.outboxObserver = null;
  mocks.queryClient = new QueryClient();
  mocks.authState = { session: null, authReady: true };
  mocks.syncController = {
    syncNow: vi.fn(async () => undefined),
    notifyLocalMutation: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(async () => undefined),
  };
  mocks.createProgressSync.mockReset().mockReturnValue(mocks.syncController);
  mocks.hasGuestProgress.mockReset().mockResolvedValue(false);
  vi.stubGlobal("window", createFakeWindow());
  vi.stubGlobal("navigator", { onLine: true });
});

afterEach(() => {
  hookHarness.reset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AccountProgress isolation, authReady guard, and outbox notifyLocalMutation", () => {
  it("preserves OwnerProgress key isolation across pending, guest, and confirmed accounts", () => {
    mocks.authState = { session: null, authReady: false };
    const { getOuterKey, getContext, rerender } = mountAccountProgress();
    expect(getOuterKey()).toBe("pending");
    expect(getContext()?.enabled).toBe(false);
    expect(mocks.createProgressSync).not.toHaveBeenCalled();

    mocks.authState = { session: null, authReady: true };
    rerender();
    expect(getOuterKey()).toBe("guest:false");
    expect(getContext()?.enabled).toBe(false);
    expect(mocks.createProgressSync).not.toHaveBeenCalled();

    mocks.authState = {
      session: { user: { id: "u1", email_confirmed_at: "2026-01-01" } },
      authReady: true,
    };
    rerender();
    expect(getOuterKey()).toBe("u1:true");
    expect(getContext()?.enabled).toBe(true);
    expect(mocks.createProgressSync).toHaveBeenCalledTimes(1);
    expect(mocks.syncController.start).toHaveBeenCalledTimes(1);
  });

  it("calls sync.notifyLocalMutation() when a new outbox op commits, and not when ops are acknowledged", async () => {
    mocks.authState = {
      session: { user: { id: "u1", email_confirmed_at: "2026-01-01" } },
      authReady: true,
    };

    mountAccountProgress();
    await flushMicrotasks();

    // Initial snapshot ([]) should not trigger notifyLocalMutation (sync.start handles initial tick)
    expect(mocks.syncController.notifyLocalMutation).toHaveBeenCalledTimes(0);

    // Local mutation commits op-1 to outbox
    mocks.outboxObserver?.(["op-1"]);
    await flushMicrotasks();
    expect(mocks.syncController.notifyLocalMutation).toHaveBeenCalledTimes(1);

    // Another local mutation commits op-2
    mocks.outboxObserver?.(["op-1", "op-2"]);
    await flushMicrotasks();
    expect(mocks.syncController.notifyLocalMutation).toHaveBeenCalledTimes(2);

    // Sync acknowledges op-1 and op-2 -> must NOT spuriously trigger notifyLocalMutation
    mocks.outboxObserver?.([]);
    await flushMicrotasks();
    expect(mocks.syncController.notifyLocalMutation).toHaveBeenCalledTimes(2);
  });

  it("calls sync.notifyLocalMutation() when the initial outbox observer snapshot is non-empty", async () => {
    mocks.authState = {
      session: { user: { id: "u1", email_confirmed_at: "2026-01-01" } },
      authReady: true,
    };

    // Mount and deliver a non-empty initial snapshot before the default empty microtask
    const originalOutbox = mocks.outboxObserver;
    expect(originalOutbox).toBeNull();
    mountAccountProgress();
    // Deliver non-empty snapshot synchronously before the queued [] microtask runs
    mocks.outboxObserver?.(["op-initial"]);
    await flushMicrotasks();

    expect(mocks.syncController.notifyLocalMutation).toHaveBeenCalledTimes(1);
  });
});
