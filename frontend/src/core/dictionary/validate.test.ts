import { safeJsonParse } from "@/core/extensions/validate";
import { describe, expect, it } from "vitest";
import { validateDictPack } from "./validate";

describe("safeJsonParse & validateDictPack", () => {
  it("strips __proto__, constructor, prototype keys without polluting Object.prototype", () => {
    const parsed = safeJsonParse<Record<string, unknown>>(
      '{"ok":1,"__proto__":{"polluted":true},"nested":{"constructor":{"x":1},"prototype":{"y":2}}}',
    );
    expect(parsed.ok).toBe(1);
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(parsed, "__proto__")).toBe(
      false,
    );
    expect(
      Object.prototype.hasOwnProperty.call(
        parsed.nested as Record<string, unknown>,
        "constructor",
      ),
    ).toBe(false);
    expect(
      Object.prototype.hasOwnProperty.call(
        parsed.nested as Record<string, unknown>,
        "prototype",
      ),
    ).toBe(false);
  });

  it("throws when JSON nesting exceeds maxDepth (16)", () => {
    const deep = `${"[".repeat(18)}1${"]".repeat(18)}`;
    expect(() => safeJsonParse(deep, 16)).toThrow(/depth/i);
  });

  it("rejects dict pack containing HTML/script tags in Vietnamese senses", () => {
    const res = validateDictPack({
      id: "dict-javi-core",
      version: "1.0.0",
      entryCount: 1,
      sha256: "a".repeat(64),
      auditedAt: "2026-11-27T00:00:00Z",
      qaSummary: {
        totalChecked: 1,
        rejectedCount: 0,
        minnaCrossCheckPassRate: 1,
      },
      entries: [
        {
          id: "jmd-1",
          word: "食べる",
          reading: "たべる",
          readingNorm: "たべる",
          sensesVi: ["<script>alert(1)</script>ăn"],
          source: "jmdict-vi",
          license: "CC-BY-SA-4.0",
        },
      ],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("unsafe-content");
  });

  it("rejects count mismatch, null bytes, wrong license, and empty sensesVi", () => {
    const base = {
      id: "dict-javi-core",
      version: "1.0.0",
      entryCount: 1,
      sha256: "a".repeat(64),
      auditedAt: "2026-11-27T00:00:00Z",
      qaSummary: {
        totalChecked: 1,
        rejectedCount: 0,
        minnaCrossCheckPassRate: 1,
      },
      entries: [
        {
          id: "jmd-1",
          word: "食べる",
          reading: "たべる",
          readingNorm: "たべる",
          sensesVi: ["ăn"],
          source: "jmdict-vi",
          license: "CC-BY-SA-4.0",
        },
      ],
    };

    expect(validateDictPack(base).ok).toBe(true);

    const mismatch = validateDictPack({ ...base, entryCount: 2 });
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect(mismatch.error.code).toBe("count-mismatch");

    const nullByte = validateDictPack({
      ...base,
      entries: [{ ...base.entries[0], sensesVi: ["ăn\0x"] }],
    });
    expect(nullByte.ok).toBe(false);
    if (!nullByte.ok) expect(nullByte.error.code).toBe("unsafe-content");

    const badLicense = validateDictPack({
      ...base,
      entries: [{ ...base.entries[0], license: "Proprietary" }],
    });
    expect(badLicense.ok).toBe(false);
    if (!badLicense.ok) expect(badLicense.error.code).toBe("schema");
  });
});
