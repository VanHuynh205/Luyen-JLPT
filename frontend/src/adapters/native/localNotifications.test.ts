import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  isTauri: vi.fn(() => true),
  isPermissionGranted: vi.fn(async () => false),
  requestPermission: vi.fn(async () => "denied" as "granted" | "denied"),
  sendNotification: vi.fn(),
  cancel: vi.fn(async () => {}),
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: mocks.isTauri,
}));

vi.mock("@tauri-apps/plugin-notification", () => ({
  isPermissionGranted: mocks.isPermissionGranted,
  requestPermission: mocks.requestPermission,
  sendNotification: mocks.sendNotification,
  cancel: mocks.cancel,
  Schedule: {
    at: (date: Date, repeating = false, allowWhileIdle = false) => ({
      at: { date, repeating, allowWhileIdle },
    }),
  },
}));

import { syncLocalStudyReminder } from "./localNotifications";

describe("syncLocalStudyReminder", () => {
  beforeEach(() => {
    mocks.isTauri.mockReturnValue(true);
    mocks.isPermissionGranted.mockReset();
    mocks.requestPermission.mockReset();
    mocks.sendNotification.mockReset();
    mocks.cancel.mockReset();
  });

  it("returns permission-denied cleanly without throwing when OS rejects notification permission (Review Focus #5)", async () => {
    mocks.isPermissionGranted.mockResolvedValueOnce(false);
    mocks.requestPermission.mockResolvedValueOnce("denied");

    const result = await syncLocalStudyReminder(
      { enabled: true, hour: 20, minute: 0 },
      10,
      "n4",
    );
    expect(result).toEqual({ ok: false, reason: "permission-denied" });
    expect(mocks.sendNotification).not.toHaveBeenCalled();
  });

  it("returns not-native on web without touching plugin", async () => {
    mocks.isTauri.mockReturnValue(false);
    const result = await syncLocalStudyReminder(
      { enabled: true, hour: 20, minute: 0 },
      10,
      "n4",
    );
    expect(result).toEqual({ ok: false, reason: "not-native" });
    expect(mocks.isPermissionGranted).not.toHaveBeenCalled();
  });

  it("cancels pending reminder when disabled and schedules when permission granted", async () => {
    const disabled = await syncLocalStudyReminder(
      { enabled: false, hour: 20, minute: 0 },
      5,
      "n4",
    );
    expect(disabled).toEqual({ ok: true });
    expect(mocks.cancel).toHaveBeenCalledWith([4001]);
    expect(mocks.sendNotification).not.toHaveBeenCalled();

    mocks.isPermissionGranted.mockResolvedValueOnce(true);
    const enabled = await syncLocalStudyReminder(
      { enabled: true, hour: 20, minute: 0 },
      5,
      "n4",
    );
    expect(enabled).toEqual({ ok: true });
    expect(mocks.sendNotification).toHaveBeenCalledTimes(1);
  });
});
