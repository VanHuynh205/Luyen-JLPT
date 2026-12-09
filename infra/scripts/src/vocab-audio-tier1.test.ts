import type { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { unpackTarEntries } from "../../../frontend/src/adapters/extensions/extensionTransport";
import { MAX_EXTENSION_BYTES } from "../../../frontend/src/core/extensions/validate";
import {
  type AudioPackManifest,
  type CreditsAudioFile,
  assertAllowedOutDirForProfile,
  assertAllowedVocabPathForProfile,
  buildVocabAudioTier1Pack,
  formatVocabAudioCliReport,
  parseAudioPackCliArgs,
  validateCreditsAudio,
} from "./build-audio-packs";
import {
  type KanjiAliveExampleRow,
  type TufsAudioRow,
  matchTier1AudioSources,
} from "./vocab-audio-tier1";

function toArrayBufferView(buf: Buffer): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(buf.byteLength));
  out.set(buf);
  return out;
}

describe("matchTier1AudioSources", () => {
  it("rejects Kanji alive rows that match word only but have a different reading", () => {
    const vocab = [{ id: "v001", word: "開く", reading: "ひらく" }];
    const kanjiAliveRows: KanjiAliveExampleRow[] = [
      {
        word: "開く",
        reading: "あく",
        audioPath: "/tmp/kanjialive/aku.mp3",
        license: "CC-BY-4.0",
      },
    ];

    const result = matchTier1AudioSources(vocab, kanjiAliveRows, []);

    expect(result.matched).toEqual([]);
    expect(result.unmatchedIds).toEqual(["v001"]);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0]).toMatchObject({
      source: "kanji-alive",
      word: "開く",
      reading: "あく",
      reason: "reading-mismatch",
    });
    expect(result.report.packagedClipCount).toBe(0);
    expect(result.report.packagedCoverageRate).toBe(0);
  });

  it("matches normalized word+reading via normalizePitchLookupKey and uses canonical Task 18 sourceUrls", () => {
    const vocab = [
      { id: "open-n4-v001", word: "～見ます (を)", reading: "みます" },
      { id: "open-n4-v002", word: "コーヒー", reading: "コーヒー" },
    ];
    const kanjiAliveRows: KanjiAliveExampleRow[] = [
      {
        word: "見ます",
        reading: "ミマス",
        audioPath: "/tmp/ka/mimasu.mp3",
        license: "CC-BY-4.0",
      },
    ];
    const tufsRows: TufsAudioRow[] = [
      {
        word: "コーヒー",
        reading: "コーヒー",
        audioPath: "/tmp/tufs/coffee.mp3",
        lang: "ja",
        formType: "word",
        license: "CC-BY-4.0",
      },
    ];

    const result = matchTier1AudioSources(vocab, kanjiAliveRows, tufsRows);

    expect(result.matched).toHaveLength(2);
    expect(result.matched[0]).toMatchObject({
      vocabId: "open-n4-v001",
      entryKey: "open-n4-v001.opus",
      source: "kanji-alive",
      lookupKey: "見ます|みます",
      sourceUrl: "https://github.com/kanjialive/kanji-data-media",
    });
    expect(result.matched[1]).toMatchObject({
      vocabId: "open-n4-v002",
      entryKey: "open-n4-v002.opus",
      source: "tufs",
      lookupKey: "コーヒー|コーヒー",
      sourceUrl: "https://malindo.aa-ken.jp/TUFSOpenLgResources.html",
    });
    expect(result.unmatchedIds).toEqual([]);
  });

  it("rejects missing/blank/non-CC-BY-4.0 licenses on both Kanji alive and TUFS (F-03)", () => {
    const vocab = [
      { id: "open-n4-v001", word: "食べる", reading: "たべる" },
      { id: "open-n4-v002", word: "飲む", reading: "のむ" },
      { id: "open-n4-v003", word: "走る", reading: "はしる" },
      { id: "open-n4-v004", word: "書く", reading: "かく" },
    ];

    const kanjiAliveRows: KanjiAliveExampleRow[] = [
      {
        word: "食べる",
        reading: "たべる",
        audioPath: "/tmp/ka/taberu.mp3",
      },
      {
        word: "飲む",
        reading: "のむ",
        audioPath: "/tmp/ka/nomu.mp3",
        license: "   ",
      },
      {
        word: "食べる",
        reading: "たべる",
        audioPath: "/tmp/ka/taberu-null.mp3",
        license: null as unknown as string,
      },
    ];

    const tufsRows: TufsAudioRow[] = [
      {
        word: "走る",
        reading: "はしる",
        audioPath: "/tmp/tufs/hashiru.mp3",
        lang: "ja",
        formType: "word",
      },
      {
        word: "書く",
        reading: "かく",
        audioPath: "/tmp/tufs/kaku.mp3",
        lang: "ja",
        formType: "word",
        license: "CC-BY-SA-4.0",
      },
      {
        word: "書く",
        reading: "かく",
        audioPath: "/tmp/tufs/kaku-num.mp3",
        lang: "ja",
        formType: "word",
        license: 42 as unknown as string,
      },
    ];

    const result = matchTier1AudioSources(vocab, kanjiAliveRows, tufsRows);

    expect(result.matched).toEqual([]);
    expect(result.rejected.map((r) => [r.source, r.reason])).toEqual([
      ["kanji-alive", "missing-license"],
      ["kanji-alive", "missing-license"],
      ["kanji-alive", "missing-license"],
      ["tufs", "missing-license"],
      ["tufs", "unsupported-license"],
      ["tufs", "missing-license"],
    ]);
  });

  it("rejects TUFS rows with lang !== ja, sentence formType/long sentences, or NC/ND licenses, and Kanji alive with NC/ND", () => {
    const vocab = [
      { id: "v001", word: "食べる", reading: "たべる" },
      { id: "v002", word: "飲む", reading: "のむ" },
      { id: "v003", word: "走る", reading: "はしる" },
      { id: "v004", word: "書く", reading: "かく" },
      { id: "v005", word: "読む", reading: "よむ" },
    ];

    const kanjiAliveRows: KanjiAliveExampleRow[] = [
      {
        word: "食べる",
        reading: "たべる",
        audioPath: "/tmp/ka/taberu.mp3",
        license: "CC-BY-NC-4.0",
      },
    ];

    const tufsRows: TufsAudioRow[] = [
      {
        word: "飲む",
        reading: "のむ",
        audioPath: "/tmp/tufs/nomu-en.mp3",
        lang: "en",
        formType: "word",
        license: "CC-BY-4.0",
      },
      {
        word: "走る",
        reading: "はしる",
        audioPath: "/tmp/tufs/hashiru-sent.mp3",
        lang: "ja",
        formType: "sentence",
        license: "CC-BY-4.0",
      },
      {
        word: "毎日 公園 で 走ります。",
        reading: "まいにち こうえん で はしります",
        audioPath: "/tmp/tufs/long-sent.mp3",
        lang: "ja",
        formType: "word",
        license: "CC-BY-4.0",
      },
      {
        word: "書く",
        reading: "かく",
        audioPath: "/tmp/tufs/kaku-nd.mp3",
        lang: "ja",
        formType: "word",
        license: "CC-BY-ND-4.0",
      },
      {
        word: "読む",
        reading: "よむ",
        audioPath: "/tmp/tufs/yomu-nc.mp3",
        lang: "ja",
        formType: "word",
        license: "CC-BY-NC-SA-4.0",
      },
    ];

    const result = matchTier1AudioSources(vocab, kanjiAliveRows, tufsRows);

    expect(result.matched).toEqual([]);
    expect(result.unmatchedIds).toEqual([
      "v001",
      "v002",
      "v003",
      "v004",
      "v005",
    ]);
    expect(result.rejected.map((r) => r.reason)).toEqual([
      "license-nc-nd",
      "non-ja-lang",
      "sentence-form",
      "sentence-form",
      "license-nc-nd",
      "license-nc-nd",
    ]);
  });

  it("prioritizes Kanji alive over TUFS and excludes local Web Speech from packagedCoverageRate", () => {
    const vocab = [
      { id: "v001", word: "食べる", reading: "たべる" },
      { id: "v002", word: "飲む", reading: "のむ" },
      { id: "v003", word: "寝る", reading: "ねる" },
      { id: "v004", word: "起きる", reading: "おきる" },
    ];
    const kanjiAliveRows: KanjiAliveExampleRow[] = [
      {
        word: "食べる",
        reading: "たべる",
        audioPath: "/tmp/ka/taberu.mp3",
        license: "CC-BY-4.0",
      },
    ];
    const tufsRows: TufsAudioRow[] = [
      {
        word: "食べる",
        reading: "たべる",
        audioPath: "/tmp/tufs/taberu.mp3",
        lang: "ja",
        formType: "word",
        license: "CC-BY-4.0",
      },
      {
        word: "飲む",
        reading: "のむ",
        audioPath: "/tmp/tufs/nomu.mp3",
        lang: "ja",
        formType: "word",
        license: "CC-BY-4.0",
      },
    ];

    const result = matchTier1AudioSources(vocab, kanjiAliveRows, tufsRows);

    expect(result.matched).toHaveLength(2);
    expect(result.matched[0]).toMatchObject({
      vocabId: "v001",
      source: "kanji-alive",
      audioPath: "/tmp/ka/taberu.mp3",
    });
    expect(result.matched[1]).toMatchObject({
      vocabId: "v002",
      source: "tufs",
      audioPath: "/tmp/tufs/nomu.mp3",
    });
    expect(result.unmatchedIds).toEqual(["v003", "v004"]);
    expect(result.report).toMatchObject({
      totalVocab: 4,
      kanjiAliveCount: 1,
      tufsCount: 1,
      packagedClipCount: 2,
      unmatchedCount: 2,
      packagedCoverageRate: 0.5,
      localWebSpeechExcludedFromCoverage: true,
    });
    expect(result.report.localWebSpeechNote).toMatch(/localService === true/i);
  });
});

describe("buildVocabAudioTier1Pack and CLI args", () => {
  it("packages matched Tier 1 clips as <word.id>.opus with manifest.json and valid CC-BY-4.0 CREDITS-AUDIO.json", () => {
    const root = mkdtempSync(join(tmpdir(), "vocab-tier1-test-"));
    const srcDir = join(root, "sources");
    mkdirSync(srcDir, { recursive: true });
    const kaFile = join(srcDir, "taberu.mp3");
    const tufsFile = join(srcDir, "nomu.mp3");
    writeFileSync(kaFile, Buffer.from("fake-ka-mp3"));
    writeFileSync(tufsFile, Buffer.from("fake-tufs-mp3"));

    const vocab = [
      { id: "open-n4-v001", word: "食べる", reading: "たべる" },
      { id: "open-n4-v002", word: "飲む", reading: "のむ" },
    ];
    const { matched } = matchTier1AudioSources(
      vocab,
      [
        {
          word: "食べる",
          reading: "たべる",
          audioPath: kaFile,
          license: "CC-BY-4.0",
        },
      ],
      [
        {
          word: "飲む",
          reading: "のむ",
          audioPath: tufsFile,
          lang: "ja",
          formType: "word",
          license: "CC-BY-4.0",
        },
      ],
    );

    const mockExec = vi.fn((cmd: string, args: string[]) => {
      if (cmd === "ffmpeg") {
        const outPath = args.at(-1);
        if (!outPath) throw new Error("missing output path");
        const bytes = Buffer.from(
          outPath.endsWith("open-n4-v001.opus")
            ? [0x4f, 0x67, 0x67, 0x53, 0x01]
            : [0x4f, 0x67, 0x67, 0x53, 0x02],
        );
        writeFileSync(outPath, bytes);
        return Buffer.alloc(0);
      }
      if (cmd === "ffprobe") {
        const target = args.at(-1) ?? "";
        return target.endsWith("open-n4-v001.opus") ? "0.842\n" : "0.616\n";
      }
      throw new Error(`Unexpected command: ${cmd}`);
    });

    try {
      const result = buildVocabAudioTier1Pack(root, {
        packId: "audio-n4-vocab",
        clips: matched,
        version: "1.0.0",
        profile: "public-open",
        env: {},
        exec: mockExec as unknown as typeof execFileSync,
      });

      expect(result.tarPath).toBe(
        join(root, "infra/extensions-dist/n4/audio-n4-vocab-1.0.0.tar"),
      );
      expect(result.clipCount).toBe(2);

      const tarBytes = readFileSync(result.tarPath);
      const unpacked = unpackTarEntries(toArrayBufferView(tarBytes));
      expect(unpacked.has("manifest.json")).toBe(true);
      expect(unpacked.has("CREDITS-AUDIO.json")).toBe(true);
      expect(unpacked.has("open-n4-v001.opus")).toBe(true);
      expect(unpacked.has("open-n4-v002.opus")).toBe(true);

      const manifest = JSON.parse(
        Buffer.from(unpacked.get("manifest.json") ?? []).toString("utf8"),
      ) as AudioPackManifest;
      expect(manifest.packId).toBe("audio-n4-vocab");
      expect(manifest.bitrateKbps).toBe(28);
      expect(manifest.tracks["open-n4-v001.opus"]?.durationSec).toBe(0.84);
      expect(manifest.tracks["open-n4-v002.opus"]?.durationSec).toBe(0.62);

      const expectedSha1 = createHash("sha256")
        .update(Buffer.from([0x4f, 0x67, 0x67, 0x53, 0x01]))
        .digest("hex");
      expect(manifest.tracks["open-n4-v001.opus"]?.sha256).toBe(expectedSha1);

      const credits = JSON.parse(
        Buffer.from(unpacked.get("CREDITS-AUDIO.json") ?? []).toString("utf8"),
      ) as CreditsAudioFile;
      expect(validateCreditsAudio(credits)).toEqual([]);
      expect(credits.entries).toHaveLength(2);
      expect(credits.entries.every((e) => e.license === "CC-BY-4.0")).toBe(
        true,
      );
      expect(credits.entries[0]?.entryKey).toBe("open-n4-v001.opus");
      expect(credits.entries[0]?.sha256).toBe(expectedSha1);
      expect(credits.entries[0]?.sourceUrl).toBe(
        "https://github.com/kanjialive/kanji-data-media",
      );
      expect(credits.entries[1]?.sourceUrl).toBe(
        "https://malindo.aa-ken.jp/TUFSOpenLgResources.html",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("enforces profile separation: blocks personal vocab IDs/paths in public-open and routes personal-study to personal/<level> (F-02)", () => {
    const root = mkdtempSync(join(tmpdir(), "vocab-tier1-profile-test-"));
    const srcFile = join(root, "taberu.mp3");
    writeFileSync(srcFile, Buffer.from("fake"));

    const personalMatch = matchTier1AudioSources(
      [{ id: "v001", word: "食べる", reading: "たべる" }],
      [
        {
          word: "食べる",
          reading: "たべる",
          audioPath: srcFile,
          license: "CC-BY-4.0",
        },
      ],
      [],
    );
    const wrongLevelOpenMatch = matchTier1AudioSources(
      [{ id: "open-n3-v001", word: "食べる", reading: "たべる" }],
      [
        {
          word: "食べる",
          reading: "たべる",
          audioPath: srcFile,
          license: "CC-BY-4.0",
        },
      ],
      [],
    );

    const mockExec = vi.fn((cmd: string, args: string[]) => {
      if (cmd === "ffmpeg") {
        const outPath = args.at(-1);
        if (!outPath) throw new Error("missing output path");
        writeFileSync(outPath, Buffer.from([0x4f, 0x67, 0x67, 0x53]));
        return Buffer.alloc(0);
      }
      if (cmd === "ffprobe") return "1.0\n";
      throw new Error(`Unexpected command: ${cmd}`);
    });

    try {
      expect(() =>
        buildVocabAudioTier1Pack(root, {
          packId: "audio-n4-vocab",
          clips: personalMatch.matched,
          profile: "public-open",
          env: {},
          exec: mockExec as unknown as typeof execFileSync,
        }),
      ).toThrow(/non-open vocabId|open-n4-/i);

      expect(() =>
        buildVocabAudioTier1Pack(root, {
          packId: "audio-n4-vocab",
          clips: wrongLevelOpenMatch.matched,
          profile: "public-open",
          env: {},
          exec: mockExec as unknown as typeof execFileSync,
        }),
      ).toThrow(/non-open vocabId|open-n4-/i);

      expect(() =>
        assertAllowedVocabPathForProfile(
          root,
          "infra/content/n4/vocabulary.json",
          "public-open",
        ),
      ).toThrow(/personal\/sample vocab path/i);
      expect(() =>
        assertAllowedVocabPathForProfile(
          root,
          "infra/content/n3/vocabulary.json",
          "public-open",
        ),
      ).toThrow(/personal\/sample vocab path/i);
      expect(() =>
        assertAllowedVocabPathForProfile(
          root,
          "infra/content/n3-sample/vocabulary.json",
          "public-open",
        ),
      ).toThrow(/personal\/sample vocab path/i);
      expect(() =>
        assertAllowedVocabPathForProfile(
          root,
          "../content/n4/vocabulary.json",
          "public-open",
          join(root, "infra/scripts"),
        ),
      ).toThrow(/personal\/sample vocab path/i);
      expect(() =>
        assertAllowedVocabPathForProfile(
          root,
          "infra/content/n4-open-sample/vocabulary.json",
          "public-open",
        ),
      ).not.toThrow();

      // Out-dir cross-staging guards (F-02)
      expect(() =>
        assertAllowedOutDirForProfile(
          root,
          "infra/extensions-dist/personal/n4",
          "public-open",
        ),
      ).toThrow(/personal directory/i);
      for (const publicDir of [
        "infra/extensions-dist/n4",
        "infra/extensions-dist/n3",
        "frontend/public/packs",
        "infra/packs/n4",
        "frontend/dist/packs",
      ]) {
        expect(() =>
          assertAllowedOutDirForProfile(root, publicDir, "personal-study"),
        ).toThrow(/public staging directory/i);
      }
      expect(() =>
        assertAllowedOutDirForProfile(
          root,
          "infra/extensions-dist/personal/n4",
          "personal-study",
        ),
      ).not.toThrow();
      expect(() =>
        assertAllowedOutDirForProfile(root, tmpdir(), "personal-study"),
      ).not.toThrow();

      // Empty matched clips fail-fast with structured rejected report and write no empty tar (F-03)
      expect(() =>
        buildVocabAudioTier1Pack(root, {
          packId: "audio-n4-vocab",
          clips: [],
          rejected: [
            {
              source: "kanji-alive",
              word: "食べる",
              reading: "たべる",
              audioPath: srcFile,
              reason: "missing-license",
            },
          ],
          profile: "public-open",
          env: {},
          exec: mockExec as unknown as typeof execFileSync,
        }),
      ).toThrow(/0 matched clips.*missing-license/);
      expect(
        existsSync(
          join(root, "infra/extensions-dist/n4/audio-n4-vocab-1.0.0.tar"),
        ),
      ).toBe(false);

      const personalResult = buildVocabAudioTier1Pack(root, {
        packId: "audio-n4-vocab",
        clips: personalMatch.matched,
        vocabPath: "infra/content/n4/vocabulary.json",
        version: "1.0.0",
        profile: "personal-study",
        env: {},
        exec: mockExec as unknown as typeof execFileSync,
      });
      expect(personalResult.tarPath).toBe(
        join(
          root,
          "infra/extensions-dist/personal/n4/audio-n4-vocab-1.0.0.tar",
        ),
      );
      expect(existsSync(personalResult.tarPath)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("fails fast during clip loop before writing manifest or tar when cumulative tar size exceeds cap (F-14)", () => {
    const root = mkdtempSync(join(tmpdir(), "vocab-tier1-cap-test-"));
    const srcFile1 = join(root, "taberu.mp3");
    const srcFile2 = join(root, "nomu.mp3");
    writeFileSync(srcFile1, Buffer.from("fake1"));
    writeFileSync(srcFile2, Buffer.from("fake2"));

    const { matched } = matchTier1AudioSources(
      [
        { id: "open-n3-v001", word: "食べる", reading: "たべる" },
        { id: "open-n3-v002", word: "飲む", reading: "のむ" },
      ],
      [
        {
          word: "食べる",
          reading: "たべる",
          audioPath: srcFile1,
          license: "CC-BY-4.0",
        },
        {
          word: "飲む",
          reading: "のむ",
          audioPath: srcFile2,
          license: "CC-BY-4.0",
        },
      ],
      [],
    );

    const ffmpegCalls: string[] = [];
    const mockExec = vi.fn((cmd: string, args: string[]) => {
      if (cmd === "ffmpeg") {
        const outPath = args.at(-1);
        if (!outPath) throw new Error("missing output path");
        ffmpegCalls.push(outPath);
        writeFileSync(outPath, Buffer.alloc(4096, 0x41));
        return Buffer.alloc(0);
      }
      if (cmd === "ffprobe") return "1.0\n";
      throw new Error(`Unexpected command: ${cmd}`);
    });

    try {
      expect(MAX_EXTENSION_BYTES).toBe(104_857_600);
      expect(() =>
        buildVocabAudioTier1Pack(root, {
          packId: "audio-n3-vocab",
          clips: matched,
          version: "1.0.0",
          profile: "public-open",
          env: {},
          exec: mockExec as unknown as typeof execFileSync,
          maxArchiveBytes: 2048,
        }),
      ).toThrow(/exceeds|MAX_EXTENSION_BYTES|size/i);

      // Fail-fast on clip 1: clip 2 is never transcoded, and no manifest/tar is written.
      expect(ffmpegCalls).toHaveLength(1);
      const outDir = join(root, "infra/extensions-dist/n3");
      expect(existsSync(join(outDir, "audio-n3-vocab.manifest.json"))).toBe(
        false,
      );
      expect(existsSync(join(outDir, "audio-n3-vocab-1.0.0.tar"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("parses --pack and --profile CLI flags and includes detailed rejected array in CLI report (F-02, F-16)", () => {
    expect(parseAudioPackCliArgs([], {})).toMatchObject({
      pack: "audio-n4-exams",
      profile: undefined,
    });
    expect(
      parseAudioPackCliArgs(
        [
          "--pack=audio-n4-vocab",
          "--profile=personal-study",
          "--vocab=vocab.json",
          "--kanji-alive=ka.json",
          "--tufs=tufs.json",
          "--version=1.1.0",
        ],
        {},
      ),
    ).toEqual({
      pack: "audio-n4-vocab",
      profile: "personal-study",
      vocabPath: "vocab.json",
      kanjiAlivePath: "ka.json",
      tufsPath: "tufs.json",
      version: "1.1.0",
      outDir: undefined,
    });
    expect(parseAudioPackCliArgs(["--pack=audio-n3-vocab"], {}).pack).toBe(
      "audio-n3-vocab",
    );
    expect(() => parseAudioPackCliArgs(["--pack=unknown-pack"], {})).toThrow(
      /Unsupported --pack/i,
    );
    expect(() =>
      parseAudioPackCliArgs(["--profile=personal-study"], { CI: "true" }),
    ).toThrow(/CI/i);

    const matchResult = matchTier1AudioSources(
      [{ id: "open-n4-v001", word: "開く", reading: "ひらく" }],
      [
        {
          word: "開く",
          reading: "あく",
          audioPath: "/tmp/aku.mp3",
          license: "CC-BY-4.0",
        },
      ],
      [
        {
          word: "開く",
          reading: "ひらく",
          audioPath: "/tmp/hiraku.mp3",
          lang: "en",
          formType: "word",
          license: "CC-BY-4.0",
        },
      ],
    );
    const cliReport = formatVocabAudioCliReport(
      {
        tarPath: "/tmp/audio-n4-vocab-1.0.0.tar",
        sha256: "a".repeat(64),
        sizeBytes: 2048,
        clipCount: 0,
      },
      matchResult,
    );
    expect(cliReport.rejectedCount).toBe(2);
    expect(cliReport.rejected).toEqual([
      {
        source: "kanji-alive",
        word: "開く",
        reading: "あく",
        audioPath: "/tmp/aku.mp3",
        reason: "reading-mismatch",
      },
      {
        source: "tufs",
        word: "開く",
        reading: "ひらく",
        audioPath: "/tmp/hiraku.mp3",
        reason: "non-ja-lang",
      },
    ]);
  });
});
