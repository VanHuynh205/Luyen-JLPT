import type { StudyActivitySummary } from "@/core/progress/activity";
import { Flame, Target, Trophy } from "lucide-react";

export function DailyGoalCard({
  summary,
}: {
  summary: StudyActivitySummary;
}) {
  const pct = Math.min(
    100,
    Math.round((summary.todayCount / Math.max(1, summary.dailyGoal)) * 100),
  );
  const goalReached = summary.todayCount >= summary.dailyGoal;

  return (
    <section
      data-ocid="progress.daily_goal"
      aria-labelledby="progress-daily-goal-title"
      className="rounded-lg border bg-card p-5 shadow-subtle md:p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Target className="size-5 text-primary" aria-hidden="true" />
          <h2
            id="progress-daily-goal-title"
            className="text-lg font-semibold text-foreground"
          >
            Mục tiêu hôm nay
          </h2>
        </div>
        <span className="text-sm font-semibold tabular-nums text-foreground">
          {summary.todayCount} / {summary.dailyGoal} lượt ôn
        </span>
      </div>

      <div
        className="mt-3 h-2 overflow-hidden rounded-full bg-muted"
        aria-hidden="true"
      >
        <div
          className="h-full origin-left rounded-full bg-primary transition-transform duration-500 ease-out motion-reduce:transition-none"
          style={{ transform: `scaleX(${pct / 100})` }}
        />
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm">
        <div className="flex items-center gap-1.5 text-foreground">
          <Flame className="size-4 text-primary" aria-hidden="true" />
          <span className="font-medium tabular-nums">
            {summary.currentStreak} ngày liên tiếp
          </span>
        </div>
        <div className="flex items-center gap-1.5 text-muted-foreground">
          <Trophy className="size-4" aria-hidden="true" />
          <span className="tabular-nums">
            Kỷ lục: {summary.longestStreak} ngày
          </span>
        </div>
      </div>

      {goalReached && (
        <p className="mt-2 text-xs font-medium text-primary">
          Bạn đã hoàn thành mục tiêu học hôm nay!
        </p>
      )}
    </section>
  );
}
