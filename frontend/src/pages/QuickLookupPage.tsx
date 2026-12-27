import { sharedExtensionCache } from "@/adapters/extensions/extensionCache";
import { useExtensionPackVersion } from "@/adapters/extensions/packEvents";
import { db } from "@/adapters/local-store/db";
import { sanitizeLookupQuery } from "@/adapters/native/deepLinkDispatcher";
import { isQuickLookupOverlayWindow } from "@/adapters/native/windowContext";
import { PitchBadge } from "@/components/audio/PitchBadge";
import { SpeakButton } from "@/components/audio/SpeakButton";
import { ConjugationDrawer } from "@/components/dictionary/ConjugationDrawer";
import { DictSourceBadges } from "@/components/dictionary/DictSourceBadges";
import { MinnaCrossLinks } from "@/components/lookup/MinnaCrossLinks";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { buildMinnaKnowledgeGraph } from "@/core/content/knowledgeGraph";
import type { ContentPack } from "@/core/content/types";
import { MAX_LOOKUP_CHARS } from "@/core/dictionary/search";
import {
  type UnifiedSearchIndex,
  type UnifiedSearchSource,
  buildUnifiedSearchIndex,
} from "@/core/dictionary/search";
import type { DictEntry } from "@/core/dictionary/types";
import { type WordClass, inferWordClass } from "@/core/japanese/conjugate";
import { filterClipboardForLookup } from "@/core/native/clipboardGuard";
import { useContent } from "@/hooks/useContent";
import { useRouterState } from "@tanstack/react-router";
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { BookMarked, Search, TableProperties, X } from "lucide-react";
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

export const QUICK_LOOKUP_CLIPBOARD_SETTING_KEY = "quickLookupReadClipboard";
const QUICK_LOOKUP_OPEN_EVENT = "quick-lookup:open";

const SOURCE_LABELS: Record<UnifiedSearchSource, string> = {
  "minna-vocab": "Từ vựng",
  "minna-kanji": "Kanji",
  "minna-compound": "Từ ghép",
  "minna-grammar": "Ngữ pháp",
  "dict-ext": "Từ điển mở",
};

interface ConjugationTarget {
  word: string;
  reading: string;
  wordClass: WordClass;
}

export function readQueryFromSearchStr(searchStr: string | undefined): string {
  if (!searchStr) return "";
  const raw = new URLSearchParams(searchStr).get("q");
  return raw ? sanitizeLookupQuery(raw) : "";
}

export function resolveNextLookupQuery(
  currentQuery: string,
  prevRouteQuery: string,
  nextRouteQuery: string,
): string {
  if (nextRouteQuery === prevRouteQuery) return currentQuery;
  return nextRouteQuery || currentQuery;
}

function readInitialQueryFromLocation(): string {
  if (typeof window === "undefined") return "";
  const fromSearch = new URLSearchParams(window.location.search).get("q");
  if (fromSearch) return sanitizeLookupQuery(fromSearch);

  const hash = window.location.hash;
  const queryStart = hash.indexOf("?");
  if (queryStart >= 0) {
    const fromHash = new URLSearchParams(hash.slice(queryStart + 1)).get("q");
    if (fromHash) return sanitizeLookupQuery(fromHash);
  }
  return "";
}

export function QuickLookupPage({
  initialExtEntries,
}: { initialExtEntries?: readonly DictEntry[] } = {}) {
  const { pack } = useContent();
  const packVersion = useExtensionPackVersion();
  const isOverlayWindow = isQuickLookupOverlayWindow();
  const routeSearchStr = useRouterState({
    select: (s) => s.location.searchStr,
  });
  const routeQuery = useMemo(
    () =>
      readQueryFromSearchStr(routeSearchStr) || readInitialQueryFromLocation(),
    [routeSearchStr],
  );
  const [query, setQuery] = useState<string>(() => routeQuery);
  const lastRouteQueryRef = useRef(routeQuery);
  const dictReqIdRef = useRef(0);
  const packVersionRef = useRef(packVersion);
  packVersionRef.current = packVersion;
  const [indexState, setIndexState] = useState<{
    pack: ContentPack | null;
    packVersion: number;
    index: UnifiedSearchIndex | null;
    hasExtDict: boolean;
  } | null>(null);
  const [conjugationTarget, setConjugationTarget] =
    useState<ConjugationTarget | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const prev = lastRouteQueryRef.current;
    if (routeQuery === prev) return;
    lastRouteQueryRef.current = routeQuery;
    setQuery((current) => resolveNextLookupQuery(current, prev, routeQuery));
  }, [routeQuery]);

  // Strictly read optional dict-javi-core from Dexie (quick-lookup capability grants no fs access).
  const loadSearchIndex = useCallback(
    async (isCancelled?: () => boolean) => {
      if (typeof window === "undefined" || !pack) return;
      const reqId = ++dictReqIdRef.current;
      const targetPackVersion = packVersionRef.current;
      try {
        const result = await sharedExtensionCache.getUnifiedSearchIndex(pack, {
          dexieOnly: true,
        });
        if (isCancelled?.() || reqId !== dictReqIdRef.current) return;
        if (
          !result.hasExtDict &&
          initialExtEntries &&
          initialExtEntries.length > 0
        ) {
          setIndexState({
            pack,
            packVersion: targetPackVersion,
            index: buildUnifiedSearchIndex(pack, initialExtEntries),
            hasExtDict: true,
          });
          return;
        }
        setIndexState({
          pack,
          packVersion: targetPackVersion,
          index: result.index,
          hasExtDict: result.hasExtDict,
        });
      } catch {
        // Optional dict-javi-core is absent or unreadable.
        if (isCancelled?.() || reqId !== dictReqIdRef.current) return;
        setIndexState(null);
      }
    },
    [pack, initialExtEntries],
  );

  useEffect(() => {
    void packVersion;
    let cancelled = false;
    void loadSearchIndex(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, [loadSearchIndex, packVersion]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    inputRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (conjugationTarget) {
        setConjugationTarget(null);
        return;
      }
      if (isTauri()) {
        void getCurrentWindow()
          .hide()
          .catch(() => undefined);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [conjugationTarget]);

  useEffect(() => {
    if (typeof window === "undefined" || !isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;

    void listen(QUICK_LOOKUP_OPEN_EVENT, async () => {
      setConjugationTarget(null);
      inputRef.current?.focus();
      inputRef.current?.select();
      setIndexState(null);
      sharedExtensionCache.invalidate("dict-javi-core");
      void loadSearchIndex(() => disposed);

      try {
        const setting = await db.settings.get(
          QUICK_LOOKUP_CLIPBOARD_SETTING_KEY,
        );
        if (setting?.value !== true || !navigator.clipboard?.readText) return;
        const raw = await navigator.clipboard.readText();
        const filtered = filterClipboardForLookup(raw, true);
        if (filtered !== null && !disposed) {
          setQuery(filtered);
        }
      } catch {
        // Silently ignore NotAllowedError or denied clipboard focus without toast or logging.
      }
    })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => undefined);

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [loadSearchIndex]);

  const matchedIndexState =
    pack &&
    indexState &&
    indexState.pack === pack &&
    indexState.packVersion === packVersion
      ? indexState
      : null;

  const fallbackIndex = useMemo(
    () =>
      pack &&
      !matchedIndexState &&
      (typeof window === "undefined" ||
        Boolean(initialExtEntries && initialExtEntries.length > 0))
        ? buildUnifiedSearchIndex(pack, initialExtEntries)
        : null,
    [pack, matchedIndexState, initialExtEntries],
  );

  const index = matchedIndexState?.index ?? fallbackIndex;

  const knowledgeGraph = useMemo(
    () => (pack ? buildMinnaKnowledgeGraph(pack) : null),
    [pack],
  );

  // Fast typing drops the searches in between instead of queueing them.
  const deferredQuery = useDeferredValue(query);
  const hits = useMemo(() => {
    if (!index || !deferredQuery.trim()) return [];
    return index.search(deferredQuery, 16);
  }, [index, deferredQuery]);

  const hasExtDict =
    matchedIndexState?.hasExtDict ??
    Boolean(initialExtEntries && initialExtEntries.length > 0);

  return (
    <main
      data-ocid="quick_lookup.page"
      className="mx-auto flex min-h-screen max-w-lg flex-col gap-3 bg-background p-4 text-foreground"
    >
      <header className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <BookMarked className="size-5 text-primary" aria-hidden="true" />
          <h1 className="font-display text-lg font-semibold">Tra nhanh JLPT</h1>
        </div>
        {isTauri() && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Ẩn cửa sổ tra nhanh"
            data-ocid="quick_lookup.hide_button"
            className="min-h-11 min-w-11"
            onClick={() =>
              void getCurrentWindow()
                .hide()
                .catch(() => undefined)
            }
          >
            <X className="size-4" aria-hidden="true" />
          </Button>
        )}
      </header>

      {conjugationTarget ? (
        <ConjugationDrawer
          word={conjugationTarget.word}
          reading={conjugationTarget.reading}
          wordClass={conjugationTarget.wordClass}
          onClose={() => setConjugationTarget(null)}
        />
      ) : (
        <>
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <input
              ref={inputRef}
              type="search"
              value={query}
              maxLength={MAX_LOOKUP_CHARS}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Gõ Kanji, Kana, Romaji hoặc nghĩa tiếng Việt..."
              aria-label="Tra cứu nhanh từ vựng, kanji, ngữ pháp"
              data-ocid="quick_lookup.input"
              className="min-h-11 w-full rounded-lg border bg-card pr-3 pl-9 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>

          <p className="text-xs text-muted-foreground">
            {hasExtDict
              ? "Tra ngoại tuyến Minna N4 & từ điển mở. Nhấn Esc để ẩn."
              : "Tra ngoại tuyến từ vựng, kanji và ngữ pháp Minna N4. Nhấn Esc để ẩn."}
          </p>

          {!deferredQuery.trim() ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              Nhập từ tiếng Nhật hoặc tiếng Việt để tra nhanh.
            </p>
          ) : hits.length === 0 ? (
            <p
              data-ocid="quick_lookup.empty"
              className="py-10 text-center text-sm text-muted-foreground"
            >
              Không tìm thấy kết quả phù hợp cho “{deferredQuery.trim()}”.
            </p>
          ) : (
            <ul
              data-ocid="quick_lookup.results"
              className="flex-1 divide-y overflow-y-auto rounded-lg border bg-card"
            >
              {hits.map((hit) => {
                const wordClass =
                  hit.wordClass ??
                  inferWordClass(hit.primary, hit.reading || hit.primary) ??
                  undefined;
                const crossLinks = knowledgeGraph
                  ? knowledgeGraph.forWord(
                      hit.primary,
                      hit.reading || undefined,
                    )
                  : [];

                return (
                  <li key={`${hit.source}:${hit.id}`} className="space-y-2 p-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            lang="ja"
                            className="font-jp-sans text-lg font-semibold text-foreground"
                          >
                            {hit.primary}
                          </span>
                          {hit.reading && hit.reading !== hit.primary && (
                            <span
                              lang="ja"
                              className="font-jp-sans text-sm text-muted-foreground"
                            >
                              {hit.reading}
                            </span>
                          )}
                          {hit.hanViet && (
                            <Badge
                              variant="outline"
                              className="text-xs font-medium"
                            >
                              {hit.hanViet}
                            </Badge>
                          )}
                          {hit.pitch &&
                            hit.pitch.length > 0 &&
                            hit.reading &&
                            hit.pitch[0] !== undefined && (
                              <PitchBadge
                                reading={hit.reading}
                                downstep={hit.pitch[0]}
                              />
                            )}
                        </div>
                        <p className="text-sm text-foreground/90">
                          {hit.meaning}
                        </p>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <Badge variant="secondary">
                            {SOURCE_LABELS[hit.source]}
                          </Badge>
                          {hit.lesson !== undefined && (
                            <span>Bài {hit.lesson}</span>
                          )}
                        </div>
                        <DictSourceBadges
                          hit={hit}
                          disableExternalLinks={isOverlayWindow}
                        />
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        <SpeakButton
                          textJa={hit.reading || hit.primary}
                          label={hit.primary}
                          ocid={`quick_lookup.speak.${hit.id}`}
                        />
                        {wordClass && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="min-h-11 gap-1.5"
                            data-ocid={`quick_lookup.conjugate.${hit.id}`}
                            onClick={() =>
                              setConjugationTarget({
                                word: hit.primary,
                                reading: hit.reading || hit.primary,
                                wordClass,
                              })
                            }
                          >
                            <TableProperties
                              className="size-4"
                              aria-hidden="true"
                            />
                            13 thể
                          </Button>
                        )}
                      </div>
                    </div>

                    {!isOverlayWindow && crossLinks.length > 0 && (
                      <MinnaCrossLinks links={crossLinks} maxItems={3} />
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </main>
  );
}

export default QuickLookupPage;
