import { LEVELS } from "../content/types";
import {
  SRS_CARD_TYPES,
  type SrsCardRecord,
  type SrsReviewRecord,
} from "./types";

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ISO_TIMESTAMP =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(?:Z|[+-]\d{2}:\d{2})$/;

function assertTimestamp(value: unknown, label: string): void {
  if (typeof value !== "string" || !ISO_TIMESTAMP.test(value)) {
    throw new Error(`Invalid SRS ${label} timestamp`);
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid SRS ${label} timestamp`);
  }
}

function assertItemId(value: unknown): void {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    [...value].length > 128 ||
    value.includes("\0")
  ) {
    throw new Error("Invalid SRS itemId");
  }
}

function assertState(value: unknown, label: string): void {
  if (value !== 0 && value !== 1 && value !== 2 && value !== 3) {
    throw new Error(`Invalid SRS ${label}`);
  }
}

function assertStability(value: unknown): void {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > 100_000
  ) {
    throw new Error("Invalid SRS stability");
  }
}

function assertDifficulty(value: unknown): void {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > 10
  ) {
    throw new Error("Invalid SRS difficulty");
  }
}

export function validateSrsCard(card: SrsCardRecord): void {
  if (
    typeof card.owner !== "string" ||
    !card.owner ||
    !LEVELS.includes(card.level) ||
    !SRS_CARD_TYPES.includes(card.cardType)
  ) {
    throw new Error("Invalid SRS card scope");
  }
  assertItemId(card.itemId);
  assertState(card.state, "state");
  assertStability(card.stability);
  assertDifficulty(card.difficulty);
  if (
    !Number.isInteger(card.reps) ||
    card.reps < 0 ||
    card.reps > 100_000 ||
    !Number.isInteger(card.lapses) ||
    card.lapses < 0 ||
    card.lapses > 100_000
  ) {
    throw new Error("Invalid SRS card counters");
  }
  assertTimestamp(card.dueAt, "dueAt");
  if (card.lastReviewAt !== null) {
    assertTimestamp(card.lastReviewAt, "lastReviewAt");
  }
  assertTimestamp(card.updatedAt, "updatedAt");
}

export function validateSrsReview(review: SrsReviewRecord): void {
  if (typeof review.id !== "string" || !UUID_V4.test(review.id)) {
    throw new Error("Invalid SRS review id");
  }
  if (
    typeof review.owner !== "string" ||
    !review.owner ||
    !LEVELS.includes(review.level) ||
    !SRS_CARD_TYPES.includes(review.cardType)
  ) {
    throw new Error("Invalid SRS review scope");
  }
  assertItemId(review.itemId);
  if (
    review.rating !== 1 &&
    review.rating !== 2 &&
    review.rating !== 3 &&
    review.rating !== 4
  ) {
    throw new Error("Invalid SRS review rating");
  }
  assertState(review.stateBefore, "stateBefore");
  assertState(review.stateAfter, "stateAfter");
  assertStability(review.stabilityAfter);
  assertDifficulty(review.difficultyAfter);
  if (
    !Number.isInteger(review.durationMs) ||
    review.durationMs < 0 ||
    review.durationMs > 3_600_000
  ) {
    throw new Error("Invalid SRS review durationMs");
  }
  assertTimestamp(review.reviewedAt, "reviewedAt");
}
