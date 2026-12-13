import { enqueuePackMutation } from "@/components/account/ExtensionPackManagerCard";
import type { KanjiVgEntry } from "@/core/kanji/kanjivgTypes";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useKanjiVg } from "./useKanjiVg";

const hookHarness = vi.hoisted(() => ({
  active: false,
  cursor: 0,
  storeUnsubs: new Map<number, () => void>(),
  reset() {
    for (const unsub of this.storeUnsubs.values()) unsub();
    this.active = false;
    this.cursor = 0;
    this.storeUnsubs.clear();
  },
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const realSyncExternalStore = actual.useSyncExternalStore;
  return {
    ...actual,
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
        hookHarness.storeUnsubs.set(
          idx,
          subscribe(() => {}),
        );
      }
      return getSnapshot();
    },
  };
});

let queryClient = new QueryClient();
let pendingQueryPromise: Promise<unknown> | null = null;

vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  return {
    ...actual,
    useQuery: (options: {
      queryKey: readonly unknown[];
      queryFn: () => Promise<unknown>;
      enabled?: boolean;
      staleTime?: number;
    }) => {
      const existing = queryClient.getQueryData(options.queryKey);
      if (existing !== undefined) {
        return { data: existing, isLoading: false };
      }
      if (options.enabled !== false) {
        pendingQueryPromise = queryClient.ensureQueryData({
          queryKey: options.queryKey,
          queryFn: options.queryFn,
          staleTime: options.staleTime,
        });
      }
      return { data: undefined, isLoading: true };
    },
  };
});

const sampleEntry: KanjiVgEntry = {
  kanji: "日",
  codepoint: "065e5",
  strokeCount: 1,
  strokes: [{ order: 1, d: "M 10 10 L 90 10" }],
  radicals: [],
};

let kanjivgInstalled = false;

const kanjivgSourceMocks = vi.hoisted(() => ({
  isKanjiVgInstalled: vi.fn(async () => kanjivgInstalled),
  loadKanjiVgEntry: vi.fn(async (kanji: string) =>
    kanjivgInstalled && kanji === "日" ? sampleEntry : null,
  ),
  resetKanjiVgCache: vi.fn(),
}));

vi.mock("@/adapters/extensions/kanjivgSource", () => kanjivgSourceMocks);

describe("useKanjiVg live extension pack reactivity", () => {
  beforeEach(() => {
    kanjivgInstalled = false;
    queryClient = new QueryClient();
    pendingQueryPromise = null;
    hookHarness.reset();
    kanjivgSourceMocks.isKanjiVgInstalled.mockClear();
    kanjivgSourceMocks.loadKanjiVgEntry.mockClear();
  });

  afterEach(() => {
    hookHarness.reset();
  });

  it("updates from installed: false to installed: true on kanjivg-n4 install even with staleTime: Infinity", async () => {
    const renderOnce = (kanji: string) => {
      hookHarness.active = true;
      hookHarness.cursor = 0;
      const result = useKanjiVg(kanji);
      hookHarness.active = false;
      return result;
    };

    const renderAndSettle = async (kanji: string) => {
      renderOnce(kanji);
      if (pendingQueryPromise) {
        await pendingQueryPromise;
        pendingQueryPromise = null;
      }
      return renderOnce(kanji);
    };

    const before = await renderAndSettle("日");
    expect(before.installed).toBe(false);
    expect(before.entry).toBeNull();

    await enqueuePackMutation("kanjivg-n4", "download", async () => {
      kanjivgInstalled = true;
    });

    const after = await renderAndSettle("日");
    expect(after.installed).toBe(true);
    expect(after.entry?.kanji).toBe("日");
  });

  it("ignores unrelated pitch-n4 and dict-javi-core mutations without refetching KanjiVG (#4)", async () => {
    kanjivgInstalled = true;
    const renderOnce = (kanji: string) => {
      hookHarness.active = true;
      hookHarness.cursor = 0;
      const result = useKanjiVg(kanji);
      hookHarness.active = false;
      return result;
    };

    const renderAndSettle = async (kanji: string) => {
      renderOnce(kanji);
      if (pendingQueryPromise) {
        await pendingQueryPromise;
        pendingQueryPromise = null;
      }
      return renderOnce(kanji);
    };

    const initial = await renderAndSettle("日");
    expect(initial.installed).toBe(true);
    expect(initial.entry?.kanji).toBe("日");
    expect(kanjivgSourceMocks.isKanjiVgInstalled).toHaveBeenCalledTimes(1);
    expect(kanjivgSourceMocks.loadKanjiVgEntry).toHaveBeenCalledTimes(1);

    await enqueuePackMutation("pitch-n4", "download", async () => {});
    await enqueuePackMutation("dict-javi-core", "import", async () => {});

    const afterUnrelated = await renderAndSettle("日");
    expect(afterUnrelated.installed).toBe(true);
    expect(afterUnrelated.entry?.kanji).toBe("日");
    expect(kanjivgSourceMocks.isKanjiVgInstalled).toHaveBeenCalledTimes(1);
    expect(kanjivgSourceMocks.loadKanjiVgEntry).toHaveBeenCalledTimes(1);
  });

  it("invalidates cached strokes when kanjivg-n4 is removed while useKanjiVg is unmounted (#4a)", async () => {
    kanjivgInstalled = true;
    const renderOnce = (kanji: string) => {
      hookHarness.active = true;
      hookHarness.cursor = 0;
      const result = useKanjiVg(kanji);
      hookHarness.active = false;
      return result;
    };

    const renderAndSettle = async (kanji: string) => {
      renderOnce(kanji);
      if (pendingQueryPromise) {
        await pendingQueryPromise;
        pendingQueryPromise = null;
      }
      return renderOnce(kanji);
    };

    const initial = await renderAndSettle("日");
    expect(initial.installed).toBe(true);
    expect(initial.entry?.kanji).toBe("日");

    // Unmount all subscribers (leaving the kanji screen) while keeping React Query cache intact.
    hookHarness.reset();

    // Remove kanjivg-n4 while unmounted.
    await enqueuePackMutation("kanjivg-n4", "remove", async () => {
      kanjivgInstalled = false;
    });

    // Remount before React Query cache eviction: must observe bumped revision and not reuse removed strokes.
    const afterRemount = await renderAndSettle("日");
    expect(afterRemount.installed).toBe(false);
    expect(afterRemount.entry).toBeNull();
    expect(kanjivgSourceMocks.isKanjiVgInstalled).toHaveBeenCalledTimes(2);
  });
});
