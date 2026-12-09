import type { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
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
import {
  type AudioClipCredit,
  type AudioPackManifest,
  type CreditsAudioFile,
  buildAudioPacks,
  buildFfmpegOpusArgs,
  createTarArchive,
  probeDurationSec,
  splitUstarPath,
  validateCreditsAudio,
} from "./build-audio-packs";

function toArrayBufferView(buf: Buffer): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(buf.byteLength));
  out.set(buf);
  return out;
}

describe("buildFfmpegOpusArgs", () => {
  it("encodes mono Opus clamped strictly to 24-32 kbps", () => {
    const args = buildFfmpegOpusArgs("in.mp3", "out.opus", 28);
    expect(args).toContain("libopus");
    expect(args).toContain("28k");
    expect(args).toContain("1");
    expect(args).toContain("voip");
    expect(() => buildFfmpegOpusArgs("in.mp3", "out.opus", 16)).toThrow(
      /24.*32/,
    );
    expect(() => buildFfmpegOpusArgs("in.mp3", "out.opus", 64)).toThrow(
      /24.*32/,
    );
  });

  it("packages manifest and opus entries into a POSIX tar archive", () => {
    const manifest: AudioPackManifest = {
      packId: "audio-n3-vocab",
      version: "1.0.0",
      codec: "opus",
      bitrateKbps: 28,
      tracks: {
        "n4-2024-07/full.opus": {
          path: "n4-2024-07/full.opus",
          durationSec: 1800,
          sha256: "a".repeat(64),
        },
      },
    };
    const tar = createTarArchive([
      {
        name: "manifest.json",
        data: Buffer.from(JSON.stringify(manifest), "utf8"),
      },
      {
        name: "n4-2024-07/full.opus",
        data: Buffer.from([0x4f, 0x67, 0x67, 0x53]),
      },
    ]);
    expect(tar.byteLength % 512).toBe(0);
    expect(tar.toString("utf8", 0, 13)).toBe("manifest.json");
  });
});

describe("splitUstarPath and createTarArchive ustar support", () => {
  it("keeps paths <= 100 bytes in name with empty prefix", () => {
    const exact100 = `${"a".repeat(95)}.opus`;
    expect(Buffer.byteLength(exact100, "utf8")).toBe(100);
    expect(splitUstarPath(exact100)).toEqual({ prefix: "", name: exact100 });
  });

  it("splits 101-byte and 140..200-byte paths cleanly at slash boundaries", () => {
    const path101 = `${"a".repeat(50)}/${"b".repeat(45)}.opus`;
    expect(Buffer.byteLength(path101, "utf8")).toBe(101);
    const split101 = splitUstarPath(path101);
    expect(split101.prefix.length).toBeGreaterThan(0);
    expect(split101.name.length).toBeGreaterThan(0);
    expect(Buffer.byteLength(split101.prefix, "utf8")).toBeLessThanOrEqual(155);
    expect(Buffer.byteLength(split101.name, "utf8")).toBeLessThanOrEqual(100);
    expect(`${split101.prefix}/${split101.name}`).toBe(path101);

    const path160 = `${"d".repeat(55)}/${"e".repeat(55)}/${"f".repeat(43)}.opus`;
    expect(Buffer.byteLength(path160, "utf8")).toBe(160);
    const split160 = splitUstarPath(path160);
    expect(Buffer.byteLength(split160.prefix, "utf8")).toBeLessThanOrEqual(155);
    expect(Buffer.byteLength(split160.name, "utf8")).toBeLessThanOrEqual(100);
    expect(`${split160.prefix}/${split160.name}`).toBe(path160);
  });

  it("rejects paths > 200 chars, single segments > 100 bytes, and unsafe paths", () => {
    const over200 = `${"a".repeat(100)}/${"b".repeat(96)}.opus`;
    expect(over200.length).toBe(202);
    expect(() => splitUstarPath(over200)).toThrow();

    const singleOver100 = `${"a".repeat(96)}.opus`;
    expect(Buffer.byteLength(singleOver100, "utf8")).toBe(101);
    expect(() => splitUstarPath(singleOver100)).toThrow();

    expect(() => splitUstarPath("../escape.opus")).toThrow();
  });

  it("round-trips 100, 101, and 160-byte paths through createTarArchive and unpackTarEntries", () => {
    const p100 = `${"a".repeat(95)}.opus`;
    const p101 = `${"b".repeat(50)}/${"c".repeat(45)}.opus`;
    const p160 = `${"d".repeat(55)}/${"e".repeat(55)}/${"f".repeat(43)}.opus`;
    const payload1 = Buffer.from([1, 2, 3, 4]);
    const payload2 = Buffer.from([5, 6, 7, 8]);
    const payload3 = Buffer.from([9, 10, 11, 12]);

    const tar = createTarArchive([
      { name: p100, data: payload1 },
      { name: p101, data: payload2 },
      { name: p160, data: payload3 },
    ]);
    const unpacked = unpackTarEntries(toArrayBufferView(tar));
    expect(Buffer.from(unpacked.get(p100) ?? [])).toEqual(payload1);
    expect(Buffer.from(unpacked.get(p101) ?? [])).toEqual(payload2);
    expect(Buffer.from(unpacked.get(p160) ?? [])).toEqual(payload3);
  });

  it("rejects duplicate normalized entry names (including case-insensitive) and unsafe dot/trailing-slash paths in createTarArchive", () => {
    const data = Buffer.from([1, 2, 3]);
    expect(() =>
      createTarArchive([
        { name: "clip.opus", data },
        { name: "clip.opus", data },
      ]),
    ).toThrow(/duplicate/i);

    expect(() =>
      createTarArchive([
        { name: "clip.opus", data },
        { name: "./clip.opus", data },
      ]),
    ).toThrow(/duplicate/i);

    expect(() =>
      createTarArchive([
        { name: "Exam/Full.opus", data },
        { name: "exam/full.opus", data },
      ]),
    ).toThrow(/duplicate/i);

    expect(() => createTarArchive([{ name: "a/./b.opus", data }])).toThrow(
      /unsafe/i,
    );

    expect(() => createTarArchive([{ name: "a/b/", data }])).toThrow(/unsafe/i);
  });
});

describe("probeDurationSec", () => {
  it("parses trimmed ffprobe duration rounded to 2 decimals", () => {
    const mockExec = vi.fn().mockReturnValue("123.456\n");
    const duration = probeDurationSec(
      "clip.opus",
      mockExec as unknown as typeof execFileSync,
    );
    expect(duration).toBe(123.46);
    expect(mockExec).toHaveBeenCalledWith(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        "clip.opus",
      ],
      { encoding: "utf8" },
    );
  });

  it("rejects N/A, zero, negative, and non-numeric outputs", () => {
    for (const bad of ["N/A\n", "0\n", "-1.5\n", "NaN\n", "   \n", "abc"]) {
      const mockExec = vi.fn().mockReturnValue(bad);
      expect(() =>
        probeDurationSec(
          "clip.opus",
          mockExec as unknown as typeof execFileSync,
        ),
      ).toThrow();
    }
  });
});

describe("validateCreditsAudio", () => {
  function makeValidCredits(
    overrides?: Partial<CreditsAudioFile>,
  ): CreditsAudioFile {
    const entry: AudioClipCredit = {
      entryKey: "v001.opus",
      sha256: "a".repeat(64),
      source: "kanji-alive",
      license: "CC-BY-4.0",
      licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
      sourceUrl: "https://app.kanjialive.com/",
      attribution: "Kanji alive (University of Chicago)",
      modifiedNote: "Transcoded to Opus 28 kbps mono voip",
    };
    return {
      schemaVersion: 1,
      packId: "audio-n4-vocab",
      version: "1.0.0",
      profile: "public-open",
      generatedAt: "2026-12-08T00:00:00.000Z",
      entries: [entry],
      ...overrides,
    };
  }

  it("accepts valid credits for CC-BY-4.0, VOICEVOX-Nemo-Terms, and Personal-Study-Only", () => {
    expect(validateCreditsAudio(makeValidCredits())).toEqual([]);

    const nemoCredits = makeValidCredits({
      profile: "personal-study",
      entries: [
        {
          entryKey: "v002.opus",
          sha256: "b".repeat(64),
          source: "voicevox-nemo",
          license: "VOICEVOX-Nemo-Terms",
          licenseUrl: "https://voicevox.hiroshiba.jp/nemo/term/",
          attribution: "VOICEVOX Nemo",
          modifiedNote: "Synthesized and transcoded to Opus 28 kbps mono voip",
          termsUrl: "https://voicevox.hiroshiba.jp/nemo/term/",
          restrictions: ["機械学習での利用"],
        },
      ],
    });
    expect(validateCreditsAudio(nemoCredits)).toEqual([]);
  });

  it("rejects source/license mismatch, duplicate entryKey, invalid URLs, and missing Nemo terms/restrictions", () => {
    const mismatched = makeValidCredits({
      entries: [
        {
          entryKey: "v001.opus",
          sha256: "a".repeat(64),
          source: "tufs",
          license: "Personal-Study-Only",
          licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
          attribution: "TUFS",
          modifiedNote: "Transcoded",
        },
      ],
    });
    expect(validateCreditsAudio(mismatched).length).toBeGreaterThan(0);

    const dup = makeValidCredits({
      entries: [makeValidCredits().entries[0], makeValidCredits().entries[0]],
    });
    expect(validateCreditsAudio(dup).some((e) => /duplicate/i.test(e))).toBe(
      true,
    );

    const badNemo = makeValidCredits({
      profile: "personal-study",
      entries: [
        {
          entryKey: "v003.opus",
          sha256: "c".repeat(64),
          source: "voicevox-nemo",
          license: "VOICEVOX-Nemo-Terms",
          licenseUrl: "http://insecure.example/term",
          attribution: "VOICEVOX Nemo",
          modifiedNote: "Synthesized",
          restrictions: ["other"],
        },
      ],
    });
    const nemoErrors = validateCreditsAudio(badNemo);
    expect(nemoErrors.some((e) => /licenseUrl/i.test(e))).toBe(true);
    expect(nemoErrors.some((e) => /termsUrl/i.test(e))).toBe(true);
    expect(nemoErrors.some((e) => /restrictions/i.test(e))).toBe(true);
  });
});

describe("buildAudioPacks", () => {
  function setupTempRoot(
    exams: Array<{ id: string; hasSourceAudio?: boolean }>,
  ): string {
    const root = mkdtempSync(join(tmpdir(), "audio-packs-test-"));
    mkdirSync(join(root, "infra/dataset_n4_exams"), { recursive: true });
    writeFileSync(
      join(root, "infra/dataset_n4_exams/manifest.json"),
      JSON.stringify({ exams }),
    );
    return root;
  }

  it("blocks audio-n4-exams when profile is public-open or personal-study in CI", () => {
    const root = setupTempRoot([{ id: "n4-2024-07", hasSourceAudio: true }]);
    try {
      expect(() =>
        buildAudioPacks(root, { profile: "public-open", env: {} }),
      ).toThrow(/personal-study/i);
      expect(() =>
        buildAudioPacks(root, {
          profile: "personal-study",
          env: { CI: "true" },
        }),
      ).toThrow(/CI/i);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("fails fast when hasSourceAudio is true but source directory is missing or empty", () => {
    const rootMissing = setupTempRoot([
      { id: "n4-2024-07", hasSourceAudio: true },
    ]);
    try {
      expect(() =>
        buildAudioPacks(rootMissing, { profile: "personal-study", env: {} }),
      ).toThrow(/missing|not exist|audio/i);
    } finally {
      rmSync(rootMissing, { recursive: true, force: true });
    }

    const rootEmpty = setupTempRoot([
      { id: "n4-2024-07", hasSourceAudio: true },
    ]);
    mkdirSync(join(rootEmpty, "infra/dataset_n4_exams/audio/n4-2024-07"), {
      recursive: true,
    });
    try {
      expect(() =>
        buildAudioPacks(rootEmpty, { profile: "personal-study", env: {} }),
      ).toThrow(/0 audio|no audio|empty/i);
    } finally {
      rmSync(rootEmpty, { recursive: true, force: true });
    }
  });

  it("outputs under infra/extensions-dist/personal/n4 with real durationSec and valid CREDITS-AUDIO.json", () => {
    const root = setupTempRoot([{ id: "n4-2024-07", hasSourceAudio: true }]);
    const audioDir = join(root, "infra/dataset_n4_exams/audio/n4-2024-07");
    mkdirSync(audioDir, { recursive: true });
    writeFileSync(join(audioDir, "full.mp3"), Buffer.from("fake-mp3"));

    const fakeOpusBytes = Buffer.from([0x4f, 0x67, 0x67, 0x53, 0x00, 0x02]);
    const mockExec = vi.fn((cmd: string, args: string[]) => {
      if (cmd === "ffmpeg") {
        const outPath = args.at(-1);
        if (!outPath) throw new Error("missing output path");
        writeFileSync(outPath, fakeOpusBytes);
        return Buffer.alloc(0);
      }
      if (cmd === "ffprobe") {
        return "123.456\n";
      }
      throw new Error(`Unexpected command: ${cmd}`);
    });

    try {
      const result = buildAudioPacks(root, {
        version: "1.2.3",
        profile: "personal-study",
        env: {},
        exec: mockExec as unknown as typeof execFileSync,
      });

      expect(result.tarPath).toBe(
        join(
          root,
          "infra/extensions-dist/personal/n4/audio-n4-exams-1.2.3.tar",
        ),
      );
      const tarBytes = readFileSync(result.tarPath);
      const unpacked = unpackTarEntries(toArrayBufferView(tarBytes));
      expect(unpacked.has("manifest.json")).toBe(true);
      expect(unpacked.has("CREDITS-AUDIO.json")).toBe(true);
      expect(unpacked.has("n4-2024-07/full.opus")).toBe(true);

      const expectedClipSha = createHash("sha256")
        .update(fakeOpusBytes)
        .digest("hex");
      const manifest = JSON.parse(
        Buffer.from(unpacked.get("manifest.json") ?? []).toString("utf8"),
      ) as AudioPackManifest;
      expect(manifest.tracks["n4-2024-07/full.opus"]).toEqual({
        path: "n4-2024-07/full.opus",
        durationSec: 123.46,
        sha256: expectedClipSha,
      });

      const credits = JSON.parse(
        Buffer.from(unpacked.get("CREDITS-AUDIO.json") ?? []).toString("utf8"),
      ) as CreditsAudioFile;
      expect(validateCreditsAudio(credits)).toEqual([]);
      expect(credits.entries).toHaveLength(1);
      expect(credits.entries[0]?.entryKey).toBe("n4-2024-07/full.opus");
      expect(credits.entries[0]?.sha256).toBe(expectedClipSha);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("maps a single recording.mp3 to <exam.id>/full.opus and rejects ambiguous multi-file exam directories without full.*", () => {
    const singleRoot = setupTempRoot([
      { id: "n4-2024-12", hasSourceAudio: true },
    ]);
    const singleAudioDir = join(
      singleRoot,
      "infra/dataset_n4_exams/audio/n4-2024-12",
    );
    mkdirSync(singleAudioDir, { recursive: true });
    writeFileSync(join(singleAudioDir, "recording.mp3"), Buffer.from("fake"));

    const fakeOpusBytes = Buffer.from([0x4f, 0x67, 0x67, 0x53, 0x01]);
    const mockExec = vi.fn((cmd: string, args: string[]) => {
      if (cmd === "ffmpeg") {
        const outPath = args.at(-1);
        if (!outPath) throw new Error("missing output path");
        writeFileSync(outPath, fakeOpusBytes);
        return Buffer.alloc(0);
      }
      if (cmd === "ffprobe") return "60.5\n";
      throw new Error(`Unexpected command: ${cmd}`);
    });

    try {
      const result = buildAudioPacks(singleRoot, {
        version: "1.0.0",
        profile: "personal-study",
        env: {},
        exec: mockExec as unknown as typeof execFileSync,
      });
      const unpacked = unpackTarEntries(
        toArrayBufferView(readFileSync(result.tarPath)),
      );
      expect(unpacked.has("n4-2024-12/full.opus")).toBe(true);
      expect(unpacked.has("n4-2024-12/recording.opus")).toBe(false);
    } finally {
      rmSync(singleRoot, { recursive: true, force: true });
    }

    const ambiguousRoot = setupTempRoot([
      { id: "n4-2024-12", hasSourceAudio: true },
    ]);
    const ambiguousAudioDir = join(
      ambiguousRoot,
      "infra/dataset_n4_exams/audio/n4-2024-12",
    );
    mkdirSync(ambiguousAudioDir, { recursive: true });
    writeFileSync(join(ambiguousAudioDir, "q01.mp3"), Buffer.from("fake1"));
    writeFileSync(join(ambiguousAudioDir, "q02.mp3"), Buffer.from("fake2"));

    try {
      expect(() =>
        buildAudioPacks(ambiguousRoot, {
          profile: "personal-study",
          env: {},
          exec: mockExec as unknown as typeof execFileSync,
        }),
      ).toThrow(/full\.\(mp3\|wav\|m4a\|ogg\)/i);
    } finally {
      rmSync(ambiguousRoot, { recursive: true, force: true });
    }
  });
});
