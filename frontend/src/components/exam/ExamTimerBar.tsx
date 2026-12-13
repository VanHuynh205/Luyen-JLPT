import { computeRemainingSeconds, formatCountdown } from "@/core/exam/engine";
import type { ExamSectionStatus } from "@/core/exam/types";
import { cn } from "@/lib/utils";
import { AlertTriangle, CheckCircle2, Clock } from "lucide-react";
import { useEffect, useRef, useState } from "react";

export interface ExamTimerBarProps {
  sectionTitle: string;
  sectionTitleJa: string;
  answered: number;
  total: number;
  remainingSeconds?: number;
  deadlineMs?: number;
  status: ExamSectionStatus;
  onTimeout?: (nowMs: number) => void;
}

export function ExamTimerBar({
  sectionTitle,
  sectionTitleJa,
  answered,
  total,
  remainingSeconds,
  deadlineMs,
  status,
  onTimeout,
}: ExamTimerBarProps) {
  const isLive = status === "in_progress" && deadlineMs !== undefined;
  const [liveState, setLiveState] = useState<{
    deadlineMs: number | undefined;
    remaining: number;
  }>(() => ({
    deadlineMs,
    remaining: isLive
      ? computeRemainingSeconds(deadlineMs, Date.now())
      : (remainingSeconds ?? 0),
  }));
  const timeoutFiredRef = useRef(false);
  const onTimeoutRef = useRef(onTimeout);
  onTimeoutRef.current = onTimeout;

  useEffect(() => {
    if (status !== "in_progress" || deadlineMs === undefined) {
      timeoutFiredRef.current = false;
      return;
    }

    timeoutFiredRef.current = false;
    let intervalId: ReturnType<typeof setInterval> | undefined;

    const tick = () => {
      const now = Date.now();
      const next = computeRemainingSeconds(deadlineMs, now);
      setLiveState((prev) =>
        prev.deadlineMs === deadlineMs && prev.remaining === next
          ? prev
          : { deadlineMs, remaining: next },
      );
      if (next <= 0 && !timeoutFiredRef.current) {
        timeoutFiredRef.current = true;
        if (intervalId !== undefined) {
          clearInterval(intervalId);
          intervalId = undefined;
        }
        onTimeoutRef.current?.(now);
      }
    };

    tick();
    if (!timeoutFiredRef.current) {
      intervalId = setInterval(tick, 250);
    }

    return () => {
      if (intervalId !== undefined) {
        clearInterval(intervalId);
      }
    };
  }, [status, deadlineMs]);

  const effectiveRemaining = isLive
    ? liveState.deadlineMs === deadlineMs
      ? liveState.remaining
      : computeRemainingSeconds(deadlineMs, Date.now())
    : (remainingSeconds ?? 0);

  const isTimedOut =
    status === "timed_out" ||
    (status === "in_progress" && effectiveRemaining <= 0);
  const isWarning =
    status === "in_progress" &&
    effectiveRemaining > 0 &&
    effectiveRemaining < 120;
  const isSubmitted = status === "submitted";

  return (
    <div
      data-ocid="exam_runner.timer_bar"
      className={cn(
        "washi-control-bar sticky top-[6.25rem] z-30 mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 transition-smooth md:top-[6.75rem] md:px-5",
        isTimedOut && "washi-answer-wrong",
        isWarning && "washi-warning-surface",
        isSubmitted && "washi-answer-correct",
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <h2 className="font-display text-base font-semibold text-foreground sm:text-lg">
            {sectionTitle}
          </h2>
          <span
            lang="ja"
            className="font-jp-sans text-xs text-muted-foreground sm:text-sm"
          >
            {sectionTitleJa}
          </span>
        </div>
        <p className="mt-0.5 text-xs text-muted-foreground tabular-nums sm:text-sm">
          Đã trả lời{" "}
          <strong className="font-semibold text-foreground">{answered}</strong>{" "}
          / {total} câu
        </p>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {isSubmitted ? (
          <span className="washi-answer-correct inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium text-success">
            <CheckCircle2 className="size-4" aria-hidden="true" />
            Đã nộp bài
          </span>
        ) : (
          <div
            aria-live="off"
            data-ocid="exam_runner.timer_value"
            className={cn(
              "inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 font-mono text-base font-semibold tabular-nums sm:text-lg",
              isTimedOut
                ? "border-destructive bg-card text-destructive"
                : isWarning
                  ? "border-warning bg-card text-warning-foreground"
                  : "border-border bg-muted text-foreground",
            )}
          >
            {isWarning || isTimedOut ? (
              <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
            ) : (
              <Clock
                className="size-4 shrink-0 text-primary"
                aria-hidden="true"
              />
            )}
            <span>{formatCountdown(isTimedOut ? 0 : effectiveRemaining)}</span>
            {isTimedOut && (
              <span className="font-body text-xs font-semibold uppercase tracking-wide">
                Hết giờ
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
