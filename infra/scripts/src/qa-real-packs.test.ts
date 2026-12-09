import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import type { DictPack } from "../../../frontend/src/core/dictionary/types";
import type { ExtensionsIndex } from "../../../frontend/src/core/extensions/types";
import { MAX_EXTENSION_BYTES } from "../../../frontend/src/core/extensions/validate";
import {
  type AudioPackManifest,
  type CreditsAudioFile,
  createTarArchive,
} from "./build-audio-packs";
import {
  HARD_CASE_CATEGORIES,
  type SpotCheckCandidate,
  selectSpotCheckSample,
} from "./nemo-spotcheck";
import {
  DICT_P95_BUDGET_MS,
  MIN_RELEASE_DICT_ENTRIES,
  TOKENIZER_P95_BUDGET_MS,
  assembleExtensionsCatalog,
  computePercentile,
  runQaRealPacksCli,
  runRealPackQa,
  toComparablePath,
  verifyCatalogAgainstCsp,
} from "./qa-real-packs";
import { buildLinderaTokenizerBundle } from "./tokenizer-lindera";
import {
  NOTICE_TOKENIZER_BSD3_TEXT,
  TOKENIZER_PAYLOAD_FORMAT_V2,
} from "./tokenizer-pack";
import { PINNED_TOKENIZER_ARCHIVES } from "./tokenizer-unidic";
import { buildNemoTier2Pack } from "./voicevox-nemo";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function sha256Hex(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function makeSampleDictPack(version = "1.0.0"): DictPack {
  const entries: DictPack["entries"] = [
    {
      id: "dict-1",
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
      sensesEn: [
        {
          text: "to eat",
          source: "jmdict-en",
          license: "CC-BY-SA-4.0",
          reviewed: true,
        },
      ],
      source: "tufs-vi",
      license: "CC-BY-4.0",
    },
    {
      id: "dict-2",
      word: "学校",
      reading: "がっこう",
      readingNorm: "がっこう",
      hanViet: "HỌC HIỆU",
      hanVietStatus: "reviewed",
      sensesVi: [
        {
          text: "trường học",
          source: "tufs-vi",
          license: "CC-BY-4.0",
          reviewed: true,
        },
      ],
      sensesEn: [
        {
          text: "school",
          source: "jmdict-en",
          license: "CC-BY-SA-4.0",
          reviewed: true,
        },
      ],
      source: "tufs-vi",
      license: "CC-BY-4.0",
    },
    {
      id: "dict-3",
      word: "勉強",
      reading: "べんきょう",
      readingNorm: "べんきょう",
      hanViet: "MIỄN CƯỜNG",
      hanVietStatus: "reviewed",
      sensesVi: [
        {
          text: "học tập",
          source: "tufs-vi",
          license: "CC-BY-4.0",
          reviewed: true,
        },
      ],
      sensesEn: [
        {
          text: "study",
          source: "jmdict-en",
          license: "CC-BY-SA-4.0",
          reviewed: true,
        },
      ],
      source: "tufs-vi",
      license: "CC-BY-4.0",
    },
    {
      id: "dict-4",
      word: "日本語",
      reading: "にほんご",
      readingNorm: "にほんご",
      sensesVi: [
        {
          text: "tiếng Nhật",
          source: "tufs-vi",
          license: "CC-BY-4.0",
          reviewed: true,
        },
      ],
      sensesEn: [
        {
          text: "Japanese language",
          source: "jmdict-en",
          license: "CC-BY-SA-4.0",
          reviewed: true,
        },
      ],
      source: "tufs-vi",
      license: "CC-BY-4.0",
    },
  ];
  const entriesJson = JSON.stringify(entries);
  return {
    id: "dict-javi-core",
    schemaVersion: 2,
    version,
    entryCount: entries.length,
    sha256: sha256Hex(entriesJson),
    auditedAt: "2026-12-09T00:00:00.000Z",
    qaSummary: {
      totalChecked: entries.length,
      rejectedCount: 0,
      minnaOverlapCount: 4,
      minnaCrossCheckPassRate: 1,
      minnaCrossCheckStatus: "measured",
    },
    entries,
  };
}

function makeSampleTokenizerJsonPayload(options?: { taintJlpt?: boolean }) {
  return {
    format: TOKENIZER_PAYLOAD_FORMAT_V2,
    license: "BSD-3-Clause",
    dictionaryName: "unidic-cwj-2.1.2+naist-jdic-0.6.3b",
    sourcePinnedSha256: sha256Hex("pinned-source"),
    noticeText: NOTICE_TOKENIZER_BSD3_TEXT,
    entries: [
      {
        surface: "日本語",
        readingKatakana: "ニホンゴ",
        baseForm: "日本語",
        pos: "名詞",
        ...(options?.taintJlpt ? { jlpt: "n4" } : {}),
      },
      {
        surface: "図書館",
        readingKatakana: "トショカン",
        baseForm: "図書館",
        pos: "名詞",
      },
      {
        surface: "勉強",
        readingKatakana: "ベンキョウ",
        baseForm: "勉強",
        pos: "名詞",
      },
      {
        surface: "学校",
        readingKatakana: "ガッコウ",
        baseForm: "学校",
        pos: "名詞",
      },
      {
        surface: "食べる",
        readingKatakana: "タベル",
        baseForm: "食べる",
        pos: "動詞",
      },
      {
        surface: "ます",
        readingKatakana: "マス",
        baseForm: "ます",
        pos: "助動詞",
      },
    ],
  };
}

function writeSampleDictArtifact(
  dir: string,
  filename = "dict-javi-core-1.0.0.json.gz",
  payloadVersion = "1.0.0",
): string {
  const dictPath = join(dir, filename);
  const gz = gzipSync(
    Buffer.from(JSON.stringify(makeSampleDictPack(payloadVersion)), "utf8"),
  );
  writeFileSync(dictPath, gz);
  return dictPath;
}

function writeSampleTokenizerGzipArtifact(
  dir: string,
  options?: { filename?: string; taintJlpt?: boolean },
): string {
  const tokPath = join(
    dir,
    options?.filename ?? "tokenizer-wasm-1.0.0.json.gz",
  );
  const gz = gzipSync(
    Buffer.from(
      JSON.stringify(
        makeSampleTokenizerJsonPayload({ taintJlpt: options?.taintJlpt }),
      ),
      "utf8",
    ),
  );
  writeFileSync(tokPath, gz);
  return tokPath;
}

function writeSampleTokenizerWasmTarArtifact(
  dir: string,
  filename = "tokenizer-wasm-1.0.0.tar",
): string {
  const bundle = buildLinderaTokenizerBundle({
    version: "1.0.0",
    wasmBytes: new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]),
    dictBytes: Buffer.from("mock-lindera-dict-bin", "utf8"),
    sourceProvenance: {
      dictionarySource: "unidic-cwj-2.1.2+naist-jdic-0.6.3b",
      unidicArchiveSha256: PINNED_TOKENIZER_ARCHIVES.unidic.sha256,
      naistArchiveSha256: PINNED_TOKENIZER_ARCHIVES.naistJdic.sha256,
    },
    compounds: [
      {
        surface: "日本語",
        readingHiragana: "にほんご",
        baseForm: "日本語",
        pos: "名詞",
      },
      {
        surface: "図書館",
        readingHiragana: "としょかん",
        baseForm: "図書館",
        pos: "名詞",
      },
    ],
  });
  const tarPath = join(dir, filename);
  writeFileSync(tarPath, bundle.tarBytes);
  return tarPath;
}

function writeNemoAudioTarArtifact(
  dir: string,
  filename = "audio-n4-vocab-1.0.0.tar",
): string {
  const opusBytes = Buffer.from("OggS-mock-nemo-opus-bytes", "utf8");
  const opusSha = sha256Hex(opusBytes);
  const manifest: AudioPackManifest = {
    packId: "audio-n4-vocab",
    version: "1.0.0",
    codec: "opus",
    bitrateKbps: 24,
    tracks: {
      "n4-v-001": {
        path: "n4-v-001.opus",
        durationSec: 1.1,
        sha256: opusSha,
      },
    },
  };
  const credits: CreditsAudioFile = {
    schemaVersion: 1,
    packId: "audio-n4-vocab",
    version: "1.0.0",
    profile: "personal-study",
    generatedAt: "2026-12-09T00:00:00.000Z",
    entries: [
      {
        entryKey: "n4-v-001.opus",
        sha256: opusSha,
        source: "voicevox-nemo",
        license: "VOICEVOX-Nemo-Terms",
        licenseUrl: "https://voicevox.hiroshiba.jp/nemo/term/",
        termsUrl: "https://voicevox.hiroshiba.jp/nemo/term/",
        attribution: "VOICEVOX Nemo",
        modifiedNote: "Synthesized locally for personal study",
        restrictions: ["機械学習での利用禁止"],
      },
    ],
  };
  const tar = createTarArchive([
    {
      name: "manifest.json",
      data: Buffer.from(JSON.stringify(manifest), "utf8"),
    },
    { name: "n4-v-001.opus", data: opusBytes },
    {
      name: "CREDITS-AUDIO.json",
      data: Buffer.from(JSON.stringify(credits), "utf8"),
    },
  ]);
  const tarPath = join(dir, filename);
  writeFileSync(tarPath, tar);
  return tarPath;
}

const DEFAULT_HEADERS = `/*
  Content-Security-Policy: default-src 'self'; script-src 'self'; connect-src 'self' https://*.supabase.co https://cdn.luyen.example; object-src 'none'
`;

function createNemoSpotCheckFixture(passCount: number): {
  sheetPath: string;
  audioDir: string;
} {
  const fixtureDir = makeTempDir("qa-nemo-fixture-");
  const candidates: SpotCheckCandidate[] = [];
  for (let i = 0; i < 30; i += 1) {
    const category = HARD_CASE_CATEGORIES[i % HARD_CASE_CATEGORIES.length];
    const audioFile = `clip-${String(i).padStart(2, "0")}.opus`;
    const bytes = Buffer.from(`opus-audio-bytes-${i}`, "utf8");
    writeFileSync(join(fixtureDir, audioFile), bytes);
    candidates.push({
      word: `単語${i}`,
      reading: `たんご${i}`,
      category,
      audioFile,
      clipSha256: sha256Hex(bytes),
    });
  }
  const sheet = selectSpotCheckSample(candidates, { count: 30, speakerId: 1 });
  sheet.reviewer = "qa-reviewer";
  sheet.reviewedAt = "2026-12-09T09:00:00.000Z";
  sheet.samples.forEach((sample, idx) => {
    sample.verdict = idx < passCount ? "pass" : "fail";
  });
  const sheetPath = join(fixtureDir, "nemo-sheet.json");
  writeFileSync(sheetPath, JSON.stringify(sheet, null, 2), "utf8");
  return { sheetPath, audioDir: fixtureDir };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("computePercentile", () => {
  it("computes deterministic percentiles on unsorted samples", () => {
    const samples = [10, 2, 8, 4, 6];
    expect(computePercentile(samples, 0)).toBe(2);
    expect(computePercentile(samples, 50)).toBe(6);
    expect(computePercentile(samples, 95)).toBeCloseTo(9.6, 5);
    expect(computePercentile(samples, 100)).toBe(10);
  });

  it("handles single-element array", () => {
    expect(computePercentile([42.5], 50)).toBe(42.5);
    expect(computePercentile([42.5], 95)).toBe(42.5);
  });

  it("throws on empty samples or out-of-range percentile", () => {
    expect(() => computePercentile([], 50)).toThrow();
    expect(() => computePercentile([1, 2, 3], -1)).toThrow();
    expect(() => computePercentile([1, 2, 3], 101)).toThrow();
    expect(() => computePercentile([1, 2, 3], Number.NaN)).toThrow();
  });
});

describe("verifyCatalogAgainstCsp", () => {
  const baseEntry = {
    id: "dict-javi-core" as const,
    version: "1.0.0",
    level: "all" as const,
    access: "public" as const,
    sha256: "a".repeat(64),
    sizeBytes: 123,
    uncompressedSizeBytes: 456,
    format: "json-gzip" as const,
    license: "CC-BY-SA-4.0",
    descriptionVi: "Từ điển Nhật-Việt",
  };

  it("allows self-hosted /packs/extensions/ and allowed HTTPS hosts", () => {
    const index: ExtensionsIndex = {
      version: "1.0.0",
      updatedAt: "2026-12-09T00:00:00.000Z",
      packs: [
        { ...baseEntry, url: "/packs/extensions/dict-javi-core-1.0.0.json.gz" },
        {
          ...baseEntry,
          id: "tokenizer-wasm",
          format: "wasm-bundle",
          license: "BSD-3-Clause",
          url: "https://cdn.luyen.example/packs/tokenizer-wasm-1.0.0.tar",
        },
        {
          ...baseEntry,
          id: "pitch-n4",
          level: "n4",
          url: "https://abc.supabase.co/storage/v1/pitch-n4-1.0.0.json.gz",
        },
      ],
    };
    expect(verifyCatalogAgainstCsp(index, DEFAULT_HEADERS)).toEqual([]);
  });

  it("flags external HTTPS URLs not matched by connect-src", () => {
    const index: ExtensionsIndex = {
      version: "1.0.0",
      updatedAt: "2026-12-09T00:00:00.000Z",
      packs: [
        {
          ...baseEntry,
          url: "https://evil.example.org/dict-javi-core-1.0.0.json.gz",
        },
      ],
    };
    const errors = verifyCatalogAgainstCsp(index, DEFAULT_HEADERS);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]).toContain("evil.example.org");
  });

  it("rejects non-default port :8443 against https://*.supabase.co (F-17)", () => {
    const index: ExtensionsIndex = {
      version: "1.0.0",
      updatedAt: "2026-12-09T00:00:00.000Z",
      packs: [
        {
          ...baseEntry,
          url: "https://abc.supabase.co:8443/storage/v1/dict-javi-core-1.0.0.json.gz",
        },
      ],
    };
    const errors = verifyCatalogAgainstCsp(index, DEFAULT_HEADERS);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]).toContain(":8443");
  });
});

describe("assembleExtensionsCatalog", () => {
  it("assembles valid versioned artifacts, computes SHA-256 & sizes, and writes index", () => {
    const dir = makeTempDir("qa-assemble-ok-");
    writeSampleDictArtifact(dir);
    writeSampleTokenizerWasmTarArtifact(dir);
    const headersPath = join(dir, "_headers");
    writeFileSync(headersPath, DEFAULT_HEADERS, "utf8");
    const outIndexPath = join(dir, "out", "extensions-index.json");

    const { index, errors } = assembleExtensionsCatalog({
      artifactsDir: dir,
      profile: "public-open",
      headersPath,
      requiredPackIds: ["dict-javi-core", "tokenizer-wasm"],
      outIndexPath,
    });

    expect(errors).toEqual([]);
    expect(index.packs).toHaveLength(2);
    expect(index.packs.map((p) => p.id).sort()).toEqual([
      "dict-javi-core",
      "tokenizer-wasm",
    ]);
    expect(existsSync(outIndexPath)).toBe(true);
    const written = JSON.parse(
      readFileSync(outIndexPath, "utf8"),
    ) as ExtensionsIndex;
    expect(written.packs).toHaveLength(2);
  });

  it("fails fast when filename version mismatches payload version or same-origin URL lacks version", () => {
    const dirMismatch = makeTempDir("qa-assemble-ver-mismatch-");
    writeSampleDictArtifact(
      dirMismatch,
      "dict-javi-core-2.0.0.json.gz",
      "1.0.0",
    );
    const mismatchRes = assembleExtensionsCatalog({
      artifactsDir: dirMismatch,
      profile: "public-open",
    });
    expect(
      mismatchRes.errors.some((e) =>
        e.includes("does not match payload version"),
      ),
    ).toBe(true);

    const dirUnversioned = makeTempDir("qa-assemble-unversioned-");
    writeSampleDictArtifact(dirUnversioned, "dict-javi-core.json.gz", "1.0.0");
    const unversionedRes = assembleExtensionsCatalog({
      artifactsDir: dirUnversioned,
      profile: "public-open",
    });
    expect(
      unversionedRes.errors.some((e) => e.includes("must strictly match")),
    ).toBe(true);
  });

  it("fails fast when a required artifact is missing", () => {
    const dir = makeTempDir("qa-assemble-missing-");
    writeSampleDictArtifact(dir);

    const { errors } = assembleExtensionsCatalog({
      artifactsDir: dir,
      profile: "public-open",
      requiredPackIds: ["dict-javi-core", "tokenizer-wasm"],
    });

    expect(errors.some((e) => e.includes("tokenizer-wasm"))).toBe(true);
  });

  it("fails when external urlBase violates CSP connect-src", () => {
    const dir = makeTempDir("qa-assemble-csp-");
    writeSampleDictArtifact(dir);
    const headersPath = join(dir, "_headers");
    writeFileSync(headersPath, DEFAULT_HEADERS, "utf8");

    const { errors } = assembleExtensionsCatalog({
      artifactsDir: dir,
      profile: "public-open",
      headersPath,
      urlBase: "https://unlisted-cdn.example.net/packs",
    });

    expect(errors.some((e) => e.includes("unlisted-cdn.example.net"))).toBe(
      true,
    );
  });

  it("fails when uncompressed payload exceeds MAX_EXTENSION_BYTES", () => {
    const dir = makeTempDir("qa-assemble-size-");
    const oversized = Buffer.alloc(MAX_EXTENSION_BYTES + 1024, 0x20);
    const gz = gzipSync(oversized, { level: 1 });
    writeFileSync(join(dir, "dict-javi-core-1.0.0.json.gz"), gz);

    const { errors } = assembleExtensionsCatalog({
      artifactsDir: dir,
      profile: "public-open",
    });

    expect(errors.length).toBeGreaterThan(0);
    expect(
      errors.some(
        (e) =>
          e.includes("MAX_EXTENSION_BYTES") ||
          e.includes("size-limit") ||
          e.includes("exceeds"),
      ),
    ).toBe(true);
  });

  it("rejects Nemo audio TAR in public-open and preserves VOICEVOX-Nemo-Terms in personal-study (F-05)", () => {
    const dir = makeTempDir("qa-assemble-nemo-tar-");
    writeNemoAudioTarArtifact(dir);

    const publicRes = assembleExtensionsCatalog({
      artifactsDir: dir,
      profile: "public-open",
    });
    expect(publicRes.errors.length).toBeGreaterThan(0);
    expect(
      publicRes.errors.some(
        (e) => e.includes("VOICEVOX-Nemo") || e.includes("voicevox-nemo"),
      ),
    ).toBe(true);

    const personalRes = assembleExtensionsCatalog({
      artifactsDir: dir,
      profile: "personal-study",
    });
    expect(personalRes.errors).toEqual([]);
    const audioEntry = personalRes.index.packs.find(
      (p) => p.id === "audio-n4-vocab",
    );
    expect(audioEntry?.license).toBe("VOICEVOX-Nemo-Terms");
  });

  it("rejects non-canonical relative urlBase like /packs/extensions/nested (F-03 P2)", () => {
    const dir = makeTempDir("qa-assemble-nested-base-");
    writeSampleDictArtifact(dir);

    const { errors } = assembleExtensionsCatalog({
      artifactsDir: dir,
      profile: "public-open",
      urlBase: "/packs/extensions/nested",
    });

    expect(
      errors.some((e) => e.includes('must be strictly "/packs/extensions"')),
    ).toBe(true);
  });

  it("ingests buildNemoTier2Pack default output dir in personal-study and rejects in public-open (F-05/F-16)", () => {
    const root = makeTempDir("qa-nemo-builder-root-");
    const opusBytes = Buffer.from(
      "OggS\x00\x02\x00\x00\x00\x00\x00\x00\x00\x00\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x01\x13OpusHead\x01\x01\x38\x01\x80\xbb\x00\x00\x00\x00\x00",
      "binary",
    );
    const clipSha = sha256Hex(opusBytes);
    const candidates: SpotCheckCandidate[] = [];
    const clips = [];
    for (let i = 0; i < 30; i += 1) {
      const vocabId = `n4-v-${String(i).padStart(3, "0")}`;
      const entryKey = `${vocabId}.opus`;
      const category = HARD_CASE_CATEGORIES[i % HARD_CASE_CATEGORIES.length];
      candidates.push({
        word: `語${i}`,
        reading: `ご${i}`,
        category,
        audioFile: entryKey,
        clipSha256: clipSha,
      });
      clips.push({
        vocabId,
        entryKey,
        opusBytes,
        durationSec: 1.0,
      });
    }
    const sheet = selectSpotCheckSample(candidates, {
      count: 30,
      speakerId: 1,
    });
    sheet.reviewer = "qa-reviewer";
    sheet.reviewedAt = "2026-12-09T09:00:00.000Z";
    for (const s of sheet.samples) {
      s.verdict = "pass";
    }

    const built = buildNemoTier2Pack({
      root,
      packId: "audio-n4-vocab",
      profile: "personal-study",
      env: {},
      enableNemo: true,
      acceptNemoTerms: true,
      blindReviewSheet: sheet,
      clips,
      speakerId: 1,
      version: "1.0.0",
    });

    const nemoDir = join(root, "infra/extensions-dist/personal/nemo");
    expect(built.tarPath).toContain("audio-n4-vocab-nemo-1.0.0.tar");

    const personalRes = assembleExtensionsCatalog({
      artifactsDir: nemoDir,
      profile: "personal-study",
    });
    expect(personalRes.errors).toEqual([]);
    expect(personalRes.index.packs).toHaveLength(1);
    expect(personalRes.index.packs[0].id).toBe("audio-n4-vocab");
    expect(personalRes.index.packs[0].license).toBe("VOICEVOX-Nemo-Terms");

    const publicRes = assembleExtensionsCatalog({
      artifactsDir: nemoDir,
      profile: "public-open",
    });
    expect(publicRes.errors.length).toBeGreaterThan(0);
  });
});

describe("runRealPackQa", () => {
  it("passes on valid dict-javi-core + tokenizer-wasm (json-gzip) and supports outIndexPath / verifyIndexPath", async () => {
    const dir = makeTempDir("qa-run-ok-");
    const outDir = makeTempDir("qa-run-ok-out-");
    writeSampleDictArtifact(dir);
    writeSampleTokenizerGzipArtifact(dir);
    const headersPath = join(outDir, "_headers");
    writeFileSync(headersPath, DEFAULT_HEADERS, "utf8");
    const outReportPath = join(outDir, "qa-report.json");
    const outIndexPath = join(outDir, "extensions-index.json");

    const report = await runRealPackQa({
      artifactsDir: dir,
      profile: "public-open",
      headersPath,
      minDictEntries: 1,
      dictQueryCount: 60,
      tokenizerRuns: 5,
      warmupRuns: 2,
      outReportPath,
      outIndexPath,
    });

    expect(report.passed).toBe(true);
    expect(report.errors).toEqual([]);
    expect(report.catalogVerified).toBe(true);
    expect(report.dict).toBeDefined();
    expect(report.dict?.entryCount).toBe(4);
    expect(report.dict?.stats.sampleCount).toBe(60);
    expect(report.dict?.stats.indexBuildMs).toBeGreaterThanOrEqual(0);
    expect(report.dict?.stats.thresholdMs).toBe(DICT_P95_BUDGET_MS);
    expect(report.dict?.stats.passed).toBe(true);
    expect(report.tokenizer).toBeDefined();
    expect(report.tokenizer?.entryCount).toBe(6);
    expect(report.tokenizer?.inputChars).toBe(5000);
    expect(report.tokenizer?.stats.sampleCount).toBe(5);
    expect(report.tokenizer?.stats.thresholdMs).toBe(TOKENIZER_P95_BUDGET_MS);
    expect(report.tokenizer?.stats.passed).toBe(true);
    expect(report.nemoSpotCheck).toBeUndefined();
    expect(existsSync(outReportPath)).toBe(true);
    expect(existsSync(outIndexPath)).toBe(true);

    // verifyIndexPath matches exact persisted catalog
    const verifiedReport = await runRealPackQa({
      artifactsDir: dir,
      profile: "public-open",
      headersPath,
      minDictEntries: 1,
      dictQueryCount: 12,
      tokenizerRuns: 3,
      warmupRuns: 1,
      verifyIndexPath: outIndexPath,
    });
    expect(verifiedReport.passed).toBe(true);

    // Tamper verifyIndexPath -> must fail closed WITHOUT overwriting verifyIndexPath
    const tampered = JSON.parse(
      readFileSync(outIndexPath, "utf8"),
    ) as ExtensionsIndex;
    tampered.packs[0].sha256 = "f".repeat(64);
    const tamperedPath = join(outDir, "tampered-index.json");
    const tamperedRaw = JSON.stringify(tampered);
    writeFileSync(tamperedPath, tamperedRaw, "utf8");
    const unpublishedOutIndex = join(outDir, "should-not-exist.json");
    const tamperReport = await runRealPackQa({
      artifactsDir: dir,
      profile: "public-open",
      headersPath,
      minDictEntries: 1,
      dictQueryCount: 12,
      tokenizerRuns: 3,
      warmupRuns: 1,
      verifyIndexPath: tamperedPath,
      outIndexPath: unpublishedOutIndex,
    });
    expect(tamperReport.passed).toBe(false);
    expect(
      tamperReport.errors.some((e) => e.includes("verify-index mismatch")),
    ).toBe(true);
    expect(readFileSync(tamperedPath, "utf8")).toBe(tamperedRaw);
    expect(existsSync(unpublishedOutIndex)).toBe(false);

    // Colliding outIndexPath === verifyIndexPath must fail closed
    const collideReport = await runRealPackQa({
      artifactsDir: dir,
      profile: "public-open",
      headersPath,
      minDictEntries: 1,
      dictQueryCount: 12,
      tokenizerRuns: 3,
      warmupRuns: 1,
      verifyIndexPath: outIndexPath,
      outIndexPath,
    });
    expect(collideReport.passed).toBe(false);
    expect(
      collideReport.errors.some((e) =>
        e.includes("must not resolve to the same file"),
      ),
    ).toBe(true);

    // Colliding outReportPath === verifyIndexPath must fail closed WITHOUT overwriting verifyIndexPath
    const originalIndexContent = readFileSync(outIndexPath, "utf8");
    const reportCollide = await runRealPackQa({
      artifactsDir: dir,
      profile: "public-open",
      headersPath,
      minDictEntries: 1,
      dictQueryCount: 12,
      tokenizerRuns: 3,
      warmupRuns: 1,
      verifyIndexPath: outIndexPath,
      outReportPath: outIndexPath,
    });
    expect(reportCollide.passed).toBe(false);
    expect(
      reportCollide.errors.some((e) =>
        e.includes("must not resolve to the same file"),
      ),
    ).toBe(true);
    expect(readFileSync(outIndexPath, "utf8")).toBe(originalIndexContent);

    // Case-variant collision (win32/darwin) must be normalized and rejected without overwriting verifyIndexPath
    expect(
      toComparablePath(join(outDir, "EXTENSIONS-INDEX.json"), "win32"),
    ).toBe(toComparablePath(outIndexPath, "win32"));
    expect(
      toComparablePath(join(outDir, "EXTENSIONS-INDEX.json"), "darwin"),
    ).toBe(toComparablePath(outIndexPath, "darwin"));
    if (process.platform === "win32" || process.platform === "darwin") {
      const upperCasePath = join(outDir, "EXTENSIONS-INDEX.json");
      const caseCollide = await runRealPackQa({
        artifactsDir: dir,
        profile: "public-open",
        headersPath,
        minDictEntries: 1,
        dictQueryCount: 12,
        tokenizerRuns: 3,
        warmupRuns: 1,
        verifyIndexPath: outIndexPath,
        outReportPath: upperCasePath,
      });
      expect(caseCollide.passed).toBe(false);
      expect(
        caseCollide.errors.some((e) =>
          e.includes("must not resolve to the same file"),
        ),
      ).toBe(true);
      expect(readFileSync(outIndexPath, "utf8")).toBe(originalIndexContent);
    }
  });

  it("rejects WASM TAR with only non-reference compound (wrong reading) in release mode (Round 4 #1)", async () => {
    const dir = makeTempDir("qa-run-wasm-no-ref-");
    writeSampleDictArtifact(dir);
    const badBundle = buildLinderaTokenizerBundle({
      version: "1.0.0",
      wasmBytes: new Uint8Array([
        0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
      ]),
      dictBytes: Buffer.from("mock-lindera-dict-bin", "utf8"),
      sourceProvenance: {
        dictionarySource: "unidic-cwj-2.1.2+naist-jdic-0.6.3b",
        unidicArchiveSha256: PINNED_TOKENIZER_ARCHIVES.unidic.sha256,
        naistArchiveSha256: PINNED_TOKENIZER_ARCHIVES.naistJdic.sha256,
      },
      compounds: [
        {
          surface: "猫",
          readingHiragana: "いぬ",
          baseForm: "猫",
          pos: "名詞",
        },
      ],
    });
    writeFileSync(join(dir, "tokenizer-wasm-1.0.0.tar"), badBundle.tarBytes);

    const report = await runRealPackQa({
      artifactsDir: dir,
      profile: "public-open",
      minDictEntries: 1,
      dictQueryCount: 12,
      tokenizerRuns: 2,
      warmupRuns: 1,
      instantiateWasm: () => ({
        tokenize(text: string) {
          return [
            {
              surface: text,
              details: [
                "名詞",
                "",
                "",
                "",
                "",
                "",
                "",
                text,
                "",
                "",
                "",
                "",
                "",
                "",
                "",
                "",
                "",
                "イヌ",
              ],
            },
          ];
        },
      }),
    });

    expect(report.passed).toBe(false);
    expect(
      report.errors.some((e) =>
        e.includes("independent reference reading check"),
      ),
    ).toBe(true);
  });

  it("rejects tokenizer with only non-reference word (wrong reading) in release mode (Round 3 #2)", async () => {
    const dir = makeTempDir("qa-run-no-ref-word-");
    writeSampleDictArtifact(dir);
    const nonRefTok = {
      ...makeSampleTokenizerJsonPayload(),
      entries: [
        {
          surface: "猫",
          readingKatakana: "イヌ",
          baseForm: "猫",
          pos: "名詞",
        },
      ],
    };
    writeFileSync(
      join(dir, "tokenizer-wasm-1.0.0.json.gz"),
      gzipSync(Buffer.from(JSON.stringify(nonRefTok), "utf8")),
    );

    const report = await runRealPackQa({
      artifactsDir: dir,
      profile: "public-open",
      minDictEntries: 1,
      dictQueryCount: 12,
      tokenizerRuns: 2,
      warmupRuns: 1,
    });

    expect(report.passed).toBe(false);
    expect(
      report.errors.some((e) =>
        e.includes("independent reference reading check"),
      ),
    ).toBe(true);
  });

  it("rejects undersized dict (< 30,000 entries) and empty tokenizer in default release mode (F-02/F-04)", async () => {
    const dir = makeTempDir("qa-run-release-floor-");
    writeSampleDictArtifact(dir);
    const emptyTok = {
      ...makeSampleTokenizerJsonPayload(),
      entries: [],
    };
    writeFileSync(
      join(dir, "tokenizer-wasm-1.0.0.json.gz"),
      gzipSync(Buffer.from(JSON.stringify(emptyTok), "utf8")),
    );

    const report = await runRealPackQa({
      artifactsDir: dir,
      profile: "public-open",
      dictQueryCount: 12,
      tokenizerRuns: 2,
      warmupRuns: 1,
    });

    expect(report.passed).toBe(false);
    expect(
      report.errors.some((e) =>
        e.includes(`below required floor (${MIN_RELEASE_DICT_ENTRIES})`),
      ),
    ).toBe(true);
    expect(
      report.errors.some(
        (e) =>
          e.includes("tokenizer-wasm") &&
          (e.includes("must be >= 1") || e.includes("non-empty")),
      ),
    ).toBe(true);
  });

  it("fails closed by default when dict-javi-core or tokenizer-wasm is missing (F-04)", async () => {
    const dir = makeTempDir("qa-run-default-req-");
    writeSampleDictArtifact(dir);

    const report = await runRealPackQa({
      artifactsDir: dir,
      profile: "public-open",
      dictQueryCount: 12,
      warmupRuns: 1,
    });

    expect(report.passed).toBe(false);
    expect(report.errors.some((e) => e.includes("tokenizer-wasm"))).toBe(true);
  });

  it("rejects jlpt-tainted compact tokenizer even when dict-javi-core is present (F-06)", async () => {
    const dir = makeTempDir("qa-run-jlpt-taint-");
    writeSampleDictArtifact(dir);
    writeSampleTokenizerGzipArtifact(dir, { taintJlpt: true });

    const report = await runRealPackQa({
      artifactsDir: dir,
      profile: "public-open",
      dictQueryCount: 12,
      tokenizerRuns: 3,
      warmupRuns: 1,
    });

    expect(report.passed).toBe(false);
    expect(
      report.errors.some(
        (e) => e.includes("jlpt") || e.includes("tokenizer-wasm"),
      ),
    ).toBe(true);
  });

  it("fails closed on wasm-bundle tar without instantiateWasm, and passes with verified instantiateWasm (F-02)", async () => {
    const dir = makeTempDir("qa-run-wasm-tar-");
    writeSampleTokenizerWasmTarArtifact(dir);

    const failClosedReport = await runRealPackQa({
      artifactsDir: dir,
      profile: "public-open",
      allowPartial: true,
      tokenizerRuns: 3,
      warmupRuns: 1,
    });
    expect(failClosedReport.passed).toBe(false);
    expect(
      failClosedReport.errors.some((e) => e.includes("wasm-unavailable")),
    ).toBe(true);

    const passReport = await runRealPackQa({
      artifactsDir: dir,
      profile: "public-open",
      allowPartial: true,
      tokenizerRuns: 5,
      warmupRuns: 2,
      instantiateWasm: () => ({
        tokenize(text: string) {
          if (text === "図書館") {
            return [
              {
                surface: "図書",
                details: [
                  "名詞",
                  "",
                  "",
                  "",
                  "",
                  "",
                  "",
                  "図書",
                  "",
                  "",
                  "",
                  "",
                  "",
                  "",
                  "",
                  "",
                  "",
                  "トショ",
                ],
              },
              {
                surface: "館",
                details: [
                  "名詞",
                  "",
                  "",
                  "",
                  "",
                  "",
                  "",
                  "館",
                  "",
                  "",
                  "",
                  "",
                  "",
                  "",
                  "",
                  "",
                  "",
                  "カン",
                ],
              },
            ];
          }
          if (text === "日本語") {
            return [
              {
                surface: "日本",
                details: [
                  "名詞",
                  "",
                  "",
                  "",
                  "",
                  "",
                  "",
                  "日本",
                  "",
                  "",
                  "",
                  "",
                  "",
                  "",
                  "",
                  "",
                  "",
                  "ニホン",
                ],
              },
              {
                surface: "語",
                details: [
                  "名詞",
                  "",
                  "",
                  "",
                  "",
                  "",
                  "",
                  "語",
                  "",
                  "",
                  "",
                  "",
                  "",
                  "",
                  "",
                  "",
                  "",
                  "ゴ",
                ],
              },
            ];
          }
          return [
            {
              surface: text.slice(0, 3),
              details: [
                "名詞",
                "",
                "",
                "",
                "",
                "",
                "",
                text.slice(0, 3),
                "",
                "",
                "",
                "",
                "",
                "",
                "",
                "",
                "",
                "ニホンゴ",
              ],
            },
          ];
        },
      }),
    });

    expect(passReport.passed).toBe(true);
    expect(passReport.catalogVerified).toBe(true);
    expect(passReport.tokenizer?.entryCount).toBe(2);
    expect(passReport.tokenizer?.inputChars).toBe(5000);
  });

  it("fails when p95 latency exceeds configured budget", async () => {
    const dir = makeTempDir("qa-run-budget-fail-");
    writeSampleDictArtifact(dir);
    writeSampleTokenizerGzipArtifact(dir);

    const report = await runRealPackQa({
      artifactsDir: dir,
      profile: "public-open",
      minDictEntries: 1,
      dictQueryCount: 30,
      tokenizerRuns: 5,
      warmupRuns: 1,
      dictP95BudgetMs: 0,
      tokenizerP95BudgetMs: 0,
    });

    expect(report.passed).toBe(false);
    expect(report.dict?.stats.passed).toBe(false);
    expect(report.tokenizer?.stats.passed).toBe(false);
    expect(report.errors.some((e) => e.includes("dict-javi-core"))).toBe(true);
    expect(report.errors.some((e) => e.includes("tokenizer-wasm"))).toBe(true);
  });

  it("validates optional --nemo-spotcheck when provided (pass and fail)", async () => {
    const dirPass = makeTempDir("qa-run-nemo-pass-");
    writeSampleDictArtifact(dirPass);
    const passFixture = createNemoSpotCheckFixture(28);

    const passReport = await runRealPackQa({
      artifactsDir: dirPass,
      profile: "public-open",
      allowPartial: true,
      dictQueryCount: 30,
      warmupRuns: 1,
      nemoSpotCheckPath: passFixture.sheetPath,
      nemoAudioDir: passFixture.audioDir,
    });

    expect(passReport.passed).toBe(true);
    expect(passReport.nemoSpotCheck?.ok).toBe(true);
    expect(passReport.nemoSpotCheck?.passRate).toBeCloseTo(28 / 30, 5);

    const dirFail = makeTempDir("qa-run-nemo-fail-");
    writeSampleDictArtifact(dirFail);
    const failFixture = createNemoSpotCheckFixture(20);

    const failReport = await runRealPackQa({
      artifactsDir: dirFail,
      profile: "public-open",
      allowPartial: true,
      dictQueryCount: 30,
      warmupRuns: 1,
      nemoSpotCheckPath: failFixture.sheetPath,
      nemoAudioDir: failFixture.audioDir,
    });

    expect(failReport.passed).toBe(false);
    expect(failReport.nemoSpotCheck?.ok).toBe(false);
    expect(failReport.nemoSpotCheck?.errors.length).toBeGreaterThan(0);
  });

  it("runs CLI with --out-index, --verify-index, --nemo-sheet, and blocks personal-study in CI", async () => {
    const dir = makeTempDir("qa-cli-");
    const outDir = makeTempDir("qa-cli-out-");
    writeSampleDictArtifact(dir);
    writeSampleTokenizerGzipArtifact(dir);
    const outPath = join(outDir, "report.json");
    const outIndexPath = join(outDir, "extensions-index.json");
    const nemoFixture = createNemoSpotCheckFixture(28);

    const okCode = await runQaRealPacksCli([
      "--dir",
      dir,
      "--profile",
      "public-open",
      "--allow-partial",
      "--queries",
      "30",
      "--runs",
      "3",
      "--out",
      outPath,
      "--out-index",
      outIndexPath,
      "--nemo-sheet",
      nemoFixture.sheetPath,
      "--nemo-audio-dir",
      nemoFixture.audioDir,
    ]);
    expect(okCode).toBe(0);
    expect(existsSync(outPath)).toBe(true);
    expect(existsSync(outIndexPath)).toBe(true);

    const verifyCode = await runQaRealPacksCli([
      "--",
      "--dir",
      dir,
      "--allow-partial",
      "--queries",
      "12",
      "--runs",
      "2",
      "--verify-index",
      outIndexPath,
    ]);
    expect(verifyCode).toBe(0);

    const prevCi = process.env.CI;
    process.env.CI = "true";
    try {
      const ciPersonalCode = await runQaRealPacksCli([
        "--dir",
        dir,
        "--profile",
        "personal-study",
      ]);
      expect(ciPersonalCode).toBe(1);
    } finally {
      if (prevCi === undefined) {
        Reflect.deleteProperty(process.env, "CI");
      } else {
        process.env.CI = prevCi;
      }
    }
  });
});
