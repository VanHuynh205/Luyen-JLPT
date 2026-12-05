import { describe, expect, it } from "vitest";
import type { StrokeIndexEntry } from "./kanjivgTypes";
import {
  type DrawnStroke,
  MAX_POINTS_PER_STROKE,
  WORKER_MATCH_TIMEOUT_MS,
  matchKanjiStrokes,
  normalizeDrawnStrokes,
} from "./strokeMatcher";

describe("strokeMatcher (FR-34 / SEC-E10-03)", () => {
  it("exports required limits and timeout constants", () => {
    expect(MAX_POINTS_PER_STROKE).toBe(500);
    expect(WORKER_MATCH_TIMEOUT_MS).toBe(2_000);
  });

  it("ranks target kanji in top-3 even with hand-drawn jitter and translation", () => {
    const sunRaw: DrawnStroke[] = [
      [
        [20, 15],
        [20, 85],
      ],
      [
        [20, 15],
        [80, 15],
        [80, 85],
      ],
      [
        [22, 50],
        [78, 50],
      ],
      [
        [22, 85],
        [78, 85],
      ],
    ];
    const bookRaw: DrawnStroke[] = [
      [
        [15, 30],
        [85, 30],
      ],
      [
        [50, 10],
        [50, 90],
      ],
      [
        [50, 30],
        [18, 75],
      ],
      [
        [50, 30],
        [82, 75],
      ],
      [
        [30, 72],
        [70, 72],
      ],
    ];
    const mockIndex: StrokeIndexEntry[] = [
      {
        kanji: "日",
        strokeCount: 4,
        vectors: normalizeDrawnStrokes(sunRaw),
      },
      {
        kanji: "本",
        strokeCount: 5,
        vectors: normalizeDrawnStrokes(bookRaw),
      },
    ];

    const drawnSun: DrawnStroke[] = [
      [
        [122, 118],
        [120, 250],
      ],
      [
        [121, 120],
        [238, 122],
        [236, 248],
      ],
      [
        [125, 185],
        [232, 184],
      ],
      [
        [124, 246],
        [235, 247],
      ],
    ];

    const results = matchKanjiStrokes(drawnSun, mockIndex, 5);
    expect(results[0]?.kanji).toBe("日");
    expect(results[0]?.score).toBeGreaterThan(0.5);
    expect(results[0]?.score).toBeLessThanOrEqual(1);
  });

  it("rejects empty strokes, >40 strokes, or >500 points per stroke", () => {
    expect(() => normalizeDrawnStrokes([])).toThrow(/stroke/i);

    const tooManyStrokes: DrawnStroke[] = Array.from({ length: 41 }, () => [
      [0, 0],
      [10, 10],
    ]);
    expect(() => normalizeDrawnStrokes(tooManyStrokes)).toThrow(/40/);

    const tooManyPts: DrawnStroke[] = [
      Array.from({ length: 501 }, (_, i) => [i, i]),
    ];
    expect(() => normalizeDrawnStrokes(tooManyPts)).toThrow(/500/);
  });

  it("caps topK at 10 and filters out entries whose stroke count differs by more than 2", () => {
    const oneStroke: DrawnStroke[] = [
      [
        [10, 50],
        [90, 50],
      ],
    ];
    const index: StrokeIndexEntry[] = Array.from({ length: 15 }, (_, i) => ({
      kanji: String.fromCodePoint(0x4e00 + i),
      strokeCount: 1,
      vectors: normalizeDrawnStrokes(oneStroke),
    }));
    index.push({
      kanji: "遠",
      strokeCount: 13,
      vectors: Array.from(
        { length: 13 },
        () => normalizeDrawnStrokes(oneStroke)[0],
      ),
    });

    const results = matchKanjiStrokes(oneStroke, index, 20);
    expect(results.length).toBeLessThanOrEqual(10);
    expect(results.some((r) => r.kanji === "遠")).toBe(false);
  });
});
