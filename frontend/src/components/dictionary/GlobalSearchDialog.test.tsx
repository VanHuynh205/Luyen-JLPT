import { sharedExtensionCache } from "@/adapters/extensions/extensionCache";
import type { ContentPack } from "@/core/content/types";
import type { UnifiedSearchHit } from "@/core/dictionary/search";
import { setExamTimedLock } from "@/hooks/useExamTimedLock";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConjugationDrawer } from "./ConjugationDrawer";
import { DictSourceBadges, parseSafeWiktionaryUrl } from "./DictSourceBadges";
import {
  GlobalSearchDialog,
  GlobalSearchResults,
  isGlobalSearchShortcut,
} from "./GlobalSearchDialog";

const hookHarness = vi.hoisted(() => ({
  active: false,
  cursor: 0,
  states: [] as unknown[],
  refs: [] as Array<{ current: unknown }>,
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
    this.refs = [];
    this.memos = [];
    this.effects = [];
    this.storeUnsubs.clear();
  },
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const realState = actual.useState;
  const realRef = actual.useRef;
  const realMemo = actual.useMemo;
  const realDeferredValue = actual.useDeferredValue;
  const realEffect = actual.useEffect;
  const realSyncExternalStore = actual.useSyncExternalStore;
  return {
    ...actual,
    useDeferredValue: <T,>(value: T) =>
      hookHarness.active ? value : realDeferredValue(value),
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
    useRef: <T,>(initial: T) => {
      if (!hookHarness.active) return realRef(initial);
      const idx = hookHarness.cursor++;
      if (!hookHarness.refs[idx]) {
        hookHarness.refs[idx] = { current: initial };
      }
      return hookHarness.refs[idx] as { current: T };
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

const extensionMocks = vi.hoisted(() => ({
  pack: null as ContentPack | null,
  getMeta: vi.fn(async () => null),
  getEntryJson: vi.fn(async () => null),
}));

vi.mock("@/adapters/extensions", () => ({
  extensionPackStore: {
    getMeta: extensionMocks.getMeta,
    getEntryJson: extensionMocks.getEntryJson,
  },
  createDexieExtensionStore: () => ({
    getMeta: extensionMocks.getMeta,
    getEntryJson: extensionMocks.getEntryJson,
  }),
}));

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    className,
  }: {
    children: React.ReactNode;
    to: string;
    className?: string;
  }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
}));

vi.mock("@/hooks/useAudio", () => ({
  useAudio: () => ({
    state: { status: "idle" },
    play: vi.fn(),
    stop: vi.fn(),
  }),
}));

vi.mock("@/hooks/useContent", () => ({
  useContent: () => ({
    level: "n4",
    pack: extensionMocks.pack,
    status: "ready",
  }),
}));

describe("GlobalSearchDialog & ConjugationDrawer", () => {
  afterEach(() => {
    setExamTimedLock(false);
    extensionMocks.pack = null;
    extensionMocks.getMeta.mockClear();
    extensionMocks.getEntryJson.mockClear();
    sharedExtensionCache.clear();
    hookHarness.reset();
    vi.unstubAllGlobals();
  });

  it("triggers 0 extensionPackStore.getMeta / getEntryJson calls at boot when closed", async () => {
    vi.stubGlobal("window", {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    });
    extensionMocks.pack = {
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

    hookHarness.active = true;
    hookHarness.cursor = 0;
    GlobalSearchDialog();
    hookHarness.active = false;
    hookHarness.runEffects();

    await Promise.resolve();
    await Promise.resolve();

    expect(extensionMocks.getMeta).toHaveBeenCalledTimes(0);
    expect(extensionMocks.getEntryJson).toHaveBeenCalledTimes(0);
  });

  it("recognizes Ctrl+K and Cmd+K shortcuts and blocks them during timed exam lock", () => {
    expect(
      isGlobalSearchShortcut({ key: "k", ctrlKey: true, metaKey: false }),
    ).toBe(true);
    expect(
      isGlobalSearchShortcut({ key: "K", ctrlKey: false, metaKey: true }),
    ).toBe(true);
    expect(
      isGlobalSearchShortcut({ key: "k", ctrlKey: false, metaKey: false }),
    ).toBe(false);
    expect(
      isGlobalSearchShortcut({ key: "j", ctrlKey: true, metaKey: false }),
    ).toBe(false);

    setExamTimedLock(true);
    expect(
      isGlobalSearchShortcut({ key: "k", ctrlKey: true, metaKey: false }),
    ).toBe(false);
    expect(
      isGlobalSearchShortcut({ key: "K", ctrlKey: false, metaKey: true }),
    ).toBe(false);

    setExamTimedLock(false);
    expect(
      isGlobalSearchShortcut({ key: "k", ctrlKey: true, metaKey: false }),
    ).toBe(true);
  });

  it("renders SSR safely when pack is null", () => {
    const html = renderToStaticMarkup(<GlobalSearchDialog />);
    expect(typeof html).toBe("string");
  });

  it("renders search hits with speak button, pitch badge, and conjugation trigger for verbs", () => {
    const hits: UnifiedSearchHit[] = [
      {
        id: "vocab-taberu",
        source: "minna-vocab",
        primary: "食べる",
        reading: "たべる",
        meaning: "ăn",
        lesson: 26,
        pitch: [2],
        wordClass: "v2",
        rankScore: 1000,
        route: { to: "/tu-vung" },
      },
    ];
    const html = renderToStaticMarkup(
      <GlobalSearchResults
        hits={hits}
        query="taberu"
        onOpenConjugation={() => {}}
        onSelectHit={() => {}}
      />,
    );
    expect(html).toContain("食べる");
    expect(html).toContain("たべる");
    expect(html).toContain("ăn");
    expect(html).toContain("Bài 26");
    expect(html).toContain("Chia 13 thể");
    expect(html).toContain("Nghe phát âm");
    expect(html).toContain("[2]");
    const curriculumLink = html.match(/<a[^>]*>Mở trong giáo trình<\/a>/)?.[0];
    expect(curriculumLink).toBeTruthy();
    expect(curriculumLink).toContain("min-h-11");
    expect(curriculumLink).not.toContain("min-h-8");
  });

  it("renders ConjugationDrawer with 13 conjugated forms and link to /ngu-phap/cach-chia", () => {
    const html = renderToStaticMarkup(
      <ConjugationDrawer
        word="食べる"
        reading="たべる"
        wordClass="v2"
        onClose={() => {}}
      />,
    );
    expect(html).toContain("食べます");
    expect(html).toContain("食べない");
    expect(html).toContain("食べさせられる");
    expect(html).toContain("/ngu-phap/cach-chia");
  });

  it("validates Wiktionary URLs strictly via parseSafeWiktionaryUrl", () => {
    expect(
      parseSafeWiktionaryUrl(
        "https://vi.wiktionary.org/wiki/%E9%A3%9F%E3%81%B9%E3%82%8B",
      ),
    ).toBe("https://vi.wiktionary.org/wiki/%E9%A3%9F%E3%81%B9%E3%82%8B");
    expect(
      parseSafeWiktionaryUrl(
        "https://vi.wiktionary.org/w/index.php?title=test&oldid=12345",
      ),
    ).toBe("https://vi.wiktionary.org/w/index.php?title=test&oldid=12345");

    expect(parseSafeWiktionaryUrl("javascript:alert(1)")).toBeNull();
    expect(
      parseSafeWiktionaryUrl("http://vi.wiktionary.org/wiki/test"),
    ).toBeNull();
    expect(
      parseSafeWiktionaryUrl("https://en.wiktionary.org/wiki/test"),
    ).toBeNull();
    expect(
      parseSafeWiktionaryUrl("https://user:pass@vi.wiktionary.org/wiki/test"),
    ).toBeNull();
    expect(
      parseSafeWiktionaryUrl("https://vi.wiktionary.org:8443/wiki/test"),
    ).toBeNull();
    expect(
      parseSafeWiktionaryUrl("https://vi.wiktionary.org/api/rest_v1/page"),
    ).toBeNull();
    expect(
      parseSafeWiktionaryUrl("https://vi.wiktionary.org/wiki/"),
    ).toBeNull();
  });

  it("renders Tiếng Anh · JMdict badge on English-only dict-ext hit", () => {
    const hits: UnifiedSearchHit[] = [
      {
        id: "jmdict-en-1",
        source: "dict-ext",
        primary: "抽象",
        reading: "ちゅうしょう",
        meaning: "abstraction",
        meaningLang: "en",
        sensesEn: [
          {
            text: "abstraction",
            source: "jmdict-en",
            license: "CC-BY-SA-4.0",
            reviewed: true,
          },
        ],
        rankScore: 800,
      },
    ];
    const html = renderToStaticMarkup(
      <GlobalSearchResults
        hits={hits}
        query="抽象"
        onOpenConjugation={() => {}}
        onSelectHit={() => {}}
      />,
    );
    expect(html).toContain("Tiếng Anh · JMdict");
    expect(html).toContain("CC-BY-SA-4.0");
  });

  it("renders Nguồn Wiktionary safe link, revision, CC-BY-SA-4.0, TUFS badge, and max 2 TALPCo examples", () => {
    const hits: UnifiedSearchHit[] = [
      {
        id: "dict-rich-1",
        source: "dict-ext",
        primary: "図書館",
        reading: "としょかん",
        meaning: "thư viện",
        meaningLang: "vi",
        sensesVi: [
          {
            text: "thư viện",
            source: "tufs-vi",
            license: "CC-BY-4.0",
            reviewed: true,
          },
          {
            text: "nhà sách công cộng",
            source: "wiktionary-vi",
            license: "CC-BY-SA-4.0",
            reviewed: true,
            attribution: {
              url: "https://vi.wiktionary.org/wiki/%E5%9B%B3%E6%9B%B8%E9%A4%A8",
              revision: "rev-20261201",
              modified: true,
              shareAlike: true,
            },
          },
        ],
        examples: [
          {
            ja: "例1です。",
            vi: "Ví dụ 1.",
            source: "talpco",
            license: "CC-BY-4.0",
          },
          {
            ja: "例2です。",
            vi: "Ví dụ 2.",
            source: "talpco",
            license: "CC-BY-4.0",
          },
          {
            ja: "例3です。",
            vi: "Ví dụ 3.",
            source: "talpco",
            license: "CC-BY-4.0",
          },
          {
            ja: "例4です。",
            vi: "Ví dụ 4.",
            source: "talpco",
            license: "CC-BY-4.0",
          },
        ],
        rankScore: 820,
      },
    ];
    const html = renderToStaticMarkup(
      <GlobalSearchResults
        hits={hits}
        query="図書館"
        onOpenConjugation={() => {}}
        onSelectHit={() => {}}
      />,
    );
    expect(html).toContain("Nguồn Wiktionary");
    expect(html).toContain(
      'href="https://vi.wiktionary.org/wiki/%E5%9B%B3%E6%9B%B8%E9%A4%A8"',
    );
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain("rev-20261201");
    expect(html).toContain("CC-BY-SA-4.0 ShareAlike");
    expect(html).toContain("TUFS · CC-BY-4.0");
    expect(html).toContain("TALPCo · CC-BY-4.0");
    expect(html).toContain("例1です。");
    expect(html).toContain("例2です。");
    expect(html).not.toContain("例3です。");
    expect(html).not.toContain("例4です。");
  });

  it("rejects javascript: and non-wiktionary URLs without rendering an anchor tag", () => {
    const xssHit: UnifiedSearchHit = {
      id: "dict-xss",
      source: "dict-ext",
      primary: "危険",
      reading: "きけん",
      meaning: "nguy hiểm",
      meaningLang: "vi",
      sensesVi: [
        {
          text: "nguy hiểm",
          source: "wiktionary-vi",
          license: "CC-BY-SA-4.0",
          reviewed: true,
          attribution: {
            url: "javascript:alert(1)",
            revision: "rev-bad",
            modified: false,
            shareAlike: true,
          },
        },
      ],
      rankScore: 820,
    };
    const xssHtml = renderToStaticMarkup(<DictSourceBadges hit={xssHit} />);
    expect(xssHtml).toContain("Nguồn Wiktionary");
    expect(xssHtml).not.toContain("<a ");
    expect(xssHtml).not.toContain("javascript:");

    const evilHostHit: UnifiedSearchHit = {
      ...xssHit,
      sensesVi: [
        {
          text: "nguy hiểm",
          source: "wiktionary-vi",
          license: "CC-BY-SA-4.0",
          reviewed: true,
          attribution: {
            url: "https://evil.example.com/wiki/test",
            revision: "rev-bad-2",
            modified: false,
            shareAlike: true,
          },
        },
      ],
    };
    const evilHtml = renderToStaticMarkup(
      <DictSourceBadges hit={evilHostHit} />,
    );
    expect(evilHtml).toContain("Nguồn Wiktionary");
    expect(evilHtml).not.toContain("<a ");
    expect(evilHtml).not.toContain("evil.example.com");
  });

  it("renders all distinct Wiktionary attributions with revision and modified status, deduplicating duplicates and honoring disableExternalLinks", () => {
    const multiWiktHit: UnifiedSearchHit = {
      id: "dict-multi-wikt",
      source: "dict-ext",
      primary: "食べる",
      reading: "たべる",
      meaning: "ăn; dùng bữa",
      meaningLang: "vi",
      sensesVi: [
        {
          text: "ăn",
          source: "wiktionary-vi",
          license: "CC-BY-SA-4.0",
          reviewed: true,
          attribution: {
            url: "https://vi.wiktionary.org/wiki/%E9%A3%9F%E3%81%B9%E3%82%8B",
            revision: "rev-100",
            modified: true,
            shareAlike: true,
          },
        },
        // Duplicate of rev-100 should be deduplicated
        {
          text: "ăn uống",
          source: "wiktionary-vi",
          license: "CC-BY-SA-4.0",
          reviewed: true,
          attribution: {
            url: "https://vi.wiktionary.org/wiki/%E9%A3%9F%E3%81%B9%E3%82%8B",
            revision: "rev-100",
            modified: true,
            shareAlike: true,
          },
        },
        {
          text: "dùng bữa",
          source: "wiktionary-vi",
          license: "CC-BY-SA-4.0",
          reviewed: true,
          attribution: {
            url: "https://vi.wiktionary.org/w/index.php?title=%E9%A3%9F%E3%81%B9%E3%82%8B&oldid=200",
            revision: "rev-200",
            modified: false,
            shareAlike: true,
          },
        },
      ],
      rankScore: 820,
    };

    const html = renderToStaticMarkup(<DictSourceBadges hit={multiWiktHit} />);
    expect(html).toContain("rev-100");
    expect(html).toContain("Đã chỉnh sửa");
    expect(html).toContain("rev-200");
    expect(html).toContain("Nguyên bản");
    expect(html.match(/rev-100/g)).toHaveLength(1);
    expect(html.match(/CC-BY-SA-4\.0 ShareAlike/g)).toHaveLength(2);
    expect(html).toContain(
      'href="https://vi.wiktionary.org/wiki/%E9%A3%9F%E3%81%B9%E3%82%8B"',
    );
    expect(html).toContain(
      'href="https://vi.wiktionary.org/w/index.php?title=%E9%A3%9F%E3%81%B9%E3%82%8B&amp;oldid=200"',
    );

    const disabledHtml = renderToStaticMarkup(
      <DictSourceBadges hit={multiWiktHit} disableExternalLinks />,
    );
    expect(disabledHtml).toContain("rev-100");
    expect(disabledHtml).toContain("Đã chỉnh sửa");
    expect(disabledHtml).toContain("rev-200");
    expect(disabledHtml).toContain("Nguyên bản");
    expect(disabledHtml).not.toContain("<a ");
  });
});
