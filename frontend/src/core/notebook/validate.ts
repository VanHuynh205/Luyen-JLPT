import {
  NOTEBOOK_ITEM_TYPES,
  type NotebookItemRecord,
  type NotebookRecord,
} from "./types";

export const NOTEBOOK_LIMITS = {
  titleMax: 120,
  descriptionMax: 500,
  itemRefIdMax: 128,
  frontMax: 200,
  readingMax: 200,
  hanVietMax: 120,
  meaningMax: 500,
  noteMax: 1000,
  payloadMaxBytes: 4096,
  maxActiveNotebooks: 200,
  maxActiveItems: 20_000,
} as const;

const UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ISO_TS_RE =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(?:Z|[+-]\d{2}:\d{2})$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const textEncoder = new TextEncoder();

function assertIsoTimestamp(value: unknown, field: string): void {
  if (
    typeof value !== "string" ||
    !ISO_TS_RE.test(value) ||
    Number.isNaN(Date.parse(value))
  ) {
    throw new Error(`Invalid notebook ${field} timestamp`);
  }
}

function assertTextLength(
  value: unknown,
  field: string,
  min: number,
  max: number,
): void {
  if (typeof value !== "string" || value.includes("\0")) {
    throw new Error(`Invalid notebook ${field}`);
  }
  const len = [...value].length;
  if (len < min || len > max) {
    throw new Error(`Invalid notebook ${field} length (${min}..${max})`);
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertSafePayload(payload: unknown): void {
  if (!isPlainObject(payload)) {
    throw new Error("Invalid notebook item payload");
  }
  const stack: unknown[] = [payload];
  while (stack.length > 0) {
    const current = stack.pop();
    if (Array.isArray(current)) {
      for (const item of current) {
        if (typeof item === "object" && item !== null) stack.push(item);
      }
      continue;
    }
    if (typeof current === "object" && current !== null) {
      if (!isPlainObject(current)) {
        throw new Error("Invalid notebook item payload prototype");
      }
      for (const key of Object.keys(current)) {
        if (FORBIDDEN_KEYS.has(key)) {
          throw new Error("Forbidden key in notebook item payload");
        }
        const child = current[key];
        if (typeof child === "object" && child !== null) stack.push(child);
      }
    }
  }
  if (
    textEncoder.encode(JSON.stringify(payload)).byteLength >
    NOTEBOOK_LIMITS.payloadMaxBytes
  ) {
    throw new Error("Notebook item payload exceeds 4096 bytes");
  }
}

export function validateNotebookRecord(record: NotebookRecord): void {
  if (typeof record.owner !== "string" || !record.owner) {
    throw new Error("Invalid notebook owner");
  }
  if (typeof record.id !== "string" || !UUID_V4_RE.test(record.id)) {
    throw new Error("Invalid notebook id");
  }
  assertTextLength(record.title, "title", 1, NOTEBOOK_LIMITS.titleMax);
  assertTextLength(
    record.description,
    "description",
    0,
    NOTEBOOK_LIMITS.descriptionMax,
  );
  if (record.deletedAt !== undefined && record.deletedAt !== null) {
    assertIsoTimestamp(record.deletedAt, "deletedAt");
  }
  assertIsoTimestamp(record.updatedAt, "updatedAt");
}

export function validateNotebookItemRecord(record: NotebookItemRecord): void {
  if (typeof record.owner !== "string" || !record.owner) {
    throw new Error("Invalid notebook item owner");
  }
  if (typeof record.id !== "string" || !UUID_V4_RE.test(record.id)) {
    throw new Error("Invalid notebook item id");
  }
  if (
    typeof record.notebookId !== "string" ||
    !UUID_V4_RE.test(record.notebookId)
  ) {
    throw new Error("Invalid notebook item notebookId");
  }
  if (!NOTEBOOK_ITEM_TYPES.includes(record.itemType)) {
    throw new Error("Invalid notebook item type");
  }
  if (record.itemRefId !== undefined && record.itemRefId !== null) {
    assertTextLength(
      record.itemRefId,
      "itemRefId",
      1,
      NOTEBOOK_LIMITS.itemRefIdMax,
    );
  }
  assertTextLength(record.front, "front", 1, NOTEBOOK_LIMITS.frontMax);
  if (record.reading !== undefined) {
    assertTextLength(record.reading, "reading", 0, NOTEBOOK_LIMITS.readingMax);
  }
  if (record.hanViet !== undefined) {
    assertTextLength(record.hanViet, "hanViet", 0, NOTEBOOK_LIMITS.hanVietMax);
  }
  assertTextLength(record.meaning, "meaning", 1, NOTEBOOK_LIMITS.meaningMax);
  assertTextLength(record.note, "note", 0, NOTEBOOK_LIMITS.noteMax);
  assertSafePayload(record.payload);
  if (record.deletedAt !== undefined && record.deletedAt !== null) {
    assertIsoTimestamp(record.deletedAt, "deletedAt");
  }
  assertIsoTimestamp(record.updatedAt, "updatedAt");
}
