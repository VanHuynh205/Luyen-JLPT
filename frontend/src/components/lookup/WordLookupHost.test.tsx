import "fake-indexeddb/auto";
import { db } from "@/adapters/local-store/db";
import { srsStore } from "@/adapters/local-store/srs";
import { ExamQuestionCard } from "@/components/exam/ExamQuestionCard";
import { buildClozeDedupeKey } from "@/core/cloze/extract";
import { miniPack } from "@/core/content/__fixtures__/mini-pack";
import type { UnifiedSearchHit } from "@/core/dictionary/search";
import type { ExamQuestion } from "@/core/exam/types";
import type { NotebookItemRecord } from "@/core/notebook/types";
import { validateNotebookItemRecord } from "@/core/notebook/validate";
import { validateSrsCard } from "@/core/srs/validate";
import { mapNotebookItemToSrs } from "@/hooks/useNotebooks";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InteractiveJaText } from "./InteractiveJaText";
import {
  WordLookupHost,
  buildClozeNotebookItemId,
  buildClozeNotebookItemInput,
  buildLookupNotebookItemInput,
  deriveHanViet,
  saveLookupToNotebook,
  selectPrimaryLookupHit,
} from "./WordLookupHost";

const lookupMocks = vi.hoisted(() => ({
  overrideHits: null as UnifiedSearchHit[] | null,
  lastPreferredReading: undefined as string | undefined,
}));

vi.mock("@/hooks/useGlobalSearch", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/useGlobalSearch")>();
  return {
    ...actual,
    useGlobalSearch: (
      query: string,
      limit?: number,
      preferredReading?: string,
    ) => {
      lookupMocks.lastPreferredReading = preferredReading;
      const result = actual.useGlobalSearch(query, limit, preferredReading);
      if (lookupMocks.overrideHits !== null) {
        return { hits: lookupMocks.overrideHits, hasExtDict: true };
      }
      return result;
    },
  };
});

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    ...rest
  }: {
    children: ReactNode;
    to: string;
    [key: string]: unknown;
  }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("@/adapters/auth/session", () => ({
  useAuth: () => ({ session: null }),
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

const SAMPLE_QUESTION: ExamQuestion = {
  id: "q-review-focus-2",
  number: 1,
  prompt: "図書館で日本語を勉強します。",
  promptRuby:
    "{図書館|としょかん}で{日本語|にほんご}を{勉強|べんきょう}します。",
  choices: ["いきます", "みます", "します", "きます"],
  answerIndex: 2,
  answerSource: "official_key",
  translation: "Tôi học tiếng Nhật ở thư viện.",
  explanation: "勉強します nghĩa là học tập.",
  script: "図書館で勉強しました。",
  scriptRuby: "{図書館|としょかん}で{勉強|べんきょう}しました。",
  scriptTranslation: "Tôi đã học ở thư viện.",
};

function renderWithQuery(node: ReactNode): string {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>{node}</QueryClientProvider>,
  );
}

describe("Review Focus #2: Timed Exam Lock & InteractiveJaText", () => {
  it("renders zero lookup tokens in ExamQuestionCard while locked={false} (in_progress)", () => {
    const html = renderWithQuery(
      <ExamQuestionCard
        question={SAMPLE_QUESTION}
        selected={undefined}
        locked={false}
        onSelect={() => {}}
        onLookupWord={() => {}}
      />,
    );

    expect(html).not.toContain("data-lookup-token");
    expect(html).not.toContain('data-ocid="word_lookup.host"');
  });

  it("renders clickable lookup tokens in ExamQuestionCard when locked={true} (submitted/review)", () => {
    const html = renderWithQuery(
      <ExamQuestionCard
        question={SAMPLE_QUESTION}
        selected={2}
        locked={true}
        onSelect={() => {}}
        onLookupWord={() => {}}
      />,
    );

    expect(html).toContain('data-lookup-token="図書館"');
    expect(html).toContain('data-lookup-token="勉強"');
    expect(html).toContain("<ruby>");
    expect(html).toContain("<rt>としょかん</rt>");
  });

  it("disables lookup tokens in InteractiveJaText when enabled={false}", () => {
    const html = renderWithQuery(
      <InteractiveJaText
        text="{図書館|としょかん}へ行きます。"
        enabled={false}
        sourceLabel="Test"
        onSelectWord={() => {}}
      />,
    );

    expect(html).not.toContain("data-lookup-token");
    expect(html).toContain("<rt>としょかん</rt>");
  });
});

describe("WordLookupHost", () => {
  afterEach(() => {
    lookupMocks.overrideHits = null;
    lookupMocks.lastPreferredReading = undefined;
  });

  it("renders Japanese, reading, Han-Viet, meaning, SpeakButton, Save, Cloze (min-h-11) on desktop", () => {
    const firstKanji = miniPack.kanji[0];
    const html = renderWithQuery(
      <WordLookupHost
        selection={{
          surface: firstKanji.kanji,
          reading: firstKanji.onyomi[0],
          sentenceJa: `${firstKanji.kanji}を勉強します。`,
          offsetHint: 0,
          sourceLabel: "Bài đọc 01",
        }}
        onClose={() => {}}
        forceMobile={false}
      />,
    );

    expect(html).toContain('data-ocid="word_lookup.host"');
    expect(html).toContain('data-layout="popover"');
    expect(html).toContain('lang="ja"');
    expect(html).toContain(firstKanji.kanji);
    expect(html).toContain(firstKanji.hanViet);
    expect(html).toContain(firstKanji.meaning);
    expect(html).toContain('data-ocid="word_lookup.speak_button"');
    expect(html).toContain('data-ocid="word_lookup.save_notebook_button"');
    expect(html).toContain('data-ocid="word_lookup.create_cloze_button"');
    expect(html).toContain("Lưu sổ tay");
    expect(html).toContain("Tạo thẻ Cloze");
    expect(html).toContain("min-h-11");
    expect(html).not.toContain("<script");
  });

  it("renders mobile Bottom Sheet with max-h-[45dvh] on narrow viewport (< 768px)", () => {
    const firstVocab = miniPack.vocabulary[0];
    const html = renderWithQuery(
      <WordLookupHost
        selection={{
          surface: firstVocab.word,
          reading: firstVocab.reading,
          sentenceJa: `${firstVocab.word}を使います。`,
          offsetHint: 0,
          sourceLabel: "N4 Đề 01 · Câu 1",
        }}
        onClose={() => {}}
        forceMobile={true}
      />,
    );

    expect(html).toContain('data-ocid="word_lookup.host"');
    expect(html).toContain('data-layout="sheet"');
    expect(html).toContain("max-h-[45dvh]");
    expect(html).toContain("min-h-11");
  });

  it("returns empty markup when selection is null", () => {
    const html = renderWithQuery(
      <WordLookupHost selection={null} onClose={() => {}} />,
    );
    expect(html).toBe("");
  });

  it("scopes deterministic Cloze itemId per notebookId to avoid cross-user PK collisions and re-mine conflicts", () => {
    const dedupeKey = buildClozeDedupeKey(
      "図書館で日本語を勉強します。",
      "勉強",
    );
    const nbA = "11111111-1111-4111-8111-111111111111";
    const nbB = "22222222-2222-4222-8222-222222222222";
    const uuidV4Re =
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

    const idA1 = buildClozeNotebookItemId(nbA, dedupeKey);
    const idA2 = buildClozeNotebookItemId(nbA, dedupeKey);
    const idB = buildClozeNotebookItemId(nbB, dedupeKey);

    expect(idA1).toMatch(uuidV4Re);
    expect(idB).toMatch(uuidV4Re);
    expect(idA1).toBe(idA2);
    expect(idA1).not.toBe(idB);
  });

  it("propagates meaningLang='en' and never stores English-only JMdict meaning in payload.meaningVi", () => {
    const selection = {
      surface: "抽象",
      reading: "ちゅうしょう",
      sentenceJa: "抽象的な話です。",
      offsetHint: 0,
      sourceLabel: "Tự đọc",
    };
    const englishHit = {
      id: "jmdict-en-1",
      source: "dict-ext" as const,
      primary: "抽象",
      reading: "ちゅうしょう",
      meaning: "abstraction",
      meaningLang: "en" as const,
      sensesEn: [
        {
          text: "abstraction",
          source: "jmdict-en" as const,
          license: "CC-BY-SA-4.0" as const,
          reviewed: true,
        },
      ],
      rankScore: 800,
    };

    const lookupItem = buildLookupNotebookItemInput({
      notebookId: "11111111-1111-4111-8111-111111111111",
      selection,
      primaryHit: englishHit,
      primary: "抽象",
      reading: "ちゅうしょう",
    });
    expect(lookupItem.meaning).toBe("[EN] abstraction");
    expect(lookupItem.payload.meaningLang).toBe("en");
    expect(lookupItem.payload.meaningEn).toBe("abstraction");
    expect("meaningVi" in lookupItem.payload).toBe(false);

    const { item: clozeItem } = buildClozeNotebookItemInput({
      notebookId: "11111111-1111-4111-8111-111111111111",
      selection,
      primaryHit: englishHit,
      reading: "ちゅうしょう",
    });
    expect(clozeItem.meaning).toBe("抽象: [EN] abstraction");
    expect(clozeItem.payload.meaningLang).toBe("en");
    expect(clozeItem.payload.meaningEn).toBe("abstraction");
    expect(clozeItem.payload.meaningVi).toBe("");
  });

  it("prefers exact normalized (primary, reading) match over higher-ranked homograph for display, notebook, and cloze", () => {
    const namaHit: UnifiedSearchHit = {
      id: "dict-sei-nama",
      source: "dict-ext",
      primary: "生",
      reading: "なま",
      meaning: "sống, tươi",
      meaningLang: "vi",
      sensesVi: [
        {
          text: "sống, tươi",
          source: "tufs-vi",
          license: "CC-BY-4.0",
          reviewed: true,
        },
      ],
      rankScore: 820,
    };
    const seiHit: UnifiedSearchHit = {
      id: "dict-sei-life",
      source: "dict-ext",
      primary: "生",
      reading: "せい",
      meaning: "life",
      meaningLang: "en",
      sensesEn: [
        {
          text: "life",
          source: "jmdict-en",
          license: "CC-BY-SA-4.0",
          reviewed: true,
        },
      ],
      rankScore: 800,
    };
    const selection = {
      surface: "生",
      reading: "せい",
      sentenceJa: "生の意味を考える。",
      offsetHint: 0,
      sourceLabel: "Tự đọc",
    };

    // Even when 生／なま ranks first, selecting 生／せい must pick 生／せい.
    const chosen = selectPrimaryLookupHit([namaHit, seiHit], selection);
    expect(chosen?.id).toBe("dict-sei-life");

    // Also matches when selection reading is Katakana (セイ -> せい).
    expect(
      selectPrimaryLookupHit([namaHit, seiHit], {
        ...selection,
        reading: "セイ",
      })?.id,
    ).toBe("dict-sei-life");

    // Rendered WordLookupHost passes selection.reading to useGlobalSearch and displays 生／せい, NOT 生／なま.
    lookupMocks.overrideHits = [namaHit, seiHit];
    const html = renderWithQuery(
      <WordLookupHost selection={selection} onClose={() => {}} />,
    );
    expect(lookupMocks.lastPreferredReading).toBe("せい");
    expect(html).toContain("せい");
    expect(html).toContain("life");
    expect(html).toContain("Tiếng Anh · JMdict");
    expect(html).not.toContain("sống, tươi");

    // Saved notebook outputs for 生／なま and 生／せい have distinct deterministic IDs.
    const lookupNama = buildLookupNotebookItemInput({
      notebookId: "11111111-1111-4111-8111-111111111111",
      selection: { ...selection, reading: "なま" },
      primaryHit: namaHit,
      primary: namaHit.primary,
      reading: namaHit.reading ?? "なま",
    });
    const lookupSei = buildLookupNotebookItemInput({
      notebookId: "11111111-1111-4111-8111-111111111111",
      selection,
      primaryHit: chosen,
      primary: chosen?.primary ?? selection.surface,
      reading: chosen?.reading ?? selection.reading,
    });
    expect(lookupNama.id).not.toBe(lookupSei.id);
    expect(lookupSei.reading).toBe("せい");
    expect(lookupSei.meaning).toBe("[EN] life");
    expect(lookupSei.payload.meaningLang).toBe("en");
    expect(lookupSei.payload.meaningEn).toBe("life");

    const { item: clozeItem } = buildClozeNotebookItemInput({
      notebookId: "11111111-1111-4111-8111-111111111111",
      selection,
      primaryHit: chosen,
      reading: chosen?.reading ?? selection.reading,
    });
    expect(clozeItem.reading).toBe("せい");
    expect(clozeItem.meaning).toBe("生: [EN] life");
    expect(clozeItem.payload.meaningLang).toBe("en");
    expect(clozeItem.payload.meaningEn).toBe("life");
    expect(clozeItem.payload.meaningVi).toBe("");
  });

  it("reuses legacy UUID in-place when re-saving a matching reading, while giving a second homograph a distinct ID", async () => {
    const notebookId = "11111111-1111-4111-8111-111111111111";
    const { buildDeterministicUuidV4 } = await import("@/core/cloze/extract");
    const legacyNamaId = buildDeterministicUuidV4(
      `lookup|${notebookId}|vocab|生`,
    );

    const items = new Map<
      string,
      {
        id: string;
        notebookId: string;
        reading?: string;
        meaning: string;
        front: string;
      }
    >([
      [
        legacyNamaId,
        {
          id: legacyNamaId,
          notebookId,
          reading: "なま",
          meaning: "tươi (cũ)",
          front: "生",
        },
      ],
    ]);

    const fakeStore = {
      listNotebooks: async () => [{ id: notebookId, title: "Từ đã tra" }],
      saveNotebook: async () => ({ id: notebookId }),
      listItems: async () => Array.from(items.values()),
      upsertItem: async (
        _owner: string,
        item: {
          id: string;
          notebookId: string;
          reading?: string;
          meaning: string;
          front: string;
        },
      ) => {
        items.set(item.id, item);
      },
    };

    const namaHit: UnifiedSearchHit = {
      id: "dict-sei-nama",
      source: "minna-vocab",
      primary: "生",
      reading: "なま",
      meaning: "sống, tươi",
      meaningLang: "vi",
      rankScore: 1000,
    };
    const seiHit: UnifiedSearchHit = {
      id: "dict-sei-life",
      source: "dict-ext",
      primary: "生",
      reading: "せい",
      meaning: "life",
      meaningLang: "en",
      rankScore: 800,
    };

    // (a) Re-saving 生／なま reuses the legacy UUID and updates in-place (still 1 item).
    await saveLookupToNotebook({
      owner: "guest",
      selection: {
        surface: "生",
        reading: "なま",
        sentenceJa: "生魚を食べます。",
        offsetHint: 0,
        sourceLabel: "Tự đọc",
      },
      primaryHit: namaHit,
      primary: "生",
      reading: "なま",
      store: fakeStore,
    });
    expect(items.size).toBe(1);
    expect(items.get(legacyNamaId)?.meaning).toBe("sống, tươi");

    // (b) Saving homograph 生／せい creates a second distinct item (2 items total).
    await saveLookupToNotebook({
      owner: "guest",
      selection: {
        surface: "生",
        reading: "せい",
        sentenceJa: "生の意味を考える。",
        offsetHint: 0,
        sourceLabel: "Tự đọc",
      },
      primaryHit: seiHit,
      primary: "生",
      reading: "せい",
      store: fakeStore,
    });
    expect(items.size).toBe(2);
    const allIds = Array.from(items.keys());
    expect(allIds).toContain(legacyNamaId);
    const seiItem = Array.from(items.values()).find(
      (i) => i.reading === "せい",
    );
    expect(seiItem).toBeDefined();
    expect(seiItem?.id).not.toBe(legacyNamaId);
    expect(seiItem?.meaning).toBe("[EN] life");
  });

  it("preserves legacy item with different itemRefId when saving a distinct entry sharing spelling+reading", async () => {
    const notebookId = "11111111-1111-4111-8111-111111111111";
    const { buildDeterministicUuidV4 } = await import("@/core/cloze/extract");
    const legacyId = buildDeterministicUuidV4(`lookup|${notebookId}|vocab|橋`);

    const items = new Map<
      string,
      {
        id: string;
        notebookId: string;
        itemRefId?: string;
        reading?: string;
        meaning: string;
        front: string;
        payload?: Record<string, unknown>;
      }
    >([
      [
        legacyId,
        {
          id: legacyId,
          notebookId,
          itemRefId: "jm-A",
          reading: "はし",
          meaning: "cây cầu",
          front: "橋",
          payload: { hitSource: "dict-ext" },
        },
      ],
    ]);

    const fakeStore = {
      listNotebooks: async () => [{ id: notebookId, title: "Từ đã tra" }],
      saveNotebook: async () => ({ id: notebookId }),
      listItems: async () => Array.from(items.values()),
      upsertItem: async (
        _owner: string,
        item: {
          id: string;
          notebookId: string;
          itemRefId?: string;
          reading?: string;
          meaning: string;
          front: string;
        },
      ) => {
        items.set(item.id, item);
      },
    };

    const hitA: UnifiedSearchHit = {
      id: "jm-A",
      source: "dict-ext",
      primary: "橋",
      reading: "はし",
      meaning: "cây cầu",
      meaningLang: "vi",
      rankScore: 820,
    };
    const hitB: UnifiedSearchHit = {
      id: "jm-B",
      source: "dict-ext",
      primary: "橋",
      reading: "はし",
      meaning: "bridge (sense B)",
      meaningLang: "en",
      rankScore: 800,
    };
    const selection = {
      surface: "橋",
      reading: "はし",
      sentenceJa: "橋を渡ります。",
      offsetHint: 0,
      sourceLabel: "Tự đọc",
    };

    // Re-saving jm-A updates the legacy item in-place (still 1 item).
    await saveLookupToNotebook({
      owner: "guest",
      selection,
      primaryHit: hitA,
      primary: "橋",
      reading: "はし",
      store: fakeStore,
    });
    expect(items.size).toBe(1);
    expect(items.get(legacyId)?.meaning).toBe("cây cầu");
    expect(items.get(legacyId)?.itemRefId).toBe("jm-A");

    // Saving jm-B with same spelling+reading preserves jm-A untouched and creates a distinct 2nd item.
    await saveLookupToNotebook({
      owner: "guest",
      selection,
      primaryHit: hitB,
      primary: "橋",
      reading: "はし",
      store: fakeStore,
    });
    expect(items.size).toBe(2);
    expect(items.get(legacyId)?.meaning).toBe("cây cầu");
    expect(items.get(legacyId)?.itemRefId).toBe("jm-A");
    const savedB = Array.from(items.values()).find(
      (i) => i.itemRefId === "jm-B",
    );
    expect(savedB).toBeDefined();
    expect(savedB?.id).not.toBe(legacyId);
    expect(savedB?.meaning).toBe("[EN] bridge (sense B)");
  });

  it("does not overwrite a legacy item with itemRefId when saving without a search hit (primaryHit=null)", async () => {
    const notebookId = "11111111-1111-4111-8111-111111111111";
    const { buildDeterministicUuidV4 } = await import("@/core/cloze/extract");
    const legacyId = buildDeterministicUuidV4(`lookup|${notebookId}|vocab|紙`);

    const items = new Map<
      string,
      {
        id: string;
        notebookId: string;
        itemRefId?: string;
        reading?: string;
        meaning: string;
        front: string;
      }
    >([
      [
        legacyId,
        {
          id: legacyId,
          notebookId,
          itemRefId: "jm-A",
          reading: "かみ",
          meaning: "giấy",
          front: "紙",
        },
      ],
    ]);

    const fakeStore = {
      listNotebooks: async () => [{ id: notebookId, title: "Từ đã tra" }],
      saveNotebook: async () => ({ id: notebookId }),
      listItems: async () => Array.from(items.values()),
      upsertItem: async (
        _owner: string,
        item: {
          id: string;
          notebookId: string;
          itemRefId?: string;
          reading?: string;
          meaning: string;
          front: string;
        },
      ) => {
        items.set(item.id, item);
      },
    };

    await saveLookupToNotebook({
      owner: "guest",
      selection: {
        surface: "紙",
        reading: "かみ",
        sentenceJa: "紙に書きます。",
        offsetHint: 0,
        sourceLabel: "Tự đọc",
      },
      primaryHit: null,
      primary: "紙",
      reading: "かみ",
      store: fakeStore,
    });

    expect(items.size).toBe(2);
    expect(items.get(legacyId)?.itemRefId).toBe("jm-A");
    expect(items.get(legacyId)?.meaning).toBe("giấy");
  });

  it("namespaces hit-ID keys vs fallback-reading keys so a hit whose id equals the reading never collides with primaryHit=null", async () => {
    const notebookId = "11111111-1111-4111-8111-111111111111";
    const items = new Map<
      string,
      {
        id: string;
        notebookId: string;
        itemRefId?: string;
        reading?: string;
        meaning: string;
        front: string;
      }
    >();

    const fakeStore = {
      listNotebooks: async () => [{ id: notebookId, title: "Từ đã tra" }],
      saveNotebook: async () => ({ id: notebookId }),
      listItems: async () => Array.from(items.values()),
      upsertItem: async (
        _owner: string,
        item: {
          id: string;
          notebookId: string;
          itemRefId?: string;
          reading?: string;
          meaning: string;
          front: string;
        },
      ) => {
        items.set(item.id, item);
      },
    };

    const selection = {
      surface: "紙",
      reading: "かみ",
      sentenceJa: "紙に書きます。",
      offsetHint: 0,
      sourceLabel: "Tự đọc",
    };

    const linked = await saveLookupToNotebook({
      owner: "guest",
      selection,
      primaryHit: {
        id: "かみ",
        source: "dict-ext",
        primary: "紙",
        reading: "かみ",
        meaning: "giấy",
        meaningLang: "vi",
        rankScore: 820,
      },
      primary: "紙",
      reading: "かみ",
      store: fakeStore,
    });

    await saveLookupToNotebook({
      owner: "guest",
      selection,
      primaryHit: null,
      primary: "紙",
      reading: "かみ",
      store: fakeStore,
    });

    expect(items.size).toBe(2);
    expect(items.get(linked.id)?.itemRefId).toBe("かみ");
    expect(items.get(linked.id)?.meaning).toBe("giấy");
  });

  it("includes primaryHit.source in notebook UUID seed so minna-vocab and dict-ext hits with identical id never collide", async () => {
    const notebookId = "11111111-1111-4111-8111-111111111111";
    const items = new Map<
      string,
      {
        id: string;
        notebookId: string;
        itemRefId?: string;
        reading?: string;
        meaning: string;
        front: string;
      }
    >();

    const fakeStore = {
      listNotebooks: async () => [{ id: notebookId, title: "Từ đã tra" }],
      saveNotebook: async () => ({ id: notebookId }),
      listItems: async () => Array.from(items.values()),
      upsertItem: async (
        _owner: string,
        item: {
          id: string;
          notebookId: string;
          itemRefId?: string;
          reading?: string;
          meaning: string;
          front: string;
        },
      ) => {
        items.set(item.id, item);
      },
    };

    const minnaSaved = await saveLookupToNotebook({
      owner: "guest",
      selection: {
        surface: "生",
        reading: "なま",
        sentenceJa: "生魚を食べます。",
        offsetHint: 0,
        sourceLabel: "Bài 26",
      },
      primaryHit: {
        id: "vocab-1",
        source: "minna-vocab",
        primary: "生",
        reading: "なま",
        meaning: "sống, tươi",
        meaningLang: "vi",
        rankScore: 1000,
      },
      primary: "生",
      reading: "なま",
      store: fakeStore,
    });

    const dictExtSaved = await saveLookupToNotebook({
      owner: "guest",
      selection: {
        surface: "生",
        reading: "せい",
        sentenceJa: "生の意味を考える。",
        offsetHint: 0,
        sourceLabel: "Tự đọc",
      },
      primaryHit: {
        id: "vocab-1",
        source: "dict-ext",
        primary: "生",
        reading: "せい",
        meaning: "life",
        meaningLang: "en",
        rankScore: 800,
      },
      primary: "生",
      reading: "せい",
      store: fakeStore,
    });

    expect(minnaSaved.id).not.toBe(dictExtSaved.id);
    expect(items.size).toBe(2);
    expect(items.get(minnaSaved.id)?.reading).toBe("なま");
    expect(items.get(minnaSaved.id)?.meaning).toBe("sống, tươi");
    expect(items.get(dictExtSaved.id)?.reading).toBe("せい");
    expect(items.get(dictExtSaved.id)?.meaning).toBe("[EN] life");
  });

  it("prevents cross-source overwrite from a legacy row and maps minna-vocab vs dict-ext to distinct FSRS itemIds", async () => {
    const notebookId = "11111111-1111-4111-8111-111111111111";
    const { buildDeterministicUuidV4 } = await import("@/core/cloze/extract");
    const legacyId = buildDeterministicUuidV4(`lookup|${notebookId}|vocab|橋`);

    const items = new Map<
      string,
      {
        id: string;
        notebookId: string;
        itemType: "vocab" | "kanji" | "compound" | "grammar";
        itemRefId?: string;
        reading?: string;
        hanViet?: string;
        meaning: string;
        front: string;
        note: string;
        payload: Record<string, unknown>;
      }
    >([
      [
        legacyId,
        {
          id: legacyId,
          notebookId,
          itemType: "vocab",
          itemRefId: "vocab-1",
          reading: "はし",
          meaning: "cây cầu (cũ)",
          front: "橋",
          note: "Bài 26",
          payload: { sourceLabel: "Bài 26", hitSource: "minna-vocab" },
        },
      ],
    ]);

    const fakeStore = {
      listNotebooks: async () => [{ id: notebookId, title: "Từ đã tra" }],
      saveNotebook: async () => ({ id: notebookId }),
      listItems: async () => Array.from(items.values()),
      upsertItem: async (
        _owner: string,
        item: {
          id: string;
          notebookId: string;
          itemType: "vocab" | "kanji" | "compound" | "grammar";
          itemRefId?: string;
          reading?: string;
          hanViet?: string;
          meaning: string;
          front: string;
          note: string;
          payload: Record<string, unknown>;
        },
      ) => {
        items.set(item.id, item);
      },
    };

    const selection = {
      surface: "橋",
      reading: "はし",
      sentenceJa: "橋を渡ります。",
      offsetHint: 0,
      sourceLabel: "Bài 26",
    };

    // 1. Re-saving minna-vocab ("vocab-1") updates legacy row in-place and records hitSource: "minna-vocab".
    const minnaSaved = await saveLookupToNotebook({
      owner: "guest",
      selection,
      primaryHit: {
        id: "vocab-1",
        source: "minna-vocab",
        primary: "橋",
        reading: "はし",
        meaning: "cây cầu",
        meaningLang: "vi",
        rankScore: 1000,
      },
      primary: "橋",
      reading: "はし",
      store: fakeStore,
    });
    expect(minnaSaved.id).toBe(legacyId);
    expect(items.size).toBe(1);
    expect(items.get(legacyId)?.meaning).toBe("cây cầu");

    // 2. Saving dict-ext ("vocab-1") with identical spelling & reading does NOT overwrite legacy minna-vocab row.
    const dictExtSaved = await saveLookupToNotebook({
      owner: "guest",
      selection,
      primaryHit: {
        id: "vocab-1",
        source: "dict-ext",
        primary: "橋",
        reading: "はし",
        meaning: "bridge",
        meaningLang: "en",
        rankScore: 800,
      },
      primary: "橋",
      reading: "はし",
      store: fakeStore,
    });
    expect(items.size).toBe(2);
    expect(dictExtSaved.id).not.toBe(legacyId);
    expect(items.get(legacyId)?.meaning).toBe("cây cầu");
    expect(items.get(dictExtSaved.id)?.meaning).toBe("[EN] bridge");

    // 3. mapNotebookItemToSrs maps minna-vocab to "vocab-1" and dict-ext to "dict-ext:vocab-1".
    const toRecord = (saved: typeof minnaSaved): NotebookItemRecord => ({
      ...saved,
      owner: "guest",
      updatedAt: "2026-12-08T00:00:00.000Z",
    });
    expect(mapNotebookItemToSrs(toRecord(minnaSaved))).toEqual({
      cardType: "vocab",
      itemId: "vocab-1",
    });
    expect(mapNotebookItemToSrs(toRecord(dictExtSaved))).toEqual({
      cardType: "vocab",
      itemId: "dict-ext:r:vocab-1",
    });
  });

  it("protects ambiguous un-sourced vocab legacy rows with itemRefId from BOTH dict-ext and minna-vocab", async () => {
    const notebookId = "11111111-1111-4111-8111-111111111111";
    const { buildDeterministicUuidV4 } = await import("@/core/cloze/extract");
    const legacyId = buildDeterministicUuidV4(`lookup|${notebookId}|vocab|生`);

    const items = new Map<
      string,
      {
        id: string;
        notebookId: string;
        itemType: "vocab" | "kanji" | "compound" | "grammar";
        itemRefId?: string;
        reading?: string;
        hanViet?: string;
        meaning: string;
        front: string;
        note: string;
        payload: Record<string, unknown>;
      }
    >([
      [
        legacyId,
        {
          id: legacyId,
          notebookId,
          itemType: "vocab",
          itemRefId: "vocab-1",
          reading: "なま",
          meaning: "nghĩa từ điển",
          front: "生",
          note: "Tự đọc",
          payload: { sourceLabel: "Tự đọc" },
        },
      ],
    ]);

    const fakeStore = {
      listNotebooks: async () => [{ id: notebookId, title: "Từ đã tra" }],
      saveNotebook: async () => ({ id: notebookId }),
      listItems: async () => Array.from(items.values()),
      upsertItem: async (
        _owner: string,
        item: {
          id: string;
          notebookId: string;
          itemType: "vocab" | "kanji" | "compound" | "grammar";
          itemRefId?: string;
          reading?: string;
          hanViet?: string;
          meaning: string;
          front: string;
          note: string;
          payload: Record<string, unknown>;
        },
      ) => {
        items.set(item.id, item);
      },
    };

    const selection = {
      surface: "生",
      reading: "なま",
      sentenceJa: "生で食べます。",
      offsetHint: 0,
      sourceLabel: "Tự đọc",
    };

    // 1. Saving dict-ext ("vocab-1") does NOT overwrite the un-sourced legacy vocab row.
    const dictExtSaved = await saveLookupToNotebook({
      owner: "guest",
      selection,
      primaryHit: {
        id: "vocab-1",
        source: "dict-ext",
        primary: "生",
        reading: "なま",
        meaning: "nghĩa từ điển",
        meaningLang: "vi",
        rankScore: 820,
      },
      primary: "生",
      reading: "なま",
      store: fakeStore,
    });

    expect(items.size).toBe(2);
    expect(dictExtSaved.id).not.toBe(legacyId);
    expect(items.get(legacyId)?.meaning).toBe("nghĩa từ điển");
    expect(
      mapNotebookItemToSrs({
        ...dictExtSaved,
        owner: "guest",
        updatedAt: "2026-12-08T00:00:00.000Z",
      }),
    ).toEqual({ cardType: "vocab", itemId: "dict-ext:r:vocab-1" });

    // 2. Saving minna-vocab ("vocab-1", "nghĩa Minna") ALSO does NOT overwrite the un-sourced legacy vocab row.
    const minnaSaved = await saveLookupToNotebook({
      owner: "guest",
      selection,
      primaryHit: {
        id: "vocab-1",
        source: "minna-vocab",
        primary: "生",
        reading: "なま",
        meaning: "nghĩa Minna",
        meaningLang: "vi",
        rankScore: 1000,
      },
      primary: "生",
      reading: "なま",
      store: fakeStore,
    });
    expect(minnaSaved.id).not.toBe(legacyId);
    expect(minnaSaved.id).not.toBe(dictExtSaved.id);
    expect(items.size).toBe(3);
    expect(items.get(legacyId)?.meaning).toBe("nghĩa từ điển");

    const legacySrs = mapNotebookItemToSrs({
      ...items.get(legacyId)!,
      owner: "guest",
      updatedAt: "2026-12-08T00:00:00.000Z",
    });
    const minnaSrs = mapNotebookItemToSrs({
      ...minnaSaved,
      owner: "guest",
      updatedAt: "2026-12-08T00:00:00.000Z",
    });
    expect(legacySrs).toEqual({ cardType: "vocab", itemId: "vocab-1" });
    expect(minnaSrs).toEqual({
      cardType: "vocab",
      itemId: `nb:${minnaSaved.id}`,
    });
    expect(minnaSrs.itemId).not.toBe(legacySrs.itemId);

    // Rating the new Minna row via srsStore leaves the legacy card's dueAt and reps intact.
    await db.open();
    try {
      const scope = { owner: "guest", level: "n4" } as const;
      await srsStore.reviewCard(scope, {
        cardType: legacySrs.cardType,
        itemId: legacySrs.itemId,
        rating: 3,
        durationMs: 1200,
        nowIso: "2026-12-08T08:00:00.000Z",
      });
      const legacyBefore = (await srsStore.listCards(scope, "vocab")).find(
        (c) => c.itemId === legacySrs.itemId,
      );
      expect(legacyBefore).toBeDefined();

      await srsStore.reviewCard(scope, {
        cardType: minnaSrs.cardType,
        itemId: minnaSrs.itemId,
        rating: 4,
        durationMs: 900,
        nowIso: "2026-12-08T09:00:00.000Z",
      });
      const legacyAfter = (await srsStore.listCards(scope, "vocab")).find(
        (c) => c.itemId === legacySrs.itemId,
      );
      expect(legacyAfter?.dueAt).toBe(legacyBefore?.dueAt);
      expect(legacyAfter?.reps).toBe(legacyBefore?.reps);
    } finally {
      await db.delete();
    }
  });

  it("preserves nb:<legacyId> FSRS schedule when upgrading a no-ref legacy row and preserves existing legacySrsItemId on sourced rows", async () => {
    const notebookId = "11111111-1111-4111-8111-111111111111";
    const { buildDeterministicUuidV4 } = await import("@/core/cloze/extract");
    const legacyNoRefId = buildDeterministicUuidV4(
      `lookup|${notebookId}|vocab|紙`,
    );
    const legacyDictId = buildDeterministicUuidV4(
      `lookup|${notebookId}|vocab|本`,
    );

    const items = new Map<
      string,
      {
        id: string;
        notebookId: string;
        itemType: "vocab" | "kanji" | "compound" | "grammar";
        itemRefId?: string;
        reading?: string;
        hanViet?: string;
        meaning: string;
        front: string;
        note: string;
        payload: Record<string, unknown>;
      }
    >([
      [
        legacyNoRefId,
        {
          id: legacyNoRefId,
          notebookId,
          itemType: "vocab",
          reading: "かみ",
          meaning: "紙",
          front: "紙",
          note: "Tự đọc",
          payload: { sourceLabel: "Tự đọc" },
        },
      ],
      [
        legacyDictId,
        {
          id: legacyDictId,
          notebookId,
          itemType: "vocab",
          itemRefId: "d1",
          reading: "ほん",
          meaning: "sách",
          front: "本",
          note: "Tự đọc",
          payload: {
            sourceLabel: "Tự đọc",
            hitSource: "dict-ext",
            legacySrsItemId: " d1 ",
          },
        },
      ],
    ]);

    const fakeStore = {
      listNotebooks: async () => [{ id: notebookId, title: "Từ đã tra" }],
      saveNotebook: async () => ({ id: notebookId }),
      listItems: async () => Array.from(items.values()),
      upsertItem: async (
        _owner: string,
        item: {
          id: string;
          notebookId: string;
          itemType: "vocab" | "kanji" | "compound" | "grammar";
          itemRefId?: string;
          reading?: string;
          hanViet?: string;
          meaning: string;
          front: string;
          note: string;
          payload: Record<string, unknown>;
        },
      ) => {
        items.set(item.id, item);
      },
    };

    // 1. Upgrading a no-ref legacy row when matching Minna entry arrives preserves nb:<legacyId>.
    const upgradedNoRef = await saveLookupToNotebook({
      owner: "guest",
      selection: {
        surface: "紙",
        reading: "かみ",
        sentenceJa: "紙に書きます。",
        offsetHint: 0,
        sourceLabel: "Tự đọc",
      },
      primaryHit: {
        id: "vocab-kami",
        source: "minna-vocab",
        primary: "紙",
        reading: "かみ",
        meaning: "giấy",
        meaningLang: "vi",
        rankScore: 1000,
      },
      primary: "紙",
      reading: "かみ",
      store: fakeStore,
    });
    expect(upgradedNoRef.id).toBe(legacyNoRefId);
    expect(
      mapNotebookItemToSrs({
        ...upgradedNoRef,
        owner: "guest",
        updatedAt: "2026-12-08T00:00:00.000Z",
      }),
    ).toEqual({ cardType: "vocab", itemId: `nb:${legacyNoRefId}` });

    // 2. Re-saving already-sourced dict-ext row with legacySrsItemId: " d1 " reuses legacyDictId and preserves " d1 " verbatim.
    const resavedDict = await saveLookupToNotebook({
      owner: "guest",
      selection: {
        surface: "本",
        reading: "ほん",
        sentenceJa: "本を読みます。",
        offsetHint: 0,
        sourceLabel: "Tự đọc",
      },
      primaryHit: {
        id: "d1",
        source: "dict-ext",
        primary: "本",
        reading: "ほん",
        meaning: "sách vở",
        meaningLang: "vi",
        rankScore: 820,
      },
      primary: "本",
      reading: "ほん",
      store: fakeStore,
    });
    expect(resavedDict.id).toBe(legacyDictId);
    expect(resavedDict.payload.legacySrsItemId).toBe(" d1 ");
    expect(
      mapNotebookItemToSrs({
        ...resavedDict,
        owner: "guest",
        updatedAt: "2026-12-08T00:00:00.000Z",
      }),
    ).toEqual({ cardType: "vocab", itemId: " d1 " });
  });

  it("uses disjoint r: literal vs h: hashed FSRS keys bounded to <= 128 code points for dict-ext", () => {
    const longRefId = "a".repeat(120);
    const uuidLiteralRef = "44c6d8f1-2f22-47c6-a18c-f0eb51bdbc50";
    const selection = {
      surface: "抽象",
      reading: "ちゅうしょう",
      sentenceJa: "抽象的な話です。",
      offsetHint: 0,
      sourceLabel: "Tự đọc",
    };

    const longSaved = buildLookupNotebookItemInput({
      notebookId: "11111111-1111-4111-8111-111111111111",
      selection,
      primaryHit: {
        id: longRefId,
        source: "dict-ext",
        primary: "抽象",
        reading: "ちゅうしょう",
        meaning: "abstraction",
        meaningLang: "en",
        rankScore: 800,
      },
      primary: "抽象",
      reading: "ちゅうしょう",
    });

    const literalSaved = buildLookupNotebookItemInput({
      notebookId: "11111111-1111-4111-8111-111111111111",
      selection,
      primaryHit: {
        id: uuidLiteralRef,
        source: "dict-ext",
        primary: "抽象",
        reading: "ちゅうしょう",
        meaning: "abstraction",
        meaningLang: "en",
        rankScore: 800,
      },
      primary: "抽象",
      reading: "ちゅうしょう",
    });

    const hashedMapped = mapNotebookItemToSrs({
      ...longSaved,
      owner: "guest",
      updatedAt: "2026-12-08T00:00:00.000Z",
    });
    const literalMapped = mapNotebookItemToSrs({
      ...literalSaved,
      owner: "guest",
      updatedAt: "2026-12-08T00:00:00.000Z",
    });

    expect(hashedMapped.itemId.startsWith("dict-ext:h:")).toBe(true);
    expect(literalMapped.itemId).toBe(`dict-ext:r:${uuidLiteralRef}`);
    expect(hashedMapped.itemId).not.toBe(literalMapped.itemId);
    expect([...hashedMapped.itemId].length).toBeLessThanOrEqual(128);
    expect([...literalMapped.itemId].length).toBeLessThanOrEqual(128);

    for (const mapped of [hashedMapped, literalMapped]) {
      expect(() =>
        validateSrsCard({
          owner: "guest",
          level: "n4",
          cardType: mapped.cardType,
          itemId: mapped.itemId,
          state: 0,
          stability: 0,
          difficulty: 5,
          reps: 0,
          lapses: 0,
          dueAt: "2026-12-08T00:00:00.000Z",
          lastReviewAt: null,
          updatedAt: "2026-12-08T00:00:00.000Z",
        }),
      ).not.toThrow();
    }
  });

  it("hashes >128-code-point dictionary IDs before notebook save so both validateNotebookItemRecord and validateSrsCard pass", () => {
    const oversizedRefId = "a".repeat(129);
    const saved = buildLookupNotebookItemInput({
      notebookId: "11111111-1111-4111-8111-111111111111",
      selection: {
        surface: "抽象",
        reading: "ちゅうしょう",
        sentenceJa: "抽象的な話です。",
        offsetHint: 0,
        sourceLabel: "Tự đọc",
      },
      primaryHit: {
        id: oversizedRefId,
        source: "dict-ext",
        primary: "抽象",
        reading: "ちゅうしょう",
        meaning: "abstraction",
        meaningLang: "en",
        rankScore: 800,
      },
      primary: "抽象",
      reading: "ちゅうしょう",
    });

    const record: NotebookItemRecord = {
      ...saved,
      owner: "guest",
      updatedAt: "2026-12-08T00:00:00.000Z",
    };
    expect(() => validateNotebookItemRecord(record)).not.toThrow();
    expect(saved.payload.itemRefHashed).toBe(true);

    const mapped = mapNotebookItemToSrs(record);
    expect(mapped.itemId.startsWith("dict-ext:h:")).toBe(true);
    expect([...mapped.itemId].length).toBeLessThanOrEqual(128);
    expect(() =>
      validateSrsCard({
        owner: "guest",
        level: "n4",
        cardType: mapped.cardType,
        itemId: mapped.itemId,
        state: 0,
        stability: 0,
        difficulty: 5,
        reps: 0,
        lapses: 0,
        dueAt: "2026-12-08T00:00:00.000Z",
        lastReviewAt: null,
        updatedAt: "2026-12-08T00:00:00.000Z",
      }),
    ).not.toThrow();
  });

  it("checks itemRefHashed in legacyMatch so a literal ID matching a hashed UUID never overwrites the hashed legacy row", async () => {
    const notebookId = "11111111-1111-4111-8111-111111111111";
    const { buildDeterministicUuidV4 } = await import("@/core/cloze/extract");
    const legacyId = buildDeterministicUuidV4(
      `lookup|${notebookId}|vocab|抽象`,
    );

    const items = new Map<
      string,
      {
        id: string;
        notebookId: string;
        itemType: "vocab" | "kanji" | "compound" | "grammar";
        itemRefId?: string;
        reading?: string;
        hanViet?: string;
        meaning: string;
        front: string;
        note: string;
        payload: Record<string, unknown>;
      }
    >([
      [
        legacyId,
        {
          id: legacyId,
          notebookId,
          itemType: "vocab",
          reading: "ちゅうしょう",
          meaning: "抽象",
          front: "抽象",
          note: "Tự đọc",
          payload: { sourceLabel: "Tự đọc" },
        },
      ],
    ]);

    const fakeStore = {
      listNotebooks: async () => [{ id: notebookId, title: "Từ đã tra" }],
      saveNotebook: async () => ({ id: notebookId }),
      listItems: async () => Array.from(items.values()),
      upsertItem: async (
        _owner: string,
        item: {
          id: string;
          notebookId: string;
          itemType: "vocab" | "kanji" | "compound" | "grammar";
          itemRefId?: string;
          reading?: string;
          hanViet?: string;
          meaning: string;
          front: string;
          note: string;
          payload: Record<string, unknown>;
        },
      ) => {
        items.set(item.id, item);
      },
    };

    const selection = {
      surface: "抽象",
      reading: "ちゅうしょう",
      sentenceJa: "抽象的な話です。",
      offsetHint: 0,
      sourceLabel: "Tự đọc",
    };

    // 1. Upgrade no-ref legacy row with >128-char dict-ext hit -> reuses legacyId with itemRefHashed: true.
    const hashedSaved = await saveLookupToNotebook({
      owner: "guest",
      selection,
      primaryHit: {
        id: "a".repeat(129),
        source: "dict-ext",
        primary: "抽象",
        reading: "ちゅうしょう",
        meaning: "trừu tượng (gốc)",
        meaningLang: "vi",
        rankScore: 820,
      },
      primary: "抽象",
      reading: "ちゅうしょう",
      store: fakeStore,
    });
    expect(hashedSaved.id).toBe(legacyId);
    expect(hashedSaved.payload.itemRefHashed).toBe(true);
    const storedHashedRef = hashedSaved.itemRefId;
    expect(storedHashedRef).toBeTruthy();

    // 2. Save a different dict-ext hit whose literal ID equals storedHashedRef -> must NOT overwrite legacyId.
    const literalSaved = await saveLookupToNotebook({
      owner: "guest",
      selection,
      primaryHit: {
        id: storedHashedRef as string,
        source: "dict-ext",
        primary: "抽象",
        reading: "ちゅうしょう",
        meaning: "nghĩa khác",
        meaningLang: "vi",
        rankScore: 820,
      },
      primary: "抽象",
      reading: "ちゅうしょう",
      store: fakeStore,
    });

    expect(items.size).toBe(2);
    expect(literalSaved.id).not.toBe(legacyId);
    expect(items.get(legacyId)?.meaning).toBe("trừu tượng (gốc)");
    expect(items.get(literalSaved.id)?.meaning).toBe("nghĩa khác");
  });

  it("isolates FSRS when an unsourced legacy row on a DIFFERENT headword shares itemType and itemRefId", async () => {
    const notebookId = "11111111-1111-4111-8111-111111111111";
    const { buildDeterministicUuidV4 } = await import("@/core/cloze/extract");
    const legacyHonId = buildDeterministicUuidV4(
      `lookup|${notebookId}|vocab|本`,
    );

    const items = new Map<
      string,
      {
        id: string;
        notebookId: string;
        itemType: "vocab" | "kanji" | "compound" | "grammar";
        itemRefId?: string;
        reading?: string;
        hanViet?: string;
        meaning: string;
        front: string;
        note: string;
        payload: Record<string, unknown>;
      }
    >([
      [
        legacyHonId,
        {
          id: legacyHonId,
          notebookId,
          itemType: "vocab",
          itemRefId: "vocab-1",
          reading: "ほん",
          meaning: "sách (cũ)",
          front: "本",
          note: "Tự đọc",
          payload: { sourceLabel: "Tự đọc" },
        },
      ],
    ]);

    const fakeStore = {
      listNotebooks: async () => [{ id: notebookId, title: "Từ đã tra" }],
      saveNotebook: async () => ({ id: notebookId }),
      listItems: async () => Array.from(items.values()),
      upsertItem: async (
        _owner: string,
        item: {
          id: string;
          notebookId: string;
          itemType: "vocab" | "kanji" | "compound" | "grammar";
          itemRefId?: string;
          reading?: string;
          hanViet?: string;
          meaning: string;
          front: string;
          note: string;
          payload: Record<string, unknown>;
        },
      ) => {
        items.set(item.id, item);
      },
    };

    const namaSaved = await saveLookupToNotebook({
      owner: "guest",
      selection: {
        surface: "生",
        reading: "なま",
        sentenceJa: "生で食べます。",
        offsetHint: 0,
        sourceLabel: "Bài 26",
      },
      primaryHit: {
        id: "vocab-1",
        source: "minna-vocab",
        primary: "生",
        reading: "なま",
        meaning: "tươi sống",
        meaningLang: "vi",
        rankScore: 1000,
      },
      primary: "生",
      reading: "なま",
      store: fakeStore,
    });

    expect(namaSaved.payload.isolateSrsKey).toBe(true);
    const legacyHonSrs = mapNotebookItemToSrs({
      ...items.get(legacyHonId)!,
      owner: "guest",
      updatedAt: "2026-12-08T00:00:00.000Z",
    });
    const namaSrs = mapNotebookItemToSrs({
      ...namaSaved,
      owner: "guest",
      updatedAt: "2026-12-08T00:00:00.000Z",
    });
    expect(legacyHonSrs).toEqual({ cardType: "vocab", itemId: "vocab-1" });
    expect(namaSrs).toEqual({
      cardType: "vocab",
      itemId: `nb:${namaSaved.id}`,
    });

    await db.open();
    try {
      const scope = { owner: "guest", level: "n4" } as const;
      await srsStore.reviewCard(scope, {
        cardType: legacyHonSrs.cardType,
        itemId: legacyHonSrs.itemId,
        rating: 3,
        durationMs: 1000,
        nowIso: "2026-12-08T08:00:00.000Z",
      });
      const honBefore = (await srsStore.listCards(scope, "vocab")).find(
        (c) => c.itemId === legacyHonSrs.itemId,
      );
      await srsStore.reviewCard(scope, {
        cardType: namaSrs.cardType,
        itemId: namaSrs.itemId,
        rating: 4,
        durationMs: 900,
        nowIso: "2026-12-08T09:00:00.000Z",
      });
      const honAfter = (await srsStore.listCards(scope, "vocab")).find(
        (c) => c.itemId === legacyHonSrs.itemId,
      );
      expect(honAfter?.dueAt).toBe(honBefore?.dueAt);
      expect(honAfter?.reps).toBe(honBefore?.reps);
    } finally {
      await db.delete();
    }
  });

  it("preserves isolateSrsKey when re-saving an isolated Minna row after its ambiguous legacy sibling is deleted", async () => {
    const notebookId = "11111111-1111-4111-8111-111111111111";
    const { buildDeterministicUuidV4 } = await import("@/core/cloze/extract");
    const legacyId = buildDeterministicUuidV4(`lookup|${notebookId}|vocab|生`);

    const items = new Map<
      string,
      {
        id: string;
        notebookId: string;
        itemType: "vocab" | "kanji" | "compound" | "grammar";
        itemRefId?: string;
        reading?: string;
        hanViet?: string;
        meaning: string;
        front: string;
        note: string;
        payload: Record<string, unknown>;
      }
    >([
      [
        legacyId,
        {
          id: legacyId,
          notebookId,
          itemType: "vocab",
          itemRefId: "vocab-1",
          reading: "なま",
          meaning: "nghĩa từ điển",
          front: "生",
          note: "Tự đọc",
          payload: { sourceLabel: "Tự đọc" },
        },
      ],
    ]);

    const fakeStore = {
      listNotebooks: async () => [{ id: notebookId, title: "Từ đã tra" }],
      saveNotebook: async () => ({ id: notebookId }),
      listItems: async () => Array.from(items.values()),
      upsertItem: async (
        _owner: string,
        item: {
          id: string;
          notebookId: string;
          itemType: "vocab" | "kanji" | "compound" | "grammar";
          itemRefId?: string;
          reading?: string;
          hanViet?: string;
          meaning: string;
          front: string;
          note: string;
          payload: Record<string, unknown>;
        },
      ) => {
        items.set(item.id, item);
      },
    };

    const selection = {
      surface: "生",
      reading: "なま",
      sentenceJa: "生で食べます。",
      offsetHint: 0,
      sourceLabel: "Bài 26",
    };
    const minnaHit: UnifiedSearchHit = {
      id: "vocab-1",
      source: "minna-vocab",
      primary: "生",
      reading: "なま",
      meaning: "tươi sống",
      meaningLang: "vi",
      rankScore: 1000,
    };

    // 1. Save Minna 生 beside ambiguous legacy 生 -> isolated under nb:<id>.
    const firstSave = await saveLookupToNotebook({
      owner: "guest",
      selection,
      primaryHit: minnaHit,
      primary: "生",
      reading: "なま",
      store: fakeStore,
    });
    expect(firstSave.payload.isolateSrsKey).toBe(true);

    // 2. Delete the legacy row, then re-save Minna 生 -> isolateSrsKey must stay true!
    items.delete(legacyId);
    const secondSave = await saveLookupToNotebook({
      owner: "guest",
      selection,
      primaryHit: minnaHit,
      primary: "生",
      reading: "なま",
      store: fakeStore,
    });
    expect(secondSave.id).toBe(firstSave.id);
    expect(secondSave.payload.isolateSrsKey).toBe(true);

    const mapped = mapNotebookItemToSrs({
      ...secondSave,
      owner: "guest",
      updatedAt: "2026-12-08T00:00:00.000Z",
    });
    expect(mapped).toEqual({
      cardType: "vocab",
      itemId: `nb:${firstSave.id}`,
    });

    await db.open();
    try {
      const scope = { owner: "guest", level: "n4" } as const;
      await srsStore.reviewCard(scope, {
        cardType: "vocab",
        itemId: `nb:${firstSave.id}`,
        rating: 3,
        durationMs: 1000,
        nowIso: "2026-12-08T08:00:00.000Z",
      });
      await srsStore.reviewCard(scope, {
        cardType: mapped.cardType,
        itemId: mapped.itemId,
        rating: 4,
        durationMs: 900,
        nowIso: "2026-12-08T09:00:00.000Z",
      });
      const cards = await srsStore.listCards(scope, "vocab");
      expect(cards.find((c) => c.itemId === `nb:${firstSave.id}`)?.reps).toBe(
        2,
      );
      expect(cards.find((c) => c.itemId === "vocab-1")).toBeUndefined();
    } finally {
      await db.delete();
    }
  });

  it("isolates FSRS across renamed/other owner notebooks when saving Minna hit conflicting with an unsourced legacy row", async () => {
    const renamedNbId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const newLookupNbId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const { buildDeterministicUuidV4 } = await import("@/core/cloze/extract");
    const legacyHonId = buildDeterministicUuidV4(
      `lookup|${renamedNbId}|vocab|本`,
    );

    const notebooks = [{ id: renamedNbId, title: "Sổ cũ đã đổi tên" }];
    const itemsByNotebook = new Map<
      string,
      Array<{
        id: string;
        notebookId: string;
        itemType: "vocab" | "kanji" | "compound" | "grammar";
        itemRefId?: string;
        reading?: string;
        hanViet?: string;
        meaning: string;
        front: string;
        note: string;
        payload: Record<string, unknown>;
      }>
    >([
      [
        renamedNbId,
        [
          {
            id: legacyHonId,
            notebookId: renamedNbId,
            itemType: "vocab",
            itemRefId: "vocab-1",
            reading: "ほん",
            meaning: "sách (cũ)",
            front: "本",
            note: "Tự đọc",
            payload: { sourceLabel: "Tự đọc" },
          },
        ],
      ],
    ]);

    const fakeStore = {
      listNotebooks: async () => notebooks,
      saveNotebook: async (
        _owner: string,
        nb: { id: string; title: string; description: string },
      ) => {
        const created = { id: newLookupNbId, title: nb.title };
        notebooks.push(created);
        return created;
      },
      listItems: async (_owner: string, nbId: string) =>
        itemsByNotebook.get(nbId) ?? [],
      upsertItem: async (
        _owner: string,
        item: {
          id: string;
          notebookId: string;
          itemType: "vocab" | "kanji" | "compound" | "grammar";
          itemRefId?: string;
          reading?: string;
          hanViet?: string;
          meaning: string;
          front: string;
          note: string;
          payload: Record<string, unknown>;
        },
      ) => {
        const list = itemsByNotebook.get(item.notebookId) ?? [];
        const idx = list.findIndex((row) => row.id === item.id);
        if (idx >= 0) list[idx] = item;
        else list.push(item);
        itemsByNotebook.set(item.notebookId, list);
      },
    };

    const namaSaved = await saveLookupToNotebook({
      owner: "guest",
      selection: {
        surface: "生",
        reading: "なま",
        sentenceJa: "生で食べます。",
        offsetHint: 0,
        sourceLabel: "Bài 26",
      },
      primaryHit: {
        id: "vocab-1",
        source: "minna-vocab",
        primary: "生",
        reading: "なま",
        meaning: "tươi sống",
        meaningLang: "vi",
        rankScore: 1000,
      },
      primary: "生",
      reading: "なま",
      store: fakeStore,
    });

    expect(namaSaved.notebookId).toBe(newLookupNbId);
    expect(namaSaved.payload.isolateSrsKey).toBe(true);
    const legacySrs = mapNotebookItemToSrs({
      ...itemsByNotebook.get(renamedNbId)![0]!,
      owner: "guest",
      updatedAt: "2026-12-08T00:00:00.000Z",
    });
    const namaSrs = mapNotebookItemToSrs({
      ...namaSaved,
      owner: "guest",
      updatedAt: "2026-12-08T00:00:00.000Z",
    });
    expect(legacySrs).toEqual({ cardType: "vocab", itemId: "vocab-1" });
    expect(namaSrs).toEqual({
      cardType: "vocab",
      itemId: `nb:${namaSaved.id}`,
    });
  });

  it("isolates FSRS when an unsourced vocab row and a Minna grammar hit collide on cardType='vocab' and itemRefId", async () => {
    const notebookId = "11111111-1111-4111-8111-111111111111";
    const { buildDeterministicUuidV4 } = await import("@/core/cloze/extract");
    const legacyVocabId = buildDeterministicUuidV4(
      `lookup|${notebookId}|vocab|〜てみる`,
    );

    const items = new Map<
      string,
      {
        id: string;
        notebookId: string;
        itemType: "vocab" | "kanji" | "compound" | "grammar";
        itemRefId?: string;
        reading?: string;
        hanViet?: string;
        meaning: string;
        front: string;
        note: string;
        payload: Record<string, unknown>;
      }
    >([
      [
        legacyVocabId,
        {
          id: legacyVocabId,
          notebookId,
          itemType: "vocab",
          itemRefId: "open-n4-grammar-01",
          reading: "",
          meaning: "thử làm (từ vựng cũ)",
          front: "〜てみる",
          note: "Tự đọc",
          payload: { sourceLabel: "Tự đọc" },
        },
      ],
    ]);

    const fakeStore = {
      listNotebooks: async () => [{ id: notebookId, title: "Từ đã tra" }],
      saveNotebook: async () => ({ id: notebookId }),
      listItems: async () => Array.from(items.values()),
      upsertItem: async (
        _owner: string,
        item: {
          id: string;
          notebookId: string;
          itemType: "vocab" | "kanji" | "compound" | "grammar";
          itemRefId?: string;
          reading?: string;
          hanViet?: string;
          meaning: string;
          front: string;
          note: string;
          payload: Record<string, unknown>;
        },
      ) => {
        items.set(item.id, item);
      },
    };

    const grammarSaved = await saveLookupToNotebook({
      owner: "guest",
      selection: {
        surface: "〜てみる",
        reading: "",
        sentenceJa: "食べてみます。",
        offsetHint: 0,
        sourceLabel: "Bài 26",
      },
      primaryHit: {
        id: "open-n4-grammar-01",
        source: "minna-grammar",
        primary: "〜てみる",
        meaning: "thử làm gì đó",
        meaningLang: "vi",
        rankScore: 1000,
      },
      primary: "〜てみる",
      reading: "",
      store: fakeStore,
    });

    expect(grammarSaved.itemType).toBe("grammar");
    expect(grammarSaved.payload.isolateSrsKey).toBe(true);
    expect(
      mapNotebookItemToSrs({
        ...grammarSaved,
        owner: "guest",
        updatedAt: "2026-12-08T00:00:00.000Z",
      }),
    ).toEqual({ cardType: "vocab", itemId: `nb:${grammarSaved.id}` });
  });

  it("keeps scopedId and isolateSrsKey when a late-arriving no-ref legacy row syncs after an isolated Minna row already exists", async () => {
    const notebookId = "11111111-1111-4111-8111-111111111111";
    const { buildDeterministicUuidV4 } = await import("@/core/cloze/extract");
    const legacyId = buildDeterministicUuidV4(`lookup|${notebookId}|vocab|生`);
    const scopedId = buildDeterministicUuidV4(
      `lookup|${notebookId}|vocab|生|ref:minna-vocab:vocab-1`,
    );

    const items = new Map<
      string,
      {
        id: string;
        notebookId: string;
        itemType: "vocab" | "kanji" | "compound" | "grammar";
        itemRefId?: string;
        reading?: string;
        hanViet?: string;
        meaning: string;
        front: string;
        note: string;
        payload: Record<string, unknown>;
      }
    >([
      [
        scopedId,
        {
          id: scopedId,
          notebookId,
          itemType: "vocab",
          itemRefId: "vocab-1",
          reading: "なま",
          meaning: "tươi sống",
          front: "生",
          note: "Bài 26",
          payload: {
            sourceLabel: "Bài 26",
            hitSource: "minna-vocab",
            isolateSrsKey: true,
          },
        },
      ],
      [
        legacyId,
        {
          id: legacyId,
          notebookId,
          itemType: "vocab",
          reading: "なま",
          meaning: "生",
          front: "生",
          note: "Synced later",
          payload: { sourceLabel: "Tự đọc" },
        },
      ],
    ]);

    const fakeStore = {
      listNotebooks: async () => [{ id: notebookId, title: "Từ đã tra" }],
      saveNotebook: async () => ({ id: notebookId }),
      listItems: async () => Array.from(items.values()),
      upsertItem: async (
        _owner: string,
        item: {
          id: string;
          notebookId: string;
          itemType: "vocab" | "kanji" | "compound" | "grammar";
          itemRefId?: string;
          reading?: string;
          hanViet?: string;
          meaning: string;
          front: string;
          note: string;
          payload: Record<string, unknown>;
        },
      ) => {
        items.set(item.id, item);
      },
    };

    const resaved = await saveLookupToNotebook({
      owner: "guest",
      selection: {
        surface: "生",
        reading: "なま",
        sentenceJa: "生で食べます。",
        offsetHint: 0,
        sourceLabel: "Bài 26",
      },
      primaryHit: {
        id: "vocab-1",
        source: "minna-vocab",
        primary: "生",
        reading: "なま",
        meaning: "tươi sống (mới)",
        meaningLang: "vi",
        rankScore: 1000,
      },
      primary: "生",
      reading: "なま",
      store: fakeStore,
    });

    expect(resaved.id).toBe(scopedId);
    expect(resaved.id).not.toBe(legacyId);
    expect(resaved.payload.isolateSrsKey).toBe(true);
    expect(items.get(legacyId)?.meaning).toBe("生");
  });

  it("serializes concurrent saveLookupToNotebook calls per owner so both persist against a no-ref legacy row and fresh colliding vocab/grammar isolate FSRS", async () => {
    const notebookId = "11111111-1111-4111-8111-111111111111";
    const { buildDeterministicUuidV4 } = await import("@/core/cloze/extract");
    const legacyId = buildDeterministicUuidV4(`lookup|${notebookId}|vocab|紙`);

    const itemsA = new Map<
      string,
      {
        id: string;
        notebookId: string;
        itemType: "vocab" | "kanji" | "compound" | "grammar";
        itemRefId?: string;
        reading?: string;
        hanViet?: string;
        meaning: string;
        front: string;
        note: string;
        payload: Record<string, unknown>;
      }
    >([
      [
        legacyId,
        {
          id: legacyId,
          notebookId,
          itemType: "vocab",
          reading: "かみ",
          meaning: "紙",
          front: "紙",
          note: "Tự đọc",
          payload: { sourceLabel: "Tự đọc" },
        },
      ],
    ]);

    const makeDelayedStore = (storeMap: typeof itemsA) => ({
      listNotebooks: async () => [{ id: notebookId, title: "Từ đã tra" }],
      saveNotebook: async () => ({ id: notebookId }),
      listItems: async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return Array.from(storeMap.values());
      },
      upsertItem: async (
        _owner: string,
        item: {
          id: string;
          notebookId: string;
          itemType: "vocab" | "kanji" | "compound" | "grammar";
          itemRefId?: string;
          reading?: string;
          hanViet?: string;
          meaning: string;
          front: string;
          note: string;
          payload: Record<string, unknown>;
        },
      ) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        storeMap.set(item.id, item);
      },
    });

    // (a) Concurrent saves of minnaHit and dictHit against one no-ref legacy row -> 2 distinct UUIDs, both persist.
    const storeA = makeDelayedStore(itemsA);
    const selectionA = {
      surface: "紙",
      reading: "かみ",
      sentenceJa: "紙に書きます。",
      offsetHint: 0,
      sourceLabel: "Tự đọc",
    };
    const [savedMinna, savedDict] = await Promise.all([
      saveLookupToNotebook({
        owner: "guest-concurrent-a",
        selection: selectionA,
        primaryHit: {
          id: "vocab-kami",
          source: "minna-vocab",
          primary: "紙",
          reading: "かみ",
          meaning: "giấy (Minna)",
          meaningLang: "vi",
          rankScore: 1000,
        },
        primary: "紙",
        reading: "かみ",
        store: storeA,
      }),
      saveLookupToNotebook({
        owner: "guest-concurrent-a",
        selection: selectionA,
        primaryHit: {
          id: "dict-kami",
          source: "dict-ext",
          primary: "紙",
          reading: "かみ",
          meaning: "giấy (Dict)",
          meaningLang: "vi",
          rankScore: 820,
        },
        primary: "紙",
        reading: "かみ",
        store: storeA,
      }),
    ]);

    expect(savedMinna.id).not.toBe(savedDict.id);
    expect(itemsA.size).toBe(2);
    expect(itemsA.get(savedMinna.id)?.meaning).toBe("giấy (Minna)");
    expect(itemsA.get(savedDict.id)?.meaning).toBe("giấy (Dict)");

    // (b) Concurrent fresh vocab and grammar saves with the same itemRefId -> distinct FSRS keys (second isolated).
    const itemsB = new Map<
      string,
      {
        id: string;
        notebookId: string;
        itemType: "vocab" | "kanji" | "compound" | "grammar";
        itemRefId?: string;
        reading?: string;
        hanViet?: string;
        meaning: string;
        front: string;
        note: string;
        payload: Record<string, unknown>;
      }
    >();
    const storeB = makeDelayedStore(itemsB);
    const selectionB = {
      surface: "〜てみる",
      reading: "",
      sentenceJa: "食べてみます。",
      offsetHint: 0,
      sourceLabel: "Bài 26",
    };
    const [savedVocab, savedGrammar] = await Promise.all([
      saveLookupToNotebook({
        owner: "guest-concurrent-b",
        selection: selectionB,
        primaryHit: {
          id: "shared-ref-01",
          source: "minna-vocab",
          primary: "〜てみる",
          meaning: "thử làm (từ vựng)",
          meaningLang: "vi",
          rankScore: 1000,
        },
        primary: "〜てみる",
        reading: "",
        store: storeB,
      }),
      saveLookupToNotebook({
        owner: "guest-concurrent-b",
        selection: selectionB,
        primaryHit: {
          id: "shared-ref-01",
          source: "minna-grammar",
          primary: "〜てみる",
          meaning: "thử làm (ngữ pháp)",
          meaningLang: "vi",
          rankScore: 1000,
        },
        primary: "〜てみる",
        reading: "",
        store: storeB,
      }),
    ]);

    expect(itemsB.size).toBe(2);
    expect(savedGrammar.payload.isolateSrsKey).toBe(true);
    const vocabSrs = mapNotebookItemToSrs({
      ...savedVocab,
      owner: "guest-concurrent-b",
      updatedAt: "2026-12-08T00:00:00.000Z",
    });
    const grammarSrs = mapNotebookItemToSrs({
      ...savedGrammar,
      owner: "guest-concurrent-b",
      updatedAt: "2026-12-08T00:00:00.000Z",
    });
    expect(vocabSrs.itemId).not.toBe(grammarSrs.itemId);
    expect(grammarSrs).toEqual({
      cardType: "vocab",
      itemId: `nb:${savedGrammar.id}`,
    });
  });

  it("shows pitch only when primaryHit matches (word, reading) pair for homographs 開く|あく vs 開く|ひらく", () => {
    const akuHit: UnifiedSearchHit = {
      id: "ext-aku",
      source: "dict-ext",
      primary: "開く",
      reading: "あく",
      meaning: "mở (tự động từ)",
      meaningLang: "vi",
      pitch: [0],
      rankScore: 820,
    };
    const hirakuHit: UnifiedSearchHit = {
      id: "ext-hiraku",
      source: "dict-ext",
      primary: "開く",
      reading: "ひらく",
      meaning: "mở ra",
      meaningLang: "vi",
      pitch: [2],
      rankScore: 820,
    };

    lookupMocks.overrideHits = [akuHit, hirakuHit];
    const htmlAku = renderWithQuery(
      <WordLookupHost
        selection={{
          surface: "開く",
          reading: "アク",
          sentenceJa: "ドアが開く。",
          offsetHint: 3,
          sourceLabel: "Bài 29",
        }}
        onClose={() => {}}
      />,
    );
    expect(htmlAku).toContain('data-ocid="word_lookup.pitch_badge"');
    expect(htmlAku).toContain("あく");

    const htmlHiraku = renderWithQuery(
      <WordLookupHost
        selection={{
          surface: "開く",
          reading: "ひらく",
          sentenceJa: "本を開く。",
          offsetHint: 2,
          sourceLabel: "Bài 35",
        }}
        onClose={() => {}}
      />,
    );
    expect(htmlHiraku).toContain('data-ocid="word_lookup.pitch_badge"');
    expect(htmlHiraku).toContain("ひらく");

    // When only 開く|あく is available for a selection of 開く|ひらく, do NOT show あく's mismatched pitch.
    lookupMocks.overrideHits = [akuHit];
    const htmlMismatched = renderWithQuery(
      <WordLookupHost
        selection={{
          surface: "開く",
          reading: "ひらく",
          sentenceJa: "本を開く。",
          offsetHint: 2,
          sourceLabel: "Bài 35",
        }}
        onClose={() => {}}
      />,
    );
    expect(htmlMismatched).not.toContain('data-ocid="word_lookup.pitch_badge"');
  });

  it("keeps Han-Viet for single kanji and listed compounds, and never mechanically concatenates kunyomi/ateji", () => {
    const richPack = {
      ...miniPack,
      kanji: [
        ...miniPack.kanji,
        {
          id: "k-shoku",
          kanji: "食",
          hanViet: "THỰC",
          onyomi: ["ショク"],
          kunyomi: ["たべる"],
          meaning: "ăn",
          lessons: ["26"],
        },
        {
          id: "k-kon",
          kanji: "今",
          hanViet: "KIM",
          onyomi: ["コン"],
          kunyomi: ["いま"],
          meaning: "bây giờ",
          lessons: ["26"],
        },
        {
          id: "k-nichi",
          kanji: "日",
          hanViet: "NHẬT",
          onyomi: ["ニチ"],
          kunyomi: ["ひ"],
          meaning: "ngày",
          lessons: ["26"],
        },
        {
          id: "k-dai",
          kanji: "大",
          hanViet: "ĐẠI",
          onyomi: ["ダイ"],
          kunyomi: ["おおきい"],
          meaning: "lớn",
          lessons: ["26"],
        },
        {
          id: "k-jin",
          kanji: "人",
          hanViet: "NHÂN",
          onyomi: ["ジン"],
          kunyomi: ["ひと"],
          meaning: "người",
          lessons: ["26"],
        },
      ],
    };

    // Single kanji and listed N4 compound keep Han-Viet
    expect(deriveHanViet("見", richPack)).toBe("KIẾN");
    expect(deriveHanViet("見学", richPack, "けんがく")).toBe("KIẾN HỌC");
    expect(deriveHanViet("見学", richPack, "ケンガク")).toBe("KIẾN HỌC");
    expect(deriveHanViet("見学", richPack, "べつよみ")).toBe("");

    // Kunyomi / okurigana / ateji words must NOT mechanically concatenate per-kanji Han-Viet
    expect(deriveHanViet("食べる", richPack, "たべる")).toBe("");
    expect(deriveHanViet("今日", richPack, "きょう")).toBe("");
    expect(deriveHanViet("大人", richPack, "おとな")).toBe("");
    expect(deriveHanViet("見ます", richPack, "みます")).toBe("");

    // Rendered WordLookupHost does not show mechanically concatenated Han-Viet for 見ます
    lookupMocks.overrideHits = [
      {
        id: "vocab-1",
        source: "minna-vocab",
        primary: "見ます",
        reading: "みます",
        meaning: "xem",
        meaningLang: "vi",
        rankScore: 1000,
      },
    ];
    const htmlMimasu = renderWithQuery(
      <WordLookupHost
        selection={{
          surface: "見ます",
          reading: "みます",
          sentenceJa: "映画を見ます。",
          offsetHint: 3,
          sourceLabel: "Bài 26",
        }}
        onClose={() => {}}
      />,
    );
    // Rendered WordLookupHost does not show a Han-Viet badge for 見ます (only MinnaCrossLinks may mention Kanji 見 (KIẾN))
    expect(htmlMimasu).not.toContain(">KIẾN<");
  });

  it("ignores unverified dict-ext hanViet and accepts reviewed dict-ext hanViet", () => {
    // Legacy-unverified dict-ext hit must NOT override deriveHanViet
    lookupMocks.overrideHits = [
      {
        id: "ext-taberu-legacy",
        source: "dict-ext",
        primary: "食べる",
        reading: "たべる",
        hanViet: "THỰC",
        hanVietStatus: "legacy-unverified",
        meaning: "ăn",
        meaningLang: "vi",
        rankScore: 820,
      },
    ];
    const htmlLegacy = renderWithQuery(
      <WordLookupHost
        selection={{
          surface: "食べる",
          reading: "たべる",
          sentenceJa: "ご飯を食べる。",
          offsetHint: 3,
          sourceLabel: "Tự đọc",
        }}
        onClose={() => {}}
      />,
    );
    expect(htmlLegacy).not.toContain("THỰC");

    // Omitted hanVietStatus on dict-ext must NOT be trusted either
    lookupMocks.overrideHits = [
      {
        id: "ext-kengaku-unmarked",
        source: "dict-ext",
        primary: "見学",
        reading: "けんがく",
        hanViet: "SAI HÁN VIỆT",
        meaning: "tham quan",
        meaningLang: "vi",
        rankScore: 820,
      },
    ];
    const htmlUnmarked = renderWithQuery(
      <WordLookupHost
        selection={{
          surface: "見学",
          reading: "けんがく",
          sentenceJa: "工場を見学します。",
          offsetHint: 3,
          sourceLabel: "Bài 26",
        }}
        onClose={() => {}}
      />,
    );
    expect(htmlUnmarked).not.toContain("SAI HÁN VIỆT");
    expect(htmlUnmarked).toContain("KIẾN HỌC");

    // Reviewed dict-ext hit IS accepted
    lookupMocks.overrideHits = [
      {
        id: "ext-toshokan-reviewed",
        source: "dict-ext",
        primary: "図書館",
        reading: "としょかん",
        hanViet: "ĐỒ THƯ QUÁN",
        hanVietStatus: "reviewed",
        meaning: "thư viện",
        meaningLang: "vi",
        rankScore: 820,
      },
    ];
    const htmlReviewed = renderWithQuery(
      <WordLookupHost
        selection={{
          surface: "図書館",
          reading: "としょかん",
          sentenceJa: "図書館へ行きます。",
          offsetHint: 0,
          sourceLabel: "Tự đọc",
        }}
        onClose={() => {}}
      />,
    );
    expect(htmlReviewed).toContain("ĐỒ THƯ QUÁN");
  });

  it("matches Katakana/Hiragana readings kana-insensitively for pitch (ボランティア) and suppresses pitch on inflected surface mismatch (見ません vs 見る)", () => {
    // F-09: Katakana surface with Katakana dict reading matches Hiragana tokenizer reading
    lookupMocks.overrideHits = [
      {
        id: "vocab-volunteer",
        source: "minna-vocab",
        primary: "ボランティア",
        reading: "ボランティア",
        meaning: "tình nguyện viên",
        meaningLang: "vi",
        pitch: [2],
        rankScore: 1000,
      },
    ];
    const htmlKatakana = renderWithQuery(
      <WordLookupHost
        selection={{
          surface: "ボランティア",
          reading: "ぼらんてぃあ",
          sentenceJa: "ボランティアに参加します。",
          offsetHint: 0,
          sourceLabel: "Bài 26",
        }}
        onClose={() => {}}
      />,
    );
    expect(htmlKatakana).toContain('data-ocid="word_lookup.pitch_badge"');

    // F-05: Inflected surface 見ません matched only to dictionary-form 見る must NOT draw raw [1] pitch
    lookupMocks.overrideHits = [
      {
        id: "ext-miru",
        source: "dict-ext",
        primary: "見る",
        reading: "みる",
        meaning: "nhìn, xem",
        meaningLang: "vi",
        pitch: [1],
        rankScore: 820,
      },
    ];
    const htmlInflectedWithReading = renderWithQuery(
      <WordLookupHost
        selection={{
          surface: "見ません",
          reading: "みません",
          sentenceJa: "テレビを見ません。",
          offsetHint: 4,
          sourceLabel: "Bài 26",
        }}
        onClose={() => {}}
      />,
    );
    expect(htmlInflectedWithReading).not.toContain(
      'data-ocid="word_lookup.pitch_badge"',
    );

    const htmlInflectedNoReading = renderWithQuery(
      <WordLookupHost
        selection={{
          surface: "見ません",
          reading: "",
          sentenceJa: "テレビを見ません。",
          offsetHint: 4,
          sourceLabel: "Bài 26",
        }}
        onClose={() => {}}
      />,
    );
    expect(htmlInflectedNoReading).not.toContain(
      'data-ocid="word_lookup.pitch_badge"',
    );
  });
});
