import type { Level } from "../content/types";

export const DAILY_REMINDER_ID = 4001;

export type ReminderConfig = {
  enabled: boolean;
  hour: number;
  minute: number;
};

export const DEFAULT_REMINDER_CONFIG: ReminderConfig = {
  enabled: false,
  hour: 20,
  minute: 0,
};

export type ReminderPayload = {
  id: number;
  title: string;
  body: string;
  at: Date;
};

export function normalizeReminderConfig(value: unknown): ReminderConfig {
  if (typeof value !== "object" || value === null) {
    return { ...DEFAULT_REMINDER_CONFIG };
  }
  const raw = value as Record<string, unknown>;
  const enabled = typeof raw.enabled === "boolean" ? raw.enabled : false;
  const hour =
    typeof raw.hour === "number" &&
    Number.isInteger(raw.hour) &&
    raw.hour >= 0 &&
    raw.hour <= 23
      ? raw.hour
      : DEFAULT_REMINDER_CONFIG.hour;
  const minute =
    typeof raw.minute === "number" &&
    Number.isInteger(raw.minute) &&
    raw.minute >= 0 &&
    raw.minute <= 59
      ? raw.minute
      : DEFAULT_REMINDER_CONFIG.minute;
  return { enabled, hour, minute };
}

export function buildReminderPayload(
  dueCount: number,
  level: Level,
  config: ReminderConfig,
  now: Date = new Date(),
): ReminderPayload {
  const safeDue = Math.max(0, Math.floor(dueCount));
  const at = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    config.hour,
    config.minute,
    0,
    0,
  );
  if (at.getTime() <= now.getTime()) {
    at.setDate(at.getDate() + 1);
  }

  return {
    id: DAILY_REMINDER_ID,
    title: `Đến giờ ôn JLPT ${level.toUpperCase()}`,
    body:
      safeDue > 0
        ? `Bạn có ${safeDue} thẻ đến hạn ôn hôm nay.`
        : "Dành 10 phút ôn tập hôm nay để giữ nhịp học.",
    at,
  };
}
