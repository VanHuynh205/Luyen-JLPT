import { describe, expect, it } from "vitest";
import {
  assertNoKanjiDictVn,
  buildHanVietReviewQueue,
  loadReviewedHanVietMap,
  parseKanjidic2Vietnamese,
  parseUnihanVietnamese,
} from "./hanviet-candidates";

describe("assertNoKanjiDictVn", () => {
  it("accepts clean source names", () => {
    expect(() =>
      assertNoKanjiDictVn([
        "unihan-kVietnamese",
        "kanjidic2-vietnam",
        "curriculum",
      ]),
    ).not.toThrow();
  });

  it("throws case-insensitively when any source references KanjiDictVN", () => {
    expect(() => assertNoKanjiDictVn(["KanjiDictVN"])).toThrow(/KanjiDictVN/i);
    expect(() =>
      assertNoKanjiDictVn(["unihan-kVietnamese", "kanjidictvn-export.json"]),
    ).toThrow(/KanjiDictVN/i);
    expect(() => assertNoKanjiDictVn(["kanji-dict-vn"])).toThrow(
      /KanjiDictVN/i,
    );
    expect(() => assertNoKanjiDictVn(["KANJI_DICT_VN"])).toThrow(
      /KanjiDictVN/i,
    );
  });
});

describe("parseUnihanVietnamese", () => {
  it("parses kVietnamese lines, handles multiple readings, and ignores comments and other fields", () => {
    const content = [
      "# Unihan_Readings.txt",
      "",
      "U+98DF\tkMandarin\tshí",
      "U+98DF\tkVietnamese\tthực",
      "U+884C\tkVietnamese\thành hàng hạnh",
      "U+898B\tkJapaneseOn\tケン",
      "U+898B\tkVietnamese\tkiến hiện kiến",
      "U+20000\tkVietnamese\tkhâu",
    ].join("\r\n");

    const map = parseUnihanVietnamese(content);

    expect(map.get("食")).toEqual(["thực"]);
    expect(map.get("行")).toEqual(["hành", "hàng", "hạnh"]);
    expect(map.get("見")).toEqual(["kiến", "hiện"]);
    expect(map.get(String.fromCodePoint(0x20000))).toEqual(["khâu"]);
    expect(map.size).toBe(4);
  });
});

describe("parseKanjidic2Vietnamese", () => {
  it("parses vietnam readings per character and ignores other reading types", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<kanjidic2>
  <character>
    <literal>食</literal>
    <reading_meaning>
      <rmgroup>
        <reading r_type="ja_on">ショク</reading>
        <reading r_type="vietnam">Thực</reading>
        <reading r_type="vietnam">tự</reading>
      </rmgroup>
    </reading_meaning>
  </character>
  <character>
    <literal>見</literal>
    <reading_meaning>
      <rmgroup>
        <reading r_type='vietnam'>kiến</reading>
        <reading r_type="vietnam">kiến</reading>
      </rmgroup>
    </reading_meaning>
  </character>
  <character>
    <literal>仮</literal>
    <reading_meaning>
      <rmgroup>
        <reading r_type="ja_on">カ</reading>
      </rmgroup>
    </reading_meaning>
  </character>
</kanjidic2>`;

    const map = parseKanjidic2Vietnamese(xml);

    expect(map.get("食")).toEqual(["Thực", "tự"]);
    expect(map.get("見")).toEqual(["kiến"]);
    expect(map.has("仮")).toBe(false);
    expect(map.size).toBe(2);
  });
});

describe("buildHanVietReviewQueue", () => {
  it("skips curriculumReviewed kanji, computes agreed via normalized comparison, and marks pending_review", () => {
    const unihanMap = parseUnihanVietnamese(
      [
        "U+98DF\tkVietnamese\tthực",
        "U+898B\tkVietnamese\tkiến",
        "U+884C\tkVietnamese\thành hàng",
        "U+66F8\tkVietnamese\tthư",
      ].join("\n"),
    );
    const kanjidic2Map = parseKanjidic2Vietnamese(`
<kanjidic2>
  <character><literal>食</literal><reading r_type="vietnam">THỰC</reading></character>
  <character><literal>見</literal><reading r_type="vietnam">kiến</reading></character>
  <character><literal>行</literal><reading r_type="vietnam">hành</reading></character>
  <character><literal>書</literal><reading r_type="vietnam">thư</reading></character>
</kanjidic2>`);

    const queue = buildHanVietReviewQueue({
      targetKanji: ["見", "食", "行", "未", "食"],
      curriculumReviewed: new Map([["見", "KIẾN"]]),
      unihanMap,
      kanjidic2Map,
      sourceNames: ["unihan-kVietnamese", "kanjidic2-vietnam"],
    });

    expect(queue).toEqual([
      {
        kanji: "食",
        codePoint: "U+98DF",
        unihanCandidates: ["thực"],
        kanjidic2Candidates: ["THỰC"],
        agreed: true,
        status: "pending_review",
      },
      {
        kanji: "行",
        codePoint: "U+884C",
        unihanCandidates: ["hành", "hàng"],
        kanjidic2Candidates: ["hành"],
        agreed: false,
        status: "pending_review",
      },
      {
        kanji: "未",
        codePoint: "U+672A",
        unihanCandidates: [],
        kanjidic2Candidates: [],
        agreed: false,
        status: "pending_review",
      },
    ]);
  });

  it("handles NFD vs NFC Vietnamese diacritics when computing agreed", () => {
    const nfc = "thực".normalize("NFC");
    const nfd = "thực".normalize("NFD");

    const queue = buildHanVietReviewQueue({
      targetKanji: ["食"],
      curriculumReviewed: new Map(),
      unihanMap: new Map([["食", [nfc]]]),
      kanjidic2Map: new Map([["食", [nfd]]]),
    });

    expect(queue[0]?.agreed).toBe(true);
  });

  it("fails fast if sourceNames references KanjiDictVN", () => {
    expect(() =>
      buildHanVietReviewQueue({
        targetKanji: ["食"],
        curriculumReviewed: new Map(),
        unihanMap: new Map(),
        kanjidic2Map: new Map(),
        sourceNames: ["unihan-kVietnamese", "KanjiDictVN"],
      }),
    ).toThrow(/KanjiDictVN/i);
  });
});

describe("loadReviewedHanVietMap", () => {
  it("loads strictly validated reviewed entries", () => {
    const map = loadReviewedHanVietMap([
      {
        kanji: "食",
        hanViet: "THỰC",
        status: "reviewed",
        reviewedBy: "reviewer-1",
        reviewedAt: "2026-12-09T09:00:00Z",
        sourceBasis: ["unihan-kVietnamese", "kanjidic2-vietnam"],
      },
      {
        kanji: "見",
        hanViet: "KIẾN",
        status: "reviewed",
        reviewedBy: "curriculum-editor",
        reviewedAt: "2026-12-09",
        sourceBasis: ["curriculum"],
      },
    ]);

    expect(map.size).toBe(2);
    expect(map.get("食")).toEqual({
      kanji: "食",
      hanViet: "THỰC",
      status: "reviewed",
      reviewedBy: "reviewer-1",
      reviewedAt: "2026-12-09T09:00:00Z",
      sourceBasis: ["unihan-kVietnamese", "kanjidic2-vietnam"],
    });
  });

  it("rejects non-array input", () => {
    expect(() => loadReviewedHanVietMap({})).toThrow();
  });

  it("rejects unreviewed or pending_review rows", () => {
    expect(() =>
      loadReviewedHanVietMap([
        {
          kanji: "食",
          hanViet: "THỰC",
          status: "pending_review",
          reviewedBy: "reviewer-1",
          reviewedAt: "2026-12-09T09:00:00Z",
          sourceBasis: ["unihan-kVietnamese"],
        },
      ]),
    ).toThrow(/reviewed/i);
  });

  it("rejects missing reviewedBy or invalid reviewedAt", () => {
    expect(() =>
      loadReviewedHanVietMap([
        {
          kanji: "食",
          hanViet: "THỰC",
          status: "reviewed",
          reviewedBy: "   ",
          reviewedAt: "2026-12-09T09:00:00Z",
          sourceBasis: ["unihan-kVietnamese"],
        },
      ]),
    ).toThrow(/reviewedBy/i);

    expect(() =>
      loadReviewedHanVietMap([
        {
          kanji: "食",
          hanViet: "THỰC",
          status: "reviewed",
          reviewedBy: "reviewer-1",
          reviewedAt: "not-a-date",
          sourceBasis: ["unihan-kVietnamese"],
        },
      ]),
    ).toThrow(/reviewedAt/i);
  });

  it("rejects KanjiDictVN in sourceBasis or extra source fields", () => {
    expect(() =>
      loadReviewedHanVietMap([
        {
          kanji: "食",
          hanViet: "THỰC",
          status: "reviewed",
          reviewedBy: "reviewer-1",
          reviewedAt: "2026-12-09T09:00:00Z",
          sourceBasis: ["KanjiDictVN"],
        },
      ]),
    ).toThrow(/KanjiDictVN/i);

    expect(() =>
      loadReviewedHanVietMap([
        {
          kanji: "食",
          hanViet: "THỰC",
          status: "reviewed",
          reviewedBy: "reviewer-1",
          reviewedAt: "2026-12-09T09:00:00Z",
          sourceBasis: ["curriculum"],
          source: "kanjidictvn",
        },
      ]),
    ).toThrow(/KanjiDictVN/i);
  });

  it("rejects unknown or empty sourceBasis", () => {
    expect(() =>
      loadReviewedHanVietMap([
        {
          kanji: "食",
          hanViet: "THỰC",
          status: "reviewed",
          reviewedBy: "reviewer-1",
          reviewedAt: "2026-12-09T09:00:00Z",
          sourceBasis: [],
        },
      ]),
    ).toThrow(/sourceBasis/i);

    expect(() =>
      loadReviewedHanVietMap([
        {
          kanji: "食",
          hanViet: "THỰC",
          status: "reviewed",
          reviewedBy: "reviewer-1",
          reviewedAt: "2026-12-09T09:00:00Z",
          sourceBasis: ["wiktionary-vi"],
        },
      ]),
    ).toThrow(/sourceBasis/i);
  });
});
