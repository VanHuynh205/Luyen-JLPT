import { describe, expect, it } from "vitest";
import { computePitchContour, splitMorae } from "./pitch";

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
});
