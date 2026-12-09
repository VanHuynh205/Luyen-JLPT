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

// Exact KanjiVG r20260714 SVG `d` paths for 一, 日, 木, 休, 食, and 1-stroke vertical 丨.
const REAL_KANJIVG_FIXTURES: ReadonlyArray<{
  kanji: string;
  paths: readonly string[];
}> = [
  {
    kanji: "一",
    paths: [
      "M11,54.25c3.19,0.62,6.25,0.75,9.73,0.5c20.64-1.5,50.39-5.12,68.58-5.24c3.6-0.02,5.77,0.24,7.57,0.49",
    ],
  },
  {
    kanji: "丨",
    paths: [
      "M52.25,8.5c1.56,1.56,1.75,2.75,1.75,5.25c0,0.85,0,51.58,0,74.38c0,4.98,0,8.62,0,10.12",
    ],
  },
  {
    kanji: "日",
    paths: [
      "M31.5,24.5c1.12,1.12,1.74,2.75,1.74,4.75c0,1.6-0.16,38.11-0.09,53.5c0.02,3.82,0.05,6.35,0.09,6.75",
      "M33.48,26c0.8-0.05,37.67-3.01,40.77-3.25c3.19-0.25,5,1.75,5,4.25c0,4-0.22,40.84-0.23,56c0,3.48,0,5.72,0,6",
      "M34.22,55.25c7.78-0.5,35.9-2.5,44.06-2.75",
      "M34.23,86.5c10.52-0.75,34.15-2.12,43.81-2.25",
    ],
  },
  {
    kanji: "木",
    paths: [
      "M19.5,39.86c2.45,0.57,5.23,0.8,8.04,0.57C40.75,39.38,63,36.5,79.78,36.15c2.8-0.06,4.54,0.1,7.34,0.5",
      "M51.75,10.5c1.19,1.19,2,3,2,5c0,8.65,0,55.15-0.14,74.75c-0.03,4.19-0.07,7.15-0.11,8.25",
      "M50.75,39.5c0,1.12-0.61,2.44-1.42,3.95C41.75,57.5,26.7,73.93,15.75,80.25",
      "M54.5,39c4.62,6,23,25.75,31.76,34.61c2.27,2.29,4.61,4.39,7.49,5.64",
    ],
  },
  {
    kanji: "休",
    paths: [
      "M35,16.5c0.25,1.75,0.25,4.25-0.88,6.8C28.91,35.01,22.37,46.02,10.5,60.29",
      "M26.28,42.5c0.72,1.25,1.26,3.48,1.26,4.75c0,12.75-0.07,29.88-0.26,42.25c-0.02,1.54-0.04,2.97-0.04,4.25",
      "M37.65,38.83c2.45,0.97,5.18,0.75,7.73,0.54c11.76-0.97,24.94-3.35,37.49-4.01c2.65-0.14,5.39-0.22,7.99,0.39",
      "M61.43,14c0.82,0.75,1.87,2.12,1.87,3.7c0,8.8,0.05,53.72-0.12,72.05c-0.03,2.88-0.06,4.91-0.08,5.75",
      "M62.43,38.32c0,2.18-1.1,4.31-1.9,6.04C54.57,57.4,44.96,71.84,35,78.75",
      "M64.12,38.08c4.45,8.37,16.21,25.33,24.99,33.19c1.96,1.76,4.35,4.18,6.9,5",
    ],
  },
  {
    kanji: "食",
    paths: [
      "M52.75,10.5c0.11,0.98-0.19,2.67-0.97,3.93C45,25.34,31.75,41.19,14,51.5",
      "M52.75,16.25c5.09,4.8,25.71,19.61,33.7,24.9c2.68,1.78,5.37,2.79,8.55,3.35",
      "M52.25,29.25c1,1,1.5,2.25,1.5,3.5c0,2,0,3,0,5.5",
      "M38,40c0.83,0.47,2.19,1,3.86,0.83c9.39-0.96,21.95-2.76,23.25-2.84c1.67-0.1,3.14,0.88,3.11,2.53C68.2,41.8,67,53.25,66.34,62.4c-0.07,0.94-0.13,1.36-0.13,1.99",
      "M40.83,51.73C47.25,51.25,59.5,50,66,49.75",
      "M40.69,63.9c7.04-0.52,16.55-1.62,24.6-2.04",
      "M38.25,40.25c1.12,1.12,1.5,2.62,1.5,4c0,9.12,0,43.62,0,47.25c0,4,1,4.88,4.12,2.88c2.93-1.87,6.75-5.25,10.88-8.38",
      "M74,64c0.25,1.25,0.09,2.57-0.75,3.5c-3.5,3.88-4.5,4.88-7.25,7.5",
      "M51.5,71C55.75,71,77,90,81,92.75c2.49,1.71,4.62,2.62,7.5,3.5",
    ],
  },
];

// Self-contained SVG M/C/c cubic sampler matching kanjivg-pack.ts sampleSvgPathRaw.
function sampleRealSvgPath(d: string, curveSteps = 12): DrawnStroke {
  const tokens =
    d.match(/[MmCcLl]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? [];
  const pts: DrawnStroke = [];
  let idx = 0;
  let cmd = "";
  let cx = 0;
  let cy = 0;
  const nextNum = (): number => Number.parseFloat(tokens[idx++] ?? "0");
  const hasNum = (): boolean =>
    idx < tokens.length && !/^[A-Za-z]$/.test(tokens[idx] ?? "");

  while (idx < tokens.length) {
    if (/^[A-Za-z]$/.test(tokens[idx] ?? "")) {
      cmd = tokens[idx++] ?? "";
    }
    if (cmd === "M" || cmd === "m" || cmd === "L" || cmd === "l") {
      const rel = cmd === "m" || cmd === "l";
      while (hasNum()) {
        cx = nextNum() + (rel ? cx : 0);
        cy = nextNum() + (rel ? cy : 0);
        pts.push([cx, cy]);
      }
    } else if (cmd === "C" || cmd === "c") {
      const rel = cmd === "c";
      while (hasNum()) {
        const x1 = nextNum() + (rel ? cx : 0);
        const y1 = nextNum() + (rel ? cy : 0);
        const x2 = nextNum() + (rel ? cx : 0);
        const y2 = nextNum() + (rel ? cy : 0);
        const x = nextNum() + (rel ? cx : 0);
        const y = nextNum() + (rel ? cy : 0);
        const [x0, y0] = [cx, cy];
        for (let step = 1; step <= curveSteps; step++) {
          const t = step / curveSteps;
          const mt = 1 - t;
          pts.push([
            mt ** 3 * x0 +
              3 * mt ** 2 * t * x1 +
              3 * mt * t ** 2 * x2 +
              t ** 3 * x,
            mt ** 3 * y0 +
              3 * mt ** 2 * t * y1 +
              3 * mt * t ** 2 * y2 +
              t ** 3 * y,
          ]);
        }
        cx = x;
        cy = y;
      }
    } else {
      idx++;
    }
  }
  return pts;
}

function buildBbox100Index(): StrokeIndexEntry[] {
  return REAL_KANJIVG_FIXTURES.map(({ kanji, paths }) => {
    const rawStrokes = paths.map((d) => sampleRealSvgPath(d));
    const vectors = normalizeDrawnStrokes(rawStrokes, 16).map((stroke) =>
      stroke.map(([x, y]) => [
        Math.min(100, Math.max(0, Math.round(x))),
        Math.min(100, Math.max(0, Math.round(y))),
      ]),
    );
    return { kanji, strokeCount: paths.length, vectors };
  });
}

function simulateHandDrawn(rawStrokes: DrawnStroke[]): DrawnStroke[] {
  const scale = 2.4;
  const tx = 48;
  const ty = 62;
  return rawStrokes.map((stroke, sIdx) =>
    stroke.map(([x, y], pIdx) => {
      const jx = ((sIdx * 7 + pIdx * 13) % 7) - 3;
      const jy = ((sIdx * 11 + pIdx * 17) % 7) - 3;
      return [x * scale + tx + jx, y * scale + ty + jy];
    }),
  );
}

describe("strokeMatcher real KanjiVG r20260714 bbox-100 fixtures (TK-16)", () => {
  const index = buildBbox100Index();
  const fiveRequiredKanji = ["一", "日", "木", "休", "食"] as const;

  it.each(fiveRequiredKanji)(
    "ranks %s #1 with score > 0.85 under translation, scaling, and ±3px jitter, and penalizes reversed strokes",
    (kanji) => {
      const fixture = REAL_KANJIVG_FIXTURES.find((f) => f.kanji === kanji);
      expect(fixture).toBeDefined();
      const rawStrokes = (fixture?.paths ?? []).map((d) =>
        sampleRealSvgPath(d),
      );
      const drawnForward = simulateHandDrawn(rawStrokes);
      const forwardResults = matchKanjiStrokes(drawnForward, index, 10);

      expect(forwardResults[0]?.kanji).toBe(kanji);
      const forwardScore = forwardResults[0]?.score ?? 0;
      expect(forwardScore).toBeGreaterThan(0.85);
      expect(forwardScore).toBeLessThanOrEqual(1);

      const drawnReversed = drawnForward.map((stroke) => [...stroke].reverse());
      const reversedResults = matchKanjiStrokes(drawnReversed, index, 10);
      const reversedScore =
        reversedResults.find((r) => r.kanji === kanji)?.score ?? 0;
      expect(reversedScore).toBeLessThan(forwardScore - 0.15);
    },
  );

  it("handles 1-stroke horizontal 一 and vertical 丨 (real SVG + zero-width) with finite coordinates and scores", () => {
    const horizontalRaw = REAL_KANJIVG_FIXTURES.find(
      (f) => f.kanji === "一",
    )?.paths.map((d) => sampleRealSvgPath(d));
    const verticalRaw = REAL_KANJIVG_FIXTURES.find(
      (f) => f.kanji === "丨",
    )?.paths.map((d) => sampleRealSvgPath(d));
    const strictVertical: DrawnStroke[] = [
      [
        [52, 10],
        [52, 95],
      ],
    ];

    for (const strokes of [
      horizontalRaw ?? [],
      verticalRaw ?? [],
      strictVertical,
    ]) {
      const normalized = normalizeDrawnStrokes(strokes, 16);
      for (const stroke of normalized) {
        for (const [x, y] of stroke) {
          expect(Number.isFinite(x)).toBe(true);
          expect(Number.isFinite(y)).toBe(true);
        }
      }

      const results = matchKanjiStrokes(strokes, index, 10);
      expect(results.length).toBeGreaterThan(0);
      for (const candidate of results) {
        expect(Number.isFinite(candidate.score)).toBe(true);
      }
    }

    const verticalResults = matchKanjiStrokes(
      simulateHandDrawn(verticalRaw ?? []),
      index,
      10,
    );
    expect(verticalResults[0]?.kanji).toBe("丨");
    expect(verticalResults[0]?.score).toBeGreaterThan(0.85);
  });
});
