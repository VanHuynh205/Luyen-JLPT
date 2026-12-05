import { describe, expect, it } from "vitest";
import { seedCardFromLegacyStatus } from "./migration";
import { validateSrsCard } from "./validate";

describe("seedCardFromLegacyStatus", () => {
  it("seeds legacy known=true card into Review state due +7 days and known=false into Learning due immediately", () => {
    const known = seedCardFromLegacyStatus({
      owner: "u1",
      level: "n4",
      id: "vocab-1",
      known: true,
      updatedAt: "2026-11-20T00:00:00.000Z",
    });
    expect(known.state).toBe(2);
    expect(known.stability).toBe(7);
    expect(known.dueAt).toBe("2026-11-27T00:00:00.000Z");
    expect(known.lastReviewAt).toBe("2026-11-20T00:00:00.000Z");
    expect(known.reps).toBe(1);
    expect(() => validateSrsCard(known)).not.toThrow();

    const unknown = seedCardFromLegacyStatus({
      owner: "u1",
      level: "n4",
      id: "vocab-2",
      known: false,
      updatedAt: "2026-11-20T00:00:00.000Z",
    });
    expect(unknown.state).toBe(1);
    expect(unknown.dueAt).toBe("2026-11-20T00:00:00.000Z");
    expect(unknown.reps).toBe(1);
    expect(() => validateSrsCard(unknown)).not.toThrow();
  });
});
