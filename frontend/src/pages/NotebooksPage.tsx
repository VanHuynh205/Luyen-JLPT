import { notebookStore } from "@/adapters/local-store/notebooks";
import { LoadMore } from "@/components/LoadMore";
import { KanjiWritingSheetDialog } from "@/components/kanji-library/KanjiWritingSheetDialog";
import { AnkiTransferDialog } from "@/components/notebook/AnkiTransferDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { FsrsRatingBar } from "@/components/vocabulary/FsrsRatingBar";
import type { KanjiEntry } from "@/core/content/types";
import type { ImportedNotebookItem } from "@/core/notebook/ankiCodec";
import {
  NOTEBOOK_ITEM_TYPES,
  type NotebookItemRecord,
  type NotebookItemType,
  type NotebookRecord,
} from "@/core/notebook/types";
import { createEmptyCard, previewIntervals } from "@/core/srs/fsrs";
import type { SrsRating } from "@/core/srs/types";
import { useContent } from "@/hooks/useContent";
import {
  mapNotebookItemToSrs,
  useEnsureNotebookSrsCards,
  useNotebookItems,
  useNotebookOwner,
  useNotebooks,
  useSaveNotebook,
  useSoftDeleteNotebook,
  useSoftDeleteNotebookItem,
  useUpsertNotebookItem,
} from "@/hooks/useNotebooks";
import { useReviewSrsCard, useSrsCards } from "@/hooks/useSrs";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftRight,
  BookMarked,
  Brain,
  Pencil,
  Plus,
  Printer,
  Search,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

const ITEM_PAGE = 100;
const ITEM_TYPE_LABELS: Record<NotebookItemType, string> = {
  vocab: "Từ vựng",
  kanji: "Kanji",
  compound: "Từ ghép",
  grammar: "Ngữ pháp",
  cloze: "Cloze",
  custom: "Tự thêm",
};

function newUuid(): string {
  return crypto.randomUUID();
}

function bytesToUuidV4(bytes: Uint8Array): string {
  const b = new Uint8Array(bytes.slice(0, 16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b, (byte) => byte.toString(16).padStart(2, "0"));
  return [
    hex.slice(0, 4).join(""),
    hex.slice(4, 6).join(""),
    hex.slice(6, 8).join(""),
    hex.slice(8, 10).join(""),
    hex.slice(10, 16).join(""),
  ].join("-");
}

async function deterministicImportItemId(
  notebookId: string,
  index: number,
  entry: ImportedNotebookItem,
): Promise<string> {
  const key = [
    notebookId,
    String(index),
    entry.itemType,
    entry.front.trim(),
    (entry.reading ?? "").trim(),
    entry.meaning.trim(),
  ].join("\0");
  const encoded = new TextEncoder().encode(key);
  if (globalThis.crypto?.subtle) {
    const digest = await crypto.subtle.digest("SHA-256", encoded);
    return bytesToUuidV4(new Uint8Array(digest));
  }
  const fallback = new Uint8Array(16);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < encoded.length; i++) {
    h1 = Math.imul(h1 ^ encoded[i], 0x01000193);
    h2 = Math.imul(h2 ^ (encoded[i] + i), 0x85ebca6b);
    fallback[i % 16] ^= (h1 >>> 0) & 0xff;
    fallback[(i + 7) % 16] ^= (h2 >>> 0) & 0xff;
  }
  return bytesToUuidV4(fallback);
}

export function resolveNotebookKanjiEntries(
  items: readonly NotebookItemRecord[],
  packKanji: readonly KanjiEntry[],
): KanjiEntry[] {
  const byChar = new Map(packKanji.map((k) => [k.kanji, k]));
  const byId = new Map(packKanji.map((k) => [k.id, k]));
  const seen = new Set<string>();
  const out: KanjiEntry[] = [];

  for (const item of items) {
    if (item.itemType !== "kanji") continue;
    const kanjiChar = [...item.front.trim()][0] ?? "";
    if (!kanjiChar || seen.has(kanjiChar)) continue;
    seen.add(kanjiChar);

    const matched =
      (item.itemRefId ? byId.get(item.itemRefId) : undefined) ??
      byChar.get(kanjiChar);
    if (matched) {
      out.push(matched);
      continue;
    }

    const readings = (item.reading ?? "")
      .split(/[・·、,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    out.push({
      id: item.itemRefId || `nb-kanji-${item.id}`,
      kanji: kanjiChar,
      hanViet: item.hanViet?.trim() || "",
      onyomi: readings,
      kunyomi: [],
      meaning: item.meaning,
      lessons: [],
    });
  }

  return out;
}

export default function NotebooksPage() {
  const owner = useNotebookOwner();
  const { level, pack } = useContent();
  const notebooksQuery = useNotebooks();
  const notebooks = notebooksQuery.data ?? [];

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const activeNotebook: NotebookRecord | null = useMemo(() => {
    if (notebooks.length === 0) return null;
    return notebooks.find((nb) => nb.id === selectedId) ?? notebooks[0];
  }, [notebooks, selectedId]);

  const itemsQuery = useNotebookItems(activeNotebook?.id ?? null);
  const items = itemsQuery.data ?? [];

  const saveNotebook = useSaveNotebook();
  const deleteNotebook = useSoftDeleteNotebook();
  const upsertItem = useUpsertNotebookItem();
  const deleteItem = useSoftDeleteNotebookItem();
  const ensureSrsCards = useEnsureNotebookSrsCards();
  const srsCardsQuery = useSrsCards();
  const reviewSrs = useReviewSrsCard();
  const queryClient = useQueryClient();

  const [search, setSearch] = useState("");
  const [shown, setShown] = useState(ITEM_PAGE);
  const [typeFilter, setTypeFilter] = useState<"all" | NotebookItemType>("all");

  // Notebook create/edit dialog
  const [nbDialogOpen, setNbDialogOpen] = useState(false);
  const [editingNotebook, setEditingNotebook] = useState<NotebookRecord | null>(
    null,
  );
  const [nbTitle, setNbTitle] = useState("");
  const [nbDesc, setNbDesc] = useState("");

  // Item create dialog
  const [itemDialogOpen, setItemDialogOpen] = useState(false);
  const [ankiDialogOpen, setAnkiDialogOpen] = useState(false);
  const [writingSheetOpen, setWritingSheetOpen] = useState(false);
  const [itemType, setItemType] = useState<NotebookItemType>("vocab");
  const [front, setFront] = useState("");
  const [reading, setReading] = useState("");
  const [hanViet, setHanViet] = useState("");
  const [meaning, setMeaning] = useState("");
  const [note, setNote] = useState("");

  // Inline FSRS study mode
  const [studyDeck, setStudyDeck] = useState<NotebookItemRecord[] | null>(null);
  const [studyIndex, setStudyIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const cardShownAtRef = useRef<number>(Date.now());

  const srsCardMap = useMemo(() => {
    const map = new Map<
      string,
      typeof srsCardsQuery.data extends Array<infer T> | undefined ? T : never
    >();
    for (const card of srsCardsQuery.data ?? []) {
      map.set(`${card.cardType}:${card.itemId}`, card);
    }
    return map;
  }, [srsCardsQuery.data]);

  const notebookKanjiEntries = useMemo(
    () => resolveNotebookKanjiEntries(items, pack?.kanji ?? []),
    [items, pack?.kanji],
  );

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      if (typeFilter !== "all" && item.itemType !== typeFilter) return false;
      if (!q) return true;
      return (
        item.front.toLowerCase().includes(q) ||
        (item.reading ?? "").toLowerCase().includes(q) ||
        (item.hanViet ?? "").toLowerCase().includes(q) ||
        item.meaning.toLowerCase().includes(q) ||
        item.note.toLowerCase().includes(q)
      );
    });
  }, [items, search, typeFilter]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new list starts from its first page
  useEffect(() => setShown(ITEM_PAGE), [selectedId, search, typeFilter]);

  function openCreateNotebook() {
    setEditingNotebook(null);
    setNbTitle("");
    setNbDesc("");
    setNbDialogOpen(true);
  }

  function openEditNotebook(nb: NotebookRecord) {
    setEditingNotebook(nb);
    setNbTitle(nb.title);
    setNbDesc(nb.description);
    setNbDialogOpen(true);
  }

  async function handleSaveNotebook(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = nbTitle.trim();
    if (!trimmed) {
      toast.error("Vui lòng nhập tên sổ tay.");
      return;
    }
    const saved = await saveNotebook.mutateAsync({
      id: editingNotebook?.id ?? newUuid(),
      title: trimmed,
      description: nbDesc.trim(),
    });
    setSelectedId(saved.id);
    setNbDialogOpen(false);
    toast.success(
      editingNotebook ? "Đã cập nhật sổ tay." : "Đã tạo sổ tay mới.",
    );
  }

  async function handleDeleteNotebook(nb: NotebookRecord) {
    await deleteNotebook.mutateAsync(nb.id);
    if (selectedId === nb.id) setSelectedId(null);
    toast.success(`Đã xóa sổ tay "${nb.title}".`);
  }

  function openAddItem() {
    setItemType("vocab");
    setFront("");
    setReading("");
    setHanViet("");
    setMeaning("");
    setNote("");
    setItemDialogOpen(true);
  }

  async function handleAddItem(event: React.FormEvent) {
    event.preventDefault();
    if (!activeNotebook) return;
    if (!front.trim() || !meaning.trim()) {
      toast.error("Cần nhập mặt trước và nghĩa tiếng Việt.");
      return;
    }
    await upsertItem.mutateAsync({
      id: newUuid(),
      notebookId: activeNotebook.id,
      itemType,
      front: front.trim(),
      reading: reading.trim(),
      hanViet: hanViet.trim(),
      meaning: meaning.trim(),
      note: note.trim(),
      payload: {},
    });
    setItemDialogOpen(false);
    toast.success("Đã thêm mục vào sổ tay.");
  }

  async function handleImportAnkiItems(imported: ImportedNotebookItem[]) {
    if (!activeNotebook || imported.length === 0) return;
    const notebookId = activeNotebook.id;
    const batch = await Promise.all(
      imported.map(async (entry, index) => ({
        id: await deterministicImportItemId(notebookId, index, entry),
        notebookId,
        itemType: entry.itemType,
        front: entry.front,
        reading: entry.reading,
        hanViet: entry.hanViet,
        meaning: entry.meaning,
        note: entry.note,
        payload: entry.payload,
      })),
    );
    await notebookStore.upsertItemsBatch(owner, batch);
    await queryClient.invalidateQueries({
      queryKey: ["notebook-items", owner, notebookId],
    });
  }

  async function handleStartFsrsStudy() {
    if (!activeNotebook || items.length === 0) return;
    await ensureSrsCards.mutateAsync(items);
    setStudyDeck([...items]);
    setStudyIndex(0);
    setRevealed(false);
    cardShownAtRef.current = Date.now();
  }

  async function handleRateStudyCard(rating: SrsRating) {
    if (!studyDeck) return;
    const current = studyDeck[studyIndex];
    if (!current) return;
    const target = mapNotebookItemToSrs(current);
    const durationMs = Math.max(0, Date.now() - cardShownAtRef.current);
    await reviewSrs.mutateAsync({
      cardType: target.cardType,
      itemId: target.itemId,
      rating,
      durationMs,
    });
    setStudyIndex((prev) => prev + 1);
    setRevealed(false);
    cardShownAtRef.current = Date.now();
  }

  if (studyDeck) {
    const current = studyDeck[studyIndex];
    const finished = !current;
    const nowIso = new Date().toISOString();
    const srsPreview = current
      ? (() => {
          const target = mapNotebookItemToSrs(current);
          const existing =
            srsCardMap.get(`${target.cardType}:${target.itemId}`) ??
            createEmptyCard(
              owner,
              level,
              target.cardType,
              target.itemId,
              nowIso,
            );
          return previewIntervals(existing, nowIso);
        })()
      : null;

    return (
      <section
        data-ocid="notebooks.fsrs.page"
        className="mx-auto max-w-2xl px-4 py-8 md:px-6 md:py-14"
      >
        <div className="washi-header-panel mb-6 flex flex-wrap items-center justify-between gap-3 p-4 sm:p-5">
          <div>
            <h1 className="text-2xl font-semibold">
              Ôn FSRS: {activeNotebook?.title}
            </h1>
            <p className="text-sm text-muted-foreground">
              {finished
                ? "Hoàn thành phiên ôn tập"
                : `Thẻ ${studyIndex + 1} / ${studyDeck.length}`}
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={() => setStudyDeck(null)}
          >
            Quay lại sổ tay
          </Button>
        </div>

        {finished ? (
          <Card>
            <CardHeader>
              <CardTitle>Đã hoàn thành {studyDeck.length} thẻ!</CardTitle>
              <CardDescription>
                Lịch ôn FSRS đã được cập nhật cho tất cả mục trong sổ tay này.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Button
                type="button"
                className="min-h-11"
                onClick={() => setStudyDeck(null)}
              >
                Về danh sách sổ tay
              </Button>
            </CardContent>
          </Card>
        ) : (
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between gap-2">
                <Badge variant="secondary">
                  {ITEM_TYPE_LABELS[current.itemType]}
                </Badge>
                {current.hanViet ? (
                  <Badge variant="outline">{current.hanViet}</Badge>
                ) : null}
              </div>
              <CardTitle
                lang="ja"
                className="font-jp mt-3 text-center text-3xl font-semibold"
              >
                {current.front}
              </CardTitle>
              {revealed && current.reading ? (
                <p
                  lang="ja"
                  className="font-jp text-center text-lg text-muted-foreground"
                >
                  {current.reading}
                </p>
              ) : null}
            </CardHeader>
            <CardContent className="space-y-4">
              {!revealed ? (
                <Button
                  type="button"
                  className="min-h-11 w-full"
                  onClick={() => setRevealed(true)}
                >
                  Hiện đáp án
                </Button>
              ) : (
                <>
                  <div className="washi-subtle-panel rounded-md border p-4 text-center">
                    <p className="text-lg font-medium">{current.meaning}</p>
                    {current.note ? (
                      <p className="mt-2 text-sm text-muted-foreground">
                        {current.note}
                      </p>
                    ) : null}
                  </div>
                  {srsPreview ? (
                    <FsrsRatingBar
                      previews={srsPreview}
                      disabled={reviewSrs.isPending}
                      onRate={(rating) => void handleRateStudyCard(rating)}
                    />
                  ) : null}
                </>
              )}
            </CardContent>
          </Card>
        )}
        {activeNotebook ? (
          <AnkiTransferDialog
            open={ankiDialogOpen}
            onOpenChange={setAnkiDialogOpen}
            notebookTitle={activeNotebook.title}
            items={items}
            onImportItems={handleImportAnkiItems}
          />
        ) : null}
      </section>
    );
  }

  return (
    <section
      data-ocid="notebooks.page"
      className="mx-auto max-w-6xl px-4 py-8 md:px-6 md:py-14"
    >
      <div className="washi-header-panel mb-6 flex flex-wrap items-center justify-between gap-3 p-5 md:p-6">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">
            Sổ tay cá nhân
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Lưu từ vựng, Kanji, ngữ pháp và thẻ Cloze riêng của bạn để ôn FSRS
            mọi lúc.
          </p>
        </div>
        <Button
          type="button"
          className="min-h-11"
          data-ocid="notebooks.create.button"
          onClick={openCreateNotebook}
        >
          <Plus className="mr-2 h-4 w-4" />
          Tạo sổ tay mới
        </Button>
      </div>

      <div className="grid gap-6 md:grid-cols-[280px_1fr]">
        <aside className="space-y-2">
          {notebooks.length === 0 ? (
            <Card>
              <CardContent className="py-8 text-center text-sm text-muted-foreground">
                <BookMarked className="mx-auto mb-2 h-8 w-8 opacity-40" />
                Bạn chưa có sổ tay nào. Hãy tạo sổ tay đầu tiên để lưu mục cần
                ôn.
              </CardContent>
            </Card>
          ) : (
            notebooks.map((nb) => {
              const selected = activeNotebook?.id === nb.id;
              return (
                <div
                  key={nb.id}
                  className={`flex items-center justify-between gap-2 rounded-lg border p-3 transition-colors ${
                    selected
                      ? "washi-selected-card"
                      : "border-border bg-card hover:border-primary/40 hover:bg-secondary"
                  }`}
                >
                  <button
                    type="button"
                    aria-current={selected ? "true" : undefined}
                    className="min-h-11 flex-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => setSelectedId(nb.id)}
                  >
                    <p className="flex items-center gap-2 font-medium leading-snug text-foreground">
                      {selected ? (
                        <span
                          aria-hidden="true"
                          className="inline-block size-2 shrink-0 rounded-full bg-primary"
                        />
                      ) : null}
                      <span className="truncate">{nb.title}</span>
                    </p>
                    {nb.description ? (
                      <p className="line-clamp-1 text-xs text-muted-foreground">
                        {nb.description}
                      </p>
                    ) : null}
                  </button>
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="min-h-11 min-w-11"
                      aria-label={`Sửa sổ tay ${nb.title}`}
                      onClick={() => openEditNotebook(nb)}
                    >
                      <Pencil className="h-4 w-4" />
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="min-h-11 min-w-11 text-destructive hover:text-destructive"
                      aria-label={`Xóa sổ tay ${nb.title}`}
                      onClick={() => void handleDeleteNotebook(nb)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              );
            })
          )}
        </aside>

        <div className="space-y-4">
          {!activeNotebook ? (
            <Card>
              <CardContent className="py-12 text-center text-muted-foreground">
                Chọn hoặc tạo một sổ tay ở cột bên trái để bắt đầu.
              </CardContent>
            </Card>
          ) : (
            <>
              <Card>
                <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <CardTitle className="text-xl">
                      {activeNotebook.title}
                    </CardTitle>
                    {activeNotebook.description ? (
                      <CardDescription className="mt-1">
                        {activeNotebook.description}
                      </CardDescription>
                    ) : null}
                    <p className="mt-2 text-xs text-muted-foreground">
                      {items.length} mục trong sổ tay
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="default"
                      className="min-h-11"
                      data-ocid="notebooks.fsrs.start"
                      disabled={items.length === 0 || ensureSrsCards.isPending}
                      onClick={() => void handleStartFsrsStudy()}
                    >
                      <Brain className="mr-2 h-4 w-4" />
                      Ôn FSRS sổ tay này
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11"
                      data-ocid="notebooks.add_item.button"
                      onClick={openAddItem}
                    >
                      <Plus className="mr-2 h-4 w-4" />
                      Thêm mục
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11"
                      data-ocid="notebooks.anki.button"
                      onClick={() => setAnkiDialogOpen(true)}
                    >
                      <ArrowLeftRight className="mr-2 h-4 w-4" />
                      Xuất / Nhập Anki
                    </Button>
                    {notebookKanjiEntries.length > 0 ? (
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-11"
                        data-ocid="notebooks.print_kanji_sheet_button"
                        onClick={() => setWritingSheetOpen(true)}
                      >
                        <Printer className="mr-2 h-4 w-4" aria-hidden="true" />
                        In phiếu tập viết Kanji
                      </Button>
                    ) : null}
                  </div>
                </CardHeader>
                <CardContent className="flex flex-col gap-3 sm:flex-row">
                  <div className="relative flex-1">
                    <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Tìm theo từ, cách đọc, Hán Việt, nghĩa..."
                      className="min-h-11 pl-9"
                    />
                  </div>
                  <Select
                    value={typeFilter}
                    onValueChange={(value) =>
                      setTypeFilter(value as "all" | NotebookItemType)
                    }
                  >
                    <SelectTrigger className="min-h-11 w-full sm:w-44">
                      <SelectValue placeholder="Loại mục" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">Tất cả loại</SelectItem>
                      {NOTEBOOK_ITEM_TYPES.map((type) => (
                        <SelectItem key={type} value={type}>
                          {ITEM_TYPE_LABELS[type]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </CardContent>
              </Card>

              {filteredItems.length === 0 ? (
                <Card>
                  <CardContent className="py-10 text-center text-sm text-muted-foreground">
                    {items.length === 0
                      ? 'Sổ tay này chưa có mục nào. Nhấn "Thêm mục" để lưu từ hoặc thẻ đầu tiên.'
                      : "Không tìm thấy mục nào khớp bộ lọc hiện tại."}
                  </CardContent>
                </Card>
              ) : (
                <div className="space-y-2">
                  {filteredItems.slice(0, shown).map((item) => (
                    <Card key={item.id}>
                      <CardContent className="flex items-start justify-between gap-3 py-4">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              lang="ja"
                              className="font-jp text-lg font-semibold"
                            >
                              {item.front}
                            </span>
                            {item.reading ? (
                              <span
                                lang="ja"
                                className="font-jp text-sm text-muted-foreground"
                              >
                                ({item.reading})
                              </span>
                            ) : null}
                            {item.hanViet ? (
                              <Badge variant="outline">{item.hanViet}</Badge>
                            ) : null}
                            <Badge variant="secondary">
                              {ITEM_TYPE_LABELS[item.itemType]}
                            </Badge>
                          </div>
                          <p className="text-sm">{item.meaning}</p>
                          {item.note ? (
                            <p className="text-xs text-muted-foreground">
                              {item.note}
                            </p>
                          ) : null}
                        </div>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="min-h-11 min-w-11 shrink-0 text-destructive hover:text-destructive"
                          aria-label={`Xóa mục ${item.front}`}
                          onClick={() =>
                            void deleteItem.mutateAsync({
                              itemId: item.id,
                              notebookId: activeNotebook.id,
                            })
                          }
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </CardContent>
                    </Card>
                  ))}
                  <LoadMore
                    shown={shown}
                    total={filteredItems.length}
                    onMore={() => setShown((n) => n + ITEM_PAGE)}
                    ocid="notebooks.items.pagination_next"
                  />
                </div>
              )}
            </>
          )}
        </div>
      </div>

      <Dialog open={nbDialogOpen} onOpenChange={setNbDialogOpen}>
        <DialogContent>
          <form onSubmit={(e) => void handleSaveNotebook(e)}>
            <DialogHeader>
              <DialogTitle>
                {editingNotebook ? "Sửa sổ tay" : "Tạo sổ tay mới"}
              </DialogTitle>
              <DialogDescription>
                Đặt tên ngắn gọn theo bài học, chủ đề hoặc danh sách từ hay
                quên.
              </DialogDescription>
            </DialogHeader>
            <div className="my-4 space-y-4">
              <div className="space-y-2">
                <Label htmlFor="nb-title">Tên sổ tay</Label>
                <Input
                  id="nb-title"
                  maxLength={120}
                  value={nbTitle}
                  onChange={(e) => setNbTitle(e.target.value)}
                  placeholder="Ví dụ: Bài 38 - Từ hay quên"
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="nb-desc">Mô tả (không bắt buộc)</Label>
                <Textarea
                  id="nb-desc"
                  maxLength={500}
                  rows={3}
                  value={nbDesc}
                  onChange={(e) => setNbDesc(e.target.value)}
                  placeholder="Ghi chú ngắn cho sổ tay này"
                />
              </div>
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                onClick={() => setNbDialogOpen(false)}
              >
                Hủy
              </Button>
              <Button
                type="submit"
                className="min-h-11"
                disabled={saveNotebook.isPending}
              >
                Lưu sổ tay
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={itemDialogOpen} onOpenChange={setItemDialogOpen}>
        <DialogContent>
          <form onSubmit={(e) => void handleAddItem(e)}>
            <DialogHeader>
              <DialogTitle>Thêm mục vào sổ tay</DialogTitle>
              <DialogDescription>
                Nhập mặt trước tiếng Nhật và nghĩa tiếng Việt.
              </DialogDescription>
            </DialogHeader>
            <div className="my-4 space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="item-type">Loại mục</Label>
                <Select
                  value={itemType}
                  onValueChange={(v) => setItemType(v as NotebookItemType)}
                >
                  <SelectTrigger id="item-type" className="min-h-11">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {NOTEBOOK_ITEM_TYPES.map((type) => (
                      <SelectItem key={type} value={type}>
                        {ITEM_TYPE_LABELS[type]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="item-front">Mặt trước (Kanji / Từ / Mẫu)</Label>
                <Input
                  id="item-front"
                  lang="ja"
                  maxLength={200}
                  value={front}
                  onChange={(e) => setFront(e.target.value)}
                  placeholder="Ví dụ: 届ける"
                  required
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="item-reading">Cách đọc (Furigana)</Label>
                  <Input
                    id="item-reading"
                    lang="ja"
                    maxLength={200}
                    value={reading}
                    onChange={(e) => setReading(e.target.value)}
                    placeholder="とどける"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="item-hanviet">Âm Hán Việt</Label>
                  <Input
                    id="item-hanviet"
                    maxLength={120}
                    value={hanViet}
                    onChange={(e) => setHanViet(e.target.value)}
                    placeholder="GIỚI"
                  />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="item-meaning">Nghĩa tiếng Việt</Label>
                <Input
                  id="item-meaning"
                  maxLength={500}
                  value={meaning}
                  onChange={(e) => setMeaning(e.target.value)}
                  placeholder="giao đến, gửi đến"
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="item-note">Ghi chú / Ví dụ</Label>
                <Textarea
                  id="item-note"
                  maxLength={1000}
                  rows={2}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Ghi chú cách dùng hoặc câu ví dụ"
                />
              </div>
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                onClick={() => setItemDialogOpen(false)}
              >
                Hủy
              </Button>
              <Button
                type="submit"
                className="min-h-11"
                disabled={upsertItem.isPending}
              >
                Lưu mục
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {activeNotebook ? (
        <>
          <AnkiTransferDialog
            open={ankiDialogOpen}
            onOpenChange={setAnkiDialogOpen}
            notebookTitle={activeNotebook.title}
            items={items}
            onImportItems={handleImportAnkiItems}
          />
          <KanjiWritingSheetDialog
            open={writingSheetOpen}
            onOpenChange={setWritingSheetOpen}
            entries={notebookKanjiEntries}
            lessonLabel={activeNotebook.title}
          />
        </>
      ) : null}
    </section>
  );
}
