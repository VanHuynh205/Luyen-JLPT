import {
  isKanjiVgInstalled,
  loadKanjiVgEntry,
} from "@/adapters/extensions/kanjivgSource";
import type { KanjiVgEntry } from "@/core/kanji/kanjivgTypes";
import { useQuery } from "@tanstack/react-query";

export function useKanjiVg(kanji: string): {
  entry: KanjiVgEntry | null;
  installed: boolean;
  loading: boolean;
} {
  const query = useQuery({
    queryKey: ["kanjivg", kanji],
    enabled: Boolean(kanji),
    networkMode: "always",
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: async () => {
      const [installed, entry] = await Promise.all([
        isKanjiVgInstalled(),
        loadKanjiVgEntry(kanji),
      ]);
      return { installed, entry };
    },
  });

  return {
    entry: query.data?.entry ?? null,
    installed: query.data?.installed ?? false,
    loading: query.isLoading,
  };
}
