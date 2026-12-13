import { TORII_GATES } from "@/scene/corridorMap";
import { useCorridorRoute } from "@/scene/corridorRouteStore";
import { Link } from "@tanstack/react-router";

export interface CorridorGateRailProps {
  onPrefetch?: (to: string) => void;
}

/**
 * Sakura Kairō 10-gate vertical corridor rail (desktop left edge).
 * Highlights the chosen destination immediately while showing a live vermilion
 * passing marker as the camera walks sequentially through intermediate gates.
 */
export function CorridorGateRail({ onPrefetch }: CorridorGateRailProps) {
  const {
    originGateIndex,
    targetGateIndex,
    passingGateIndex,
    crossedGateIndices,
    travelPhase,
  } = useCorridorRoute();
  const isMoving = travelPhase !== "idle";

  return (
    <nav
      aria-label="Hành lang 10 cổng Torii"
      data-ocid="corridor.rail"
      data-travel-phase={travelPhase}
      data-origin-gate-index={originGateIndex}
      data-passing-gate-index={passingGateIndex}
      className="print:hidden washi-control-bar fixed left-3 top-[7.25rem] z-30 hidden w-[10.5rem] flex-col rounded-2xl border p-1.5 shadow-subtle desktop-blur-safe lg:flex"
    >
      <ol className="flex flex-col gap-0.5">
        {TORII_GATES.map((gate) => {
          const isTarget = targetGateIndex === gate.index;
          const isPassing = isMoving && passingGateIndex === gate.index;
          const isPassed = isMoving && crossedGateIndices.includes(gate.index);

          return (
            <li key={gate.id}>
              <Link
                to={gate.path}
                data-ocid={`corridor.rail.gate.${gate.index}`}
                data-gate-index={gate.index}
                data-target={isTarget ? "true" : undefined}
                data-passing={isPassing ? "true" : undefined}
                data-passed={isPassed ? "true" : undefined}
                aria-current={isTarget ? "page" : undefined}
                onMouseEnter={() => onPrefetch?.(gate.path)}
                onFocus={() => onPrefetch?.(gate.path)}
                className={`group relative flex min-h-9 items-center gap-2 rounded-xl px-2 py-1 text-xs font-medium transition-smooth focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  isTarget
                    ? "bg-secondary font-semibold text-primary"
                    : isPassing
                      ? "bg-accent/20 font-medium text-foreground"
                      : "text-foreground/85 hover:bg-secondary hover:text-foreground"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`flex size-6 shrink-0 items-center justify-center rounded-md border text-[11px] font-jp leading-none transition-smooth ${
                    isPassing
                      ? "border-accent bg-accent text-accent-foreground"
                      : isTarget
                        ? "border-primary bg-primary text-primary-foreground"
                        : isPassed
                          ? "border-accent/60 bg-card text-foreground"
                          : "border-border bg-card text-foreground group-hover:border-primary/50"
                  }`}
                >
                  {gate.hengaku}
                </span>
                <span className="min-w-0 flex-1 truncate">{gate.labelVi}</span>
                <span
                  aria-hidden="true"
                  className={`tabular-nums text-[10px] ${
                    isPassing
                      ? "font-semibold text-accent"
                      : isTarget
                        ? "font-semibold text-primary"
                        : "text-muted-foreground"
                  }`}
                >
                  {gate.number}
                </span>
              </Link>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
