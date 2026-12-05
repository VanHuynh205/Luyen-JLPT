import type { UnifiedSearchHit } from "@/core/dictionary/search";
import { setExamTimedLock } from "@/hooks/useExamTimedLock";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConjugationDrawer } from "./ConjugationDrawer";
import {
  GlobalSearchDialog,
  GlobalSearchResults,
  isGlobalSearchShortcut,
} from "./GlobalSearchDialog";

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
    pack: null,
    status: "ready",
  }),
}));

describe("GlobalSearchDialog & ConjugationDrawer", () => {
  afterEach(() => {
    setExamTimedLock(false);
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
});
