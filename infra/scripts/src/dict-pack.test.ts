import { describe, expect, it } from "vitest";
import { auditAndBuildDictPack } from "./dict-pack";

describe("auditAndBuildDictPack semantic QA gate", () => {
  it("rejects machine-garbled, empty, untranslated English-only, or HTML entries", () => {
    const report = auditAndBuildDictPack(
      [
        {
          id: "j1",
          word: "食べる",
          reading: "たべる",
          sensesVi: ["ăn"],
          source: "jmdict-vi",
          license: "CC-BY-SA-4.0",
        },
        {
          id: "j2",
          word: "走る",
          reading: "はしる",
          sensesVi: ["to run quickly"],
          source: "jmdict-vi",
          license: "CC-BY-SA-4.0",
        },
        {
          id: "j3",
          word: "飲む",
          reading: "のむ",
          sensesVi: ["uống ??? [TODO]"],
          source: "jmdict-vi",
          license: "CC-BY-SA-4.0",
        },
        {
          id: "j4",
          word: "見る",
          reading: "みる",
          sensesVi: ["<b>xem</b>"],
          source: "jmdict-vi",
          license: "CC-BY-SA-4.0",
        },
      ],
      [
        {
          id: "vocab-1",
          word: "食べる",
          reading: "たべる",
          meaning: "ăn",
          lesson: 26,
          section: "từ chính",
        },
      ],
      new Map([["食べる|たべる", [2]]]),
    );
    expect(report.accepted).toHaveLength(1);
    expect(report.accepted[0]?.pitch).toEqual([2]);
    expect(report.rejected.map((r) => r.id)).toEqual(["j2", "j3", "j4"]);
    expect(report.minnaOverlapCount).toBe(1);
    expect(report.minnaMismatchWarnings).toHaveLength(0);
  });

  it("emits minnaMismatchWarnings when accepted meaning diverges from Minna N4 vocab", () => {
    const report = auditAndBuildDictPack(
      [
        {
          id: "j1",
          word: "食べる",
          reading: "たべる",
          sensesVi: ["ngủ trưa"],
          source: "jmdict-vi",
          license: "CC-BY-SA-4.0",
        },
      ],
      [
        {
          id: "vocab-1",
          word: "食べる",
          reading: "たべる",
          meaning: "ăn",
          lesson: 26,
          section: "từ chính",
        },
      ],
      new Map(),
    );
    expect(report.accepted).toHaveLength(1);
    expect(report.minnaOverlapCount).toBe(1);
    expect(report.minnaMismatchWarnings).toHaveLength(1);
    expect(report.minnaMismatchWarnings[0]?.word).toBe("食べる");
  });
});
