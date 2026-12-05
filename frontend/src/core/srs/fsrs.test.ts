import { describe, expect, it } from "vitest";
import { createEmptyCard, previewIntervals, scheduleCard } from "./fsrs";
import { validateSrsCard } from "./validate";

describe("FSRS-5 scheduler", () => {
  it("schedules increasing intervals across ratings 1..4 for a new card and formats Vietnamese labels", () => {
    const now = "2026-11-27T08:00:00.000Z";
    const card = createEmptyCard("u1", "n4", "vocab", "vocab-001", now);
    const preview = previewIntervals(card, now);

    expect(preview[1].intervalDays).toBeLessThan(preview[2].intervalDays);
    expect(preview[2].intervalDays).toBeLessThanOrEqual(
      preview[3].intervalDays,
    );
    expect(preview[3].intervalDays).toBeLessThanOrEqual(
      preview[4].intervalDays,
    );
    expect(preview[1].labelVi).toMatch(/phút|giờ|ngày/);
    expect(preview[3].labelVi).toMatch(/ngày|tháng|năm/);
  });

  it("handles negative elapsed time from backward clock skew without NaN or out-of-bounds values (Review Focus #3)", () => {
    const card = {
      ...createEmptyCard(
        "u1",
        "n4",
        "vocab",
        "vocab-001",
        "2026-11-27T10:00:00.000Z",
      ),
      state: 2 as const,
      stability: 12,
      difficulty: 5,
      reps: 3,
      lapses: 0,
      lastReviewAt: "2026-11-27T10:00:00.000Z",
      dueAt: "2026-12-09T10:00:00.000Z",
    };
    const { card: next } = scheduleCard(card, 3, "2026-11-27T09:00:00.000Z");

    expect(Number.isFinite(next.stability)).toBe(true);
    expect(next.stability).toBeGreaterThanOrEqual(0);
    expect(next.stability).toBeLessThanOrEqual(100_000);
    expect(next.difficulty).toBeGreaterThanOrEqual(0);
    expect(next.difficulty).toBeLessThanOrEqual(10);
    expect(next.reps).toBe(4);
    expect(next.lapses).toBe(0);
    expect(() => validateSrsCard(next)).not.toThrow();
  });

  it("transitions Review card to Relearning on Again (rating=1) and increments lapses", () => {
    const card = {
      ...createEmptyCard(
        "u1",
        "n4",
        "vocab",
        "vocab-002",
        "2026-11-01T08:00:00.000Z",
      ),
      state: 2 as const,
      stability: 15,
      difficulty: 5.5,
      reps: 4,
      lapses: 0,
      lastReviewAt: "2026-11-01T08:00:00.000Z",
      dueAt: "2026-11-16T08:00:00.000Z",
    };
    const { card: next, intervalDays } = scheduleCard(
      card,
      1,
      "2026-11-20T08:00:00.000Z",
    );

    expect(next.state).toBe(3);
    expect(next.lapses).toBe(1);
    expect(next.reps).toBe(5);
    expect(intervalDays).toBeLessThan(1);
    expect(() => validateSrsCard(next)).not.toThrow();
  });

  it("clamps extreme stability, difficulty, reps and lapses to Postgres CHECK bounds", () => {
    const extreme = {
      ...createEmptyCard(
        "u1",
        "n4",
        "vocab",
        "vocab-003",
        "2026-11-01T08:00:00.000Z",
      ),
      state: 2 as const,
      stability: 99_999,
      difficulty: 10,
      reps: 100_000,
      lapses: 100_000,
      lastReviewAt: "2020-01-01T00:00:00.000Z",
      dueAt: "2026-11-01T08:00:00.000Z",
    };
    const { card: next } = scheduleCard(extreme, 4, "2026-11-27T08:00:00.000Z");

    expect(next.stability).toBeLessThanOrEqual(100_000);
    expect(next.difficulty).toBeGreaterThanOrEqual(1);
    expect(next.difficulty).toBeLessThanOrEqual(10);
    expect(next.reps).toBeLessThanOrEqual(100_000);
    expect(next.lapses).toBeLessThanOrEqual(100_000);
    expect(() => validateSrsCard(next)).not.toThrow();
  });
});
