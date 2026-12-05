import {
  type KanjiMatchCandidate,
  MAX_KANJI_STROKES,
  type StrokeIndexEntry,
} from "./kanjivgTypes";

export const MAX_POINTS_PER_STROKE = 500;
export const WORKER_MATCH_TIMEOUT_MS = 2_000;

export type DrawnStroke = Array<[number, number]>;

const DEFAULT_SAMPLES = 16;
const MAX_TOP_K = 10;
const STROKE_COUNT_TOLERANCE = 2;
const NORM_DIAGONAL = 100 * Math.SQRT2;

function resampleStroke(
  points: ReadonlyArray<[number, number]>,
  count: number,
): number[][] {
  if (points.length === 1) {
    const [x, y] = points[0];
    return Array.from({ length: count }, () => [x, y]);
  }

  const cumulative: number[] = [0];
  for (let i = 1; i < points.length; i++) {
    const dx = points[i][0] - points[i - 1][0];
    const dy = points[i][1] - points[i - 1][1];
    cumulative.push(cumulative[i - 1] + Math.hypot(dx, dy));
  }

  const totalLen = cumulative[cumulative.length - 1] ?? 0;
  if (totalLen === 0) {
    const [x, y] = points[0];
    return Array.from({ length: count }, () => [x, y]);
  }

  const resampled: number[][] = [];
  let seg = 1;
  for (let i = 0; i < count; i++) {
    const target = count === 1 ? 0 : (i / (count - 1)) * totalLen;
    while (seg < cumulative.length - 1 && cumulative[seg] < target) {
      seg++;
    }
    const prevDist = cumulative[seg - 1] ?? 0;
    const nextDist = cumulative[seg] ?? totalLen;
    const span = nextDist - prevDist;
    const t = span > 0 ? (target - prevDist) / span : 0;
    const p0 = points[seg - 1];
    const p1 = points[seg];
    resampled.push([p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t]);
  }
  return resampled;
}

export function normalizeDrawnStrokes(
  strokes: DrawnStroke[],
  samplesPerStroke = DEFAULT_SAMPLES,
): number[][][] {
  if (strokes.length < 1 || strokes.length > MAX_KANJI_STROKES) {
    throw new Error(
      `Drawn strokes must be between 1 and ${MAX_KANJI_STROKES} (received ${strokes.length})`,
    );
  }

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (let s = 0; s < strokes.length; s++) {
    const stroke = strokes[s];
    if (stroke.length < 1 || stroke.length > MAX_POINTS_PER_STROKE) {
      throw new Error(
        `Stroke ${s + 1} must have between 1 and ${MAX_POINTS_PER_STROKE} points (received ${stroke.length})`,
      );
    }
    for (const [x, y] of stroke) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        throw new Error(`Stroke ${s + 1} contains non-finite coordinates`);
      }
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }

  const width = maxX - minX;
  const height = maxY - minY;
  const scaleSpan = Math.max(width, height, 1e-6);
  const scale = 100 / scaleSpan;
  const offsetX = (100 - width * scale) / 2;
  const offsetY = (100 - height * scale) / 2;

  return strokes.map((stroke) => {
    const scaled: Array<[number, number]> = stroke.map(([x, y]) => [
      (x - minX) * scale + offsetX,
      (y - minY) * scale + offsetY,
    ]);
    return resampleStroke(scaled, samplesPerStroke);
  });
}

function strokeDistance(a: number[][], b: number[][]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 1;

  let sum = 0;
  for (let i = 0; i < len; i++) {
    sum += Math.hypot(a[i][0] - b[i][0], a[i][1] - b[i][1]);
  }
  const meanDist = sum / len;

  const startDist = Math.hypot(a[0][0] - b[0][0], a[0][1] - b[0][1]);
  const endDist = Math.hypot(
    a[len - 1][0] - b[len - 1][0],
    a[len - 1][1] - b[len - 1][1],
  );
  const anchorDist = (startDist + endDist) / 2;

  return (0.7 * meanDist + 0.3 * anchorDist) / NORM_DIAGONAL;
}

export function matchKanjiStrokes(
  drawn: DrawnStroke[],
  index: readonly StrokeIndexEntry[],
  topK = MAX_TOP_K,
): KanjiMatchCandidate[] {
  const normalizedDrawn = normalizeDrawnStrokes(drawn, DEFAULT_SAMPLES);
  const drawnCount = normalizedDrawn.length;
  const limit = Math.min(Math.max(1, Math.floor(topK)), MAX_TOP_K);

  const candidates: KanjiMatchCandidate[] = [];

  for (const entry of index) {
    const diff = Math.abs(entry.strokeCount - drawnCount);
    if (diff > STROKE_COUNT_TOLERANCE || entry.vectors.length === 0) {
      continue;
    }

    const pairCount = Math.min(drawnCount, entry.vectors.length);
    let orderedSum = 0;
    for (let i = 0; i < pairCount; i++) {
      orderedSum += strokeDistance(normalizedDrawn[i], entry.vectors[i]);
    }
    const orderedDist = orderedSum / pairCount;

    let forwardSum = 0;
    for (const u of normalizedDrawn) {
      let best = Number.POSITIVE_INFINITY;
      for (const v of entry.vectors) {
        const d = strokeDistance(u, v);
        if (d < best) best = d;
      }
      forwardSum += best;
    }
    let backwardSum = 0;
    for (const v of entry.vectors) {
      let best = Number.POSITIVE_INFINITY;
      for (const u of normalizedDrawn) {
        const d = strokeDistance(u, v);
        if (d < best) best = d;
      }
      backwardSum += best;
    }
    const relaxedDist =
      (forwardSum / drawnCount + backwardSum / entry.vectors.length) / 2;

    const countPenalty = diff / Math.max(entry.strokeCount, drawnCount, 1);
    const totalDist =
      0.65 * orderedDist + 0.25 * relaxedDist + 0.1 * countPenalty;
    const score = Math.max(0, Math.min(1, 1 - totalDist));

    candidates.push({
      kanji: entry.kanji,
      score,
      strokeCount: entry.strokeCount,
    });
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates.slice(0, limit);
}
