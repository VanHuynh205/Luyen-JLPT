import type { Level } from "@/core/content/types";
import {
  DAILY_REMINDER_ID,
  type ReminderConfig,
  buildReminderPayload,
} from "@/core/notifications/reminder";
import { isTauri } from "@tauri-apps/api/core";
import {
  Schedule,
  cancel,
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";

export type ReminderSyncResult =
  | { ok: true }
  | { ok: false; reason: "not-native" | "permission-denied" };

export async function syncLocalStudyReminder(
  config: ReminderConfig,
  dueCount: number,
  level: Level,
  now: Date = new Date(),
): Promise<ReminderSyncResult> {
  if (!isTauri()) {
    return { ok: false, reason: "not-native" };
  }

  if (!config.enabled) {
    try {
      await cancel([DAILY_REMINDER_ID]);
    } catch {
      // Ignore cancel errors when no pending reminder exists.
    }
    return { ok: true };
  }

  let granted = false;
  try {
    granted = await isPermissionGranted();
    if (!granted) {
      const permission = await requestPermission();
      granted = permission === "granted";
    }
  } catch {
    return { ok: false, reason: "permission-denied" };
  }

  if (!granted) {
    return { ok: false, reason: "permission-denied" };
  }

  try {
    await cancel([DAILY_REMINDER_ID]);
  } catch {
    // Ignore cancel errors before scheduling the replacement notification.
  }

  const payload = buildReminderPayload(dueCount, level, config, now);
  sendNotification({
    id: payload.id,
    title: payload.title,
    body: payload.body,
    schedule: Schedule.at(payload.at, false, true),
  });

  return { ok: true };
}
