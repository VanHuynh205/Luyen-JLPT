import type { Level } from "../../core/content/types";
import {
  GUEST_OWNER,
  type ProgressRow,
  type ProgressScope,
  timestampKey,
} from "../../core/progress";
import { createEmptyCard, scheduleCard } from "../../core/srs/fsrs";
import { seedCardFromLegacyStatus } from "../../core/srs/migration";
import type {
  SrsCardRecord,
  SrsCardType,
  SrsRating,
  SrsReviewRecord,
} from "../../core/srs/types";
import { validateSrsCard, validateSrsReview } from "../../core/srs/validate";
import { db } from "./db";
import { isOwnerRetired } from "./retirement";

function newUuidV4(): string {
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

export function srsMigratedKey(owner: string, level: Level): string {
  return `srsMigrated:${owner}:${level}`;
}

export function toSrsCardProgressRow(
  card: SrsCardRecord,
): Extract<ProgressRow, { kind: "srs_cards" }> {
  return {
    owner: card.owner,
    level: card.level,
    kind: "srs_cards",
    id: `${card.cardType}:${card.itemId}`,
    cardType: card.cardType,
    itemId: card.itemId,
    state: card.state,
    stability: card.stability,
    difficulty: card.difficulty,
    reps: card.reps,
    lapses: card.lapses,
    dueAt: card.dueAt,
    lastReviewAt: card.lastReviewAt,
    updatedAt: card.updatedAt,
  };
}

export function fromSrsCardProgressRow(
  row: Extract<ProgressRow, { kind: "srs_cards" }>,
): SrsCardRecord {
  return {
    owner: row.owner,
    level: row.level,
    cardType: row.cardType,
    itemId: row.itemId,
    state: row.state,
    stability: row.stability,
    difficulty: row.difficulty,
    reps: row.reps,
    lapses: row.lapses,
    dueAt: row.dueAt,
    lastReviewAt: row.lastReviewAt,
    updatedAt: row.updatedAt,
  };
}

export function toSrsReviewProgressRow(
  review: SrsReviewRecord,
): Extract<ProgressRow, { kind: "srs_reviews" }> {
  return {
    owner: review.owner,
    level: review.level,
    kind: "srs_reviews",
    id: review.id,
    cardType: review.cardType,
    itemId: review.itemId,
    rating: review.rating,
    stateBefore: review.stateBefore,
    stateAfter: review.stateAfter,
    stabilityAfter: review.stabilityAfter,
    difficultyAfter: review.difficultyAfter,
    durationMs: review.durationMs,
    updatedAt: review.reviewedAt,
  };
}

export function fromSrsReviewProgressRow(
  row: Extract<ProgressRow, { kind: "srs_reviews" }>,
): SrsReviewRecord {
  return {
    id: row.id,
    owner: row.owner,
    level: row.level,
    cardType: row.cardType,
    itemId: row.itemId,
    rating: row.rating,
    stateBefore: row.stateBefore,
    stateAfter: row.stateAfter,
    stabilityAfter: row.stabilityAfter,
    difficultyAfter: row.difficultyAfter,
    durationMs: row.durationMs,
    reviewedAt: row.updatedAt,
  };
}

export const srsStore = {
  async ensureCard(
    scope: ProgressScope,
    input: {
      cardType: SrsCardType;
      itemId: string;
      nowIso?: string;
    },
  ): Promise<SrsCardRecord> {
    const rawNow = input.nowIso ?? new Date().toISOString();
    return db.transaction(
      "rw",
      [db.srsCards, db.progressOutbox, db.settings],
      async () => {
        if (await isOwnerRetired(scope.owner)) {
          throw new Error("Owner is retired");
        }
        const existing = await db.srsCards.get([
          scope.owner,
          scope.level,
          input.cardType,
          input.itemId,
        ]);
        if (existing) return existing;

        const card = createEmptyCard(
          scope.owner,
          scope.level,
          input.cardType,
          input.itemId,
          rawNow,
        );
        validateSrsCard(card);
        await db.srsCards.put(card);
        if (scope.owner !== GUEST_OWNER) {
          await db.progressOutbox.add({
            opId: newUuidV4(),
            owner: scope.owner,
            row: toSrsCardProgressRow(card),
          });
        }
        return card;
      },
    );
  },

  async reviewCard(
    scope: ProgressScope,
    input: {
      cardType: SrsCardType;
      itemId: string;
      rating: SrsRating;
      durationMs: number;
      nowIso?: string;
    },
  ): Promise<{ card: SrsCardRecord; review: SrsReviewRecord }> {
    const rawNow = input.nowIso ?? new Date().toISOString();
    const safeDurationMs = Math.min(
      3_600_000,
      Math.max(0, Math.round(input.durationMs)),
    );

    return db.transaction(
      "rw",
      [db.srsCards, db.srsReviews, db.progress, db.progressOutbox, db.settings],
      async () => {
        if (await isOwnerRetired(scope.owner)) {
          throw new Error("Owner is retired");
        }

        const existing = await db.srsCards.get([
          scope.owner,
          scope.level,
          input.cardType,
          input.itemId,
        ]);
        const current =
          existing ??
          createEmptyCard(
            scope.owner,
            scope.level,
            input.cardType,
            input.itemId,
            rawNow,
          );
        const { card: scheduled } = scheduleCard(current, input.rating, rawNow);

        // Keep updatedAt strictly monotonic for LWW sync when reviewing rapidly.
        if (
          existing &&
          timestampKey(scheduled.updatedAt) <= timestampKey(existing.updatedAt)
        ) {
          scheduled.updatedAt = new Date(
            Date.parse(existing.updatedAt) + 1,
          ).toISOString();
        }
        validateSrsCard(scheduled);

        const review: SrsReviewRecord = {
          id: newUuidV4(),
          owner: scope.owner,
          level: scope.level,
          cardType: input.cardType,
          itemId: input.itemId,
          rating: input.rating,
          stateBefore: current.state,
          stateAfter: scheduled.state,
          stabilityAfter: scheduled.stability,
          difficultyAfter: scheduled.difficulty,
          durationMs: safeDurationMs,
          reviewedAt: scheduled.updatedAt,
        };
        validateSrsReview(review);

        await db.srsCards.put(scheduled);
        await db.srsReviews.put(review);

        if (scope.owner !== GUEST_OWNER) {
          await db.progressOutbox.add({
            opId: newUuidV4(),
            owner: scope.owner,
            row: toSrsCardProgressRow(scheduled),
          });
          await db.progressOutbox.add({
            opId: newUuidV4(),
            owner: scope.owner,
            row: toSrsReviewProgressRow(review),
          });
        }

        // Mirror rating >= 3 into legacy card_status so v1 progress counters stay in sync.
        if (input.cardType === "vocab") {
          const prevStatus = await db.progress.get([
            scope.owner,
            scope.level,
            "card_status",
            input.itemId,
          ]);
          let statusUpdatedAt = scheduled.updatedAt;
          if (
            prevStatus &&
            timestampKey(statusUpdatedAt) <= timestampKey(prevStatus.updatedAt)
          ) {
            statusUpdatedAt = new Date(
              Date.parse(prevStatus.updatedAt) + 1,
            ).toISOString();
          }
          const mirrored: ProgressRow = {
            owner: scope.owner,
            level: scope.level,
            kind: "card_status",
            id: input.itemId,
            known: input.rating >= 3,
            updatedAt: statusUpdatedAt,
          };
          await db.progress.put(mirrored);
          if (scope.owner !== GUEST_OWNER) {
            await db.progressOutbox.add({
              opId: newUuidV4(),
              owner: scope.owner,
              row: mirrored,
            });
          }
        }

        return { card: scheduled, review };
      },
    );
  },

  async ensureSoftMigrated(scope: ProgressScope): Promise<number> {
    const flagKey = srsMigratedKey(scope.owner, scope.level);
    return db.transaction(
      "rw",
      [db.progress, db.srsCards, db.settings],
      async () => {
        if (await isOwnerRetired(scope.owner)) return 0;
        const already = await db.settings.get(flagKey);
        if (already?.value === true) return 0;

        const legacyRows = await db.progress
          .where("[owner+level]")
          .equals([scope.owner, scope.level])
          .and((row) => row.kind === "card_status")
          .toArray();

        let migrated = 0;
        for (const row of legacyRows) {
          if (row.kind !== "card_status") continue;
          const existing = await db.srsCards.get([
            scope.owner,
            scope.level,
            "vocab",
            row.id,
          ]);
          if (existing) continue;
          const seeded = seedCardFromLegacyStatus({
            owner: scope.owner,
            level: scope.level,
            id: row.id,
            known: row.known,
            updatedAt: row.updatedAt,
          });
          validateSrsCard(seeded);
          await db.srsCards.put(seeded);
          migrated += 1;
        }

        await db.settings.put({ key: flagKey, value: true });
        return migrated;
      },
    );
  },

  async listCards(
    scope: ProgressScope,
    cardType?: SrsCardType,
  ): Promise<SrsCardRecord[]> {
    const rows = await db.srsCards
      .where("[owner+level]")
      .equals([scope.owner, scope.level])
      .toArray();
    return cardType ? rows.filter((row) => row.cardType === cardType) : rows;
  },

  async listDueCards(
    scope: ProgressScope,
    nowIso: string,
    cardType?: SrsCardType,
  ): Promise<SrsCardRecord[]> {
    const rows = await db.srsCards
      .where("[owner+level+dueAt]")
      .between(
        [scope.owner, scope.level, ""],
        [scope.owner, scope.level, nowIso],
        true,
        true,
      )
      .toArray();
    const filtered = cardType
      ? rows.filter((row) => row.cardType === cardType)
      : rows;
    filtered.sort((left, right) => left.dueAt.localeCompare(right.dueAt));
    return filtered;
  },

  async listReviews(
    scope: ProgressScope,
    sinceIso?: string,
  ): Promise<SrsReviewRecord[]> {
    if (sinceIso) {
      return db.srsReviews
        .where("[owner+level+reviewedAt]")
        .between(
          [scope.owner, scope.level, sinceIso],
          [scope.owner, scope.level, "\uffff"],
          true,
          true,
        )
        .toArray();
    }
    return db.srsReviews
      .where("[owner+level+reviewedAt]")
      .between(
        [scope.owner, scope.level, ""],
        [scope.owner, scope.level, "\uffff"],
        true,
        true,
      )
      .toArray();
  },
};
