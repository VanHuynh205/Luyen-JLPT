import { enqueuePackMutation } from "@/components/account/ExtensionPackManagerCard";
import type { RadicalsEdrdgPack } from "@/core/kanji/radicalsTypes";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RadicalLookupPanel,
  groupComponentsByStrokes,
  toggleComponentSymbol,
} from "./RadicalLookupPanel";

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
    useState: <T,>(initial: T | (() => T)) => {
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
    useMemo: <T,>(factory: () => T, deps: readonly unknown[]) => {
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
    useSyncExternalStore: <T,>(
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

let mockedRadicalsPack: RadicalsEdrdgPack | null = null;

vi.mock("@/adapters/extensions/radicalsSource", () => ({
  loadRadicalsPack: vi.fn(async () => mockedRadicalsPack),
  resetRadicalsCache: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    children,
    ...rest
  }: {
    to: string;
    children: React.ReactNode;
    [key: string]: unknown;
  }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}));

const samplePack: RadicalsEdrdgPack = {
  version: "1.0.0",
  license: "CC-BY-SA-4.0",
  source: "EDRDG RADKFILE/KRADFILE Part 1",
  attribution: "EDRDG RADKFILE/KRADFILE Part 1 (CC-BY-SA-4.0)",
  components: [
    {
      symbol: "口",
      strokes: 3,
      kanji: ["吃", "古", "名"],
    },
    {
      symbol: "ノ",
      strokes: 1,
      kanji: ["千", "年"],
      isKatakanaSubstitute: true,
      noteVi: "Ký hiệu Katakana thay thế cho nét phẩy (丿) trong RADKFILE.",
    },
    {
      symbol: "マ",
      strokes: 2,
      kanji: ["勇", "通"],
      isKatakanaSubstitute: true,
      noteVi: "Ký hiệu Katakana thay thế cho nét móc trên (龴) trong RADKFILE.",
    },
    {
      symbol: "木",
      strokes: 4,
      kanji: ["休", "本", "校"],
    },
  ],
};

describe("RadicalLookupPanel (TK-17)", () => {
  it('renders heading "Thành phần tra cứu" without forbidden "214 bộ thủ" or "Khang Hi" terms', () => {
    const html = renderToStaticMarkup(
      <RadicalLookupPanel
        selectedSymbols={[]}
        onToggleSymbol={vi.fn()}
        onClearSelection={vi.fn()}
        initialPack={samplePack}
      />,
    );

    expect(html).toContain("Thành phần tra cứu");
    expect(html).not.toMatch(/214\s*bộ\s*thủ/i);
    expect(html).not.toMatch(/khang\s*hi/i);
    expect(html).toContain("min-h-11");
  });

  it("groups components by stroke count ascending and shows Vietnamese Katakana substitute notes", () => {
    const grouped = groupComponentsByStrokes(samplePack.components);
    expect(grouped.map((g) => g.strokes)).toEqual([1, 2, 3, 4]);

    const html = renderToStaticMarkup(
      <RadicalLookupPanel
        selectedSymbols={["ノ"]}
        onToggleSymbol={vi.fn()}
        onClearSelection={vi.fn()}
        initialPack={samplePack}
      />,
    );

    expect(html).toContain("1 nét");
    expect(html).toContain("2 nét");
    expect(html).toContain("3 nét");
    expect(html).toContain("4 nét");
    expect(html).toContain(
      "Ký hiệu Katakana thay thế cho nét phẩy (丿) trong RADKFILE.",
    );
    expect(html).toContain(
      "Ký hiệu Katakana thay thế cho nét móc trên (龴) trong RADKFILE.",
    );
  });

  it("supports multi-component selection toggling and renders clear-selection button", () => {
    let selected: string[] = [];
    selected = toggleComponentSymbol(selected, "口");
    expect(selected).toEqual(["口"]);
    selected = toggleComponentSymbol(selected, "木");
    expect(selected).toEqual(["口", "木"]);
    selected = toggleComponentSymbol(selected, "口");
    expect(selected).toEqual(["木"]);

    const html = renderToStaticMarkup(
      <RadicalLookupPanel
        selectedSymbols={["口", "木"]}
        onToggleSymbol={vi.fn()}
        onClearSelection={vi.fn()}
        initialPack={samplePack}
      />,
    );

    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain("Đã chọn 2 thành phần");
    expect(html).toContain("Xóa chọn");
  });

  it("renders graceful notice with link to /tai-khoan and never crashes when pack is absent", () => {
    const html = renderToStaticMarkup(
      <RadicalLookupPanel
        selectedSymbols={[]}
        onToggleSymbol={vi.fn()}
        onClearSelection={vi.fn()}
        initialPack={null}
      />,
    );

    expect(html).toContain("Thành phần tra cứu");
    expect(html).not.toMatch(/214\s*bộ\s*thủ/i);
    expect(html).not.toMatch(/khang\s*hi/i);
    expect(html).toContain('href="/tai-khoan"');
    expect(html).toContain("radicals-edrdg");
    expect(html).toContain("min-h-11");
  });

  it("renders dynamic loading state when initialPack is omitted without static component data", () => {
    const html = renderToStaticMarkup(
      <RadicalLookupPanel
        selectedSymbols={[]}
        onToggleSymbol={vi.fn()}
        onClearSelection={vi.fn()}
      />,
    );

    expect(html).toContain("Thành phần tra cứu");
    expect(html).toContain("Đang tải thành phần tra cứu");
    expect(html).not.toContain("1 nét");
  });
});

describe("RadicalLookupPanel live extension pack reactivity", () => {
  beforeEach(() => {
    mockedRadicalsPack = null;
    hookHarness.reset();
  });

  afterEach(() => {
    hookHarness.reset();
  });

  it("updates live from missing-pack -> loaded on install and back to missing-pack + onPackLoaded(null) on remove", async () => {
    const onToggleSymbol = vi.fn();
    const onClearSelection = vi.fn();
    const onPackLoaded = vi.fn();
    const selectedSymbols: readonly string[] = [];

    const renderElement = () => {
      hookHarness.active = true;
      hookHarness.cursor = 0;
      const el = RadicalLookupPanel({
        selectedSymbols,
        onToggleSymbol,
        onClearSelection,
        onPackLoaded,
      });
      hookHarness.active = false;
      hookHarness.runEffects();
      return el;
    };

    const flush = async () => {
      await Promise.resolve();
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    };

    renderElement();
    await flush();
    const missingHtml = renderToStaticMarkup(renderElement());
    expect(missingHtml).toContain("radical_lookup.missing_pack");
    expect(missingHtml).not.toContain("radical_lookup.groups");

    await enqueuePackMutation("radicals-edrdg", "download", async () => {
      mockedRadicalsPack = samplePack;
    });

    renderElement();
    await flush();
    const loadedHtml = renderToStaticMarkup(renderElement());
    expect(loadedHtml).toContain("radical_lookup.groups");
    expect(loadedHtml).toContain("口");
    expect(loadedHtml).toContain("木");
    expect(onPackLoaded).toHaveBeenLastCalledWith(samplePack);

    await enqueuePackMutation("radicals-edrdg", "remove", async () => {
      mockedRadicalsPack = null;
    });

    renderElement();
    await flush();
    const removedHtml = renderToStaticMarkup(renderElement());
    expect(removedHtml).toContain("radical_lookup.missing_pack");
    expect(removedHtml).not.toContain("radical_lookup.groups");
    expect(onPackLoaded).toHaveBeenLastCalledWith(null);
  });
});
