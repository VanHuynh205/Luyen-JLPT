import {
  type MasteredTerms,
  extractMasteredTerms,
} from "@/core/exam/adaptiveRuby";
import { useMemo } from "react";
import { useReadyPack } from "./useContent";
import { useSrsCards } from "./useSrs";

export function useMasteredKanji(): MasteredTerms {
  const pack = useReadyPack();
  const srsCardsQuery = useSrsCards();
  const cards = srsCardsQuery.data;

  return useMemo(() => extractMasteredTerms(cards ?? [], pack), [cards, pack]);
}
