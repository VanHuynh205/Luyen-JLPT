import type { KanjiVgEntry } from "@/core/kanji/kanjivgTypes";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { KanjiStrokePlayer, nextStrokeStep } from "./KanjiStrokePlayer";

const sampleEntry: KanjiVgEntry = {
  kanji: "食",
  codepoint: "098df",
  strokeCount: 2,
  strokes: [
    { order: 1, d: "M52.75,10.5 L30,40" },
    { order: 2, d: "M53.5,16.5 L78,34" },
  ],
  radicals: [{ element: "食", radical: "general", children: [] }],
};

describe("KanjiStrokePlayer (FR-33 / SEC-E10-01)", () => {
  it("renders declarative SVG paths with zero script or inline event attributes", () => {
    const html = renderToStaticMarkup(
      <KanjiStrokePlayer entry={sampleEntry} />,
    );
    expect(html).toContain('viewBox="0 0 109 109"');
    expect(html).toContain('data-stroke-order="1"');
    expect(html).toContain('data-stroke-order="2"');
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toMatch(/<foreignObject\b/i);
    expect(html).not.toMatch(/\son[a-z]+=/i);
  });

  it("renders accessible >=44px controls and steps cleanly through strokes", () => {
    const html = renderToStaticMarkup(
      <KanjiStrokePlayer entry={sampleEntry} initialVisibleStrokes={1} />,
    );
    expect(html).toContain("Nét 1 / 2");
    expect(html).toContain("Nét tiếp");
    expect(html).toContain("Vẽ lại");
    expect(html).toContain("Hiện số nét");
    expect(html).toContain("min-h-11");

    expect(nextStrokeStep(0, 2)).toBe(1);
    expect(nextStrokeStep(1, 2)).toBe(2);
    expect(nextStrokeStep(2, 2)).toBe(2);
  });
});
