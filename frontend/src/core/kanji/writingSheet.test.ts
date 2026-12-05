import { describe, expect, it } from "vitest";
import type { KanjiVgEntry } from "./kanjivgTypes";
import { MAX_WRITING_SHEET_ROWS, buildWritingSheetRows } from "./writingSheet";

describe("buildWritingSheetRows (FR-34)", () => {
  it("builds rows with 2 ghost cells, 6 blank Genkoyoshi cells, and caps output at 50 rows", () => {
    const entries = Array.from({ length: 60 }, (_, i) => ({
      id: `kanji-${i + 1}`,
      kanji: "食",
      hanViet: "THỰC",
      onyomi: ["ショク"],
      kunyomi: ["た.べる"],
      meaning: "ăn",
      lessons: ["26"],
    }));
    const vgMap = new Map<string, KanjiVgEntry>([
      [
        "食",
        {
          kanji: "食",
          codepoint: "098df",
          strokeCount: 1,
          strokes: [{ order: 1, d: "M52.75,10.5 L30,40" }],
          radicals: [],
        },
      ],
    ]);

    const rows = buildWritingSheetRows(entries, vgMap);
    expect(MAX_WRITING_SHEET_ROWS).toBe(50);
    expect(rows).toHaveLength(50);
    expect(rows[0]?.ghostCells).toBe(2);
    expect(rows[0]?.blankCells).toBe(6);
    expect(rows[0]?.strokes).toHaveLength(1);
  });

  it("returns empty strokes when kanji is missing from vgMap and clamps custom maxRows to 50", () => {
    const entries = Array.from({ length: 10 }, (_, i) => ({
      id: `kanji-${i + 1}`,
      kanji: "日",
      hanViet: "NHẬT",
      onyomi: ["ニチ"],
      kunyomi: ["ひ"],
      meaning: "ngày",
      lessons: ["26"],
    }));
    const rows = buildWritingSheetRows(entries, new Map(), 5);
    expect(rows).toHaveLength(5);
    expect(rows[0]?.strokes).toEqual([]);
  });
});
