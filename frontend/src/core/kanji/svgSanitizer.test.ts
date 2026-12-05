import { describe, expect, it } from "vitest";
import {
  MAX_KANJI_STROKES,
  MAX_STROKE_D_LENGTH,
  SVG_PATH_D_REGEX,
  validateKanjiVgEntry,
  validateStrokePathD,
} from "./svgSanitizer";

describe("svgSanitizer (SEC-E10-01 / SEC-T10)", () => {
  it("accepts valid KanjiVG SVG path commands", () => {
    const res = validateStrokePathD(
      "M52.75,10.5c0.11,0.98-0.18,2.63-0.72,3.93",
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(SVG_PATH_D_REGEX.test(res.value)).toBe(true);
    }
  });

  it("rejects injected script, event attributes, url(), or >2048 chars in path d", () => {
    expect(validateStrokePathD('M0,0" onclick="alert(1)').ok).toBe(false);
    expect(validateStrokePathD("javascript:alert(1)").ok).toBe(false);
    expect(validateStrokePathD("url(#evil)").ok).toBe(false);
    expect(validateStrokePathD("").ok).toBe(false);
    expect(validateStrokePathD("   ").ok).toBe(false);
    expect(validateStrokePathD(123).ok).toBe(false);
    expect(validateStrokePathD("M0,0 ".repeat(500)).ok).toBe(false);
    expect(
      validateStrokePathD(`M0,0 ${"1".repeat(MAX_STROKE_D_LENGTH)}`).ok,
    ).toBe(false);
  });

  it("rejects kanji entries with more than 40 strokes", () => {
    const strokes = Array.from({ length: MAX_KANJI_STROKES + 1 }, (_, i) => ({
      order: i + 1,
      d: "M10,10 L90,90",
    }));
    const res = validateKanjiVgEntry({
      kanji: "食",
      codepoint: "098df",
      strokeCount: MAX_KANJI_STROKES + 1,
      strokes,
      radicals: [],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("stroke-limit");
  });

  it("accepts a valid KanjiVgEntry with nested radicals and rejects malformed entries", () => {
    const valid = validateKanjiVgEntry({
      kanji: "食",
      codepoint: "098df",
      strokeCount: 2,
      strokes: [
        { order: 1, d: "M52.75,10.5 L30,40", type: "㇒" },
        { order: 2, d: "M53.5,16.5 L78,34" },
      ],
      radicals: [
        {
          element: "食",
          radical: "general",
          children: [
            { element: "人", position: "top", children: [] },
            { element: "良", position: "bottom", children: [] },
          ],
        },
      ],
    });
    expect(valid.ok).toBe(true);

    const badPath = validateKanjiVgEntry({
      kanji: "食",
      codepoint: "098df",
      strokeCount: 1,
      strokes: [{ order: 1, d: 'M0,0" onload="alert(1)' }],
      radicals: [],
    });
    expect(badPath.ok).toBe(false);
    if (!badPath.ok) expect(badPath.error.code).toBe("invalid-path");

    const badCount = validateKanjiVgEntry({
      kanji: "食",
      codepoint: "098df",
      strokeCount: 2,
      strokes: [{ order: 1, d: "M10,10 L90,90" }],
      radicals: [],
    });
    expect(badCount.ok).toBe(false);
    if (!badCount.ok) expect(badCount.error.code).toBe("schema");
  });
});
