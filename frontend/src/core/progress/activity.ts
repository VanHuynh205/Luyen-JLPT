export const DEFAULT_DAILY_GOAL = 20;
export const DAILY_GOAL_OPTIONS = [10, 20, 30, 50] as const;

export type ActivityEvent = {
  occurredAtIso: string;
  weight: number;
};

export type HeatmapCell = {
  dateKey: string;
  count: number;
  level: 0 | 1 | 2 | 3 | 4;
};

export type StudyActivitySummary = {
  currentStreak: number;
  longestStreak: number;
  todayCount: number;
  dailyGoal: number;
  totalEvents: number;
  heatmap: HeatmapCell[];
};

const HEATMAP_DAYS = 84;
const MS_PER_DAY = 86_400_000;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatYmd(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function dateKeyToEpochDay(dateKey: string): number {
  const [y, m, d] = dateKey.split("-").map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / MS_PER_DAY);
}

function epochDayToDateKey(epochDay: number): string {
  const date = new Date(epochDay * MS_PER_DAY);
  return formatYmd(
    date.getUTCFullYear(),
    date.getUTCMonth() + 1,
    date.getUTCDate(),
  );
}

export function toLocalDateKey(iso: string, tzOffsetMinutes?: number): string {
  const parsedMs = Date.parse(iso);
  if (!Number.isFinite(parsedMs)) {
    throw new Error("Invalid activity timestamp");
  }
  if (typeof tzOffsetMinutes === "number") {
    const shifted = new Date(parsedMs - tzOffsetMinutes * 60_000);
    return formatYmd(
      shifted.getUTCFullYear(),
      shifted.getUTCMonth() + 1,
      shifted.getUTCDate(),
    );
  }
  const date = new Date(parsedMs);
  return formatYmd(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

function intensityLevel(count: number, dailyGoal: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0) return 0;
  const safeGoal = Math.max(1, dailyGoal);
  const ratio = count / safeGoal;
  if (ratio >= 1) return 4;
  if (ratio >= 0.5) return 3;
  if (ratio >= 0.25) return 2;
  return 1;
}

export function computeStudyActivity(
  events: readonly ActivityEvent[],
  now: Date,
  dailyGoal: number,
  tzOffsetMinutes?: number,
): StudyActivitySummary {
  const safeGoal = Math.max(1, Math.round(dailyGoal) || DEFAULT_DAILY_GOAL);
  const countsByDay = new Map<number, number>();
  let totalEvents = 0;

  for (const event of events) {
    if (!Number.isFinite(event.weight) || event.weight <= 0) continue;
    let key: string;
    try {
      key = toLocalDateKey(event.occurredAtIso, tzOffsetMinutes);
    } catch {
      continue;
    }
    const day = dateKeyToEpochDay(key);
    countsByDay.set(day, (countsByDay.get(day) ?? 0) + event.weight);
    totalEvents += event.weight;
  }

  const todayKey = toLocalDateKey(now.toISOString(), tzOffsetMinutes);
  const todayEpoch = dateKeyToEpochDay(todayKey);
  const todayCount = countsByDay.get(todayEpoch) ?? 0;

  // Compute longest streak across all recorded active days
  const activeDays = [...countsByDay.keys()].sort((a, b) => a - b);
  let longestStreak = 0;
  let running = 0;
  let prevDay: number | null = null;
  for (const day of activeDays) {
    if (prevDay !== null && day === prevDay + 1) {
      running += 1;
    } else {
      running = 1;
    }
    if (running > longestStreak) longestStreak = running;
    prevDay = day;
  }

  // Compute current streak (active if studied today or yesterday)
  let currentStreak = 0;
  let cursor: number | null = null;
  if ((countsByDay.get(todayEpoch) ?? 0) > 0) {
    cursor = todayEpoch;
  } else if ((countsByDay.get(todayEpoch - 1) ?? 0) > 0) {
    cursor = todayEpoch - 1;
  }
  while (cursor !== null && (countsByDay.get(cursor) ?? 0) > 0) {
    currentStreak += 1;
    cursor -= 1;
  }

  // Build 84-day (12-week) heatmap ending today
  const startEpoch = todayEpoch - (HEATMAP_DAYS - 1);
  const heatmap: HeatmapCell[] = [];
  for (let i = 0; i < HEATMAP_DAYS; i++) {
    const day = startEpoch + i;
    const count = countsByDay.get(day) ?? 0;
    heatmap.push({
      dateKey: epochDayToDateKey(day),
      count,
      level: intensityLevel(count, safeGoal),
    });
  }

  return {
    currentStreak,
    longestStreak,
    todayCount,
    dailyGoal: safeGoal,
    totalEvents,
    heatmap,
  };
}
