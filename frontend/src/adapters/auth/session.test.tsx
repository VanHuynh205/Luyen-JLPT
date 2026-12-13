import { GUEST_OWNER } from "@/core/progress";
import {
  useIsSignedIn,
  useMyProgress,
  useSetFlashcardStatus,
} from "@/hooks/useProgress";
import type { AuthChangeEvent, Session } from "@supabase/supabase-js";
import { createElement, isValidElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider, hasAuthCallbackCode } from "./session";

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
  contextValue: undefined as unknown,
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
    this.contextValue = undefined;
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
  const realUseReducer = actual.useReducer;
  const realUseEffect = actual.useEffect;
  const realUseRef = actual.useRef;
  const realUseCallback = actual.useCallback;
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
    useReducer: <S, A>(
      reducer: (state: S, action: A) => S,
      initialState: S,
    ) => {
      if (!hookHarness.active) return realUseReducer(reducer, initialState);
      const idx = hookHarness.cursor++;
      if (!(idx in hookHarness.states)) {
        hookHarness.states[idx] = initialState;
      }
      const dispatch = (action: A) => {
        const prev = hookHarness.states[idx] as S;
        const next = reducer(prev, action);
        if (!Object.is(prev, next)) {
          hookHarness.states[idx] = next;
          hookHarness.scheduleRender?.();
        }
      };
      return [hookHarness.states[idx] as S, dispatch] as const;
    },
    useRef: <T,>(initial: T) => {
      if (!hookHarness.active) return realUseRef(initial);
      const idx = hookHarness.cursor++;
      if (!(idx in hookHarness.states)) {
        hookHarness.states[idx] = { current: initial };
      }
      return hookHarness.states[idx] as { current: T };
    },
    useCallback: <T extends (...args: never[]) => unknown>(
      fn: T,
      deps: readonly unknown[],
    ) => {
      if (!hookHarness.active) return realUseCallback(fn, deps);
      const idx = hookHarness.cursor++;
      const prev = hookHarness.states[idx] as
        | { fn: T; deps: readonly unknown[] }
        | undefined;
      if (!prev || depsChanged(prev.deps, deps)) {
        hookHarness.states[idx] = { fn, deps };
      }
      return (hookHarness.states[idx] as { fn: T }).fn;
    },
    useContext: <T,>(ctx: React.Context<T>) => {
      if (!hookHarness.active || hookHarness.contextValue === undefined) {
        return realUseContext(ctx);
      }
      return hookHarness.contextValue as T;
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

const progressMocks = vi.hoisted(() => ({
  getSummary: vi.fn(async () => ({
    flashcards: [],
    knownFlashcardCount: 0n,
    learnedGrammarIds: [],
    recentKanjiResults: [],
    readingResults: [],
  })),
  setCardStatus: vi.fn(async () => undefined),
  invalidateQueries: vi.fn(async () => undefined),
  capturedQueries: [] as Array<{
    queryKey: readonly unknown[];
    enabled?: boolean;
    queryFn: () => Promise<unknown>;
  }>,
}));

vi.mock("@/adapters/local-store/progress", () => ({
  progressStore: {
    getSummary: progressMocks.getSummary,
    setCardStatus: progressMocks.setCardStatus,
  },
}));

vi.mock("@/hooks/useContent", () => ({
  useContent: () => ({ level: "n4" }),
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: (opts: {
    queryKey: readonly unknown[];
    enabled?: boolean;
    queryFn: () => Promise<unknown>;
  }) => {
    progressMocks.capturedQueries.push(opts);
    if (opts.enabled !== false) {
      void opts.queryFn();
    }
    return { data: undefined, isPending: opts.enabled === false };
  },
  useMutation: <TInput, TResult>(opts: {
    mutationFn: (input: TInput) => Promise<TResult>;
  }) => ({
    mutateAsync: opts.mutationFn,
    mutate: (input: TInput) => {
      void opts.mutationFn(input);
    },
  }),
  useQueryClient: () => ({
    invalidateQueries: progressMocks.invalidateQueries,
  }),
}));

const authMocks = vi.hoisted(() => ({
  authListener: null as
    | ((event: AuthChangeEvent, session: Session | null) => void)
    | null,
  resolveCallback: null as ((failed: boolean) => void) | null,
}));

vi.mock("@/adapters/native/windowContext", () => ({
  isQuickLookupOverlayWindow: () => false,
}));

vi.mock("@/adapters/local-store/retirement", () => ({
  isOwnerRetired: vi.fn(async () => false),
}));

vi.mock("dexie", () => ({
  liveQuery: () => ({
    subscribe: () => ({ unsubscribe: () => {} }),
  }),
}));

vi.mock("./client", () => ({
  AUTH_CALLBACK_ERROR: "callback-error",
  clearDeletedSession: vi.fn(async () => undefined),
  offlineSession: vi.fn(async () => null),
  completeWebAuthCallback: () =>
    new Promise<boolean>((resolve) => {
      authMocks.resolveCallback = resolve;
    }),
  supabase: {
    auth: {
      onAuthStateChange: (
        cb: (event: AuthChangeEvent, session: Session | null) => void,
      ) => {
        authMocks.authListener = cb;
        return { data: { subscription: { unsubscribe: () => {} } } };
      },
    },
  },
}));

type AuthSnapshot = {
  value: {
    session: Session | null;
    authReady: boolean;
    waitForAuthReady: () => Promise<string>;
  };
  renderedChildren: unknown;
};

function mountAuthProvider() {
  const snapshots: AuthSnapshot[] = [];
  const child = createElement("main", null, "App Shell");

  const render = () => {
    hookHarness.cursor = 0;
    const el = AuthProvider({ children: child });
    if (!isValidElement(el)) throw new Error("Expected provider element");
    const props = el.props as {
      value: {
        session: Session | null;
        authReady: boolean;
        waitForAuthReady: () => Promise<string>;
      };
      children: unknown;
    };
    hookHarness.contextValue = props.value;
    snapshots.push({
      value: props.value,
      renderedChildren: props.children,
    });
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
  return { snapshots, child };
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
}

beforeEach(() => {
  hookHarness.reset();
  authMocks.authListener = null;
  authMocks.resolveCallback = null;
  progressMocks.getSummary.mockClear();
  progressMocks.setCardStatus.mockClear();
  progressMocks.invalidateQueries.mockClear();
  progressMocks.capturedQueries = [];
  vi.stubGlobal("navigator", { onLine: true });
});

afterEach(() => {
  hookHarness.reset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AuthProvider non-blocking shell and authReady separation", () => {
  it("detects ?code= only when present in URL", () => {
    expect(hasAuthCallbackCode("https://app.test/")).toBe(false);
    expect(hasAuthCallbackCode("https://app.test/tai-khoan")).toBe(false);
    expect(hasAuthCallbackCode("https://app.test/tai-khoan?code=abc")).toBe(
      true,
    );
  });

  it("renders children immediately without ?code= while keeping authReady=false until settled guest", async () => {
    vi.stubGlobal("window", {
      location: new URL("https://app.test/tu-vung"),
    });

    const { snapshots, child } = mountAuthProvider();

    // Immediately non-blocking on initial render, but authReady is false (pending != guest)
    expect(snapshots[0].renderedChildren).toBe(child);
    expect(snapshots[0].value.authReady).toBe(false);
    expect(snapshots[0].value.session).toBeNull();

    // Settle initial session (guest) and callback
    authMocks.authListener?.("INITIAL_SESSION", null);
    authMocks.resolveCallback?.(false);
    await flushMicrotasks();

    const last = snapshots[snapshots.length - 1];
    expect(last.renderedChildren).toBe(child);
    expect(last.value.authReady).toBe(true);
    expect(last.value.session).toBeNull();
  });

  it("blocks children only during OAuth PKCE ?code= exchange and unblocks once settled", async () => {
    vi.stubGlobal("window", {
      location: new URL("https://app.test/tai-khoan?code=pkce-123"),
    });

    const { snapshots, child } = mountAuthProvider();

    expect(snapshots[0].renderedChildren).not.toBe(child);
    expect(snapshots[0].value.authReady).toBe(false);

    const signedIn = { user: { id: "u1" } } as Session;
    authMocks.authListener?.("SIGNED_IN", signedIn);
    authMocks.resolveCallback?.(false);
    await flushMicrotasks();

    const last = snapshots[snapshots.length - 1];
    expect(last.renderedChildren).toBe(child);
    expect(last.value.authReady).toBe(true);
    expect(last.value.session?.user.id).toBe("u1");
  });

  it("keeps waitForAuthReady() pending until authReady settles, then resolves to the settled owner and tracks later auth changes", async () => {
    vi.stubGlobal("window", {
      location: new URL("https://app.test/tu-vung"),
    });

    const { snapshots } = mountAuthProvider();
    expect(snapshots[0].value.authReady).toBe(false);

    let settledOwner: string | null = null;
    const pendingPromise = snapshots[0].value
      .waitForAuthReady()
      .then((owner) => {
        settledOwner = owner;
        return owner;
      });

    await flushMicrotasks();
    expect(settledOwner).toBeNull();

    // Only INITIAL_SESSION arrived so far; callback is still pending -> must stay pending
    const signedIn = { user: { id: "user-42" } } as Session;
    authMocks.authListener?.("INITIAL_SESSION", signedIn);
    await flushMicrotasks();
    expect(settledOwner).toBeNull();

    // Callback finishes -> resolves to authenticated user id, never GUEST_OWNER
    authMocks.resolveCallback?.(false);
    await flushMicrotasks();
    await expect(pendingPromise).resolves.toBe("user-42");
    expect(settledOwner).toBe("user-42");
    expect(settledOwner).not.toBe(GUEST_OWNER);

    // Subsequent sign-out updates waitForAuthReady() to return GUEST_OWNER immediately
    authMocks.authListener?.("SIGNED_OUT", null);
    await flushMicrotasks();
    const afterSignOut = snapshots[snapshots.length - 1];
    await expect(afterSignOut.value.waitForAuthReady()).resolves.toBe(
      GUEST_OWNER,
    );

    // Subsequent sign-in updates waitForAuthReady() to return the new user id
    authMocks.authListener?.("SIGNED_IN", {
      user: { id: "user-99" },
    } as Session);
    await flushMicrotasks();
    const afterSignIn = snapshots[snapshots.length - 1];
    await expect(afterSignIn.value.waitForAuthReady()).resolves.toBe("user-99");
  });

  it("blocks progress reads and defers flashcard writes while !authReady so GUEST_OWNER is never touched", async () => {
    vi.stubGlobal("window", {
      location: new URL("https://app.test/tu-vung"),
    });

    mountAuthProvider();

    // While auth is pending, useIsSignedIn reports isInitializing=true
    expect(useIsSignedIn()).toEqual({
      principal: null,
      isSignedIn: false,
      isInitializing: true,
    });

    // Pending query is disabled and keyed under "__pending__", never GUEST_OWNER
    useMyProgress();
    expect(progressMocks.capturedQueries).toHaveLength(1);
    expect(progressMocks.capturedQueries[0]?.enabled).toBe(false);
    expect(progressMocks.capturedQueries[0]?.queryKey).toEqual([
      "progress",
      "__pending__",
      "n4",
    ]);
    expect(progressMocks.getSummary).not.toHaveBeenCalled();

    // Mutation invoked while !authReady must wait and must NOT write to GUEST_OWNER
    const saveFlashcard = useSetFlashcardStatus();
    const writePromise = saveFlashcard.mutateAsync({
      cardId: "vocab-26-1",
      known: true,
    });
    await flushMicrotasks();
    expect(progressMocks.setCardStatus).not.toHaveBeenCalled();

    // Settle session as authenticated user
    authMocks.authListener?.("INITIAL_SESSION", {
      user: { id: "u-auth-1" },
    } as Session);
    authMocks.resolveCallback?.(false);
    await flushMicrotasks();
    await writePromise;

    expect(progressMocks.setCardStatus).toHaveBeenCalledTimes(1);
    expect(progressMocks.setCardStatus).toHaveBeenCalledWith(
      { owner: "u-auth-1", level: "n4" },
      "vocab-26-1",
      true,
    );
    expect(progressMocks.invalidateQueries).toHaveBeenCalledWith({
      queryKey: ["progress", "u-auth-1", "n4"],
    });

    // Once settled, useIsSignedIn and useMyProgress target the authenticated owner
    expect(useIsSignedIn()).toEqual({
      principal: "u-auth-1",
      isSignedIn: true,
      isInitializing: false,
    });
    useMyProgress();
    expect(progressMocks.capturedQueries[1]?.enabled).toBe(true);
    expect(progressMocks.capturedQueries[1]?.queryKey).toEqual([
      "progress",
      "u-auth-1",
      "n4",
    ]);
    expect(progressMocks.getSummary).toHaveBeenCalledWith({
      owner: "u-auth-1",
      level: "n4",
    });
  });
});
