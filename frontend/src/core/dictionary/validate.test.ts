import { safeJsonParse } from "@/core/extensions/validate";
import { describe, expect, it } from "vitest";
import { formatEntryMeaning, getEntrySenseTexts } from "./types";
import { parseSafeWiktionaryArticleUrl, validateDictPack } from "./validate";

const SHA = "a".repeat(64);

function makeV2Base(overrides: Record<string, unknown> = {}) {
  return {
    id: "dict-javi-core",
    schemaVersion: 2,
    version: "2.0.0",
    entryCount: 1,
    sha256: SHA,
    auditedAt: "2026-12-08T00:00:00Z",
    qaSummary: {
      totalChecked: 1,
      rejectedCount: 0,
      minnaOverlapCount: 1,
      minnaCrossCheckPassRate: 1,
      minnaCrossCheckStatus: "measured",
    },
    entries: [
      {
        id: "jmd-1",
        word: "食べる",
        reading: "たべる",
        readingNorm: "たべる",
        sensesEn: [
          {
            text: "to eat",
            source: "jmdict-en",
            license: "CC-BY-SA-4.0",
            reviewed: true,
          },
        ],
      },
    ],
    ...overrides,
  };
}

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
      sha256: SHA,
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
      sha256: SHA,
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

  it("(1) accepts v2 pack containing only sensesEn or only sensesVi", () => {
    const res = validateDictPack(makeV2Base());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.schemaVersion).toBe(2);
    expect(res.value.legacyV1).toBeUndefined();
    expect(res.value.entries[0]?.sensesVi).toBeUndefined();
    expect(res.value.entries[0]?.sensesEn).toEqual([
      {
        text: "to eat",
        source: "jmdict-en",
        license: "CC-BY-SA-4.0",
        reviewed: true,
      },
    ]);

    const viOnly = validateDictPack(
      makeV2Base({
        entries: [
          {
            id: "jmd-vi-only",
            word: "食べる",
            reading: "たべる",
            readingNorm: "たべる",
            sensesVi: [
              {
                text: "ăn",
                source: "tufs-vi",
                license: "CC-BY-4.0",
                reviewed: true,
              },
            ],
          },
        ],
      }),
    );
    expect(viOnly.ok).toBe(true);
    if (!viOnly.ok) return;
    expect(viOnly.value.entries[0]?.sensesEn).toBeUndefined();
    expect(viOnly.value.entries[0]?.sensesVi?.[0]?.source).toBe("tufs-vi");
  });

  it("(2) accepts v2 pack with sensesVi, sensesEn, TALPCo examples, jlptSource, and hanVietStatus", () => {
    const res = validateDictPack(
      makeV2Base({
        entries: [
          {
            id: "jmd-2",
            word: "図書館",
            reading: "としょかん",
            readingNorm: "としょかん",
            hanViet: "ĐỒ THƯ QUÁN",
            hanVietStatus: "reviewed",
            jlpt: "n5",
            jlptSource: "tanos",
            pitch: [2],
            wordClass: "v1",
            sensesVi: [
              {
                text: "thư viện",
                source: "tufs-vi",
                license: "CC-BY-4.0",
                reviewed: true,
              },
              {
                text: "nhà sách công cộng",
                source: "wiktionary-vi",
                license: "CC-BY-SA-4.0",
                reviewed: false,
                attribution: {
                  url: "https://vi.wiktionary.org/wiki/%E5%9B%B3%E6%9B%B8%E9%A4%A8",
                  revision: "123456",
                  modified: true,
                  shareAlike: true,
                },
              },
            ],
            sensesEn: [
              {
                text: "library",
                source: "jmdict-en",
                license: "CC-BY-SA-4.0",
                reviewed: true,
              },
            ],
            examples: [
              {
                ja: "図書館で本を読みます。",
                vi: "Tôi đọc sách ở thư viện.",
                source: "talpco",
                license: "CC-BY-4.0",
                sentenceId: "talpco-001",
              },
            ],
          },
        ],
      }),
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const entry = res.value.entries[0];
    expect(entry?.hanVietStatus).toBe("reviewed");
    expect(entry?.jlptSource).toBe("tanos");
    expect(entry?.sensesVi).toHaveLength(2);
    expect(entry?.sensesEn).toHaveLength(1);
    expect(entry?.examples).toEqual([
      {
        ja: "図書館で本を読みます。",
        vi: "Tôi đọc sách ở thư viện.",
        source: "talpco",
        license: "CC-BY-4.0",
        sentenceId: "talpco-001",
      },
    ]);
  });

  it("(3) rejects v2 wiktionary-vi sense missing attribution.url, non-wiktionary URL, missing revision, or shareAlike !== true", () => {
    const validAttr = {
      url: "https://vi.wiktionary.org/wiki/%E9%A3%9F%E3%81%B9%E3%82%8B",
      revision: "98765",
      modified: false,
      shareAlike: true,
    };

    const cases = [
      { label: "missing attribution", attribution: undefined },
      { label: "missing url", attribution: { ...validAttr, url: "" } },
      {
        label: "wrong host url",
        attribution: {
          ...validAttr,
          url: "https://en.wiktionary.org/wiki/eat",
        },
      },
      {
        label: "spoofed subdomain",
        attribution: {
          ...validAttr,
          url: "https://vi.wiktionary.org.evil.com/wiki/eat",
        },
      },
      {
        label: "missing revision",
        attribution: { ...validAttr, revision: "   " },
      },
      {
        label: "shareAlike false",
        attribution: { ...validAttr, shareAlike: false },
      },
    ];

    for (const c of cases) {
      const res = validateDictPack(
        makeV2Base({
          entries: [
            {
              id: "wikt-1",
              word: "食べる",
              reading: "たべる",
              readingNorm: "たべる",
              sensesVi: [
                {
                  text: "ăn",
                  source: "wiktionary-vi",
                  license: "CC-BY-SA-4.0",
                  reviewed: false,
                  ...(c.attribution !== undefined
                    ? { attribution: c.attribution }
                    : {}),
                },
              ],
            },
          ],
        }),
      );
      expect(res.ok, c.label).toBe(false);
      if (!res.ok) {
        expect(res.error.code, c.label).toBe("schema");
        expect(res.error.detail, c.label).toContain("attribution");
      }
    }

    const wrongLicense = validateDictPack(
      makeV2Base({
        entries: [
          {
            id: "wikt-bad-lic",
            word: "食べる",
            reading: "たべる",
            readingNorm: "たべる",
            sensesVi: [
              {
                text: "ăn",
                source: "wiktionary-vi",
                license: "CC-BY-4.0",
                reviewed: false,
                attribution: validAttr,
              },
            ],
          },
        ],
      }),
    );
    expect(wrongLicense.ok).toBe(false);
    if (!wrongLicense.ok) expect(wrongLicense.error.code).toBe("schema");
  });

  it("(4) rejects v2 entry when both sensesVi and sensesEn are empty or missing", () => {
    const bothMissing = validateDictPack(
      makeV2Base({
        entries: [
          {
            id: "empty-1",
            word: "食べる",
            reading: "たべる",
            readingNorm: "たべる",
          },
        ],
      }),
    );
    expect(bothMissing.ok).toBe(false);
    if (!bothMissing.ok) expect(bothMissing.error.code).toBe("schema");

    const bothEmpty = validateDictPack(
      makeV2Base({
        entries: [
          {
            id: "empty-2",
            word: "食べる",
            reading: "たべる",
            readingNorm: "たべる",
            sensesVi: [],
            sensesEn: [],
          },
        ],
      }),
    );
    expect(bothEmpty.ok).toBe(false);
    if (!bothEmpty.ok) expect(bothEmpty.error.code).toBe("schema");
  });

  it("(5) rejects disallowed sources (jmdict-en-bridge, wiktionary-vi-reverse) and HTML/null bytes in v2", () => {
    for (const badSource of ["jmdict-en-bridge", "wiktionary-vi-reverse"]) {
      const res = validateDictPack(
        makeV2Base({
          entries: [
            {
              id: "bad-src",
              word: "食べる",
              reading: "たべる",
              readingNorm: "たべる",
              sensesVi: [
                {
                  text: "ăn",
                  source: badSource,
                  license: "CC-BY-SA-4.0",
                  reviewed: false,
                },
              ],
            },
          ],
        }),
      );
      expect(res.ok, badSource).toBe(false);
      if (!res.ok) expect(res.error.code, badSource).toBe("schema");
    }

    const htmlInEn = validateDictPack(
      makeV2Base({
        entries: [
          {
            id: "html-en",
            word: "食べる",
            reading: "たべる",
            readingNorm: "たべる",
            sensesEn: [
              {
                text: "<img src=x onerror=alert(1)>to eat",
                source: "jmdict-en",
                license: "CC-BY-SA-4.0",
                reviewed: true,
              },
            ],
          },
        ],
      }),
    );
    expect(htmlInEn.ok).toBe(false);
    if (!htmlInEn.ok) expect(htmlInEn.error.code).toBe("unsafe-content");

    const nullInExample = validateDictPack(
      makeV2Base({
        entries: [
          {
            id: "null-ex",
            word: "食べる",
            reading: "たべる",
            readingNorm: "たべる",
            sensesEn: [
              {
                text: "to eat",
                source: "jmdict-en",
                license: "CC-BY-SA-4.0",
                reviewed: true,
              },
            ],
            examples: [
              {
                ja: "食べる\0",
                vi: "ăn",
                source: "talpco",
                license: "CC-BY-4.0",
              },
            ],
          },
        ],
      }),
    );
    expect(nullInExample.ok).toBe(false);
    if (!nullInExample.ok) {
      expect(nullInExample.error.code).toBe("unsafe-content");
    }
  });

  it("(6) normalizes legacy v1 pack (string[] sensesVi, no schemaVersion) with legacyV1: true without fabricating revision or source", () => {
    const rawV1 = {
      id: "dict-javi-core",
      version: "1.0.0",
      entryCount: 1,
      sha256: SHA,
      auditedAt: "2026-11-27T00:00:00Z",
      qaSummary: {
        totalChecked: 1,
        rejectedCount: 0,
        minnaCrossCheckPassRate: 1,
      },
      extraInjectedField: "must-not-leak",
      entries: [
        {
          id: "wikt-v1",
          word: "見る",
          reading: "みる",
          readingNorm: "みる",
          hanViet: "KIẾN",
          jlpt: "n5",
          sensesVi: ["xem", "nhìn"],
          examples: [{ ja: "映画を見る。", vi: "Xem phim." }],
          source: "wiktionary-vi",
          license: "CC-BY-SA-4.0",
          extraEntryField: "must-not-leak",
        },
      ],
    };

    const res = validateDictPack(rawV1);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.value.schemaVersion).toBe(1);
    expect(res.value.legacyV1).toBe(true);
    expect(res.value.qaSummary.minnaCrossCheckStatus).toBe("measured");
    expect("extraInjectedField" in res.value).toBe(false);

    const entry = res.value.entries[0];
    expect(entry?.legacyV1).toBe(true);
    expect(entry?.hanVietStatus).toBe("legacy-unverified");
    expect(entry?.jlptSource).toBeUndefined();
    expect(entry?.sensesVi).toEqual([
      {
        text: "xem",
        source: "wiktionary-vi",
        license: "CC-BY-SA-4.0",
        reviewed: false,
      },
      {
        text: "nhìn",
        source: "wiktionary-vi",
        license: "CC-BY-SA-4.0",
        reviewed: false,
      },
    ]);
    expect(entry?.sensesVi?.[0]?.attribution).toBeUndefined();
    expect(entry?.examples).toEqual([{ ja: "映画を見る。", vi: "Xem phim." }]);
    expect(entry?.examples?.[0]?.source).toBeUndefined();
    expect(entry && "extraEntryField" in entry).toBe(false);
  });

  it("(7) formats meanings cleanly for both normalized legacy v1 Vietnamese and v2 English-only entries", () => {
    const v1Res = validateDictPack({
      id: "dict-javi-core",
      version: "1.0.0",
      entryCount: 1,
      sha256: SHA,
      auditedAt: "2026-11-27T00:00:00Z",
      qaSummary: {
        totalChecked: 1,
        rejectedCount: 0,
        minnaCrossCheckPassRate: 1,
      },
      entries: [
        {
          id: "v1-1",
          word: "食べる",
          reading: "たべる",
          readingNorm: "たべる",
          sensesVi: ["ăn", "dùng bữa"],
          source: "jmdict-vi",
          license: "CC-BY-SA-4.0",
        },
      ],
    });
    expect(v1Res.ok).toBe(true);
    if (!v1Res.ok) return;

    const v2Res = validateDictPack(makeV2Base());
    expect(v2Res.ok).toBe(true);
    if (!v2Res.ok) return;

    const v1Entry = v1Res.value.entries[0];
    const v2Entry = v2Res.value.entries[0];
    expect(v1Entry && formatEntryMeaning(v1Entry)).toBe("ăn; dùng bữa");
    expect(v1Entry && getEntrySenseTexts(v1Entry, "vi")).toEqual([
      "ăn",
      "dùng bữa",
    ]);
    expect(v2Entry && formatEntryMeaning(v2Entry)).toBe("to eat");
    expect(v2Entry && getEntrySenseTexts(v2Entry, "vi")).toEqual([]);
    expect(v2Entry && getEntrySenseTexts(v2Entry, "en")).toEqual(["to eat"]);
  });

  it("(8) accepts minnaCrossCheckPassRate: null with minnaCrossCheckStatus: 'unmeasured' and 3 independent QA metrics", () => {
    const res = validateDictPack(
      makeV2Base({
        qaSummary: {
          totalChecked: 10,
          rejectedCount: 2,
          minnaOverlapCount: 0,
          minnaCrossCheckPassRate: null,
          minnaCrossCheckStatus: "unmeasured",
          coverageN4: {
            total: 1182,
            coveredVi: 400,
            coveredEn: 1180,
            coverageRateVi: 0.3384,
            status: "measured",
          },
          coverageN3: {
            total: 880,
            coveredVi: 200,
            coveredEn: 870,
            coverageRateVi: 0.2273,
            status: "measured",
          },
          humanReviewedSenses: {
            "tufs-vi": 320,
            "curriculum-vi": 150,
          },
          stratifiedSample: {
            sampleSize: 0,
            verifiedCorrect: 0,
            accuracy: null,
            status: "unmeasured",
          },
        },
      }),
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.qaSummary.minnaCrossCheckPassRate).toBeNull();
    expect(res.value.qaSummary.minnaCrossCheckStatus).toBe("unmeasured");
    expect(res.value.qaSummary.coverageN4?.coveredVi).toBe(400);
    expect(res.value.qaSummary.humanReviewedSenses).toEqual({
      "tufs-vi": 320,
      "curriculum-vi": 150,
    });
    expect(res.value.qaSummary.stratifiedSample?.accuracy).toBeNull();

    const inconsistent = validateDictPack(
      makeV2Base({
        qaSummary: {
          totalChecked: 1,
          rejectedCount: 0,
          minnaCrossCheckPassRate: null,
          minnaCrossCheckStatus: "measured",
        },
      }),
    );
    expect(inconsistent.ok).toBe(false);
    if (!inconsistent.ok) expect(inconsistent.error.code).toBe("schema");
  });

  it("(P1-7) enforces approved source-license pairs on v2 senses, entry-level metadata, and examples", () => {
    const jmdictEnBadLicense = validateDictPack(
      makeV2Base({
        entries: [
          {
            id: "jmd-en-bad-lic",
            word: "食べる",
            reading: "たべる",
            readingNorm: "たべる",
            sensesEn: [
              {
                text: "to eat",
                source: "jmdict-en",
                license: "CC-BY-4.0",
                reviewed: true,
              },
            ],
          },
        ],
      }),
    );
    expect(jmdictEnBadLicense.ok).toBe(false);
    if (!jmdictEnBadLicense.ok) {
      expect(jmdictEnBadLicense.error.code).toBe("schema");
      expect(jmdictEnBadLicense.error.detail).toContain("license");
    }

    const jmdictViBadLicense = validateDictPack(
      makeV2Base({
        entries: [
          {
            id: "jmd-vi-bad-lic",
            word: "食べる",
            reading: "たべる",
            readingNorm: "たべる",
            sensesVi: [
              {
                text: "ăn",
                source: "jmdict-vi",
                license: "CC-BY-4.0",
                reviewed: true,
              },
            ],
          },
        ],
      }),
    );
    expect(jmdictViBadLicense.ok).toBe(false);
    if (!jmdictViBadLicense.ok) {
      expect(jmdictViBadLicense.error.code).toBe("schema");
      expect(jmdictViBadLicense.error.detail).toContain("license");
    }

    const tufsViBadLicense = validateDictPack(
      makeV2Base({
        entries: [
          {
            id: "tufs-vi-bad-lic",
            word: "食べる",
            reading: "たべる",
            readingNorm: "たべる",
            sensesVi: [
              {
                text: "ăn",
                source: "tufs-vi",
                license: "CC-BY-SA-4.0",
                reviewed: true,
              },
            ],
          },
        ],
      }),
    );
    expect(tufsViBadLicense.ok).toBe(false);
    if (!tufsViBadLicense.ok) {
      expect(tufsViBadLicense.error.code).toBe("schema");
      expect(tufsViBadLicense.error.detail).toContain("license");
    }

    const entryLevelBadPair = validateDictPack(
      makeV2Base({
        entries: [
          {
            id: "entry-bad-pair",
            word: "食べる",
            reading: "たべる",
            readingNorm: "たべる",
            source: "jmdict-en",
            license: "CC-BY-4.0",
            sensesEn: [
              {
                text: "to eat",
                source: "jmdict-en",
                license: "CC-BY-SA-4.0",
                reviewed: true,
              },
            ],
          },
        ],
      }),
    );
    expect(entryLevelBadPair.ok).toBe(false);
    if (!entryLevelBadPair.ok) {
      expect(entryLevelBadPair.error.code).toBe("schema");
      expect(entryLevelBadPair.error.detail).toBe("entries[0].license");
    }

    const talpcoBadLicense = validateDictPack(
      makeV2Base({
        entries: [
          {
            id: "talpco-bad-lic",
            word: "食べる",
            reading: "たべる",
            readingNorm: "たべる",
            sensesEn: [
              {
                text: "to eat",
                source: "jmdict-en",
                license: "CC-BY-SA-4.0",
                reviewed: true,
              },
            ],
            examples: [
              {
                ja: "ご飯を食べます。",
                vi: "Tôi ăn cơm.",
                source: "talpco",
                license: "CC-BY-SA-4.0",
              },
            ],
          },
        ],
      }),
    );
    expect(talpcoBadLicense.ok).toBe(false);
    if (!talpcoBadLicense.ok) {
      expect(talpcoBadLicense.error.code).toBe("schema");
      expect(talpcoBadLicense.error.detail).toContain("examples[0].license");
    }

    const tufsExampleBadLicense = validateDictPack(
      makeV2Base({
        entries: [
          {
            id: "tufs-ex-bad-lic",
            word: "食べる",
            reading: "たべる",
            readingNorm: "たべる",
            sensesEn: [
              {
                text: "to eat",
                source: "jmdict-en",
                license: "CC-BY-SA-4.0",
                reviewed: true,
              },
            ],
            examples: [
              {
                ja: "ご飯を食べます。",
                vi: "Tôi ăn cơm.",
                source: "tufs",
                license: "CC-BY-SA-4.0",
              },
            ],
          },
        ],
      }),
    );
    expect(tufsExampleBadLicense.ok).toBe(false);

    const curriculumBothLicenses = validateDictPack(
      makeV2Base({
        entries: [
          {
            id: "curr-ok",
            word: "食べる",
            reading: "たべる",
            readingNorm: "たべる",
            source: "curriculum-vi",
            license: "CC-BY-4.0",
            sensesVi: [
              {
                text: "ăn",
                source: "curriculum-vi",
                license: "CC-BY-4.0",
                reviewed: true,
              },
              {
                text: "dùng bữa",
                source: "curriculum-vi",
                license: "CC-BY-SA-4.0",
                reviewed: true,
              },
            ],
            examples: [
              {
                ja: "パンを食べます。",
                vi: "Tôi ăn bánh mì.",
                source: "curriculum",
                license: "CC-BY-SA-4.0",
              },
              {
                ja: "ご飯を食べます。",
                vi: "Tôi ăn cơm.",
                source: "tufs",
                license: "CC-BY-4.0",
              },
            ],
          },
        ],
      }),
    );
    expect(curriculumBothLicenses.ok).toBe(true);
  });

  it("(P2-4) rejects zero-denominator measured QA metrics", () => {
    const zeroOverlapMeasured = validateDictPack(
      makeV2Base({
        qaSummary: {
          totalChecked: 1,
          rejectedCount: 0,
          minnaOverlapCount: 0,
          minnaCrossCheckPassRate: 1,
          minnaCrossCheckStatus: "measured",
        },
      }),
    );
    expect(zeroOverlapMeasured.ok).toBe(false);
    if (!zeroOverlapMeasured.ok) {
      expect(zeroOverlapMeasured.error.code).toBe("schema");
    }

    const zeroSampleMeasured = validateDictPack(
      makeV2Base({
        qaSummary: {
          totalChecked: 1,
          rejectedCount: 0,
          minnaCrossCheckPassRate: null,
          minnaCrossCheckStatus: "unmeasured",
          stratifiedSample: {
            sampleSize: 0,
            verifiedCorrect: 0,
            accuracy: 1,
            status: "measured",
          },
        },
      }),
    );
    expect(zeroSampleMeasured.ok).toBe(false);
    if (!zeroSampleMeasured.ok) {
      expect(zeroSampleMeasured.error.code).toBe("schema");
    }

    const zeroTotalCoverageWithRate = validateDictPack(
      makeV2Base({
        qaSummary: {
          totalChecked: 1,
          rejectedCount: 0,
          minnaCrossCheckPassRate: null,
          minnaCrossCheckStatus: "unmeasured",
          coverageN4: {
            total: 0,
            coveredVi: 0,
            coverageRateVi: 1,
            status: "measured",
          },
        },
      }),
    );
    expect(zeroTotalCoverageWithRate.ok).toBe(false);

    const zeroTotalCoverageRateNoStatus = validateDictPack(
      makeV2Base({
        qaSummary: {
          totalChecked: 1,
          rejectedCount: 0,
          minnaCrossCheckPassRate: null,
          minnaCrossCheckStatus: "unmeasured",
          coverageN3: {
            total: 0,
            coveredVi: 0,
            coverageRateVi: 0,
          },
        },
      }),
    );
    expect(zeroTotalCoverageRateNoStatus.ok).toBe(false);

    const zeroTotalCoverageUnmeasured = validateDictPack(
      makeV2Base({
        qaSummary: {
          totalChecked: 1,
          rejectedCount: 0,
          minnaCrossCheckPassRate: null,
          minnaCrossCheckStatus: "unmeasured",
          coverageN4: {
            total: 0,
            coveredVi: 0,
            coverageRateVi: null,
            status: "unmeasured",
          },
        },
      }),
    );
    expect(zeroTotalCoverageUnmeasured.ok).toBe(true);
  });

  it("validates optional pos and transitivity on v2 entries", () => {
    const valid = validateDictPack(
      makeV2Base({
        entries: [
          {
            id: "jmd-pos-1",
            word: "開く",
            reading: "あく",
            readingNorm: "あく",
            pos: "v5k",
            transitivity: "vi",
            sensesEn: [
              {
                text: "to open",
                source: "jmdict-en",
                license: "CC-BY-SA-4.0",
                reviewed: false,
              },
            ],
          },
        ],
      }),
    );
    expect(valid.ok).toBe(true);
    if (!valid.ok) return;
    expect(valid.value.entries[0]?.pos).toBe("v5k");
    expect(valid.value.entries[0]?.transitivity).toBe("vi");

    const emptyPos = validateDictPack(
      makeV2Base({
        entries: [
          {
            id: "jmd-pos-empty",
            word: "開く",
            reading: "あく",
            readingNorm: "あく",
            pos: "   ",
            sensesEn: [
              {
                text: "to open",
                source: "jmdict-en",
                license: "CC-BY-SA-4.0",
                reviewed: false,
              },
            ],
          },
        ],
      }),
    );
    expect(emptyPos.ok).toBe(false);
    if (!emptyPos.ok) {
      expect(emptyPos.error.code).toBe("schema");
      expect(emptyPos.error.detail).toBe("entries[0].pos");
    }

    const unsafePos = validateDictPack(
      makeV2Base({
        entries: [
          {
            id: "jmd-pos-unsafe",
            word: "開く",
            reading: "あく",
            readingNorm: "あく",
            pos: "<b>noun</b>",
            sensesEn: [
              {
                text: "to open",
                source: "jmdict-en",
                license: "CC-BY-SA-4.0",
                reviewed: false,
              },
            ],
          },
        ],
      }),
    );
    expect(unsafePos.ok).toBe(false);
    if (!unsafePos.ok) {
      expect(unsafePos.error.code).toBe("unsafe-content");
      expect(unsafePos.error.detail).toBe("entries[0].pos");
    }

    const badTransitivity = validateDictPack(
      makeV2Base({
        entries: [
          {
            id: "jmd-trans-bad",
            word: "開く",
            reading: "あく",
            readingNorm: "あく",
            transitivity: "both",
            sensesEn: [
              {
                text: "to open",
                source: "jmdict-en",
                license: "CC-BY-SA-4.0",
                reviewed: false,
              },
            ],
          },
        ],
      }),
    );
    expect(badTransitivity.ok).toBe(false);
    if (!badTransitivity.ok) {
      expect(badTransitivity.error.code).toBe("schema");
      expect(badTransitivity.error.detail).toBe("entries[0].transitivity");
    }
  });

  it("(#23 P2) enforces parseSafeWiktionaryArticleUrl and rejects /api/rest_v1/page", () => {
    expect(
      parseSafeWiktionaryArticleUrl(
        "https://vi.wiktionary.org/wiki/%E5%9B%B3%E6%9B%B8%E9%A4%A8",
      ),
    ).toBe("https://vi.wiktionary.org/wiki/%E5%9B%B3%E6%9B%B8%E9%A4%A8");
    expect(
      parseSafeWiktionaryArticleUrl(
        "https://vi.wiktionary.org/w/index.php?title=test&oldid=123",
      ),
    ).toBe("https://vi.wiktionary.org/w/index.php?title=test&oldid=123");
    expect(
      parseSafeWiktionaryArticleUrl(
        "https://vi.wiktionary.org/w/index.php?oldid=98765",
      ),
    ).toBe("https://vi.wiktionary.org/w/index.php?oldid=98765");

    expect(
      parseSafeWiktionaryArticleUrl("https://vi.wiktionary.org/w/index.php"),
    ).toBeNull();
    expect(
      parseSafeWiktionaryArticleUrl(
        "https://vi.wiktionary.org/w/index.php?title=%20%20",
      ),
    ).toBeNull();
    expect(
      parseSafeWiktionaryArticleUrl(
        "https://vi.wiktionary.org/w/index.php?oldid=abc",
      ),
    ).toBeNull();

    expect(
      parseSafeWiktionaryArticleUrl(
        "https://vi.wiktionary.org/api/rest_v1/page",
      ),
    ).toBeNull();
    expect(
      parseSafeWiktionaryArticleUrl("https://vi.wiktionary.org/wiki/"),
    ).toBeNull();
    expect(
      parseSafeWiktionaryArticleUrl("https://vi.wiktionary.org:8443/wiki/test"),
    ).toBeNull();
    expect(
      parseSafeWiktionaryArticleUrl("https://user@vi.wiktionary.org/wiki/test"),
    ).toBeNull();

    const apiUrlPack = validateDictPack(
      makeV2Base({
        entries: [
          {
            id: "wikt-api-url",
            word: "図書館",
            reading: "としょかん",
            readingNorm: "としょかん",
            sensesVi: [
              {
                text: "thư viện",
                source: "wiktionary-vi",
                license: "CC-BY-SA-4.0",
                reviewed: false,
                attribution: {
                  url: "https://vi.wiktionary.org/api/rest_v1/page",
                  revision: "123",
                  modified: false,
                  shareAlike: true,
                },
              },
            ],
          },
        ],
      }),
    );
    expect(apiUrlPack.ok).toBe(false);
    if (!apiUrlPack.ok) {
      expect(apiUrlPack.error.code).toBe("schema");
      expect(apiUrlPack.error.detail).toContain("attribution.url");
    }
  });

  it("(#26 P2) rejects contradictory QA coverageRateVi and stratifiedSample accuracy", () => {
    const badSampleAccuracy = validateDictPack(
      makeV2Base({
        qaSummary: {
          totalChecked: 10,
          rejectedCount: 0,
          minnaCrossCheckPassRate: null,
          minnaCrossCheckStatus: "unmeasured",
          stratifiedSample: {
            sampleSize: 10,
            verifiedCorrect: 1,
            accuracy: 1,
            status: "measured",
          },
        },
      }),
    );
    expect(badSampleAccuracy.ok).toBe(false);
    if (!badSampleAccuracy.ok) {
      expect(badSampleAccuracy.error.code).toBe("schema");
      expect(badSampleAccuracy.error.detail).toBe(
        "qaSummary.stratifiedSample.accuracy",
      );
    }

    const badCoverageRate = validateDictPack(
      makeV2Base({
        qaSummary: {
          totalChecked: 10,
          rejectedCount: 0,
          minnaCrossCheckPassRate: null,
          minnaCrossCheckStatus: "unmeasured",
          coverageN4: {
            total: 10,
            coveredVi: 2,
            coverageRateVi: 0.9,
            status: "measured",
          },
        },
      }),
    );
    expect(badCoverageRate.ok).toBe(false);
    if (!badCoverageRate.ok) {
      expect(badCoverageRate.error.code).toBe("schema");
      expect(badCoverageRate.error.detail).toBe(
        "qaSummary.coverageN4.coverageRateVi",
      );
    }

    const roundedValid = validateDictPack(
      makeV2Base({
        qaSummary: {
          totalChecked: 3,
          rejectedCount: 0,
          minnaCrossCheckPassRate: null,
          minnaCrossCheckStatus: "unmeasured",
          coverageN4: {
            total: 3,
            coveredVi: 1,
            coverageRateVi: 0.3333,
            status: "measured",
          },
          stratifiedSample: {
            sampleSize: 3,
            verifiedCorrect: 2,
            accuracy: 0.6667,
            status: "measured",
          },
        },
      }),
    );
    expect(roundedValid.ok).toBe(true);
  });

  it("(P1 Round 6) rejects duplicate entry IDs in validateDictPack", () => {
    const dupPack = validateDictPack(
      makeV2Base({
        entryCount: 2,
        entries: [
          {
            id: "dup-id",
            word: "紙",
            reading: "かみ",
            readingNorm: "かみ",
            sensesEn: [
              {
                text: "paper",
                source: "jmdict-en",
                license: "CC-BY-SA-4.0",
                reviewed: false,
              },
            ],
          },
          {
            id: "dup-id",
            word: "橋",
            reading: "はし",
            readingNorm: "はし",
            sensesEn: [
              {
                text: "bridge",
                source: "jmdict-en",
                license: "CC-BY-SA-4.0",
                reviewed: false,
              },
            ],
          },
        ],
      }),
    );
    expect(dupPack.ok).toBe(false);
    if (!dupPack.ok) {
      expect(dupPack.error.code).toBe("schema");
      expect(dupPack.error.detail).toBe("entries[1].id (duplicate)");
    }
  });

  it("(P2 Round 12 #3) rejects leading or trailing whitespace on entry.id", () => {
    const paddedId = validateDictPack(
      makeV2Base({
        entries: [
          {
            id: " book ",
            word: "本",
            reading: "ほん",
            readingNorm: "ほん",
            sensesEn: [
              {
                text: "book",
                source: "jmdict-en",
                license: "CC-BY-SA-4.0",
                reviewed: false,
              },
            ],
          },
        ],
      }),
    );
    expect(paddedId.ok).toBe(false);
    if (!paddedId.ok) {
      expect(paddedId.error.code).toBe("schema");
      expect(paddedId.error.detail).toBe("entries[0].id");
    }
  });
});
