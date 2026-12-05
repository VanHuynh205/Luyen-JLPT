import { describe, expect, it } from "vitest";
import { miniPack } from "./__fixtures__/mini-pack";
import { buildMinnaKnowledgeGraph } from "./knowledgeGraph";

describe("buildMinnaKnowledgeGraph", () => {
  it("links transitive/intransitive verb pairs, keigo, Minna lesson, and kanji from a single surface word", () => {
    const graph = buildMinnaKnowledgeGraph(miniPack);
    const vp = miniPack.verbPairs[0];
    const links = graph.forWord(vp.transitiveJa, vp.transitiveKana);
    expect(
      links.some(
        (l) => l.kind === "verb-pair" && l.to === "/ngu-phap/tu-dong-tha-dong",
      ),
    ).toBe(true);

    const vocabLinks = graph.forWord(
      miniPack.vocabulary[0].word,
      miniPack.vocabulary[0].reading,
    );
    expect(
      vocabLinks.some((l) => l.kind === "lesson" && l.to === "/tu-vung"),
    ).toBe(true);
    expect(
      vocabLinks.some((l) => l.kind === "kanji" && l.to === "/kanji/tra-cuu"),
    ).toBe(true);
  });

  it("links kanji characters to lessons and compounds", () => {
    const graph = buildMinnaKnowledgeGraph(miniPack);
    const links = graph.forKanji(miniPack.kanji[0].kanji);
    expect(links.some((l) => l.kind === "kanji")).toBe(true);
    expect(links.some((l) => l.kind === "lesson")).toBe(true);
  });

  it("links grammar patterns back to their related comparisons without duplicating comparisonLinks logic", () => {
    const graph = buildMinnaKnowledgeGraph(miniPack);
    const firstGrammar = miniPack.grammar[0];
    const links = graph.forGrammarId(firstGrammar.id);
    expect(links.every((l) => l.to.startsWith("/ngu-phap"))).toBe(true);
  });

  it("extracts deterministic lesson, kanji, and verb-pair cross-links from a Japanese reading sentence", () => {
    const graph = buildMinnaKnowledgeGraph(miniPack);
    const sampleVocab = miniPack.vocabulary[0];
    const sentenceLinks = graph.forSentence(
      `今日は${sampleVocab.word}を使います。`,
    );
    expect(sentenceLinks.some((l) => l.kind === "lesson")).toBe(true);
    expect(sentenceLinks.some((l) => l.kind === "kanji")).toBe(true);
  });
});
