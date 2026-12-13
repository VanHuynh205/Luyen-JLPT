import { HankoStamp } from "@/components/motion/HankoStamp";
import { Button } from "@/components/ui/button";
import { PenTool, RotateCcw, Settings2 } from "lucide-react";
import { Explanation } from "./Explanation";
import { QuizHistory } from "./QuizHistory";
import type { QuizQuestion } from "./quizEngine";

export type SaveState = "idle" | "saving" | "saved" | "error";

export function QuizResult({
  questions,
  answers,
  saveState,
  onRetrySave,
  onRetry,
  onChangeMode,
  onInspectKanji,
}: {
  questions: QuizQuestion[];
  answers: number[];
  saveState: SaveState;
  onRetrySave: () => void;
  onRetry: () => void;
  onChangeMode: () => void;
  onInspectKanji?: (kanjiId: string) => void;
}) {
  const wrong = questions.filter((q, i) => answers[i] !== q.correctIndex);
  const total = questions.length;
  const score = total - wrong.length;
  const ratio = total ? score / total : 0;
  const percent = Math.round(ratio * 100);
  const verdict =
    ratio >= 0.8
      ? "Xuất sắc!"
      : ratio >= 0.5
        ? "Khá tốt, cố lên!"
        : "Cần ôn thêm nhé.";

  return (
    <div data-ocid="kanji_quiz.result.panel" className="space-y-6">
      <div className="flex flex-col gap-5 rounded-xl border bg-card p-6 shadow-subtle sm:flex-row sm:items-center sm:justify-between md:p-8">
        <div className="flex items-center gap-5">
          <HankoStamp
            label={`${percent}%`}
            sublabel={`${score}/${total}`}
            size="lg"
            className="shrink-0"
          />
          <div>
            <p className="text-sm text-muted-foreground">Kết quả của bạn</p>
            <p
              data-ocid="kanji_quiz.result.score"
              className="font-display text-5xl font-semibold tabular-nums text-foreground md:text-6xl"
            >
              {score}/{total}
            </p>
            <p className="mt-1 text-foreground">{verdict}</p>
            <p
              className="mt-2 text-sm text-muted-foreground"
              aria-live="polite"
            >
              {saveState === "saving" && "Đang lưu kết quả…"}
              {saveState === "saved" && "Đã lưu kết quả trên máy."}
              {saveState === "error" && (
                <span
                  data-ocid="kanji_quiz.save.error_state"
                  className="text-destructive"
                >
                  Chưa lưu được kết quả.{" "}
                  <button
                    type="button"
                    onClick={onRetrySave}
                    data-ocid="kanji_quiz.save.retry_button"
                    className="inline-flex min-h-11 items-center font-semibold underline underline-offset-2"
                  >
                    Thử lưu lại
                  </button>
                </span>
              )}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-3">
          <Button
            type="button"
            variant="outline"
            onClick={onChangeMode}
            className="min-h-11 rounded-md transition-smooth"
            data-ocid="kanji_quiz.change_mode.secondary_button"
          >
            <Settings2 className="size-4" aria-hidden="true" />
            Đổi dạng bài
          </Button>
          <Button
            type="button"
            onClick={onRetry}
            className="min-h-11 rounded-md transition-smooth"
            data-ocid="kanji_quiz.retry.primary_button"
          >
            <RotateCcw className="size-4" aria-hidden="true" />
            Làm lại
          </Button>
        </div>
      </div>

      <QuizHistory />

      <section data-ocid="kanji_quiz.wrong.section" className="space-y-3">
        <h2 className="washi-floating-pill inline-flex rounded-full px-4 py-1.5 text-lg font-semibold text-foreground">
          Câu trả lời sai {wrong.length > 0 && `(${wrong.length})`}
        </h2>
        {wrong.length === 0 ? (
          <p
            data-ocid="kanji_quiz.wrong.empty_state"
            className="washi-answer-correct rounded-lg border p-5 text-sm text-foreground"
          >
            Tuyệt vời! Bạn không trả lời sai câu nào.
          </p>
        ) : (
          <ul className="space-y-3">
            {wrong.map((q, i) => {
              const picked = answers[questions.indexOf(q)];
              return (
                <li
                  key={q.key}
                  data-ocid={`kanji_quiz.wrong.item.${i + 1}`}
                  className="rounded-lg border bg-card p-5"
                >
                  <p className="mb-3 text-sm text-muted-foreground">
                    {q.instruction}{" "}
                    <span
                      lang={q.subjectIsJapanese ? "ja" : undefined}
                      className="font-jp text-base font-semibold text-foreground"
                    >
                      {q.subject}
                    </span>
                  </p>
                  <p className="mb-4 flex flex-wrap gap-x-4 gap-y-1 text-sm">
                    <span>
                      Bạn chọn:{" "}
                      <span
                        lang={q.choicesAreJapanese ? "ja" : undefined}
                        className="text-destructive line-through"
                      >
                        {q.choices[picked]}
                      </span>
                    </span>
                    <span>
                      Đáp án đúng:{" "}
                      <span
                        lang={q.choicesAreJapanese ? "ja" : undefined}
                        className="font-semibold text-success"
                      >
                        {q.choices[q.correctIndex]}
                      </span>
                    </span>
                  </p>
                  <Explanation item={q.item} />
                  {onInspectKanji && q.item.kind === "kanji" ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => onInspectKanji(q.item.id)}
                      className="mt-3 min-h-11 gap-1.5"
                      data-ocid={`kanji_quiz.wrong.detail.${i + 1}`}
                    >
                      <PenTool className="h-4 w-4" aria-hidden="true" />
                      Xem nét viết & mẹo nhớ
                    </Button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
