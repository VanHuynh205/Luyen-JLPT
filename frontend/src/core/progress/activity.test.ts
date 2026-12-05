import { describe, expect, it } from "vitest";
import { computeStudyActivity, toLocalDateKey } from "./activity";

describe("study activity, streak and 12-week heatmap", () => {
  it("computes consecutive days across midnight in local timezone UTC+7 (Review Focus #1)", () => {
    // 2026-11-26 23:55 UTC+7 = 2026-11-26T16:55:00Z
    // 2026-11-27 00:05 UTC+7 = 2026-11-26T17:05:00Z (same UTC day, different local day!)
    expect(toLocalDateKey("2026-11-26T16:55:00.000Z", -420)).toBe("2026-11-26");
    expect(toLocalDateKey("2026-11-26T17:05:00.000Z", -420)).toBe("2026-11-27");

    const summary = computeStudyActivity(
      [
        { occurredAtIso: "2026-11-26T16:55:00.000Z", weight: 1 },
        { occurredAtIso: "2026-11-26T17:05:00.000Z", weight: 1 },
      ],
      new Date("2026-11-27T02:00:00.000Z"),
      20,
      -420,
    );
    expect(summary.currentStreak).toBe(2);
    expect(summary.longestStreak).toBe(2);
    expect(summary.todayCount).toBe(1);
    expect(summary.totalEvents).toBe(2);
    expect(summary.heatmap).toHaveLength(84);
    expect(summary.heatmap[83].dateKey).toBe("2026-11-27");
    expect(summary.heatmap[83].count).toBe(1);
    expect(summary.heatmap[82].dateKey).toBe("2026-11-26");
    expect(summary.heatmap[82].count).toBe(1);
  });

  it("does not break active streak if user studied yesterday and not yet today", () => {
    const summary = computeStudyActivity(
      [{ occurredAtIso: "2026-11-26T10:00:00.000Z", weight: 5 }],
      new Date("2026-11-27T08:00:00.000Z"),
      20,
      0,
    );
    expect(summary.currentStreak).toBe(1);
    expect(summary.longestStreak).toBe(1);
    expect(summary.todayCount).toBe(0);
  });

  it("resets currentStreak to 0 when last study day was 2+ days ago while preserving longestStreak", () => {
    const summary = computeStudyActivity(
      [
        { occurredAtIso: "2026-11-20T08:00:00.000Z", weight: 5 },
        { occurredAtIso: "2026-11-21T08:00:00.000Z", weight: 10 },
        { occurredAtIso: "2026-11-22T08:00:00.000Z", weight: 20 },
      ],
      new Date("2026-11-27T08:00:00.000Z"),
      20,
      0,
    );
    expect(summary.currentStreak).toBe(0);
    expect(summary.longestStreak).toBe(3);
    expect(summary.todayCount).toBe(0);
    const cell22 = summary.heatmap.find((c) => c.dateKey === "2026-11-22");
    expect(cell22?.level).toBe(4);
  });
});
