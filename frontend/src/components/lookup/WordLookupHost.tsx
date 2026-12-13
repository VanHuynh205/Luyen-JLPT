import { useAuth } from "@/adapters/auth/session";
import { notebookStore } from "@/adapters/local-store/notebooks";
import { srsStore } from "@/adapters/local-store/srs";
import { PitchBadge } from "@/components/audio/PitchBadge";
import { SpeakButton } from "@/components/audio/SpeakButton";
import { ConjugationDrawer } from "@/components/dictionary/ConjugationDrawer";
import { DictSourceBadges } from "@/components/dictionary/DictSourceBadges";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  buildClozeDedupeKey,
  buildDeterministicUuidV4,
  extractSentenceCloze,
} from "@/core/cloze/extract";
import { buildMinnaKnowledgeGraph } from "@/core/content/knowledgeGraph";
import type { ContentPack } from "@/core/content/types";
import type { UnifiedSearchHit } from "@/core/dictionary/search";
import { inferWordClass } from "@/core/japanese/conjugate";
import { normalizeQuery } from "@/core/japanese/normalize";
import type {
  NotebookItemRecord,
  NotebookItemType,
} from "@/core/notebook/types";
import { useIsMobile } from "@/hooks/use-mobile";
import { useContent } from "@/hooks/useContent";
import { useGlobalSearch } from "@/hooks/useGlobalSearch";
import { resolveNotebookSrsKey, useNotebookOwner } from "@/hooks/useNotebooks";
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

export function selectPrimaryLookupHit(
  hits: readonly UnifiedSearchHit[],
  selection: LookupSelection | null,
): UnifiedSearchHit | null {
  if (!selection || hits.length === 0) return null;
  const surfaceNorm = normalizeQuery(selection.surface);
  const readingNorm = selection.reading
    ? normalizeQuery(selection.reading)
    : "";

  if (readingNorm) {
    const exactPair = hits.find(
      (h) =>
        normalizeQuery(h.primary) === surfaceNorm &&
        normalizeQuery(h.reading ?? "") === readingNorm,
    );
    if (exactPair) return exactPair;
  }

  const exactSurface = hits.find(
    (h) => normalizeQuery(h.primary) === surfaceNorm,
  );
  if (exactSurface) return exactSurface;

  if (readingNorm) {
    const exactReading = hits.find(
      (h) => normalizeQuery(h.reading ?? "") === readingNorm,
    );
    if (exactReading) return exactReading;
  }

  return hits[0] ?? null;
}

type ExistingLookupItem = Pick<
  NotebookItemRecord,
  "id" | "reading" | "itemRefId"
> & {
  notebookId?: string;
  itemType?: NotebookItemType;
  meaning?: string;
  payload?: Record<string, unknown>;
};

export function buildLookupNotebookItemInput(params: {
  notebookId: string;
  selection: LookupSelection;
  primaryHit: UnifiedSearchHit | null;
  primary: string;
  reading: string;
  hanViet?: string;
  existingItems?: ReadonlyArray<ExistingLookupItem>;
  allOwnerItems?: ReadonlyArray<ExistingLookupItem>;
}) {
  const {
    notebookId,
    selection,
    primaryHit,
    primary,
    reading,
    hanViet,
    existingItems,
    allOwnerItems,
  } = params;
  const itemType: NotebookItemType =
    primaryHit?.source === "minna-kanji"
      ? "kanji"
      : primaryHit?.source === "minna-compound"
        ? "compound"
        : primaryHit?.source === "minna-grammar"
          ? "grammar"
          : "vocab";
  const meaningLang = primaryHit?.meaningLang;
  const isEnglishOnly = meaningLang === "en";
  const rawMeaning = primaryHit?.meaning ?? "";
  const displayMeaning = isEnglishOnly
    ? rawMeaning
      ? `[EN] ${rawMeaning}`
      : primary
    : rawMeaning || primary;
  const legacyId = buildDeterministicUuidV4(
    `lookup|${notebookId}|${itemType}|${primary}`,
  );
  const readingNorm = normalizeQuery(reading);
  const isLongHitId = Boolean(
    primaryHit?.id && [...primaryHit.id].length > 128,
  );
  const storedItemRefId = primaryHit?.id
    ? isLongHitId
      ? buildDeterministicUuidV4(`srs|${primaryHit.source}|${primaryHit.id}`)
      : primaryHit.id
    : undefined;
  const identityKey = primaryHit?.id
    ? `ref:${primaryHit.source}:${primaryHit.id}`
    : `reading:${readingNorm}`;
  const scopedId = buildDeterministicUuidV4(
    `lookup|${notebookId}|${itemType}|${primary}|${identityKey}`,
  );
  const existingScoped = existingItems?.find((item) => item.id === scopedId);
  const legacyMatch = existingScoped
    ? undefined
    : existingItems?.find((item) => {
        const existingHitSource =
          typeof item.payload?.hitSource === "string"
            ? item.payload.hitSource
            : undefined;
        const sourceCompatible = existingHitSource
          ? existingHitSource === primaryHit?.source
          : !item.itemRefId || itemType !== "vocab";
        const refCompatible =
          !item.itemRefId ||
          ((item.itemRefId === storedItemRefId ||
            item.itemRefId === primaryHit?.id) &&
            Boolean(item.payload?.itemRefHashed) === isLongHitId);
        return (
          item.id === legacyId &&
          (!item.reading || normalizeQuery(item.reading) === readingNorm) &&
          refCompatible &&
          sourceCompatible
        );
      });
  const itemId = legacyMatch ? legacyId : scopedId;
  const existingSelf = existingScoped ?? legacyMatch;
  const proposedSrs = resolveNotebookSrsKey({
    id: itemId,
    itemType,
    ...(storedItemRefId ? { itemRefId: storedItemRefId } : {}),
    payload: {
      ...(primaryHit?.source ? { hitSource: primaryHit.source } : {}),
      ...(isLongHitId ? { itemRefHashed: true } : {}),
    },
  });
  const conflictPool = allOwnerItems ?? existingItems;
  const hasAmbiguousLegacyRefConflict =
    legacyMatch === undefined &&
    storedItemRefId !== undefined &&
    Boolean(
      conflictPool?.some((item) => {
        const isDifferentRow =
          (item.notebookId !== undefined && item.notebookId !== notebookId) ||
          item.id !== itemId;
        if (!isDifferentRow) return false;
        const itemSrs = resolveNotebookSrsKey(item);
        if (
          itemSrs.cardType !== proposedSrs.cardType ||
          itemSrs.itemId !== proposedSrs.itemId
        ) {
          return false;
        }
        const itemHitSource =
          typeof item.payload?.hitSource === "string"
            ? item.payload.hitSource
            : undefined;
        return itemHitSource !== primaryHit?.source;
      }),
    );
  const shouldIsolateSrsKey =
    existingSelf?.payload?.isolateSrsKey === true ||
    hasAmbiguousLegacyRefConflict;
  const existingLegacySrsId =
    typeof existingSelf?.payload?.legacySrsItemId === "string" &&
    existingSelf.payload.legacySrsItemId.length > 0
      ? existingSelf.payload.legacySrsItemId
      : undefined;
  const legacyHasNoHitSource =
    legacyMatch !== undefined &&
    typeof legacyMatch.payload?.hitSource !== "string";
  const preservedLegacySrsId =
    existingLegacySrsId ??
    (legacyHasNoHitSource
      ? legacyMatch.itemRefId?.trim() || `nb:${legacyMatch.id}`
      : undefined);

  return {
    id: itemId,
    notebookId,
    itemType,
    ...(storedItemRefId ? { itemRefId: storedItemRefId } : {}),
    front: truncateChars(primary, 200),
    reading: truncateChars(reading, 200),
    hanViet: truncateChars(hanViet ?? "", 120),
    meaning: truncateChars(displayMeaning, 500),
    note: truncateChars(selection.sourceLabel, 1000),
    payload: {
      sourceLabel: selection.sourceLabel,
      ...(primaryHit?.source ? { hitSource: primaryHit.source } : {}),
      ...(isLongHitId ? { itemRefHashed: true } : {}),
      ...(shouldIsolateSrsKey ? { isolateSrsKey: true } : {}),
      ...(preservedLegacySrsId
        ? { legacySrsItemId: preservedLegacySrsId }
        : {}),
      ...(meaningLang ? { meaningLang } : {}),
      ...(isEnglishOnly && rawMeaning
        ? { meaningEn: truncateChars(rawMeaning, 500) }
        : {}),
    },
  };
}

export function buildClozeNotebookItemInput(params: {
  notebookId: string;
  selection: LookupSelection;
  primaryHit: UnifiedSearchHit | null;
  reading: string;
  hanViet?: string;
}) {
  const { notebookId, selection, primaryHit, reading, hanViet } = params;
  const meaningLang = primaryHit?.meaningLang;
  const isEnglishOnly = meaningLang === "en";
  const rawMeaning = primaryHit?.meaning ?? "";
  const cloze = extractSentenceCloze({
    fullText: selection.sentenceJa,
    targetWord: selection.surface,
    offsetHint: selection.offsetHint,
    meaningVi: isEnglishOnly ? "" : rawMeaning || selection.surface,
    meaningEn: isEnglishOnly ? rawMeaning : undefined,
    meaningLang,
    targetReading: reading || undefined,
    hanViet,
    sentenceTranslationVi: selection.sentenceTranslationVi,
    sourceLabel: selection.sourceLabel,
    audioKey: selection.audioKey,
  });
  const dedupeKey = buildClozeDedupeKey(cloze.sentenceJa, cloze.targetWord);
  const itemId = buildClozeNotebookItemId(notebookId, dedupeKey);
  const itemMeaning = isEnglishOnly
    ? `${cloze.targetWord}: [EN] ${cloze.meaningEn || cloze.targetWord}`
    : `${cloze.targetWord}: ${cloze.meaningVi}`;

  return {
    dedupeKey,
    item: {
      id: itemId,
      notebookId,
      itemType: "cloze" as const,
      itemRefId: dedupeKey,
      front: truncateChars(cloze.clozeJa, 200),
      reading: truncateChars(cloze.targetReading ?? "", 200),
      hanViet: truncateChars(cloze.hanViet ?? "", 120),
      meaning: truncateChars(itemMeaning, 500),
      note: truncateChars(cloze.sourceLabel, 1000),
      payload: {
        sentenceJa: cloze.sentenceJa,
        clozeJa: cloze.clozeJa,
        targetWord: cloze.targetWord,
        ...(cloze.targetReading ? { targetReading: cloze.targetReading } : {}),
        ...(cloze.hanViet ? { hanViet: cloze.hanViet } : {}),
        meaningVi: cloze.meaningVi,
        ...(cloze.meaningEn ? { meaningEn: cloze.meaningEn } : {}),
        ...(cloze.meaningLang ? { meaningLang: cloze.meaningLang } : {}),
        ...(cloze.sentenceTranslationVi
          ? { sentenceTranslationVi: cloze.sentenceTranslationVi }
          : {}),
        sourceLabel: cloze.sourceLabel,
        ...(cloze.audioKey ? { audioKey: cloze.audioKey } : {}),
      },
    },
  };
}

function truncateChars(value: string, maxChars: number): string {
  const chars = [...value];
  return chars.length <= maxChars ? value : chars.slice(0, maxChars).join("");
}

export function deriveHanViet(
  surface: string,
  pack: ContentPack | null,
  reading?: string,
): string {
  if (!pack) return "";
  const trimmed = surface.trim();
  if (!trimmed) return "";

  if ([...trimmed].length === 1) {
    const kanjiEntry = pack.kanji.find((k) => k.kanji === trimmed);
    return kanjiEntry?.hanViet?.trim() ?? "";
  }

  const readingNorm = reading ? normalizeQuery(reading) : "";
  const compound = pack.compounds.find(
    (c) =>
      c.word === trimmed &&
      (!readingNorm || !c.reading || normalizeQuery(c.reading) === readingNorm),
  );
  if (!compound) return "";
  if (compound.hanViet?.trim()) return compound.hanViet.trim();

  const chars = trimmed.match(KANJI_CHAR_RE);
  if (!chars || chars.length === 0) return "";
  const kanjiMap = new Map(pack.kanji.map((k) => [k.kanji, k.hanViet]));
  const parts = chars
    .map((ch) => kanjiMap.get(ch)?.trim())
    .filter((v): v is string => Boolean(v));
  return parts.join(" ");
}

interface LookupNotebookStoreLike {
  listNotebooks(
    owner: string,
  ): Promise<ReadonlyArray<{ id: string; title: string }>>;
  saveNotebook(
    owner: string,
    input: { id: string; title: string; description: string },
  ): Promise<{ id: string }>;
  listItems(
    owner: string,
    notebookId: string,
  ): Promise<ReadonlyArray<ExistingLookupItem>>;
  upsertItem(
    owner: string,
    item: ReturnType<typeof buildLookupNotebookItemInput>,
  ): Promise<unknown>;
}

async function ensureDefaultNotebook(
  owner: string,
  title: string,
  description: string,
  store: Pick<
    LookupNotebookStoreLike,
    "listNotebooks" | "saveNotebook"
  > = notebookStore,
): Promise<string> {
  const existing = await store.listNotebooks(owner);
  const found = existing.find((nb) => nb.title === title);
  if (found) return found.id;
  const created = await store.saveNotebook(owner, {
    id: crypto.randomUUID(),
    title,
    description,
  });
  return created.id;
}

const ownerSaveQueues = new Map<string, Promise<unknown>>();

function withOwnerSaveLock<T>(owner: string, fn: () => Promise<T>): Promise<T> {
  const previous = ownerSaveQueues.get(owner) ?? Promise.resolve();
  const run = previous.catch(() => {}).then(fn);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  ownerSaveQueues.set(owner, tail);
  void tail.finally(() => {
    if (ownerSaveQueues.get(owner) === tail) {
      ownerSaveQueues.delete(owner);
    }
  });
  return run;
}

export function saveLookupToNotebook(params: {
  owner: string;
  selection: LookupSelection;
  primaryHit: UnifiedSearchHit | null;
  primary: string;
  reading: string;
  hanViet?: string;
  store?: LookupNotebookStoreLike;
}): Promise<ReturnType<typeof buildLookupNotebookItemInput>> {
  return withOwnerSaveLock(params.owner, async () => {
    const store = params.store ?? notebookStore;
    const notebooks = await store.listNotebooks(params.owner);
    const found = notebooks.find(
      (nb) => nb.title === DEFAULT_LOOKUP_NOTEBOOK_TITLE,
    );
    const notebookId = found
      ? found.id
      : (
          await store.saveNotebook(params.owner, {
            id: crypto.randomUUID(),
            title: DEFAULT_LOOKUP_NOTEBOOK_TITLE,
            description:
              "Từ vựng và Kanji lưu khi tra trực tiếp trong bài đọc, ngữ pháp và đề thi.",
          })
        ).id;
    const otherNotebookIds = notebooks
      .map((nb) => nb.id)
      .filter((id) => id !== notebookId);
    const [existingItems, ...otherItemsLists] = await Promise.all([
      store.listItems(params.owner, notebookId),
      ...otherNotebookIds.map((id) => store.listItems(params.owner, id)),
    ]);
    const allOwnerItems: ExistingLookupItem[] = [
      ...existingItems.map((item) => ({ ...item, notebookId })),
      ...otherItemsLists.flatMap((list, idx) => {
        const nbId = otherNotebookIds[idx];
        return list.map((item) => ({ ...item, notebookId: nbId }));
      }),
    ];
    const input = buildLookupNotebookItemInput({
      notebookId,
      selection: params.selection,
      primaryHit: params.primaryHit,
      primary: params.primary,
      reading: params.reading,
      hanViet: params.hanViet,
      existingItems,
      allOwnerItems,
    });
    await store.upsertItem(params.owner, input);
    return input;
  });
}

export function WordLookupHost({
  selection,
  onClose,
  forceMobile,
}: WordLookupHostProps) {
  const isViewportMobile = useIsMobile();
  const isMobile = forceMobile ?? isViewportMobile;
  const owner = useNotebookOwner();
  const { authReady = true, waitForAuthReady } = useAuth();
  const { pack, level } = useContent();
  const cache = useQueryClient();
  const [conjugationOpen, setConjugationOpen] = useState(false);
  const [savingNotebook, setSavingNotebook] = useState(false);
  const [savingCloze, setSavingCloze] = useState(false);

  const query = selection?.surface ?? "";
  const { hits } = useGlobalSearch(
    query,
    6,
    selection?.reading,
    Boolean(selection),
  );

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

  const primaryHit = useMemo(
    () => selectPrimaryLookupHit(hits, selection),
    [hits, selection],
  );

  const primary = primaryHit?.primary ?? selection?.surface ?? "";
  const reading = primaryHit?.reading || selection?.reading || "";
  const trustedHitHanViet =
    primaryHit?.hanViet?.trim() &&
    (primaryHit.source.startsWith("minna-") ||
      primaryHit.hanVietStatus === "reviewed")
      ? primaryHit.hanViet.trim()
      : undefined;
  const hanViet =
    trustedHitHanViet || deriveHanViet(primary, pack, reading) || undefined;
  const meaningVi = primaryHit?.meaning ?? "";
  const pitchMatchesSelection =
    Boolean(selection && primaryHit) &&
    primaryHit?.primary.trim() === selection?.surface.trim() &&
    (!selection?.reading?.trim() ||
      !primaryHit?.reading?.trim() ||
      normalizeQuery(primaryHit.reading) === normalizeQuery(selection.reading));
  const pitchDownstep = pitchMatchesSelection
    ? primaryHit?.pitch?.[0]
    : undefined;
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
      const settledOwner = authReady ? owner : await waitForAuthReady();
      await saveLookupToNotebook({
        owner: settledOwner,
        selection,
        primaryHit,
        primary,
        reading,
        hanViet,
      });
      void cache.invalidateQueries({ queryKey: ["notebooks", settledOwner] });
      void cache.invalidateQueries({
        queryKey: ["notebook-items", settledOwner],
      });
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
      const settledOwner = authReady ? owner : await waitForAuthReady();
      const notebookId = await ensureDefaultNotebook(
        settledOwner,
        DEFAULT_CLOZE_NOTEBOOK_TITLE,
        "Thẻ Cloze điền khuyết khai thác 1 chạm từ bài đọc, ví dụ ngữ pháp và đề thi.",
      );
      const { dedupeKey, item } = buildClozeNotebookItemInput({
        notebookId,
        selection,
        primaryHit,
        reading,
        hanViet,
      });
      await notebookStore.upsertItem(settledOwner, item);
      await srsStore.ensureCard(
        { owner: settledOwner, level },
        { cardType: "cloze", itemId: dedupeKey },
      );
      void cache.invalidateQueries({ queryKey: ["notebooks", settledOwner] });
      void cache.invalidateQueries({
        queryKey: ["notebook-items", settledOwner],
      });
      void cache.invalidateQueries({ queryKey: ["srs", settledOwner, level] });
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

      {primaryHit && (
        <div className="mt-2">
          <DictSourceBadges hit={primaryHit} />
        </div>
      )}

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
