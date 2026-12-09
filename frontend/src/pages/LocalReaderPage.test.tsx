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

  it("renders annotated tokens with React JSX <ruby>, Adaptive Furigana, transparent level badges, legend note, and no <rt> for unknown kanji", () => {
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
        jlptBand: "curriculum",
        levelBadge: {
          kind: "curriculum",
          lesson: 26,
          label: "Bài 26 · Minna",
        },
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
        levelBadge: {
          kind: "tanos-estimate",
          level: "n5",
          label: "N5 ước tính (Tanos)",
        },
      },
      {
        token: {
          surface: "鬱",
          readingHiragana: "",
          baseForm: "鬱",
          pos: "名詞",
          hasKanji: true,
        },
        jlptBand: "none",
      },
    ];

    const htmlAlways = renderToStaticMarkup(
      <LocalReaderReadingView
        text="図書館本鬱"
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
    expect(htmlAlways).toContain('data-jlpt-band="curriculum"');
    expect(htmlAlways).toContain('data-level-source="curriculum"');
    expect(htmlAlways).toContain('title="Bài 26 · Minna"');
    expect(htmlAlways).toContain('data-jlpt-band="n5"');
    expect(htmlAlways).toContain('data-level-source="tanos-estimate"');
    expect(htmlAlways).toContain('title="N5 ước tính (Tanos)"');
    expect(htmlAlways).toContain('data-level-source="none"');
    expect(htmlAlways).toContain("[2]");
    // Legend separates neutral curriculum label vs Tanos estimate and notes Japan Foundation / JEES
    expect(htmlAlways).toContain("Giáo trình đang học");
    expect(htmlAlways).not.toContain("Giáo trình (Bài Minna)");
    expect(htmlAlways).toContain("Ước tính JLPT (Tanos)");
    expect(htmlAlways).toContain("Japan Foundation");
    expect(htmlAlways).toContain("JEES");
    expect(htmlAlways).toContain("2010");
    // Unknown Kanji must not render <ruby> or <rt>
    expect(htmlAlways).toContain('data-lookup-token="鬱"');
    expect(htmlAlways).not.toContain("<ruby>鬱");
    expect(htmlAlways).not.toContain("<rt></rt>");

    const htmlAdaptive = renderToStaticMarkup(
      <LocalReaderReadingView
        text="図書館本鬱"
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
    expect(loaded).toEqual({
      bytes: payload,
      expectedSha256: "b".repeat(64),
    });
  });

  it("loads installed wasm-bundle (lindera.wasm + dict.bin + optional compounds.json) as protocol v2", async () => {
    const wasmBytes = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ]);
    const dictBytes = new Uint8Array([1, 2, 3, 4]);
    const compoundsBytes = new TextEncoder().encode("[]");

    const loaded = await loadTokenizerPackFromStore({
      getMeta: async () => ({
        packId: "tokenizer-wasm",
        version: "0.5.0",
        sha256: "a".repeat(64),
        entrySha256: {
          "lindera.wasm": "1".repeat(64),
          "dict.bin": "2".repeat(64),
          "compounds.json": "3".repeat(64),
        },
        sizeBytes: 123,
        installedAt: "2026-12-09T00:00:00Z",
        storageBackend: "dexie",
      }),
      getEntryBlob: async (_id, key) => {
        if (key === "lindera.wasm") {
          return new Blob([wasmBytes], { type: "application/wasm" });
        }
        if (key === "dict.bin") {
          return new Blob([dictBytes], { type: "application/octet-stream" });
        }
        if (key === "compounds.json") {
          return new Blob([compoundsBytes], { type: "application/json" });
        }
        return null;
      },
    });

    expect(loaded).toEqual({
      protocolVersion: 2,
      bundle: {
        wasmBytes,
        expectedWasmSha256: "1".repeat(64),
        dictBytes,
        expectedDictSha256: "2".repeat(64),
        compoundsJsonBytes: compoundsBytes,
        expectedCompoundsSha256: "3".repeat(64),
      },
    });
  });

  it("fails closed when meta.entrySha256 declares compounds.json but compounds.json blob is missing (F-10)", async () => {
    const wasmBytes = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ]);
    const dictBytes = new Uint8Array([1, 2, 3, 4]);

    await expect(
      loadTokenizerPackFromStore({
        getMeta: async () => ({
          packId: "tokenizer-wasm",
          version: "0.5.0",
          sha256: "a".repeat(64),
          entrySha256: {
            "lindera.wasm": "1".repeat(64),
            "dict.bin": "2".repeat(64),
            "compounds.json": "3".repeat(64),
          },
          sizeBytes: 123,
          installedAt: "2026-12-09T00:00:00Z",
          storageBackend: "dexie",
        }),
        getEntryBlob: async (_id, key) => {
          if (key === "lindera.wasm") {
            return new Blob([wasmBytes], { type: "application/wasm" });
          }
          if (key === "dict.bin") {
            return new Blob([dictBytes], { type: "application/octet-stream" });
          }
          return null;
        },
      }),
    ).rejects.toThrow(/compounds\.json/i);
  });

  it("fails closed when meta.entrySha256 declares lindera.wasm but wasm blob is missing while dict.bin exists (#127)", async () => {
    const dictBytes = new Uint8Array([1, 2, 3, 4]);

    await expect(
      loadTokenizerPackFromStore({
        getMeta: async () => ({
          packId: "tokenizer-wasm",
          version: "0.5.0",
          sha256: "a".repeat(64),
          entrySha256: {
            "lindera.wasm": "1".repeat(64),
            "dict.bin": "2".repeat(64),
          },
          sizeBytes: 123,
          installedAt: "2026-12-09T00:00:00Z",
          storageBackend: "dexie",
        }),
        getEntryBlob: async (_id, key) =>
          key === "dict.bin"
            ? new Blob([dictBytes], { type: "application/octet-stream" })
            : null,
      }),
    ).rejects.toThrow(/lindera\.wasm/i);
  });
});
