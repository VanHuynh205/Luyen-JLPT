import {
  isKanjiVgInstalled,
  loadKanjiVgEntry,
} from "@/adapters/extensions/kanjivgSource";
import {
  getKanjiVgMutationVersion,
  subscribeKanjiVgMutations,
} from "@/adapters/extensions/packEvents";
import type { KanjiVgEntry } from "@/core/kanji/kanjivgTypes";
import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";

export function useKanjiVg(kanji: string): {
  entry: KanjiVgEntry | null;
  installed: boolean;
  loading: boolean;
} {
  const kanjivgRevision = useSyncExternalStore(
    subscribeKanjiVgMutations,
    getKanjiVgMutationVersion,
    getKanjiVgMutationVersion,
  );
  const query = useQuery({
    queryKey: ["kanjivg", kanji, kanjivgRevision],
    enabled: Boolean(kanji),
    networkMode: "always",
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: async () => {
      const installed = await isKanjiVgInstalled();
      if (!installed) {
        return { installed: false, entry: null };
      }
      const entry = await loadKanjiVgEntry(kanji);
      return { installed: true, entry };
    },
  });

  return {
    entry: query.data?.entry ?? null,
    installed: query.data?.installed ?? false,
    loading: query.isLoading,
  };
}
