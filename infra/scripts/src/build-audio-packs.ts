import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isVersion } from "../../../frontend/src/core/content/validate";
import {
  MAX_EXTENSION_BYTES,
  isSafeEntryPath,
} from "../../../frontend/src/core/extensions/validate";
import { type PackProfile, resolvePackProfile } from "./packs";
import {
  type KanjiAliveExampleRow,
  type MatchedClip,
  type RejectedClip,
  type Tier1CoverageReport,
  type TufsAudioRow,
  matchTier1AudioSources,
} from "./vocab-audio-tier1";

export interface AudioPackManifest {
  packId: "audio-n4-exams" | "audio-n4-vocab" | "audio-n3-vocab";
  version: string;
  codec: "opus";
  bitrateKbps: number;
  tracks: Record<string, { path: string; durationSec: number; sha256: string }>;
}

export type AudioClipSource =
  | "kanji-alive"
  | "tufs"
  | "voicevox-nemo"
  | "personal-exam-source";

export type AudioClipLicense =
  | "CC-BY-4.0"
  | "VOICEVOX-Nemo-Terms"
  | "Personal-Study-Only";

export interface AudioClipCredit {
  entryKey: string;
  sha256: string;
  source: AudioClipSource;
  license: AudioClipLicense;
  licenseUrl: string;
  sourceUrl?: string;
  attribution: string;
  modifiedNote: string;
  termsUrl?: string;
  restrictions?: string[];
}

export interface CreditsAudioFile {
  schemaVersion: 1;
  packId: string;
  version: string;
  profile: PackProfile;
  generatedAt: string;
  entries: AudioClipCredit[];
}

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const NEMO_ML_RESTRICTION = "機械学習での利用";
const EXPECTED_LICENSE_BY_SOURCE: Record<AudioClipSource, AudioClipLicense> = {
  "kanji-alive": "CC-BY-4.0",
  tufs: "CC-BY-4.0",
  "voicevox-nemo": "VOICEVOX-Nemo-Terms",
  "personal-exam-source": "Personal-Study-Only",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isValidHttpsUrl(value: unknown): value is string {
  if (!isNonEmptyString(value)) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

export function validateCreditsAudio(raw: unknown): string[] {
  const errors: string[] = [];
  if (!isRecord(raw)) {
    return ["CREDITS-AUDIO root must be a plain object"];
  }
  if (raw.schemaVersion !== 1) {
    errors.push("schemaVersion must be 1");
  }
  if (!isNonEmptyString(raw.packId)) {
    errors.push("packId must be a non-empty string");
  }
  if (!isVersion(raw.version)) {
    errors.push("version must be valid semver");
  }
  if (raw.profile !== "public-open" && raw.profile !== "personal-study") {
    errors.push('profile must be "public-open" or "personal-study"');
  }
  if (
    !isNonEmptyString(raw.generatedAt) ||
    Number.isNaN(Date.parse(raw.generatedAt))
  ) {
    errors.push("generatedAt must be a valid ISO date string");
  }
  if (!Array.isArray(raw.entries)) {
    errors.push("entries must be an array");
    return errors;
  }

  const seenKeys = new Set<string>();
  for (let i = 0; i < raw.entries.length; i++) {
    const entry = raw.entries[i];
    const prefix = `entries[${i}]`;
    if (!isRecord(entry)) {
      errors.push(`${prefix} must be an object`);
      continue;
    }

    if (
      typeof entry.entryKey !== "string" ||
      !isSafeEntryPath(entry.entryKey)
    ) {
      errors.push(`${prefix}.entryKey is not a safe entry path`);
    } else if (seenKeys.has(entry.entryKey)) {
      errors.push(`${prefix}.entryKey duplicate: ${entry.entryKey}`);
    } else {
      seenKeys.add(entry.entryKey);
    }

    if (typeof entry.sha256 !== "string" || !SHA256_HEX_RE.test(entry.sha256)) {
      errors.push(`${prefix}.sha256 must be 64 lowercase hex characters`);
    }

    const source = entry.source;
    const expectedLicense =
      typeof source === "string" && source in EXPECTED_LICENSE_BY_SOURCE
        ? EXPECTED_LICENSE_BY_SOURCE[source as AudioClipSource]
        : null;
    if (!expectedLicense) {
      errors.push(`${prefix}.source is invalid`);
    } else if (entry.license !== expectedLicense) {
      errors.push(
        `${prefix}.license must be "${expectedLicense}" for source "${source}"`,
      );
    }

    if (!isValidHttpsUrl(entry.licenseUrl)) {
      errors.push(`${prefix}.licenseUrl must be a valid https URL`);
    }
    if (entry.sourceUrl !== undefined && !isValidHttpsUrl(entry.sourceUrl)) {
      errors.push(`${prefix}.sourceUrl must be a valid https URL`);
    }
    if (!isNonEmptyString(entry.attribution)) {
      errors.push(`${prefix}.attribution must be a non-empty string`);
    }
    if (!isNonEmptyString(entry.modifiedNote)) {
      errors.push(`${prefix}.modifiedNote must be a non-empty string`);
    }

    if (entry.termsUrl !== undefined && !isValidHttpsUrl(entry.termsUrl)) {
      errors.push(`${prefix}.termsUrl must be a valid https URL`);
    }
    if (
      entry.restrictions !== undefined &&
      (!Array.isArray(entry.restrictions) ||
        !entry.restrictions.every((item) => isNonEmptyString(item)))
    ) {
      errors.push(
        `${prefix}.restrictions must be an array of non-empty strings`,
      );
    }

    if (source === "voicevox-nemo") {
      if (!isValidHttpsUrl(entry.termsUrl)) {
        errors.push(`${prefix}.termsUrl is required for voicevox-nemo`);
      }
      if (
        !Array.isArray(entry.restrictions) ||
        !entry.restrictions.some(
          (item) =>
            typeof item === "string" && item.includes(NEMO_ML_RESTRICTION),
        )
      ) {
        errors.push(
          `${prefix}.restrictions must include "${NEMO_ML_RESTRICTION}" for voicevox-nemo`,
        );
      }
    }
  }

  return errors;
}

export function buildFfmpegOpusArgs(
  inputPath: string,
  outputPath: string,
  bitrateKbps = 28,
): string[] {
  if (!Number.isInteger(bitrateKbps) || bitrateKbps < 24 || bitrateKbps > 32) {
    throw new Error(
      `Opus bitrate must be an integer between 24 and 32 kbps (received ${bitrateKbps})`,
    );
  }
  return [
    "-y",
    "-i",
    inputPath,
    "-vn",
    "-ac",
    "1",
    "-c:a",
    "libopus",
    "-b:a",
    `${bitrateKbps}k`,
    "-vbr",
    "on",
    "-application",
    "voip",
    outputPath,
  ];
}

export function splitUstarPath(entryName: string): {
  prefix: string;
  name: string;
} {
  if (!isSafeEntryPath(entryName)) {
    throw new Error(`Unsafe tar entry name: ${entryName}`);
  }
  if (Buffer.byteLength(entryName, "utf8") <= 100) {
    return { prefix: "", name: entryName };
  }

  let slashIdx = entryName.lastIndexOf("/");
  while (slashIdx > 0) {
    const prefix = entryName.slice(0, slashIdx);
    const name = entryName.slice(slashIdx + 1);
    const nameBytes = Buffer.byteLength(name, "utf8");
    if (nameBytes > 100) {
      break;
    }
    if (
      prefix.length > 0 &&
      name.length > 0 &&
      Buffer.byteLength(prefix, "utf8") <= 155
    ) {
      return { prefix, name };
    }
    slashIdx = entryName.lastIndexOf("/", slashIdx - 1);
  }

  throw new Error(
    `Cannot split tar entry path into ustar prefix (<=155B) and name (<=100B): ${entryName}`,
  );
}

export function probeDurationSec(
  filePath: string,
  exec: typeof execFileSync = execFileSync,
): number {
  const out = exec(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      filePath,
    ],
    { encoding: "utf8" },
  ) as string | Buffer;
  const trimmed = (typeof out === "string" ? out : out.toString("utf8")).trim();
  if (!trimmed || trimmed.toUpperCase() === "N/A") {
    throw new Error(`Invalid ffprobe duration for ${filePath}: "${trimmed}"`);
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Invalid ffprobe duration for ${filePath}: "${trimmed}"`);
  }
  return Number(parsed.toFixed(2));
}

export function createTarArchive(
  entries: Array<{ name: string; data: Buffer }>,
): Buffer {
  const chunks: Buffer[] = [];
  const seenLower = new Set<string>();
  for (const entry of entries) {
    const normalized = entry.name.replace(/^\.\//, "");
    const lower = normalized.toLowerCase();
    if (seenLower.has(lower)) {
      throw new Error(`Duplicate tar entry name: ${normalized}`);
    }
    seenLower.add(lower);

    const { prefix, name } = splitUstarPath(normalized);
    const header = Buffer.alloc(512, 0);
    header.write(name, 0, Buffer.byteLength(name, "utf8"), "utf8");
    header.write("0000644\0", 100, "ascii");
    header.write("0000000\0", 108, "ascii");
    header.write("0000000\0", 116, "ascii");
    header.write(
      `${entry.data.byteLength.toString(8).padStart(11, "0")}\0`,
      124,
      "ascii",
    );
    header.write("00000000000\0", 136, "ascii");
    header.write("        ", 148, "ascii");
    header.write("0", 156, "ascii");
    header.write("ustar\0", 257, "ascii");
    header.write("00", 263, "ascii");
    if (prefix) {
      header.write(prefix, 345, Buffer.byteLength(prefix, "utf8"), "utf8");
    }
    let checksum = 0;
    for (const byte of header) checksum += byte;
    header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");

    chunks.push(header);
    chunks.push(entry.data);
    const pad = (512 - (entry.data.byteLength % 512)) % 512;
    if (pad > 0) chunks.push(Buffer.alloc(pad, 0));
  }
  chunks.push(Buffer.alloc(1024, 0));
  return Buffer.concat(chunks);
}

interface ExamManifestRow {
  id: string;
  hasSourceAudio?: boolean;
}

export function buildAudioPacks(
  root: string,
  options?: {
    version?: string;
    bitrateKbps?: number;
    profile?: PackProfile;
    env?: NodeJS.ProcessEnv;
    exec?: typeof execFileSync;
  },
): { tarPath: string; sha256: string; sizeBytes: number } {
  const profile = resolvePackProfile(options?.profile, options?.env);
  if (profile !== "personal-study") {
    throw new Error(
      `Refusing to build audio-n4-exams under profile "${profile}". Use profile "personal-study".`,
    );
  }

  const version = options?.version ?? "1.0.0";
  const bitrateKbps = options?.bitrateKbps ?? 28;
  const exec = options?.exec ?? execFileSync;

  const manifestFile = join(root, "infra/dataset_n4_exams/manifest.json");
  if (!existsSync(manifestFile)) {
    throw new Error(`Missing exam manifest: ${manifestFile}`);
  }
  const examManifest = JSON.parse(readFileSync(manifestFile, "utf8")) as {
    exams: ExamManifestRow[];
  };

  // Keep personal .opus/.tar outputs strictly in gitignored personal staging.
  const outDir = join(root, "infra/extensions-dist/personal/n4");
  const workDir = join(outDir, ".opus-work");
  mkdirSync(workDir, { recursive: true });

  const tracks: AudioPackManifest["tracks"] = {};
  const creditEntries: AudioClipCredit[] = [];
  const tarEntries: Array<{ name: string; data: Buffer }> = [];

  for (const exam of examManifest.exams) {
    if (!exam.hasSourceAudio) continue;
    const audioSourceDir = join(root, "infra/dataset_n4_exams/audio", exam.id);
    if (!existsSync(audioSourceDir)) {
      throw new Error(
        `Missing audio source directory for exam ${exam.id}: ${audioSourceDir}`,
      );
    }
    const audioFiles = readdirSync(audioSourceDir)
      .filter((name) => /\.(mp3|wav|m4a|ogg)$/i.test(name))
      .sort();
    if (audioFiles.length === 0) {
      throw new Error(
        `Exam ${exam.id} has hasSourceAudio=true but 0 audio files in ${audioSourceDir}`,
      );
    }
    let selectedFile: string;
    if (audioFiles.length === 1) {
      selectedFile = audioFiles[0] as string;
    } else {
      const fullMatches = audioFiles.filter((name) =>
        /^full\.(mp3|wav|m4a|ogg)$/i.test(name),
      );
      if (fullMatches.length !== 1) {
        throw new Error(
          `Exam ${exam.id} has ${audioFiles.length} audio files in ${audioSourceDir} without a single designated full.(mp3|wav|m4a|ogg)`,
        );
      }
      selectedFile = fullMatches[0] as string;
    }

    const entryPath = `${exam.id}/full.opus`;
    const inputPath = join(audioSourceDir, selectedFile);
    const outputPath = join(workDir, `${exam.id}-full.opus`);
    exec("ffmpeg", buildFfmpegOpusArgs(inputPath, outputPath, bitrateKbps), {
      stdio: "inherit",
    });
    const durationSec = probeDurationSec(outputPath, exec);
    const data = readFileSync(outputPath);
    const sha256 = createHash("sha256").update(data).digest("hex");
    tracks[entryPath] = { path: entryPath, durationSec, sha256 };
    creditEntries.push({
      entryKey: entryPath,
      sha256,
      source: "personal-exam-source",
      license: "Personal-Study-Only",
      licenseUrl: "https://luyenjlpt.vn/licenses/personal-study-only",
      attribution: "Personal JLPT N4 exam audio archive (personal study only)",
      modifiedNote: `Transcoded to Opus ${bitrateKbps} kbps mono voip`,
    });
    tarEntries.push({ name: entryPath, data });
  }

  const packManifest: AudioPackManifest = {
    packId: "audio-n4-exams",
    version,
    codec: "opus",
    bitrateKbps,
    tracks,
  };
  const manifestBytes = Buffer.from(
    `${JSON.stringify(packManifest, null, 2)}\n`,
    "utf8",
  );
  writeFileSync(join(outDir, "audio-n4-exams.manifest.json"), manifestBytes);

  const creditsFile: CreditsAudioFile = {
    schemaVersion: 1,
    packId: "audio-n4-exams",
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

  const tarBytes = createTarArchive([
    { name: "manifest.json", data: manifestBytes },
    { name: "CREDITS-AUDIO.json", data: creditsBytes },
    ...tarEntries,
  ]);
  const tarPath = join(outDir, `audio-n4-exams-${version}.tar`);
  writeFileSync(tarPath, tarBytes);
  const sha256 = createHash("sha256").update(tarBytes).digest("hex");
  return { tarPath, sha256, sizeBytes: tarBytes.byteLength };
}

export type VocabAudioPackId = "audio-n4-vocab" | "audio-n3-vocab";

export interface BuildVocabAudioTier1PackOptions {
  packId: VocabAudioPackId;
  clips: readonly MatchedClip[];
  rejected?: readonly RejectedClip[];
  vocabPath?: string;
  outDir?: string;
  version?: string;
  bitrateKbps?: number;
  profile?: PackProfile;
  env?: NodeJS.ProcessEnv;
  exec?: typeof execFileSync;
  maxArchiveBytes?: number;
}

const PERSONAL_VOCAB_CONTENT_PATH_RE =
  /(?:^|\/)infra\/content\/(?:n4|n3|n3-sample)(?:\/|$)/i;
const PERSONAL_OUT_DIR_RE = /(?:^|\/)personal(?:\/|$)/i;
const PUBLIC_STAGING_OUT_DIR_RE =
  /(?:^|\/)(?:infra\/extensions-dist\/(?:n4|n3)|frontend\/public|infra\/packs|frontend\/dist)(?:\/|$)/i;

function tarEntryBytes(byteLength: number): number {
  return 512 + Math.ceil(byteLength / 512) * 512;
}

function formatRejectedClips(rejected: readonly RejectedClip[]) {
  return rejected.map(({ source, word, reading, audioPath, reason }) => ({
    source,
    word,
    reading,
    audioPath,
    reason,
  }));
}

export function assertAllowedVocabPathForProfile(
  root: string,
  vocabPath: string,
  profile: PackProfile,
  baseDir: string = root,
): string {
  const resolvedPath = resolve(baseDir, vocabPath);
  if (profile === "public-open") {
    const rawNorm = vocabPath.replace(/\\/g, "/");
    const resolvedNorm = resolvedPath.replace(/\\/g, "/");
    if (
      PERSONAL_VOCAB_CONTENT_PATH_RE.test(rawNorm) ||
      PERSONAL_VOCAB_CONTENT_PATH_RE.test(resolvedNorm)
    ) {
      throw new Error(
        `Refusing to read personal/sample vocab path "${vocabPath}" (${resolvedPath}) under profile "public-open". Use open-sample vocab or --profile=personal-study.`,
      );
    }
  }
  return resolvedPath;
}

export function assertAllowedOutDirForProfile(
  root: string,
  outDir: string,
  profile: PackProfile,
  baseDir: string = root,
): string {
  const resolvedOutDir = resolve(baseDir, outDir);
  const resolvedNorm = resolvedOutDir.replace(/\\/g, "/");
  if (profile === "public-open" && PERSONAL_OUT_DIR_RE.test(resolvedNorm)) {
    throw new Error(
      `Refusing to write public-open audio pack to personal directory "${outDir}" (${resolvedOutDir}).`,
    );
  }
  if (
    profile === "personal-study" &&
    PUBLIC_STAGING_OUT_DIR_RE.test(resolvedNorm)
  ) {
    throw new Error(
      `Refusing to write personal-study audio pack into public staging directory "${outDir}" (${resolvedOutDir}). Use personal/ or an external temp dir.`,
    );
  }
  return resolvedOutDir;
}

export function buildVocabAudioTier1Pack(
  root: string,
  options: BuildVocabAudioTier1PackOptions,
): { tarPath: string; sha256: string; sizeBytes: number; clipCount: number } {
  const profile = resolvePackProfile(options.profile, options.env);
  if (options.vocabPath) {
    assertAllowedVocabPathForProfile(root, options.vocabPath, profile);
  }
  if (options.clips.length === 0) {
    const rejectedSummary = JSON.stringify(
      formatRejectedClips(options.rejected ?? []),
    );
    throw new Error(
      `Refusing to build empty audio pack ${options.packId}: 0 matched clips (rejected=${rejectedSummary}).`,
    );
  }

  const version = options.version ?? "1.0.0";
  const bitrateKbps = options.bitrateKbps ?? 28;
  const exec = options.exec ?? execFileSync;
  const sizeLimit = Math.min(
    options.maxArchiveBytes ?? MAX_EXTENSION_BYTES,
    MAX_EXTENSION_BYTES,
  );
  const level = options.packId === "audio-n3-vocab" ? "n3" : "n4";
  const openPrefix = level === "n3" ? "open-n3-" : "open-n4-";
  if (profile === "public-open") {
    for (const clip of options.clips) {
      if (!clip.vocabId.startsWith(openPrefix)) {
        throw new Error(
          `Refusing to package non-open vocabId "${clip.vocabId}" in ${options.packId} under profile "public-open" (expected prefix "${openPrefix}").`,
        );
      }
    }
  }

  const defaultOutDir =
    profile === "personal-study"
      ? join(root, "infra/extensions-dist/personal", level)
      : join(root, "infra/extensions-dist", level);
  const outDir = assertAllowedOutDirForProfile(
    root,
    options.outDir ?? defaultOutDir,
    profile,
  );
  const workDir = join(outDir, ".opus-work", options.packId);
  mkdirSync(workDir, { recursive: true });

  const tracks: AudioPackManifest["tracks"] = {};
  const creditEntries: AudioClipCredit[] = [];
  const tarEntries: Array<{ name: string; data: Buffer }> = [];
  let cumulativeTarBytes = 1024; // 2x512B POSIX tar end-of-archive blocks

  for (const clip of options.clips) {
    const expectedKey = `${clip.vocabId}.opus`;
    if (clip.entryKey !== expectedKey || !isSafeEntryPath(clip.entryKey)) {
      throw new Error(
        `Invalid vocab audio entryKey "${clip.entryKey}" (expected safe "${expectedKey}")`,
      );
    }
    if (!existsSync(clip.audioPath)) {
      throw new Error(
        `Missing source audio file for ${clip.vocabId}: ${clip.audioPath}`,
      );
    }

    const outputPath = join(workDir, clip.entryKey);
    exec(
      "ffmpeg",
      buildFfmpegOpusArgs(clip.audioPath, outputPath, bitrateKbps),
      {
        stdio: "inherit",
      },
    );
    const durationSec = probeDurationSec(outputPath, exec);
    const fileSize = statSync(outputPath).size;
    cumulativeTarBytes += tarEntryBytes(fileSize);
    if (cumulativeTarBytes > sizeLimit) {
      throw new Error(
        `Audio pack ${options.packId} cumulative tar size (${cumulativeTarBytes} bytes) exceeds limit (${sizeLimit} bytes, MAX_EXTENSION_BYTES=${MAX_EXTENSION_BYTES})`,
      );
    }
    const data = readFileSync(outputPath);
    const sha256 = createHash("sha256").update(data).digest("hex");

    tracks[clip.entryKey] = { path: clip.entryKey, durationSec, sha256 };
    creditEntries.push({
      entryKey: clip.entryKey,
      sha256,
      source: clip.source,
      license: "CC-BY-4.0",
      licenseUrl: clip.licenseUrl,
      sourceUrl: clip.sourceUrl,
      attribution: clip.attribution,
      modifiedNote: `Transcoded to Opus ${bitrateKbps} kbps mono voip`,
    });
    tarEntries.push({ name: clip.entryKey, data });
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

  const estimatedTarBytes =
    cumulativeTarBytes +
    tarEntryBytes(manifestBytes.byteLength) +
    tarEntryBytes(creditsBytes.byteLength);
  if (estimatedTarBytes > sizeLimit) {
    throw new Error(
      `Audio pack ${options.packId} tar size (${estimatedTarBytes} bytes) exceeds limit (${sizeLimit} bytes, MAX_EXTENSION_BYTES=${MAX_EXTENSION_BYTES})`,
    );
  }

  const tarBytes = createTarArchive([
    { name: "manifest.json", data: manifestBytes },
    { name: "CREDITS-AUDIO.json", data: creditsBytes },
    ...tarEntries,
  ]);
  if (tarBytes.byteLength > sizeLimit) {
    throw new Error(
      `Audio pack ${options.packId} tar size (${tarBytes.byteLength} bytes) exceeds limit (${sizeLimit} bytes, MAX_EXTENSION_BYTES=${MAX_EXTENSION_BYTES})`,
    );
  }

  writeFileSync(join(outDir, `${options.packId}.manifest.json`), manifestBytes);
  const tarPath = join(outDir, `${options.packId}-${version}.tar`);
  writeFileSync(tarPath, tarBytes);
  const sha256 = createHash("sha256").update(tarBytes).digest("hex");
  return {
    tarPath,
    sha256,
    sizeBytes: tarBytes.byteLength,
    clipCount: tarEntries.length,
  };
}

export interface AudioPackCliArgs {
  pack: "audio-n4-exams" | VocabAudioPackId;
  profile?: PackProfile;
  vocabPath?: string;
  kanjiAlivePath?: string;
  tufsPath?: string;
  version?: string;
  outDir?: string;
}

export function parseAudioPackCliArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): AudioPackCliArgs {
  let pack: AudioPackCliArgs["pack"] = "audio-n4-exams";
  let rawProfile: string | undefined;
  let vocabPath: string | undefined;
  let kanjiAlivePath: string | undefined;
  let tufsPath: string | undefined;
  let version: string | undefined;
  let outDir: string | undefined;

  for (const arg of argv) {
    if (arg.startsWith("--pack=")) {
      const value = arg.slice("--pack=".length);
      if (
        value !== "audio-n4-exams" &&
        value !== "audio-n4-vocab" &&
        value !== "audio-n3-vocab"
      ) {
        throw new Error(
          `Unsupported --pack="${value}". Expected audio-n4-exams, audio-n4-vocab, or audio-n3-vocab.`,
        );
      }
      pack = value;
    } else if (arg.startsWith("--profile=")) {
      rawProfile = arg.slice("--profile=".length);
    } else if (arg.startsWith("--vocab=")) {
      vocabPath = arg.slice("--vocab=".length);
    } else if (arg.startsWith("--kanji-alive=")) {
      kanjiAlivePath = arg.slice("--kanji-alive=".length);
    } else if (arg.startsWith("--tufs=")) {
      tufsPath = arg.slice("--tufs=".length);
    } else if (arg.startsWith("--version=")) {
      version = arg.slice("--version=".length);
    } else if (arg.startsWith("--out-dir=")) {
      outDir = arg.slice("--out-dir=".length);
    }
  }

  const profile =
    rawProfile !== undefined ? resolvePackProfile(rawProfile, env) : undefined;
  return {
    pack,
    profile,
    vocabPath,
    kanjiAlivePath,
    tufsPath,
    version,
    outDir,
  };
}

export function formatVocabAudioCliReport(
  packResult: {
    tarPath: string;
    sha256: string;
    sizeBytes: number;
    clipCount: number;
  },
  matchResult: {
    unmatchedIds: readonly string[];
    rejected: readonly RejectedClip[];
    report: Tier1CoverageReport;
  },
) {
  return {
    ...packResult,
    report: matchResult.report,
    unmatchedCount: matchResult.unmatchedIds.length,
    rejectedCount: matchResult.rejected.length,
    rejected: formatRejectedClips(matchResult.rejected),
  };
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const cli = parseAudioPackCliArgs(process.argv.slice(2));
  if (cli.pack === "audio-n4-exams") {
    const result = buildAudioPacks(root, {
      version: cli.version,
      profile: cli.profile,
    });
    console.log(JSON.stringify(result, null, 2));
  } else {
    if (!cli.vocabPath) {
      throw new Error(`--vocab=<path> is required for --pack=${cli.pack}`);
    }
    const resolvedProfile = resolvePackProfile(cli.profile);
    const resolvedVocabPath = assertAllowedVocabPathForProfile(
      root,
      cli.vocabPath,
      resolvedProfile,
      process.cwd(),
    );
    const resolvedOutDir = cli.outDir
      ? assertAllowedOutDirForProfile(
          root,
          cli.outDir,
          resolvedProfile,
          process.cwd(),
        )
      : undefined;
    const vocab = JSON.parse(readFileSync(resolvedVocabPath, "utf8")) as Array<{
      id: string;
      word: string;
      reading: string;
    }>;
    const kanjiAliveRows = cli.kanjiAlivePath
      ? (JSON.parse(
          readFileSync(resolve(process.cwd(), cli.kanjiAlivePath), "utf8"),
        ) as KanjiAliveExampleRow[])
      : [];
    const tufsRows = cli.tufsPath
      ? (JSON.parse(
          readFileSync(resolve(process.cwd(), cli.tufsPath), "utf8"),
        ) as TufsAudioRow[])
      : [];
    const matchResult = matchTier1AudioSources(vocab, kanjiAliveRows, tufsRows);
    const result = buildVocabAudioTier1Pack(root, {
      packId: cli.pack,
      clips: matchResult.matched,
      rejected: matchResult.rejected,
      vocabPath: resolvedVocabPath,
      version: cli.version,
      outDir: resolvedOutDir,
      profile: resolvedProfile,
    });
    console.log(
      JSON.stringify(formatVocabAudioCliReport(result, matchResult), null, 2),
    );
  }
}
