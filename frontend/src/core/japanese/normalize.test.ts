import { describe, expect, it } from "vitest";
import { normalizeQuery, romajiToHiragana } from "./normalize";

describe("normalizeQuery & romajiToHiragana", () => {
  it("strips Vietnamese diacritics and folds katakana to hiragana while preserving dakuten", () => {
    expect(normalizeQuery("Đọc Hiểu ガッコウ")).toBe("doc hieu がっこう");
    expect(normalizeQuery("食べます")).toBe("食べます");
    expect(normalizeQuery("ガギグゲゴ パピプペポ")).toBe(
      "がぎぐげご ぱぴぷぺぽ",
    );
  });

  it("converts Hepburn romaji including sokuon and n-apostrophe to hiragana", () => {
    expect(romajiToHiragana("taberu")).toBe("たべる");
    expect(romajiToHiragana("gakkou")).toBe("がっこう");
    expect(romajiToHiragana("shimbun")).toBe("しんぶん");
    expect(romajiToHiragana("kin'en")).toBe("きんえん");
    expect(romajiToHiragana("kitte")).toBe("きって");
    expect(romajiToHiragana("toshokan")).toBe("としょかん");
    expect(romajiToHiragana("matcha")).toBe("まっちゃ");
  });
});
