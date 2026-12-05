import { computePitchContour } from "@/core/audio/pitch";
import { cn } from "@/lib/utils";

export interface PitchBadgeProps {
  reading: string;
  downstep: number;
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
  ocid = "audio.pitch_badge",
  className,
}: PitchBadgeProps) {
  const contour = computePitchContour(reading, downstep);
  if (contour.length === 0) return null;

  return (
    <span
      data-ocid={ocid}
      aria-label={`Trọng âm cao độ ${reading}: ${pitchTypeLabel(downstep, contour.length)}`}
      className={cn(
        "inline-flex items-center gap-1 rounded-md border border-border bg-muted/60 px-2 py-0.5 text-xs text-foreground",
        className,
      )}
    >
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
