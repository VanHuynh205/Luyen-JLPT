import { createDexieExtensionStore } from "@/adapters/extensions/dexieExtensionStore";
import { db } from "@/adapters/local-store/db";
import { PitchBadge } from "@/components/audio/PitchBadge";
import { SpeakButton } from "@/components/audio/SpeakButton";
import { ConjugationDrawer } from "@/components/dictionary/ConjugationDrawer";
import { MinnaCrossLinks } from "@/components/lookup/MinnaCrossLinks";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { buildMinnaKnowledgeGraph } from "@/core/content/knowledgeGraph";
import {
  type UnifiedSearchSource,
  buildUnifiedSearchIndex,
} from "@/core/dictionary/search";
import type { DictEntry, DictPack } from "@/core/dictionary/types";
import { validateDictPack } from "@/core/dictionary/validate";
import { type WordClass, inferWordClass } from "@/core/japanese/conjugate";
import { filterClipboardForLookup } from "@/core/native/clipboardGuard";
import { useContent } from "@/hooks/useContent";
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { BookMarked, Search, TableProperties, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

export const QUICK_LOOKUP_CLIPBOARD_SETTING_KEY = "quickLookupReadClipboard";
const QUICK_LOOKUP_OPEN_EVENT = "quick-lookup:open";
const MAX_QUERY_CODE_POINTS = 120;
// biome-ignore lint/suspicious/noControlCharactersInRegex: strip C0/DEL controls from URL query input.
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/g;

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

function sanitizeInitialQuery(raw: string | null): string {
  if (!raw) return "";
  const cleaned = raw
    .replace(CONTROL_CHARS_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
  const chars = [...cleaned];
  return chars.length <= MAX_QUERY_CODE_POINTS
    ? cleaned
    : chars.slice(0, MAX_QUERY_CODE_POINTS).join("");
}

function readInitialQueryFromLocation(): string {
  if (typeof window === "undefined") return "";
  const fromSearch = new URLSearchParams(window.location.search).get("q");
  if (fromSearch) return sanitizeInitialQuery(fromSearch);

  const hash = window.location.hash;
  const queryStart = hash.indexOf("?");
  if (queryStart >= 0) {
    const fromHash = new URLSearchParams(hash.slice(queryStart + 1)).get("q");
    if (fromHash) return sanitizeInitialQuery(fromHash);
  }
  return "";
}

export function QuickLookupPage() {
  const { pack } = useContent();
  const [query, setQuery] = useState<string>(() =>
    readInitialQueryFromLocation(),
  );
  const [extEntries, setExtEntries] = useState<
    readonly DictEntry[] | undefined
  >(undefined);
  const [conjugationTarget, setConjugationTarget] =
    useState<ConjugationTarget | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Strictly read optional dict-javi-core from Dexie (quick-lookup capability grants no fs access).
  useEffect(() => {
    if (typeof window === "undefined") return;
    let cancelled = false;
    const dexieStore = createDexieExtensionStore();
    void dexieStore
      .getEntryJson<DictPack>("dict-javi-core", "dict.json")
      .then((raw) => {
        if (cancelled || !raw) return;
        const checked = validateDictPack(raw);
        if (checked.ok) {
          setExtEntries(checked.value.entries);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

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
  }, []);

  const index = useMemo(
    () => (pack ? buildUnifiedSearchIndex(pack, extEntries) : null),
    [pack, extEntries],
  );

  const knowledgeGraph = useMemo(
    () => (pack ? buildMinnaKnowledgeGraph(pack) : null),
    [pack],
  );

  const hits = useMemo(() => {
    if (!index || !query.trim()) return [];
    return index.search(query, 16);
  }, [index, query]);

  const hasExtDict = Boolean(extEntries && extEntries.length > 0);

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

          {!query.trim() ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              Nhập từ tiếng Nhật hoặc tiếng Việt để tra nhanh.
            </p>
          ) : hits.length === 0 ? (
            <p
              data-ocid="quick_lookup.empty"
              className="py-10 text-center text-sm text-muted-foreground"
            >
              Không tìm thấy kết quả phù hợp cho “{query.trim()}”.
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

                    {crossLinks.length > 0 && (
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
