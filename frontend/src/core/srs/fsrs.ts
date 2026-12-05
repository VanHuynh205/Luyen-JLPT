import type { Level } from "../content/types";
import type { SrsCardRecord, SrsCardType, SrsRating, SrsState } from "./types";

export const FSRS5_DEFAULT_WEIGHTS = [
  0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575,
  0.1192, 1.01925, 1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655,
  0.6621,
] as const;

const REQUEST_RETENTION = 0.9;
const MAX_INTERVAL_DAYS = 36_500;
const MAX_STABILITY = 100_000;
const MIN_STABILITY = 0.1;
const MAX_COUNTER = 100_000;
const DECAY = -0.5;
const FACTOR = 19 / 81;
const AGAIN_MINUTES = 10;
const MS_PER_DAY = 86_400_000;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function roundMetric(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function initStability(rating: SrsRating): number {
  return clamp(FSRS5_DEFAULT_WEIGHTS[rating - 1], MIN_STABILITY, MAX_STABILITY);
}

function initDifficulty(rating: SrsRating): number {
  const w = FSRS5_DEFAULT_WEIGHTS;
  return clamp(w[4] - Math.exp(w[5] * (rating - 1)) + 1, 1, 10);
}

function nextDifficulty(difficulty: number, rating: SrsRating): number {
  const w = FSRS5_DEFAULT_WEIGHTS;
  const d0 = initDifficulty(4);
  const deltaD = -w[6] * (rating - 3);
  const damped = difficulty + (deltaD * (10 - difficulty)) / 9;
  const reverted = w[7] * d0 + (1 - w[7]) * damped;
  return clamp(reverted, 1, 10);
}

function forgettingCurve(elapsedDays: number, stability: number): number {
  const s = Math.max(MIN_STABILITY, stability);
  return (1 + (FACTOR * Math.max(0, elapsedDays)) / s) ** DECAY;
}

function nextIntervalDays(stability: number): number {
  const raw =
    (Math.max(MIN_STABILITY, stability) / FACTOR) *
    (REQUEST_RETENTION ** (1 / DECAY) - 1);
  return clamp(Math.round(raw), 1, MAX_INTERVAL_DAYS);
}

function shortTermStability(stability: number, rating: SrsRating): number {
  const w = FSRS5_DEFAULT_WEIGHTS;
  const base = Math.max(MIN_STABILITY, stability);
  return clamp(
    base * Math.exp(w[17] * (rating - 3 + w[18])),
    MIN_STABILITY,
    MAX_STABILITY,
  );
}

function nextRecallStability(
  difficulty: number,
  stability: number,
  retrievability: number,
  rating: SrsRating,
): number {
  const w = FSRS5_DEFAULT_WEIGHTS;
  const hardPenalty = rating === 2 ? w[15] : 1;
  const easyBonus = rating === 4 ? w[16] : 1;
  const s = Math.max(MIN_STABILITY, stability);
  const growth =
    Math.exp(w[8]) *
    (11 - difficulty) *
    s ** -w[9] *
    (Math.exp(w[10] * (1 - retrievability)) - 1) *
    hardPenalty *
    easyBonus;
  return clamp(s * (1 + growth), MIN_STABILITY, MAX_STABILITY);
}

function nextForgetStability(
  difficulty: number,
  stability: number,
  retrievability: number,
): number {
  const w = FSRS5_DEFAULT_WEIGHTS;
  const s = Math.max(MIN_STABILITY, stability);
  const value =
    w[11] *
    difficulty ** -w[12] *
    ((s + 1) ** w[13] - 1) *
    Math.exp(w[14] * (1 - retrievability));
  return clamp(Math.min(value, s), MIN_STABILITY, MAX_STABILITY);
}

export function createEmptyCard(
  owner: string,
  level: Level,
  cardType: SrsCardType,
  itemId: string,
  nowIso = new Date().toISOString(),
): SrsCardRecord {
  return {
    owner,
    level,
    cardType,
    itemId,
    state: 0,
    stability: 0,
    difficulty: 0,
    reps: 0,
    lapses: 0,
    dueAt: nowIso,
    lastReviewAt: null,
    updatedAt: nowIso,
  };
}

export function formatIntervalVi(intervalDays: number): string {
  if (!Number.isFinite(intervalDays) || intervalDays <= 0) {
    return `${AGAIN_MINUTES} phút`;
  }
  if (intervalDays < 1 / 24) {
    return `${Math.max(1, Math.round(intervalDays * 1440))} phút`;
  }
  if (intervalDays < 1) {
    return `${Math.max(1, Math.round(intervalDays * 24))} giờ`;
  }
  if (intervalDays < 30) {
    return `${Math.round(intervalDays)} ngày`;
  }
  if (intervalDays < 365) {
    return `${Math.max(1, Math.round(intervalDays / 30))} tháng`;
  }
  return `${Math.max(1, Math.round(intervalDays / 365))} năm`;
}

export function scheduleCard(
  card: SrsCardRecord,
  rating: SrsRating,
  nowIso: string,
): { card: SrsCardRecord; intervalDays: number } {
  const nowMs = Date.parse(nowIso);
  const lastMs = card.lastReviewAt ? Date.parse(card.lastReviewAt) : nowMs;
  const elapsedDays = Number.isFinite(nowMs - lastMs)
    ? Math.max(0, (nowMs - lastMs) / MS_PER_DAY)
    : 0;

  let state: SrsState = card.state;
  let stability = card.stability;
  let difficulty = card.difficulty;
  let lapses = card.lapses;
  let intervalDays: number;

  if (card.state === 0) {
    stability = initStability(rating);
    difficulty = initDifficulty(rating);
    if (rating === 1) {
      state = 1;
      intervalDays = AGAIN_MINUTES / 1440;
    } else if (rating === 2) {
      state = 1;
      intervalDays = Math.max(0.5, nextIntervalDays(stability));
    } else {
      state = 2;
      intervalDays = nextIntervalDays(stability);
    }
  } else if (card.state === 1 || card.state === 3) {
    const baseStability = Math.max(MIN_STABILITY, stability);
    const baseDifficulty = clamp(difficulty || initDifficulty(3), 1, 10);
    difficulty = nextDifficulty(baseDifficulty, rating);
    stability = shortTermStability(baseStability, rating);
    if (rating === 1) {
      state = card.state;
      intervalDays = AGAIN_MINUTES / 1440;
    } else if (rating === 2) {
      state = card.state;
      intervalDays = Math.max(0.5, nextIntervalDays(stability));
    } else if (rating === 3) {
      state = 2;
      intervalDays = nextIntervalDays(stability);
    } else {
      state = 2;
      const goodInterval = nextIntervalDays(
        shortTermStability(baseStability, 3),
      );
      intervalDays = clamp(
        Math.max(nextIntervalDays(stability), goodInterval + 1),
        1,
        MAX_INTERVAL_DAYS,
      );
    }
  } else {
    const baseStability = Math.max(MIN_STABILITY, stability);
    const baseDifficulty = clamp(difficulty || initDifficulty(3), 1, 10);
    const retrievability = forgettingCurve(elapsedDays, baseStability);
    difficulty = nextDifficulty(baseDifficulty, rating);

    if (rating === 1) {
      state = 3;
      lapses = Math.min(MAX_COUNTER, lapses + 1);
      stability = nextForgetStability(
        difficulty,
        baseStability,
        retrievability,
      );
      intervalDays = AGAIN_MINUTES / 1440;
    } else {
      state = 2;
      stability =
        elapsedDays < 1
          ? shortTermStability(baseStability, rating)
          : nextRecallStability(
              difficulty,
              baseStability,
              retrievability,
              rating,
            );
      intervalDays = nextIntervalDays(stability);
    }
  }

  const safeStability = roundMetric(
    clamp(stability, MIN_STABILITY, MAX_STABILITY),
  );
  const safeDifficulty = roundMetric(clamp(difficulty, 1, 10));
  const safeReps = Math.min(MAX_COUNTER, Math.max(0, card.reps + 1));
  const safeLapses = Math.min(MAX_COUNTER, Math.max(0, lapses));
  const dueAt = new Date(
    nowMs + Math.round(intervalDays * MS_PER_DAY),
  ).toISOString();

  return {
    intervalDays,
    card: {
      ...card,
      state,
      stability: safeStability,
      difficulty: safeDifficulty,
      reps: safeReps,
      lapses: safeLapses,
      dueAt,
      lastReviewAt: nowIso,
      updatedAt: nowIso,
    },
  };
}

export function previewIntervals(
  card: SrsCardRecord,
  nowIso: string,
): Record<SrsRating, { intervalDays: number; labelVi: string }> {
  const ratings: SrsRating[] = [1, 2, 3, 4];
  const entries = ratings.map((rating) => {
    const { intervalDays } = scheduleCard(card, rating, nowIso);
    return [rating, { intervalDays, labelVi: formatIntervalVi(intervalDays) }];
  });
  return Object.fromEntries(entries) as Record<
    SrsRating,
    { intervalDays: number; labelVi: string }
  >;
}
