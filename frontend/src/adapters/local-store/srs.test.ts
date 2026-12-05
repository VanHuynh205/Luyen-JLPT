import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "./db";
import { progressStore } from "./progress";
import { srsStore } from "./srs";

const u1 = { owner: "u1", level: "n4" } as const;
const u2 = { owner: "u2", level: "n4" } as const;
const guest = { owner: "guest", level: "n4" } as const;

beforeEach(() => db.open());
afterEach(() => db.delete());

describe("srsStore (Dexie v4)", () => {
  it("migrates legacy card_status rows once without overwriting existing FSRS progress (Review Focus #2)", async () => {
    await progressStore.setCardStatus(u1, "vocab-1", true);
    await progressStore.setCardStatus(u1, "vocab-2", false);
    await srsStore.reviewCard(u1, {
      cardType: "vocab",
      itemId: "vocab-1",
      rating: 4,
      durationMs: 1500,
      nowIso: "2026-11-27T08:00:00.000Z",
    });

    const before = (await srsStore.listCards(u1, "vocab")).find(
      (c) => c.itemId === "vocab-1",
    )!;
    const migratedCount = await srsStore.ensureSoftMigrated(u1);
    const secondCount = await srsStore.ensureSoftMigrated(u1);
    const cards = await srsStore.listCards(u1, "vocab");
    const after = cards.find((c) => c.itemId === "vocab-1")!;
    const seeded = cards.find((c) => c.itemId === "vocab-2")!;

    expect(migratedCount).toBe(1);
    expect(secondCount).toBe(0);
    expect(after.reps).toBe(before.reps);
    expect(after.stability).toBe(before.stability);
    expect(seeded.state).toBe(1);
  });

  it("mirrors rating >= 3 to card_status, queues srs_cards and srs_reviews to outbox, and purges cleanly in purgeOwner (SEC-T04)", async () => {
    await srsStore.reviewCard(u1, {
      cardType: "vocab",
      itemId: "vocab-9",
      rating: 3,
      durationMs: 2000,
      nowIso: "2026-11-27T08:00:00.000Z",
    });
    await srsStore.reviewCard(u2, {
      cardType: "vocab",
      itemId: "vocab-9",
      rating: 4,
      durationMs: 1000,
      nowIso: "2026-11-27T08:00:00.000Z",
    });

    const summary = await progressStore.getSummary(u1);
    expect(summary.flashcards.find((f) => f.cardId === "vocab-9")?.known).toBe(
      true,
    );
    const pending = await progressStore.listPending("u1", 20);
    expect(pending.map((entry) => entry.row.kind)).toEqual(
      expect.arrayContaining(["srs_cards", "srs_reviews", "card_status"]),
    );

    await srsStore.ensureSoftMigrated(u1);
    expect(await db.settings.get("srsMigrated:u1:n4")).toBeDefined();

    await progressStore.purgeOwner("u1");
    expect(await srsStore.listCards(u1)).toHaveLength(0);
    expect(await srsStore.listReviews(u1)).toHaveLength(0);
    expect(await db.settings.get("srsMigrated:u1:n4")).toBeUndefined();
    // Owner B is untouched
    expect(await srsStore.listCards(u2)).toHaveLength(1);
    expect(await srsStore.listReviews(u2)).toHaveLength(1);
  });

  it("lists due cards sorted by dueAt and merges guest SRS data into signed-in account", async () => {
    await srsStore.reviewCard(guest, {
      cardType: "vocab",
      itemId: "vocab-early",
      rating: 1,
      durationMs: 900,
      nowIso: "2026-11-27T08:00:00.000Z",
    });
    await srsStore.reviewCard(guest, {
      cardType: "vocab",
      itemId: "vocab-later",
      rating: 4,
      durationMs: 900,
      nowIso: "2026-11-27T08:00:00.000Z",
    });

    const due = await srsStore.listDueCards(
      guest,
      "2026-11-27T09:00:00.000Z",
      "vocab",
    );
    expect(due.map((c) => c.itemId)).toEqual(["vocab-early"]);
    expect(await progressStore.hasGuestProgress()).toBe(true);

    expect(await progressStore.mergeGuest("u1", true)).toBe(true);
    expect(await progressStore.hasGuestProgress()).toBe(false);
    expect(await srsStore.listCards(u1, "vocab")).toHaveLength(2);
    expect(await srsStore.listReviews(u1)).toHaveLength(2);
  });

  it("applies pulled srs_cards with LWW and srs_reviews append-only", async () => {
    const reviewId = "60000000-0000-4000-8000-000000000010";
    await progressStore.applyPulledPage("u1", "srs_cards", null, [
      {
        cursor: {
          id: "vocab-1",
          serverUpdatedAt: "2026-11-27T08:00:00.000000Z",
        },
        row: {
          owner: "u1",
          level: "n4",
          kind: "srs_cards",
          id: "vocab:vocab-1",
          cardType: "vocab",
          itemId: "vocab-1",
          state: 2,
          stability: 10,
          difficulty: 4.5,
          reps: 3,
          lapses: 0,
          dueAt: "2026-12-07T08:00:00.000Z",
          lastReviewAt: "2026-11-27T08:00:00.000Z",
          updatedAt: "2026-11-27T08:00:00.000Z",
        },
      },
    ]);
    await progressStore.applyPulledPage("u1", "srs_reviews", null, [
      {
        cursor: {
          id: reviewId,
          serverUpdatedAt: "2026-11-27T08:00:00.000000Z",
        },
        row: {
          owner: "u1",
          level: "n4",
          kind: "srs_reviews",
          id: reviewId,
          cardType: "vocab",
          itemId: "vocab-1",
          rating: 3,
          stateBefore: 0,
          stateAfter: 2,
          stabilityAfter: 10,
          difficultyAfter: 4.5,
          durationMs: 1200,
          updatedAt: "2026-11-27T08:00:00.000Z",
        },
      },
    ]);

    expect((await srsStore.listCards(u1))[0]?.stability).toBe(10);
    expect((await srsStore.listReviews(u1))[0]?.id).toBe(reviewId);
  });
});
