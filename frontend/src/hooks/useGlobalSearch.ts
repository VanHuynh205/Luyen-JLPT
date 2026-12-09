import { extensionPackStore } from "@/adapters/extensions";
import { useExtensionPackVersion } from "@/adapters/extensions/packEvents";
import {
  type UnifiedSearchHit,
  buildUnifiedSearchIndex,
} from "@/core/dictionary/search";
import type { DictEntry, DictPack } from "@/core/dictionary/types";
import { validateDictPack } from "@/core/dictionary/validate";
import { useContent } from "@/hooks/useContent";
import { useEffect, useMemo, useState } from "react";

export function useGlobalSearch(
  query: string,
  limit = 20,
  preferredReading?: string,
): {
  hits: UnifiedSearchHit[];
  hasExtDict: boolean;
  ready: boolean;
} {
  const { pack } = useContent();
  const packVersion = useExtensionPackVersion();
  const [extEntries, setExtEntries] = useState<
    readonly DictEntry[] | undefined
  >(undefined);

  useEffect(() => {
    void packVersion;
    if (typeof window === "undefined") return;
    let cancelled = false;
    void (async () => {
      try {
        const raw =
          (await extensionPackStore.getEntryJson<DictPack>(
            "dict-javi-core",
            "pack.json",
          )) ??
          (await extensionPackStore.getEntryJson<DictPack>(
            "dict-javi-core",
            "dict.json",
          ));
        if (cancelled) return;
        if (!raw) {
          setExtEntries(undefined);
          return;
        }
        const checked = validateDictPack(raw);
        setExtEntries(checked.ok ? checked.value.entries : undefined);
      } catch {
        // Optional dict-javi-core is absent or unreadable; Minna-only offline search stays active.
        if (!cancelled) setExtEntries(undefined);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [packVersion]);

  const index = useMemo(
    () => (pack ? buildUnifiedSearchIndex(pack, extEntries) : null),
    [pack, extEntries],
  );

  const hits = useMemo(() => {
    if (!index || !query.trim()) return [];
    return index.search(query, limit, preferredReading);
  }, [index, query, limit, preferredReading]);

  return {
    hits,
    hasExtDict: Boolean(extEntries && extEntries.length > 0),
    ready: Boolean(index),
  };
}
