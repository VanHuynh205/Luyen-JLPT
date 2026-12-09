import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { splitMorae } from "../../../frontend/src/core/audio/pitch";
import {
  MAX_EXTENSION_BYTES,
  isSafeEntryPath,
} from "../../../frontend/src/core/extensions/validate";
import {
  type AudioClipCredit,
  type AudioPackManifest,
  type CreditsAudioFile,
  type VocabAudioPackId,
  assertAllowedOutDirForProfile,
  createTarArchive,
  validateCreditsAudio,
} from "./build-audio-packs";
import {
  type BlindReviewSheet,
  type NemoSynthConfig,
  computeNemoSynthConfigHash,
  validateBlindReviewSheet,
} from "./nemo-spotcheck";
import { type PackProfile, resolvePackProfile } from "./packs";

export const NEMO_TERMS_URL = "https://voicevox.hiroshiba.jp/nemo/term/";
export const NEMO_ML_RESTRICTION = "機械学習での利用";

export const NOTICE_VOICEVOX_NEMO_TEXT = `VOICEVOX Nemo Audio Notice (Personal-Study Tier 2 Only)
=======================================================

This audio pack contains locally synthesized speech generated with VOICEVOX Nemo.
It is strictly restricted to the "personal-study" profile and MUST NOT be shipped
in "public-open" releases.

Terms of Use:
  ${NEMO_TERMS_URL}

Key Restrictions:
1. Prohibition of machine learning use (${NEMO_ML_RESTRICTION}):
   Generated audio MUST NOT be used for machine learning training, model distillation,
   or voice cloning datasets.
2. Rights-holder halt / takedown right (公開停止 / quyền yêu cầu dừng công bố):
   The rights-holder reserves the right to request halting publication or distribution
   (公開停止 / dừng công bố) at any time; upon such request, distribution must cease
   immediately.
3. Attribution:
   Synthesized using VOICEVOX Nemo in accordance with the official VOICEVOX Nemo terms.
`;

export interface NemoMora {
  text: string;
  consonant?: string | null;
  consonant_length?: number | null;
  vowel: string;
  vowel_length: number;
  pitch: number;
}

export interface NemoAccentPhrase {
  moras: NemoMora[];
  accent: number;
  pause_mora?: NemoMora | null;
  is_interrogative?: boolean;
}

export interface NemoAudioQuery {
  accent_phrases: NemoAccentPhrase[];
  speedScale?: number;
  pitchScale?: number;
  intonationScale?: number;
  volumeScale?: number;
  prePhonemeLength?: number;
  postPhonemeLength?: number;
  outputSamplingRate?: number;
  outputStereo?: boolean;
  kana?: string;
  [key: string]: unknown;
}

export interface NemoHttpClient {
  audioQuery(text: string, speakerId: number): Promise<NemoAudioQuery>;
  moraPitch(
    accentPhrases: readonly NemoAccentPhrase[],
    speakerId: number,
  ): Promise<NemoAccentPhrase[]>;
  synthesis(query: NemoAudioQuery, speakerId: number): Promise<Uint8Array>;
}

export interface SynthesizeWithNemoParams {
  text: string;
  speakerId: number;
  downstep: number;
  speedScale?: number;
  pitchScale?: number;
  intonationScale?: number;
  volumeScale?: number;
}

export interface SynthesizeWithNemoResult {
  wavBytes: Uint8Array;
  query: NemoAudioQuery;
  accentPhrases: NemoAccentPhrase[];
}

export interface HeibanVsOdakaVerification {
  heibanParticlePitch: number;
  odakaParticlePitch: number;
  distinguishable: boolean;
  status: "ok" | "unsupported-segmentation";
}

export interface NemoTier2Clip {
  vocabId: string;
  entryKey?: string;
  opusBytes?: Uint8Array;
  opusPath?: string;
  durationSec: number;
  speakerId?: number;
  attribution?: string;
  modifiedNote?: string;
}

export interface BuildNemoTier2PackOptions {
  root: string;
  packId: VocabAudioPackId;
  profile?: PackProfile;
  env?: NodeJS.ProcessEnv;
  enableNemo: boolean;
  acceptNemoTerms: boolean;
  blindReviewSheet: BlindReviewSheet;
  clips: readonly NemoTier2Clip[];
  outDir?: string;
  version?: string;
  bitrateKbps?: number;
  speakerId?: number;
  synthConfig?: NemoSynthConfig;
  maxArchiveBytes?: number;
}

export interface BuildNemoTier2PackResult {
  tarPath: string;
  noticePath: string;
  manifestPath: string;
  sha256: string;
  sizeBytes: number;
  clipCount: number;
  passRate: number;
}

const ALLOWED_LOCAL_HOSTS = new Set(["127.0.0.1", "localhost"]);
const TRAILING_GA_MORAS = new Set(["が", "ガ"]);

function assertValidSpeakerId(speakerId: number): void {
  if (!Number.isSafeInteger(speakerId) || speakerId < 0) {
    throw new Error(
      `Invalid VOICEVOX Nemo speakerId: expected non-negative safe integer, got ${speakerId}`,
    );
  }
}

export function assertLocalNemoEndpoint(url: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Invalid VOICEVOX Nemo endpoint URL: "${url}"`);
  }
  if (parsed.protocol !== "http:") {
    throw new Error(
      `VOICEVOX Nemo endpoint must use http:// loopback only (got "${parsed.protocol}")`,
    );
  }
  if (parsed.username || parsed.password) {
    throw new Error(
      "VOICEVOX Nemo endpoint must not contain embedded credentials",
    );
  }
  if (!ALLOWED_LOCAL_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(
      `VOICEVOX Nemo endpoint must target 127.0.0.1 or localhost only (got "${parsed.hostname}")`,
    );
  }
  return parsed;
}

export function createNemoHttpClient(
  baseUrl: string,
  fetchImpl: typeof fetch = fetch,
): NemoHttpClient {
  const endpoint = assertLocalNemoEndpoint(baseUrl);
  const baseHref = endpoint.href.endsWith("/")
    ? endpoint.href
    : `${endpoint.href}/`;

  const buildUrl = (path: string, params: Record<string, string>): string => {
    const target = new URL(path.replace(/^\/+/, ""), baseHref);
    for (const [k, v] of Object.entries(params)) {
      target.searchParams.set(k, v);
    }
    assertLocalNemoEndpoint(target.toString());
    return target.toString();
  };

  return {
    async audioQuery(text: string, speakerId: number): Promise<NemoAudioQuery> {
      assertValidSpeakerId(speakerId);
      const url = buildUrl("audio_query", {
        text,
        speaker: String(speakerId),
      });
      const response = await fetchImpl(url, {
        method: "POST",
        redirect: "error",
      });
      if (!response.ok) {
        throw new Error(
          `VOICEVOX Nemo /audio_query failed with HTTP ${response.status}`,
        );
      }
      const query = (await response.json()) as NemoAudioQuery;
      if (!query || !Array.isArray(query.accent_phrases)) {
        throw new Error(
          "VOICEVOX Nemo /audio_query returned invalid AudioQuery payload",
        );
      }
      return query;
    },

    async moraPitch(
      accentPhrases: readonly NemoAccentPhrase[],
      speakerId: number,
    ): Promise<NemoAccentPhrase[]> {
      assertValidSpeakerId(speakerId);
      const url = buildUrl("mora_pitch", { speaker: String(speakerId) });
      const response = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(accentPhrases),
        redirect: "error",
      });
      if (!response.ok) {
        throw new Error(
          `VOICEVOX Nemo /mora_pitch failed with HTTP ${response.status}`,
        );
      }
      const updated = (await response.json()) as NemoAccentPhrase[];
      if (!Array.isArray(updated)) {
        throw new Error(
          "VOICEVOX Nemo /mora_pitch returned invalid AccentPhrase[] payload",
        );
      }
      return updated;
    },

    async synthesis(
      query: NemoAudioQuery,
      speakerId: number,
    ): Promise<Uint8Array> {
      assertValidSpeakerId(speakerId);
      const url = buildUrl("synthesis", { speaker: String(speakerId) });
      const response = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(query),
        redirect: "error",
      });
      if (!response.ok) {
        throw new Error(
          `VOICEVOX Nemo /synthesis failed with HTTP ${response.status}`,
        );
      }
      return new Uint8Array(await response.arrayBuffer());
    },
  };
}

function cloneAccentPhrase(phrase: NemoAccentPhrase): NemoAccentPhrase {
  return {
    ...phrase,
    moras: phrase.moras.map((mora) => ({ ...mora })),
    ...(phrase.pause_mora !== undefined
      ? { pause_mora: phrase.pause_mora ? { ...phrase.pause_mora } : null }
      : {}),
  };
}

export function applyPitchToAudioQuery(
  query: NemoAudioQuery,
  downstep: number,
): NemoAudioQuery {
  if (
    !Array.isArray(query.accent_phrases) ||
    query.accent_phrases.length === 0
  ) {
    throw new Error("AudioQuery has empty accent_phrases");
  }
  const firstPhrase = query.accent_phrases[0];
  if (
    !firstPhrase ||
    !Array.isArray(firstPhrase.moras) ||
    firstPhrase.moras.length === 0
  ) {
    throw new Error("AudioQuery first accent_phrase has no moras");
  }
  const moraCount = firstPhrase.moras.length;
  if (!Number.isSafeInteger(downstep) || downstep < 0 || downstep > moraCount) {
    throw new Error(
      `Invalid downstep ${downstep} for moraCount ${moraCount} (expected integer in 0..${moraCount})`,
    );
  }

  // Keep 0 intact in learning data (pitch-*.json); for VOICEVOX Nemo synthesis,
  // heiban (downstep === 0) maps to moraCount so pitch stays high without dropping.
  const nemoAccent = downstep === 0 ? moraCount : downstep;
  const clonedPhrases = query.accent_phrases.map((phrase, idx) => {
    const cloned = cloneAccentPhrase(phrase);
    if (idx === 0) {
      cloned.accent = nemoAccent;
    }
    return cloned;
  });

  return {
    ...query,
    accent_phrases: clonedPhrases,
  };
}

export async function synthesizeWithNemo(
  client: NemoHttpClient,
  params: SynthesizeWithNemoParams,
): Promise<SynthesizeWithNemoResult> {
  if (!params.text.trim()) {
    throw new Error("synthesizeWithNemo requires non-empty text");
  }
  const rawQuery = await client.audioQuery(params.text, params.speakerId);
  const pitchedQuery = applyPitchToAudioQuery(rawQuery, params.downstep);
  const updatedPhrases = await client.moraPitch(
    pitchedQuery.accent_phrases,
    params.speakerId,
  );
  if (!Array.isArray(updatedPhrases) || updatedPhrases.length === 0) {
    throw new Error("VOICEVOX Nemo /mora_pitch returned empty accent_phrases");
  }

  // MUST pass the exact AccentPhrase[] returned by /mora_pitch into /synthesis.
  const finalQuery: NemoAudioQuery = {
    ...pitchedQuery,
    ...(params.speedScale !== undefined
      ? { speedScale: params.speedScale }
      : {}),
    ...(params.pitchScale !== undefined
      ? { pitchScale: params.pitchScale }
      : {}),
    ...(params.intonationScale !== undefined
      ? { intonationScale: params.intonationScale }
      : {}),
    ...(params.volumeScale !== undefined
      ? { volumeScale: params.volumeScale }
      : {}),
    accent_phrases: updatedPhrases,
  };

  const wavBytes = await client.synthesis(finalQuery, params.speakerId);
  return {
    wavBytes,
    query: finalQuery,
    accentPhrases: updatedPhrases,
  };
}

function getTrailingMora(
  phrases: readonly NemoAccentPhrase[],
): NemoMora | undefined {
  for (let i = phrases.length - 1; i >= 0; i--) {
    const moras = phrases[i]?.moras;
    if (Array.isArray(moras) && moras.length > 0) {
      return moras[moras.length - 1];
    }
  }
  return undefined;
}

function extractTrailingMoraPitch(
  phrases: readonly NemoAccentPhrase[],
  fallback?: number,
): number {
  const lastMora = getTrailingMora(phrases);
  if (
    lastMora &&
    typeof lastMora.pitch === "number" &&
    Number.isFinite(lastMora.pitch)
  ) {
    return lastMora.pitch;
  }
  if (fallback !== undefined) {
    return fallback;
  }
  throw new Error(
    "VOICEVOX Nemo /mora_pitch returned no valid trailing mora pitch",
  );
}

function isSinglePhraseWithTrailingGa(
  phrases: readonly NemoAccentPhrase[],
): boolean {
  if (phrases.length !== 1) return false;
  const moras = phrases[0]?.moras;
  if (!Array.isArray(moras) || moras.length < 2) return false;
  const lastMora = moras[moras.length - 1];
  return lastMora !== undefined && TRAILING_GA_MORAS.has(lastMora.text);
}

export async function verifyHeibanVsOdakaWithParticle(
  client: NemoHttpClient,
  reading: string,
  speakerId: number,
): Promise<HeibanVsOdakaVerification> {
  const trimmed = reading.trim();
  const moraCount = splitMorae(trimmed).length;
  if (moraCount === 0) {
    throw new Error(
      "verifyHeibanVsOdakaWithParticle requires non-empty reading",
    );
  }
  const phraseWithParticle = `${trimmed}が`;

  const heibanRaw = await client.audioQuery(phraseWithParticle, speakerId);
  const odakaRaw = await client.audioQuery(phraseWithParticle, speakerId);

  if (
    !isSinglePhraseWithTrailingGa(heibanRaw.accent_phrases) ||
    !isSinglePhraseWithTrailingGa(odakaRaw.accent_phrases)
  ) {
    return {
      heibanParticlePitch: extractTrailingMoraPitch(
        heibanRaw.accent_phrases,
        0,
      ),
      odakaParticlePitch: extractTrailingMoraPitch(odakaRaw.accent_phrases, 0),
      distinguishable: false,
      status: "unsupported-segmentation",
    };
  }

  const heibanQuery = applyPitchToAudioQuery(heibanRaw, 0);
  const heibanPhrases = await client.moraPitch(
    heibanQuery.accent_phrases,
    speakerId,
  );

  const odakaQuery = applyPitchToAudioQuery(odakaRaw, moraCount);
  const odakaPhrases = await client.moraPitch(
    odakaQuery.accent_phrases,
    speakerId,
  );

  if (
    !isSinglePhraseWithTrailingGa(heibanPhrases) ||
    !isSinglePhraseWithTrailingGa(odakaPhrases)
  ) {
    return {
      heibanParticlePitch: extractTrailingMoraPitch(heibanPhrases, 0),
      odakaParticlePitch: extractTrailingMoraPitch(odakaPhrases, 0),
      distinguishable: false,
      status: "unsupported-segmentation",
    };
  }

  const heibanParticlePitch = extractTrailingMoraPitch(heibanPhrases);
  const odakaParticlePitch = extractTrailingMoraPitch(odakaPhrases);

  return {
    heibanParticlePitch,
    odakaParticlePitch,
    distinguishable: heibanParticlePitch > odakaParticlePitch,
    status: "ok",
  };
}

export function buildNemoTier2Pack(
  options: BuildNemoTier2PackOptions,
): BuildNemoTier2PackResult {
  const profile = resolvePackProfile(options.profile, options.env);
  if (profile !== "personal-study") {
    throw new Error(
      `Refusing to build VOICEVOX Nemo Tier 2 pack under profile "${profile}". Only "personal-study" is permitted.`,
    );
  }
  if (!options.enableNemo) {
    throw new Error(
      "Refusing to build VOICEVOX Nemo Tier 2 pack: enableNemo must be true.",
    );
  }
  if (!options.acceptNemoTerms) {
    throw new Error(
      `Refusing to build VOICEVOX Nemo Tier 2 pack: acceptNemoTerms must be true (${NEMO_TERMS_URL}).`,
    );
  }

  const batchSpeakerId =
    options.synthConfig?.speakerId ??
    options.speakerId ??
    options.blindReviewSheet.speakerId;
  assertValidSpeakerId(batchSpeakerId);
  if (options.speakerId !== undefined && options.speakerId !== batchSpeakerId) {
    throw new Error(
      `VOICEVOX Nemo batch speakerId mismatch: options.speakerId=${options.speakerId} vs synthConfig.speakerId=${batchSpeakerId}`,
    );
  }
  if (options.blindReviewSheet.speakerId !== batchSpeakerId) {
    throw new Error(
      `VOICEVOX Nemo speakerId mismatch: batch speakerId=${batchSpeakerId} vs blindReviewSheet.speakerId=${options.blindReviewSheet.speakerId}`,
    );
  }
  const effectiveSynthConfig: NemoSynthConfig = options.synthConfig ?? {
    speakerId: batchSpeakerId,
  };
  const expectedSynthConfigHash =
    computeNemoSynthConfigHash(effectiveSynthConfig);

  const version = options.version ?? "1.0.0";
  const bitrateKbps = options.bitrateKbps ?? 28;
  if (!Number.isInteger(bitrateKbps) || bitrateKbps < 24 || bitrateKbps > 32) {
    throw new Error(
      `Opus bitrate must be an integer between 24 and 32 kbps (received ${bitrateKbps})`,
    );
  }
  const sizeLimit = Math.min(
    options.maxArchiveBytes ?? MAX_EXTENSION_BYTES,
    MAX_EXTENSION_BYTES,
  );

  // Separate Nemo staging dir so Tier 2 never overwrites Tier 1 audio-n4-vocab-<ver>.tar.
  const defaultOutDir = join(
    options.root,
    "infra/extensions-dist/personal/nemo",
  );
  const outDir = assertAllowedOutDirForProfile(
    options.root,
    options.outDir ?? defaultOutDir,
    profile,
  );

  if (options.clips.length === 0) {
    throw new Error(
      `Refusing to build empty VOICEVOX Nemo audio pack ${options.packId}: 0 clips.`,
    );
  }

  const actualClipHashes = new Map<string, string>();
  const tracks: AudioPackManifest["tracks"] = {};
  const creditEntries: AudioClipCredit[] = [];
  const tarEntries: Array<{ name: string; data: Buffer }> = [];

  for (const clip of options.clips) {
    const expectedKey = `${clip.vocabId}.opus`;
    const entryKey = clip.entryKey ?? expectedKey;
    if (entryKey !== expectedKey || !isSafeEntryPath(entryKey)) {
      throw new Error(
        `Invalid VOICEVOX Nemo clip entryKey "${entryKey}" (expected safe "${expectedKey}")`,
      );
    }
    if (actualClipHashes.has(entryKey)) {
      throw new Error(`Duplicate VOICEVOX Nemo clip entryKey: ${entryKey}`);
    }
    if (clip.speakerId !== undefined && clip.speakerId !== batchSpeakerId) {
      throw new Error(
        `VOICEVOX Nemo clip "${entryKey}" speakerId (${clip.speakerId}) does not match batch speakerId (${batchSpeakerId})`,
      );
    }
    if (!Number.isFinite(clip.durationSec) || clip.durationSec <= 0) {
      throw new Error(
        `Invalid durationSec for ${entryKey}: ${clip.durationSec}`,
      );
    }

    let data: Buffer;
    if (clip.opusBytes !== undefined) {
      data = Buffer.from(clip.opusBytes);
    } else if (clip.opusPath) {
      if (!existsSync(clip.opusPath)) {
        throw new Error(
          `Missing VOICEVOX Nemo Opus file for ${clip.vocabId}: ${clip.opusPath}`,
        );
      }
      data = readFileSync(clip.opusPath);
    } else {
      throw new Error(
        `VOICEVOX Nemo clip ${clip.vocabId} must provide opusBytes or opusPath`,
      );
    }
    if (data.byteLength === 0) {
      throw new Error(`VOICEVOX Nemo clip ${entryKey} has 0 bytes`);
    }

    const sha256 = createHash("sha256").update(data).digest("hex");
    actualClipHashes.set(entryKey, sha256);

    tracks[entryKey] = {
      path: entryKey,
      durationSec: Number(clip.durationSec.toFixed(2)),
      sha256,
    };
    creditEntries.push({
      entryKey,
      sha256,
      source: "voicevox-nemo",
      license: "VOICEVOX-Nemo-Terms",
      licenseUrl: NEMO_TERMS_URL,
      termsUrl: NEMO_TERMS_URL,
      attribution:
        clip.attribution ?? `VOICEVOX Nemo (speakerId=${batchSpeakerId})`,
      modifiedNote:
        clip.modifiedNote ??
        `Synthesized locally via VOICEVOX Nemo and encoded to Opus ${bitrateKbps} kbps mono voip`,
      restrictions: [
        NEMO_ML_RESTRICTION,
        "Personal-study-only; excluded from public-open releases",
        "Rights-holder may request halting publication/distribution (公開停止)",
      ],
    });
    tarEntries.push({ name: entryKey, data });
  }

  const review = validateBlindReviewSheet(
    options.blindReviewSheet,
    actualClipHashes,
    expectedSynthConfigHash,
  );
  if (!review.ok) {
    throw new Error(
      `VOICEVOX Nemo blind-review spot-check failed: ${review.errors.join("; ")}`,
    );
  }

  const packManifest: AudioPackManifest = {
    packId: options.packId,
    version,
    codec: "opus",
    bitrateKbps,
    tracks,
  };
  const manifestBytes = Buffer.from(
    `${JSON.stringify(packManifest, null, 2)}\n`,
    "utf8",
  );

  const creditsFile: CreditsAudioFile = {
    schemaVersion: 1,
    packId: options.packId,
    version,
    profile,
    generatedAt: new Date().toISOString(),
    entries: creditEntries,
  };
  const creditErrors = validateCreditsAudio(creditsFile);
  if (creditErrors.length > 0) {
    throw new Error(`Invalid CREDITS-AUDIO.json: ${creditErrors.join("; ")}`);
  }
  const creditsBytes = Buffer.from(
    `${JSON.stringify(creditsFile, null, 2)}\n`,
    "utf8",
  );
  const noticeBytes = Buffer.from(NOTICE_VOICEVOX_NEMO_TEXT, "utf8");

  // Only manifest.json, CREDITS-AUDIO.json, and declared <id>.opus entries belong inside .tar
  // (matching unpackAndValidateLocalTarPack); NOTICE-VOICEVOX-NEMO.txt is written as a sidecar.
  const tarBytes = createTarArchive([
    { name: "manifest.json", data: manifestBytes },
    { name: "CREDITS-AUDIO.json", data: creditsBytes },
    ...tarEntries,
  ]);
  if (tarBytes.byteLength > sizeLimit) {
    throw new Error(
      `VOICEVOX Nemo audio pack ${options.packId} tar size (${tarBytes.byteLength} bytes) exceeds limit (${sizeLimit} bytes, MAX_EXTENSION_BYTES=${MAX_EXTENSION_BYTES})`,
    );
  }

  mkdirSync(outDir, { recursive: true });
  const manifestPath = join(outDir, `${options.packId}-nemo.manifest.json`);
  const noticePath = join(outDir, "NOTICE-VOICEVOX-NEMO.txt");
  const tarPath = join(outDir, `${options.packId}-nemo-${version}.tar`);
  writeFileSync(manifestPath, manifestBytes);
  writeFileSync(noticePath, noticeBytes);
  writeFileSync(tarPath, tarBytes);

  const sha256 = createHash("sha256").update(tarBytes).digest("hex");
  return {
    tarPath,
    noticePath,
    manifestPath,
    sha256,
    sizeBytes: tarBytes.byteLength,
    clipCount: tarEntries.length,
    passRate: review.passRate,
  };
}

export interface VoicevoxNemoCliOptions {
  env?: NodeJS.ProcessEnv;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
}

export function runVoicevoxNemoCli(
  argv: readonly string[],
  io: VoicevoxNemoCliOptions = {},
): number {
  const env = io.env ?? process.env;
  const stdout = io.stdout ?? ((line) => console.log(line));
  const stderr = io.stderr ?? ((line) => console.error(line));

  let rawProfile: string | undefined;
  let enableNemo = false;
  let acceptNemoTerms = false;
  let packId: VocabAudioPackId = "audio-n4-vocab";
  let version: string | undefined;
  let outDir: string | undefined;
  let root = process.cwd();
  let sheetPath: string | undefined;
  let clipsPath: string | undefined;
  let synthConfigPath: string | undefined;
  let speakerId: number | undefined;

  const takeValue = (flag: string, idx: number): [string, number] => {
    const arg = argv[idx] ?? "";
    const eqIdx = arg.indexOf("=");
    if (eqIdx !== -1) {
      return [arg.slice(eqIdx + 1), idx];
    }
    const next = argv[idx + 1];
    if (next === undefined) {
      throw new Error(`Missing value for ${flag}`);
    }
    return [next, idx + 1];
  };

  try {
    for (let i = 0; i < argv.length; i++) {
      const arg = argv[i] ?? "";
      if (arg === "--enable-nemo") {
        enableNemo = true;
      } else if (arg === "--accept-nemo-terms") {
        acceptNemoTerms = true;
      } else if (arg === "--profile" || arg.startsWith("--profile=")) {
        [rawProfile, i] = takeValue("--profile", i);
      } else if (arg === "--pack" || arg.startsWith("--pack=")) {
        const [val, nextIdx] = takeValue("--pack", i);
        i = nextIdx;
        if (val !== "audio-n4-vocab" && val !== "audio-n3-vocab") {
          throw new Error(
            `Unsupported --pack="${val}". Expected audio-n4-vocab or audio-n3-vocab.`,
          );
        }
        packId = val;
      } else if (arg === "--version" || arg.startsWith("--version=")) {
        [version, i] = takeValue("--version", i);
      } else if (arg === "--out-dir" || arg.startsWith("--out-dir=")) {
        [outDir, i] = takeValue("--out-dir", i);
      } else if (arg === "--root" || arg.startsWith("--root=")) {
        [root, i] = takeValue("--root", i);
      } else if (arg === "--sheet" || arg.startsWith("--sheet=")) {
        [sheetPath, i] = takeValue("--sheet", i);
      } else if (arg === "--clips" || arg.startsWith("--clips=")) {
        [clipsPath, i] = takeValue("--clips", i);
      } else if (
        arg === "--synth-config" ||
        arg.startsWith("--synth-config=")
      ) {
        [synthConfigPath, i] = takeValue("--synth-config", i);
      } else if (arg === "--speaker-id" || arg.startsWith("--speaker-id=")) {
        const [val, nextIdx] = takeValue("--speaker-id", i);
        i = nextIdx;
        const parsed = Number(val);
        assertValidSpeakerId(parsed);
        speakerId = parsed;
      } else {
        throw new Error(`Unknown argument: ${arg}`);
      }
    }

    const profile = resolvePackProfile(rawProfile, env);
    if (profile !== "personal-study") {
      throw new Error(
        `Refusing to run VOICEVOX Nemo CLI under profile "${profile}". Only "personal-study" is permitted.`,
      );
    }
    if (!enableNemo) {
      throw new Error("Missing required flag: --enable-nemo");
    }
    if (!acceptNemoTerms) {
      throw new Error(
        `Missing required flag: --accept-nemo-terms (${NEMO_TERMS_URL})`,
      );
    }
    if (!sheetPath || !clipsPath) {
      throw new Error(
        "Missing required flags: --sheet <blind-review.json> and --clips <clips.json>",
      );
    }

    const blindReviewSheet = JSON.parse(
      readFileSync(sheetPath, "utf8"),
    ) as BlindReviewSheet;
    const clips = JSON.parse(
      readFileSync(clipsPath, "utf8"),
    ) as NemoTier2Clip[];
    const synthConfig = synthConfigPath
      ? (JSON.parse(readFileSync(synthConfigPath, "utf8")) as NemoSynthConfig)
      : undefined;

    const result = buildNemoTier2Pack({
      root,
      packId,
      profile,
      env,
      enableNemo,
      acceptNemoTerms,
      blindReviewSheet,
      clips,
      outDir,
      version,
      speakerId,
      synthConfig,
    });
    stdout(JSON.stringify(result, null, 2));
    return 0;
  } catch (err) {
    stderr(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

const entryHref = process.argv[1] ? pathToFileURL(process.argv[1]).href : "";
if (entryHref === import.meta.url) {
  process.exitCode = runVoicevoxNemoCli(process.argv.slice(2));
}
