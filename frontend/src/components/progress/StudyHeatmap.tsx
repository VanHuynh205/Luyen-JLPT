import type { HeatmapCell } from "@/core/progress/activity";
import { cn } from "@/lib/utils";

const LEVEL_CLASSES: Record<HeatmapCell["level"], string> = {
  0: "bg-muted border-border/60",
  1: "bg-primary/20 border-primary/25",
  2: "bg-primary/45 border-primary/40",
  3: "bg-primary/70 border-primary/65",
  4: "bg-primary border-primary",
};

function formatDateVi(dateKey: string): string {
  const [y, m, d] = dateKey.split("-");
  return `${d}/${m}/${y}`;
}

export function StudyHeatmap({ cells }: { cells: readonly HeatmapCell[] }) {
  const weeks: HeatmapCell[][] = [];
  for (let i = 0; i < cells.length; i += 7) {
    weeks.push(cells.slice(i, i + 7));
  }

  return (
    <section
      data-ocid="progress.heatmap"
      aria-labelledby="progress-heatmap-title"
      className="rounded-lg border bg-card p-5 shadow-subtle md:p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          id="progress-heatmap-title"
          className="text-lg font-semibold text-foreground"
        >
          Lịch học 12 tuần gần đây
        </h2>
        <div
          className="flex items-center gap-1 text-xs text-muted-foreground"
          aria-hidden="true"
        >
          <span>Ít</span>
          {([0, 1, 2, 3, 4] as const).map((level) => (
            <span
              key={level}
              className={cn(
                "inline-block size-3 rounded-[3px] border",
                LEVEL_CLASSES[level],
              )}
            />
          ))}
          <span>Nhiều</span>
        </div>
      </div>

      <div className="mt-4 overflow-x-auto pb-1">
        <div className="inline-grid grid-flow-col gap-1.5">
          {weeks.map((week, weekIdx) => (
            <div
              key={week[0]?.dateKey ?? weekIdx}
              className="grid grid-rows-7 gap-1.5"
            >
              {week.map((cell) => {
                const label = `${formatDateVi(cell.dateKey)}: ${cell.count} lượt ôn`;
                return (
                  <div
                    key={cell.dateKey}
                    data-heatmap-cell=""
                    data-level={cell.level}
                    title={label}
                    aria-label={label}
                    role="img"
                    className={cn(
                      "size-3.5 rounded-[3px] border transition-colors sm:size-4",
                      LEVEL_CLASSES[cell.level],
                    )}
                  />
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
