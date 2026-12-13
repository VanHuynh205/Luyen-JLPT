import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { KanjiQuizMode } from "@/core/progress/types";
import { cn } from "@/lib/utils";
import { Link } from "@tanstack/react-router";
import { BookOpen, Check, Play } from "lucide-react";
import { useEffect, useId, useState } from "react";
import {
  ALL_QUIZ_LESSONS,
  clampQuestionCount,
  modeLabel,
  modeOptions,
  questionCountRange,
} from "./quizEngine";

const PRESETS = [10, 20, 50];

function CountPicker({
  mode,
  count,
  poolSize,
  onCountChange,
}: {
  mode: KanjiQuizMode;
  count: number;
  poolSize: number;
  onCountChange: (count: number) => void;
}) {
  const { min, max } = questionCountRange(poolSize);
  const inputId = useId();
  const [draft, setDraft] = useState(String(count));
  useEffect(() => setDraft(String(count)), [count]);

  const commit = () => {
    const next = clampQuestionCount(Number(draft), poolSize);
    setDraft(String(next));
    onCountChange(next);
  };
  const presets = PRESETS.filter((n) => n >= min && n < max);

  return (
    <fieldset className="washi-control-bar p-4 sm:p-5">
      <legend className="sr-only">Số câu</legend>
      <p
        aria-hidden="true"
        className="mb-3 text-sm font-semibold text-foreground"
      >
        Số câu
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {[...presets, max].map((n) => {
          const all = n === max;
          return (
            <Button
              key={all ? "all" : n}
              type="button"
              size="sm"
              variant={count === n ? "default" : "outline"}
              aria-pressed={count === n}
              data-ocid={`kanji_quiz.count_${all ? "all" : n}.toggle`}
              className="min-h-11 rounded-full px-4 tabular-nums sm:min-h-9"
              onClick={() => onCountChange(n)}
            >
              {all ? `Tất cả (${max})` : n}
            </Button>
          );
        })}
        <div className="flex items-center gap-2">
          <label htmlFor={inputId} className="text-sm text-muted-foreground">
            Số câu tự chọn
          </label>
          <Input
            id={inputId}
            type="number"
            inputMode="numeric"
            min={min}
            max={max}
            step={1}
            value={draft}
            data-ocid="kanji_quiz.count.input"
            className="h-11 w-24 text-foreground tabular-nums sm:h-9"
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === "Enter") commit();
            }}
          />
        </div>
      </div>
      <p className="mt-2 text-sm text-muted-foreground">
        Từ {min} đến {max} câu cho dạng {modeLabel(mode)}.
      </p>
    </fieldset>
  );
}

export function QuizStart({
  mode,
  count,
  poolSize,
  lessons,
  lesson,
  onModeChange,
  onCountChange,
  onLessonChange,
  onStart,
}: {
  mode: KanjiQuizMode;
  count: number;
  poolSize: number;
  lessons: readonly string[];
  lesson: string;
  onModeChange: (mode: KanjiQuizMode) => void;
  onCountChange: (count: number) => void;
  onLessonChange: (lesson: string) => void;
  onStart: () => void;
}) {
  return (
    <div data-ocid="kanji_quiz.start.panel" className="space-y-6">
      <fieldset>
        <legend className="sr-only">Chọn dạng bài</legend>
        <p
          aria-hidden="true"
          className="washi-floating-pill mb-3 inline-flex rounded-full px-3 py-1 text-xs font-semibold text-foreground"
        >
          Chọn dạng bài
        </p>
        <div className="grid gap-3 md:grid-cols-3">
          {modeOptions.map((option) => {
            const selected = option.mode === mode;
            return (
              <button
                key={option.mode}
                type="button"
                aria-pressed={selected}
                data-ocid={`kanji_quiz.mode_${option.mode}.toggle`}
                onClick={() => onModeChange(option.mode)}
                className={cn(
                  "group flex flex-col items-start gap-2 rounded-xl border p-5 text-left transition-smooth hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  selected
                    ? "washi-selected-card"
                    : "border-border bg-card text-card-foreground shadow-subtle hover:border-primary/60 hover:bg-secondary",
                )}
              >
                <span className="flex w-full items-center justify-between gap-2">
                  <span className="font-display text-xl font-semibold text-foreground">
                    {option.label}
                  </span>
                  <span
                    lang="ja"
                    className={cn(
                      "font-jp inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 text-sm font-medium",
                      selected
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-muted-foreground",
                    )}
                  >
                    {selected && (
                      <Check className="size-3.5" aria-hidden="true" />
                    )}
                    {option.jp}
                  </span>
                </span>
                <span className="text-sm text-muted-foreground">
                  {option.description}
                </span>
              </button>
            );
          })}
        </div>
      </fieldset>

      {lessons.length > 0 && (
        <div className="washi-control-bar max-w-xs space-y-2 p-4">
          <Label
            htmlFor="kanji-quiz-lesson"
            className="text-sm font-semibold text-foreground"
          >
            Bài Minna
          </Label>
          <Select value={lesson} onValueChange={onLessonChange}>
            <SelectTrigger
              id="kanji-quiz-lesson"
              data-ocid="kanji_quiz.lesson.select"
              className="min-h-11 w-full"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="max-h-72">
              <SelectItem value={ALL_QUIZ_LESSONS}>Tất cả bài</SelectItem>
              {lessons.map((item) => (
                <SelectItem key={item} value={item}>
                  Bài {item}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      <CountPicker
        mode={mode}
        count={count}
        poolSize={poolSize}
        onCountChange={onCountChange}
      />

      <div className="washi-control-bar flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-muted-foreground">
          Tối đa {count} câu ngẫu nhiên · 4 lựa chọn · giải thích ngay sau mỗi
          câu.
        </p>
        <div className="flex flex-wrap gap-3">
          <Button
            asChild
            variant="outline"
            className="rounded-md transition-smooth"
            data-ocid="kanji_quiz.reference.link"
          >
            <Link to="/kanji/tra-cuu">
              <BookOpen className="size-4" aria-hidden="true" />
              Tra cứu Kanji
            </Link>
          </Button>
          <Button
            type="button"
            size="lg"
            disabled={poolSize === 0}
            onClick={onStart}
            className="rounded-md transition-smooth"
            data-ocid="kanji_quiz.start.primary_button"
          >
            <Play className="size-4" aria-hidden="true" />
            Bắt đầu
          </Button>
        </div>
      </div>
    </div>
  );
}
