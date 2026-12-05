import {
  type StrokeMatcherClient,
  createStrokeMatcherClient,
} from "@/adapters/kanji-worker/strokeMatcherClient";
import { Button } from "@/components/ui/button";
import {
  type KanjiMatchCandidate,
  type KanjiVgEntry,
  MAX_KANJI_STROKES,
} from "@/core/kanji/kanjivgTypes";
import {
  type DrawnStroke,
  MAX_POINTS_PER_STROKE,
  normalizeDrawnStrokes,
} from "@/core/kanji/strokeMatcher";
import { Check, Eraser, Undo2 } from "lucide-react";
import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

export interface GenkoyoshiCanvasProps {
  mode: "trace" | "freehand";
  guideEntry?: KanjiVgEntry | null;
  onSelectCandidate?: (kanji: string) => void;
  onTraceChecked?: (result: {
    passed: boolean;
    matchedStrokes: number;
    totalStrokes: number;
  }) => void;
}

const CANVAS_CSS_SIZE = 240;

export function appendPointCapped(
  stroke: DrawnStroke,
  point: [number, number],
): DrawnStroke {
  if (stroke.length < MAX_POINTS_PER_STROKE) {
    return [...stroke, point];
  }
  // Subsample evenly to stay within 500 points without losing stroke shape
  const kept: DrawnStroke = [];
  for (let i = 0; i < stroke.length; i += 2) {
    kept.push(stroke[i]);
  }
  if (kept.length < MAX_POINTS_PER_STROKE) {
    kept.push(point);
  }
  return kept;
}

export function appendStrokeCapped(
  strokes: DrawnStroke[],
  nextStroke: DrawnStroke,
): { strokes: DrawnStroke[]; capped: boolean } {
  if (strokes.length >= MAX_KANJI_STROKES) {
    return { strokes, capped: true };
  }
  return { strokes: [...strokes, nextStroke], capped: false };
}

function drawStrokesOnCanvas(
  canvas: HTMLCanvasElement,
  strokes: readonly DrawnStroke[],
  activeStroke: DrawnStroke | null,
) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
  const target = Math.round(CANVAS_CSS_SIZE * dpr);
  if (canvas.width !== target || canvas.height !== target) {
    canvas.width = target;
    canvas.height = target;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, CANVAS_CSS_SIZE, CANVAS_CSS_SIZE);

  // Genkoyoshi cross guide lines at 10% opacity
  ctx.save();
  ctx.strokeStyle = "rgba(100, 100, 100, 0.14)";
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(CANVAS_CSS_SIZE / 2, 0);
  ctx.lineTo(CANVAS_CSS_SIZE / 2, CANVAS_CSS_SIZE);
  ctx.moveTo(0, CANVAS_CSS_SIZE / 2);
  ctx.lineTo(CANVAS_CSS_SIZE, CANVAS_CSS_SIZE / 2);
  ctx.stroke();
  ctx.restore();

  const all = activeStroke ? [...strokes, activeStroke] : strokes;
  ctx.save();
  ctx.strokeStyle = "currentColor";
  // Resolve foreground color for dark/light themes
  const computedColor =
    typeof window !== "undefined"
      ? window.getComputedStyle(canvas).color
      : "#111111";
  ctx.strokeStyle = computedColor || "#111111";
  ctx.lineWidth = 5;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  for (const stroke of all) {
    if (stroke.length === 0) continue;
    ctx.beginPath();
    ctx.moveTo(stroke[0][0], stroke[0][1]);
    if (stroke.length === 1) {
      ctx.lineTo(stroke[0][0] + 0.1, stroke[0][1] + 0.1);
    } else {
      for (let i = 1; i < stroke.length; i++) {
        ctx.lineTo(stroke[i][0], stroke[i][1]);
      }
    }
    ctx.stroke();
  }
  ctx.restore();
}

export function GenkoyoshiCanvas({
  mode,
  guideEntry,
  onSelectCandidate,
  onTraceChecked,
}: GenkoyoshiCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const clientRef = useRef<StrokeMatcherClient | null>(null);
  const activeStrokeRef = useRef<DrawnStroke | null>(null);
  const activePointerIdRef = useRef<number | null>(null);

  const [strokes, setStrokes] = useState<DrawnStroke[]>([]);
  const [strokeCapped, setStrokeCapped] = useState(false);
  const [candidates, setCandidates] = useState<KanjiMatchCandidate[]>([]);
  const [recognizing, setRecognizing] = useState(false);
  const [recognizeError, setRecognizeError] = useState<string | null>(null);
  const [traceFeedback, setTraceFeedback] = useState<string | null>(null);

  // Lazy client creation only when freehand mode needs recognition; terminate on unmount
  useEffect(() => {
    return () => {
      clientRef.current?.terminate();
      clientRef.current = null;
    };
  }, []);

  const redraw = useCallback(
    (nextStrokes: readonly DrawnStroke[], active: DrawnStroke | null) => {
      if (canvasRef.current) {
        drawStrokesOnCanvas(canvasRef.current, nextStrokes, active);
      }
    },
    [],
  );

  useEffect(() => {
    redraw(strokes, activeStrokeRef.current);
  }, [strokes, redraw]);

  // Debounced freehand recognition (180ms after pointerup)
  useEffect(() => {
    if (mode !== "freehand") return;
    if (strokes.length === 0) {
      setCandidates([]);
      setRecognizeError(null);
      setRecognizing(false);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setRecognizing(true);
      setRecognizeError(null);
      try {
        if (!clientRef.current) {
          clientRef.current = createStrokeMatcherClient();
        }
        const results = await clientRef.current.recognize(strokes, 10);
        if (!cancelled) {
          setCandidates(results);
        }
      } catch (err) {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : "";
          if (!/superseded|terminated/i.test(msg)) {
            setRecognizeError("Không thể nhận dạng nét viết. Hãy thử lại.");
          }
        }
      } finally {
        if (!cancelled) {
          setRecognizing(false);
        }
      }
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [mode, strokes]);

  const toCanvasPoint = (
    event: ReactPointerEvent<HTMLCanvasElement>,
  ): [number, number] => {
    const rect = event.currentTarget.getBoundingClientRect();
    const scaleX = rect.width > 0 ? CANVAS_CSS_SIZE / rect.width : 1;
    const scaleY = rect.height > 0 ? CANVAS_CSS_SIZE / rect.height : 1;
    return [
      (event.clientX - rect.left) * scaleX,
      (event.clientY - rect.top) * scaleY,
    ];
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (strokes.length >= MAX_KANJI_STROKES) {
      setStrokeCapped(true);
      return;
    }
    event.preventDefault();
    if (typeof event.currentTarget.setPointerCapture === "function") {
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Ignore synthetic pointer events in headless tests
      }
    }
    activePointerIdRef.current = event.pointerId;
    const pt = toCanvasPoint(event);
    activeStrokeRef.current = [pt];
    setTraceFeedback(null);
    redraw(strokes, activeStrokeRef.current);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (
      activePointerIdRef.current !== event.pointerId ||
      !activeStrokeRef.current
    ) {
      return;
    }
    event.preventDefault();
    const pt = toCanvasPoint(event);
    activeStrokeRef.current = appendPointCapped(activeStrokeRef.current, pt);
    redraw(strokes, activeStrokeRef.current);
  };

  const finishStroke = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (
      activePointerIdRef.current !== event.pointerId ||
      !activeStrokeRef.current
    ) {
      return;
    }
    const completed = activeStrokeRef.current;
    activeStrokeRef.current = null;
    activePointerIdRef.current = null;

    setStrokes((prev) => {
      const next = appendStrokeCapped(prev, completed);
      if (next.capped) setStrokeCapped(true);
      return next.strokes;
    });
  };

  const handleUndo = () => {
    setStrokeCapped(false);
    setTraceFeedback(null);
    setStrokes((prev) => prev.slice(0, -1));
  };

  const handleClear = () => {
    activeStrokeRef.current = null;
    activePointerIdRef.current = null;
    setStrokeCapped(false);
    setTraceFeedback(null);
    setCandidates([]);
    setRecognizeError(null);
    setStrokes([]);
  };

  const handleCheckTrace = () => {
    if (!guideEntry || strokes.length === 0) return;
    try {
      const normalized = normalizeDrawnStrokes(strokes);
      const totalStrokes = guideEntry.strokeCount;
      const diff = Math.abs(normalized.length - totalStrokes);
      const matchedStrokes = Math.min(normalized.length, totalStrokes);
      const passed = diff <= 1;
      setTraceFeedback(
        passed
          ? `Tốt lắm! Bạn đã vẽ ${normalized.length}/${totalStrokes} nét.`
          : `Chữ này có ${totalStrokes} nét (bạn đã vẽ ${normalized.length} nét). Hãy thử vẽ lại nhé.`,
      );
      onTraceChecked?.({ passed, matchedStrokes, totalStrokes });
    } catch {
      setTraceFeedback("Nét vẽ chưa hợp lệ, vui lòng xóa và thử lại.");
    }
  };

  return (
    <div className="flex flex-col items-center gap-3">
      <div
        className="relative overflow-hidden rounded-xl border border-border bg-card shadow-sm"
        style={{ width: CANVAS_CSS_SIZE, height: CANVAS_CSS_SIZE }}
      >
        {mode === "trace" && guideEntry ? (
          <svg
            viewBox="0 0 109 109"
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 h-full w-full text-muted-foreground/25"
          >
            <g
              fill="none"
              stroke="currentColor"
              strokeWidth="4"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              {guideEntry.strokes.map((stroke) => (
                <path key={`trace-ghost-${stroke.order}`} d={stroke.d} />
              ))}
            </g>
          </svg>
        ) : null}
        <canvas
          ref={canvasRef}
          width={CANVAS_CSS_SIZE}
          height={CANVAS_CSS_SIZE}
          data-testid="kanji.genkoyoshi.canvas"
          data-ocid="kanji.genkoyoshi.canvas"
          aria-label={
            mode === "trace"
              ? "Khung giấy Genkoyoshi tập đồ chữ Kanji"
              : "Khung giấy Genkoyoshi vẽ tay tìm chữ Kanji"
          }
          style={{
            touchAction: "none",
            width: CANVAS_CSS_SIZE,
            height: CANVAS_CSS_SIZE,
          }}
          className="relative z-10 block cursor-crosshair text-foreground"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishStroke}
          onPointerCancel={finishStroke}
        />
      </div>

      <p className="text-xs text-muted-foreground" aria-live="polite">
        {strokeCapped
          ? `Đã đạt giới hạn ${strokes.length} / ${MAX_KANJI_STROKES} nét.`
          : `${strokes.length} / ${MAX_KANJI_STROKES} nét`}
      </p>

      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleUndo}
          disabled={strokes.length === 0}
          className="min-h-11 gap-1.5"
          data-ocid="kanji.genkoyoshi.undo_button"
        >
          <Undo2 className="h-4 w-4" aria-hidden="true" />
          Hoàn tác
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleClear}
          disabled={strokes.length === 0}
          className="min-h-11 gap-1.5"
          data-ocid="kanji.genkoyoshi.clear_button"
        >
          <Eraser className="h-4 w-4" aria-hidden="true" />
          Xóa
        </Button>
        {mode === "trace" && guideEntry ? (
          <Button
            type="button"
            size="sm"
            onClick={handleCheckTrace}
            disabled={strokes.length === 0}
            className="min-h-11 gap-1.5"
            data-ocid="kanji.genkoyoshi.check_button"
          >
            <Check className="h-4 w-4" aria-hidden="true" />
            Kiểm tra
          </Button>
        ) : null}
      </div>

      {traceFeedback ? (
        <p
          className="text-center text-sm font-medium text-foreground"
          aria-live="polite"
        >
          {traceFeedback}
        </p>
      ) : null}

      {mode === "freehand" ? (
        <div
          className="w-full max-w-md space-y-2"
          data-ocid="kanji.genkoyoshi.candidates"
        >
          {recognizing ? (
            <p className="text-center text-xs text-muted-foreground">
              Đang nhận dạng nét vẽ ngoại tuyến…
            </p>
          ) : recognizeError ? (
            <p className="text-center text-xs text-destructive">
              {recognizeError}
            </p>
          ) : candidates.length > 0 ? (
            <div className="flex flex-wrap justify-center gap-2">
              {candidates.map((cand) => (
                <Button
                  key={cand.kanji}
                  type="button"
                  variant="outline"
                  onClick={() => onSelectCandidate?.(cand.kanji)}
                  className="min-h-11 min-w-11 px-3 font-jp text-xl"
                  lang="ja"
                  data-ocid={`kanji.genkoyoshi.candidate.${cand.kanji}`}
                >
                  {cand.kanji}
                </Button>
              ))}
            </div>
          ) : strokes.length > 0 ? (
            <p className="text-center text-xs text-muted-foreground">
              Chưa tìm thấy chữ khớp. Hãy tải gói dữ liệu KanjiVG trong mục Tài
              khoản nếu chưa cài đặt.
            </p>
          ) : (
            <p className="text-center text-xs text-muted-foreground">
              Vẽ chữ Kanji vào khung giấy để tìm kiếm hoàn toàn ngoại tuyến.
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}
