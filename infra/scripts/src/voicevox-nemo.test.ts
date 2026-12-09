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
import { unpackAndValidateLocalTarPack } from "../../../frontend/src/adapters/extensions/dexieExtensionStore";
import { unpackTarEntries } from "../../../frontend/src/adapters/extensions/extensionTransport";
import {
  type CreditsAudioFile,
  validateCreditsAudio,
} from "./build-audio-packs";
import {
  type BlindReviewSheet,
  HARD_CASE_CATEGORIES,
  type NemoSynthConfig,
  computeNemoSynthConfigHash,
} from "./nemo-spotcheck";
import {
  NEMO_ML_RESTRICTION,
  NEMO_TERMS_URL,
  NOTICE_VOICEVOX_NEMO_TEXT,
  type NemoAccentPhrase,
  type NemoAudioQuery,
  type NemoHttpClient,
  type NemoTier2Clip,
  applyPitchToAudioQuery,
  assertLocalNemoEndpoint,
  buildNemoTier2Pack,
  createNemoHttpClient,
  runVoicevoxNemoCli,
  synthesizeWithNemo,
  verifyHeibanVsOdakaWithParticle,
} from "./voicevox-nemo";

function toArrayBufferView(buf: Buffer): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(buf.byteLength));
  out.set(buf);
  return out;
}

function buildValidOggOpusPayload(sampleIndex: number): Buffer {
  const oggCrc32 = (page: Uint8Array): number => {
    let crc = 0;
    for (let i = 0; i < page.byteLength; i++) {
      const byte = i >= 22 && i <= 25 ? 0 : (page[i] ?? 0);
      crc ^= (byte << 24) >>> 0;
      for (let b = 0; b < 8; b++) {
        crc =
          (crc & 0x8000_0000) !== 0
            ? ((crc << 1) ^ 0x04c1_1db7) >>> 0
            : (crc << 1) >>> 0;
      }
    }
    return crc >>> 0;
  };
  const makeOggPage = (
    headerType: number,
    granulePos: number,
    seq: number,
    packet: Uint8Array,
  ): Uint8Array => {
    const page = new Uint8Array(27 + 1 + packet.byteLength);
    page.set([0x4f, 0x67, 0x67, 0x53, 0x00, headerType], 0);
    page[6] = granulePos & 0xff;
    page[7] = (granulePos >>> 8) & 0xff;
    page[18] = seq & 0xff;
    page[26] = 1;
    page[27] = packet.byteLength;
    page.set(packet, 28);
    const crc = oggCrc32(page);
    page[22] = crc & 0xff;
    page[23] = (crc >>> 8) & 0xff;
    page[24] = (crc >>> 16) & 0xff;
    page[25] = (crc >>> 24) & 0xff;
    return page;
  };
  const opusHead = new Uint8Array(19);
  opusHead.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64, 0x01, 0x01], 0);
  opusHead.set([0x80, 0xbb, 0x00, 0x00], 12);
  const opusTags = new Uint8Array(16);
  opusTags.set([0x4f, 0x70, 0x75, 0x73, 0x54, 0x61, 0x67, 0x73], 0);
  const p1 = makeOggPage(0x02, 0, 0, opusHead);
  const p2 = makeOggPage(0x00, 0, 1, opusTags);
  const p3 = makeOggPage(
    0x04,
    960,
    2,
    new Uint8Array([0xf8, 0xff, 0xfe, sampleIndex & 0xff]),
  );
  return Buffer.concat([Buffer.from(p1), Buffer.from(p2), Buffer.from(p3)]);
}

function makeSakuraQuery(accent = 0): NemoAudioQuery {
  return {
    accent_phrases: [
      {
        moras: [
          {
            text: "サ",
            consonant: "s",
            consonant_length: 0.08,
            vowel: "a",
            vowel_length: 0.1,
            pitch: 5.1,
          },
          {
            text: "ク",
            consonant: "k",
            consonant_length: 0.07,
            vowel: "u",
            vowel_length: 0.09,
            pitch: 5.5,
          },
          {
            text: "ラ",
            consonant: "r",
            consonant_length: 0.05,
            vowel: "a",
            vowel_length: 0.12,
            pitch: 5.4,
          },
        ],
        accent,
      },
    ],
    speedScale: 1,
    pitchScale: 0,
    intonationScale: 1,
    volumeScale: 1,
    prePhonemeLength: 0.1,
    postPhonemeLength: 0.1,
    outputSamplingRate: 24000,
    outputStereo: false,
  };
}

function makeFixtureClipsAndSheet(
  synthConfig: NemoSynthConfig = { speakerId: 10001, speedScale: 1.0 },
): {
  clips: NemoTier2Clip[];
  sheet: BlindReviewSheet;
  synthConfig: NemoSynthConfig;
} {
  const clips: NemoTier2Clip[] = [];
  const samples: BlindReviewSheet["samples"] = [];

  for (let i = 0; i < 30; i++) {
    const vocabId = `n4-nemo-${String(i + 1).padStart(3, "0")}`;
    const entryKey = `${vocabId}.opus`;
    const opusBytes = buildValidOggOpusPayload(i + 1);
    const clipSha256 = createHash("sha256").update(opusBytes).digest("hex");
    const category =
      HARD_CASE_CATEGORIES[i % HARD_CASE_CATEGORIES.length] ?? "long-vowel";

    clips.push({
      vocabId,
      opusBytes,
      durationSec: 0.85,
      speakerId: synthConfig.speakerId,
    });
    samples.push({
      sampleId: `sample-${String(i + 1).padStart(3, "0")}`,
      word: `単語${i + 1}`,
      reading: `たんご${i + 1}`,
      category,
      audioFile: entryKey,
      clipSha256,
      verdict: "pass",
    });
  }

  const sheet: BlindReviewSheet = {
    schemaVersion: 1,
    engine: "voicevox-nemo",
    reportLabel: "Mẫu spot-check",
    minSamples: 30,
    maxSamples: 50,
    speakerId: synthConfig.speakerId,
    synthConfigHash: computeNemoSynthConfigHash(synthConfig),
    minPassRate: 0.9,
    reviewer: "qa-reviewer",
    reviewedAt: "2026-12-09T10:00:00.000Z",
    samples,
  };

  return { clips, sheet, synthConfig };
}

describe("VOICEVOX Nemo constants and notice text", () => {
  it("exports required terms URL, ML restriction, and full NOTICE text", () => {
    expect(NEMO_TERMS_URL).toBe("https://voicevox.hiroshiba.jp/nemo/term/");
    expect(NEMO_ML_RESTRICTION).toBe("機械学習での利用");
    expect(NOTICE_VOICEVOX_NEMO_TEXT).toContain(NEMO_TERMS_URL);
    expect(NOTICE_VOICEVOX_NEMO_TEXT).toContain(NEMO_ML_RESTRICTION);
    expect(NOTICE_VOICEVOX_NEMO_TEXT).toContain("公開停止");
    expect(NOTICE_VOICEVOX_NEMO_TEXT).toContain("dừng công bố");
  });
});

describe("assertLocalNemoEndpoint", () => {
  it("accepts http://127.0.0.1 and http://localhost endpoints", () => {
    const u1 = assertLocalNemoEndpoint("http://127.0.0.1:50121");
    expect(u1.hostname).toBe("127.0.0.1");
    expect(u1.port).toBe("50121");

    const u2 = assertLocalNemoEndpoint("http://localhost:50121/");
    expect(u2.hostname).toBe("localhost");
  });

  it("rejects remote hosts, https, credentials, and non-loopback addresses", () => {
    const invalid = [
      "https://api.example.com",
      "https://127.0.0.1:50121",
      "https://localhost:50121",
      "http://example.com:50121",
      "http://user:pass@127.0.0.1:50121",
      "http://127.0.0.2:50121",
      "http://0.0.0.0:50121",
      "http://[::1]:50121",
      "http://localhost.evil.com:50121",
      "not-a-url",
    ];
    for (const url of invalid) {
      expect(
        () => assertLocalNemoEndpoint(url),
        `should reject ${url}`,
      ).toThrow();
    }
  });
});

describe("createNemoHttpClient", () => {
  it("rejects non-local baseUrl at creation time", () => {
    expect(() => createNemoHttpClient("https://api.example.com")).toThrow();
  });

  it("enforces redirect: 'error' on every HTTP request", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.includes("/audio_query")) {
        return new Response(JSON.stringify(makeSakuraQuery(0)), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/mora_pitch")) {
        return new Response(JSON.stringify(makeSakuraQuery(3).accent_phrases), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/synthesis")) {
        return new Response(new Uint8Array([0x52, 0x49, 0x46, 0x46]), {
          status: 200,
          headers: { "content-type": "audio/wav" },
        });
      }
      return new Response("not found", { status: 404 });
    });

    const client = createNemoHttpClient("http://127.0.0.1:50121", mockFetch);
    const q = await client.audioQuery("さくら", 10001);
    const phrases = await client.moraPitch(q.accent_phrases, 10001);
    const wav = await client.synthesis(
      { ...q, accent_phrases: phrases },
      10001,
    );

    expect(wav).toEqual(new Uint8Array([0x52, 0x49, 0x46, 0x46]));
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(call.init?.redirect).toBe("error");
      expect(call.init?.method).toBe("POST");
      expect(call.url.startsWith("http://127.0.0.1:50121/")).toBe(true);
    }
  });
});

describe("applyPitchToAudioQuery", () => {
  it("maps downstep=0 (heiban) to moraCount for Nemo without mutating input", () => {
    const input = makeSakuraQuery(0);
    const snapshot = JSON.stringify(input);

    const out = applyPitchToAudioQuery(input, 0);

    expect(out.accent_phrases[0]?.accent).toBe(3);
    expect(JSON.stringify(input)).toBe(snapshot);
    expect(out).not.toBe(input);
    expect(out.accent_phrases).not.toBe(input.accent_phrases);
    expect(out.accent_phrases[0]).not.toBe(input.accent_phrases[0]);
  });

  it("maps 1 <= downstep <= moraCount directly", () => {
    const input = makeSakuraQuery(0);
    expect(applyPitchToAudioQuery(input, 1).accent_phrases[0]?.accent).toBe(1);
    expect(applyPitchToAudioQuery(input, 2).accent_phrases[0]?.accent).toBe(2);
    expect(applyPitchToAudioQuery(input, 3).accent_phrases[0]?.accent).toBe(3);
  });

  it("throws on out-of-range, non-integer downstep, or empty accent_phrases", () => {
    const input = makeSakuraQuery(0);
    expect(() => applyPitchToAudioQuery(input, -1)).toThrow();
    expect(() => applyPitchToAudioQuery(input, 4)).toThrow();
    expect(() => applyPitchToAudioQuery(input, 1.5)).toThrow();
    expect(() => applyPitchToAudioQuery(input, Number.NaN)).toThrow();
    expect(() =>
      applyPitchToAudioQuery({ ...input, accent_phrases: [] }, 0),
    ).toThrow();
    expect(() =>
      applyPitchToAudioQuery(
        { ...input, accent_phrases: [{ moras: [], accent: 0 }] },
        0,
      ),
    ).toThrow();
  });
});

describe("synthesizeWithNemo", () => {
  it("passes the exact AccentPhrase[] returned by /mora_pitch into /synthesis", async () => {
    const initialQuery = makeSakuraQuery(0);
    const returnedByMoraPitch: NemoAccentPhrase[] = [
      {
        moras: [
          {
            text: "サ",
            consonant: "s",
            consonant_length: 0.08,
            vowel: "a",
            vowel_length: 0.1,
            pitch: 4.9,
          },
          {
            text: "ク",
            consonant: "k",
            consonant_length: 0.07,
            vowel: "u",
            vowel_length: 0.09,
            pitch: 5.8,
          },
          {
            text: "ラ",
            consonant: "r",
            consonant_length: 0.05,
            vowel: "a",
            vowel_length: 0.12,
            pitch: 5.75,
          },
        ],
        accent: 3,
      },
    ];
    let moraPitchInput: readonly NemoAccentPhrase[] | undefined;
    let synthesisInput: NemoAudioQuery | undefined;

    const client: NemoHttpClient = {
      audioQuery: vi.fn(async () => initialQuery),
      moraPitch: vi.fn(async (phrases) => {
        moraPitchInput = phrases;
        return returnedByMoraPitch;
      }),
      synthesis: vi.fn(async (query) => {
        synthesisInput = query;
        return new Uint8Array([1, 2, 3, 4]);
      }),
    };

    const result = await synthesizeWithNemo(client, {
      text: "さくら",
      speakerId: 10001,
      downstep: 0,
    });

    expect(moraPitchInput?.[0]?.accent).toBe(3);
    expect(synthesisInput?.accent_phrases).toBe(returnedByMoraPitch);
    expect(result.accentPhrases).toBe(returnedByMoraPitch);
    expect(result.wavBytes).toEqual(new Uint8Array([1, 2, 3, 4]));
  });
});

describe("verifyHeibanVsOdakaWithParticle", () => {
  it("distinguishes heiban vs odaka using F0 of trailing が returned by /mora_pitch", async () => {
    const makeGaQuery = (): NemoAudioQuery => ({
      accent_phrases: [
        {
          moras: [
            { text: "サ", vowel: "a", vowel_length: 0.1, pitch: 5.0 },
            { text: "ク", vowel: "u", vowel_length: 0.1, pitch: 5.0 },
            { text: "ラ", vowel: "a", vowel_length: 0.1, pitch: 5.0 },
            { text: "ガ", vowel: "a", vowel_length: 0.1, pitch: 5.0 },
          ],
          accent: 0,
        },
      ],
    });

    const queriedTexts: string[] = [];
    const requestedAccents: number[] = [];

    const client: NemoHttpClient = {
      audioQuery: vi.fn(async (text) => {
        queriedTexts.push(text);
        return makeGaQuery();
      }),
      moraPitch: vi.fn(async (phrases) => {
        const first = phrases[0];
        if (!first) throw new Error("missing first phrase");
        const accent = first.accent;
        requestedAccents.push(accent);
        const particlePitch = accent === 4 ? 5.82 : 4.71;
        return [
          {
            ...first,
            moras: [
              { text: "サ", vowel: "a", vowel_length: 0.1, pitch: 5.0 },
              { text: "ク", vowel: "u", vowel_length: 0.1, pitch: 5.8 },
              { text: "ラ", vowel: "a", vowel_length: 0.1, pitch: 5.8 },
              {
                text: "ガ",
                vowel: "a",
                vowel_length: 0.1,
                pitch: particlePitch,
              },
            ],
          },
        ];
      }),
      synthesis: vi.fn(async () => new Uint8Array()),
    };

    const verdict = await verifyHeibanVsOdakaWithParticle(
      client,
      "さくら",
      10001,
    );

    expect(queriedTexts).toEqual(["さくらが", "さくらが"]);
    expect(requestedAccents).toEqual([4, 3]);
    expect(verdict.heibanParticlePitch).toBeCloseTo(5.82);
    expect(verdict.odakaParticlePitch).toBeCloseTo(4.71);
    expect(verdict.distinguishable).toBe(true);
    expect(verdict.status).toBe("ok");
  });

  it("reports distinguishable=false when heiban particle pitch is not higher than odaka", async () => {
    const makeGaQuery = (): NemoAudioQuery => ({
      accent_phrases: [
        {
          moras: [
            { text: "ハ", vowel: "a", vowel_length: 0.1, pitch: 5.0 },
            { text: "シ", vowel: "i", vowel_length: 0.1, pitch: 5.0 },
            { text: "ガ", vowel: "a", vowel_length: 0.1, pitch: 5.0 },
          ],
          accent: 0,
        },
      ],
    });

    const client: NemoHttpClient = {
      audioQuery: vi.fn(async () => makeGaQuery()),
      moraPitch: vi.fn(async (phrases) => {
        const first = phrases[0];
        if (!first) throw new Error("missing first phrase");
        return [
          {
            ...first,
            moras: [
              { text: "ハ", vowel: "a", vowel_length: 0.1, pitch: 5.0 },
              { text: "シ", vowel: "i", vowel_length: 0.1, pitch: 5.6 },
              { text: "ガ", vowel: "a", vowel_length: 0.1, pitch: 5.1 },
            ],
          },
        ];
      }),
      synthesis: vi.fn(async () => new Uint8Array()),
    };

    const verdict = await verifyHeibanVsOdakaWithParticle(
      client,
      "はし",
      10001,
    );
    expect(verdict.distinguishable).toBe(false);
    expect(verdict.status).toBe("ok");
  });

  it("returns status='unsupported-segmentation' when audio_query splits word and particle across multiple phrases", async () => {
    const splitQuery: NemoAudioQuery = {
      accent_phrases: [
        {
          moras: [
            { text: "サ", vowel: "a", vowel_length: 0.1, pitch: 5.0 },
            { text: "ク", vowel: "u", vowel_length: 0.1, pitch: 5.6 },
            { text: "ラ", vowel: "a", vowel_length: 0.1, pitch: 5.6 },
          ],
          accent: 0,
        },
        {
          moras: [{ text: "ガ", vowel: "a", vowel_length: 0.1, pitch: 5.2 }],
          accent: 1,
        },
      ],
    };

    const moraPitchSpy = vi.fn(async (phrases: readonly NemoAccentPhrase[]) => [
      ...phrases,
    ]);
    const client: NemoHttpClient = {
      audioQuery: vi.fn(async () => splitQuery),
      moraPitch: moraPitchSpy,
      synthesis: vi.fn(async () => new Uint8Array()),
    };

    const verdict = await verifyHeibanVsOdakaWithParticle(
      client,
      "さくら",
      10001,
    );
    expect(verdict.distinguishable).toBe(false);
    expect(verdict.status).toBe("unsupported-segmentation");
    expect(moraPitchSpy).not.toHaveBeenCalled();
  });
});

describe("buildNemoTier2Pack", () => {
  it("fails fast if profile is public-open, enableNemo is false, or acceptNemoTerms is false", () => {
    const tmp = mkdtempSync(join(tmpdir(), "nemo-pack-gate-"));
    try {
      const { clips, sheet, synthConfig } = makeFixtureClipsAndSheet();
      const outDir = join(tmp, "out");

      expect(() =>
        buildNemoTier2Pack({
          root: tmp,
          packId: "audio-n4-vocab",
          profile: "public-open",
          env: {},
          enableNemo: true,
          acceptNemoTerms: true,
          blindReviewSheet: sheet,
          synthConfig,
          clips,
          outDir,
        }),
      ).toThrow(/personal-study/i);

      expect(() =>
        buildNemoTier2Pack({
          root: tmp,
          packId: "audio-n4-vocab",
          profile: "personal-study",
          env: {},
          enableNemo: false,
          acceptNemoTerms: true,
          blindReviewSheet: sheet,
          synthConfig,
          clips,
          outDir,
        }),
      ).toThrow(/enableNemo/i);

      expect(() =>
        buildNemoTier2Pack({
          root: tmp,
          packId: "audio-n4-vocab",
          profile: "personal-study",
          env: {},
          enableNemo: true,
          acceptNemoTerms: false,
          blindReviewSheet: sheet,
          synthConfig,
          clips,
          outDir,
        }),
      ).toThrow(/acceptNemoTerms/i);

      expect(() =>
        buildNemoTier2Pack({
          root: tmp,
          packId: "audio-n4-vocab",
          profile: "personal-study",
          env: { CI: "true" },
          enableNemo: true,
          acceptNemoTerms: true,
          blindReviewSheet: sheet,
          synthConfig,
          clips,
          outDir,
        }),
      ).toThrow(/CI/i);

      expect(() =>
        buildNemoTier2Pack({
          root: tmp,
          packId: "audio-n4-vocab",
          profile: "personal-study",
          env: { GITHUB_ACTIONS: "true" },
          enableNemo: true,
          acceptNemoTerms: true,
          blindReviewSheet: sheet,
          synthConfig,
          clips,
          outDir,
        }),
      ).toThrow(/CI/i);

      expect(existsSync(outDir)).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("refuses to write archive when blind review sheet fails validation, speakerId differs, or synthConfigHash mismatches", () => {
    const tmp = mkdtempSync(join(tmpdir(), "nemo-pack-review-fail-"));
    try {
      const { clips, sheet, synthConfig } = makeFixtureClipsAndSheet();
      const outDir = join(tmp, "out");

      const tamperedSheet: BlindReviewSheet = {
        ...sheet,
        samples: sheet.samples.map((s, idx) =>
          idx === 0 ? { ...s, clipSha256: "f".repeat(64) } : s,
        ),
      };
      expect(() =>
        buildNemoTier2Pack({
          root: tmp,
          packId: "audio-n4-vocab",
          profile: "personal-study",
          env: {},
          enableNemo: true,
          acceptNemoTerms: true,
          blindReviewSheet: tamperedSheet,
          synthConfig,
          clips,
          outDir,
        }),
      ).toThrow(/spot-check|blind-review/i);

      // Per-clip speaker mismatch (F-14)
      const mixedSpeakerClips = clips.map((c, idx) =>
        idx === 1 ? { ...c, speakerId: 99999 } : c,
      );
      expect(() =>
        buildNemoTier2Pack({
          root: tmp,
          packId: "audio-n4-vocab",
          profile: "personal-study",
          env: {},
          enableNemo: true,
          acceptNemoTerms: true,
          blindReviewSheet: sheet,
          synthConfig,
          clips: mixedSpeakerClips,
          outDir,
        }),
      ).toThrow(/speakerId/i);

      // synthConfigHash mismatch (F-14)
      expect(() =>
        buildNemoTier2Pack({
          root: tmp,
          packId: "audio-n4-vocab",
          profile: "personal-study",
          env: {},
          enableNemo: true,
          acceptNemoTerms: true,
          blindReviewSheet: sheet,
          synthConfig: { speakerId: 10001, speedScale: 1.25 },
          clips,
          outDir,
        }),
      ).toThrow(/spot-check|synthConfigHash/i);

      expect(existsSync(outDir)).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("packages tar compatible with unpackAndValidateLocalTarPack, writes sidecar NOTICE, and isolates default output in personal/nemo/", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "nemo-pack-ok-"));
    try {
      const { clips, sheet, synthConfig } = makeFixtureClipsAndSheet();

      const result = buildNemoTier2Pack({
        root: tmp,
        packId: "audio-n4-vocab",
        profile: "personal-study",
        env: {},
        enableNemo: true,
        acceptNemoTerms: true,
        blindReviewSheet: sheet,
        synthConfig,
        clips,
        version: "1.0.0",
      });

      expect(result.clipCount).toBe(30);
      expect(result.passRate).toBe(1);
      // F-16: isolated staging dir and distinct filename
      expect(result.tarPath.replace(/\\/g, "/")).toMatch(
        /infra\/extensions-dist\/personal\/nemo\/audio-n4-vocab-nemo-1\.0\.0\.tar$/,
      );
      expect(existsSync(result.tarPath)).toBe(true);
      expect(existsSync(result.noticePath)).toBe(true);
      expect(existsSync(result.manifestPath)).toBe(true);

      const noticeOnDisk = readFileSync(result.noticePath, "utf8");
      expect(noticeOnDisk).toContain(NEMO_ML_RESTRICTION);
      expect(noticeOnDisk).toContain(NEMO_TERMS_URL);
      expect(noticeOnDisk).toContain("公開停止");

      // F-07: NOTICE-VOICEVOX-NEMO.txt is sidecar only (not inside .tar)
      const tarBytes = readFileSync(result.tarPath);
      const unpacked = unpackTarEntries(toArrayBufferView(tarBytes));
      expect(unpacked.has("manifest.json")).toBe(true);
      expect(unpacked.has("CREDITS-AUDIO.json")).toBe(true);
      expect(unpacked.has("NOTICE-VOICEVOX-NEMO.txt")).toBe(false);
      expect(unpacked.has("n4-nemo-001.opus")).toBe(true);

      // F-07: must pass production frontend unpackAndValidateLocalTarPack directly
      const validated = await unpackAndValidateLocalTarPack(
        "audio-n4-vocab",
        toArrayBufferView(tarBytes),
      );
      expect(validated.version).toBe("1.0.0");
      expect(validated.unpacked.size).toBe(32); // manifest + CREDITS-AUDIO + 30 opus clips

      const creditsRaw = unpacked.get("CREDITS-AUDIO.json");
      expect(creditsRaw).toBeDefined();
      const credits = JSON.parse(
        Buffer.from(creditsRaw ?? new Uint8Array()).toString("utf8"),
      ) as CreditsAudioFile;
      expect(validateCreditsAudio(credits)).toEqual([]);
      expect(credits.profile).toBe("personal-study");
      expect(credits.entries).toHaveLength(30);
      expect(credits.entries[0]?.source).toBe("voicevox-nemo");
      expect(credits.entries[0]?.license).toBe("VOICEVOX-Nemo-Terms");
      expect(credits.entries[0]?.termsUrl).toBe(NEMO_TERMS_URL);
      expect(
        credits.entries[0]?.restrictions?.some((r) =>
          r.includes(NEMO_ML_RESTRICTION),
        ),
      ).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("runVoicevoxNemoCli", () => {
  it("fails fast with exit code 1 on public-open or missing required flags", () => {
    const errors: string[] = [];
    const io = {
      env: {},
      stdout: () => {},
      stderr: (line: string) => errors.push(line),
    };

    expect(
      runVoicevoxNemoCli(
        ["--profile=public-open", "--enable-nemo", "--accept-nemo-terms"],
        io,
      ),
    ).toBe(1);
    expect(errors.at(-1)).toMatch(/personal-study/i);

    expect(
      runVoicevoxNemoCli(
        ["--profile=personal-study", "--accept-nemo-terms"],
        io,
      ),
    ).toBe(1);
    expect(errors.at(-1)).toMatch(/--enable-nemo/i);

    expect(
      runVoicevoxNemoCli(["--profile=personal-study", "--enable-nemo"], io),
    ).toBe(1);
    expect(errors.at(-1)).toMatch(/--accept-nemo-terms/i);
  });

  it("builds pack via CLI when personal-study, --enable-nemo, --accept-nemo-terms, and valid inputs are passed", () => {
    const tmp = mkdtempSync(join(tmpdir(), "nemo-cli-ok-"));
    try {
      const { clips, sheet, synthConfig } = makeFixtureClipsAndSheet();
      const opusDir = join(tmp, "opus");
      mkdirSync(opusDir, { recursive: true });

      const diskClips = clips.map((clip) => {
        const opusPath = join(opusDir, `${clip.vocabId}.opus`);
        writeFileSync(opusPath, clip.opusBytes ?? Buffer.alloc(0));
        return {
          vocabId: clip.vocabId,
          opusPath,
          durationSec: clip.durationSec,
          speakerId: clip.speakerId,
        };
      });

      const sheetPath = join(tmp, "sheet.json");
      const clipsPath = join(tmp, "clips.json");
      const synthConfigPath = join(tmp, "synth-config.json");
      writeFileSync(sheetPath, JSON.stringify(sheet, null, 2), "utf8");
      writeFileSync(clipsPath, JSON.stringify(diskClips, null, 2), "utf8");
      writeFileSync(
        synthConfigPath,
        JSON.stringify(synthConfig, null, 2),
        "utf8",
      );

      const stdoutLines: string[] = [];
      const stderrLines: string[] = [];
      const code = runVoicevoxNemoCli(
        [
          "--profile",
          "personal-study",
          "--enable-nemo",
          "--accept-nemo-terms",
          "--root",
          tmp,
          "--pack=audio-n4-vocab",
          "--version=1.0.0",
          "--sheet",
          sheetPath,
          "--clips",
          clipsPath,
          "--synth-config",
          synthConfigPath,
        ],
        {
          env: {},
          stdout: (line) => stdoutLines.push(line),
          stderr: (line) => stderrLines.push(line),
        },
      );

      expect(stderrLines).toEqual([]);
      expect(code).toBe(0);
      const parsed = JSON.parse(stdoutLines.join("\n")) as {
        tarPath: string;
        noticePath: string;
        clipCount: number;
      };
      expect(parsed.clipCount).toBe(30);
      expect(existsSync(parsed.tarPath)).toBe(true);
      expect(existsSync(parsed.noticePath)).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
