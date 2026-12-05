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
});
