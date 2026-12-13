import { sharedExtensionCache } from "@/adapters/extensions/extensionCache";
import { useExtensionPackVersion } from "@/adapters/extensions/packEvents";
import type { ContentPack } from "@/core/content/types";
import {
  type UnifiedSearchHit,
  type UnifiedSearchIndex,
  buildUnifiedSearchIndex,
} from "@/core/dictionary/search";
import { useContent } from "@/hooks/useContent";
import { useEffect, useMemo, useState } from "react";

interface SearchIndexState {
  pack: ContentPack | null;
  packVersion: number;
  index: UnifiedSearchIndex | null;
  hasExtDict: boolean;
}

const EMPTY_INDEX_STATE: SearchIndexState = {
  pack: null,
  packVersion: -1,
  index: null,
  hasExtDict: false,
};

export function useGlobalSearch(
  query: string,
  limit = 20,
  preferredReading?: string,
  enabled = true,
): {
  hits: UnifiedSearchHit[];
  hasExtDict: boolean;
  ready: boolean;
} {
  const { pack } = useContent();
  const packVersion = useExtensionPackVersion();
  const [state, setState] = useState<SearchIndexState>(EMPTY_INDEX_STATE);

  useEffect(() => {
    void packVersion;
    if (!enabled || !pack || typeof window === "undefined") {
      return;
    }
    let cancelled = false;
    void sharedExtensionCache
      .getUnifiedSearchIndex(pack)
      .then((result) => {
        if (!cancelled) {
          setState({
            pack,
            packVersion,
            index: result.index,
            hasExtDict: result.hasExtDict,
          });
        }
      })
      .catch(() => {
        // Optional dict-javi-core is absent or unreadable; Minna-only fallback stays active.
        if (!cancelled) {
          setState(EMPTY_INDEX_STATE);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, pack, packVersion]);

  const matchedAsync =
    enabled &&
    pack &&
    state.pack === pack &&
    state.packVersion === packVersion &&
    state.index
      ? state
      : null;
  const fallbackMinnaIndex = useMemo(
    () =>
      enabled && pack && !matchedAsync && typeof window === "undefined"
        ? buildUnifiedSearchIndex(pack)
        : null,
    [enabled, pack, matchedAsync],
  );
  const activeIndex =
    enabled && pack ? (matchedAsync?.index ?? fallbackMinnaIndex) : null;
  const hasExtDict =
    enabled && pack ? (matchedAsync?.hasExtDict ?? false) : false;

  const hits = useMemo(() => {
    if (!activeIndex || !query.trim()) return [];
    return activeIndex.search(query, limit, preferredReading);
  }, [activeIndex, query, limit, preferredReading]);

  return {
    hits,
    hasExtDict,
    ready: Boolean(activeIndex),
  };
}
