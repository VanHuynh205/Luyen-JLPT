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
  it("resolves curriculum Minna badges, Tanos estimates, unverified dict-ext as none, and omits ruby for unknown kanji", () => {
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
        hasKanji: true,
      },
      {
        surface: "経験",
        readingHiragana: "けいけん",
        baseForm: "経験",
        pos: "名詞",
        hasKanji: true,
      },
      {
        surface: "未検証",
        readingHiragana: "みけんしょう",
        baseForm: "未検証",
        pos: "名詞",
        hasKanji: true,
      },
      {
        surface: "鬱",
        readingHiragana: "",
        baseForm: "鬱",
        pos: "名詞",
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
          lesson: 26,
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
          jlpt: "n5",
          jlptSource: "tanos",
          pitch: [0],
          rankScore: 400,
        },
      ],
      経験: [
        {
          id: "d-keiken",
          source: "dict-ext",
          primary: "経験",
          reading: "けいけん",
          meaning: "kinh nghiệm",
          jlpt: "n3",
          jlptSource: "tanos",
          rankScore: 400,
        },
      ],
      未検証: [
        {
          id: "d-unverified",
          source: "dict-ext",
          primary: "未検証",
          reading: "みけんしょう",
          meaning: "chưa kiểm chứng",
          jlpt: "n4",
          rankScore: 400,
        },
      ],
    });

    const annotated = annotateMorphemes(tokens, index);
    expect(annotated).toHaveLength(6);

    expect(annotated[0]?.ruby).toEqual({
      base: "図書館",
      reading: "としょかん",
    });
    expect(annotated[0]?.jlptBand).toBe("curriculum");
    expect(annotated[0]?.levelBadge).toEqual({
      kind: "curriculum",
      lesson: 26,
      label: "Bài 26 · Minna",
    });
    expect(annotated[0]?.pitch).toEqual([2]);

    expect(annotated[1]?.ruby).toBeUndefined();
    expect(annotated[1]?.jlptBand).toBe("none");
    expect(annotated[1]?.levelBadge).toBeUndefined();
    expect(annotated[1]?.pitch).toBeUndefined();

    expect(annotated[2]?.ruby).toEqual({ base: "行き", reading: "いき" });
    expect(annotated[2]?.jlptBand).toBe("n5");
    expect(annotated[2]?.levelBadge).toEqual({
      kind: "tanos-estimate",
      level: "n5",
      label: "N5 ước tính (Tanos)",
    });
    // Conjugated surface reading (いき) differs from baseForm hit reading (いく): suppress dictionary-form pitch
    expect(annotated[2]?.pitch).toBeUndefined();

    expect(annotated[3]?.jlptBand).toBe("n3-plus");
    expect(annotated[3]?.levelBadge).toEqual({
      kind: "tanos-estimate",
      level: "n3",
      label: "N3 ước tính (Tanos)",
    });

    // dict-ext without jlptSource === "tanos" must resolve to none (no forced n3-plus)
    expect(annotated[4]?.jlptBand).toBe("none");
    expect(annotated[4]?.levelBadge).toBeUndefined();

    // Unknown Kanji with empty readingHiragana omits ruby
    expect(annotated[5]?.ruby).toBeUndefined();
    expect(annotated[5]?.jlptBand).toBe("none");
    expect(annotated[5]?.levelBadge).toBeUndefined();
  });

  it("uses fallback Minna label when curriculum hit has no lesson", () => {
    const tokens: MorphemeToken[] = [
      {
        surface: "日本",
        readingHiragana: "にほん",
        baseForm: "日本",
        pos: "名詞",
        hasKanji: true,
      },
    ];
    const index = makeStubIndex({
      日本: [
        {
          id: "k-nihon",
          source: "minna-compound",
          primary: "日本",
          reading: "にほん",
          meaning: "Nhật Bản",
          rankScore: 900,
        },
      ],
    });

    const annotated = annotateMorphemes(tokens, index);
    expect(annotated[0]?.jlptBand).toBe("curriculum");
    expect(annotated[0]?.levelBadge).toEqual({
      kind: "curriculum",
      label: "Giáo trình Minna",
    });
  });

  it("matches pitch and level by (word, reading) pair so homographs 開く|あく and 開く|ひらく never cross-contaminate", () => {
    const index = makeStubIndex({
      開く: [
        {
          id: "d-hiraku",
          source: "dict-ext",
          primary: "開く",
          reading: "ひらく",
          meaning: "mở ra",
          jlpt: "n4",
          jlptSource: "tanos",
          pitch: [2],
          rankScore: 400,
        },
        {
          id: "v-aku",
          source: "minna-vocab",
          primary: "開く",
          reading: "あく",
          meaning: "mở (tự động từ)",
          lesson: 29,
          pitch: [0],
          rankScore: 1000,
        },
      ],
    });

    const tokens: MorphemeToken[] = [
      {
        surface: "開く",
        readingHiragana: "あく",
        baseForm: "開く",
        pos: "動詞",
        hasKanji: true,
      },
      {
        surface: "開く",
        readingHiragana: "ひらく",
        baseForm: "開く",
        pos: "動詞",
        hasKanji: true,
      },
      {
        surface: "開く",
        readingHiragana: "あける",
        baseForm: "開く",
        pos: "動詞",
        hasKanji: true,
      },
    ];

    const annotated = annotateMorphemes(tokens, index);

    expect(annotated[0]?.pitch).toEqual([0]);
    expect(annotated[0]?.jlptBand).toBe("curriculum");
    expect(annotated[0]?.levelBadge).toEqual({
      kind: "curriculum",
      lesson: 29,
      label: "Bài 29 · Minna",
    });

    expect(annotated[1]?.pitch).toEqual([2]);
    expect(annotated[1]?.jlptBand).toBe("n4");
    expect(annotated[1]?.levelBadge).toEqual({
      kind: "tanos-estimate",
      level: "n4",
      label: "N4 ước tính (Tanos)",
    });

    // Unmatched reading for homograph must not inherit pitch or level from other readings
    expect(annotated[2]?.pitch).toBeUndefined();
    expect(annotated[2]?.jlptBand).toBe("none");
    expect(annotated[2]?.levelBadge).toBeUndefined();
  });

  it("matches Katakana vocab readings kana-insensitively against worker Hiragana readings (F-09)", () => {
    const tokens: MorphemeToken[] = [
      {
        surface: "ボランティア",
        readingHiragana: "ぼらんてぃあ",
        baseForm: "ボランティア",
        pos: "名詞",
        hasKanji: false,
      },
    ];
    const index = makeStubIndex({
      ボランティア: [
        {
          id: "vocab-TV-26-14",
          source: "minna-vocab",
          primary: "ボランティア",
          reading: "ボランティア",
          meaning: "tình nguyện viên",
          lesson: 26,
          pitch: [2],
          rankScore: 1000,
        },
      ],
    });

    const annotated = annotateMorphemes(tokens, index);
    expect(annotated[0]?.jlptBand).toBe("curriculum");
    expect(annotated[0]?.levelBadge).toEqual({
      kind: "curriculum",
      lesson: 26,
      label: "Bài 26 · Minna",
    });
    expect(annotated[0]?.pitch).toEqual([2]);
  });

  it("prefers hit.curriculumLabel over default Minna label for open-sample / N3 packs (F-08)", () => {
    const tokens: MorphemeToken[] = [
      {
        surface: "経験",
        readingHiragana: "けいけん",
        baseForm: "経験",
        pos: "名詞",
        hasKanji: true,
      },
    ];
    const index = makeStubIndex({
      経験: [
        {
          id: "open-n3-v001",
          source: "minna-vocab",
          primary: "経験",
          reading: "けいけん",
          meaning: "kinh nghiệm",
          lesson: 1,
          curriculumLabel: "Bài 1 · Mẫu mở N3",
          rankScore: 1000,
        } as UnifiedSearchHit,
      ],
    });

    const annotated = annotateMorphemes(tokens, index);
    expect(annotated[0]?.jlptBand).toBe("curriculum");
    expect(annotated[0]?.levelBadge).toEqual({
      kind: "curriculum",
      lesson: 1,
      label: "Bài 1 · Mẫu mở N3",
    });
  });

  it("suppresses dictionary-form hit pitch when baseForm fallback reading differs from conjugated surface (F-05)", () => {
    const tokens: MorphemeToken[] = [
      {
        surface: "見ません",
        readingHiragana: "みません",
        baseForm: "見る",
        pos: "動詞",
        hasKanji: true,
      },
    ];
    const index = makeStubIndex({
      見る: [
        {
          id: "d-miru",
          source: "dict-ext",
          primary: "見る",
          reading: "みる",
          meaning: "xem, nhìn",
          jlpt: "n5",
          jlptSource: "tanos",
          pitch: [1],
          rankScore: 400,
        },
      ],
    });

    const annotated = annotateMorphemes(tokens, index);
    expect(annotated[0]?.jlptBand).toBe("n5");
    expect(annotated[0]?.levelBadge).toEqual({
      kind: "tanos-estimate",
      level: "n5",
      label: "N5 ước tính (Tanos)",
    });
    expect(annotated[0]?.pitch).toBeUndefined();
  });
});
