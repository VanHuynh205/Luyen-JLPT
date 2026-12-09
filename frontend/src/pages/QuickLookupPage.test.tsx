import { isQuickLookupOverlayWindow } from "@/adapters/native/windowContext";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  QuickLookupPage,
  readQueryFromSearchStr,
  resolveNextLookupQuery,
} from "./QuickLookupPage";

const mocks = vi.hoisted(() => ({
  searchStr: "",
  isTauri: vi.fn(() => false),
  getCurrentWindow: vi.fn(() => ({ label: "main", hide: vi.fn() })),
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
  useRouterState: ({
    select,
  }: {
    select: (state: { location: { searchStr: string } }) => string;
  }) => select({ location: { searchStr: mocks.searchStr } }),
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: mocks.isTauri,
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: mocks.getCurrentWindow,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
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
    pack: {
      manifest: { level: "n4", version: "1.0.0" },
      vocabulary: [
        {
          id: "v-1",
          word: "図書館",
          reading: "としょかん",
          meaning: "thư viện",
          lesson: 26,
          section: "từ chính",
        },
        {
          id: "v-2",
          word: "食べる",
          reading: "たべる",
          meaning: "ăn",
          lesson: 26,
          section: "từ chính",
        },
      ],
      kanji: [
        {
          id: "k-1",
          kanji: "食",
          hanViet: "THỰC",
          meaning: "ăn",
          onyomi: ["ショク"],
          kunyomi: ["たべる"],
          lessons: "26",
        },
      ],
      compounds: [],
      grammar: [],
      reading: [
        {
          id: "r-1",
          title: "図書館",
          textJa: "図書館へ行きます。食べる。",
          translationVi: "Đi thư viện.",
          lesson: 26,
          questions: [],
        },
      ],
      exams: [],
      comparisons: [],
      conjugations: [],
      keigo: [],
      verbPairs: [],
    },
    status: "ready",
    retry: () => {},
  }),
}));

beforeEach(() => {
  mocks.searchStr = "";
  mocks.isTauri.mockReturnValue(false);
  mocks.getCurrentWindow.mockReturnValue({ label: "main", hide: vi.fn() });
});

describe("QuickLookupPage (SEC-E12-02 / SEC-E12-03)", () => {
  it("extracts and sanitizes repeated ?q= search updates without clobbering manual edits when route is unchanged", () => {
    const first = readQueryFromSearchStr("?q=%E5%9B%B3%E6%9B%B8%E9%A4%A8");
    expect(first).toBe("図書館");

    let query = resolveNextLookupQuery("", "", first);
    expect(query).toBe("図書館");

    // User manually edits input while route ?q= stays unchanged.
    query = "本";
    expect(resolveNextLookupQuery(query, first, first)).toBe("本");

    // Second deep link arrives with a new ?q= containing control characters.
    const second = readQueryFromSearchStr(
      "?q=%E9%A3%9F%E3%81%B9%E3%82%8B%00%07%20",
    );
    expect(second).toBe("食べる");
    query = resolveNextLookupQuery(query, first, second);
    expect(query).toBe("食べる");

    // Truncates oversized ?q= to 120 code points.
    const oversized = readQueryFromSearchStr(
      `?q=${encodeURIComponent("漢".repeat(150))}`,
    );
    expect([...oversized]).toHaveLength(120);
  });

  it("renders updated search results when route ?q= changes", () => {
    mocks.searchStr = "?q=%E5%9B%B3%E6%9B%B8%E9%A4%A8";
    const firstHtml = renderToStaticMarkup(<QuickLookupPage />);
    expect(firstHtml).toContain('value="図書館"');
    expect(firstHtml).toContain("thư viện");

    mocks.searchStr = "?q=%E9%A3%9F%E3%81%B9%E3%82%8B";
    const secondHtml = renderToStaticMarkup(<QuickLookupPage />);
    expect(secondHtml).toContain('value="食べる"');
    expect(secondHtml).toContain("ăn");
  });

  it("omits MinnaCrossLinks navigation links inside the isolated quick-lookup overlay window", () => {
    mocks.searchStr = "?q=%E9%A3%9F%E3%81%B9%E3%82%8B";

    mocks.isTauri.mockReturnValue(true);
    mocks.getCurrentWindow.mockReturnValue({ label: "main", hide: vi.fn() });
    expect(isQuickLookupOverlayWindow()).toBe(false);
    const mainHtml = renderToStaticMarkup(<QuickLookupPage />);
    expect(mainHtml).toContain('data-ocid="lookup.minna_cross_links"');
    expect(mainHtml).toContain('href="/tu-vung"');

    mocks.getCurrentWindow.mockReturnValue({
      label: "quick-lookup",
      hide: vi.fn(),
    });
    expect(isQuickLookupOverlayWindow()).toBe(true);
    const overlayHtml = renderToStaticMarkup(<QuickLookupPage />);
    expect(overlayHtml).not.toContain('data-ocid="lookup.minna_cross_links"');
    expect(overlayHtml).not.toContain('href="/tu-vung"');
  });

  it("isQuickLookupOverlayWindow returns false outside Tauri or if getCurrentWindow throws", () => {
    mocks.isTauri.mockReturnValue(false);
    expect(isQuickLookupOverlayWindow()).toBe(false);

    mocks.isTauri.mockReturnValue(true);
    mocks.getCurrentWindow.mockImplementation(() => {
      throw new Error("window unavailable");
    });
    expect(isQuickLookupOverlayWindow()).toBe(false);
  });

  it("renders Nguồn Wiktionary WITHOUT an external anchor in the isolated quick-lookup overlay window", () => {
    mocks.searchStr = "?q=%E6%8A%BD%E8%B1%A1";
    const extEntries = [
      {
        id: "dict-wikt-1",
        word: "抽象",
        reading: "ちゅうしょう",
        readingNorm: "ちゅうしょう",
        sensesVi: [
          {
            text: "trừu tượng",
            source: "wiktionary-vi" as const,
            license: "CC-BY-SA-4.0" as const,
            reviewed: true,
            attribution: {
              url: "https://vi.wiktionary.org/wiki/%E6%8A%BD%E8%B1%A1",
              revision: "rev-999",
              modified: true,
              shareAlike: true,
            },
          },
          {
            text: "khái niệm trừu tượng",
            source: "wiktionary-vi" as const,
            license: "CC-BY-SA-4.0" as const,
            reviewed: true,
            attribution: {
              url: "https://vi.wiktionary.org/w/index.php?title=%E6%8A%BD%E8%B1%A1&oldid=1000",
              revision: "rev-1000",
              modified: false,
              shareAlike: true,
            },
          },
        ],
      },
    ];

    mocks.isTauri.mockReturnValue(true);
    mocks.getCurrentWindow.mockReturnValue({ label: "main", hide: vi.fn() });
    const mainHtml = renderToStaticMarkup(
      <QuickLookupPage initialExtEntries={extEntries} />,
    );
    expect(mainHtml).toContain("Nguồn Wiktionary");
    expect(mainHtml).toContain(
      'href="https://vi.wiktionary.org/wiki/%E6%8A%BD%E8%B1%A1"',
    );
    expect(mainHtml).toContain("rev-999");
    expect(mainHtml).toContain("Đã chỉnh sửa");
    expect(mainHtml).toContain("rev-1000");
    expect(mainHtml).toContain("Nguyên bản");

    mocks.getCurrentWindow.mockReturnValue({
      label: "quick-lookup",
      hide: vi.fn(),
    });
    const overlayHtml = renderToStaticMarkup(
      <QuickLookupPage initialExtEntries={extEntries} />,
    );
    expect(overlayHtml).toContain("Nguồn Wiktionary");
    expect(overlayHtml).toContain("rev-999");
    expect(overlayHtml).toContain("Đã chỉnh sửa");
    expect(overlayHtml).toContain("rev-1000");
    expect(overlayHtml).toContain("Nguyên bản");
    expect(overlayHtml).toContain("CC-BY-SA-4.0 ShareAlike");
    expect(overlayHtml).not.toContain('href="https://vi.wiktionary.org');
  });
});
