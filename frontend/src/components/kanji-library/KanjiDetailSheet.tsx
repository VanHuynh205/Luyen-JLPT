import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { CompoundEntry, KanjiEntry } from "@/core/content/types";
import {
  useDeleteKanjiMnemonic,
  useKanjiMnemonics,
  useSaveKanjiMnemonic,
} from "@/hooks/useKanjiMnemonics";
import { useKanjiVg } from "@/hooks/useKanjiVg";
import { Link } from "@tanstack/react-router";
import { Download, Save, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { GenkoyoshiCanvas } from "./GenkoyoshiCanvas";
import { KanjiRadicalTree } from "./KanjiRadicalTree";
import { KanjiStrokePlayer } from "./KanjiStrokePlayer";

export interface KanjiDetailSheetProps {
  entry: KanjiEntry | null;
  compounds: CompoundEntry[];
  onClose: () => void;
}

const MAX_MNEMONIC_CHARS = 1000;

export function KanjiDetailSheet({
  entry,
  compounds,
  onClose,
}: KanjiDetailSheetProps) {
  const kanjiChar = entry?.kanji ?? "";
  const kanjiId = entry?.id ?? "";
  const { entry: vgEntry, installed, loading } = useKanjiVg(kanjiChar);
  const { data: mnemonics = [] } = useKanjiMnemonics();
  const saveMnemonic = useSaveKanjiMnemonic();
  const deleteMnemonic = useDeleteKanjiMnemonic();

  const existingMnemonic =
    mnemonics.find((row) => row.kanjiId === kanjiId)?.mnemonic ?? "";
  const [draft, setDraft] = useState(existingMnemonic);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset draft when switching kanji
  useEffect(() => {
    setDraft(existingMnemonic);
  }, [existingMnemonic, kanjiId]);

  if (!entry) return null;

  const charCount = [...draft].length;

  const handleSaveMnemonic = () => {
    const trimmed = draft.trim();
    if (!trimmed) {
      toast.error("Vui lòng nhập nội dung mẹo nhớ trước khi lưu.");
      return;
    }
    saveMnemonic.mutate(
      { kanjiId: entry.id, mnemonic: trimmed },
      {
        onSuccess: () => toast.success("Đã lưu mẹo nhớ cá nhân."),
      },
    );
  };

  const handleDeleteMnemonic = () => {
    deleteMnemonic.mutate(entry.id, {
      onSuccess: () => {
        setDraft("");
        toast.success("Đã xóa mẹo nhớ cá nhân.");
      },
    });
  };

  return (
    <Dialog open={Boolean(entry)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[90vh] max-w-2xl overflow-y-auto"
        data-ocid="kanji_detail.sheet"
      >
        <DialogHeader>
          <div className="flex items-start gap-4">
            <div
              lang="ja"
              className="font-jp flex h-16 w-16 shrink-0 items-center justify-center rounded-lg bg-muted text-4xl font-semibold text-foreground"
            >
              {entry.kanji}
            </div>
            <div className="min-w-0 flex-1 text-left">
              <DialogTitle className="font-display text-xl text-primary">
                {entry.hanViet} — {entry.meaning}
              </DialogTitle>
              <DialogDescription className="mt-1 space-y-0.5 text-xs">
                <span className="block">
                  On:{" "}
                  <span lang="ja" className="font-jp-sans text-foreground">
                    {entry.onyomi.length > 0 ? entry.onyomi.join("、") : "—"}
                  </span>
                </span>
                <span className="block">
                  Kun:{" "}
                  <span lang="ja" className="font-jp-sans text-foreground">
                    {entry.kunyomi.length > 0 ? entry.kunyomi.join("、") : "—"}
                  </span>
                </span>
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <Tabs defaultValue="strokes" className="mt-2">
          <TabsList className="grid h-11 w-full grid-cols-3">
            <TabsTrigger
              value="strokes"
              className="text-xs sm:text-sm"
              data-ocid="kanji_detail.tab.strokes"
            >
              Thứ tự nét & Bộ thủ
            </TabsTrigger>
            <TabsTrigger
              value="trace"
              className="text-xs sm:text-sm"
              data-ocid="kanji_detail.tab.trace"
            >
              Tập viết
            </TabsTrigger>
            <TabsTrigger
              value="mnemonic"
              className="text-xs sm:text-sm"
              data-ocid="kanji_detail.tab.mnemonic"
            >
              Mẹo nhớ cá nhân
            </TabsTrigger>
          </TabsList>

          <TabsContent value="strokes" className="mt-4 space-y-5">
            {loading ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                Đang tải dữ liệu nét vẽ…
              </p>
            ) : vgEntry ? (
              <KanjiStrokePlayer entry={vgEntry} />
            ) : (
              <div
                className="washi-subtle-panel rounded-lg border border-dashed p-4 text-center text-sm"
                data-ocid="kanji_detail.kanjivg_missing"
              >
                <p className="text-muted-foreground">
                  {installed
                    ? "Chưa có dữ liệu nét vẽ KanjiVG cho chữ này trong gói đã tải."
                    : "Chưa tải gói dữ liệu nét vẽ KanjiVG (tùy chọn). Bạn vẫn có thể xem Hán Việt, âm đọc, từ ghép và lưu mẹo nhớ bình thường."}
                </p>
                {!installed ? (
                  <Button
                    asChild
                    variant="outline"
                    size="sm"
                    className="mt-3 min-h-11 gap-1.5"
                  >
                    <Link to="/tai-khoan" onClick={onClose}>
                      <Download className="h-4 w-4" aria-hidden="true" />
                      Mở Tài khoản để tải gói KanjiVG
                    </Link>
                  </Button>
                ) : null}
              </div>
            )}

            <KanjiRadicalTree
              radicals={vgEntry?.radicals ?? []}
              compounds={compounds}
              onyomi={entry.onyomi}
              kunyomi={entry.kunyomi}
            />
          </TabsContent>

          <TabsContent value="trace" className="mt-4">
            <GenkoyoshiCanvas mode="trace" guideEntry={vgEntry} />
          </TabsContent>

          <TabsContent value="mnemonic" className="mt-4 space-y-3">
            <label
              htmlFor="kanji-mnemonic-textarea"
              className="block text-sm font-medium text-foreground"
            >
              Mẹo nhớ cá nhân cho chữ{" "}
              <span lang="ja" className="font-jp font-semibold">
                {entry.kanji}
              </span>
            </label>
            <textarea
              id="kanji-mnemonic-textarea"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              maxLength={MAX_MNEMONIC_CHARS}
              rows={4}
              placeholder="Ghi câu chuyện hoặc hình ảnh giúp bạn nhớ nhanh chữ Kanji này…"
              className="washi-input-surface w-full rounded-lg border px-3 py-2 text-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              data-ocid="kanji_detail.mnemonic_textarea"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span
                className="text-xs text-muted-foreground"
                data-ocid="kanji_detail.mnemonic_counter"
              >
                {charCount} / {MAX_MNEMONIC_CHARS}
              </span>
              <div className="flex items-center gap-2">
                {existingMnemonic ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleDeleteMnemonic}
                    disabled={deleteMnemonic.isPending}
                    className="min-h-11 gap-1.5"
                    data-ocid="kanji_detail.mnemonic_delete_button"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                    Xóa mẹo
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  onClick={handleSaveMnemonic}
                  disabled={saveMnemonic.isPending || draft.trim().length === 0}
                  className="min-h-11 gap-1.5"
                  data-ocid="kanji_detail.mnemonic_save_button"
                >
                  <Save className="h-4 w-4" aria-hidden="true" />
                  Lưu mẹo nhớ
                </Button>
              </div>
            </div>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
