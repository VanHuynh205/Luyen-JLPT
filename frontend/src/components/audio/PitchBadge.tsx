import { type PitchMatchType, computePitchContour } from "@/core/audio/pitch";
import { cn } from "@/lib/utils";

export interface PitchBadgeProps {
  reading: string;
  downstep: number;
  matchType?: PitchMatchType;
  dictWord?: string;
  dictReading?: string;
  ocid?: string;
  className?: string;
}

function pitchTypeLabel(downstep: number, length: number): string {
  if (downstep === 0) return "ngang (Heiban 0)";
  if (downstep === 1) return "đầu cao (Atamadaka 1)";
  if (downstep === length) return `cuối cao (Odaka ${downstep})`;
  return `giữa cao (Nakadaka ${downstep})`;
}

export function PitchBadge({
  reading,
  downstep,
  matchType,
  dictWord,
  dictReading,
  ocid = "audio.pitch_badge",
  className,
}: PitchBadgeProps) {
  const isDictForm =
    matchType === "dictionary-form" && Boolean(dictWord && dictReading);
  const contourReading = isDictForm && dictReading ? dictReading : reading;
  const contour = computePitchContour(contourReading, downstep);
  if (contour.length === 0) return null;

  const ariaLabel = isDictForm
    ? `Trọng âm cao độ dạng từ điển ${dictWord} (${contourReading}): ${pitchTypeLabel(downstep, contour.length)}`
    : `Trọng âm cao độ ${contourReading}: ${pitchTypeLabel(downstep, contour.length)}`;

  return (
    <span
      data-ocid={ocid}
      aria-label={ariaLabel}
      className={cn(
        "inline-flex items-center gap-1 rounded-md border border-border bg-muted/60 px-2 py-0.5 text-xs text-foreground",
        className,
      )}
    >
      {isDictForm && (
        <span className="text-[11px] font-medium text-muted-foreground">
          Dạng từ điển · {dictWord}
        </span>
      )}
      <span lang="ja" className="inline-flex items-baseline font-jp-sans">
        {contour.map((point, index) => (
          <span
            key={`${point.mora}-${index}`}
            className={cn(
              "inline-block px-px leading-snug",
              point.high
                ? "border-t-2 border-primary pt-0.5"
                : "border-b border-muted-foreground/40 pb-0.5",
              point.dropAfter && "border-r-2 border-primary pr-0.5",
            )}
          >
            {point.mora}
          </span>
        ))}
      </span>
      <span className="text-[11px] font-medium tabular-nums text-muted-foreground">
        [{downstep}]
      </span>
    </span>
  );
}
