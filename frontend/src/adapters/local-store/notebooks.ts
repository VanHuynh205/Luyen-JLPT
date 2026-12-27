import type {
  NotebookItemRecord,
  NotebookRecord,
} from "../../core/notebook/types";
import {
  NOTEBOOK_LIMITS,
  validateNotebookItemRecord,
  validateNotebookRecord,
} from "../../core/notebook/validate";
import {
  GUEST_OWNER,
  type ProgressRow,
  timestampKey,
} from "../../core/progress";
import { db } from "./db";
import { isOwnerRetired } from "./retirement";

function newOpId(): string {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"));
  return [
    hex.slice(0, 4),
    hex.slice(4, 6),
    hex.slice(6, 8),
    hex.slice(8, 10),
    hex.slice(10),
  ]
    .map((part) => part.join(""))
    .join("-");
}

function nextMonotonicTimestamp(previous?: string): string {
  const nowIso = new Date().toISOString();
  if (!previous) return nowIso;
  if (timestampKey(nowIso) <= timestampKey(previous)) {
    return new Date(Date.parse(previous) + 1).toISOString();
  }
  return nowIso;
}

async function exceedsItemLimit(owner: string, added: number) {
  const owned = () => db.notebookItems.where("owner").equals(owner);
  const room = NOTEBOOK_LIMITS.maxActiveItems - added;
  // The index answers this without reading thousands of cards on every save.
  if ((await owned().count()) <= room) return false;
  return (
    (await owned()
      .filter((row) => !row.deletedAt)
      .count()) > room
  );
}

export function toNotebookProgressRow(
  record: NotebookRecord,
): Extract<ProgressRow, { kind: "notebooks" }> {
  return {
    owner: record.owner,
    kind: "notebooks",
    id: record.id,
    title: record.title,
    description: record.description,
    deletedAt: record.deletedAt ?? null,
    updatedAt: record.updatedAt,
  };
}

export function fromNotebookProgressRow(
  row: Extract<ProgressRow, { kind: "notebooks" }>,
): NotebookRecord {
  return {
    id: row.id,
    owner: row.owner,
    title: row.title,
    description: row.description,
    deletedAt: row.deletedAt ?? null,
    updatedAt: row.updatedAt,
  };
}

export function toNotebookItemProgressRow(
  record: NotebookItemRecord,
): Extract<ProgressRow, { kind: "notebook_items" }> {
  return {
    owner: record.owner,
    kind: "notebook_items",
    id: record.id,
    notebookId: record.notebookId,
    itemType: record.itemType,
    itemRefId: record.itemRefId,
    front: record.front,
    reading: record.reading ?? "",
    hanViet: record.hanViet ?? "",
    meaning: record.meaning,
    note: record.note,
    payload: record.payload,
    deletedAt: record.deletedAt ?? null,
    updatedAt: record.updatedAt,
  };
}

export function fromNotebookItemProgressRow(
  row: Extract<ProgressRow, { kind: "notebook_items" }>,
): NotebookItemRecord {
  return {
    id: row.id,
    owner: row.owner,
    notebookId: row.notebookId,
    itemType: row.itemType,
    ...(row.itemRefId !== undefined ? { itemRefId: row.itemRefId } : {}),
    front: row.front,
    reading: row.reading ?? "",
    hanViet: row.hanViet ?? "",
    meaning: row.meaning,
    note: row.note,
    payload: row.payload,
    deletedAt: row.deletedAt ?? null,
    updatedAt: row.updatedAt,
  };
}

export const notebookStore = {
  async listNotebooks(owner: string): Promise<NotebookRecord[]> {
    const rows = await db.notebooks.where("owner").equals(owner).toArray();
    return rows
      .filter((row) => !row.deletedAt)
      .sort(
        (left, right) =>
          right.updatedAt.localeCompare(left.updatedAt) ||
          left.title.localeCompare(right.title, "vi"),
      );
  },

  async saveNotebook(
    owner: string,
    input: Pick<NotebookRecord, "id" | "title" | "description">,
  ): Promise<NotebookRecord> {
    const title = input.title.trim();
    const description = input.description.trim();

    return db.transaction(
      "rw",
      [db.notebooks, db.progressOutbox, db.settings],
      async () => {
        if (await isOwnerRetired(owner)) {
          throw new Error("Owner is retired");
        }
        const existing = await db.notebooks.get(input.id);
        if (existing && existing.owner !== owner) {
          throw new Error("Notebook belongs to another owner");
        }
        const activating = !existing || Boolean(existing.deletedAt);
        if (activating) {
          const activeCount = (
            await db.notebooks.where("owner").equals(owner).toArray()
          ).filter((nb) => !nb.deletedAt).length;
          if (activeCount >= NOTEBOOK_LIMITS.maxActiveNotebooks) {
            throw new Error(
              `Active notebook limit (${NOTEBOOK_LIMITS.maxActiveNotebooks}) exceeded`,
            );
          }
        }

        const record: NotebookRecord = {
          id: input.id,
          owner,
          title,
          description,
          deletedAt: null,
          updatedAt: nextMonotonicTimestamp(existing?.updatedAt),
        };
        validateNotebookRecord(record);
        await db.notebooks.put(record);
        if (owner !== GUEST_OWNER) {
          await db.progressOutbox.add({
            opId: newOpId(),
            owner,
            row: toNotebookProgressRow(record),
          });
        }
        return record;
      },
    );
  },

  async softDeleteNotebook(owner: string, id: string): Promise<void> {
    await db.transaction(
      "rw",
      [db.notebooks, db.notebookItems, db.progressOutbox, db.settings],
      async () => {
        if (await isOwnerRetired(owner)) {
          throw new Error("Owner is retired");
        }
        const existing = await db.notebooks.get(id);
        if (!existing || existing.owner !== owner) return;

        const now = nextMonotonicTimestamp(existing.updatedAt);
        const deletedNotebook: NotebookRecord = {
          ...existing,
          deletedAt: now,
          updatedAt: now,
        };
        validateNotebookRecord(deletedNotebook);
        await db.notebooks.put(deletedNotebook);
        if (owner !== GUEST_OWNER) {
          await db.progressOutbox.add({
            opId: newOpId(),
            owner,
            row: toNotebookProgressRow(deletedNotebook),
          });
        }

        const items = await db.notebookItems
          .where("[owner+notebookId]")
          .equals([owner, id])
          .toArray();
        for (const item of items) {
          if (item.deletedAt) continue;
          const itemTs = nextMonotonicTimestamp(item.updatedAt);
          const deletedItem: NotebookItemRecord = {
            ...item,
            deletedAt: itemTs,
            updatedAt: itemTs,
          };
          validateNotebookItemRecord(deletedItem);
          await db.notebookItems.put(deletedItem);
          if (owner !== GUEST_OWNER) {
            await db.progressOutbox.add({
              opId: newOpId(),
              owner,
              row: toNotebookItemProgressRow(deletedItem),
            });
          }
        }
      },
    );
  },

  async listItems(
    owner: string,
    notebookId: string,
  ): Promise<NotebookItemRecord[]> {
    const rows = await db.notebookItems
      .where("[owner+notebookId]")
      .equals([owner, notebookId])
      .toArray();
    return rows
      .filter((row) => !row.deletedAt)
      .sort(
        (left, right) =>
          right.updatedAt.localeCompare(left.updatedAt) ||
          left.front.localeCompare(right.front, "ja"),
      );
  },

  async upsertItem(
    owner: string,
    item: Omit<NotebookItemRecord, "owner" | "updatedAt">,
  ): Promise<NotebookItemRecord> {
    return db.transaction(
      "rw",
      [db.notebooks, db.notebookItems, db.progressOutbox, db.settings],
      async () => {
        if (await isOwnerRetired(owner)) {
          throw new Error("Owner is retired");
        }
        const parent = await db.notebooks.get(item.notebookId);
        if (!parent || parent.owner !== owner || parent.deletedAt) {
          throw new Error("Notebook not found");
        }
        const existing = await db.notebookItems.get(item.id);
        if (existing) {
          if (existing.owner !== owner) {
            throw new Error("Notebook item belongs to another owner");
          }
          if (existing.notebookId !== item.notebookId) {
            throw new Error("Notebook item parent cannot change");
          }
        }
        const activating = !existing || Boolean(existing.deletedAt);
        if (activating) {
          if (await exceedsItemLimit(owner, 1)) {
            throw new Error(
              `Active notebook item limit (${NOTEBOOK_LIMITS.maxActiveItems}) exceeded`,
            );
          }
        }

        const record: NotebookItemRecord = {
          id: item.id,
          owner,
          notebookId: item.notebookId,
          itemType: item.itemType,
          ...(item.itemRefId !== undefined
            ? { itemRefId: item.itemRefId.trim() || undefined }
            : {}),
          front: item.front.trim(),
          reading: (item.reading ?? "").trim(),
          hanViet: (item.hanViet ?? "").trim(),
          meaning: item.meaning.trim(),
          note: item.note.trim(),
          payload: item.payload ?? {},
          deletedAt: item.deletedAt ?? null,
          updatedAt: nextMonotonicTimestamp(existing?.updatedAt),
        };
        validateNotebookItemRecord(record);
        await db.notebookItems.put(record);
        if (owner !== GUEST_OWNER) {
          await db.progressOutbox.add({
            opId: newOpId(),
            owner,
            row: toNotebookItemProgressRow(record),
          });
        }
        return record;
      },
    );
  },

  async upsertItemsBatch(
    owner: string,
    items: ReadonlyArray<Omit<NotebookItemRecord, "owner" | "updatedAt">>,
  ): Promise<NotebookItemRecord[]> {
    if (items.length === 0) return [];
    return db.transaction(
      "rw",
      [db.notebooks, db.notebookItems, db.progressOutbox, db.settings],
      async () => {
        if (await isOwnerRetired(owner)) {
          throw new Error("Owner is retired");
        }

        const notebookIds = [...new Set(items.map((item) => item.notebookId))];
        for (const notebookId of notebookIds) {
          const parent = await db.notebooks.get(notebookId);
          if (!parent || parent.owner !== owner || parent.deletedAt) {
            throw new Error("Notebook not found");
          }
        }

        const existingById = new Map<string, NotebookItemRecord>();
        const existingRows = await db.notebookItems.bulkGet(
          items.map((item) => item.id),
        );
        for (const existing of existingRows) {
          if (existing) {
            existingById.set(existing.id, existing);
          }
        }

        const finalActiveById = new Map<string, boolean>();
        for (const item of items) {
          const existing = existingById.get(item.id);
          if (existing) {
            if (existing.owner !== owner) {
              throw new Error("Notebook item belongs to another owner");
            }
            if (existing.notebookId !== item.notebookId) {
              throw new Error("Notebook item parent cannot change");
            }
          }
          finalActiveById.set(item.id, !(item.deletedAt ?? null));
        }

        let netNewActive = 0;
        for (const [id, willBeActive] of finalActiveById) {
          if (!willBeActive) continue;
          const existing = existingById.get(id);
          if (!existing || Boolean(existing.deletedAt)) {
            netNewActive += 1;
          }
        }

        if (netNewActive > 0) {
          if (await exceedsItemLimit(owner, netNewActive)) {
            throw new Error(
              `Active notebook item limit (${NOTEBOOK_LIMITS.maxActiveItems}) exceeded`,
            );
          }
        }

        const records: NotebookItemRecord[] = [];
        const outboxEntries: Array<{
          opId: string;
          owner: string;
          row: Extract<ProgressRow, { kind: "notebook_items" }>;
        }> = [];
        const latestTimestampById = new Map<string, string>();
        for (const [id, existing] of existingById) {
          latestTimestampById.set(id, existing.updatedAt);
        }

        for (const item of items) {
          const updatedAt = nextMonotonicTimestamp(
            latestTimestampById.get(item.id),
          );
          latestTimestampById.set(item.id, updatedAt);

          const record: NotebookItemRecord = {
            id: item.id,
            owner,
            notebookId: item.notebookId,
            itemType: item.itemType,
            ...(item.itemRefId !== undefined
              ? { itemRefId: item.itemRefId.trim() || undefined }
              : {}),
            front: item.front.trim(),
            reading: (item.reading ?? "").trim(),
            hanViet: (item.hanViet ?? "").trim(),
            meaning: item.meaning.trim(),
            note: item.note.trim(),
            payload: item.payload ?? {},
            deletedAt: item.deletedAt ?? null,
            updatedAt,
          };
          validateNotebookItemRecord(record);
          records.push(record);
          if (owner !== GUEST_OWNER) {
            outboxEntries.push({
              opId: newOpId(),
              owner,
              row: toNotebookItemProgressRow(record),
            });
          }
        }

        await db.notebookItems.bulkPut(records);
        if (outboxEntries.length > 0) {
          await db.progressOutbox.bulkAdd(outboxEntries);
        }
        return records;
      },
    );
  },

  async softDeleteItem(owner: string, itemId: string): Promise<void> {
    await db.transaction(
      "rw",
      [db.notebookItems, db.progressOutbox, db.settings],
      async () => {
        if (await isOwnerRetired(owner)) {
          throw new Error("Owner is retired");
        }
        const existing = await db.notebookItems.get(itemId);
        if (!existing || existing.owner !== owner) return;

        const now = nextMonotonicTimestamp(existing.updatedAt);
        const deleted: NotebookItemRecord = {
          ...existing,
          deletedAt: now,
          updatedAt: now,
        };
        validateNotebookItemRecord(deleted);
        await db.notebookItems.put(deleted);
        if (owner !== GUEST_OWNER) {
          await db.progressOutbox.add({
            opId: newOpId(),
            owner,
            row: toNotebookItemProgressRow(deleted),
          });
        }
      },
    );
  },
};
