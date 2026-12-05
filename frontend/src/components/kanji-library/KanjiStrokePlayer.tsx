import { Button } from "@/components/ui/button";
import type { KanjiVgEntry } from "@/core/kanji/kanjivgTypes";
import { useMotionPreference } from "@/hooks/useMotionPreference";
import { Hash, Play, RotateCcw, StepForward } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

export interface KanjiStrokePlayerProps {
  entry: KanjiVgEntry;
  initialVisibleStrokes?: number;
}

export function nextStrokeStep(current: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(total, Math.max(0, current) + 1);
}

function parseStartPoint(d: string): [number, number] | null {
  const match =
    /^\s*[Mm]\s*([-+]?(?:\d+\.?\d*|\.\d+))[\s,]+([-+]?(?:\d+\.?\d*|\.\d+))/.exec(
      d,
    );
  if (!match) return null;
  const x = Number.parseFloat(match[1]);
  const y = Number.parseFloat(match[2]);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return [x, y];
}

export function KanjiStrokePlayer({
  entry,
  initialVisibleStrokes,
}: KanjiStrokePlayerProps) {
  const { mode } = useMotionPreference();
  const reducedMotion = mode === "reduced";
  const total = entry.strokes.length;

  const [visibleCount, setVisibleCount] = useState<number>(
    initialVisibleStrokes ?? total,
  );
  const [playing, setPlaying] = useState(false);
  const [showNumbers, setShowNumbers] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset stroke player when switching kanji
  useEffect(() => {
    setVisibleCount(initialVisibleStrokes ?? total);
    setPlaying(false);
  }, [entry.kanji, total, initialVisibleStrokes]);

  useEffect(() => {
    if (!playing) return;
    if (visibleCount >= total) {
      setPlaying(false);
      return;
    }
    const timer = window.setTimeout(
      () => {
        setVisibleCount((prev) => nextStrokeStep(prev, total));
      },
      reducedMotion ? 160 : 520,
    );
    return () => window.clearTimeout(timer);
  }, [playing, visibleCount, total, reducedMotion]);

  const startPoints = useMemo(
    () => entry.strokes.map((stroke) => parseStartPoint(stroke.d)),
    [entry.strokes],
  );

  const handleReplay = () => {
    setVisibleCount(0);
    setPlaying(true);
  };

  const handleStep = () => {
    setPlaying(false);
    setVisibleCount((prev) =>
      prev >= total ? 1 : nextStrokeStep(prev, total),
    );
  };

  return (
    <div
      className="flex flex-col items-center gap-4"
      data-ocid="kanji_detail.stroke_player"
    >
      <div className="relative h-56 w-56 overflow-hidden rounded-xl border border-border/80 bg-card shadow-sm">
        <svg
          viewBox="0 0 109 109"
          className="h-full w-full"
          role="img"
          aria-label={`Thứ tự nét chữ ${entry.kanji} (${total} nét)`}
          lang="ja"
        >
          {/* Genkoyoshi / Washi cross guide lines */}
          <line
            x1="54.5"
            y1="0"
            x2="54.5"
            y2="109"
            stroke="currentColor"
            strokeOpacity="0.12"
            strokeWidth="0.75"
            strokeDasharray="3 3"
          />
          <line
            x1="0"
            y1="54.5"
            x2="109"
            y2="54.5"
            stroke="currentColor"
            strokeOpacity="0.12"
            strokeWidth="0.75"
            strokeDasharray="3 3"
          />

          {/* Faint ghost strokes */}
          <g
            fill="none"
            stroke="currentColor"
            strokeOpacity="0.14"
            strokeWidth="3.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            {entry.strokes.map((stroke) => (
              <path key={`ghost-${stroke.order}`} d={stroke.d} />
            ))}
          </g>

          {/* Active declarative sumi strokes */}
          <g
            fill="none"
            stroke="currentColor"
            strokeWidth="3.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            {entry.strokes.map((stroke, idx) => {
              const isVisible = idx < visibleCount;
              const isLatest = idx === visibleCount - 1;
              return (
                <path
                  key={`stroke-${stroke.order}`}
                  data-stroke-order={stroke.order}
                  d={stroke.d}
                  pathLength={1}
                  stroke={
                    isLatest && playing ? "hsl(var(--primary))" : "currentColor"
                  }
                  style={{
                    strokeDasharray: 1,
                    strokeDashoffset: isVisible ? 0 : 1,
                    opacity: isVisible ? 1 : 0,
                    transition: reducedMotion
                      ? "none"
                      : "stroke-dashoffset 0.42s ease-out, opacity 0.12s ease-out",
                  }}
                />
              );
            })}
          </g>

          {/* Optional stroke-order start-point numbers */}
          {showNumbers ? (
            <g className="select-none fill-primary font-mono text-[7px] font-bold">
              {entry.strokes.map((stroke, idx) => {
                const pt = startPoints[idx];
                if (!pt) return null;
                return (
                  <text
                    key={`num-${stroke.order}`}
                    x={Math.min(102, Math.max(4, pt[0] - 2))}
                    y={Math.min(104, Math.max(8, pt[1] + 2))}
                  >
                    {stroke.order}
                  </text>
                );
              })}
            </g>
          ) : null}
        </svg>
      </div>

      <p
        className="text-xs font-medium text-muted-foreground"
        aria-live="polite"
      >
        Nét {visibleCount} / {total}
      </p>

      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleReplay}
          className="min-h-11 gap-1.5"
          data-ocid="kanji_detail.stroke_replay_button"
        >
          {playing ? (
            <Play className="h-4 w-4" />
          ) : (
            <RotateCcw className="h-4 w-4" />
          )}
          Vẽ lại
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleStep}
          className="min-h-11 gap-1.5"
          data-ocid="kanji_detail.stroke_next_button"
        >
          <StepForward className="h-4 w-4" />
          Nét tiếp
        </Button>
        <Button
          type="button"
          variant={showNumbers ? "default" : "outline"}
          size="sm"
          onClick={() => setShowNumbers((prev) => !prev)}
          aria-pressed={showNumbers}
          className="min-h-11 gap-1.5"
          data-ocid="kanji_detail.stroke_numbers_button"
        >
          <Hash className="h-4 w-4" />
          Hiện số nét
        </Button>
      </div>
    </div>
  );
}
