import type { Level } from "../content/types";

export const SRS_CARD_TYPES = ["vocab", "kanji", "compound", "cloze"] as const;
export type SrsCardType = (typeof SRS_CARD_TYPES)[number];

/** 0 = New, 1 = Learning, 2 = Review, 3 = Relearning */
export type SrsState = 0 | 1 | 2 | 3;

/** 1 = Again (Quên), 2 = Hard (Khó), 3 = Good (Tốt), 4 = Easy (Dễ) */
export type SrsRating = 1 | 2 | 3 | 4;

export interface SrsCardRecord {
  owner: string;
  level: Level;
  cardType: SrsCardType;
  itemId: string;
  state: SrsState;
  stability: number;
  difficulty: number;
  reps: number;
  lapses: number;
  dueAt: string;
  lastReviewAt: string | null;
  updatedAt: string;
}

export interface SrsReviewRecord {
  id: string;
  owner: string;
  level: Level;
  cardType: SrsCardType;
  itemId: string;
  rating: SrsRating;
  stateBefore: SrsState;
  stateAfter: SrsState;
  stabilityAfter: number;
  difficultyAfter: number;
  durationMs: number;
  reviewedAt: string;
}
