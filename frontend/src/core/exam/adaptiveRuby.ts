import type { ContentPack } from "../content/types";
import type { SrsCardRecord } from "../srs/types";

export const ADAPTIVE_STABILITY_DAYS = 21;

export type FuriganaMode = "always" | "adaptive" | "off";

export type MasteredTerms = {
  words: ReadonlySet<string>;
  kanjiChars: ReadonlySet<string>;
};

const KANJI_CHAR_RE = /[\u4e00-\u9faf\u3400-\u4dbf]/g;

export function extractMasteredTerms(
  cards: readonly SrsCardRecord[],
  pack: Pick<ContentPack, "vocabulary" | "kanji" | "compounds">,
  minStabilityDays = ADAPTIVE_STABILITY_DAYS,
): MasteredTerms {
  const words = new Set<string>();
  const kanjiChars = new Set<string>();

  const vocabById = new Map(pack.vocabulary.map((v) => [v.id, v]));
  const kanjiById = new Map(pack.kanji.map((k) => [k.id, k]));
  const compoundById = new Map(pack.compounds.map((c) => [c.id, c]));

  for (const card of cards) {
    if (
      card.state !== 2 ||
      card.stability < minStabilityDays ||
      card.lapses > 1
    ) {
      continue;
    }
    if (card.cardType === "vocab") {
      const entry = vocabById.get(card.itemId);
      if (entry?.word) words.add(entry.word);
    } else if (card.cardType === "kanji") {
      const entry = kanjiById.get(card.itemId);
      if (entry?.kanji) {
        kanjiChars.add(entry.kanji);
        words.add(entry.kanji);
      }
    } else if (card.cardType === "compound") {
      const entry = compoundById.get(card.itemId);
      if (entry?.word) words.add(entry.word);
    }
  }

  return { words, kanjiChars };
}

export function shouldHideFurigana(
  base: string,
  mastered: MasteredTerms,
): boolean {
  if (!base) return false;
  if (mastered.words.has(base)) return true;

  const kanjiMatches = base.match(KANJI_CHAR_RE);
  if (!kanjiMatches || kanjiMatches.length === 0) return false;
  return kanjiMatches.every((ch) => mastered.kanjiChars.has(ch));
}
