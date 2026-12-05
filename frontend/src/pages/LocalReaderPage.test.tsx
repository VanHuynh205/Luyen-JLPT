import type { AnnotatedToken } from "@/core/reader/localReader";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  LocalReaderPage,
  LocalReaderReadingView,
  loadTokenizerPackFromStore,
} from "./LocalReaderPage";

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
      ],
      kanji: [],
      compounds: [],
      grammar: [],
      reading: [],
      exams: [],
      comparisons: [],
      conjugations: [],
      keigo: [],
      verbPairs: [],
    },
    status: "ready",
    retry: () => {},
  }),
  useReadyPack: () => ({
    manifest: { level: "n4", version: "1.0.0" },
    vocabulary: [],
    kanji: [],
    compounds: [],
    grammar: [],
    reading: [],
    exams: [],
    comparisons: [],
    conjugations: [],
    keigo: [],
    verbPairs: [],
  }),
}));

vi.mock("@/hooks/useFuriganaPreference", () => ({
  useFuriganaPreference: () => ({
    furiganaMode: "always" as const,
    setFuriganaMode: () => {},
    showFurigana: true,
    setShowFurigana: () => {},
  }),
}));

vi.mock("@/hooks/useMasteredKanji", () => ({
  useMasteredKanji: () => ({
    words: new Set<string>(),
    kanjiChars: new Set<string>(),
  }),
}));

vi.mock("@/components/lookup/WordLookupHost", () => ({
  WordLookupHost: () => null,
}));

describe("LocalReaderPage (FR-41 / SEC-E12-01 / Review Focus #2)", () => {
  it("renders pasted text via interactive fallback and shows tokenizer-wasm notice when pack is missing", () => {
    const html = renderToStaticMarkup(
      <LocalReaderPage
        initialText="今日は図書館へ行きます。"
        initialFallbackReason="pack-missing"
      />,
    );

    expect(html).toContain('data-ocid="local_reader.page"');
    expect(html).toContain('lang="ja"');
    expect(html).toContain('data-ocid="local_reader.fallback_notice"');
    expect(html).toContain("tokenizer-wasm");
    expect(html).toContain('href="/tai-khoan"');
    expect(html).toContain('data-lookup-token="図書館"');
    expect(html).toContain("今日は");
  });

  it("falls back safely on wasm-unavailable without blanking out user text", () => {
    const html = renderToStaticMarkup(
      <LocalReaderPage
        initialText="日本語の勉強は楽しいです。"
        initialFallbackReason="wasm-unavailable"
      />,
    );

    expect(html).toContain('data-ocid="local_reader.fallback_notice"');
    expect(html).toContain("日本語");
    expect(html).toContain('data-lookup-token="日本語"');
  });

  it("renders raw <script> payloads strictly as escaped text with zero injected script elements", () => {
    const html = renderToStaticMarkup(
      <LocalReaderPage
        initialText="<script>alert(1)</script>日本語"
        initialFallbackReason="pack-missing"
      />,
    );

    expect(html).not.toMatch(/<script[\s>]/i);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain('data-lookup-token="日本語"');
  });

  it("renders annotated tokens with React JSX <ruby>, Adaptive Furigana, JLPT band, and PitchBadge", () => {
    const tokens: AnnotatedToken[] = [
      {
        token: {
          surface: "図書館",
          readingHiragana: "としょかん",
          baseForm: "図書館",
          pos: "名詞",
          hasKanji: true,
        },
        ruby: { base: "図書館", reading: "としょかん" },
        jlptBand: "n4",
        pitch: [2],
      },
      {
        token: {
          surface: "本",
          readingHiragana: "ほん",
          baseForm: "本",
          pos: "名詞",
          hasKanji: true,
        },
        ruby: { base: "本", reading: "ほん" },
        jlptBand: "n5",
      },
    ];

    const htmlAlways = renderToStaticMarkup(
      <LocalReaderReadingView
        text="図書館本"
        annotatedTokens={tokens}
        fallbackReason={null}
        furiganaMode="always"
        mastered={{ words: new Set(["本"]), kanjiChars: new Set(["本"]) }}
        showJlptColors={true}
        showPitch={true}
        onSelectWord={() => {}}
      />,
    );

    expect(htmlAlways).toContain("<ruby>図書館<rt>としょかん</rt></ruby>");
    expect(htmlAlways).toContain("<ruby>本<rt>ほん</rt></ruby>");
    expect(htmlAlways).toContain('data-jlpt-band="n4"');
    expect(htmlAlways).toContain('data-jlpt-band="n5"');
    expect(htmlAlways).toContain("[2]");

    const htmlAdaptive = renderToStaticMarkup(
      <LocalReaderReadingView
        text="図書館本"
        annotatedTokens={tokens}
        fallbackReason={null}
        furiganaMode="adaptive"
        mastered={{ words: new Set(["本"]), kanjiChars: new Set(["本"]) }}
        showJlptColors={false}
        showPitch={false}
        onSelectWord={() => {}}
      />,
    );

    expect(htmlAdaptive).toContain("<ruby>図書館<rt>としょかん</rt></ruby>");
    expect(htmlAdaptive).not.toContain("<rt>ほん</rt>");
  });

  it("prefers meta.entrySha256['pack.json'] over compressed meta.sha256 when loading tokenizer pack", async () => {
    const payload = new TextEncoder().encode('{"entries":[]}');
    const loaded = await loadTokenizerPackFromStore({
      getMeta: async () => ({
        packId: "tokenizer-wasm",
        version: "1.0.0",
        sha256: "a".repeat(64),
        entrySha256: { "pack.json": "b".repeat(64) },
        sizeBytes: 123,
        installedAt: "2026-12-05T00:00:00Z",
        storageBackend: "dexie",
      }),
      getEntryBlob: async (_id, key) =>
        key === "pack.json"
          ? new Blob([payload], { type: "application/json" })
          : null,
    });

    expect(loaded).not.toBeNull();
    expect(loaded?.expectedSha256).toBe("b".repeat(64));
    expect(loaded?.bytes).toEqual(payload);
  });
});
