import { safeJsonParse } from "../extensions/validate";
import type { Result } from "../result";
import {
  NOTEBOOK_ITEM_TYPES,
  type NotebookItemRecord,
  type NotebookItemType,
} from "./types";
import { NOTEBOOK_LIMITS } from "./validate";

export const ANKI_IMPORT_LIMITS = {
  maxBytes: 5 * 1024 * 1024,
  maxRows: 5_000,
  maxCellChars: 1_000,
} as const;

export type AnkiFormat = "tsv" | "csv" | "json";

export type AnkiImportErrorCode =
  | "too-large"
  | "invalid-utf8"
  | "too-many-rows"
  | "cell-too-long"
  | "malformed";

export type AnkiImportError = {
  code: AnkiImportErrorCode;
  detail: string;
};

export type ImportedNotebookItem = Pick<
  NotebookItemRecord,
  "itemType" | "front" | "reading" | "hanViet" | "meaning" | "note" | "payload"
>;

const ANKI_HEADERS = [
  "Kanji",
  "Furigana",
  "HanViet",
  "Nghia",
  "ViDu",
  "GhiChu",
  "Tag",
] as const;

const FORMULA_TRIGGER_RE = /^[\s]*[=+\-@\t\r]/;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });
const utf8Encoder = new TextEncoder();

const ALLOWED_PAYLOAD_FIELDS = [
  "example",
  "sentenceJa",
  "clozeJa",
  "targetWord",
  "targetReading",
  "hanViet",
  "meaningVi",
  "sentenceTranslationVi",
  "sourceLabel",
  "audioKey",
] as const;

export function neutralizeFormulaCell(value: string): string {
  return FORMULA_TRIGGER_RE.test(value) ? `'${value}` : value;
}

export function stripHtmlToPlainText(value: string): string {
  const withoutBlocks = value
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "");
  const withoutTags = withoutBlocks.replace(/<[^>]*>/g, "");
  return withoutTags
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, "&")
    .replace(/\0/g, "")
    .trim();
}

function clampCodePoints(value: string, max: number): string {
  const chars = [...value];
  return chars.length <= max ? value : chars.slice(0, max).join("");
}

function slugifyTag(tag: string): string {
  const slug = tag
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "so-tay-jlpt";
}

function quoteCsvCell(value: string): string {
  const safe = neutralizeFormulaCell(value);
  return `"${safe.replace(/"/g, '""')}"`;
}

function sanitizeTsvCell(value: string): string {
  const safe = neutralizeFormulaCell(value);
  return safe.replace(/[\t\r\n]+/g, " ");
}

function buildExportCells(
  item: NotebookItemRecord,
  deckTag: string,
): readonly string[] {
  const example =
    typeof item.payload.example === "string" ? item.payload.example : "";
  const tag = deckTag.trim() || item.itemType;
  return [
    item.front,
    item.reading ?? "",
    item.hanViet ?? "",
    item.meaning,
    example,
    item.note,
    tag,
  ];
}

export function exportNotebookAnki(
  items: readonly NotebookItemRecord[],
  format: AnkiFormat,
  deckTag: string,
): { filename: string; mimeType: string; content: string } {
  const slug = slugifyTag(deckTag);

  if (format === "json") {
    const payload = {
      version: 1,
      deckTag: deckTag.trim(),
      items: items.map((item) => ({
        itemType: item.itemType,
        front: item.front,
        reading: item.reading ?? "",
        hanViet: item.hanViet ?? "",
        meaning: item.meaning,
        note: item.note,
        payload: item.payload,
      })),
    };
    return {
      filename: `${slug}.json`,
      mimeType: "application/json;charset=utf-8",
      content: JSON.stringify(payload, null, 2),
    };
  }

  if (format === "csv") {
    const lines = [
      ANKI_HEADERS.map(quoteCsvCell).join(","),
      ...items.map((item) =>
        buildExportCells(item, deckTag).map(quoteCsvCell).join(","),
      ),
    ];
    return {
      filename: `${slug}.csv`,
      mimeType: "text/csv;charset=utf-8",
      content: `\uFEFF${lines.join("\r\n")}\r\n`,
    };
  }

  const lines = [
    ANKI_HEADERS.join("\t"),
    ...items.map((item) =>
      buildExportCells(item, deckTag).map(sanitizeTsvCell).join("\t"),
    ),
  ];
  return {
    filename: `${slug}.tsv`,
    mimeType: "text/tab-separated-values;charset=utf-8",
    content: `${lines.join("\n")}\n`,
  };
}

function fail(
  code: AnkiImportErrorCode,
  detail: string,
): Result<never, AnkiImportError> {
  return { ok: false, error: { code, detail } };
}

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i += 1;
      row.push(cell);
      if (row.some((c) => c.trim().length > 0)) rows.push(row);
      row = [];
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      if (row.some((c) => c.trim().length > 0)) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    if (row.some((c) => c.trim().length > 0)) rows.push(row);
  }
  return rows;
}

function isHeaderRow(cells: readonly string[]): boolean {
  const first = (cells[0] ?? "").trim().toLowerCase();
  const second = (cells[1] ?? "").trim().toLowerCase();
  return (
    (first === "kanji" || first === "front") &&
    (second === "furigana" || second === "reading" || second === "nghia")
  );
}

function normalizeItemType(raw: unknown): NotebookItemType {
  if (
    typeof raw === "string" &&
    NOTEBOOK_ITEM_TYPES.includes(raw as NotebookItemType)
  ) {
    return raw as NotebookItemType;
  }
  return "custom";
}

function checkCellLength(value: string): boolean {
  return [...value].length <= ANKI_IMPORT_LIMITS.maxCellChars;
}

function buildDelimitedItems(
  rawRows: string[][],
): Result<ImportedNotebookItem[], AnkiImportError> {
  const rows =
    rawRows.length > 0 && isHeaderRow(rawRows[0]) ? rawRows.slice(1) : rawRows;
  if (rows.length > ANKI_IMPORT_LIMITS.maxRows) {
    return fail(
      "too-many-rows",
      `Tệp vượt quá giới hạn ${ANKI_IMPORT_LIMITS.maxRows.toLocaleString("vi-VN")} dòng mỗi lần nhập.`,
    );
  }

  const items: ImportedNotebookItem[] = [];
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const cells = rows[rowIndex];
    for (const cell of cells) {
      if (!checkCellLength(cell)) {
        return fail(
          "cell-too-long",
          `Dòng ${rowIndex + 1} có ô vượt quá ${ANKI_IMPORT_LIMITS.maxCellChars} ký tự.`,
        );
      }
    }

    let frontRaw = "";
    let readingRaw = "";
    let hanVietRaw = "";
    let meaningRaw = "";
    let exampleRaw = "";
    let noteRaw = "";

    if (cells.length >= 4) {
      frontRaw = cells[0] ?? "";
      readingRaw = cells[1] ?? "";
      hanVietRaw = cells[2] ?? "";
      meaningRaw = cells[3] ?? "";
      exampleRaw = cells[4] ?? "";
      noteRaw = cells[5] ?? "";
    } else if (cells.length === 3) {
      frontRaw = cells[0] ?? "";
      readingRaw = cells[1] ?? "";
      meaningRaw = cells[2] ?? "";
    } else if (cells.length === 2) {
      frontRaw = cells[0] ?? "";
      meaningRaw = cells[1] ?? "";
    } else {
      continue;
    }

    const front = clampCodePoints(
      stripHtmlToPlainText(frontRaw),
      NOTEBOOK_LIMITS.frontMax,
    );
    const meaning = clampCodePoints(
      stripHtmlToPlainText(meaningRaw),
      NOTEBOOK_LIMITS.meaningMax,
    );
    if (!front || !meaning) continue;

    const reading = clampCodePoints(
      stripHtmlToPlainText(readingRaw),
      NOTEBOOK_LIMITS.readingMax,
    );
    const hanViet = clampCodePoints(
      stripHtmlToPlainText(hanVietRaw),
      NOTEBOOK_LIMITS.hanVietMax,
    );
    const note = clampCodePoints(
      stripHtmlToPlainText(noteRaw),
      NOTEBOOK_LIMITS.noteMax,
    );
    const example = clampCodePoints(stripHtmlToPlainText(exampleRaw), 400);

    items.push({
      itemType: "custom",
      front,
      reading,
      hanViet,
      meaning,
      note,
      payload: example ? { example } : {},
    });
  }

  if (items.length === 0) {
    return fail("malformed", "Không tìm thấy mục hợp lệ nào trong tệp.");
  }
  return { ok: true, value: items };
}

function parseJsonItems(
  text: string,
): Result<ImportedNotebookItem[], AnkiImportError> {
  let parsed: unknown;
  try {
    parsed = safeJsonParse(text, 16);
  } catch {
    return fail("malformed", "Tệp JSON không hợp lệ hoặc lồng quá sâu.");
  }

  const rawList = Array.isArray(parsed)
    ? parsed
    : typeof parsed === "object" &&
        parsed !== null &&
        Array.isArray((parsed as { items?: unknown }).items)
      ? (parsed as { items: unknown[] }).items
      : null;

  if (!rawList) {
    return fail(
      "malformed",
      "Tệp JSON phải là danh sách hoặc chứa mảng items.",
    );
  }
  if (rawList.length > ANKI_IMPORT_LIMITS.maxRows) {
    return fail(
      "too-many-rows",
      `Tệp vượt quá giới hạn ${ANKI_IMPORT_LIMITS.maxRows.toLocaleString("vi-VN")} mục mỗi lần nhập.`,
    );
  }

  const items: ImportedNotebookItem[] = [];
  for (let i = 0; i < rawList.length; i++) {
    const entry = rawList[i];
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      return fail("malformed", `Mục thứ ${i + 1} không phải đối tượng hợp lệ.`);
    }
    const obj = entry as Record<string, unknown>;
    const fields = ["front", "reading", "hanViet", "meaning", "note"] as const;
    for (const key of fields) {
      const value = obj[key];
      if (value !== undefined && typeof value !== "string") {
        return fail(
          "malformed",
          `Trường ${key} ở mục ${i + 1} không phải chuỗi.`,
        );
      }
      if (typeof value === "string" && !checkCellLength(value)) {
        return fail(
          "cell-too-long",
          `Trường ${key} ở mục ${i + 1} vượt quá ${ANKI_IMPORT_LIMITS.maxCellChars} ký tự.`,
        );
      }
    }

    const front = clampCodePoints(
      stripHtmlToPlainText(typeof obj.front === "string" ? obj.front : ""),
      NOTEBOOK_LIMITS.frontMax,
    );
    const meaning = clampCodePoints(
      stripHtmlToPlainText(typeof obj.meaning === "string" ? obj.meaning : ""),
      NOTEBOOK_LIMITS.meaningMax,
    );
    if (!front || !meaning) continue;

    const reading = clampCodePoints(
      stripHtmlToPlainText(typeof obj.reading === "string" ? obj.reading : ""),
      NOTEBOOK_LIMITS.readingMax,
    );
    const hanViet = clampCodePoints(
      stripHtmlToPlainText(typeof obj.hanViet === "string" ? obj.hanViet : ""),
      NOTEBOOK_LIMITS.hanVietMax,
    );
    const note = clampCodePoints(
      stripHtmlToPlainText(typeof obj.note === "string" ? obj.note : ""),
      NOTEBOOK_LIMITS.noteMax,
    );

    const safePayload: Record<string, unknown> = {};
    if (
      typeof obj.payload === "object" &&
      obj.payload !== null &&
      !Array.isArray(obj.payload)
    ) {
      const rawPayload = obj.payload as Record<string, unknown>;
      for (const field of ALLOWED_PAYLOAD_FIELDS) {
        const rawValue = rawPayload[field];
        if (typeof rawValue !== "string" || !checkCellLength(rawValue)) {
          continue;
        }
        const cleaned = clampCodePoints(stripHtmlToPlainText(rawValue), 400);
        if (!cleaned) continue;
        const candidate = { ...safePayload, [field]: cleaned };
        if (
          utf8Encoder.encode(JSON.stringify(candidate)).byteLength <=
          NOTEBOOK_LIMITS.payloadMaxBytes
        ) {
          safePayload[field] = cleaned;
        }
      }
    }

    items.push({
      itemType: normalizeItemType(obj.itemType),
      front,
      reading,
      hanViet,
      meaning,
      note,
      payload: safePayload,
    });
  }

  if (items.length === 0) {
    return fail("malformed", "Không tìm thấy mục hợp lệ nào trong tệp JSON.");
  }
  return { ok: true, value: items };
}

export function parseAnkiImportBytes(
  bytes: Uint8Array,
  format: AnkiFormat,
): Result<ImportedNotebookItem[], AnkiImportError> {
  if (bytes.byteLength > ANKI_IMPORT_LIMITS.maxBytes) {
    return fail("too-large", "Tệp vượt quá giới hạn 5 MB.");
  }

  let decoded: string;
  try {
    decoded = utf8Decoder.decode(bytes);
  } catch {
    return fail("invalid-utf8", "Tệp không đúng bảng mã UTF-8.");
  }

  const text = decoded.startsWith("\uFEFF") ? decoded.slice(1) : decoded;
  if (format === "json") {
    return parseJsonItems(text);
  }
  if (format === "csv") {
    return buildDelimitedItems(parseCsvRows(text));
  }

  const tsvRows = text
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => line.split("\t"));
  return buildDelimitedItems(tsvRows);
}
