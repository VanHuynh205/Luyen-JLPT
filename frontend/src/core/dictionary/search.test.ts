import { miniPack } from "@/core/content/__fixtures__/mini-pack";
import { describe, expect, it } from "vitest";
import { buildUnifiedSearchIndex } from "./search";
import type { DictEntry } from "./types";
import { validateDictPack } from "./validate";

describe("buildUnifiedSearchIndex", () => {
  it("ranks Minna curriculum hits ahead of optional dict-javi-core entries and works offline without ext pack", () => {
    const minnaFirst = buildUnifiedSearchIndex(miniPack, undefined);
    expect(minnaFirst.search(miniPack.vocabulary[0].word)[0]?.source).toBe(
      "minna-vocab",
    );

    const ext: DictEntry[] = [
      {
        id: "jmd-dup",
        word: miniPack.vocabulary[0].word,
        reading: miniPack.vocabulary[0].reading,
        readingNorm: miniPack.vocabulary[0].reading,
        sensesVi: [
          {
            text: miniPack.vocabulary[0].meaning,
            source: "jmdict-vi",
            license: "CC-BY-SA-4.0",
            reviewed: false,
          },
        ],
        pitch: [0],
        source: "jmdict-vi",
        license: "CC-BY-SA-4.0",
      },
    ];
    const combined = buildUnifiedSearchIndex(miniPack, ext);
    const hits = combined.search(miniPack.vocabulary[0].word);
    expect(hits[0]?.source).toBe("minna-vocab");
    expect(hits[0]?.lesson).toBe(miniPack.vocabulary[0].lesson);
    expect(hits[0]?.pitch).toEqual([0]);
  });

  it("supports kanji, compound, grammar, romaji, and exact lookup", () => {
    const index = buildUnifiedSearchIndex(miniPack, undefined);
    expect(
      index.lookupExact("見").some((h) => h.source === "minna-kanji"),
    ).toBe(true);
    expect(
      index.search("kengaku").some((h) => h.source === "minna-compound"),
    ).toBe(true);
    expect(
      index.search("xac nhan").some((h) => h.source === "minna-grammar"),
    ).toBe(true);
  });

  it("completes prefix & Vietnamese reverse lookup under 50ms on 30,000 entries", () => {
    const bigDict: DictEntry[] = Array.from({ length: 30_000 }, (_, i) => ({
      id: `jmd-${i}`,
      word: i === 29_999 ? "図書館" : `単語${i}`,
      reading: i === 29_999 ? "としょかん" : `たんご${i}`,
      readingNorm: i === 29_999 ? "としょかん" : `たんご${i}`,
      sensesVi: [
        {
          text: i === 29_999 ? "thư viện" : `nghĩa mẫu ${i}`,
          source: "jmdict-vi",
          license: "CC-BY-SA-4.0",
          reviewed: false,
        },
      ],
      source: "jmdict-vi",
      license: "CC-BY-SA-4.0",
    }));
    const index = buildUnifiedSearchIndex(miniPack, bigDict);
    const t0 = performance.now();
    const hits = index.search("thu vien", 20);
    const elapsed = performance.now() - t0;
    expect(hits.some((h) => h.primary === "図書館")).toBe(true);
    expect(elapsed).toBeLessThan(50);
  });

  it("searches both legacy v1 Vietnamese entries and v2 English-only entries cleanly", () => {
    const sha = "a".repeat(64);
    const v1Validated = validateDictPack({
      id: "dict-javi-core",
      version: "1.0.0",
      entryCount: 1,
      sha256: sha,
      auditedAt: "2026-12-08T00:00:00Z",
      qaSummary: {
        totalChecked: 1,
        rejectedCount: 0,
        minnaCrossCheckPassRate: 1,
      },
      entries: [
        {
          id: "v1-1",
          word: "図書館",
          reading: "としょかん",
          readingNorm: "としょかん",
          sensesVi: ["thư viện"],
          source: "jmdict-vi",
          license: "CC-BY-SA-4.0",
        },
      ],
    });
    expect(v1Validated.ok).toBe(true);
    if (!v1Validated.ok) return;

    const v2Validated = validateDictPack({
      id: "dict-javi-core",
      schemaVersion: 2,
      version: "2.0.0",
      entryCount: 1,
      sha256: sha,
      auditedAt: "2026-12-08T00:00:00Z",
      qaSummary: {
        totalChecked: 1,
        rejectedCount: 0,
        minnaCrossCheckPassRate: null,
        minnaCrossCheckStatus: "unmeasured",
      },
      entries: [
        {
          id: "v2-en-1",
          word: "桜",
          reading: "さくら",
          readingNorm: "さくら",
          sensesEn: [
            {
              text: "cherry blossom",
              source: "jmdict-en",
              license: "CC-BY-SA-4.0",
              reviewed: false,
            },
          ],
        },
      ],
    });
    expect(v2Validated.ok).toBe(true);
    if (!v2Validated.ok) return;

    const index = buildUnifiedSearchIndex(miniPack, [
      ...v1Validated.value.entries,
      ...v2Validated.value.entries,
    ]);

    const viHit = index.search("thu vien").find((h) => h.id === "v1-1");
    expect(viHit?.primary).toBe("図書館");
    expect(viHit?.meaning).toBe("thư viện");

    const enByWord = index.search("桜").find((h) => h.id === "v2-en-1");
    expect(enByWord?.meaning).toBe("cherry blossom");

    const enByMeaning = index
      .search("cherry blossom")
      .find((h) => h.id === "v2-en-1");
    expect(enByMeaning?.primary).toBe("桜");
    expect(enByMeaning?.meaning).toBe("cherry blossom");
  });

  it("ranks dict-ext exact (820/800) ahead of minna prefix (600) and applies +20 sensesVi tie-breaker", () => {
    const ext: DictEntry[] = [
      {
        id: "ext-en-exact",
        word: "けん",
        reading: "けん",
        readingNorm: "けん",
        sensesEn: [
          {
            text: "ticket; prefecture",
            source: "jmdict-en",
            license: "CC-BY-SA-4.0",
            reviewed: false,
          },
        ],
      },
      {
        id: "ext-vi-exact",
        word: "券",
        reading: "けん",
        readingNorm: "けん",
        sensesVi: [
          {
            text: "vé, phiếu",
            source: "tufs-vi",
            license: "CC-BY-4.0",
            reviewed: true,
          },
        ],
      },
      {
        id: "ext-vi-dup-minna",
        word: "見ます",
        reading: "みます",
        readingNorm: "みます",
        sensesVi: [
          {
            text: "xem",
            source: "tufs-vi",
            license: "CC-BY-4.0",
            reviewed: true,
          },
        ],
      },
      {
        id: "ext-en-dup-minna",
        word: "見ます",
        reading: "みます",
        readingNorm: "みます",
        sensesEn: [
          {
            text: "to see",
            source: "jmdict-en",
            license: "CC-BY-SA-4.0",
            reviewed: false,
          },
        ],
      },
    ];

    const index = buildUnifiedSearchIndex(miniPack, ext);

    // "けん" is exact for ext-vi-exact (820) and ext-en-exact (800),
    // and prefix for miniPack kanji "見" (けん · みる, 600) & compound "見学" (けんがく, 600).
    const hits = index.search("けん");
    expect(hits.map((h) => [h.id, h.rankScore])).toEqual([
      ["ext-vi-exact", 820],
      ["ext-en-exact", 800],
      ["kanji-1", 600],
      ["compound-1", 600],
    ]);

    // lookupExact uses 1000 (minna) > 820 (dict-ext vi) > 800 (dict-ext en)
    const exactHits = index.lookupExact("見ます");
    expect(exactHits.map((h) => [h.id, h.rankScore])).toEqual([
      ["vocab-1", 1000],
      ["ext-vi-dup-minna", 820],
      ["ext-en-dup-minna", 800],
    ]);

    // Prefix & contains ladder: dict-ext prefix (370/350) > minna contains (300) > dict-ext contains (170/150)
    const ladderIndex = buildUnifiedSearchIndex(miniPack, [
      {
        id: "ext-prefix-en",
        word: "がくせい",
        reading: "がくせい",
        readingNorm: "がくせい",
        sensesEn: [
          {
            text: "student",
            source: "jmdict-en",
            license: "CC-BY-SA-4.0",
            reviewed: false,
          },
        ],
      },
      {
        id: "ext-prefix-vi",
        word: "学習",
        reading: "がくしゅう",
        readingNorm: "がくしゅう",
        sensesVi: [
          {
            text: "học tập",
            source: "tufs-vi",
            license: "CC-BY-4.0",
            reviewed: true,
          },
        ],
      },
      {
        id: "ext-contains-en",
        word: "大学",
        reading: "だいがく",
        readingNorm: "だいがく",
        sensesEn: [
          {
            text: "university",
            source: "jmdict-en",
            license: "CC-BY-SA-4.0",
            reviewed: false,
          },
        ],
      },
      {
        id: "ext-contains-vi",
        word: "数学",
        reading: "すうがく",
        readingNorm: "すうがく",
        sensesVi: [
          {
            text: "toán học",
            source: "tufs-vi",
            license: "CC-BY-4.0",
            reviewed: true,
          },
        ],
      },
    ]);
    expect(ladderIndex.search("がく").map((h) => [h.id, h.rankScore])).toEqual([
      ["ext-prefix-vi", 370],
      ["ext-prefix-en", 350],
      ["compound-1", 300],
      ["ext-contains-vi", 170],
      ["ext-contains-en", 150],
    ]);
  });

  it("indexes English-only and bilingual v2 entries across Kanji, Kana, Romaji, and English with meaningLang and examples", () => {
    const ext: DictEntry[] = [
      {
        id: "en-only-1",
        word: "桜",
        reading: "さくら",
        readingNorm: "さくら",
        sensesEn: [
          {
            text: "cherry blossom",
            source: "jmdict-en",
            license: "CC-BY-SA-4.0",
            reviewed: false,
          },
        ],
      },
      {
        id: "bilingual-1",
        word: "図書館",
        reading: "としょかん",
        readingNorm: "としょかん",
        sensesVi: [
          {
            text: "thư viện",
            source: "tufs-vi",
            license: "CC-BY-4.0",
            reviewed: true,
          },
        ],
        sensesEn: [
          {
            text: "library",
            source: "jmdict-en",
            license: "CC-BY-SA-4.0",
            reviewed: false,
          },
        ],
        examples: [
          {
            ja: "図書館で本を読みます。",
            vi: "Tôi đọc sách ở thư viện.",
            source: "talpco",
            license: "CC-BY-4.0",
            sentenceId: "talpco-1",
          },
        ],
      },
    ];

    const index = buildUnifiedSearchIndex(miniPack, ext);

    for (const q of ["桜", "さくら", "sakura", "cherry blossom"]) {
      const hit = index.search(q).find((h) => h.id === "en-only-1");
      expect(hit, `query "${q}" should match en-only-1`).toBeDefined();
      expect(hit?.meaningLang).toBe("en");
      expect(hit?.sensesEn).toHaveLength(1);
      expect(hit?.sensesVi).toBeUndefined();
    }

    // Bilingual entry is searchable by both Vietnamese and English glosses
    const byEn = index.search("library").find((h) => h.id === "bilingual-1");
    expect(byEn?.meaningLang).toBe("vi");
    expect(byEn?.meaning).toBe("thư viện");
    expect(byEn?.sensesVi).toHaveLength(1);
    expect(byEn?.sensesEn).toHaveLength(1);
    expect(byEn?.examples).toHaveLength(1);

    // Minna hits always have meaningLang: "vi"
    const minnaHit = index.search("見ます").find((h) => h.id === "vocab-1");
    expect(minnaHit?.meaningLang).toBe("vi");
  });

  it("forwards jlpt and jlptSource only when jlptSource is 'tanos'", () => {
    const ext: DictEntry[] = [
      {
        id: "with-tanos",
        word: "準備",
        reading: "じゅんび",
        readingNorm: "じゅんび",
        jlpt: "n4",
        jlptSource: "tanos",
        sensesVi: [
          {
            text: "chuẩn bị",
            source: "tufs-vi",
            license: "CC-BY-4.0",
            reviewed: true,
          },
        ],
      },
      {
        id: "without-tanos",
        word: "練習",
        reading: "れんしゅう",
        readingNorm: "れんしゅう",
        jlpt: "n4",
        sensesVi: [
          {
            text: "luyện tập",
            source: "tufs-vi",
            license: "CC-BY-4.0",
            reviewed: true,
          },
        ],
      },
    ];

    const index = buildUnifiedSearchIndex(miniPack, ext);

    const attributed = index.search("準備").find((h) => h.id === "with-tanos");
    expect(attributed?.jlpt).toBe("n4");
    expect(attributed?.jlptSource).toBe("tanos");

    const unattributed = index
      .search("練習")
      .find((h) => h.id === "without-tanos");
    expect(unattributed?.jlpt).toBeUndefined();
    expect(unattributed?.jlptSource).toBeUndefined();
  });

  it("keeps homograph pitch distinct for 開く|あく vs 開く|ひらく and normalizes lookup keys", () => {
    const packWithHomographs = {
      ...miniPack,
      vocabulary: [
        ...miniPack.vocabulary,
        {
          id: "vocab-aku",
          word: "開く",
          reading: "あく",
          meaning: "mở (tự động từ)",
          lesson: 29,
          section: "từ chính" as const,
        },
        {
          id: "vocab-hiraku",
          word: "開く",
          reading: "ひらく",
          meaning: "mở ra",
          lesson: 35,
          section: "từ chính" as const,
        },
      ],
    };
    const ext: DictEntry[] = [
      {
        id: "ext-aku",
        word: "開く",
        reading: "アク",
        readingNorm: "あく",
        pitch: [0],
        sensesVi: [
          {
            text: "mở (tự động từ)",
            source: "tufs-vi",
            license: "CC-BY-4.0",
            reviewed: true,
          },
        ],
      },
      {
        id: "ext-hiraku",
        word: "開く",
        reading: "ひらく",
        readingNorm: "ひらく",
        pitch: [2],
        sensesVi: [
          {
            text: "mở ra",
            source: "tufs-vi",
            license: "CC-BY-4.0",
            reviewed: true,
          },
        ],
      },
    ];

    const index = buildUnifiedSearchIndex(packWithHomographs, ext);
    const akuHits = index.search("開く", 10, "あく");
    const hirakuHits = index.search("開く", 10, "ひらく");

    const minnaAku = akuHits.find((h) => h.id === "vocab-aku");
    const minnaHiraku = hirakuHits.find((h) => h.id === "vocab-hiraku");
    expect(minnaAku?.pitch).toEqual([0]);
    expect(minnaHiraku?.pitch).toEqual([2]);
  });

  it("attaches ext pitch to Katakana curriculum vocab when ext reading is Hiragana (ボランティア / ぼらんてぃあ)", () => {
    const packWithKatakana = {
      ...miniPack,
      vocabulary: [
        ...miniPack.vocabulary,
        {
          id: "vocab-volunteer",
          word: "ボランティア",
          reading: "ボランティア",
          meaning: "tình nguyện viên",
          lesson: 26,
          section: "từ chính" as const,
        },
      ],
    };
    const ext: DictEntry[] = [
      {
        id: "ext-volunteer",
        word: "ボランティア",
        reading: "ぼらんてぃあ",
        readingNorm: "ぼらんてぃあ",
        pitch: [2],
        sensesVi: [
          {
            text: "tình nguyện viên",
            source: "tufs-vi",
            license: "CC-BY-4.0",
            reviewed: true,
          },
        ],
      },
    ];

    const index = buildUnifiedSearchIndex(packWithKatakana, ext);
    const vocabHit = index
      .search("ボランティア")
      .find((h) => h.id === "vocab-volunteer");
    expect(vocabHit?.pitch).toEqual([2]);
  });

  it("forwards hanVietStatus and only indexes/exposes dict-ext hanViet when reviewed", () => {
    const ext: DictEntry[] = [
      {
        id: "ext-hv-reviewed",
        word: "図書館",
        reading: "としょかん",
        readingNorm: "としょかん",
        hanViet: "ĐỒ THƯ QUÁN",
        hanVietStatus: "reviewed",
        sensesVi: [
          {
            text: "thư viện",
            source: "tufs-vi",
            license: "CC-BY-4.0",
            reviewed: true,
          },
        ],
      },
      {
        id: "ext-hv-legacy",
        word: "食べる",
        reading: "たべる",
        readingNorm: "たべる",
        hanViet: "THỰC PHẨM GIẢ",
        hanVietStatus: "legacy-unverified",
        sensesVi: [
          {
            text: "ăn",
            source: "jmdict-vi",
            license: "CC-BY-SA-4.0",
            reviewed: false,
          },
        ],
      },
      {
        id: "ext-hv-unmarked",
        word: "大人",
        reading: "おとな",
        readingNorm: "おとな",
        hanViet: "ĐẠI NHÂN GIẢ",
        sensesVi: [
          {
            text: "người lớn",
            source: "jmdict-vi",
            license: "CC-BY-SA-4.0",
            reviewed: false,
          },
        ],
      },
    ];

    const index = buildUnifiedSearchIndex(miniPack, ext);
    const reviewed = index
      .search("図書館")
      .find((h) => h.id === "ext-hv-reviewed");
    const legacy = index.search("食べる").find((h) => h.id === "ext-hv-legacy");
    const unmarked = index
      .search("大人")
      .find((h) => h.id === "ext-hv-unmarked");

    expect(reviewed?.hanVietStatus).toBe("reviewed");
    expect(reviewed?.hanViet).toBe("ĐỒ THƯ QUÁN");
    expect(
      index.search("do thu quan").some((h) => h.id === "ext-hv-reviewed"),
    ).toBe(true);

    // Unverified/omitted dict-ext entries hide hanViet and are not searchable by it,
    // while keeping reading & meaning searchable.
    expect(legacy?.hanVietStatus).toBe("legacy-unverified");
    expect(legacy?.hanViet).toBeUndefined();
    expect(legacy?.meaning).toBe("ăn");
    expect(
      index.search("thuc pham gia").some((h) => h.id === "ext-hv-legacy"),
    ).toBe(false);
    expect(index.search("たべる").some((h) => h.id === "ext-hv-legacy")).toBe(
      true,
    );

    expect(unmarked?.hanViet).toBeUndefined();
    expect(
      index.search("dai nhan gia").some((h) => h.id === "ext-hv-unmarked"),
    ).toBe(false);
    expect(
      index.search("nguoi lon").some((h) => h.id === "ext-hv-unmarked"),
    ).toBe(true);
  });

  it("sets curriculumLabel according to personal Minna N4, open-sample N4/N3, or personal N3 pack", () => {
    const minnaIndex = buildUnifiedSearchIndex({
      ...miniPack,
      kanji: [
        ...miniPack.kanji,
        {
          ...miniPack.kanji[0],
          id: "kanji-no-lesson",
          kanji: "山",
          lessons: [],
        },
      ],
    });
    expect(
      minnaIndex.search("見ます").find((h) => h.id === "vocab-1")
        ?.curriculumLabel,
    ).toBe("Bài 26 · Minna");
    expect(
      minnaIndex.search("山").find((h) => h.id === "kanji-no-lesson")
        ?.curriculumLabel,
    ).toBe("Giáo trình Minna");

    const openN4Index = buildUnifiedSearchIndex({
      ...miniPack,
      vocabulary: [
        {
          id: "open-n4-v1",
          word: "開く",
          reading: "あく",
          meaning: "mở",
          lesson: 1,
          section: "từ chính" as const,
        },
      ],
      kanji: [
        {
          ...miniPack.kanji[0],
          id: "open-n4-k1",
          lessons: [],
        },
      ],
    });
    expect(
      openN4Index.search("開く").find((h) => h.id === "open-n4-v1")
        ?.curriculumLabel,
    ).toBe("Bài 1 · Mẫu mở N4");
    expect(
      openN4Index.search("見").find((h) => h.id === "open-n4-k1")
        ?.curriculumLabel,
    ).toBe("Mẫu mở N4");

    const openN3Index = buildUnifiedSearchIndex({
      ...miniPack,
      manifest: { ...miniPack.manifest, level: "n3" as const },
      vocabulary: [
        {
          id: "open-n3-v1",
          word: "経験",
          reading: "けいけん",
          meaning: "kinh nghiệm",
          lesson: 1,
          section: "từ chính" as const,
        },
      ],
      kanji: [
        {
          ...miniPack.kanji[0],
          id: "open-n3-k1",
          lessons: [],
        },
      ],
    });
    expect(
      openN3Index.search("経験").find((h) => h.id === "open-n3-v1")
        ?.curriculumLabel,
    ).toBe("Bài 1 · Mẫu mở N3");
    expect(
      openN3Index.search("見").find((h) => h.id === "open-n3-k1")
        ?.curriculumLabel,
    ).toBe("Mẫu mở N3");

    const personalN3Index = buildUnifiedSearchIndex({
      ...miniPack,
      manifest: { ...miniPack.manifest, level: "n3" as const },
      vocabulary: [
        {
          id: "n3-v1",
          word: "経験",
          reading: "けいけん",
          meaning: "kinh nghiệm",
          lesson: 2,
          section: "từ chính" as const,
        },
      ],
      kanji: [
        {
          ...miniPack.kanji[0],
          id: "n3-k1",
          lessons: [],
        },
      ],
    });
    expect(
      personalN3Index.search("経験").find((h) => h.id === "n3-v1")
        ?.curriculumLabel,
    ).toBe("Bài 2 · Giáo trình N3");
    expect(
      personalN3Index.search("見").find((h) => h.id === "n3-k1")
        ?.curriculumLabel,
    ).toBe("Giáo trình N3");
  });

  it("prioritizes exact (primary, preferredReading) matches before truncating to limit", () => {
    const readings = [
      "なま",
      "き",
      "う",
      "い",
      "は",
      "お",
      "せい",
      "しょう",
    ] as const;
    const ext: DictEntry[] = readings.map((reading, i) => ({
      id: `sei-${i}`,
      word: "生",
      reading,
      readingNorm: reading,
      sensesVi: [
        {
          text: `nghĩa ${reading}`,
          source: "tufs-vi",
          license: "CC-BY-4.0",
          reviewed: true,
        },
      ],
    }));

    const index = buildUnifiedSearchIndex(miniPack, ext);

    // Without preferredReading, limit=6 drops the 7th hit ("せい")
    const withoutPref = index.search("生", 6);
    expect(withoutPref).toHaveLength(6);
    expect(withoutPref.some((h) => h.id === "sei-6")).toBe(false);

    // With preferredReading (including katakana form "セイ"), the 7th hit is boosted to index 0
    const withPref = index.search("生", 6, "セイ");
    expect(withPref).toHaveLength(6);
    expect(withPref[0]?.id).toBe("sei-6");
    expect(withPref[0]?.reading).toBe("せい");
    expect(withPref[0]?.rankScore).toBeGreaterThan(withPref[1]?.rankScore ?? 0);

    // Katakana readingNorm in dict entry ("セイ") is normalized so hiragana preferredReading ("せい") still matches
    const katakanaNormExt: DictEntry[] = ext.map((entry) =>
      entry.id === "sei-6"
        ? { ...entry, reading: "セイ", readingNorm: "セイ" }
        : entry,
    );
    const katakanaIndex = buildUnifiedSearchIndex(miniPack, katakanaNormExt);
    const withKatakanaNorm = katakanaIndex.search("生", 6, "せい");
    expect(withKatakanaNorm).toHaveLength(6);
    expect(withKatakanaNorm[0]?.id).toBe("sei-6");
    expect(withKatakanaNorm[0]?.rankScore).toBeGreaterThan(
      withKatakanaNorm[1]?.rankScore ?? 0,
    );
  });

  it("meets p95 < 50ms across 50 diverse queries on 42,000 entries", () => {
    const bigDict: DictEntry[] = Array.from({ length: 42_000 }, (_, i) => {
      if (i === 41_995) {
        return {
          id: "bench-kanji",
          word: "図書館",
          reading: "としょかん",
          readingNorm: "としょかん",
          jlpt: "n5" as const,
          jlptSource: "tanos" as const,
          sensesVi: [
            {
              text: "thư viện công cộng",
              source: "tufs-vi" as const,
              license: "CC-BY-4.0" as const,
              reviewed: true,
            },
          ],
          sensesEn: [
            {
              text: "public library",
              source: "jmdict-en" as const,
              license: "CC-BY-SA-4.0" as const,
              reviewed: false,
            },
          ],
        };
      }
      if (i === 41_996) {
        return {
          id: "bench-en",
          word: "桜並木",
          reading: "さくらなみき",
          readingNorm: "さくらなみき",
          sensesEn: [
            {
              text: "row of cherry trees",
              source: "jmdict-en" as const,
              license: "CC-BY-SA-4.0" as const,
              reviewed: false,
            },
          ],
        };
      }
      const isVi = i % 3 !== 0;
      return {
        id: `jmd-${i}`,
        word: `語彙${i}`,
        reading: `ごい${i}`,
        readingNorm: `ごい${i}`,
        ...(isVi
          ? {
              sensesVi: [
                {
                  text: `nghĩa mẫu số ${i}`,
                  source: "jmdict-vi" as const,
                  license: "CC-BY-SA-4.0" as const,
                  reviewed: false,
                },
              ],
            }
          : {
              sensesEn: [
                {
                  text: `sample english gloss ${i}`,
                  source: "jmdict-en" as const,
                  license: "CC-BY-SA-4.0" as const,
                  reviewed: false,
                },
              ],
            }),
      };
    });

    const index = buildUnifiedSearchIndex(miniPack, bigDict);

    const queries = [
      // Exact (kanji, kana, romaji)
      "図書館",
      "としょかん",
      "toshokan",
      "見ます",
      "みます",
      "mimasu",
      "見学",
      "けんがく",
      "kengaku",
      "桜並木",
      "さくらなみき",
      "sakuranamiki",
      "語彙100",
      "ごい100",
      "語彙41000",
      // Prefix (kanji, kana, romaji, hanViet)
      "図書",
      "としょ",
      "tosho",
      "語彙1",
      "ごい1",
      "goi",
      "さくら",
      "sakura",
      "けん",
      "ken",
      "ki",
      "見",
      "み",
      "語彙419",
      "ごい419",
      // Contains (Vietnamese, English, kanji, kana)
      "thu vien",
      "cong cong",
      "public library",
      "cherry trees",
      "row of cherry",
      "tham quan",
      "xac nhan",
      "nghia mau so 4199",
      "sample english gloss 4199",
      "図書館",
      "並木",
      "なみき",
      "mau so 20000",
      "gloss 30000",
      "vien",
      // Misses (worst-case full scan)
      "nonexistentqueryalpha",
      "khongtontaitrongtudien",
      "存在しない単語",
      "そんざいしない",
      "zzzzzzzz",
    ];
    expect(queries).toHaveLength(50);

    // Warm up JIT slightly on 2 queries
    index.search("図書館", 20);
    index.search("thu vien", 20);

    const durationsMs: number[] = [];
    for (const q of queries) {
      const t0 = performance.now();
      index.search(q, 20);
      durationsMs.push(performance.now() - t0);
    }

    durationsMs.sort((a, b) => a - b);
    const p50 = durationsMs[Math.floor(durationsMs.length * 0.5)] ?? 0;
    const p95 = durationsMs[Math.ceil(durationsMs.length * 0.95) - 1] ?? 0;
    const max = durationsMs[durationsMs.length - 1] ?? 0;
    console.info(
      `[search-bench 42k x 50] p50=${p50.toFixed(2)}ms p95=${p95.toFixed(2)}ms max=${max.toFixed(2)}ms`,
    );
    expect(p95).toBeLessThan(50);
  });
});
