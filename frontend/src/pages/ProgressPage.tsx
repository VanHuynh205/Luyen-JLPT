import { useAuth } from "@/adapters/auth/session";
import { db } from "@/adapters/local-store/db";
import {
  countKnownVocabulary,
  currentKanjiResults,
  currentReadingResults,
} from "@/components/home/sections";
import { DailyGoalCard } from "@/components/progress/DailyGoalCard";
import {
  ProgressStatCard,
  percentOf,
} from "@/components/progress/ProgressStatCard";
import {
  KanjiResultsList,
  ReadingResultsList,
} from "@/components/progress/ResultLists";
import { StudyHeatmap } from "@/components/progress/StudyHeatmap";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { ExamAttemptRecord } from "@/core/exam/types";
import { GUEST_OWNER } from "@/core/progress";
import {
  type ActivityEvent,
  DEFAULT_DAILY_GOAL,
  computeStudyActivity,
} from "@/core/progress/activity";
import { useReadyPack } from "@/hooks/useContent";
import { useExamAttempts, useExamIndex } from "@/hooks/useExams";
import {
  timestampToDate,
  useIsSignedIn,
  useMyProgress,
} from "@/hooks/useProgress";
import { useSrsReviews } from "@/hooks/useSrs";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, ArrowUpRight, RotateCw, Sprout } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

const SKELETON_IDS = Array.from({ length: 4 }, (_, i) => `skeleton-${i}`);

const examDateFormat = new Intl.DateTimeFormat("vi-VN", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

function formatExamCompletedAt(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? "Không rõ thời gian"
    : examDateFormat.format(date);
}

function ExamAttemptsSection({
  attempts,
}: {
  attempts: readonly ExamAttemptRecord[];
}) {
  const examIndexQuery = useExamIndex();
  const titleById = new Map(
    (examIndexQuery.data?.exams ?? []).map((exam) => [exam.id, exam.title]),
  );
  const inProgressAttempts = attempts.filter(
    (attempt) => attempt.status === "in_progress",
  );
  const completedAttempts = attempts.filter(
    (attempt) => attempt.status === "completed",
  );

  return (
    <section
      data-ocid="progress.exam_attempts.section"
      aria-labelledby="progress-exam-attempts-title"
      className="rounded-lg border bg-card p-5 shadow-subtle md:p-6"
    >
      <h2 id="progress-exam-attempts-title" className="mb-4 text-2xl">
        Lịch sử luyện đề
      </h2>
      {inProgressAttempts.length > 0 && (
        <ul
          data-ocid="progress.exam_attempts.in_progress_list"
          className="mb-3 space-y-2"
        >
          {inProgressAttempts.map((attempt, i) => (
            <li
              key={attempt.id}
              data-ocid={`progress.exam_attempts.in_progress.${i + 1}`}
              className="washi-subtle-panel flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3.5 py-2.5 text-sm"
            >
              <span className="truncate font-medium text-foreground">
                {titleById.get(attempt.examId) ?? attempt.examId}
              </span>
              <Link
                to="/luyen-de/$examId"
                params={{ examId: attempt.examId }}
                className="inline-flex min-h-11 items-center gap-1.5 font-medium text-primary transition-smooth hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Badge variant="secondary" className="rounded-full">
                  Đang làm dở · Tiếp tục
                </Badge>
                <ArrowUpRight className="size-4" aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      )}
      {completedAttempts.length > 0 && (
        <ul
          data-ocid="progress.exam_attempts.list"
          className="divide-y divide-border"
        >
          {completedAttempts.map((attempt, i) => {
            const pct = percentOf(attempt.totalScore, attempt.totalQuestions);
            return (
              <li
                key={attempt.id}
                data-ocid={`progress.exam_attempts.item.${i + 1}`}
                className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate font-medium text-foreground">
                      {titleById.get(attempt.examId) ?? attempt.examId}
                    </p>
                    <Badge
                      variant="outline"
                      className="shrink-0 rounded-full tabular-nums"
                    >
                      Lần #{attempt.attemptNumber}
                    </Badge>
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {formatExamCompletedAt(
                      attempt.completedAt ?? attempt.updatedAt,
                    )}
                  </p>
                </div>
                <div className="flex shrink-0 items-center justify-between gap-4 sm:justify-end">
                  <span className="font-semibold tabular-nums text-foreground">
                    {attempt.totalScore}/{attempt.totalQuestions}
                    <span className="ml-2 text-sm font-normal text-muted-foreground">
                      ({pct}%)
                    </span>
                  </span>
                  <Link
                    to="/luyen-de/$examId"
                    params={{ examId: attempt.examId }}
                    data-ocid={`progress.exam_attempts.link.${i + 1}`}
                    className="inline-flex min-h-11 items-center gap-1 rounded-md px-2 text-sm font-medium text-primary transition-smooth hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    Làm lại
                    <ArrowUpRight className="size-4" aria-hidden="true" />
                  </Link>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function PageHeader({ level }: { level: string }) {
  return (
    <header className="washi-header-panel mb-8 flex flex-col gap-2 p-5 md:p-6">
      <p className="text-sm font-medium uppercase tracking-wider text-primary">
        JLPT {level} · Hồ sơ học tập
      </p>
      <h1 className="text-3xl font-semibold md:text-4xl">Tiến độ của tôi</h1>
      <p className="max-w-2xl text-muted-foreground">
        Tổng hợp từ vựng đã thuộc, ngữ pháp đã học, bài đọc hiểu đã làm, kết quả
        trắc nghiệm Kanji và lịch sử luyện đề của bạn.
      </p>
    </header>
  );
}

function LoadingState() {
  return (
    <div data-ocid="progress.loading_state" aria-busy="true">
      <span className="sr-only">Đang tải tiến độ…</span>
      <div className="grid gap-4 sm:grid-cols-2">
        {SKELETON_IDS.map((id) => (
          <Skeleton key={id} className="h-36 rounded-lg" />
        ))}
      </div>
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Skeleton className="h-64 rounded-lg" />
        <Skeleton className="h-64 rounded-lg" />
      </div>
    </div>
  );
}

function ProgressContent() {
  const pack = useReadyPack();
  const { session, authReady } = useAuth();
  const ready = authReady !== false;
  const owner = session?.user.id ?? GUEST_OWNER;
  const { data, isPending, isError, refetch, isRefetching } = useMyProgress();
  const examAttemptsQuery = useExamAttempts();
  const sinceIso = useMemo(
    () => new Date(Date.now() - 90 * 86_400_000).toISOString(),
    [],
  );
  const srsReviewsQuery = useSrsReviews(sinceIso);
  const [dailyGoal, setDailyGoal] = useState(DEFAULT_DAILY_GOAL);

  useEffect(() => {
    if (!ready) return;
    let active = true;
    void db.settings
      .get(`dailyGoal:${owner}`)
      .then((row) => {
        if (!active) return;
        const val = row?.value;
        if (typeof val === "number" && Number.isInteger(val) && val > 0) {
          setDailyGoal(val);
        } else {
          setDailyGoal(DEFAULT_DAILY_GOAL);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [owner, ready]);

  if (
    (isPending && !isError) ||
    (examAttemptsQuery.isPending && !examAttemptsQuery.isError) ||
    (srsReviewsQuery.isPending && !srsReviewsQuery.isError)
  ) {
    return <LoadingState />;
  }

  if (isError || !data) {
    return (
      <div
        data-ocid="progress.error_state"
        role="alert"
        className="flex flex-col items-center gap-4 rounded-lg border bg-card p-8 text-center shadow-subtle"
      >
        <AlertTriangle className="size-8 text-destructive" aria-hidden="true" />
        <div>
          <h2 className="text-xl">Không tải được tiến độ</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Đã có lỗi khi kết nối. Vui lòng thử lại sau giây lát.
          </p>
        </div>
        <Button
          type="button"
          data-ocid="progress.retry_button"
          className="min-h-11 rounded-md transition-smooth"
          disabled={isRefetching}
          onClick={() => void refetch()}
        >
          <RotateCw className="size-4" aria-hidden="true" />
          {isRefetching ? "Đang thử lại…" : "Thử lại"}
        </Button>
      </div>
    );
  }

  const grammarIds = new Set(pack.grammar.map((g) => g.id));
  const knownCount = countKnownVocabulary(data, pack);
  const kanjiResults = currentKanjiResults(data, pack);
  const mistakes = new Map<string, number>();
  for (const result of kanjiResults) {
    for (const id of result.wrongItemIds)
      mistakes.set(id, (mistakes.get(id) ?? 0) + 1);
  }
  const mostMissed = [
    ...pack.kanji.map((item) => ({
      id: item.id,
      text: item.kanji,
      sub: item.hanViet,
    })),
    ...pack.compounds.map((item) => ({
      id: item.id,
      text: item.word,
      sub: item.hanViet || item.meaning,
    })),
  ]
    .filter((item) => mistakes.has(item.id))
    .sort((left, right) => mistakes.get(right.id)! - mistakes.get(left.id)!)
    .slice(0, 10);
  const learnedGrammar = new Set(
    data.learnedGrammarIds.filter((id) => grammarIds.has(id)),
  ).size;
  const readingResults = currentReadingResults(data, pack);
  const kanjiCorrect = kanjiResults.reduce(
    (sum, r) => sum + Math.min(Number(r.score), Number(r.total)),
    0,
  );
  const kanjiAsked = kanjiResults.reduce((sum, r) => sum + Number(r.total), 0);

  const examAttempts = examAttemptsQuery.data ?? [];
  const srsReviews = srsReviewsQuery.data ?? [];

  const isEmpty =
    knownCount === 0 &&
    learnedGrammar === 0 &&
    readingResults.length === 0 &&
    kanjiResults.length === 0 &&
    examAttempts.length === 0 &&
    srsReviews.length === 0;

  if (isEmpty) {
    return (
      <div
        data-ocid="progress.empty_state"
        className="flex flex-col items-center gap-4 rounded-lg border bg-card px-6 py-12 text-center shadow-subtle"
      >
        <Sprout className="size-10 text-primary" aria-hidden="true" />
        <div>
          <h2 className="text-2xl">Bạn chưa có tiến độ nào ở cấp độ này</h2>
          <p className="mt-2 max-w-md text-muted-foreground">
            Hãy bắt đầu với flashcard từ vựng — mỗi thẻ bạn đánh dấu "đã thuộc"
            sẽ được lưu lại tại đây.
          </p>
        </div>
        <Button asChild className="min-h-11 rounded-md transition-smooth">
          <Link to="/tu-vung" data-ocid="progress.empty_state.primary_button">
            Bắt đầu học từ vựng
          </Link>
        </Button>
      </div>
    );
  }

  const activityEvents: ActivityEvent[] = [];
  for (const review of srsReviews) {
    activityEvents.push({ occurredAtIso: review.reviewedAt, weight: 1 });
  }
  for (const result of kanjiResults) {
    const date = timestampToDate(result.takenAt);
    if (date) {
      activityEvents.push({
        occurredAtIso: date.toISOString(),
        weight: Math.max(1, Number(result.total)),
      });
    }
  }
  for (const result of readingResults) {
    const date = timestampToDate(result.lastAttemptAt);
    if (date) {
      activityEvents.push({
        occurredAtIso: date.toISOString(),
        weight: Math.max(1, Number(result.total)),
      });
    }
  }
  for (const attempt of examAttempts) {
    let addedSection = false;
    for (const section of attempt.sections) {
      if (
        (section.status === "submitted" || section.status === "timed_out") &&
        section.submittedAt
      ) {
        activityEvents.push({
          occurredAtIso: section.submittedAt,
          weight: Math.max(1, section.total),
        });
        addedSection = true;
      }
    }
    if (!addedSection && attempt.completedAt) {
      activityEvents.push({
        occurredAtIso: attempt.completedAt,
        weight: Math.max(1, attempt.totalQuestions),
      });
    }
  }
  const activitySummary = computeStudyActivity(
    activityEvents,
    new Date(),
    dailyGoal,
  );

  const kanjiTotal = pack.kanji.length + pack.compounds.length;

  return (
    <div className="flex flex-col gap-6">
      <div className="grid gap-4 lg:grid-cols-2">
        <DailyGoalCard summary={activitySummary} />
        <StudyHeatmap cells={activitySummary.heatmap} />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <ProgressStatCard
          index={1}
          glyph="語"
          title="Từ vựng đã thuộc"
          done={knownCount}
          total={pack.vocabulary.length}
          unit="từ"
          to="/tu-vung"
          linkLabel="Ôn flashcard"
        />
        <ProgressStatCard
          index={2}
          glyph="文"
          title="Ngữ pháp đã học"
          done={learnedGrammar}
          total={pack.grammar.length}
          unit="mẫu"
          to="/ngu-phap"
          linkLabel="Học ngữ pháp"
        />
        <ProgressStatCard
          index={3}
          glyph="読"
          title="Đọc hiểu đã làm"
          done={readingResults.length}
          total={pack.reading.length}
          unit="bài"
          to="/doc-hieu"
          linkLabel="Đọc bài mới"
        />
        <ProgressStatCard
          index={4}
          glyph="漢"
          title="Kết quả Kanji"
          done={kanjiCorrect}
          total={kanjiAsked}
          unit="câu đúng"
          to="/kanji"
          linkLabel={`Luyện ${kanjiTotal} mục Kanji`}
        />
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <KanjiResultsList results={kanjiResults} />
        <ReadingResultsList results={readingResults} passages={pack.reading} />
      </div>
      {examAttempts.length > 0 && (
        <ExamAttemptsSection attempts={examAttempts} />
      )}
      {mostMissed.length > 0 && (
        <section
          data-ocid="progress.most_missed.section"
          className="rounded-xl border bg-card p-5 shadow-subtle md:p-6"
        >
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-xl font-semibold">
                Kanji và từ ghép hay sai
              </h2>
              <span className="text-xs text-muted-foreground">
                Ưu tiên ôn lại
              </span>
            </div>
            <Button
              asChild
              size="sm"
              className="min-h-11 rounded-md sm:min-h-11"
            >
              <Link
                to="/kanji"
                search={{
                  retryIds: mostMissed.map((item) => item.id).join(","),
                }}
                data-ocid="progress.most_missed.practice_button"
              >
                Luyện lại {mostMissed.length} chữ hay sai
                <ArrowUpRight className="size-4" aria-hidden="true" />
              </Link>
            </Button>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {mostMissed.map((item) => (
              <div
                key={item.id}
                className="washi-subtle-panel flex min-w-0 items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5"
              >
                <div className="min-w-0">
                  <span
                    lang="ja"
                    className="font-jp block truncate text-2xl font-semibold leading-tight text-foreground"
                  >
                    {item.text}
                  </span>
                  {item.sub && (
                    <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                      {item.sub}
                    </span>
                  )}
                </div>
                <Badge
                  variant="secondary"
                  className="shrink-0 rounded-full tabular-nums text-destructive"
                >
                  {mistakes.get(item.id)} lần sai
                </Badge>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

export default function ProgressPage() {
  const level = useReadyPack().manifest.level.toUpperCase();
  const { isInitializing } = useIsSignedIn();
  return (
    <section
      data-ocid="progress.page"
      className="mx-auto max-w-6xl px-4 py-8 md:px-6 md:py-14"
    >
      <PageHeader level={level} />
      {isInitializing ? <LoadingState /> : <ProgressContent />}
    </section>
  );
}
