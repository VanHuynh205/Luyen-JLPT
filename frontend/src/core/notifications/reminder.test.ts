import { describe, expect, it } from "vitest";
import { DAILY_REMINDER_ID, buildReminderPayload } from "./reminder";

describe("buildReminderPayload (SEC-E8-03)", () => {
  it("builds privacy-safe generic reminder text with due count and schedules next occurrence", () => {
    const now = new Date(2026, 10, 27, 21, 0, 0); // 21:00 -> past 20:00 today -> tomorrow 20:00
    const payload = buildReminderPayload(
      15,
      "n4",
      { enabled: true, hour: 20, minute: 0 },
      now,
    );

    expect(payload.id).toBe(DAILY_REMINDER_ID);
    expect(payload.title).toBe("Đến giờ ôn JLPT N4");
    expect(payload.body).toBe("Bạn có 15 thẻ đến hạn ôn hôm nay.");
    expect(payload.at.getDate()).toBe(28);
    expect(payload.at.getHours()).toBe(20);
    expect(payload.at.getMinutes()).toBe(0);
    // SEC-E8-03: no email/PII characters
    expect(payload.title).not.toContain("@");
    expect(payload.body).not.toContain("@");
  });

  it("schedules today when target time is still ahead and uses generic copy when dueCount is 0", () => {
    const now = new Date(2026, 10, 27, 18, 30, 0);
    const payload = buildReminderPayload(
      0,
      "n4",
      { enabled: true, hour: 20, minute: 15 },
      now,
    );

    expect(payload.at.getDate()).toBe(27);
    expect(payload.at.getHours()).toBe(20);
    expect(payload.at.getMinutes()).toBe(15);
    expect(payload.body).toBe("Dành 10 phút ôn tập hôm nay để giữ nhịp học.");
  });
});
