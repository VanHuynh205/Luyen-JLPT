import { describe, expect, it } from "vitest";
import {
  type PitchEntry,
  computePitchContour,
  extractPitchDownsteps,
  normalizePitchLookupKey,
  parsePitchEntry,
  splitMorae,
} from "./pitch";

describe("Japanese pitch accent contour", () => {
  it("groups small yoon kana with preceding mora while keeping sokuon separate", () => {
    expect(splitMorae("きょう")).toEqual(["きょ", "う"]);
    expect(splitMorae("がっこう")).toEqual(["が", "っ", "こ", "う"]);
    expect(splitMorae("パーティー")).toEqual(["パ", "ー", "ティ", "ー"]);
  });

  it("computes heiban (0), atamadaka (1), and nakadaka (2) contours", () => {
    expect(computePitchContour("たべる", 2)).toEqual([
      { mora: "た", high: false, dropAfter: false },
      { mora: "べ", high: true, dropAfter: true },
      { mora: "る", high: false, dropAfter: false },
    ]);
    expect(computePitchContour("さくら", 0).map((m) => m.high)).toEqual([
      false,
      true,
      true,
    ]);
    expect(computePitchContour("いのち", 1).map((m) => m.high)).toEqual([
      true,
      false,
      false,
    ]);
    expect(computePitchContour("いのち", 1)[0]?.dropAfter).toBe(true);
  });

  it("handles odaka (downstep == mora count) and single-mora words", () => {
    expect(computePitchContour("おとこ", 3)).toEqual([
      { mora: "お", high: false, dropAfter: false },
      { mora: "と", high: true, dropAfter: false },
      { mora: "こ", high: true, dropAfter: true },
    ]);
    expect(computePitchContour("き", 1)).toEqual([
      { mora: "き", high: true, dropAfter: true },
    ]);
    expect(computePitchContour("き", 0)).toEqual([
      { mora: "き", high: false, dropAfter: false },
    ]);
  });

  it("normalizes pitch lookup keys with NFKC, strips textbook markers, converts non-loanword reading Katakana to Hiragana, and preserves Katakana loanwords", () => {
    expect(normalizePitchLookupKey("～見ます (を)", "みます")).toBe(
      "見ます|みます",
    );
    expect(normalizePitchLookupKey("開く", "アク")).toBe("開く|あく");
    expect(normalizePitchLookupKey("開く", "ひらく")).toBe("開く|ひらく");
    expect(normalizePitchLookupKey("～見ます (を)", "ミマス")).toBe(
      "見ます|みます",
    );
    expect(normalizePitchLookupKey("コーヒー", "コーヒー")).toBe(
      "コーヒー|コーヒー",
    );
    expect(normalizePitchLookupKey("ｺｰﾋｰ", "ｺｰﾋｰ")).toBe("コーヒー|コーヒー");
    expect(normalizePitchLookupKey("ボランティア", "ぼらんてぃあ")).toBe(
      "ボランティア|ボランティア",
    );
    expect(
      normalizePitchLookupKey("〜会います（に）", "　〜あいます［に］　"),
    ).toBe("会います|あいます");
    expect(normalizePitchLookupKey("~食べる [を] ~", "たべる (が)")).toBe(
      "食べる|たべる",
    );
  });

  it("returns empty contour when downstep is out of range instead of clamping to heiban", () => {
    expect(computePitchContour("はし", 99)).toEqual([]);
    expect(computePitchContour("はし", -1)).toEqual([]);
    expect(computePitchContour("はし", 3)).toEqual([]);
    expect(computePitchContour("はし", 1.5)).toEqual([]);
    expect(computePitchContour("はし", Number.NaN)).toEqual([]);
    expect(computePitchContour("", 0)).toEqual([]);
  });

  it("parses both legacy number[] and structured PitchEntry safely", () => {
    expect(parsePitchEntry([2, 0])).toEqual({
      downsteps: [2, 0],
      source: "kanjium",
      matchType: "exact",
    });

    const structured: PitchEntry = {
      downsteps: [1],
      source: "kanjium",
      matchType: "dictionary-form",
      dictWord: "見る",
      dictReading: "みる",
    };
    expect(parsePitchEntry(structured)).toEqual(structured);

    expect(
      parsePitchEntry({
        downsteps: [3],
        source: "ojad-masu",
        matchType: "exact",
      }),
    ).toEqual({
      downsteps: [3],
      source: "ojad-masu",
      matchType: "exact",
    });

    expect(extractPitchDownsteps([2, 0])).toEqual([2, 0]);
    expect(extractPitchDownsteps(structured)).toEqual([1]);

    // Invalid inputs return null / undefined
    expect(parsePitchEntry([])).toBeNull();
    expect(parsePitchEntry([-1])).toBeNull();
    expect(parsePitchEntry([1.5])).toBeNull();
    expect(parsePitchEntry(null)).toBeNull();
    expect(parsePitchEntry("2")).toBeNull();
    expect(
      parsePitchEntry({
        downsteps: [1],
        source: "unknown-source",
        matchType: "exact",
      }),
    ).toBeNull();
    expect(
      parsePitchEntry({
        downsteps: [1],
        source: "unidic",
        matchType: "invalid-match",
      }),
    ).toBeNull();
    expect(extractPitchDownsteps(null)).toBeUndefined();
    expect(extractPitchDownsteps([])).toBeUndefined();
    expect(
      extractPitchDownsteps({
        downsteps: [-2],
        source: "kanjium",
        matchType: "exact",
      }),
    ).toBeUndefined();

    // dictionary-form requires both non-empty dictWord and dictReading
    expect(
      parsePitchEntry({
        downsteps: [1],
        source: "kanjium",
        matchType: "dictionary-form",
      }),
    ).toBeNull();
    expect(
      parsePitchEntry({
        downsteps: [1],
        source: "kanjium",
        matchType: "dictionary-form",
        dictWord: "見る",
      }),
    ).toBeNull();
    expect(
      parsePitchEntry({
        downsteps: [1],
        source: "kanjium",
        matchType: "dictionary-form",
        dictReading: "みる",
      }),
    ).toBeNull();
    expect(
      parsePitchEntry({
        downsteps: [1],
        source: "kanjium",
        matchType: "dictionary-form",
        dictWord: "   ",
        dictReading: "みる",
      }),
    ).toBeNull();
  });
});
