import { Button } from "@/components/ui/button";
import type { SrsRating } from "@/core/srs/types";
import { cn } from "@/lib/utils";

export interface FsrsRatingBarProps {
  previews: Record<SrsRating, { intervalDays: number; labelVi: string }>;
  disabled?: boolean;
  onRate: (rating: SrsRating) => void;
}

const RATINGS: ReadonlyArray<{
  rating: SrsRating;
  label: string;
  keyHint: string;
  toneClass: string;
}> = [
  {
    rating: 1,
    label: "Quên",
    keyHint: "1",
    toneClass:
      "border-destructive/60 bg-card text-destructive hover:border-destructive hover:bg-secondary hover:text-destructive",
  },
  {
    rating: 2,
    label: "Khó",
    keyHint: "2",
    toneClass:
      "border-amber-600/60 bg-card text-amber-800 hover:border-amber-600 hover:bg-secondary dark:border-amber-400/60 dark:text-amber-300",
  },
  {
    rating: 3,
    label: "Tốt",
    keyHint: "3",
    toneClass:
      "border-primary bg-primary text-primary-foreground hover:bg-primary/90",
  },
  {
    rating: 4,
    label: "Dễ",
    keyHint: "4",
    toneClass:
      "border-success/60 bg-card text-success hover:border-success hover:bg-secondary",
  },
];

export function FsrsRatingBar({
  previews,
  disabled,
  onRate,
}: FsrsRatingBarProps) {
  return (
    <div
      data-ocid="vocabulary.fsrs.bar"
      className="grid grid-cols-2 gap-2 sm:grid-cols-4"
    >
      {RATINGS.map(({ rating, label, keyHint, toneClass }) => (
        <Button
          key={rating}
          type="button"
          variant={rating === 3 ? "default" : "outline"}
          disabled={disabled}
          data-ocid={`vocabulary.fsrs.rate_${rating}`}
          onClick={() => onRate(rating)}
          className={cn(
            "flex min-h-12 h-auto flex-col items-center justify-center gap-0.5 py-2",
            toneClass,
          )}
        >
          <span className="flex items-center gap-1.5 text-sm font-semibold">
            <span>{label}</span>
            <kbd className="hidden rounded border border-current/25 px-1 text-[10px] font-mono opacity-75 sm:inline">
              {keyHint}
            </kbd>
          </span>
          <span className="text-xs opacity-80">{previews[rating].labelVi}</span>
        </Button>
      ))}
    </div>
  );
}
