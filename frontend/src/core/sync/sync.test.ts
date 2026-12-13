import "fake-indexeddb/auto";
import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type ProgressRemote, createProgressSync } from ".";
import { db } from "../../adapters/local-store/db";
import {
  outboxRejectedKey,
  progressStore,
} from "../../adapters/local-store/progress";
import { createSupabaseProgressRemote } from "../../adapters/supabase-sync";
import { PROGRESS_KINDS } from "../progress";

const scope = { owner: "signed-in", level: "n4" } as const;
const newer = "2026-11-22T01:00:00.123457Z";
const older = "2026-11-22T01:00:00.123456Z";

beforeEach(() => db.open());
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  await db.delete();
});

it("reports synced only after a complete pull, even after the outbox drains", async () => {
  const onComplete = vi.fn();
  const pull = vi.fn<ProgressRemote["pull"]>().mockResolvedValue([]);
  const sync = createProgressSync({
    owner: scope.owner,
    store: progressStore,
    remote: { push: async () => {}, pull },
    onComplete,
  });
  await sync.syncNow();
  expect(onComplete).toHaveBeenCalledTimes(1);

  pull.mockRejectedValueOnce(new Error("pull failed"));
  await progressStore.setCardStatus(scope, "card", true);
  onComplete.mockClear();
  await expect(sync.syncNow()).rejects.toThrow("pull failed");
  expect(await progressStore.listPending(scope.owner, 10)).toHaveLength(0);
  expect(onComplete).not.toHaveBeenCalled();

  await sync.syncNow();
  expect(onComplete).toHaveBeenCalledTimes(1);
});

it("preserves pending writes offline and retries the same operation on reconnect", async () => {
  const window = new EventTarget();
  const navigator = { onLine: false };
  vi.stubGlobal("window", window);
  vi.stubGlobal("navigator", navigator);
  const sent: string[] = [];
  const remote: ProgressRemote = {
    push: async (_owner, entries) => {
      sent.push(...entries.map((entry) => entry.opId));
      if (sent.length === 1) throw new Error("response lost");
    },
    pull: async () => [],
  };
  const sync = createProgressSync({
    owner: scope.owner,
    store: progressStore,
    remote,
  });
  await progressStore.setCardStatus(scope, "card", true);
  await progressStore.setCardStatus(
    { ...scope, owner: "other" },
    "card",
    false,
  );
  sync.start();
  try {
    await sync.syncNow();
    expect(sent).toEqual([]);
    navigator.onLine = true;
    window.dispatchEvent(new Event("online"));
    await expect(sync.syncNow()).rejects.toThrow("response lost");
    expect(await progressStore.listPending(scope.owner, 10)).toHaveLength(1);
    window.dispatchEvent(new Event("online"));
    await sync.syncNow();
    expect(sent).toHaveLength(2);
    expect(sent[0]).toBe(sent[1]);
    expect(await progressStore.listPending(scope.owner, 10)).toEqual([]);
    expect(await progressStore.listPending("other", 10)).toHaveLength(1);
  } finally {
    await sync.stop();
  }
});

it("paginates tied timestamps, rejects mismatched owners and commits the cursor with data", async () => {
  const remote: ProgressRemote = {
    push: async () => {},
    pull: async (owner, kind, after) => {
      if (kind !== "grammar_learned") return [];
      const ids = ["a", "b", "c"];
      const id = ids[after ? ids.indexOf(after.id) + 1 : 0];
      if (!id) return [];
      return [
        {
          cursor: { id, serverUpdatedAt: newer },
          row: {
            ...scope,
            owner: id === "c" ? "other" : owner,
            kind,
            id,
            learned: true,
            updatedAt: older,
          },
        },
      ];
    },
  };
  const sync = createProgressSync({
    owner: scope.owner,
    store: progressStore,
    remote,
    pageSize: 1,
  });
  await expect(sync.syncNow()).rejects.toThrow("scope mismatch");
  expect(
    (await progressStore.getSummary(scope)).learnedGrammarIds.sort(),
  ).toEqual(["a", "b"]);
  expect(
    (await progressStore.getCursor(scope.owner, "grammar_learned"))?.id,
  ).toBe("b");
  expect(await progressStore.getCursor("other", "grammar_learned")).toBeNull();
});

it("flushes a new write on the next 60-second tick without a network event", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const pushed = Promise.withResolvers<void>();
  const remote: ProgressRemote = {
    push: vi.fn(async () => pushed.resolve()),
    pull: async () => [],
  };
  const sync = createProgressSync({
    owner: scope.owner,
    store: progressStore,
    remote,
  });
  sync.start();
  try {
    await sync.syncNow();
    await progressStore.setCardStatus(scope, "card", true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(remote.push).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(50_000);
    await pushed.promise;
    await sync.syncNow();
    expect(remote.push).toHaveBeenCalledOnce();
    expect(await progressStore.listPending(scope.owner, 10)).toEqual([]);
  } finally {
    await sync.stop();
  }
});

it("does not apply an old owner's outstanding pull once sync stops", async () => {
  const entered = Promise.withResolvers<void>();
  const response =
    Promise.withResolvers<Awaited<ReturnType<ProgressRemote["pull"]>>>();
  const remote: ProgressRemote = {
    push: async () => {},
    pull: async () => {
      entered.resolve();
      return response.promise;
    },
  };
  const sync = createProgressSync({
    owner: scope.owner,
    store: progressStore,
    remote,
  });
  const running = sync.syncNow();
  const cancelled = expect(running).rejects.toThrow();
  await entered.promise;
  const stopped = sync.stop();
  response.resolve([
    {
      cursor: { id: "card", serverUpdatedAt: newer },
      row: {
        ...scope,
        kind: "card_status",
        id: "card",
        known: true,
        updatedAt: older,
      },
    },
  ]);
  await stopped;
  await cancelled;
  expect((await progressStore.getSummary(scope)).flashcards).toEqual([]);
  expect(await progressStore.getCursor(scope.owner, "card_status")).toBeNull();
});

it("keeps a newer LWW tombstone and reconciles a server-authoritative timestamp tie", async () => {
  const kind = "grammar_learned";
  const base = { ...scope, kind, id: "grammar" } as const;
  const first = { id: "grammar", serverUpdatedAt: older };
  const second = { id: "grammar", serverUpdatedAt: newer };
  await db.progress.put({ ...base, learned: false, updatedAt: newer });
  await progressStore.applyPulledPage(scope.owner, kind, null, [
    { row: { ...base, learned: true, updatedAt: older }, cursor: first },
  ]);
  expect((await progressStore.getSummary(scope)).learnedGrammarIds).toEqual([]);
  await progressStore.applyPulledPage(scope.owner, kind, first, [
    { row: { ...base, learned: true, updatedAt: newer }, cursor: second },
  ]);
  expect((await progressStore.getSummary(scope)).learnedGrammarIds).toEqual([
    "grammar",
  ]);
});

it("quarantines rejected records without blocking valid records, next pages, or pull()", async () => {
  await progressStore.setCardStatus(scope, "bad-card", true);
  await progressStore.setCardStatus(scope, "good-card", true);
  await progressStore.setGrammarLearned(scope, "good-grammar", true);

  const pulledKinds: string[] = [];
  const pushedPages: string[][] = [];
  const remote: ProgressRemote = {
    push: async (_owner, entries) => {
      pushedPages.push(entries.map((entry) => entry.row.id));
      const bad = entries.find((entry) => entry.row.id === "bad-card");
      if (bad) return { rejectedOpIds: [bad.opId] };
    },
    pull: async (_owner, kind) => {
      pulledKinds.push(kind);
      return [];
    },
  };

  const onComplete = vi.fn();
  const sync = createProgressSync({
    owner: scope.owner,
    store: progressStore,
    remote,
    pageSize: 1,
    onComplete,
  });

  await sync.syncNow();

  expect(pushedPages).toHaveLength(3);
  expect(pushedPages.flat().sort()).toEqual([
    "bad-card",
    "good-card",
    "good-grammar",
  ]);
  expect(await progressStore.listPending(scope.owner, 10)).toEqual([]);
  expect(pulledKinds.length).toBeGreaterThan(0);
  expect(onComplete).toHaveBeenCalledTimes(1);

  const quarantined = (await db.settings.get(outboxRejectedKey(scope.owner)))
    ?.value as Array<{ itemId: string; kind: string }>;
  expect(quarantined).toHaveLength(1);
  expect(quarantined[0]).toMatchObject({
    itemId: "bad-card",
    kind: "card_status",
  });
});

it("keeps items pending in outbox when push throws a transient error", async () => {
  await progressStore.setCardStatus(scope, "card-transient", true);
  const pull = vi.fn<ProgressRemote["pull"]>().mockResolvedValue([]);
  const sync = createProgressSync({
    owner: scope.owner,
    store: progressStore,
    remote: {
      push: async () => {
        throw new Error("503 Service Unavailable");
      },
      pull,
    },
  });

  await expect(sync.syncNow()).rejects.toThrow("503 Service Unavailable");
  expect(await progressStore.listPending(scope.owner, 10)).toHaveLength(1);
  expect(await db.settings.get(outboxRejectedKey(scope.owner))).toBeUndefined();
  expect(pull).not.toHaveBeenCalled();
});

it("pulls srs_cards and continues through srs_reviews, user_mnemonics, notebooks, and notebook_items end-to-end", async () => {
  const ownerId = "10a99891-7c81-46e4-abcd-2b9095c49de1";
  const reviewId = "60000000-0000-4000-8000-000000000001";
  const notebookId = "61000000-0000-4000-8000-000000000001";
  const notebookItemId = "62000000-0000-4000-8000-000000000001";
  const t1 = "2026-11-22T01:00:00.123456+00:00";

  const pulledTables: string[] = [];
  const client = createClient("https://sync.test", "test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        const table = url.pathname.split("/").pop() ?? "";
        pulledTables.push(table);
        if (table === "srs_cards") {
          return Response.json([
            {
              user_id: ownerId,
              level: "n4",
              card_type: "vocab",
              item_id: "item-001",
              state: 2,
              stability: 4.5,
              difficulty: 5.1,
              reps: 2,
              lapses: 0,
              due_at: "2026-12-01T08:00:00.000Z",
              last_review_at: t1,
              client_updated_at: t1,
              server_updated_at: t1,
            },
            {
              user_id: ownerId,
              level: "n4",
              card_type: "kanji",
              item_id: "item-001",
              state: 1,
              stability: 2.0,
              difficulty: 4.8,
              reps: 1,
              lapses: 0,
              due_at: "2026-12-02T08:00:00.000Z",
              last_review_at: t1,
              client_updated_at: t1,
              server_updated_at: t1,
            },
          ]);
        }
        if (table === "srs_reviews") {
          return Response.json([
            {
              id: reviewId,
              user_id: ownerId,
              level: "n4",
              card_type: "vocab",
              item_id: "item-001",
              rating: 3,
              state_before: 0,
              state_after: 2,
              stability_after: 4.5,
              difficulty_after: 5.1,
              duration_ms: 1400,
              client_updated_at: t1,
              server_updated_at: t1,
            },
          ]);
        }
        if (table === "user_mnemonics") {
          return Response.json([
            {
              user_id: ownerId,
              level: "n4",
              kanji_id: "kanji-01",
              mnemonic: "Ghi nhớ nhanh",
              deleted: false,
              client_updated_at: t1,
              server_updated_at: t1,
            },
          ]);
        }
        if (table === "notebooks") {
          return Response.json([
            {
              id: notebookId,
              user_id: ownerId,
              title: "Sổ từ N4",
              description: "Bài 26",
              deleted_at: null,
              client_updated_at: t1,
              server_updated_at: t1,
            },
          ]);
        }
        if (table === "notebook_items") {
          return Response.json([
            {
              id: notebookItemId,
              user_id: ownerId,
              notebook_id: notebookId,
              item_type: "vocab",
              item_ref_id: "item-001",
              front: "届く",
              reading: "とどく",
              han_viet: "GIỚI",
              meaning: "đến nơi",
              note: "",
              payload: {},
              deleted_at: null,
              client_updated_at: t1,
              server_updated_at: t1,
            },
          ]);
        }
        return Response.json([]);
      },
    },
  });

  const onComplete = vi.fn();
  const sync = createProgressSync({
    owner: ownerId,
    store: progressStore,
    remote: createSupabaseProgressRemote(client),
    onComplete,
  });

  await sync.syncNow();

  expect(onComplete).toHaveBeenCalledTimes(1);
  expect(pulledTables).toContain("srs_cards");
  expect(pulledTables).toContain("srs_reviews");
  expect(pulledTables).toContain("user_mnemonics");
  expect(pulledTables).toContain("notebooks");
  expect(pulledTables).toContain("notebook_items");

  expect(await db.srsCards.where("owner").equals(ownerId).count()).toBe(2);
  expect(await db.srsReviews.get(reviewId)).toBeDefined();
  expect(await db.userMnemonics.get([ownerId, "n4", "kanji-01"])).toMatchObject(
    { mnemonic: "Ghi nhớ nhanh" },
  );
  expect(await db.notebooks.get(notebookId)).toMatchObject({
    title: "Sổ từ N4",
  });
  expect(await db.notebookItems.get(notebookItemId)).toMatchObject({
    front: "届く",
  });

  expect(await progressStore.getCursor(ownerId, "srs_cards")).toEqual({
    serverUpdatedAt: t1,
    id: "item-001",
  });
  expect(await progressStore.getCursor(ownerId, "srs_reviews")).toEqual({
    serverUpdatedAt: t1,
    id: reviewId,
  });
  expect(await progressStore.getCursor(ownerId, "user_mnemonics")).toEqual({
    serverUpdatedAt: t1,
    id: "kanji-01",
  });
  expect(await progressStore.getCursor(ownerId, "notebooks")).toEqual({
    serverUpdatedAt: t1,
    id: notebookId,
  });
  expect(await progressStore.getCursor(ownerId, "notebook_items")).toEqual({
    serverUpdatedAt: t1,
    id: notebookItemId,
  });
});

it("bisects a 100-row batch with 1 bad 23514 row, quarantines it with real code, and runs pull()", async () => {
  const ownerId = "10a99891-7c81-46e4-abcd-2b9095c49de1";
  const ownerScope = { owner: ownerId, level: "n4" } as const;
  for (let i = 0; i < 100; i++) {
    await progressStore.setCardStatus(
      ownerScope,
      `card-${String(i).padStart(3, "0")}`,
      true,
    );
  }

  let pushRequests = 0;
  let pullRequests = 0;
  const client = createClient("https://sync.test", "test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const request = new Request(input, init);
        if (request.method === "GET") {
          pullRequests += 1;
          return Response.json([]);
        }
        pushRequests += 1;
        const body = (await request.json()) as Array<{ item_id: string }>;
        if (body.some((row) => row.item_id === "card-042")) {
          return Response.json(
            {
              code: "23514",
              message: "violates check constraint",
              details: null,
              hint: null,
            },
            { status: 400 },
          );
        }
        return Response.json(null);
      },
    },
  });

  const onComplete = vi.fn();
  const sync = createProgressSync({
    owner: ownerId,
    store: progressStore,
    remote: createSupabaseProgressRemote(client),
    onComplete,
  });

  await sync.syncNow();

  expect(pushRequests).toBeLessThanOrEqual(20);
  expect(pullRequests).toBeGreaterThan(0);
  expect(onComplete).toHaveBeenCalledTimes(1);
  expect(await progressStore.listPending(ownerId, 100)).toEqual([]);

  const quarantined = (await db.settings.get(outboxRejectedKey(ownerId)))
    ?.value as Array<{ itemId: string; reason: string }>;
  expect(quarantined).toHaveLength(1);
  expect(quarantined[0]).toMatchObject({
    itemId: "card-042",
    reason: "23514",
  });
});

it("commits partial progress on mid-fallback timeout, runs pull(), and retries remaining ops next cycle", async () => {
  await progressStore.setCardStatus(scope, "card-1", true);
  await progressStore.setCardStatus(scope, "card-2", true);
  await progressStore.setCardStatus(scope, "card-3", true);

  let pushCalls = 0;
  let expectedRejectedId = "";
  let expectedRemainingId = "";
  const pull = vi.fn<ProgressRemote["pull"]>().mockResolvedValue([]);
  const remote: ProgressRemote = {
    push: async (_owner, entries) => {
      pushCalls += 1;
      if (pushCalls === 1) {
        expectedRejectedId = entries[1].row.id;
        expectedRemainingId = entries[2].row.id;
        return {
          acceptedOpIds: [entries[0].opId],
          rejected: [{ opId: entries[1].opId, code: "23502" }],
          rejectedOpIds: [entries[1].opId],
          partial: true,
        };
      }
      return undefined;
    },
    pull,
  };

  const onComplete = vi.fn();
  const sync = createProgressSync({
    owner: scope.owner,
    store: progressStore,
    remote,
    onComplete,
  });

  await sync.syncNow();

  expect(pushCalls).toBe(1);
  expect(pull).toHaveBeenCalled();
  expect(onComplete).not.toHaveBeenCalled();

  const remaining = await progressStore.listPending(scope.owner, 10);
  expect(remaining).toHaveLength(1);
  expect(remaining[0].row.id).toBe(expectedRemainingId);

  const quarantined = (await db.settings.get(outboxRejectedKey(scope.owner)))
    ?.value as Array<{ itemId: string; reason: string }>;
  expect(quarantined).toHaveLength(1);
  expect(quarantined[0]).toMatchObject({
    itemId: expectedRejectedId,
    reason: "23502",
  });

  await sync.syncNow();
  expect(pushCalls).toBe(2);
  expect(await progressStore.listPending(scope.owner, 10)).toEqual([]);
  expect(onComplete).toHaveBeenCalledTimes(1);
});

it("keeps PGRST204 ops pending for retry while quarantining 23502 ops with code 23502", async () => {
  const ownerId = "10a99891-7c81-46e4-abcd-2b9095c49de1";
  const ownerScope = { owner: ownerId, level: "n4" } as const;
  await progressStore.setCardStatus(ownerScope, "card-pgrst", true);

  const pgrstClient = createClient("https://sync.test", "test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async () =>
        Response.json(
          {
            code: "PGRST204",
            message: "schema cache miss",
            details: null,
            hint: null,
          },
          { status: 400 },
        ),
    },
  });
  const syncPgrst = createProgressSync({
    owner: ownerId,
    store: progressStore,
    remote: createSupabaseProgressRemote(pgrstClient),
  });
  await expect(syncPgrst.syncNow()).rejects.toMatchObject({ code: "PGRST204" });
  expect(await progressStore.listPending(ownerId, 10)).toHaveLength(1);
  expect(await db.settings.get(outboxRejectedKey(ownerId))).toBeUndefined();

  const notNullClient = createClient("https://sync.test", "test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const req = new Request(input, init);
        if (req.method === "GET") return Response.json([]);
        return Response.json(
          {
            code: "23502",
            message: "not null violation",
            details: null,
            hint: null,
          },
          { status: 400 },
        );
      },
    },
  });
  const syncNotNull = createProgressSync({
    owner: ownerId,
    store: progressStore,
    remote: createSupabaseProgressRemote(notNullClient),
  });
  await syncNotNull.syncNow();
  expect(await progressStore.listPending(ownerId, 10)).toEqual([]);
  const quarantined = (await db.settings.get(outboxRejectedKey(ownerId)))
    ?.value as Array<{ itemId: string; reason: string }>;
  expect(quarantined).toHaveLength(1);
  expect(quarantined[0]).toMatchObject({
    itemId: "card-pgrst",
    reason: "23502",
  });
});

it("drains a 100-row batch with a head-of-batch 23514 row under slow 1450ms/POST latency without stalling pull()", async () => {
  const ownerId = "10a99891-7c81-46e4-abcd-2b9095c49de1";
  const ownerScope = { owner: ownerId, level: "n4" } as const;
  for (let index = 0; index < 100; index += 1) {
    await progressStore.setCardStatus(
      ownerScope,
      `card-${String(index).padStart(3, "0")}`,
      true,
    );
  }

  let postsThisTurn = 0;
  let totalGets = 0;
  const acceptedIds = new Set<string>();
  const client = createClient("https://sync.test", "test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const req = new Request(input, init);
        if (req.method === "GET") {
          totalGets += 1;
          return Response.json([]);
        }
        postsThisTurn += 1;
        // At 1,450ms/POST against the 10s batch deadline, the 7th POST hits timeout.
        if (postsThisTurn >= 7) {
          throw new DOMException("The operation timed out.", "TimeoutError");
        }
        const body = (await req.json()) as Array<{ item_id: string }>;
        if (body.some((row) => row.item_id === "card-000")) {
          return Response.json(
            {
              code: "23514",
              message: "head row check violation",
              details: null,
              hint: null,
            },
            { status: 400 },
          );
        }
        for (const row of body) acceptedIds.add(row.item_id);
        return Response.json(null);
      },
    },
  });

  const onComplete = vi.fn();
  const sync = createProgressSync({
    owner: ownerId,
    store: progressStore,
    remote: createSupabaseProgressRemote(client),
    onComplete,
  });

  // Turn 1: BFS accepts healthy right halves ([50..100) + [25..50) = 75 rows) before timeout and still runs pull().
  postsThisTurn = 0;
  await sync.syncNow();
  expect(totalGets).toBe(PROGRESS_KINDS.length);
  expect(onComplete).not.toHaveBeenCalled();
  const pendingAfterTurn1 = await progressStore.listPending(ownerId, 100);
  expect(pendingAfterTurn1.length).toBeLessThan(100);
  expect(pendingAfterTurn1.length).toBe(25);

  // Subsequent turns shrink the remaining subset until 99 valid rows are accepted and card-000 is quarantined.
  for (let turn = 2; turn <= 5; turn += 1) {
    if ((await progressStore.listPending(ownerId, 100)).length === 0) break;
    postsThisTurn = 0;
    await sync.syncNow();
  }

  expect(await progressStore.listPending(ownerId, 100)).toEqual([]);
  expect(acceptedIds.size).toBe(99);
  expect(acceptedIds.has("card-000")).toBe(false);
  expect(onComplete).toHaveBeenCalledTimes(1);

  const quarantined = (await db.settings.get(outboxRejectedKey(ownerId)))
    ?.value as Array<{ itemId: string; reason: string }>;
  expect(quarantined).toHaveLength(1);
  expect(quarantined[0]).toMatchObject({
    itemId: "card-000",
    reason: "23514",
  });
});

class FakeDocument extends EventTarget {
  visibilityState: "visible" | "hidden";
  constructor(initialState: "visible" | "hidden" = "visible") {
    super();
    this.visibilityState = initialState;
  }
  setVisibility(next: "visible" | "hidden") {
    this.visibilityState = next;
    this.dispatchEvent(new Event("visibilitychange"));
  }
}

function createFakeDocument(initialState: "visible" | "hidden" = "visible") {
  return new FakeDocument(initialState);
}

it("makes 0 push/pull calls while hidden for 180s and triggers syncNow immediately on hidden -> visible", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const doc = createFakeDocument("hidden");
  vi.stubGlobal("document", doc);

  const pulled = Promise.withResolvers<void>();
  const push = vi.fn<ProgressRemote["push"]>().mockResolvedValue(undefined);
  const pull = vi.fn<ProgressRemote["pull"]>(async () => {
    pulled.resolve();
    return [];
  });
  await progressStore.setCardStatus(scope, "card-hidden", true);

  const sync = createProgressSync({
    owner: scope.owner,
    store: progressStore,
    remote: { push, pull },
  });
  sync.start();
  try {
    await vi.advanceTimersByTimeAsync(180_000);
    expect(push).not.toHaveBeenCalled();
    expect(pull).not.toHaveBeenCalled();

    doc.setVisibility("visible");
    await pulled.promise;
    await sync.syncNow();
    expect(push).toHaveBeenCalledTimes(1);
    expect(pull).toHaveBeenCalled();
  } finally {
    await sync.stop();
  }
});

it("coalesces 5 rapid notifyLocalMutation() calls into 1 sync and runs immediate follow-up when called mid-pull", async () => {
  vi.useFakeTimers({
    toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"],
  });
  const doc = createFakeDocument("visible");
  vi.stubGlobal("document", doc);

  const pushedIds: string[][] = [];
  const firstPullEntered = Promise.withResolvers<void>();
  const releaseFirstPull = Promise.withResolvers<void>();
  const secondPushDone = Promise.withResolvers<void>();
  let pullCycle = 0;

  const push = vi.fn<ProgressRemote["push"]>(async (_owner, entries) => {
    pushedIds.push(entries.map((entry) => entry.row.id));
    if (pushedIds.length === 2) secondPushDone.resolve();
  });
  const pull = vi.fn<ProgressRemote["pull"]>(async (_owner, kind) => {
    if (pullCycle === 0 && kind === PROGRESS_KINDS[0]) {
      pullCycle = 1;
      firstPullEntered.resolve();
      await releaseFirstPull.promise;
    }
    return [];
  });

  const sync = createProgressSync({
    owner: scope.owner,
    store: progressStore,
    remote: { push, pull },
    mutationDebounceMs: 400,
  });
  sync.start();
  try {
    // Wait for initial start() sync to enter pull
    await firstPullEntered.promise;
    releaseFirstPull.resolve();
    await sync.syncNow();
    expect(push).not.toHaveBeenCalled();

    // Part 1: 5 rapid notifyLocalMutation() calls coalesce into 1 sync after debounce
    await progressStore.setCardStatus(scope, "card-burst", true);
    for (let i = 0; i < 5; i += 1) {
      sync.notifyLocalMutation();
    }
    await vi.advanceTimersByTimeAsync(399);
    expect(push).not.toHaveBeenCalled();

    // Pause pull on the coalesced sync so we can trigger notifyLocalMutation() mid-pull
    const midPullEntered = Promise.withResolvers<void>();
    const releaseMidPull = Promise.withResolvers<void>();
    let pausedOnce = false;
    pull.mockImplementation(async (_owner, kind) => {
      if (!pausedOnce && kind === PROGRESS_KINDS[0]) {
        pausedOnce = true;
        midPullEntered.resolve();
        await releaseMidPull.promise;
      }
      return [];
    });

    await vi.advanceTimersByTimeAsync(1);
    await midPullEntered.promise;
    expect(push).toHaveBeenCalledTimes(1);
    expect(pushedIds[0]).toEqual(["card-burst"]);

    // Part 2: local mutation arrives mid-pull (after push already finished)
    await progressStore.setCardStatus(scope, "card-mid-pull", true);
    sync.notifyLocalMutation();

    // Release pull -> follow-up sync must run immediately without advancing 60s
    releaseMidPull.resolve();
    await secondPushDone.promise;
    await sync.syncNow();
    expect(push).toHaveBeenCalledTimes(2);
    expect(pushedIds[1]).toEqual(["card-mid-pull"]);
  } finally {
    await sync.stop();
  }
});

it("caps pull concurrency at 3 and preserves sequential pagination per kind", async () => {
  let active = 0;
  let maxActive = 0;
  const grammarCursors: Array<string | null> = [];
  let grammarInFlight = false;
  let grammarOverlap = false;

  const remote: ProgressRemote = {
    push: async () => {},
    pull: async (owner, kind, after) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      try {
        if (kind === "grammar_learned") {
          if (grammarInFlight) grammarOverlap = true;
          grammarInFlight = true;
          grammarCursors.push(after?.id ?? null);
        }
        await new Promise((resolve) => setTimeout(resolve, 15));
        if (kind !== "grammar_learned") return [];
        const ids = ["g1", "g2", "g3"];
        const nextIndex = after ? ids.indexOf(after.id) + 1 : 0;
        const id = ids[nextIndex];
        if (!id) return [];
        return [
          {
            cursor: { id, serverUpdatedAt: newer },
            row: {
              ...scope,
              owner,
              kind,
              id,
              learned: true,
              updatedAt: older,
            },
          },
        ];
      } finally {
        if (kind === "grammar_learned") grammarInFlight = false;
        active -= 1;
      }
    },
  };

  const sync = createProgressSync({
    owner: scope.owner,
    store: progressStore,
    remote,
    pageSize: 1,
    pullConcurrency: 3,
  });

  await sync.syncNow();

  expect(maxActive).toBe(3);
  expect(grammarOverlap).toBe(false);
  expect(grammarCursors).toEqual([null, "g1", "g2", "g3"]);
  expect(
    (await progressStore.getSummary(scope)).learnedGrammarIds.sort(),
  ).toEqual(["g1", "g2", "g3"]);
});

it("still invokes onChange() when a page was already committed before hidden aborts a later page", async () => {
  const doc = createFakeDocument("visible");
  vi.stubGlobal("document", doc);

  const onChange = vi.fn();
  const secondPageEntered = Promise.withResolvers<void>();
  let grammarCalls = 0;

  const remote: ProgressRemote = {
    push: async () => {},
    pull: async (owner, kind, _after, _limit, signal) => {
      if (kind !== "grammar_learned") return [];
      grammarCalls += 1;
      if (grammarCalls === 1) {
        return [
          {
            cursor: { id: "g1", serverUpdatedAt: newer },
            row: {
              ...scope,
              owner,
              kind,
              id: "g1",
              learned: true,
              updatedAt: older,
            },
          },
        ];
      }
      secondPageEntered.resolve();
      return await new Promise((_resolve, reject) => {
        if (signal.aborted) {
          reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
          return;
        }
        signal.addEventListener(
          "abort",
          () =>
            reject(signal.reason ?? new DOMException("Aborted", "AbortError")),
          { once: true },
        );
      });
    },
  };

  const sync = createProgressSync({
    owner: scope.owner,
    store: progressStore,
    remote,
    pageSize: 1,
    pullConcurrency: 1,
    onChange,
  });

  sync.start();
  try {
    await secondPageEntered.promise;
    doc.setVisibility("hidden");
    // Wait for aborted pull to settle
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await progressStore.getSummary(scope)).learnedGrammarIds).toEqual([
      "g1",
    ]);
    expect(onChange).toHaveBeenCalledTimes(1);
  } finally {
    await sync.stop();
  }
});

it("runs one follow-up push when notifyLocalMutation fires during a pull that fails, without looping on persistent errors", async () => {
  const doc = createFakeDocument("visible");
  vi.stubGlobal("document", doc);

  const pushedIds: string[][] = [];
  const firstPullEntered = Promise.withResolvers<void>();
  const releaseFirstPull = Promise.withResolvers<void>();
  const secondPushDone = Promise.withResolvers<void>();
  let pullAttempts = 0;

  const push = vi.fn<ProgressRemote["push"]>(async (_owner, entries) => {
    pushedIds.push(entries.map((entry) => entry.row.id));
    if (pushedIds.length === 2) secondPushDone.resolve();
  });
  const pull = vi.fn<ProgressRemote["pull"]>(async () => {
    pullAttempts += 1;
    if (pullAttempts === 1) {
      firstPullEntered.resolve();
      await releaseFirstPull.promise;
    }
    throw new Error("persistent pull error");
  });

  await progressStore.setCardStatus(scope, "card-before-fail", true);

  const onError = vi.fn();
  const sync = createProgressSync({
    owner: scope.owner,
    store: progressStore,
    remote: { push, pull },
    onError,
    pullConcurrency: 1,
  });

  const firstRun = sync.syncNow();
  const firstRejection = expect(firstRun).rejects.toThrow(
    "persistent pull error",
  );
  await firstPullEntered.promise;
  expect(pushedIds).toEqual([["card-before-fail"]]);

  // Local mutation arrives mid-pull before pull rejects
  await progressStore.setCardStatus(scope, "card-mid-failed-pull", true);
  sync.notifyLocalMutation();

  releaseFirstPull.resolve();
  await firstRejection;
  await secondPushDone.promise;

  // Give microtasks time to settle to verify no infinite retry loop occurs
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(pushedIds).toEqual([["card-before-fail"], ["card-mid-failed-pull"]]);
  expect(pullAttempts).toBe(2);
  expect(await progressStore.listPending(scope.owner, 10)).toEqual([]);
  await sync.stop();
});
