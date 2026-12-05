import { describe, expect, it } from "vitest";
import { compileKanjiVgXml, sampleSvgPathToPoints } from "./kanjivg-pack";

describe("compileKanjiVgXml (SEC-T10)", () => {
  it("extracts pure strokes and radical tree while rejecting XSS/XXE payloads", () => {
    const cleanXml = `
      <svg viewBox="0 0 109 109">
        <g kvg:element="食" kvg:radical="general">
          <g kvg:element="人" kvg:position="top">
            <path id="kvg:098df-s1" kvg:type="㇒" d="M52.75,10.5c0.11,0.98-0.18,2.63-0.72,3.93"/>
          </g>
          <g kvg:element="良" kvg:position="bottom">
            <path id="kvg:098df-s2" d="M53.5,16.5c6.5,5.2,17.2,13.5,24.8,17.8"/>
          </g>
        </g>
      </svg>`;
    const entry = compileKanjiVgXml(cleanXml, "食");
    expect(entry.kanji).toBe("食");
    expect(entry.codepoint).toBe("098df");
    expect(entry.strokeCount).toBe(2);
    expect(entry.strokes[0]?.type).toBe("㇒");
    expect(entry.radicals[0]?.element).toBe("食");
    expect(entry.radicals[0]?.radical).toBe("general");
    expect(entry.radicals[0]?.children.map((c) => c.element)).toEqual([
      "人",
      "良",
    ]);

    const maliciousXml = `<svg><script>alert(1)</script><path onclick="alert(1)" d="M0,0"/></svg>`;
    expect(() => compileKanjiVgXml(maliciousXml, "食")).toThrow(
      /forbidden|unsafe/i,
    );

    const foreignObjXml = `<svg><foreignObject><div>xss</div></foreignObject><path d="M0,0"/></svg>`;
    expect(() => compileKanjiVgXml(foreignObjXml, "食")).toThrow(
      /forbidden|unsafe/i,
    );

    const useTagXml = `<svg><use href="#evil"/><path d="M0,0"/></svg>`;
    expect(() => compileKanjiVgXml(useTagXml, "食")).toThrow(
      /forbidden|unsafe/i,
    );

    const imageTagXml = `<svg><image href="http://evil.test/x.png"/><path d="M0,0"/></svg>`;
    expect(() => compileKanjiVgXml(imageTagXml, "食")).toThrow(
      /forbidden|unsafe/i,
    );

    const eventAttrXml = `<svg><path onmouseover="alert(1)" d="M0,0"/></svg>`;
    expect(() => compileKanjiVgXml(eventAttrXml, "食")).toThrow(
      /forbidden|unsafe/i,
    );

    const xxeXml = `<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg><path d="M0,0"/></svg>`;
    expect(() => compileKanjiVgXml(xxeXml, "食")).toThrow(/entity|forbidden/i);
  });

  it("samples SVG path commands into equidistant points normalized to 0..100", () => {
    const pts = sampleSvgPathToPoints("M0,0 L109,109", 16);
    expect(pts).toHaveLength(16);
    expect(pts[0]).toEqual([0, 0]);
    expect(pts[15]).toEqual([100, 100]);

    const curvePts = sampleSvgPathToPoints(
      "M10,10 c20,0 40,20 80,80 h5 v5",
      16,
    );
    expect(curvePts).toHaveLength(16);
    for (const [x, y] of curvePts) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(100);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(100);
    }
  });
});
