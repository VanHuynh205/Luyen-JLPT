import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const HARD_CASE_CATEGORIES = [
  "long-vowel",
  "sokuon",
  "masu-form",
  "homograph",
  "heiban-vs-odaka",
] as const;

export type HardCaseCategory = (typeof HARD_CASE_CATEGORIES)[number];

export const MIN_SPOT_CHECK_SAMPLES = 30 as const;
export const MAX_SPOT_CHECK_SAMPLES = 50 as const;
export const DEFAULT_SPOT_CHECK_SAMPLES = 35;
export const DEFAULT_MIN_PASS_RATE = 0.9;
export const SPOT_CHECK_REPORT_LABEL = "Mẫu spot-check" as const;

export interface SpotCheckCandidate {
  sampleId?: string;
  word: string;
  reading: string;
  category: HardCaseCategory;
  audioFile: string;
  clipSha256: string;
}

export interface BlindReviewSample {
  sampleId: string;
  word: string;
  reading: string;
  category: HardCaseCategory;
  audioFile: string;
  clipSha256: string;
  verdict?: "pass" | "fail";
  notes?: string;
}

export interface BlindReviewSheet {
  schemaVersion: 1;
  engine: "voicevox-nemo";
  reportLabel: "Mẫu spot-check";
  minSamples: 30;
  maxSamples: 50;
  speakerId: number;
  synthConfigHash: string;
  minPassRate: number;
  reviewer?: string;
  reviewedAt?: string;
  samples: BlindReviewSample[];
}

export interface NemoSynthConfig {
  speakerId: number;
  speedScale?: number;
  pitchScale?: number;
  intonationScale?: number;
  volumeScale?: number;
  prePhonemeLength?: number;
  postPhonemeLength?: number;
  outputSamplingRate?: number;
  outputStereo?: boolean;
}

export interface SelectSpotCheckOptions {
  count?: number;
  speakerId?: number;
  synthConfig?: NemoSynthConfig;
  synthConfigHash?: string;
  minPassRate?: number;
}

export interface BlindReviewValidationResult {
  ok: boolean;
  errors: string[];
  passRate: number;
}

const HARD_CASE_CATEGORY_SET = new Set<string>(HARD_CASE_CATEGORIES);
const SHA256_LOWER_HEX_RE = /^[0-9a-f]{64}$/;
const ISO_TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|([+-])(\d{2}):(\d{2})))?$/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isHardCaseCategory(value: unknown): value is HardCaseCategory {
  return typeof value === "string" && HARD_CASE_CATEGORY_SET.has(value);
}

function isValidSha256Hex(value: unknown): value is string {
  return typeof value === "string" && SHA256_LOWER_HEX_RE.test(value);
}

function isValidIsoTimestamp(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  const match = ISO_TIMESTAMP_RE.exec(value);
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (
    utc.getUTCFullYear() !== year ||
    utc.getUTCMonth() !== month - 1 ||
    utc.getUTCDate() !== day
  ) {
    return false;
  }
  if (match[4] !== undefined) {
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = Number(match[6]);
    if (hour > 23 || minute > 59 || second > 59) {
      return false;
    }
    if (match[8] !== undefined) {
      const tzHour = Number(match[9]);
      const tzMinute = Number(match[10]);
      if (tzHour > 23 || tzMinute > 59) {
        return false;
      }
    }
  }
  return !Number.isNaN(Date.parse(value));
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function makeDefaultSampleId(
  word: string,
  reading: string,
  audioFile: string,
): string {
  const digest = createHash("sha256")
    .update(`${word}\0${reading}\0${audioFile}`)
    .digest("hex")
    .slice(0, 12);
  return `sc-${digest}`;
}

const NEMO_SYNTH_NUMERIC_KEYS = [
  "speedScale",
  "pitchScale",
  "intonationScale",
  "volumeScale",
  "prePhonemeLength",
  "postPhonemeLength",
  "outputSamplingRate",
] as const;

export function computeNemoSynthConfigHash(config: NemoSynthConfig): string {
  if (!Number.isSafeInteger(config.speakerId) || config.speakerId < 0) {
    throw new Error(
      `speakerId must be a non-negative safe integer (got ${String(config.speakerId)}).`,
    );
  }
  const entries: Array<[string, string | number | boolean]> = [
    ["engine", "voicevox-nemo"],
    ["speakerId", config.speakerId],
  ];
  for (const key of NEMO_SYNTH_NUMERIC_KEYS) {
    const value = config[key];
    if (value !== undefined) {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new Error(
          `NemoSynthConfig.${key} must be a finite number (got ${String(value)}).`,
        );
      }
      entries.push([key, value]);
    }
  }
  if (config.outputStereo !== undefined) {
    if (typeof config.outputStereo !== "boolean") {
      throw new Error(
        `NemoSynthConfig.outputStereo must be a boolean (got ${String(config.outputStereo)}).`,
      );
    }
    entries.push(["outputStereo", config.outputStereo]);
  }
  entries.sort(([a], [b]) => compareStrings(a, b));
  const canonical: Record<string, string | number | boolean> = {};
  for (const [k, v] of entries) {
    canonical[k] = v;
  }
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

export function selectSpotCheckSample(
  candidates: readonly SpotCheckCandidate[],
  options?: number | SelectSpotCheckOptions,
): BlindReviewSheet {
  const opts: SelectSpotCheckOptions =
    typeof options === "number" ? { count: options } : (options ?? {});
  const count = opts.count ?? DEFAULT_SPOT_CHECK_SAMPLES;
  if (
    !Number.isInteger(count) ||
    count < MIN_SPOT_CHECK_SAMPLES ||
    count > MAX_SPOT_CHECK_SAMPLES
  ) {
    throw new Error(
      `Spot-check sample count must be an integer between ${MIN_SPOT_CHECK_SAMPLES} and ${MAX_SPOT_CHECK_SAMPLES} (got ${String(count)}).`,
    );
  }

  const speakerId = opts.speakerId ?? opts.synthConfig?.speakerId ?? 0;
  if (!Number.isSafeInteger(speakerId) || speakerId < 0) {
    throw new Error(
      `speakerId must be a non-negative safe integer (got ${String(speakerId)}).`,
    );
  }
  if (
    opts.synthConfig !== undefined &&
    opts.synthConfig.speakerId !== speakerId
  ) {
    throw new Error(
      `speakerId (${speakerId}) does not match synthConfig.speakerId (${opts.synthConfig.speakerId}).`,
    );
  }

  const minPassRate = opts.minPassRate ?? DEFAULT_MIN_PASS_RATE;
  if (
    typeof minPassRate !== "number" ||
    !Number.isFinite(minPassRate) ||
    minPassRate <= 0 ||
    minPassRate > 1
  ) {
    throw new Error(
      `minPassRate must be in (0, 1] (got ${String(minPassRate)}).`,
    );
  }

  const synthConfigHash =
    opts.synthConfigHash !== undefined
      ? opts.synthConfigHash.trim()
      : computeNemoSynthConfigHash(opts.synthConfig ?? { speakerId });
  if (!isValidSha256Hex(synthConfigHash)) {
    throw new Error(
      `synthConfigHash must be 64 lowercase hex characters (got ${String(synthConfigHash)}).`,
    );
  }

  const normalized: BlindReviewSample[] = candidates.map((candidate, index) => {
    if (!isNonEmptyString(candidate.word)) {
      throw new Error(`Candidate #${index} has empty word.`);
    }
    if (!isNonEmptyString(candidate.reading)) {
      throw new Error(`Candidate #${index} has empty reading.`);
    }
    if (!isHardCaseCategory(candidate.category)) {
      throw new Error(
        `Candidate #${index} has invalid category: ${String(candidate.category)}.`,
      );
    }
    if (!isNonEmptyString(candidate.audioFile)) {
      throw new Error(`Candidate #${index} has empty audioFile.`);
    }
    if (!isValidSha256Hex(candidate.clipSha256)) {
      throw new Error(
        `Candidate #${index} has invalid clipSha256 (must be 64 lowercase hex).`,
      );
    }
    if (
      candidate.sampleId !== undefined &&
      !isNonEmptyString(candidate.sampleId)
    ) {
      throw new Error(`Candidate #${index} has empty sampleId.`);
    }
    const word = candidate.word.trim();
    const reading = candidate.reading.trim();
    const audioFile = candidate.audioFile.trim();
    const sampleId = candidate.sampleId
      ? candidate.sampleId.trim()
      : makeDefaultSampleId(word, reading, audioFile);
    return {
      sampleId,
      word,
      reading,
      category: candidate.category,
      audioFile,
      clipSha256: candidate.clipSha256,
    };
  });

  normalized.sort(
    (a, b) =>
      compareStrings(a.category, b.category) ||
      compareStrings(a.word, b.word) ||
      compareStrings(a.reading, b.reading) ||
      compareStrings(a.audioFile, b.audioFile) ||
      compareStrings(a.sampleId, b.sampleId),
  );

  const buckets = new Map<HardCaseCategory, BlindReviewSample[]>(
    HARD_CASE_CATEGORIES.map((category) => [category, []]),
  );
  const seenWordReading = new Set<string>();
  const seenSampleIds = new Set<string>();
  const seenAudioFiles = new Set<string>();
  let uniqueTotal = 0;

  for (const item of normalized) {
    const wrKey = `${item.word}\0${item.reading}`;
    if (
      seenWordReading.has(wrKey) ||
      seenSampleIds.has(item.sampleId) ||
      seenAudioFiles.has(item.audioFile)
    ) {
      continue;
    }
    seenWordReading.add(wrKey);
    seenSampleIds.add(item.sampleId);
    seenAudioFiles.add(item.audioFile);
    buckets.get(item.category)?.push(item);
    uniqueTotal += 1;
  }

  const missingCategories = HARD_CASE_CATEGORIES.filter(
    (category) => (buckets.get(category)?.length ?? 0) === 0,
  );
  if (missingCategories.length > 0) {
    throw new Error(
      `Candidates missing required HardCaseCategory coverage: ${missingCategories.join(", ")}.`,
    );
  }

  if (uniqueTotal < count) {
    throw new Error(
      `Not enough unique candidates: need ${count}, found ${uniqueTotal}.`,
    );
  }

  const selected: BlindReviewSample[] = [];
  const cursors = new Map<HardCaseCategory, number>(
    HARD_CASE_CATEGORIES.map((category) => [category, 0]),
  );

  while (selected.length < count) {
    let progressed = false;
    for (const category of HARD_CASE_CATEGORIES) {
      if (selected.length >= count) {
        break;
      }
      const bucket = buckets.get(category) ?? [];
      const cursor = cursors.get(category) ?? 0;
      if (cursor < bucket.length) {
        selected.push(bucket[cursor]);
        cursors.set(category, cursor + 1);
        progressed = true;
      }
    }
    if (!progressed) {
      break;
    }
  }

  return {
    schemaVersion: 1,
    engine: "voicevox-nemo",
    reportLabel: SPOT_CHECK_REPORT_LABEL,
    minSamples: MIN_SPOT_CHECK_SAMPLES,
    maxSamples: MAX_SPOT_CHECK_SAMPLES,
    speakerId,
    synthConfigHash,
    minPassRate,
    samples: selected,
  };
}

export function validateBlindReviewSheet(
  sheet: unknown,
  actualClipHashes: ReadonlyMap<string, string>,
  expectedSynthConfigHash?: string,
): BlindReviewValidationResult {
  const errors: string[] = [];

  if (!isPlainRecord(sheet)) {
    return {
      ok: false,
      errors: ["Blind review sheet must be a JSON object."],
      passRate: 0,
    };
  }

  if (sheet.schemaVersion !== 1) {
    errors.push(
      `schemaVersion must be 1 (got ${String(sheet.schemaVersion)}).`,
    );
  }
  if (sheet.engine !== "voicevox-nemo") {
    errors.push(
      `engine must be "voicevox-nemo" (got ${String(sheet.engine)}).`,
    );
  }
  if (sheet.reportLabel !== SPOT_CHECK_REPORT_LABEL) {
    errors.push(
      `reportLabel must be "${SPOT_CHECK_REPORT_LABEL}" (got ${String(sheet.reportLabel)}).`,
    );
  }
  if (sheet.minSamples !== MIN_SPOT_CHECK_SAMPLES) {
    errors.push(
      `minSamples must be ${MIN_SPOT_CHECK_SAMPLES} (got ${String(sheet.minSamples)}).`,
    );
  }
  if (sheet.maxSamples !== MAX_SPOT_CHECK_SAMPLES) {
    errors.push(
      `maxSamples must be ${MAX_SPOT_CHECK_SAMPLES} (got ${String(sheet.maxSamples)}).`,
    );
  }
  if (
    typeof sheet.speakerId !== "number" ||
    !Number.isSafeInteger(sheet.speakerId) ||
    sheet.speakerId < 0
  ) {
    errors.push(
      `speakerId must be a non-negative safe integer (got ${String(sheet.speakerId)}).`,
    );
  }
  if (!isValidSha256Hex(sheet.synthConfigHash)) {
    errors.push(
      `synthConfigHash must be 64 lowercase hex characters (got ${String(sheet.synthConfigHash)}).`,
    );
  } else if (expectedSynthConfigHash !== undefined) {
    if (!isValidSha256Hex(expectedSynthConfigHash)) {
      errors.push(
        `expectedSynthConfigHash must be 64 lowercase hex characters (got ${String(expectedSynthConfigHash)}).`,
      );
    } else if (sheet.synthConfigHash !== expectedSynthConfigHash) {
      errors.push(
        `synthConfigHash mismatch (sheet=${sheet.synthConfigHash}, expected=${expectedSynthConfigHash}).`,
      );
    }
  }

  const validMinPassRate =
    typeof sheet.minPassRate === "number" &&
    Number.isFinite(sheet.minPassRate) &&
    sheet.minPassRate > 0 &&
    sheet.minPassRate <= 1;
  if (!validMinPassRate) {
    errors.push(
      `minPassRate must be a finite number in (0, 1] (got ${String(sheet.minPassRate)}).`,
    );
  }

  if (!isNonEmptyString(sheet.reviewer)) {
    errors.push("reviewer is required and must be a non-empty string.");
  }
  if (!isValidIsoTimestamp(sheet.reviewedAt)) {
    errors.push(
      `reviewedAt is required and must be a valid ISO-8601 date/timestamp (got ${String(sheet.reviewedAt)}).`,
    );
  }

  if (!Array.isArray(sheet.samples)) {
    errors.push("samples must be an array.");
    return { ok: false, errors, passRate: 0 };
  }

  if (
    sheet.samples.length < MIN_SPOT_CHECK_SAMPLES ||
    sheet.samples.length > MAX_SPOT_CHECK_SAMPLES
  ) {
    errors.push(
      `samples.length must be between ${MIN_SPOT_CHECK_SAMPLES} and ${MAX_SPOT_CHECK_SAMPLES} (got ${sheet.samples.length}).`,
    );
  }

  const seenSampleIds = new Set<string>();
  const seenWordReading = new Set<string>();
  const seenAudioFiles = new Set<string>();
  const seenCategories = new Set<HardCaseCategory>();
  let passCount = 0;

  for (let i = 0; i < sheet.samples.length; i += 1) {
    const raw = sheet.samples[i];
    const prefix = `samples[${i}]`;
    if (!isPlainRecord(raw)) {
      errors.push(`${prefix} must be an object.`);
      continue;
    }

    if (!isNonEmptyString(raw.sampleId)) {
      errors.push(`${prefix}.sampleId must be a non-empty string.`);
    } else {
      const id = raw.sampleId.trim();
      if (seenSampleIds.has(id)) {
        errors.push(`${prefix}.sampleId is duplicated: "${id}".`);
      } else {
        seenSampleIds.add(id);
      }
    }

    const word = isNonEmptyString(raw.word) ? raw.word.trim() : null;
    const reading = isNonEmptyString(raw.reading) ? raw.reading.trim() : null;
    if (word === null) {
      errors.push(`${prefix}.word must be a non-empty string.`);
    }
    if (reading === null) {
      errors.push(`${prefix}.reading must be a non-empty string.`);
    }
    if (word !== null && reading !== null) {
      const wrKey = `${word}\0${reading}`;
      if (seenWordReading.has(wrKey)) {
        errors.push(
          `${prefix} duplicates (word, reading): (${word}, ${reading}).`,
        );
      } else {
        seenWordReading.add(wrKey);
      }
    }

    if (!isHardCaseCategory(raw.category)) {
      errors.push(
        `${prefix}.category must be one of ${HARD_CASE_CATEGORIES.join(", ")} (got ${String(raw.category)}).`,
      );
    } else {
      seenCategories.add(raw.category);
    }

    const audioFile = isNonEmptyString(raw.audioFile)
      ? raw.audioFile.trim()
      : null;
    if (audioFile === null) {
      errors.push(`${prefix}.audioFile must be a non-empty string.`);
    } else if (seenAudioFiles.has(audioFile)) {
      errors.push(`${prefix}.audioFile is duplicated: "${audioFile}".`);
    } else {
      seenAudioFiles.add(audioFile);
    }

    const clipSha256 = isValidSha256Hex(raw.clipSha256) ? raw.clipSha256 : null;
    if (clipSha256 === null) {
      errors.push(
        `${prefix}.clipSha256 must be 64 lowercase hex characters (got ${String(raw.clipSha256)}).`,
      );
    }

    if (audioFile !== null) {
      const actualHash = actualClipHashes.get(audioFile);
      if (actualHash === undefined) {
        errors.push(
          `${prefix}.audioFile "${audioFile}" is missing from actualClipHashes.`,
        );
      } else if (clipSha256 !== null && actualHash !== clipSha256) {
        errors.push(
          `${prefix}.clipSha256 mismatch for "${audioFile}" (sheet=${clipSha256}, actual=${actualHash}).`,
        );
      }
    }

    if (raw.verdict === "pass") {
      passCount += 1;
    } else if (raw.verdict !== "fail") {
      errors.push(
        `${prefix}.verdict must be "pass" or "fail" (got ${String(raw.verdict)}).`,
      );
    }

    if (raw.notes !== undefined && typeof raw.notes !== "string") {
      errors.push(`${prefix}.notes must be a string when present.`);
    }
  }

  const missingCategories = HARD_CASE_CATEGORIES.filter(
    (category) => !seenCategories.has(category),
  );
  if (missingCategories.length > 0) {
    errors.push(
      `samples missing required HardCaseCategory groups: ${missingCategories.join(", ")}.`,
    );
  }

  const passRate =
    sheet.samples.length > 0 ? passCount / sheet.samples.length : 0;
  if (validMinPassRate && passRate < (sheet.minPassRate as number)) {
    errors.push(
      `passRate ${passRate.toFixed(4)} is below minPassRate ${String(sheet.minPassRate)}.`,
    );
  }

  return {
    ok: errors.length === 0,
    errors,
    passRate,
  };
}

export function hashAudioFiles(
  audioDir: string,
  audioFiles: readonly string[],
): Map<string, string> {
  const baseDir = resolve(audioDir);
  const hashes = new Map<string, string>();
  for (const audioFile of audioFiles) {
    if (!isNonEmptyString(audioFile) || isAbsolute(audioFile)) {
      continue;
    }
    const target = resolve(baseDir, audioFile);
    const rel = relative(baseDir, target);
    if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
      continue;
    }
    try {
      if (!statSync(target).isFile()) {
        continue;
      }
      const digest = createHash("sha256")
        .update(readFileSync(target))
        .digest("hex");
      hashes.set(audioFile, digest);
    } catch {
      // Missing/unreadable file stays omitted so validation fails closed.
    }
  }
  return hashes;
}

function parseCliFlags(argv: readonly string[]): Map<string, string> {
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
    const eqIndex = arg.indexOf("=");
    if (eqIndex !== -1) {
      flags.set(arg.slice(2, eqIndex), arg.slice(eqIndex + 1));
    } else {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`Missing value for flag: ${arg}`);
      }
      flags.set(arg.slice(2), value);
      i += 1;
    }
  }
  return flags;
}

export function runNemoSpotCheckCli(argv: readonly string[]): number {
  const [command, ...rest] = argv;
  if (command !== "generate" && command !== "verify") {
    console.error(
      "Usage: tsx src/nemo-spotcheck.ts <generate|verify> [options]",
    );
    return 1;
  }

  try {
    const flags = parseCliFlags(rest);
    if (command === "generate") {
      const candidatesPath = flags.get("candidates");
      const outputPath = flags.get("output");
      if (!candidatesPath || !outputPath) {
        console.error(
          "generate requires --candidates <path> and --output <path>.",
        );
        return 1;
      }
      const raw = JSON.parse(readFileSync(candidatesPath, "utf8")) as unknown;
      const candidates = Array.isArray(raw)
        ? (raw as SpotCheckCandidate[])
        : isPlainRecord(raw) && Array.isArray(raw.candidates)
          ? (raw.candidates as SpotCheckCandidate[])
          : null;
      if (!candidates) {
        console.error(
          "Candidates file must be a JSON array or an object with a candidates array.",
        );
        return 1;
      }

      const options: SelectSpotCheckOptions = {};
      const countRaw = flags.get("count");
      if (countRaw !== undefined) {
        options.count = Number(countRaw);
      }
      const speakerIdRaw = flags.get("speaker-id");
      if (speakerIdRaw !== undefined) {
        options.speakerId = Number(speakerIdRaw);
      }
      const synthConfigHash = flags.get("synth-config-hash");
      if (synthConfigHash !== undefined) {
        options.synthConfigHash = synthConfigHash;
      }
      const minPassRateRaw = flags.get("min-pass-rate");
      if (minPassRateRaw !== undefined) {
        options.minPassRate = Number(minPassRateRaw);
      }

      const sheet = selectSpotCheckSample(candidates, options);
      mkdirSync(dirname(resolve(outputPath)), { recursive: true });
      writeFileSync(outputPath, `${JSON.stringify(sheet, null, 2)}\n`, "utf8");
      console.log(
        `Generated ${sheet.samples.length} spot-check samples -> ${outputPath}`,
      );
      return 0;
    }

    // verify
    const sheetPath = flags.get("sheet");
    const audioDir = flags.get("audio-dir");
    const hashesPath = flags.get("hashes");
    if (!sheetPath || (!audioDir && !hashesPath)) {
      console.error(
        "verify requires --sheet <path> and either --audio-dir <dir> or --hashes <path>.",
      );
      return 1;
    }

    const sheet = JSON.parse(readFileSync(sheetPath, "utf8")) as unknown;
    let actualClipHashes: Map<string, string>;

    if (hashesPath) {
      const rawHashes = JSON.parse(readFileSync(hashesPath, "utf8")) as unknown;
      if (!isPlainRecord(rawHashes)) {
        console.error(
          "Hashes file must be a JSON object mapping audioFile -> sha256.",
        );
        return 1;
      }
      actualClipHashes = new Map<string, string>();
      for (const [file, hash] of Object.entries(rawHashes)) {
        if (typeof hash === "string") {
          actualClipHashes.set(file, hash);
        }
      }
    } else {
      const audioFiles =
        isPlainRecord(sheet) && Array.isArray(sheet.samples)
          ? sheet.samples
              .filter(
                (item): item is Record<string, unknown> =>
                  isPlainRecord(item) && isNonEmptyString(item.audioFile),
              )
              .map((item) => (item.audioFile as string).trim())
          : [];
      actualClipHashes = hashAudioFiles(audioDir as string, audioFiles);
    }

    const result = validateBlindReviewSheet(sheet, actualClipHashes);
    if (!result.ok) {
      for (const error of result.errors) {
        console.error(`[FAIL] ${error}`);
      }
      return 1;
    }
    console.log(
      `Blind review sheet verified (passRate=${(result.passRate * 100).toFixed(1)}%).`,
    );
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  process.exitCode = runNemoSpotCheckCli(process.argv.slice(2));
}
