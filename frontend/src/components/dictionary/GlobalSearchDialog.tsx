import { PitchBadge } from "@/components/audio/PitchBadge";
import { SpeakButton } from "@/components/audio/SpeakButton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { MAX_LOOKUP_CHARS } from "@/core/dictionary/search";
import type {
  UnifiedSearchHit,
  UnifiedSearchSource,
} from "@/core/dictionary/search";
import type { WordClass } from "@/core/japanese/conjugate";
import { isExamTimedLocked, useExamTimedLock } from "@/hooks/useExamTimedLock";
import { useGlobalSearch } from "@/hooks/useGlobalSearch";
import { Link } from "@tanstack/react-router";
import { BookMarked, Search, TableProperties } from "lucide-react";
import { useDeferredValue, useEffect, useRef, useState } from "react";
import { ConjugationDrawer } from "./ConjugationDrawer";
import { DictSourceBadges } from "./DictSourceBadges";

export const OPEN_GLOBAL_SEARCH_EVENT = "luyen:open-global-search";

export function openGlobalSearch(): void {
  if (typeof window === "undefined" || isExamTimedLocked()) return;
  window.dispatchEvent(new CustomEvent(OPEN_GLOBAL_SEARCH_EVENT));
}

export function isGlobalSearchShortcut(event: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
}): boolean {
  if (isExamTimedLocked()) return false;
  return (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k";
}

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

export function GlobalSearchResults({
  hits,
  query,
  onOpenConjugation,
  onSelectHit,
}: {
  hits: UnifiedSearchHit[];
  query: string;
  onOpenConjugation: (target: ConjugationTarget) => void;
  onSelectHit: () => void;
}) {
  if (!query.trim()) {
    return (
      <p className="py-8 text-center text-sm text-muted-foreground">
        Nhập tiếng Nhật (Kanji, Kana, Romaji) hoặc tiếng Việt không dấu để tra
        nhanh.
      </p>
    );
  }

  if (hits.length === 0) {
    return (
      <p
        data-ocid="dictionary.search.empty"
        className="py-8 text-center text-sm text-muted-foreground"
      >
        Không tìm thấy kết quả phù hợp cho “{query.trim()}”.
      </p>
    );
  }

  return (
    <ul
      data-ocid="dictionary.search.results"
      className="max-h-96 divide-y overflow-y-auto rounded-lg border"
    >
      {hits.map((hit) => (
        <li
          key={`${hit.source}:${hit.id}`}
          className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span
                lang="ja"
                className="font-jp-sans text-lg font-semibold text-foreground"
              >
                {hit.primary}
              </span>
              {hit.reading && (
                <span
                  lang="ja"
                  className="font-jp-sans text-sm text-muted-foreground"
                >
                  {hit.reading}
                </span>
              )}
              {hit.hanViet && (
                <Badge variant="outline" className="text-xs font-medium">
                  {hit.hanViet}
                </Badge>
              )}
              {hit.pitch &&
                hit.pitch.length > 0 &&
                hit.reading &&
                hit.pitch[0] !== undefined && (
                  <PitchBadge reading={hit.reading} downstep={hit.pitch[0]} />
                )}
            </div>
            <p className="text-sm text-foreground/90">{hit.meaning}</p>
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <Badge variant="secondary">{SOURCE_LABELS[hit.source]}</Badge>
              {hit.lesson !== undefined && <span>Bài {hit.lesson}</span>}
              {hit.route && (
                <Link
                  to={hit.route.to}
                  params={hit.route.params}
                  onClick={onSelectHit}
                  className="inline-flex min-h-11 items-center text-primary underline underline-offset-4"
                >
                  Mở trong giáo trình
                </Link>
              )}
            </div>
            <DictSourceBadges hit={hit} />
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <SpeakButton
              textJa={hit.reading || hit.primary}
              label={hit.primary}
              ocid={`dictionary.hit.speak.${hit.id}`}
            />
            {hit.wordClass && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-11 gap-1.5"
                data-ocid={`dictionary.hit.conjugate.${hit.id}`}
                onClick={() =>
                  onOpenConjugation({
                    word: hit.primary,
                    reading: hit.reading || hit.primary,
                    wordClass: hit.wordClass as WordClass,
                  })
                }
              >
                <TableProperties className="size-4" aria-hidden="true" />
                Chia 13 thể
              </Button>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function GlobalSearchDialog() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  // Fast typing drops the searches in between instead of queueing them.
  const deferredQuery = useDeferredValue(query);
  const [conjugationTarget, setConjugationTarget] =
    useState<ConjugationTarget | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const examLocked = useExamTimedLock();
  const { hits, hasExtDict } = useGlobalSearch(
    deferredQuery,
    24,
    undefined,
    open,
  );

  useEffect(() => {
    if (examLocked) {
      setOpen(false);
    }
  }, [examLocked]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        !((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k")
      ) {
        return;
      }
      event.preventDefault();
      if (isExamTimedLocked()) return;
      setOpen((prev) => !prev);
    };
    const handleOpenEvent = () => {
      if (isExamTimedLocked()) return;
      setOpen(true);
    };
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener(OPEN_GLOBAL_SEARCH_EVENT, handleOpenEvent);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener(OPEN_GLOBAL_SEARCH_EVENT, handleOpenEvent);
    };
  }, []);

  useEffect(() => {
    if (!open || examLocked) {
      setConjugationTarget(null);
      return;
    }
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(timer);
  }, [open, examLocked]);

  return (
    <Dialog
      open={open && !examLocked}
      onOpenChange={(next) => {
        if (examLocked) {
          setOpen(false);
          return;
        }
        setOpen(next);
      }}
    >
      <DialogContent
        data-ocid="dictionary.global_search.dialog"
        className="max-w-2xl"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <BookMarked className="size-5 text-primary" aria-hidden="true" />
            Tra cứu nhanh Nhật – Việt
          </DialogTitle>
          <DialogDescription>
            {hasExtDict
              ? "Tra từ vựng, kanji, ngữ pháp Minna N4 và gói từ điển mở ngoại tuyến."
              : "Tra ngoại tuyến toàn bộ từ vựng, kanji, từ ghép và ngữ pháp Minna N4."}
          </DialogDescription>
        </DialogHeader>

        {conjugationTarget ? (
          <ConjugationDrawer
            word={conjugationTarget.word}
            reading={conjugationTarget.reading}
            wordClass={conjugationTarget.wordClass}
            onClose={() => setConjugationTarget(null)}
          />
        ) : (
          <div className="space-y-3">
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
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Gõ Kanji, Hiragana, Romaji hoặc nghĩa tiếng Việt..."
                aria-label="Tra cứu từ vựng, kanji, ngữ pháp"
                data-ocid="dictionary.global_search.input"
                className="min-h-11 w-full rounded-lg border bg-background pr-3 pl-9 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </div>

            <GlobalSearchResults
              hits={hits}
              query={deferredQuery}
              onOpenConjugation={setConjugationTarget}
              onSelectHit={() => setOpen(false)}
            />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
