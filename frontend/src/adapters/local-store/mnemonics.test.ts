import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "./db";
import { progressStore } from "./progress";

describe("userMnemonics local store & purgeOwner (SEC-E10-02 / SEC-T04)", () => {
  beforeEach(() => db.open());
  afterEach(() => db.delete());

  it("rejects mnemonics over 1000 chars, empty, or containing null byte", async () => {
    await expect(
      progressStore.setKanjiMnemonic(
        { owner: "ownerA", level: "n4" },
        "kanji-01",
        "a".repeat(1001),
      ),
    ).rejects.toThrow(/1000|invalid/i);
    await expect(
      progressStore.setKanjiMnemonic(
        { owner: "ownerA", level: "n4" },
        "kanji-01",
        "bad\0text",
      ),
    ).rejects.toThrow(/invalid/i);
    await expect(
      progressStore.setKanjiMnemonic(
        { owner: "ownerA", level: "n4" },
        "kanji-01",
        "   ",
      ),
    ).rejects.toThrow(/invalid/i);
  });

  it("saves, lists, and soft-deletes mnemonics with outbox queueing", async () => {
    const scope = { owner: "ownerA", level: "n4" as const };
    const saved = await progressStore.setKanjiMnemonic(
      scope,
      "kanji-01",
      "Người dưới mái nhà ăn cơm",
    );
    expect(saved.deleted).toBe(false);
    expect(await progressStore.listKanjiMnemonics(scope)).toHaveLength(1);
    expect(
      await db.progressOutbox.where("owner").equals("ownerA").count(),
    ).toBe(1);

    await progressStore.deleteKanjiMnemonic(scope, "kanji-01");
    expect(await progressStore.listKanjiMnemonics(scope)).toHaveLength(0);
    const raw = await db.userMnemonics.get(["ownerA", "n4", "kanji-01"]);
    expect(raw?.deleted).toBe(true);
    expect(raw?.mnemonic).toBe("");
  });

  it("purges ownerA mnemonics completely while preserving ownerB", async () => {
    await progressStore.setKanjiMnemonic(
      { owner: "ownerA", level: "n4" },
      "kanji-01",
      "Người dưới mái nhà ăn cơm",
    );
    await progressStore.setKanjiMnemonic(
      { owner: "ownerB", level: "n4" },
      "kanji-01",
      "Mẹo của B",
    );
    await progressStore.purgeOwner("ownerA");
    expect(await db.userMnemonics.where("owner").equals("ownerA").count()).toBe(
      0,
    );
    expect(await db.userMnemonics.where("owner").equals("ownerB").count()).toBe(
      1,
    );
  });

  it("merges guest mnemonics into signed-in owner and applies pulled LWW pages", async () => {
    await progressStore.setKanjiMnemonic(
      { owner: "guest", level: "n4" },
      "kanji-01",
      "Mẹo khách",
    );
    expect(await progressStore.hasGuestProgress()).toBe(true);
    expect(await progressStore.mergeGuest("ownerA", true)).toBe(true);
    expect(await db.userMnemonics.where("owner").equals("guest").count()).toBe(
      0,
    );
    const merged = await progressStore.listKanjiMnemonics({
      owner: "ownerA",
      level: "n4",
    });
    expect(merged[0]?.mnemonic).toBe("Mẹo khách");

    const applied = await progressStore.applyPulledPage(
      "ownerA",
      "user_mnemonics",
      null,
      [
        {
          cursor: {
            serverUpdatedAt: "2099-01-01T00:00:01.000000Z",
            id: "kanji-01",
          },
          row: {
            owner: "ownerA",
            level: "n4",
            kind: "user_mnemonics",
            id: "kanji-01",
            kanjiId: "kanji-01",
            mnemonic: "Mẹo đồng bộ mới hơn",
            deleted: false,
            updatedAt: "2099-01-01T00:00:00.000Z",
          },
        },
      ],
    );
    expect(applied).toBe(true);
    const updated = await progressStore.listKanjiMnemonics({
      owner: "ownerA",
      level: "n4",
    });
    expect(updated[0]?.mnemonic).toBe("Mẹo đồng bộ mới hơn");
  });
});
