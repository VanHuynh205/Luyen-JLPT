import { enqueuePackMutation } from "@/components/account/ExtensionPackManagerCard";
import type { ContentPack } from "@/core/content/types";
import type { DictPack } from "@/core/dictionary/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useGlobalSearch } from "./useGlobalSearch";

const hookHarness = vi.hoisted(() => ({
  active: false,
  cursor: 0,
  states: [] as unknown[],
  memos: [] as Array<{ deps?: readonly unknown[]; value: unknown }>,
  effects: [] as Array<{
    deps?: readonly unknown[];
    cleanup?: () => void;
    pending?: () => unknown;
  }>,
  storeUnsubs: new Map<number, () => void>(),
  storeListeners: new Set<() => void>(),
  depsChanged(prev?: readonly unknown[], next?: readonly unknown[]): boolean {
    if (!prev || !next) return true;
    if (prev.length !== next.length) return true;
    return prev.some((v, i) => !Object.is(v, next[i]));
  },
  runEffects() {
    for (const slot of this.effects) {
      if (!slot?.pending) continue;
      slot.cleanup?.();
      const fn = slot.pending;
      slot.pending = undefined;
      const cleanup = fn();
      slot.cleanup =
        typeof cleanup === "function" ? (cleanup as () => void) : undefined;
    }
  },
  reset() {
    for (const slot of this.effects) slot?.cleanup?.();
    for (const unsub of this.storeUnsubs.values()) unsub();
    this.active = false;
    this.cursor = 0;
    this.states = [];
    this.memos = [];
    this.effects = [];
    this.storeUnsubs.clear();
    this.storeListeners.clear();
  },
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const realState = actual.useState;
  const realMemo = actual.useMemo;
  const realEffect = actual.useEffect;
  const realSyncExternalStore = actual.useSyncExternalStore;
  return {
    ...actual,
    useState: <T>(initial: T | (() => T)) => {
      if (!hookHarness.active) return realState(initial);
      const idx = hookHarness.cursor++;
      if (!(idx in hookHarness.states)) {
        hookHarness.states[idx] =
          typeof initial === "function" ? (initial as () => T)() : initial;
      }
      const setState = (next: T | ((prev: T) => T)) => {
        hookHarness.states[idx] =
          typeof next === "function"
            ? (next as (prev: T) => T)(hookHarness.states[idx] as T)
            : next;
      };
      return [hookHarness.states[idx] as T, setState] as const;
    },
    useMemo: <T>(factory: () => T, deps: readonly unknown[]) => {
      if (!hookHarness.active) return realMemo(factory, deps);
      const idx = hookHarness.cursor++;
      const slot = hookHarness.memos[idx];
      if (!slot || hookHarness.depsChanged(slot.deps, deps)) {
        const value = factory();
        hookHarness.memos[idx] = { deps, value };
        return value;
      }
      return slot.value as T;
    },
    useEffect: (
      effect: Parameters<typeof actual.useEffect>[0],
      deps?: readonly unknown[],
    ) => {
      if (!hookHarness.active) return realEffect(effect, deps);
      const idx = hookHarness.cursor++;
      const slot = hookHarness.effects[idx];
      if (!slot) {
        hookHarness.effects[idx] = { deps, pending: effect };
      } else if (hookHarness.depsChanged(slot.deps, deps)) {
        slot.deps = deps;
        slot.pending = effect;
      }
    },
    useSyncExternalStore: <T>(
      subscribe: (onStoreChange: () => void) => () => void,
      getSnapshot: () => T,
      getServerSnapshot?: () => T,
    ) => {
      if (!hookHarness.active) {
        return realSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
      }
      const idx = hookHarness.cursor++;
      if (!hookHarness.storeUnsubs.has(idx)) {
        const unsub = subscribe(() => {
          for (const listener of hookHarness.storeListeners) listener();
        });
        hookHarness.storeUnsubs.set(idx, unsub);
      }
      return getSnapshot();
    },
  };
});

const minimalPack: ContentPack = {
  manifest: {
    level: "n4",
    version: "1.0.0",
    sha256: {
      vocabulary: "0".repeat(64),
      kanji: "0".repeat(64),
      compounds: "0".repeat(64),
      grammar: "0".repeat(64),
      reading: "0".repeat(64),
      comparisons: "0".repeat(64),
      conjugations: "0".repeat(64),
      keigo: "0".repeat(64),
      verbPairs: "0".repeat(64),
    },
    counts: {
      vocabulary: 1,
      kanji: 0,
      compounds: 0,
      grammar: 0,
      reading: 0,
      comparisons: 0,
      conjugations: 0,
      keigo: 0,
      verbPairs: 0,
    },
  },
  vocabulary: [
    {
      id: "v1",
      lesson: 26,
      section: "từ chính",
      word: "見ます",
      reading: "みます",
      meaning: "xem",
    },
  ],
  kanji: [],
  compounds: [],
  grammar: [],
  reading: [],
  comparisons: [],
  conjugations: [],
  keigo: [],
  verbPairs: [],
};

const sampleDictPack = {
  id: "dict-javi-core",
  schemaVersion: 2,
  version: "2.0.0",
  entryCount: 1,
  sha256: "a".repeat(64),
  auditedAt: "2026-12-08T00:00:00Z",
  qaSummary: {
    totalChecked: 1,
    rejectedCount: 0,
    minnaOverlapCount: 1,
    minnaCrossCheckPassRate: 1,
    minnaCrossCheckStatus: "measured",
  },
  entries: [
    {
      id: "jmd-lib-1",
      word: "図書館",
      reading: "としょかん",
      readingNorm: "としょかん",
      sensesVi: [
        {
          text: "thư viện",
          source: "jmdict-vi",
          license: "CC-BY-SA-4.0",
          reviewed: true,
        },
      ],
    },
  ],
} as unknown as DictPack;

let installedDict: DictPack | null = null;

vi.mock("@/hooks/useContent", () => ({
  useContent: () => ({
    level: "n4",
    available: ["n4"],
    pack: minimalPack,
    status: "ready",
    setLevel: vi.fn(),
    retry: vi.fn(),
    preferenceSync: { pending: false, synced: true },
  }),
}));

vi.mock("@/adapters/extensions", () => ({
  extensionPackStore: {
    getEntryJson: vi.fn(async (packId: string, entryKey: string) => {
      if (packId === "dict-javi-core" && entryKey === "pack.json") {
        return installedDict;
      }
      return null;
    }),
  },
}));

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("useGlobalSearch live extension pack reactivity", () => {
  beforeEach(() => {
    installedDict = null;
    hookHarness.reset();
    vi.stubGlobal("window", {});
  });

  afterEach(() => {
    hookHarness.reset();
    vi.unstubAllGlobals();
  });

  it("flips hasExtDict false -> true on dict-javi-core install and back to false on remove", async () => {
    const render = (query: string) => {
      hookHarness.active = true;
      hookHarness.cursor = 0;
      const result = useGlobalSearch(query);
      hookHarness.active = false;
      hookHarness.runEffects();
      return result;
    };

    render("図書館");
    await flushMicrotasks();
    const before = render("図書館");
    expect(before.hasExtDict).toBe(false);
    expect(before.hits).toHaveLength(0);

    await enqueuePackMutation("dict-javi-core", "download", async () => {
      installedDict = sampleDictPack;
    });

    render("図書館");
    await flushMicrotasks();
    const afterInstall = render("図書館");
    expect(afterInstall.hasExtDict).toBe(true);
    expect(afterInstall.hits.some((h) => h.primary === "図書館")).toBe(true);

    await enqueuePackMutation("dict-javi-core", "remove", async () => {
      installedDict = null;
    });

    render("図書館");
    await flushMicrotasks();
    const afterRemove = render("図書館");
    expect(afterRemove.hasExtDict).toBe(false);
    expect(afterRemove.hits).toHaveLength(0);
  });
});
