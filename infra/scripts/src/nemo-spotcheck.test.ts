import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type BlindReviewSample,
  type BlindReviewSheet,
  HARD_CASE_CATEGORIES,
  type HardCaseCategory,
  type NemoSynthConfig,
  type SpotCheckCandidate,
  computeNemoSynthConfigHash,
  runNemoSpotCheckCli,
  selectSpotCheckSample,
  validateBlindReviewSheet,
} from "./nemo-spotcheck";

function sha256(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

function makeCandidates(perCategory = 10): SpotCheckCandidate[] {
  const candidates: SpotCheckCandidate[] = [];
  for (const category of HARD_CASE_CATEGORIES) {
    for (let i = 0; i < perCategory; i += 1) {
      const idx = String(i + 1).padStart(2, "0");
      const audioFile = `clips/${category}-${idx}.opus`;
      candidates.push({
        sampleId: `${category}-${idx}`,
        word: `語_${category}_${idx}`,
        reading: `よみ_${category}_${idx}`,
        category,
        audioFile,
        clipSha256: sha256(`audio:${audioFile}`),
      });
    }
  }
  return candidates;
}

function makeReviewedSheet(
  count = 35,
  overrides: Partial<BlindReviewSheet> = {},
): { sheet: BlindReviewSheet; actualHashes: Map<string, string> } {
  const candidates = makeCandidates(12);
  const base = selectSpotCheckSample(candidates, {
    count,
    speakerId: 10001,
    synthConfigHash: sha256("speaker=10001;speed=1.0;pitch=0.0"),
    minPassRate: 0.9,
  });
  const samples: BlindReviewSample[] = base.samples.map((sample) => ({
    ...sample,
    verdict: "pass",
  }));
  const actualHashes = new Map<string, string>(
    samples.map((sample) => [sample.audioFile, sample.clipSha256]),
  );
  const sheet: BlindReviewSheet = {
    ...base,
    reviewer: "reviewer-a",
    reviewedAt: "2026-12-09T10:00:00Z",
    samples,
    ...overrides,
  };
  return { sheet, actualHashes };
}

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("nemo-spotcheck", () => {
  it("exports all 5 required HardCaseCategory values", () => {
    expect(HARD_CASE_CATEGORIES).toEqual([
      "long-vowel",
      "sokuon",
      "masu-form",
      "homograph",
      "heiban-vs-odaka",
    ]);
  });

  describe("selectSpotCheckSample", () => {
    it("selects 35 balanced samples by default covering all 5 categories deterministically", () => {
      const candidates = makeCandidates(10);
      const sheetA = selectSpotCheckSample(candidates);
      const sheetB = selectSpotCheckSample([...candidates].reverse());

      expect(sheetA.schemaVersion).toBe(1);
      expect(sheetA.engine).toBe("voicevox-nemo");
      expect(sheetA.reportLabel).toBe("Mẫu spot-check");
      expect(sheetA.minSamples).toBe(30);
      expect(sheetA.maxSamples).toBe(50);
      expect(sheetA.samples).toHaveLength(35);
      expect(sheetA.samples).toEqual(sheetB.samples);

      const counts = new Map<HardCaseCategory, number>();
      for (const sample of sheetA.samples) {
        counts.set(sample.category, (counts.get(sample.category) ?? 0) + 1);
      }
      for (const category of HARD_CASE_CATEGORIES) {
        expect(counts.get(category)).toBe(7);
      }
    });

    it("supports numeric count and options object within [30, 50]", () => {
      const candidates = makeCandidates(12);
      const sheet30 = selectSpotCheckSample(candidates, 30);
      expect(sheet30.samples).toHaveLength(30);

      const sheet50 = selectSpotCheckSample(candidates, {
        count: 50,
        speakerId: 42,
        synthConfigHash: sha256("cfg-42"),
        minPassRate: 0.95,
      });
      expect(sheet50.samples).toHaveLength(50);
      expect(sheet50.speakerId).toBe(42);
      expect(sheet50.synthConfigHash).toBe(sha256("cfg-42"));
      expect(sheet50.minPassRate).toBe(0.95);
    });

    it("rejects count below 30, above 50, or non-integer", () => {
      const candidates = makeCandidates(12);
      expect(() => selectSpotCheckSample(candidates, 29)).toThrow(/30/);
      expect(() => selectSpotCheckSample(candidates, 51)).toThrow(/50/);
      expect(() => selectSpotCheckSample(candidates, 35.5)).toThrow();
    });

    it("throws when any of the 5 HardCaseCategory groups is missing", () => {
      const candidates = makeCandidates(10).filter(
        (c) => c.category !== "heiban-vs-odaka",
      );
      expect(() => selectSpotCheckSample(candidates, 30)).toThrow(
        /heiban-vs-odaka/,
      );
    });

    it("deduplicates duplicate (word, reading), sampleId, and audioFile and throws if fewer than count unique remain", () => {
      const unique30 = makeCandidates(6); // 30 unique
      const withDups: SpotCheckCandidate[] = [
        ...unique30,
        // duplicate (word, reading)
        {
          ...unique30[0],
          sampleId: "dup-wr",
          audioFile: "clips/dup-wr.opus",
        },
        // duplicate sampleId
        {
          ...unique30[1],
          word: "別語",
          reading: "べつご",
          audioFile: "clips/dup-id.opus",
        },
        // duplicate audioFile
        {
          ...unique30[2],
          sampleId: "dup-audio",
          word: "別語2",
          reading: "べつご2",
        },
      ];

      // 30 unique samples available: asking for 30 succeeds, asking for 31 throws
      expect(selectSpotCheckSample(withDups, 30).samples).toHaveLength(30);
      expect(() => selectSpotCheckSample(withDups, 31)).toThrow();
    });

    it("generates deterministic sampleId when omitted", () => {
      const candidates = makeCandidates(7).map(
        ({ sampleId: _, ...rest }) => rest,
      );
      const sheet = selectSpotCheckSample(candidates, 30);
      const ids = new Set(sheet.samples.map((s) => s.sampleId));
      expect(ids.size).toBe(30);
      expect(sheet.synthConfigHash).toBe(
        computeNemoSynthConfigHash({ speakerId: 0 }),
      );
    });

    it("computes canonical synthConfigHash from synthConfig when omitted", () => {
      const candidates = makeCandidates(7);
      const configA: NemoSynthConfig = {
        speakerId: 10001,
        speedScale: 1.0,
        pitchScale: 0.0,
        outputSamplingRate: 24000,
        outputStereo: false,
      };
      const configB: NemoSynthConfig = {
        outputStereo: false,
        outputSamplingRate: 24000,
        pitchScale: 0.0,
        speedScale: 1.0,
        speakerId: 10001,
        volumeScale: undefined,
      };
      const hashA = computeNemoSynthConfigHash(configA);
      const hashB = computeNemoSynthConfigHash(configB);
      expect(hashA).toMatch(/^[0-9a-f]{64}$/);
      expect(hashA).toBe(hashB);

      const sheet = selectSpotCheckSample(candidates, {
        count: 30,
        synthConfig: configA,
      });
      expect(sheet.speakerId).toBe(10001);
      expect(sheet.synthConfigHash).toBe(hashA);
    });
  });

  describe("validateBlindReviewSheet", () => {
    it("passes a complete, hash-verified blind review sheet", () => {
      const { sheet, actualHashes } = makeReviewedSheet(35);
      const result = validateBlindReviewSheet(sheet, actualHashes);
      expect(result.ok).toBe(true);
      expect(result.errors).toEqual([]);
      expect(result.passRate).toBe(1);
    });

    it("rejects non-object inputs and invalid top-level metadata", () => {
      const empty = new Map<string, string>();
      expect(validateBlindReviewSheet(null, empty).ok).toBe(false);
      expect(validateBlindReviewSheet([], empty).ok).toBe(false);

      const { sheet, actualHashes } = makeReviewedSheet(35);
      const badMeta = {
        ...sheet,
        schemaVersion: 2,
        engine: "other",
        reportLabel: "Wrong Label",
        minSamples: 20,
        maxSamples: 60,
        speakerId: -1,
        synthConfigHash: "   ",
        minPassRate: 1.5,
      };
      const result = validateBlindReviewSheet(badMeta, actualHashes);
      expect(result.ok).toBe(false);
      expect(result.errors.length).toBeGreaterThanOrEqual(8);
    });

    it("rejects sheets with fewer than 30 or more than 50 samples", () => {
      const { sheet, actualHashes } = makeReviewedSheet(30);
      const tooFew = { ...sheet, samples: sheet.samples.slice(0, 29) };
      expect(validateBlindReviewSheet(tooFew, actualHashes).ok).toBe(false);

      const { sheet: sheet50, actualHashes: hashes50 } = makeReviewedSheet(50);
      const extra: BlindReviewSample = {
        sampleId: "extra-51",
        word: "追加",
        reading: "ついか",
        category: "long-vowel",
        audioFile: "clips/extra-51.opus",
        clipSha256: sha256("extra-51"),
        verdict: "pass",
      };
      hashes50.set(extra.audioFile, extra.clipSha256);
      const tooMany = { ...sheet50, samples: [...sheet50.samples, extra] };
      expect(validateBlindReviewSheet(tooMany, hashes50).ok).toBe(false);
    });

    it("rejects duplicate sampleId, duplicate (word, reading), and duplicate audioFile", () => {
      const { sheet, actualHashes } = makeReviewedSheet(35);

      const dupId = {
        ...sheet,
        samples: sheet.samples.map((s, i) =>
          i === 1 ? { ...s, sampleId: sheet.samples[0].sampleId } : s,
        ),
      };
      expect(validateBlindReviewSheet(dupId, actualHashes).ok).toBe(false);

      const dupWordReading = {
        ...sheet,
        samples: sheet.samples.map((s, i) =>
          i === 1
            ? {
                ...s,
                word: sheet.samples[0].word,
                reading: sheet.samples[0].reading,
              }
            : s,
        ),
      };
      expect(validateBlindReviewSheet(dupWordReading, actualHashes).ok).toBe(
        false,
      );

      const dupAudio = {
        ...sheet,
        samples: sheet.samples.map((s, i) =>
          i === 1 ? { ...s, audioFile: sheet.samples[0].audioFile } : s,
        ),
      };
      expect(validateBlindReviewSheet(dupAudio, actualHashes).ok).toBe(false);
    });

    it("rejects sheets missing any of the 5 HardCaseCategory values", () => {
      const { sheet, actualHashes } = makeReviewedSheet(35);
      const missingSokuon: BlindReviewSheet = {
        ...sheet,
        samples: sheet.samples.map((s) =>
          s.category === "sokuon" ? { ...s, category: "long-vowel" } : s,
        ),
      };
      const result = validateBlindReviewSheet(missingSokuon, actualHashes);
      expect(result.ok).toBe(false);
      expect(result.errors.some((e) => e.includes("sokuon"))).toBe(true);
    });

    it("rejects missing reviewer or missing/invalid reviewedAt", () => {
      const { sheet, actualHashes } = makeReviewedSheet(35);

      expect(
        validateBlindReviewSheet({ ...sheet, reviewer: "" }, actualHashes).ok,
      ).toBe(false);
      expect(
        validateBlindReviewSheet(
          { ...sheet, reviewer: undefined },
          actualHashes,
        ).ok,
      ).toBe(false);
      expect(
        validateBlindReviewSheet(
          { ...sheet, reviewedAt: undefined },
          actualHashes,
        ).ok,
      ).toBe(false);
      expect(
        validateBlindReviewSheet(
          { ...sheet, reviewedAt: "not-a-date" },
          actualHashes,
        ).ok,
      ).toBe(false);
      expect(
        validateBlindReviewSheet(
          { ...sheet, reviewedAt: "2026-02-30T10:00:00Z" },
          actualHashes,
        ).ok,
      ).toBe(false);
    });

    it("rejects missing or invalid verdict", () => {
      const { sheet, actualHashes } = makeReviewedSheet(35);
      const ungraded: BlindReviewSheet = {
        ...sheet,
        samples: sheet.samples.map((s, i) =>
          i === 0 ? { ...s, verdict: undefined } : s,
        ),
      };
      const res1 = validateBlindReviewSheet(ungraded, actualHashes);
      expect(res1.ok).toBe(false);
      expect(res1.errors.some((e) => e.includes("verdict"))).toBe(true);

      const invalidVerdict = {
        ...sheet,
        samples: sheet.samples.map((s, i) =>
          i === 0 ? { ...s, verdict: "maybe" } : s,
        ),
      };
      expect(validateBlindReviewSheet(invalidVerdict, actualHashes).ok).toBe(
        false,
      );
    });

    it("rejects invalid clipSha256, mismatched clip hash after regeneration, or missing actual clip hash", () => {
      const { sheet, actualHashes } = makeReviewedSheet(35);

      // uppercase / malformed sha256
      const badHex: BlindReviewSheet = {
        ...sheet,
        samples: sheet.samples.map((s, i) =>
          i === 0 ? { ...s, clipSha256: s.clipSha256.toUpperCase() } : s,
        ),
      };
      expect(validateBlindReviewSheet(badHex, actualHashes).ok).toBe(false);

      // hash mismatch after regeneration
      const tamperedHashes = new Map(actualHashes);
      tamperedHashes.set(
        sheet.samples[0].audioFile,
        sha256("regenerated-bytes"),
      );
      const resMismatch = validateBlindReviewSheet(sheet, tamperedHashes);
      expect(resMismatch.ok).toBe(false);
      expect(resMismatch.errors.some((e) => e.includes("clipSha256"))).toBe(
        true,
      );

      // missing actual clip entry
      const missingHashes = new Map(actualHashes);
      missingHashes.delete(sheet.samples[0].audioFile);
      const resMissing = validateBlindReviewSheet(sheet, missingHashes);
      expect(resMissing.ok).toBe(false);
      expect(
        resMissing.errors.some((e) => e.includes(sheet.samples[0].audioFile)),
      ).toBe(true);
    });

    it("rejects non-SHA-256 synthConfigHash and config change mismatch via expectedSynthConfigHash", () => {
      const baseConfig: NemoSynthConfig = {
        speakerId: 10001,
        speedScale: 1.0,
        pitchScale: 0.0,
      };
      const changedConfig: NemoSynthConfig = {
        speakerId: 10001,
        speedScale: 1.1,
        pitchScale: 0.0,
      };
      const baseHash = computeNemoSynthConfigHash(baseConfig);
      const changedHash = computeNemoSynthConfigHash(changedConfig);
      expect(changedHash).not.toBe(baseHash);

      const { sheet, actualHashes } = makeReviewedSheet(35, {
        synthConfigHash: baseHash,
      });

      // Exact expectedSynthConfigHash passes
      expect(validateBlindReviewSheet(sheet, actualHashes, baseHash).ok).toBe(
        true,
      );

      // Changed synthConfig hash fails closed
      const mismatch = validateBlindReviewSheet(
        sheet,
        actualHashes,
        changedHash,
      );
      expect(mismatch.ok).toBe(false);
      expect(mismatch.errors.some((e) => e.includes("synthConfigHash"))).toBe(
        true,
      );

      // Non-SHA-256 synthConfigHash fails closed
      const nonHex = validateBlindReviewSheet(
        { ...sheet, synthConfigHash: "not-a-sha256-hash" },
        actualHashes,
      );
      expect(nonHex.ok).toBe(false);
      expect(nonHex.errors.some((e) => e.includes("synthConfigHash"))).toBe(
        true,
      );
    });

    it("rejects when passRate falls below minPassRate", () => {
      const { sheet, actualHashes } = makeReviewedSheet(30, {
        minPassRate: 0.9,
      });
      // 4 fails out of 30 => 26/30 = 0.8667 < 0.9
      const lowPass: BlindReviewSheet = {
        ...sheet,
        samples: sheet.samples.map((s, i) =>
          i < 4 ? { ...s, verdict: "fail", notes: "pitch off" } : s,
        ),
      };
      const result = validateBlindReviewSheet(lowPass, actualHashes);
      expect(result.ok).toBe(false);
      expect(result.passRate).toBeCloseTo(26 / 30, 6);
      expect(result.errors.some((e) => e.includes("passRate"))).toBe(true);
    });
  });

  describe("CLI generate & verify", () => {
    it("generates a sheet and verifies it against an audio directory and hash manifest", () => {
      const dir = mkdtempSync(join(tmpdir(), "nemo-spotcheck-"));
      tempDirs.push(dir);
      const audioDir = join(dir, "audio");
      const candidates = makeCandidates(8);

      for (const c of candidates) {
        const filePath = join(audioDir, c.audioFile);
        mkdirSync(dirname(filePath), { recursive: true });
        writeFileSync(filePath, `audio:${c.audioFile}`);
      }

      const candidatesPath = join(dir, "candidates.json");
      const sheetPath = join(dir, "sheet.json");
      writeFileSync(candidatesPath, JSON.stringify(candidates, null, 2));

      const genCode = runNemoSpotCheckCli([
        "generate",
        "--candidates",
        candidatesPath,
        "--output",
        sheetPath,
        "--count",
        "35",
        "--speaker-id",
        "10001",
        "--synth-config-hash",
        sha256("cfg"),
        "--min-pass-rate",
        "0.9",
      ]);
      expect(genCode).toBe(0);

      const generated = JSON.parse(
        readFileSync(sheetPath, "utf8"),
      ) as BlindReviewSheet;
      expect(generated.samples).toHaveLength(35);

      // Unreviewed sheet must fail verify
      expect(
        runNemoSpotCheckCli([
          "verify",
          "--sheet",
          sheetPath,
          "--audio-dir",
          audioDir,
        ]),
      ).toBe(1);

      // Complete human review
      const reviewed: BlindReviewSheet = {
        ...generated,
        reviewer: "reviewer-cli",
        reviewedAt: "2026-12-09T11:00:00Z",
        samples: generated.samples.map((s) => ({ ...s, verdict: "pass" })),
      };
      writeFileSync(sheetPath, JSON.stringify(reviewed, null, 2));

      expect(
        runNemoSpotCheckCli([
          "verify",
          "--sheet",
          sheetPath,
          "--audio-dir",
          audioDir,
        ]),
      ).toBe(0);

      // Also verify with --hashes JSON manifest
      const hashesPath = join(dir, "hashes.json");
      const hashesObj: Record<string, string> = {};
      for (const s of reviewed.samples) {
        hashesObj[s.audioFile] = s.clipSha256;
      }
      writeFileSync(hashesPath, JSON.stringify(hashesObj, null, 2));

      expect(
        runNemoSpotCheckCli([
          "verify",
          "--sheet",
          sheetPath,
          "--hashes",
          hashesPath,
        ]),
      ).toBe(0);

      // Tampering with one audio file must fail verify
      writeFileSync(join(audioDir, reviewed.samples[0].audioFile), "tampered");
      expect(
        runNemoSpotCheckCli([
          "verify",
          "--sheet",
          sheetPath,
          "--audio-dir",
          audioDir,
        ]),
      ).toBe(1);
    });
  });
});
