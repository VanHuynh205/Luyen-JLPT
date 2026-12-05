import { miniPack } from "@/core/content/__fixtures__/mini-pack";
import type { NotebookItemRecord, NotebookRecord } from "@/core/notebook/types";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import NotebooksPage, { resolveNotebookKanjiEntries } from "./NotebooksPage";

const state = vi.hoisted(() => ({
  notebooks: [] as NotebookRecord[],
  items: [] as NotebookItemRecord[],
}));

vi.mock("@/hooks/useContent", () => ({
  useContent: () => ({
    level: miniPack.manifest.level,
    available: [miniPack.manifest.level],
    pack: miniPack,
    status: "ready" as const,
    retry: () => {},
    preferenceSync: { pending: false, synced: false },
  }),
  useReadyPack: () => miniPack,
}));

vi.mock("@/hooks/useNotebooks", () => ({
  mapNotebookItemToSrs: (item: NotebookItemRecord) => ({
    cardType: item.itemType === "kanji" ? "kanji" : "vocab",
    itemId: item.itemRefId || `nb:${item.id}`,
  }),
  useNotebookOwner: () => "guest",
  useNotebooks: () => ({ data: state.notebooks }),
  useNotebookItems: () => ({ data: state.items }),
  useSaveNotebook: () => ({ isPending: false, mutateAsync: vi.fn() }),
  useSoftDeleteNotebook: () => ({ isPending: false, mutateAsync: vi.fn() }),
  useUpsertNotebookItem: () => ({ isPending: false, mutateAsync: vi.fn() }),
  useSoftDeleteNotebookItem: () => ({ isPending: false, mutateAsync: vi.fn() }),
  useEnsureNotebookSrsCards: () => ({ isPending: false, mutateAsync: vi.fn() }),
}));

vi.mock("@/hooks/useSrs", () => ({
  useSrsCards: () => ({ data: [] }),
  useReviewSrsCard: () => ({ isPending: false, mutateAsync: vi.fn() }),
}));

function renderPage(): string {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <NotebooksPage />
    </QueryClientProvider>,
  );
}

describe("NotebooksPage Kanji writing sheet integration", () => {
  const sampleKanji = miniPack.kanji[0];

  beforeEach(() => {
    state.notebooks = [
      {
        id: "11111111-1111-4111-8111-111111111111",
        owner: "guest",
        title: "Kanji hay quên",
        description: "Ôn viết hàng ngày",
        deletedAt: null,
        updatedAt: "2026-11-27T00:00:00.000Z",
      },
    ];
    state.items = [
      {
        id: "22222222-2222-4222-8222-222222222222",
        owner: "guest",
        notebookId: "11111111-1111-4111-8111-111111111111",
        itemType: "kanji",
        itemRefId: sampleKanji.id,
        front: sampleKanji.kanji,
        reading: sampleKanji.onyomi.join("・"),
        hanViet: sampleKanji.hanViet,
        meaning: sampleKanji.meaning,
        note: "Bài 26",
        payload: {},
        deletedAt: null,
        updatedAt: "2026-11-27T00:00:00.000Z",
      },
      {
        id: "33333333-3333-4333-8333-333333333333",
        owner: "guest",
        notebookId: "11111111-1111-4111-8111-111111111111",
        itemType: "vocab",
        front: "図書館",
        reading: "としょかん",
        hanViet: "ĐỒ THƯ QUÁN",
        meaning: "thư viện",
        note: "",
        payload: {},
        deletedAt: null,
        updatedAt: "2026-11-27T00:00:00.000Z",
      },
    ];
  });

  it("resolves pack KanjiEntry and builds safe fallback for custom kanji items", () => {
    const customKanji: NotebookItemRecord = {
      id: "44444444-4444-4444-8444-444444444444",
      owner: "guest",
      notebookId: "11111111-1111-4111-8111-111111111111",
      itemType: "kanji",
      front: "龍",
      reading: "リュウ・たつ",
      hanViet: "LONG",
      meaning: "rồng",
      note: "",
      payload: {},
      deletedAt: null,
      updatedAt: "2026-11-27T00:00:00.000Z",
    };

    const entries = resolveNotebookKanjiEntries(
      [...state.items, customKanji],
      miniPack.kanji,
    );
    expect(entries).toHaveLength(2);
    expect(entries[0]?.kanji).toBe(sampleKanji.kanji);
    expect(entries[0]?.id).toBe(sampleKanji.id);
    expect(entries[1]?.kanji).toBe("龍");
    expect(entries[1]?.hanViet).toBe("LONG");
    expect(entries[1]?.onyomi).toEqual(["リュウ", "たつ"]);
  });

  it("renders print Kanji writing sheet button (min-h-11) with lang=ja items and no unsafe script", () => {
    const html = renderPage();
    expect(html).toContain('data-ocid="notebooks.print_kanji_sheet_button"');
    expect(html).toContain("In phiếu tập viết Kanji");
    expect(html).toContain("min-h-11");
    expect(html).toContain('lang="ja"');
    expect(html).toContain(sampleKanji.kanji);
    expect(html).not.toContain("<script");
  });

  it("hides print Kanji writing sheet button when notebook has no kanji items", () => {
    state.items = state.items.filter((item) => item.itemType !== "kanji");
    const html = renderPage();
    expect(html).not.toContain(
      'data-ocid="notebooks.print_kanji_sheet_button"',
    );
  });
});
