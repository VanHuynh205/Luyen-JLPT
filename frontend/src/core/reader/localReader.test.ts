import type {
  UnifiedSearchHit,
  UnifiedSearchIndex,
} from "@/core/dictionary/search";
import { describe, expect, it } from "vitest";
import { annotateMorphemes, decodeReaderFileBytes } from "./localReader";
import { LOCAL_READER_LIMITS, type MorphemeToken } from "./tokenizerPort";

function makeStubIndex(
  entries: Record<string, UnifiedSearchHit[]>,
): UnifiedSearchIndex {
  return {
    search: () => [],
    lookupExact: (surface: string) => entries[surface] ?? [],
  };
}

describe("decodeReaderFileBytes (SEC-E12-01)", () => {
  it("accepts UTF-8 .txt and .md up to 512KB and 50,000 chars", () => {
    const bytes = new TextEncoder().encode("今日はいい天気ですね。");
    const txtRes = decodeReaderFileBytes(bytes, "bai-doc.txt");
    expect(txtRes.ok).toBe(true);
    if (txtRes.ok) expect(txtRes.value).toBe("今日はいい天気ですね。");

    const mdRes = decodeReaderFileBytes(bytes, "GHI-CHU.MD");
    expect(mdRes.ok).toBe(true);
    if (mdRes.ok) expect(mdRes.value).toBe("今日はいい天気ですね。");
  });

  it("rejects unsupported extensions, >512KB files, invalid UTF-8 bytes, and >50,000 chars", () => {
    const extRes = decodeReaderFileBytes(new Uint8Array([65]), "evil.html");
    expect(extRes.ok).toBe(false);
    if (!extRes.ok) expect(extRes.error.code).toBe("unsupported-ext");

    const exeRes = decodeReaderFileBytes(new Uint8Array([65]), "payload.exe");
    expect(exeRes.ok).toBe(false);
    if (!exeRes.ok) expect(exeRes.error.code).toBe("unsupported-ext");

    const bigRes = decodeReaderFileBytes(
      new Uint8Array(LOCAL_READER_LIMITS.maxFileBytes + 1),
      "big.txt",
    );
    expect(bigRes.ok).toBe(false);
    if (!bigRes.ok) expect(bigRes.error.code).toBe("file-too-large");

    const badUtf8 = decodeReaderFileBytes(
      new Uint8Array([0xff, 0xfe]),
      "bad.md",
    );
    expect(badUtf8.ok).toBe(false);
    if (!badUtf8.ok) expect(badUtf8.error.code).toBe("invalid-utf8");

    const tooLongBytes = new TextEncoder().encode(
      "a".repeat(LOCAL_READER_LIMITS.maxChars + 1),
    );
    const tooLongRes = decodeReaderFileBytes(tooLongBytes, "long.txt");
    expect(tooLongRes.ok).toBe(false);
    if (!tooLongRes.ok) expect(tooLongRes.error.code).toBe("text-too-long");
  });
});

describe("annotateMorphemes", () => {
  it("attaches ruby only for kanji tokens with distinct readings and enriches jlptBand and pitch from index", () => {
    const tokens: MorphemeToken[] = [
      {
        surface: "図書館",
        readingHiragana: "としょかん",
        baseForm: "図書館",
        pos: "名詞",
        hasKanji: true,
      },
      {
        surface: "へ",
        readingHiragana: "へ",
        baseForm: "へ",
        pos: "助詞",
        hasKanji: false,
      },
      {
        surface: "行き",
        readingHiragana: "いき",
        baseForm: "行く",
        pos: "動詞",
        jlpt: "n5",
        hasKanji: true,
      },
      {
        surface: "経験",
        readingHiragana: "けいけん",
        baseForm: "経験",
        pos: "名詞",
        jlpt: "n3",
        hasKanji: true,
      },
    ];

    const index = makeStubIndex({
      図書館: [
        {
          id: "v-toshokan",
          source: "minna-vocab",
          primary: "図書館",
          reading: "としょかん",
          meaning: "thư viện",
          pitch: [2],
          rankScore: 1000,
        },
      ],
      行く: [
        {
          id: "d-iku",
          source: "dict-ext",
          primary: "行く",
          reading: "いく",
          meaning: "đi",
          pitch: [0],
          rankScore: 400,
        },
      ],
    });

    const annotated = annotateMorphemes(tokens, index);
    expect(annotated).toHaveLength(4);

    expect(annotated[0]?.ruby).toEqual({
      base: "図書館",
      reading: "としょかん",
    });
    expect(annotated[0]?.jlptBand).toBe("n4");
    expect(annotated[0]?.pitch).toEqual([2]);

    expect(annotated[1]?.ruby).toBeUndefined();
    expect(annotated[1]?.jlptBand).toBe("none");
    expect(annotated[1]?.pitch).toBeUndefined();

    expect(annotated[2]?.ruby).toEqual({ base: "行き", reading: "いき" });
    expect(annotated[2]?.jlptBand).toBe("n5");
    expect(annotated[2]?.pitch).toEqual([0]);

    expect(annotated[3]?.jlptBand).toBe("n3-plus");
  });
});
