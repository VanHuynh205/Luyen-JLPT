import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { GUEST_OWNER } from "../../core/progress";
import { db } from "./db";
import { notebookStore } from "./notebooks";
import { progressStore } from "./progress";
import { srsStore } from "./srs";

describe("notebookStore & purgeOwner isolation (SEC-T04)", () => {
  beforeEach(async () => {
    await Promise.all([
      db.notebooks.clear(),
      db.notebookItems.clear(),
      db.progressOutbox.clear(),
      db.progressCursors.clear(),
      db.srsCards.clear(),
      db.settings.clear(),
    ]);
  });

  it("purges all notebooks and notebookItems of ownerA while preserving ownerB", async () => {
    const nbA = await notebookStore.saveNotebook("owner-a", {
      id: crypto.randomUUID(),
      title: "Bài 38",
      description: "Từ hay quên",
    });
    const nbB = await notebookStore.saveNotebook("owner-b", {
      id: crypto.randomUUID(),
      title: "Giữ nguyên",
      description: "",
    });
    await notebookStore.upsertItem("owner-a", {
      id: crypto.randomUUID(),
      notebookId: nbA.id,
      itemType: "vocab",
      front: "届ける",
      reading: "とどける",
      meaning: "giao đến",
      note: "",
      payload: {},
    });

    await progressStore.purgeOwner("owner-a");

    expect(await db.notebooks.where("owner").equals("owner-a").count()).toBe(0);
    expect(
      await db.notebookItems.where("owner").equals("owner-a").count(),
    ).toBe(0);
    expect(await db.notebooks.where("owner").equals("owner-b").count()).toBe(1);
    expect((await notebookStore.listNotebooks("owner-b"))[0]?.id).toBe(nbB.id);
  });

  it("supports CRUD, soft-delete, and queues sync rows for signed-in owners", async () => {
    const nbId = crypto.randomUUID();
    const itemId = crypto.randomUUID();
    const created = await notebookStore.saveNotebook("user-1", {
      id: nbId,
      title: "Sổ N4",
      description: "Ôn thi tháng 12",
    });
    expect(created.title).toBe("Sổ N4");

    await notebookStore.upsertItem("user-1", {
      id: itemId,
      notebookId: nbId,
      itemType: "kanji",
      itemRefId: "kanji-01",
      front: "届",
      reading: "とど.ける",
      hanViet: "GIỚI",
      meaning: "giao đến",
      note: "hay nhầm với 居",
      payload: { lesson: 38 },
    });

    expect(await notebookStore.listItems("user-1", nbId)).toHaveLength(1);
    const pending = await progressStore.listPending("user-1", 10);
    expect(pending.map((p) => p.row.kind).sort()).toEqual([
      "notebook_items",
      "notebooks",
    ]);

    await notebookStore.softDeleteItem("user-1", itemId);
    expect(await notebookStore.listItems("user-1", nbId)).toHaveLength(0);

    await notebookStore.softDeleteNotebook("user-1", nbId);
    expect(await notebookStore.listNotebooks("user-1")).toHaveLength(0);
  });

  it("merges guest notebooks and items into signed-in owner and queues notebooks before items", async () => {
    const nbId = crypto.randomUUID();
    const itemId = crypto.randomUUID();
    await notebookStore.saveNotebook(GUEST_OWNER, {
      id: nbId,
      title: "Sổ khách",
      description: "",
    });
    await notebookStore.upsertItem(GUEST_OWNER, {
      id: itemId,
      notebookId: nbId,
      itemType: "custom",
      front: "練習",
      reading: "れんしゅう",
      meaning: "luyện tập",
      note: "",
      payload: {},
    });

    expect(await progressStore.hasGuestProgress()).toBe(true);
    const merged = await progressStore.mergeGuest("user-2", true);
    expect(merged).toBe(true);
    expect(await notebookStore.listNotebooks(GUEST_OWNER)).toHaveLength(0);
    expect(await notebookStore.listNotebooks("user-2")).toHaveLength(1);
    expect(await notebookStore.listItems("user-2", nbId)).toHaveLength(1);

    const outbox = await progressStore.listPending("user-2", 10);
    expect(outbox.map((e) => e.row.kind).sort()).toEqual([
      "notebook_items",
      "notebooks",
    ]);
  });

  it("ensures FSRS card exists for notebook items without duplicating existing cards", async () => {
    const scope = { owner: "user-3", level: "n4" as const };
    const first = await srsStore.ensureCard(scope, {
      cardType: "vocab",
      itemId: "nb-item-1",
      nowIso: "2026-11-27T08:00:00.000Z",
    });
    const second = await srsStore.ensureCard(scope, {
      cardType: "vocab",
      itemId: "nb-item-1",
      nowIso: "2026-11-27T09:00:00.000Z",
    });
    expect(second.dueAt).toBe(first.dueAt);
    expect(await srsStore.listCards(scope, "vocab")).toHaveLength(1);
  });

  it("returns parent notebook op before >100 child notebook_items in listPending regardless of opId sort order", async () => {
    const owner = "user-cross-page";
    const nbId = crypto.randomUUID();
    const nb = await notebookStore.saveNotebook(owner, {
      id: nbId,
      title: "Sổ lớn 120 mục",
      description: "",
    });

    // Replace the notebook outbox opId with a lexicographically largest UUID
    // so naive opId ordering would push it AFTER page 1 (limit 100).
    const existingOps = await db.progressOutbox
      .where("owner")
      .equals(owner)
      .toArray();
    expect(existingOps).toHaveLength(1);
    await db.progressOutbox.delete(existingOps[0].opId);
    await db.progressOutbox.add({
      opId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
      owner,
      row: existingOps[0].row,
    });

    const batch = Array.from({ length: 120 }, (_, i) => ({
      id: `62000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
      notebookId: nb.id,
      itemType: "vocab" as const,
      front: `単語${i + 1}`,
      reading: `たんご${i + 1}`,
      hanViet: "",
      meaning: `từ vựng ${i + 1}`,
      note: "",
      payload: {},
    }));
    await notebookStore.upsertItemsBatch(owner, batch);

    const page1 = await progressStore.listPending(owner, 100);
    expect(page1).toHaveLength(100);
    expect(page1[0].row.kind).toBe("notebooks");
    expect(page1[0].row.id).toBe(nb.id);
    expect(
      page1.slice(1).every((entry) => entry.row.kind === "notebook_items"),
    ).toBe(true);
  });

  it("rolls back upsertItemsBatch atomically on error and updates idempotently on retry", async () => {
    const owner = "user-batch";
    const nbId = crypto.randomUUID();
    await notebookStore.saveNotebook(owner, {
      id: nbId,
      title: "Sổ nhập Anki",
      description: "",
    });
    await db.progressOutbox.clear();

    // Second item has empty front -> triggers validation error -> entire batch rolls back
    const id1 = crypto.randomUUID();
    const id2 = crypto.randomUUID();
    await expect(
      notebookStore.upsertItemsBatch(owner, [
        {
          id: id1,
          notebookId: nbId,
          itemType: "vocab",
          front: "猫",
          reading: "ねこ",
          meaning: "mèo",
          note: "",
          payload: {},
        },
        {
          id: id2,
          notebookId: nbId,
          itemType: "vocab",
          front: "   ",
          reading: "",
          meaning: "trống",
          note: "",
          payload: {},
        },
      ]),
    ).rejects.toThrow();

    expect(await notebookStore.listItems(owner, nbId)).toHaveLength(0);
    expect(await progressStore.listPending(owner, 10)).toHaveLength(0);

    // Valid batch succeeds and retrying with the same IDs produces no duplicates
    const validBatch = [
      {
        id: id1,
        notebookId: nbId,
        itemType: "vocab" as const,
        front: "猫",
        reading: "ねこ",
        meaning: "mèo",
        note: "",
        payload: {},
      },
      {
        id: id2,
        notebookId: nbId,
        itemType: "vocab" as const,
        front: "犬",
        reading: "いぬ",
        meaning: "chó",
        note: "",
        payload: {},
      },
    ];
    await notebookStore.upsertItemsBatch(owner, validBatch);
    await notebookStore.upsertItemsBatch(owner, validBatch);
    expect(await notebookStore.listItems(owner, nbId)).toHaveLength(2);
  });
});
