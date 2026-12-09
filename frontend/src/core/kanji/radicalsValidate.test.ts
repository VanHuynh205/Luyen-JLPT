import { describe, expect, it } from "vitest";
import type { RadicalsEdrdgPack } from "./radicalsTypes";
import { validateRadicalsPack } from "./radicalsValidate";

function makeValidPack(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    version: "1.0.0",
    license: "CC-BY-SA-4.0",
    source: "EDRDG RADKFILE/KRADFILE Part 1",
    attribution:
      "EDRDG RADKFILE/KRADFILE Part 1 (CC-BY-SA-4.0) - Electronic Dictionary Research and Development Group",
    components: [
      {
        symbol: "一",
        strokes: 1,
        kanji: ["一", "三", "上"],
      },
      {
        symbol: "マ",
        strokes: 2,
        kanji: ["予", "勇"],
        isKatakanaSubstitute: true,
        noteVi: "Ký hiệu Katakana thay thế trong RADKFILE Phần 1",
      },
    ],
    ...overrides,
  };
}

describe("validateRadicalsPack", () => {
  it("accepts a valid EDRDG Part 1 radicals pack", () => {
    const res = validateRadicalsPack(makeValidPack());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const pack: RadicalsEdrdgPack = res.value;
    expect(pack.version).toBe("1.0.0");
    expect(pack.license).toBe("CC-BY-SA-4.0");
    expect(pack.source).toBe("EDRDG RADKFILE/KRADFILE Part 1");
    expect(pack.components).toHaveLength(2);
    expect(pack.components[1]?.isKatakanaSubstitute).toBe(true);
    expect(pack.components[1]?.noteVi).toContain("Katakana");
  });

  it("rejects non-plain objects at top level and component entries", () => {
    expect(validateRadicalsPack(null).ok).toBe(false);
    expect(validateRadicalsPack([]).ok).toBe(false);
    expect(validateRadicalsPack("pack").ok).toBe(false);
    expect(validateRadicalsPack(new Date()).ok).toBe(false);
    expect(
      validateRadicalsPack(makeValidPack({ components: [new Map()] })).ok,
    ).toBe(false);
  });

  it("rejects invalid semver version", () => {
    expect(validateRadicalsPack(makeValidPack({ version: "1.0" })).ok).toBe(
      false,
    );
    expect(validateRadicalsPack(makeValidPack({ version: "v1.0.0" })).ok).toBe(
      false,
    );
    expect(validateRadicalsPack(makeValidPack({ version: "" })).ok).toBe(false);
  });

  it("rejects wrong license", () => {
    const res = validateRadicalsPack(
      makeValidPack({ license: "CC-BY-SA-3.0" }),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("license");
  });

  it("rejects wrong source or any RADKFILE2 / KRADFILE2 / Jim Rose references", () => {
    expect(
      validateRadicalsPack(makeValidPack({ source: "EDRDG RADKFILE2" })).ok,
    ).toBe(false);
    expect(
      validateRadicalsPack(
        makeValidPack({
          attribution: "Includes KRADFILE2 by Jim Rose",
        }),
      ).ok,
    ).toBe(false);
    expect(
      validateRadicalsPack(
        makeValidPack({
          attribution: "Compiled with jim rose supplement",
        }),
      ).ok,
    ).toBe(false);
    expect(
      validateRadicalsPack(
        makeValidPack({
          components: [
            {
              symbol: "一",
              strokes: 1,
              kanji: ["一"],
              noteVi: "Từ RADKFILE2",
            },
          ],
        }),
      ).ok,
    ).toBe(false);
  });

  it("rejects strokes <= 0 or non-integer", () => {
    for (const strokes of [0, -1, 1.5, Number.NaN, "1"]) {
      const res = validateRadicalsPack(
        makeValidPack({
          components: [{ symbol: "一", strokes, kanji: ["一"] }],
        }),
      );
      expect(res.ok).toBe(false);
    }
  });

  it("rejects empty or duplicate component symbols", () => {
    expect(
      validateRadicalsPack(
        makeValidPack({
          components: [{ symbol: " ", strokes: 1, kanji: ["一"] }],
        }),
      ).ok,
    ).toBe(false);
    expect(
      validateRadicalsPack(
        makeValidPack({
          components: [
            { symbol: "一", strokes: 1, kanji: ["一"] },
            { symbol: "一", strokes: 1, kanji: ["三"] },
          ],
        }),
      ).ok,
    ).toBe(false);
  });

  it("rejects empty components or empty kanji arrays", () => {
    expect(validateRadicalsPack(makeValidPack({ components: [] })).ok).toBe(
      false,
    );
    expect(
      validateRadicalsPack(
        makeValidPack({
          components: [{ symbol: "一", strokes: 1, kanji: [] }],
        }),
      ).ok,
    ).toBe(false);
    expect(
      validateRadicalsPack(
        makeValidPack({
          components: [{ symbol: "一", strokes: 1, kanji: [""] }],
        }),
      ).ok,
    ).toBe(false);
  });

  it("rejects U+FFFD replacement char, HTML tags, and null bytes", () => {
    expect(
      validateRadicalsPack(
        makeValidPack({ attribution: "EDRDG \uFFFD Part 1" }),
      ).ok,
    ).toBe(false);
    expect(
      validateRadicalsPack(
        makeValidPack({
          components: [
            {
              symbol: "一",
              strokes: 1,
              kanji: ["一"],
              noteVi: "<b>bold</b>",
            },
          ],
        }),
      ).ok,
    ).toBe(false);
    expect(
      validateRadicalsPack(
        makeValidPack({
          components: [{ symbol: "一\0", strokes: 1, kanji: ["一"] }],
        }),
      ).ok,
    ).toBe(false);
    expect(
      validateRadicalsPack(
        makeValidPack({
          components: [{ symbol: "一", strokes: 1, kanji: ["一\uFFFD"] }],
        }),
      ).ok,
    ).toBe(false);
  });
});
