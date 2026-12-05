import { notebookStore } from "@/adapters/local-store/notebooks";
import { srsStore } from "@/adapters/local-store/srs";
import { PitchBadge } from "@/components/audio/PitchBadge";
import { SpeakButton } from "@/components/audio/SpeakButton";
import { ConjugationDrawer } from "@/components/dictionary/ConjugationDrawer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  buildClozeDedupeKey,
  buildDeterministicUuidV4,
  extractSentenceCloze,
} from "@/core/cloze/extract";
import { buildMinnaKnowledgeGraph } from "@/core/content/knowledgeGraph";
import type { ContentPack } from "@/core/content/types";
import { inferWordClass } from "@/core/japanese/conjugate";
import type { NotebookItemType } from "@/core/notebook/types";
import { useIsMobile } from "@/hooks/use-mobile";
import { useContent } from "@/hooks/useContent";
import { useGlobalSearch } from "@/hooks/useGlobalSearch";
import { useNotebookOwner } from "@/hooks/useNotebooks";
import { useQueryClient } from "@tanstack/react-query";
import {
  BookmarkPlus,
  ChevronDown,
  ChevronUp,
  Scissors,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import type { LookupWordSelection } from "./InteractiveJaText";
import { MinnaCrossLinks } from "./MinnaCrossLinks";

export type LookupSelection = LookupWordSelection;

export interface WordLookupHostProps {
  selection: LookupSelection | null;
  onClose: () => void;
  forceMobile?: boolean;
}

const DEFAULT_CLOZE_NOTEBOOK_TITLE = "Câu khai thác";
const DEFAULT_LOOKUP_NOTEBOOK_TITLE = "Từ đã tra";
const KANJI_CHAR_RE = /[\u4e00-\u9faf]/g;

export function buildClozeNotebookItemId(
  notebookId: string,
  dedupeKey: string,
): string {
  return buildDeterministicUuidV4(`cloze|${notebookId}|${dedupeKey}`);
}

function truncateChars(value: string, maxChars: number): string {
  const chars = [...value];
  return chars.length <= maxChars ? value : chars.slice(0, maxChars).join("");
}

function deriveHanViet(surface: string, pack: ContentPack | null): string {
  if (!pack) return "";
  const chars = surface.match(KANJI_CHAR_RE);
  if (!chars || chars.length === 0) return "";
  const kanjiMap = new Map(pack.kanji.map((k) => [k.kanji, k.hanViet]));
  const parts = chars
    .map((ch) => kanjiMap.get(ch))
    .filter((v): v is string => Boolean(v));
  return parts.join(" ");
}

async function ensureDefaultNotebook(
  owner: string,
  title: string,
  description: string,
): Promise<string> {
  const existing = await notebookStore.listNotebooks(owner);
  const found = existing.find((nb) => nb.title === title);
  if (found) return found.id;
  const created = await notebookStore.saveNotebook(owner, {
    id: crypto.randomUUID(),
    title,
    description,
  });
  return created.id;
}

export function WordLookupHost({
  selection,
  onClose,
  forceMobile,
}: WordLookupHostProps) {
  const isViewportMobile = useIsMobile();
  const isMobile = forceMobile ?? isViewportMobile;
  const owner = useNotebookOwner();
  const { pack, level } = useContent();
  const cache = useQueryClient();
  const [conjugationOpen, setConjugationOpen] = useState(false);
  const [savingNotebook, setSavingNotebook] = useState(false);
  const [savingCloze, setSavingCloze] = useState(false);

  const query = selection?.surface ?? "";
  const { hits } = useGlobalSearch(query, 6);

  const selectionKey = selection
    ? `${selection.surface}:${selection.offsetHint ?? 0}`
    : "";

  useEffect(() => {
    void selectionKey;
    setConjugationOpen(false);
  }, [selectionKey]);

  useEffect(() => {
    if (!selection || typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selection, onClose]);

  const knowledgeGraph = useMemo(
    () => (pack ? buildMinnaKnowledgeGraph(pack) : null),
    [pack],
  );

  const primaryHit = useMemo(() => {
    if (!selection || hits.length === 0) return null;
    const exact = hits.find(
      (h) =>
        h.primary === selection.surface ||
        (selection.reading && h.reading === selection.reading),
    );
    return exact ?? hits[0] ?? null;
  }, [hits, selection]);

  const primary = primaryHit?.primary ?? selection?.surface ?? "";
  const reading = primaryHit?.reading || selection?.reading || "";
  const hanViet =
    primaryHit?.hanViet || deriveHanViet(primary, pack) || undefined;
  const meaningVi = primaryHit?.meaning ?? "";
  const pitchDownstep = primaryHit?.pitch?.[0];
  const wordClass = useMemo(
    () =>
      primaryHit?.wordClass ??
      (primary
        ? (inferWordClass(primary, reading || primary) ?? undefined)
        : undefined),
    [primary, primaryHit?.wordClass, reading],
  );

  const crossLinks = useMemo(() => {
    if (!knowledgeGraph || !primary) return [];
    return knowledgeGraph.forWord(primary, reading || undefined);
  }, [knowledgeGraph, primary, reading]);

  if (!selection) return null;

  const handleSaveToNotebook = async () => {
    if (savingNotebook) return;
    setSavingNotebook(true);
    try {
      const notebookId = await ensureDefaultNotebook(
        owner,
        DEFAULT_LOOKUP_NOTEBOOK_TITLE,
        "Từ vựng và Kanji lưu khi tra trực tiếp trong bài đọc, ngữ pháp và đề thi.",
      );
      const itemType: NotebookItemType =
        primaryHit?.source === "minna-kanji"
          ? "kanji"
          : primaryHit?.source === "minna-compound"
            ? "compound"
            : primaryHit?.source === "minna-grammar"
              ? "grammar"
              : "vocab";
      const itemId = buildDeterministicUuidV4(
        `lookup|${notebookId}|${itemType}|${primary}`,
      );
      await notebookStore.upsertItem(owner, {
        id: itemId,
        notebookId,
        itemType,
        ...(primaryHit?.id ? { itemRefId: primaryHit.id } : {}),
        front: truncateChars(primary, 200),
        reading: truncateChars(reading, 200),
        hanViet: truncateChars(hanViet ?? "", 120),
        meaning: truncateChars(meaningVi || primary, 500),
        note: truncateChars(selection.sourceLabel, 1000),
        payload: { sourceLabel: selection.sourceLabel },
      });
      void cache.invalidateQueries({ queryKey: ["notebooks", owner] });
      void cache.invalidateQueries({ queryKey: ["notebook-items", owner] });
      toast.success(
        `Đã lưu "${primary}" vào sổ tay "${DEFAULT_LOOKUP_NOTEBOOK_TITLE}".`,
      );
    } catch {
      toast.error("Không lưu được mục vào sổ tay.");
    } finally {
      setSavingNotebook(false);
    }
  };

  const handleCreateCloze = async () => {
    if (savingCloze) return;
    setSavingCloze(true);
    try {
      const cloze = extractSentenceCloze({
        fullText: selection.sentenceJa,
        targetWord: selection.surface,
        offsetHint: selection.offsetHint,
        meaningVi: meaningVi || selection.surface,
        targetReading: reading || undefined,
        hanViet,
        sentenceTranslationVi: selection.sentenceTranslationVi,
        sourceLabel: selection.sourceLabel,
        audioKey: selection.audioKey,
      });
      const dedupeKey = buildClozeDedupeKey(cloze.sentenceJa, cloze.targetWord);
      const notebookId = await ensureDefaultNotebook(
        owner,
        DEFAULT_CLOZE_NOTEBOOK_TITLE,
        "Thẻ Cloze điền khuyết khai thác 1 chạm từ bài đọc, ví dụ ngữ pháp và đề thi.",
      );
      const itemId = buildClozeNotebookItemId(notebookId, dedupeKey);
      await notebookStore.upsertItem(owner, {
        id: itemId,
        notebookId,
        itemType: "cloze",
        itemRefId: dedupeKey,
        front: truncateChars(cloze.clozeJa, 200),
        reading: truncateChars(cloze.targetReading ?? "", 200),
        hanViet: truncateChars(cloze.hanViet ?? "", 120),
        meaning: truncateChars(`${cloze.targetWord}: ${cloze.meaningVi}`, 500),
        note: truncateChars(cloze.sourceLabel, 1000),
        payload: {
          sentenceJa: cloze.sentenceJa,
          clozeJa: cloze.clozeJa,
          targetWord: cloze.targetWord,
          ...(cloze.targetReading
            ? { targetReading: cloze.targetReading }
            : {}),
          ...(cloze.hanViet ? { hanViet: cloze.hanViet } : {}),
          meaningVi: cloze.meaningVi,
          ...(cloze.sentenceTranslationVi
            ? { sentenceTranslationVi: cloze.sentenceTranslationVi }
            : {}),
          sourceLabel: cloze.sourceLabel,
          ...(cloze.audioKey ? { audioKey: cloze.audioKey } : {}),
        },
      });
      await srsStore.ensureCard(
        { owner, level },
        { cardType: "cloze", itemId: dedupeKey },
      );
      void cache.invalidateQueries({ queryKey: ["notebooks", owner] });
      void cache.invalidateQueries({ queryKey: ["notebook-items", owner] });
      void cache.invalidateQueries({ queryKey: ["srs", owner, level] });
      toast.success("Đã tạo thẻ Cloze và xếp lịch ôn FSRS.");
    } catch {
      toast.error("Không tạo được thẻ Cloze.");
    } finally {
      setSavingCloze(false);
    }
  };

  return (
    <dialog
      open
      aria-label={`Tra từ ${primary}`}
      data-ocid="word_lookup.host"
      data-layout={isMobile ? "sheet" : "popover"}
      className={
        isMobile
          ? "fixed inset-x-0 bottom-0 left-0 m-0 z-50 max-h-[45dvh] w-full max-w-none overflow-y-auto rounded-t-2xl border-t border-border bg-card p-4 pb-safe text-left text-foreground shadow-elevated"
          : "fixed inset-auto right-6 bottom-6 m-0 z-50 max-h-[75vh] w-full max-w-md overflow-y-auto rounded-2xl border border-border bg-card p-5 text-left text-foreground shadow-elevated"
      }
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              lang="ja"
              className="font-jp text-2xl font-semibold text-foreground"
            >
              {primary}
            </span>
            {reading && reading !== primary && (
              <span
                lang="ja"
                className="font-jp-sans text-sm text-muted-foreground"
              >
                {reading}
              </span>
            )}
            {pitchDownstep !== undefined && reading && (
              <PitchBadge
                reading={reading}
                downstep={pitchDownstep}
                ocid="word_lookup.pitch_badge"
              />
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {hanViet && (
              <Badge variant="outline" className="text-xs font-medium">
                {hanViet}
              </Badge>
            )}
            {primaryHit?.lesson !== undefined && (
              <Badge variant="secondary" className="text-xs">
                Bài {primaryHit.lesson}
              </Badge>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <SpeakButton
            textJa={reading || primary}
            label={primary}
            ocid="word_lookup.speak_button"
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onClose}
            aria-label="Đóng tra từ"
            data-ocid="word_lookup.close_button"
            className="min-h-11 min-w-11"
          >
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </div>

      <p className="mt-3 text-sm leading-relaxed text-foreground">
        {meaningVi ||
          "Chưa có trong từ điển ngoại tuyến — bạn vẫn có thể lưu sổ tay hoặc tạo thẻ Cloze từ câu này."}
      </p>

      {crossLinks.length > 0 && (
        <div className="mt-3">
          <MinnaCrossLinks
            links={crossLinks}
            maxItems={5}
            onNavigate={onClose}
          />
        </div>
      )}

      {wordClass && (
        <div className="mt-3 border-t border-border pt-3">
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-expanded={conjugationOpen}
            data-ocid="word_lookup.conjugation_toggle"
            className="min-h-11 w-full justify-between"
            onClick={() => setConjugationOpen((prev) => !prev)}
          >
            <span>Bảng chia 13 thể</span>
            {conjugationOpen ? (
              <ChevronUp className="size-4" aria-hidden="true" />
            ) : (
              <ChevronDown className="size-4" aria-hidden="true" />
            )}
          </Button>
          {conjugationOpen && (
            <div className="mt-3">
              <ConjugationDrawer
                word={primary}
                reading={reading || primary}
                wordClass={wordClass}
                onClose={() => setConjugationOpen(false)}
              />
            </div>
          )}
        </div>
      )}

      <div className="mt-4 flex flex-wrap gap-2 border-t border-border pt-3">
        <Button
          type="button"
          variant="outline"
          disabled={savingNotebook}
          data-ocid="word_lookup.save_notebook_button"
          className="min-h-11 flex-1 gap-1.5"
          onClick={() => void handleSaveToNotebook()}
        >
          <BookmarkPlus className="size-4" aria-hidden="true" />
          Lưu sổ tay
        </Button>
        <Button
          type="button"
          disabled={savingCloze}
          data-ocid="word_lookup.create_cloze_button"
          className="min-h-11 flex-1 gap-1.5"
          onClick={() => void handleCreateCloze()}
        >
          <Scissors className="size-4" aria-hidden="true" />
          Tạo thẻ Cloze
        </Button>
      </div>
    </dialog>
  );
}
