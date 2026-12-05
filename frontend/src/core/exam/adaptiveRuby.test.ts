import { miniPack } from "@/core/content/__fixtures__/mini-pack";
import type { SrsCardRecord } from "@/core/srs/types";
import { describe, expect, it } from "vitest";
import {
  ADAPTIVE_STABILITY_DAYS,
  extractMasteredTerms,
  shouldHideFurigana,
} from "./adaptiveRuby";

describe("Adaptive Furigana (FR-45)", () => {
  it("keeps furigana visible on compound when only a subset of its kanji are mastered (Review Focus #4)", () => {
    const mastered = {
      words: new Set<string>(),
      kanjiChars: new Set(["図", "書"]), // missing 館
    };
    expect(shouldHideFurigana("図書館", mastered)).toBe(false);
    expect(shouldHideFurigana("書", mastered)).toBe(true);
    expect(shouldHideFurigana("図書", mastered)).toBe(true);
  });

  it("hides furigana when exact word is mastered or all kanji characters in base are mastered", () => {
    const mastered = {
      words: new Set(["図書館"]),
      kanjiChars: new Set(["食"]),
    };
    expect(shouldHideFurigana("図書館", mastered)).toBe(true);
    expect(shouldHideFurigana("食", mastered)).toBe(true);
    expect(shouldHideFurigana("食べる", mastered)).toBe(true);
    expect(shouldHideFurigana("飲", mastered)).toBe(false);
    expect(shouldHideFurigana("ひらがな", mastered)).toBe(false);
  });

  it("extracts mastered words and kanji only when state===2, stability>=21 and lapses<=1", () => {
    const firstVocab = miniPack.vocabulary[0];
    const firstKanji = miniPack.kanji[0];
    const firstCompound = miniPack.compounds[0];
    const base = {
      owner: "u1",
      level: "n4" as const,
      difficulty: 5,
      reps: 5,
      dueAt: "2026-12-25T00:00:00.000Z",
      lastReviewAt: "2026-11-27T00:00:00.000Z",
      updatedAt: "2026-11-27T00:00:00.000Z",
    };

    const cards: SrsCardRecord[] = [
      {
        ...base,
        cardType: "vocab",
        itemId: firstVocab.id,
        state: 2,
        stability: ADAPTIVE_STABILITY_DAYS,
        lapses: 1,
      },
      {
        ...base,
        cardType: "kanji",
        itemId: firstKanji.id,
        state: 2,
        stability: 30,
        lapses: 0,
      },
      {
        ...base,
        cardType: "compound",
        itemId: firstCompound.id,
        state: 2,
        stability: 10, // below threshold
        lapses: 0,
      },
    ];

    const mastered = extractMasteredTerms(cards, miniPack);
    expect(mastered.words.has(firstVocab.word)).toBe(true);
    expect(mastered.kanjiChars.has(firstKanji.kanji)).toBe(true);
    expect(mastered.words.has(firstCompound.word)).toBe(false);
  });
});
