import { loadKanjiVgPackMap } from "@/adapters/extensions/kanjivgSource";
import { useExtensionPackVersion } from "@/adapters/extensions/packEvents";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { KanjiEntry } from "@/core/content/types";
import type { KanjiVgEntry } from "@/core/kanji/kanjivgTypes";
import {
  MAX_WRITING_SHEET_ROWS,
  type WritingSheetRow,
  buildWritingSheetRows,
} from "@/core/kanji/writingSheet";
import { useQuery } from "@tanstack/react-query";
import { Printer } from "lucide-react";
import { useMemo, useState } from "react";

export interface KanjiWritingSheetDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entries: readonly KanjiEntry[];
  lessonLabel: string;
}

function GenkoyoshiCell({
  row,
  ghost,
}: {
  row: WritingSheetRow;
  ghost: boolean;
}) {
  return (
    <div
      data-cell-kind={ghost ? "ghost" : "blank"}
      className="relative flex aspect-square items-center justify-center border border-neutral-400 bg-white"
    >
      <svg viewBox="0 0 109 109" aria-hidden="true" className="h-full w-full">
        <line
          x1="54.5"
          y1="0"
          x2="54.5"
          y2="109"
          stroke="#999999"
          strokeOpacity="0.4"
          strokeWidth="0.8"
          strokeDasharray="3 3"
        />
        <line
          x1="0"
          y1="54.5"
          x2="109"
          y2="54.5"
          stroke="#999999"
          strokeOpacity="0.4"
          strokeWidth="0.8"
          strokeDasharray="3 3"
        />
        {ghost && row.strokes.length > 0 ? (
          <g
            fill="none"
            stroke="#555555"
            strokeOpacity="0.3"
            strokeWidth="3.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            {row.strokes.map((stroke) => (
              <path key={`sheet-stroke-${stroke.order}`} d={stroke.d} />
            ))}
          </g>
        ) : null}
      </svg>
      {ghost && row.strokes.length === 0 ? (
        <span
          lang="ja"
          className="pointer-events-none absolute inset-0 flex items-center justify-center font-jp text-3xl text-neutral-400/50"
        >
          {row.kanji}
        </span>
      ) : null}
    </div>
  );
}

export function KanjiWritingSheetDialog({
  open,
  onOpenChange,
  entries,
  lessonLabel,
}: KanjiWritingSheetDialogProps) {
  const packVersion = useExtensionPackVersion();
  const [printFallbackNote, setPrintFallbackNote] = useState(false);

  const vgQuery = useQuery<Map<string, KanjiVgEntry>>({
    queryKey: ["kanjivg", "pack-map", packVersion],
    enabled: open,
    networkMode: "always",
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: loadKanjiVgPackMap,
  });

  const rows = useMemo(
    () =>
      buildWritingSheetRows(
        entries,
        vgQuery.data ?? new Map(),
        MAX_WRITING_SHEET_ROWS,
      ),
    [entries, vgQuery.data],
  );

  const handlePrint = () => {
    if (typeof window !== "undefined" && typeof window.print === "function") {
      try {
        window.print();
        setPrintFallbackNote(false);
        return;
      } catch {
        // Fall through to mobile WebView guidance
      }
    }
    setPrintFallbackNote(true);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[90vh] max-w-4xl overflow-y-auto"
        data-ocid="kanji_writing_sheet.dialog"
      >
        <DialogHeader className="print-hidden">
          <DialogTitle>Phiếu tập viết Kanji A4 — {lessonLabel}</DialogTitle>
          <DialogDescription>
            Hiển thị tối đa {MAX_WRITING_SHEET_ROWS} chữ mỗi phiếu (
            {rows.length} chữ đang chọn), mỗi dòng gồm 2 ô mờ để đồ nét và 6 ô
            Genkoyoshi trống.
          </DialogDescription>
        </DialogHeader>

        <div className="print-hidden flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <p className="text-xs text-muted-foreground">
            {entries.length > MAX_WRITING_SHEET_ROWS
              ? `Danh sách hiện có ${entries.length} chữ; phiếu in tự động giới hạn ${MAX_WRITING_SHEET_ROWS} chữ đầu tiên để tối ưu bộ nhớ.`
              : "Chọn khổ giấy A4 dọc và bật nền đồ họa nếu cần in rõ lưới Genkoyoshi."}
          </p>
          <Button
            type="button"
            onClick={handlePrint}
            disabled={rows.length === 0}
            className="min-h-11 gap-2"
            data-ocid="kanji_writing_sheet.print_button"
          >
            <Printer className="h-4 w-4" aria-hidden="true" />
            In / Lưu PDF
          </Button>
        </div>

        {printFallbackNote ? (
          <output
            className="print-hidden block rounded-lg border border-border bg-muted/50 p-3 text-xs text-muted-foreground"
            data-ocid="kanji_writing_sheet.print_fallback"
          >
            Trình duyệt WebView trên thiết bị này không hỗ trợ hộp thoại in trực
            tiếp. Bạn vẫn có thể xem trước bảng tập viết bên dưới hoặc mở trang
            trên trình duyệt Web / máy tính để xuất PDF A4.
          </output>
        ) : null}

        <div
          className="kanji-writing-sheet-print space-y-4 rounded-lg border border-border bg-white p-4 text-black"
          data-ocid="kanji_writing_sheet.preview"
        >
          <div className="flex items-baseline justify-between border-b border-neutral-300 pb-2">
            <h2 className="text-base font-semibold">
              Phiếu tập viết Kanji — {lessonLabel}
            </h2>
            <span className="text-xs text-neutral-600">
              {rows.length} chữ · Khổ A4
            </span>
          </div>

          {rows.length === 0 ? (
            <p className="py-8 text-center text-sm text-neutral-600">
              Không có chữ Kanji nào trong bộ lọc hiện tại.
            </p>
          ) : (
            <div className="space-y-3">
              {rows.map((row, idx) => (
                <div
                  key={`${row.kanji}-${idx}`}
                  data-ocid={`kanji_writing_sheet.row.${idx + 1}`}
                  className="break-inside-avoid space-y-1.5"
                >
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-xs">
                    <span lang="ja" className="font-jp text-lg font-bold">
                      {row.kanji}
                    </span>
                    <span className="font-semibold uppercase">
                      {row.hanViet}
                    </span>
                    <span>{row.meaning}</span>
                    {row.onyomi.length > 0 ? (
                      <span lang="ja" className="font-jp text-neutral-600">
                        On: {row.onyomi.join("、")}
                      </span>
                    ) : null}
                    {row.kunyomi.length > 0 ? (
                      <span lang="ja" className="font-jp text-neutral-600">
                        Kun: {row.kunyomi.join("、")}
                      </span>
                    ) : null}
                  </div>
                  <div className="grid grid-cols-8 gap-1">
                    {Array.from({ length: row.ghostCells }, (_, gIdx) => (
                      <GenkoyoshiCell
                        key={`ghost-${row.kanji}-${gIdx}`}
                        row={row}
                        ghost
                      />
                    ))}
                    {Array.from({ length: row.blankCells }, (_, bIdx) => (
                      <GenkoyoshiCell
                        key={`blank-${row.kanji}-${bIdx}`}
                        row={row}
                        ghost={false}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
