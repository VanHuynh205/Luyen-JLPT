import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  GenkoyoshiCanvas,
  appendPointCapped,
  appendStrokeCapped,
} from "./GenkoyoshiCanvas";

describe("GenkoyoshiCanvas (FR-34 / SEC-E10-03)", () => {
  it("renders Genkoyoshi canvas with touch-action none and accessible >=44px controls", () => {
    const html = renderToStaticMarkup(
      <GenkoyoshiCanvas mode="freehand" onSelectCandidate={vi.fn()} />,
    );
    expect(html).toContain('data-testid="kanji.genkoyoshi.canvas"');
    expect(html).toContain("touch-action:none");
    expect(html).toContain("Hoàn tác");
    expect(html).toContain("Xóa");
    expect(html).toContain("min-h-11");
  });

  it("caps strokes at 40 and points per stroke at 500 without overflowing worker input", () => {
    let strokes: Array<Array<[number, number]>> = [];
    let capped = false;
    for (let i = 0; i < 41; i++) {
      const next = appendStrokeCapped(strokes, [
        [10 + i, 10],
        [40 + i, 40],
      ]);
      strokes = next.strokes;
      capped = next.capped;
    }
    expect(strokes).toHaveLength(40);
    expect(capped).toBe(true);

    let pts: Array<[number, number]> = [];
    for (let i = 0; i < 600; i++) {
      pts = appendPointCapped(pts, [i, i]);
    }
    expect(pts.length).toBeLessThanOrEqual(500);
  });
});
