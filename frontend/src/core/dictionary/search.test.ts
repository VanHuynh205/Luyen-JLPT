import { miniPack } from "@/core/content/__fixtures__/mini-pack";
import { describe, expect, it } from "vitest";
import { buildUnifiedSearchIndex } from "./search";
import type { DictEntry } from "./types";

describe("buildUnifiedSearchIndex", () => {
  it("ranks Minna curriculum hits ahead of optional dict-javi-core entries and works offline without ext pack", () => {
    const minnaFirst = buildUnifiedSearchIndex(miniPack, undefined);
    expect(minnaFirst.search(miniPack.vocabulary[0].word)[0]?.source).toBe(
      "minna-vocab",
    );

    const ext: DictEntry[] = [
      {
        id: "jmd-dup",
        word: miniPack.vocabulary[0].word,
        reading: miniPack.vocabulary[0].reading,
        readingNorm: miniPack.vocabulary[0].reading,
        sensesVi: [miniPack.vocabulary[0].meaning],
        pitch: [0],
        source: "jmdict-vi",
        license: "CC-BY-SA-4.0",
      },
    ];
    const combined = buildUnifiedSearchIndex(miniPack, ext);
    const hits = combined.search(miniPack.vocabulary[0].word);
    expect(hits[0]?.source).toBe("minna-vocab");
    expect(hits[0]?.lesson).toBe(miniPack.vocabulary[0].lesson);
    expect(hits[0]?.pitch).toEqual([0]);
  });

  it("supports kanji, compound, grammar, romaji, and exact lookup", () => {
    const index = buildUnifiedSearchIndex(miniPack, undefined);
    expect(
      index.lookupExact("見").some((h) => h.source === "minna-kanji"),
    ).toBe(true);
    expect(
      index.search("kengaku").some((h) => h.source === "minna-compound"),
    ).toBe(true);
    expect(
      index.search("xac nhan").some((h) => h.source === "minna-grammar"),
    ).toBe(true);
  });

  it("completes prefix & Vietnamese reverse lookup under 50ms on 30,000 entries", () => {
    const bigDict: DictEntry[] = Array.from({ length: 30_000 }, (_, i) => ({
      id: `jmd-${i}`,
      word: i === 29_999 ? "図書館" : `単語${i}`,
      reading: i === 29_999 ? "としょかん" : `たんご${i}`,
      readingNorm: i === 29_999 ? "としょかん" : `たんご${i}`,
      sensesVi: [i === 29_999 ? "thư viện" : `nghĩa mẫu ${i}`],
      source: "jmdict-vi",
      license: "CC-BY-SA-4.0",
    }));
    const index = buildUnifiedSearchIndex(miniPack, bigDict);
    const t0 = performance.now();
    const hits = index.search("thu vien", 20);
    const elapsed = performance.now() - t0;
    expect(hits.some((h) => h.primary === "図書館")).toBe(true);
    expect(elapsed).toBeLessThan(50);
  });
});
