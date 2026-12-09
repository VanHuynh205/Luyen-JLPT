import {
  isKanjiVgInstalled,
  loadKanjiVgEntry,
} from "@/adapters/extensions/kanjivgSource";
import { useExtensionPackVersion } from "@/adapters/extensions/packEvents";
import type { KanjiVgEntry } from "@/core/kanji/kanjivgTypes";
import { useQuery } from "@tanstack/react-query";

export function useKanjiVg(kanji: string): {
  entry: KanjiVgEntry | null;
  installed: boolean;
  loading: boolean;
} {
  const packVersion = useExtensionPackVersion();
  const query = useQuery({
    queryKey: ["kanjivg", kanji, packVersion],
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
