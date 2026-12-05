import type { Level } from "../content/types";
import type { SrsCardRecord } from "./types";

const MS_PER_DAY = 86_400_000;

export function seedCardFromLegacyStatus(row: {
  owner: string;
  level: Level;
  id: string;
  known: boolean;
  updatedAt: string;
}): SrsCardRecord {
  const baseMs = Date.parse(row.updatedAt);
  const safeMs = Number.isFinite(baseMs) ? baseMs : Date.now();
  const baseIso = new Date(safeMs).toISOString();

  if (row.known) {
    return {
      owner: row.owner,
      level: row.level,
      cardType: "vocab",
      itemId: row.id,
      state: 2,
      stability: 7,
      difficulty: 5,
      reps: 1,
      lapses: 0,
      dueAt: new Date(safeMs + 7 * MS_PER_DAY).toISOString(),
      lastReviewAt: baseIso,
      updatedAt: baseIso,
    };
  }

  return {
    owner: row.owner,
    level: row.level,
    cardType: "vocab",
    itemId: row.id,
    state: 1,
    stability: 0.4,
    difficulty: 6.5,
    reps: 1,
    lapses: 0,
    dueAt: baseIso,
    lastReviewAt: baseIso,
    updatedAt: baseIso,
  };
}
