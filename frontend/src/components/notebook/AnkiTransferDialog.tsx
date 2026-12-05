import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  ANKI_IMPORT_LIMITS,
  type AnkiFormat,
  type ImportedNotebookItem,
  exportNotebookAnki,
  parseAnkiImportBytes,
} from "@/core/notebook/ankiCodec";
import type { NotebookItemRecord } from "@/core/notebook/types";
import { AlertCircle, Download, Upload } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

export interface AnkiTransferDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  notebookTitle: string;
  items: readonly NotebookItemRecord[];
  onImportItems: (items: ImportedNotebookItem[]) => Promise<void>;
}

export function detectExplicitFormatFromName(
  filename: string,
): AnkiFormat | null {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".json")) return "json";
  if (lower.endsWith(".csv")) return "csv";
  if (lower.endsWith(".tsv")) return "tsv";
  return null;
}

function triggerDownload(filename: string, mimeType: string, content: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export function AnkiTransferDialog({
  open,
  onOpenChange,
  notebookTitle,
  items,
  onImportItems,
}: AnkiTransferDialogProps) {
  const [importFormat, setImportFormat] = useState<AnkiFormat>("tsv");
  const [uploadedFile, setUploadedFile] = useState<{
    name: string;
    bytes: Uint8Array;
  } | null>(null);
  const [previewItems, setPreviewItems] = useState<ImportedNotebookItem[]>([]);
  const [importError, setImportError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  function parseBytesWithFormat(bytes: Uint8Array, format: AnkiFormat) {
    setImportError(null);
    setPreviewItems([]);
    const parsed = parseAnkiImportBytes(bytes, format);
    if (!parsed.ok) {
      setImportError(parsed.error.detail);
      return;
    }
    setPreviewItems(parsed.value);
  }

  function handleExport(format: AnkiFormat) {
    if (items.length === 0) {
      toast.error("Sổ tay chưa có mục nào để xuất.");
      return;
    }
    const result = exportNotebookAnki(items, format, notebookTitle);
    triggerDownload(result.filename, result.mimeType, result.content);
    toast.success(`Đã xuất ${items.length} mục ra tệp ${result.filename}.`);
  }

  async function handleFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    setImportError(null);
    setPreviewItems([]);
    setUploadedFile(null);
    const file = event.target.files?.[0];
    if (!file) return;

    const detected = detectExplicitFormatFromName(file.name);
    const activeFormat = detected ?? importFormat;
    if (detected) {
      setImportFormat(detected);
    }

    if (file.size > ANKI_IMPORT_LIMITS.maxBytes) {
      setImportError("Tệp vượt quá giới hạn 5 MB.");
      return;
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    setUploadedFile({ name: file.name, bytes });
    parseBytesWithFormat(bytes, activeFormat);
  }

  function handleFormatChange(nextFormat: AnkiFormat) {
    setImportFormat(nextFormat);
    if (uploadedFile) {
      parseBytesWithFormat(uploadedFile.bytes, nextFormat);
    }
  }

  async function handleConfirmImport() {
    if (previewItems.length === 0) return;
    setImporting(true);
    try {
      await onImportItems(previewItems);
      toast.success(`Đã nhập ${previewItems.length} mục vào sổ tay.`);
      setPreviewItems([]);
      setUploadedFile(null);
      setImportError(null);
      onOpenChange(false);
    } catch (error) {
      setImportError(
        error instanceof Error
          ? error.message
          : "Không nhập được dữ liệu vào sổ tay.",
      );
    } finally {
      setImporting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Xuất / Nhập Anki: {notebookTitle}</DialogTitle>
          <DialogDescription>
            Hỗ trợ định dạng .tsv (Anki), .csv (Excel UTF-8) và .json (sao lưu
            đầy đủ).
          </DialogDescription>
        </DialogHeader>

        <Tabs defaultValue="export" className="mt-2">
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="export" className="min-h-11">
              Xuất Anki
            </TabsTrigger>
            <TabsTrigger value="import" className="min-h-11">
              Nhập từ tệp
            </TabsTrigger>
          </TabsList>

          <TabsContent value="export" className="mt-4 space-y-3">
            <p className="text-sm text-muted-foreground">
              Sổ tay hiện có <strong>{items.length}</strong> mục. Chọn định dạng
              để tải xuống ngay:
            </p>
            <div className="grid gap-2">
              <Button
                type="button"
                className="min-h-11 justify-start"
                disabled={items.length === 0}
                onClick={() => handleExport("tsv")}
              >
                <Download className="mr-2 h-4 w-4" />
                Xuất .tsv (Khuyên dùng cho Anki)
              </Button>
              <Button
                type="button"
                variant="outline"
                className="min-h-11 justify-start"
                disabled={items.length === 0}
                onClick={() => handleExport("csv")}
              >
                <Download className="mr-2 h-4 w-4" />
                Xuất .csv (Mở bằng Excel, có UTF-8 BOM)
              </Button>
              <Button
                type="button"
                variant="outline"
                className="min-h-11 justify-start"
                disabled={items.length === 0}
                onClick={() => handleExport("json")}
              >
                <Download className="mr-2 h-4 w-4" />
                Xuất .json (Sao lưu đầy đủ)
              </Button>
            </div>
          </TabsContent>

          <TabsContent value="import" className="mt-4 space-y-4">
            <div className="grid gap-3 sm:grid-cols-[1fr_140px]">
              <div className="space-y-1.5">
                <Label htmlFor="anki-file">Chọn tệp (.tsv, .csv, .json)</Label>
                <Input
                  id="anki-file"
                  type="file"
                  accept=".tsv,.csv,.json,.txt"
                  className="min-h-11"
                  onChange={(e) => void handleFileChange(e)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="anki-format">Định dạng</Label>
                <Select
                  value={importFormat}
                  onValueChange={(v) => handleFormatChange(v as AnkiFormat)}
                >
                  <SelectTrigger id="anki-format" className="min-h-11">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="tsv">.tsv</SelectItem>
                    <SelectItem value="csv">.csv</SelectItem>
                    <SelectItem value="json">.json</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {importError ? (
              <Alert variant="destructive">
                <AlertCircle className="h-4 w-4" />
                <AlertDescription>{importError}</AlertDescription>
              </Alert>
            ) : null}

            {previewItems.length > 0 ? (
              <div className="space-y-2 rounded-md border p-3">
                <p className="text-sm font-medium">
                  Xem trước {Math.min(5, previewItems.length)} /{" "}
                  {previewItems.length} mục hợp lệ:
                </p>
                <ul className="space-y-1.5 text-sm">
                  {previewItems.slice(0, 5).map((item, idx) => (
                    <li
                      key={`${item.front}-${idx}`}
                      className="flex flex-wrap items-baseline gap-2 border-b pb-1 last:border-b-0 last:pb-0"
                    >
                      <span lang="ja" className="font-jp font-semibold">
                        {item.front}
                      </span>
                      {item.reading ? (
                        <span
                          lang="ja"
                          className="font-jp text-xs text-muted-foreground"
                        >
                          ({item.reading})
                        </span>
                      ) : null}
                      <span className="text-muted-foreground">
                        {item.meaning}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                onClick={() => onOpenChange(false)}
              >
                Đóng
              </Button>
              <Button
                type="button"
                className="min-h-11"
                disabled={previewItems.length === 0 || importing}
                onClick={() => void handleConfirmImport()}
              >
                <Upload className="mr-2 h-4 w-4" />
                Nhập {previewItems.length} mục
              </Button>
            </DialogFooter>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
