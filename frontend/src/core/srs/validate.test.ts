import { describe, expect, it } from "vitest";
import { createEmptyCard } from "./fsrs";
import type { SrsReviewRecord } from "./types";
import { validateSrsCard, validateSrsReview } from "./validate";

describe("SRS validators (SEC-E8-01)", () => {
  it("accepts valid card and review records", () => {
    const card = createEmptyCard(
      "u1",
      "n4",
      "vocab",
      "vocab-001",
      "2026-11-27T08:00:00.000Z",
    );
    expect(() => validateSrsCard(card)).not.toThrow();

    const review: SrsReviewRecord = {
      id: "30000000-0000-4000-8000-000000000001",
      owner: "u1",
      level: "n4",
      cardType: "vocab",
      itemId: "vocab-001",
      rating: 3,
      stateBefore: 0,
      stateAfter: 2,
      stabilityAfter: 3.1,
      difficultyAfter: 5.2,
      durationMs: 1200,
      reviewedAt: "2026-11-27T08:00:00.000Z",
    };
    expect(() => validateSrsReview(review)).not.toThrow();
  });

  it("rejects out-of-bounds stability, NaN, null byte in itemId, and invalid rating or UUID", () => {
    const base = createEmptyCard(
      "u1",
      "n4",
      "vocab",
      "vocab-001",
      "2026-11-27T08:00:00.000Z",
    );
    expect(() => validateSrsCard({ ...base, stability: -1 })).toThrow();
    expect(() => validateSrsCard({ ...base, stability: Number.NaN })).toThrow();
    expect(() =>
      validateSrsCard({ ...base, stability: Number.POSITIVE_INFINITY }),
    ).toThrow();
    expect(() => validateSrsCard({ ...base, difficulty: 10.1 })).toThrow();
    expect(() => validateSrsCard({ ...base, itemId: "bad\0id" })).toThrow();
    expect(() =>
      validateSrsCard({ ...base, itemId: "a".repeat(129) }),
    ).toThrow();

    const review: SrsReviewRecord = {
      id: "not-a-uuid",
      owner: "u1",
      level: "n4",
      cardType: "vocab",
      itemId: "vocab-001",
      rating: 3,
      stateBefore: 0,
      stateAfter: 2,
      stabilityAfter: 3.1,
      difficultyAfter: 5.2,
      durationMs: 1200,
      reviewedAt: "2026-11-27T08:00:00.000Z",
    };
    expect(() => validateSrsReview(review)).toThrow();
    expect(() =>
      validateSrsReview({
        ...review,
        id: "30000000-0000-4000-8000-000000000001",
        rating: 5 as never,
      }),
    ).toThrow();
    expect(() =>
      validateSrsReview({
        ...review,
        id: "30000000-0000-4000-8000-000000000001",
        durationMs: 3_600_001,
      }),
    ).toThrow();
  });
});
