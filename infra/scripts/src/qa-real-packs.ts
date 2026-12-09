import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import {
  gunzipWithLimit,
  unpackTarEntries,
} from "../../../frontend/src/adapters/extensions/extensionTransport";
import {
  type TokenizerWorkerHandlerOptions,
  type WasmTokenizerBundle,
  createTokenizerWorkerHandler,
  katakanaToHiragana,
} from "../../../frontend/src/adapters/worker-bridge/tokenizer.worker";
import type {
  ContentPack,
  Level,
} from "../../../frontend/src/core/content/types";
import { isVersion } from "../../../frontend/src/core/content/validate";
import { buildUnifiedSearchIndex } from "../../../frontend/src/core/dictionary/search";
import type { DictEntry } from "../../../frontend/src/core/dictionary/types";
import { validateDictPack } from "../../../frontend/src/core/dictionary/validate";
import type {
  ExtensionAccess,
  ExtensionFormat,
  ExtensionPackEntry,
  ExtensionPackId,
  ExtensionsIndex,
} from "../../../frontend/src/core/extensions/types";
import {
  MAX_EXTENSION_BYTES,
  safeJsonParse,
  validateExtensionsIndex,
} from "../../../frontend/src/core/extensions/validate";
import {
  type CreditsAudioFile,
  validateCreditsAudio,
} from "./build-audio-packs";
import {
  EXTENSIONS_INDEX_FILE,
  PUBLIC_OPEN_EXTENSION_IDS,
  PUBLIC_OPEN_LICENSES,
  type PackProfile,
} from "./extensions";
import { hashAudioFiles, validateBlindReviewSheet } from "./nemo-spotcheck";
import { resolvePackProfile } from "./packs";
import {
  type LinderaBundleManifest,
  type LinderaCompoundRule,
  validateLinderaBundleTar,
} from "./tokenizer-lindera";
import { validateTokenizerDictPayload } from "./tokenizer-pack";
import {
  auditExtensionUrlsAgainstCsp,
  auditPublicOpenTar,
} from "./verify-public-open";

export const DICT_P95_BUDGET_MS = 50;
export const TOKENIZER_P95_BUDGET_MS = 150;
export const MIN_RELEASE_DICT_ENTRIES = 30_000;

const DEFAULT_REQUIRED_PACK_IDS: readonly ExtensionPackId[] = [
  "dict-javi-core",
  "tokenizer-wasm",
];
const DEFAULT_DICT_QUERY_COUNT = 200;
const DEFAULT_TOKENIZER_RUNS = 20;
const DEFAULT_WARMUP_RUNS = 5;
const TOKENIZER_INPUT_CHARS = 5000;
const NEMO_PATTERN = /(?:^|[^a-z])nemo(?:[^a-z]|$)|voicevox/i;
const KANJI_RE = /\p{Script=Han}|々/u;

export interface LatencyStats {
  sampleCount: number;
  indexBuildMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  thresholdMs: number;
  passed: boolean;
}

export interface RealPackQaReport {
  generatedAt: string;
  catalogVerified: boolean;
  dict?: {
    sha256: string;
    sizeBytes: number;
    entryCount: number;
    stats: LatencyStats;
  };
  tokenizer?: {
    sha256: string;
    sizeBytes: number;
    entryCount: number;
    inputChars: number;
    stats: LatencyStats;
  };
  nemoSpotCheck?: {
    ok: boolean;
    passRate: number;
    errors: string[];
  };
  passed: boolean;
  errors: string[];
}

export interface AssembleExtensionsCatalogOptions {
  artifactsDir: string;
  profile?: PackProfile;
  headersPath?: string;
  urlBase?: string;
  requiredPackIds?: readonly string[];
  version?: string;
  outIndexPath?: string;
}

export interface RunRealPackQaOptions {
  artifactsDir: string;
  profile?: PackProfile;
  headersPath?: string;
  urlBase?: string;
  dictQueryCount?: number;
  tokenizerRuns?: number;
  warmupRuns?: number;
  nemoSpotCheckPath?: string;
  nemoAudioDir?: string;
  requiredPackIds?: readonly string[];
  allowPartial?: boolean;
  minDictEntries?: number;
  outReportPath?: string;
  outIndexPath?: string;
  verifyIndexPath?: string;
  dictP95BudgetMs?: number;
  tokenizerP95BudgetMs?: number;
  instantiateWasm?: TokenizerWorkerHandlerOptions["instantiateWasm"];
}

const DEFAULT_PACK_LEVEL: Record<string, Level | "all"> = {
  "kanjivg-n4": "n4",
  "kanjivg-n3": "n3",
  "kanjivg-joyo": "all",
  "audio-n4-vocab": "n4",
  "audio-n3-vocab": "n3",
  "audio-n4-exams": "n4",
  "pitch-n4": "n4",
  "pitch-n3": "n3",
  "dict-javi-core": "all",
  "tokenizer-wasm": "all",
  "radicals-edrdg": "all",
};

const DEFAULT_PACK_LICENSE: Record<string, string> = {
  "kanjivg-n4": "CC-BY-SA-3.0",
  "kanjivg-n3": "CC-BY-SA-3.0",
  "kanjivg-joyo": "CC-BY-SA-3.0",
  "audio-n4-vocab": "CC-BY-4.0",
  "audio-n3-vocab": "CC-BY-4.0",
  "audio-n4-exams": "Personal-Study-Only",
  "pitch-n4": "CC-BY-SA-4.0",
  "pitch-n3": "CC-BY-SA-4.0",
  "dict-javi-core": "CC-BY-SA-4.0",
  "tokenizer-wasm": "BSD-3-Clause",
  "radicals-edrdg": "CC-BY-SA-4.0",
};

const DEFAULT_PACK_DESCRIPTION_VI: Record<string, string> = {
  "kanjivg-n4": "Dữ liệu thứ tự nét KanjiVG cho JLPT N4",
  "kanjivg-n3": "Dữ liệu thứ tự nét KanjiVG cho JLPT N3",
  "kanjivg-joyo": "Dữ liệu thứ tự nét KanjiVG bộ Joyo",
  "audio-n4-vocab": "Âm thanh phát âm từ vựng N4 ngoại tuyến",
  "audio-n3-vocab": "Âm thanh phát âm từ vựng N3 ngoại tuyến",
  "audio-n4-exams": "Âm thanh đề nghe hiểu N4 ngoại tuyến",
  "pitch-n4": "Dữ liệu trọng âm tiếng Nhật N4",
  "pitch-n3": "Dữ liệu trọng âm tiếng Nhật N3",
  "dict-javi-core": "Từ điển Nhật–Anh/Việt cốt lõi ngoại tuyến (JMdict)",
  "tokenizer-wasm": "Bộ tách từ hình thái học tiếng Nhật ngoại tuyến",
  "radicals-edrdg": "Dữ liệu bộ thủ và phân tích Kanji EDRDG",
};

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function toArrayBufferUint8Array(buf: Uint8Array): Uint8Array<ArrayBuffer> {
  if (
    buf.buffer instanceof ArrayBuffer &&
    buf.byteOffset === 0 &&
    buf.byteLength === buf.buffer.byteLength
  ) {
    return new Uint8Array(buf.buffer, 0, buf.byteLength);
  }
  const out = new Uint8Array(new ArrayBuffer(buf.byteLength));
  out.set(buf);
  return out;
}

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

function containsKanji(value: string): boolean {
  return KANJI_RE.test(value);
}

function readBoundedFileBytes(
  filePath: string,
  label: string,
): { bytes: Buffer | null; sizeBytes: number; error?: string } {
  const stat = statSync(filePath);
  if (stat.size > MAX_EXTENSION_BYTES) {
    return {
      bytes: null,
      sizeBytes: stat.size,
      error: `${label}: file size (${stat.size} bytes) exceeds MAX_EXTENSION_BYTES (${MAX_EXTENSION_BYTES})`,
    };
  }
  const bytes = readFileSync(filePath);
  return { bytes, sizeBytes: bytes.byteLength };
}

export function toComparablePath(
  filePath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const abs = resolve(filePath);
  let normalized = abs;
  try {
    if (existsSync(abs)) {
      normalized = realpathSync(abs);
    } else {
      const parent = dirname(abs);
      if (existsSync(parent)) {
        normalized = join(realpathSync(parent), basename(abs));
      }
    }
  } catch {
    normalized = abs;
  }
  return platform === "win32" || platform === "darwin"
    ? normalized.toLowerCase()
    : normalized;
}

export function computePercentile(
  samples: readonly number[],
  p: number,
): number {
  if (samples.length === 0) {
    throw new Error("Cannot compute percentile of an empty sample array");
  }
  if (typeof p !== "number" || !Number.isFinite(p) || p < 0 || p > 100) {
    throw new Error(`Percentile p must be in [0, 100] (got ${String(p)})`);
  }
  const sorted = [...samples];
  for (let i = 0; i < sorted.length; i += 1) {
    const val = sorted[i];
    if (typeof val !== "number" || !Number.isFinite(val)) {
      throw new Error(`Sample at index ${i} is not a finite number`);
    }
  }
  sorted.sort((a, b) => a - b);
  if (sorted.length === 1) {
    return sorted[0];
  }
  const rank = (p / 100) * (sorted.length - 1);
  const lower = Math.floor(rank);
  const upper = Math.ceil(rank);
  if (lower === upper) {
    return sorted[lower];
  }
  const weight = rank - lower;
  return sorted[lower] + (sorted[upper] - sorted[lower]) * weight;
}

export function verifyCatalogAgainstCsp(
  index: ExtensionsIndex,
  headersText: string,
): string[] {
  return auditExtensionUrlsAgainstCsp(
    index.packs.map((pack) => ({ id: pack.id, url: pack.url })),
    headersText,
  );
}

function inferArtifactMetaFromFilename(filename: string): {
  id: string;
  versionFromName?: string;
  ext: ".json.gz" | ".json" | ".tar";
  isNemoFilename?: boolean;
} | null {
  let ext: ".json.gz" | ".json" | ".tar";
  if (filename.endsWith(".json.gz")) {
    ext = ".json.gz";
  } else if (filename.endsWith(".json")) {
    ext = ".json";
  } else if (filename.endsWith(".tar")) {
    ext = ".tar";
  } else {
    return null;
  }

  const stem = filename.slice(0, filename.length - ext.length);
  if (ext === ".tar") {
    const nemoMatch = /^(.*)-nemo-(\d+\.\d+\.\d+)$/.exec(stem);
    if (nemoMatch) {
      return {
        id: nemoMatch[1],
        versionFromName: nemoMatch[2],
        ext,
        isNemoFilename: true,
      };
    }
  }
  const verMatch = /^(.*)-(\d+\.\d+\.\d+)$/.exec(stem);
  if (verMatch) {
    return { id: verMatch[1], versionFromName: verMatch[2], ext };
  }
  return { id: stem, ext };
}

function inferAudioLicenseFromCredits(
  credits: CreditsAudioFile,
): string | undefined {
  let sawPersonalExam = false;
  let sawCcBy = false;
  for (const entry of credits.entries) {
    if (
      entry.license === "VOICEVOX-Nemo-Terms" ||
      entry.source === "voicevox-nemo"
    ) {
      return "VOICEVOX-Nemo-Terms";
    }
    if (entry.license === "Personal-Study-Only") {
      sawPersonalExam = true;
    } else if (entry.license === "CC-BY-4.0") {
      sawCcBy = true;
    }
  }
  if (sawPersonalExam) return "Personal-Study-Only";
  if (sawCcBy) return "CC-BY-4.0";
  return undefined;
}

function inspectArtifactPayload(
  filename: string,
  ext: ".json.gz" | ".json" | ".tar",
  rawBytes: Buffer,
  inferredId: string,
  profile: PackProfile,
): {
  format: ExtensionFormat;
  uncompressedSizeBytes: number;
  version?: string;
  license?: string;
  descriptionVi?: string;
  access?: ExtensionAccess;
  errors: string[];
} {
  const errors: string[] = [];
  const format: ExtensionFormat =
    ext === ".json.gz"
      ? "json-gzip"
      : ext === ".json"
        ? "json"
        : inferredId === "tokenizer-wasm"
          ? "wasm-bundle"
          : "tar-opus";

  if (rawBytes.byteLength > MAX_EXTENSION_BYTES) {
    errors.push(
      `${filename}: compressed size (${rawBytes.byteLength} bytes) exceeds MAX_EXTENSION_BYTES (${MAX_EXTENSION_BYTES})`,
    );
    return {
      format,
      uncompressedSizeBytes: rawBytes.byteLength,
      errors,
    };
  }

  if (ext === ".json.gz" || ext === ".json") {
    let uncompressed: Buffer;
    try {
      uncompressed =
        ext === ".json.gz"
          ? gunzipSync(rawBytes, { maxOutputLength: MAX_EXTENSION_BYTES })
          : rawBytes;
    } catch (error) {
      errors.push(
        `${filename}: failed to gunzip within MAX_EXTENSION_BYTES (${MAX_EXTENSION_BYTES}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return {
        format,
        uncompressedSizeBytes: MAX_EXTENSION_BYTES + 1,
        errors,
      };
    }

    if (uncompressed.byteLength > MAX_EXTENSION_BYTES) {
      errors.push(
        `${filename}: uncompressed size (${uncompressed.byteLength} bytes) exceeds MAX_EXTENSION_BYTES (${MAX_EXTENSION_BYTES})`,
      );
    }

    let version: string | undefined;
    let license: string | undefined;
    let descriptionVi: string | undefined;
    try {
      const parsed = safeJsonParse<unknown>(uncompressed.toString("utf8"));
      if (isPlainRecord(parsed)) {
        if (isVersion(parsed.version)) version = parsed.version;
        if (isNonEmptyString(parsed.license)) license = parsed.license.trim();
        if (isNonEmptyString(parsed.descriptionVi)) {
          descriptionVi = parsed.descriptionVi.trim();
        }
      }
    } catch (error) {
      errors.push(
        `${filename}: invalid JSON payload (${
          error instanceof Error ? error.message : String(error)
        })`,
      );
    }

    return {
      format,
      uncompressedSizeBytes: uncompressed.byteLength,
      version,
      license,
      descriptionVi,
      errors,
    };
  }

  // .tar
  const tarBytes = toArrayBufferUint8Array(rawBytes);
  let entries: Map<string, Uint8Array<ArrayBuffer>>;
  try {
    entries = unpackTarEntries(tarBytes, MAX_EXTENSION_BYTES);
  } catch (error) {
    errors.push(
      `${filename}: failed to unpack tar archive (${
        error instanceof Error ? error.message : String(error)
      })`,
    );
    return {
      format,
      uncompressedSizeBytes: rawBytes.byteLength,
      errors,
    };
  }

  let uncompressedSizeBytes = 0;
  for (const data of entries.values()) {
    uncompressedSizeBytes += data.byteLength;
  }
  if (uncompressedSizeBytes > MAX_EXTENSION_BYTES) {
    errors.push(
      `${filename}: tar uncompressed size (${uncompressedSizeBytes} bytes) exceeds MAX_EXTENSION_BYTES (${MAX_EXTENSION_BYTES})`,
    );
  }

  const decoder = new TextDecoder("utf-8", { fatal: true });
  let version: string | undefined;
  let license: string | undefined;
  let descriptionVi: string | undefined;
  let access: ExtensionAccess | undefined;
  const manifestBytes = entries.get("manifest.json");
  if (manifestBytes) {
    try {
      const manifest = safeJsonParse<unknown>(decoder.decode(manifestBytes));
      if (isPlainRecord(manifest)) {
        if (isVersion(manifest.version)) version = manifest.version;
        if (isNonEmptyString(manifest.license)) {
          license = manifest.license.trim();
        }
        if (isNonEmptyString(manifest.descriptionVi)) {
          descriptionVi = manifest.descriptionVi.trim();
        }
        if (
          manifest.access === "public" ||
          manifest.access === "private-signed"
        ) {
          access = manifest.access;
        }
      }
    } catch (error) {
      errors.push(
        `${filename}: invalid manifest.json in tar (${
          error instanceof Error ? error.message : String(error)
        })`,
      );
    }
  }

  if (format === "wasm-bundle") {
    const violations = validateLinderaBundleTar(tarBytes);
    for (const v of violations) {
      errors.push(`${filename}: ${v}`);
    }
  } else {
    // tar-opus audio pack: inspect CREDITS-AUDIO.json
    if (profile === "public-open") {
      const tarViolations = auditPublicOpenTar(tarBytes, inferredId);
      for (const v of tarViolations) {
        errors.push(`${filename}: ${v}`);
      }
    }
    const creditsBytes = entries.get("CREDITS-AUDIO.json");
    if (!creditsBytes) {
      if (profile !== "public-open") {
        errors.push(`${filename}: missing required CREDITS-AUDIO.json`);
      }
    } else {
      try {
        const creditsRaw = safeJsonParse<unknown>(decoder.decode(creditsBytes));
        const creditsErrors = validateCreditsAudio(creditsRaw);
        if (creditsErrors.length > 0 && profile !== "public-open") {
          for (const err of creditsErrors) {
            errors.push(`${filename}: CREDITS-AUDIO.json ${err}`);
          }
        }
        if (isPlainRecord(creditsRaw) && Array.isArray(creditsRaw.entries)) {
          const inferredLicense = inferAudioLicenseFromCredits(
            creditsRaw as unknown as CreditsAudioFile,
          );
          if (inferredLicense) {
            license = inferredLicense;
          }
        }
      } catch (error) {
        if (profile !== "public-open") {
          errors.push(
            `${filename}: invalid CREDITS-AUDIO.json (${
              error instanceof Error ? error.message : String(error)
            })`,
          );
        }
      }
    }
  }

  return {
    format,
    uncompressedSizeBytes,
    version,
    license,
    descriptionVi,
    access,
    errors,
  };
}

export function assembleExtensionsCatalog(
  options: AssembleExtensionsCatalogOptions,
): { index: ExtensionsIndex; errors: string[] } {
  const profile: PackProfile = options.profile ?? "public-open";
  const catalogVersion = options.version ?? "1.0.0";
  const urlBase = (options.urlBase ?? "/packs/extensions").replace(/\/+$/, "");
  const errors: string[] = [];
  const packs: ExtensionPackEntry[] = [];

  if (urlBase.startsWith("/") && urlBase !== "/packs/extensions") {
    errors.push(
      `Invalid relative urlBase "${urlBase}": must be strictly "/packs/extensions"`,
    );
  }

  if (!existsSync(options.artifactsDir)) {
    errors.push(`Artifacts directory does not exist: ${options.artifactsDir}`);
    return {
      index: {
        version: catalogVersion,
        updatedAt: new Date().toISOString(),
        packs,
      },
      errors,
    };
  }

  const filenames = readdirSync(options.artifactsDir)
    .filter((name) => {
      if (name === EXTENSIONS_INDEX_FILE || name.endsWith(".manifest.json")) {
        return false;
      }
      const fullPath = join(options.artifactsDir, name);
      if (!statSync(fullPath).isFile()) return false;
      return (
        name.endsWith(".json.gz") ||
        name.endsWith(".json") ||
        name.endsWith(".tar")
      );
    })
    .sort((a, b) => a.localeCompare(b));

  for (const filename of filenames) {
    const inferred = inferArtifactMetaFromFilename(filename);
    if (!inferred) continue;

    const fullPath = join(options.artifactsDir, filename);
    const bounded = readBoundedFileBytes(fullPath, filename);
    if (!bounded.bytes) {
      errors.push(bounded.error ?? `${filename}: exceeds MAX_EXTENSION_BYTES`);
      continue;
    }

    const rawBytes = bounded.bytes;
    const sha256 = sha256Hex(rawBytes);
    const sizeBytes = rawBytes.byteLength;

    const inspected = inspectArtifactPayload(
      filename,
      inferred.ext,
      rawBytes,
      inferred.id,
      profile,
    );
    errors.push(...inspected.errors);

    if (
      inferred.versionFromName !== undefined &&
      inspected.version !== undefined &&
      inspected.version !== inferred.versionFromName
    ) {
      errors.push(
        `${filename}: filename version "${inferred.versionFromName}" does not match payload version "${inspected.version}"`,
      );
    }

    const version =
      inspected.version ?? inferred.versionFromName ?? catalogVersion;
    const level: Level | "all" = DEFAULT_PACK_LEVEL[inferred.id] ?? "all";
    const license =
      inspected.license ?? DEFAULT_PACK_LICENSE[inferred.id] ?? "CC-BY-SA-4.0";
    const descriptionVi =
      inspected.descriptionVi ??
      DEFAULT_PACK_DESCRIPTION_VI[inferred.id] ??
      `Gói mở rộng ${inferred.id}`;
    const access: ExtensionAccess = inspected.access ?? "public";
    const url = `${urlBase}/${filename}`;

    if (urlBase === "/packs/extensions") {
      const expectedUrl =
        profile === "personal-study" && inferred.isNemoFilename
          ? `/packs/extensions/${inferred.id}-nemo-${version}${inferred.ext}`
          : `/packs/extensions/${inferred.id}-${version}${inferred.ext}`;
      if (url !== expectedUrl) {
        errors.push(
          `${filename}: same-origin url "${url}" must strictly match "${expectedUrl}"`,
        );
      }
    }

    packs.push({
      id: inferred.id as ExtensionPackId,
      version,
      level,
      access,
      url,
      sha256,
      sizeBytes,
      uncompressedSizeBytes: inspected.uncompressedSizeBytes,
      format: inspected.format,
      license,
      descriptionVi,
    });
  }

  const index: ExtensionsIndex = {
    version: catalogVersion,
    updatedAt: new Date().toISOString(),
    packs,
  };

  const validated = validateExtensionsIndex(index, {
    allowLocalhost: profile === "personal-study",
  });
  if (!validated.ok) {
    errors.push(
      `extensions-index.json schema invalid: ${validated.error.code} (${validated.error.detail})`,
    );
  }

  if (profile === "public-open") {
    for (let i = 0; i < packs.length; i += 1) {
      const pack = packs[i];
      if (!PUBLIC_OPEN_EXTENSION_IDS.has(pack.id)) {
        errors.push(
          `packs[${i}].id "${pack.id}" is not allowed in public-open profile`,
        );
      }
      if (NEMO_PATTERN.test(pack.id) || NEMO_PATTERN.test(pack.url)) {
        errors.push(
          `packs[${i}] (${pack.id}) references VOICEVOX Nemo, which is not allowed in public-open profile`,
        );
      }
      if (pack.access !== "public") {
        errors.push(
          `packs[${i}].access "${pack.access}" is not allowed in public-open profile`,
        );
      }
      if (!PUBLIC_OPEN_LICENSES.has(pack.license)) {
        errors.push(
          `packs[${i}].license "${pack.license}" is not allowed in public-open profile`,
        );
      }
    }
  }

  if (options.requiredPackIds && options.requiredPackIds.length > 0) {
    const presentIds = new Set<string>(packs.map((p) => p.id));
    for (const reqId of options.requiredPackIds) {
      if (!presentIds.has(reqId)) {
        errors.push(`Missing required extension artifact: "${reqId}"`);
      }
    }
  }

  if (options.headersPath) {
    if (!existsSync(options.headersPath)) {
      errors.push(`CSP headers file not found: ${options.headersPath}`);
    } else {
      const headersText = readFileSync(options.headersPath, "utf8");
      errors.push(...verifyCatalogAgainstCsp(index, headersText));
    }
  }

  if (options.outIndexPath && errors.length === 0) {
    mkdirSync(dirname(resolve(options.outIndexPath)), { recursive: true });
    writeFileSync(
      options.outIndexPath,
      `${JSON.stringify(index, null, 2)}\n`,
      "utf8",
    );
  }

  return { index, errors };
}

function compareCatalogWithVerifyIndex(
  assembled: ExtensionsIndex,
  verifyIndexPath: string,
  profile: PackProfile,
): string[] {
  if (!existsSync(verifyIndexPath)) {
    return [`verify-index file does not exist: ${verifyIndexPath}`];
  }
  const errors: string[] = [];
  let parsed: unknown;
  try {
    parsed = safeJsonParse<unknown>(readFileSync(verifyIndexPath, "utf8"));
  } catch (error) {
    return [
      `verify-index invalid JSON (${verifyIndexPath}): ${
        error instanceof Error ? error.message : String(error)
      }`,
    ];
  }

  const validated = validateExtensionsIndex(parsed, {
    allowLocalhost: profile === "personal-study",
  });
  if (!validated.ok) {
    return [
      `verify-index schema invalid: ${validated.error.code} (${validated.error.detail})`,
    ];
  }

  const expectedById = new Map(
    validated.value.packs.map((pack) => [pack.id, pack]),
  );
  const assembledById = new Map(assembled.packs.map((pack) => [pack.id, pack]));

  for (const [id, expected] of expectedById) {
    const actual = assembledById.get(id);
    if (!actual) {
      errors.push(
        `verify-index lists pack "${id}" which is missing from assembled artifacts`,
      );
      continue;
    }
    const fields: Array<keyof ExtensionPackEntry> = [
      "version",
      "level",
      "access",
      "url",
      "sha256",
      "sizeBytes",
      "uncompressedSizeBytes",
      "format",
      "license",
    ];
    for (const field of fields) {
      if (actual[field] !== expected[field]) {
        errors.push(
          `verify-index mismatch for "${id}".${field} (index=${String(expected[field])}, artifact=${String(actual[field])})`,
        );
      }
    }
  }

  for (const id of assembledById.keys()) {
    if (!expectedById.has(id)) {
      errors.push(
        `assembled artifact "${id}" is not listed in verify-index (${verifyIndexPath})`,
      );
    }
  }

  return errors;
}

function resolveArtifactPath(
  artifactsDir: string,
  pack: ExtensionPackEntry,
  urlBase: string,
): { filePath: string | null; error?: string } {
  const normalizedBase = urlBase.replace(/\/+$/, "");
  const expectedPrefix = `${normalizedBase}/`;
  if (!pack.url.startsWith(expectedPrefix)) {
    return {
      filePath: null,
      error: `Artifact ${pack.id} url "${pack.url}" does not start with expected urlBase "${expectedPrefix}"`,
    };
  }
  const relName = pack.url.slice(expectedPrefix.length);
  if (
    !relName ||
    relName.includes("/") ||
    relName.includes("\\") ||
    relName.includes("..") ||
    relName.includes("\0")
  ) {
    return {
      filePath: null,
      error: `Artifact ${pack.id} url "${pack.url}" resolves to unsafe relative path "${relName}"`,
    };
  }
  const baseDir = resolve(artifactsDir);
  const candidate = resolve(baseDir, relName);
  const relCheck = relative(baseDir, candidate);
  if (!relCheck || relCheck.startsWith("..") || isAbsolute(relCheck)) {
    return {
      filePath: null,
      error: `Artifact ${pack.id} url "${pack.url}" escapes artifactsDir`,
    };
  }
  return { filePath: candidate };
}

async function verifyArtifactRoundTrip(
  artifactsDir: string,
  pack: ExtensionPackEntry,
  profile: PackProfile,
  urlBase: string,
): Promise<string[]> {
  const errors: string[] = [];
  const resolved = resolveArtifactPath(artifactsDir, pack, urlBase);
  if (!resolved.filePath) {
    return [resolved.error ?? `Round-trip artifact ${pack.id} has invalid URL`];
  }
  const filePath = resolved.filePath;
  if (!existsSync(filePath)) {
    return [`Round-trip artifact missing on disk: ${filePath}`];
  }

  const bounded = readBoundedFileBytes(filePath, `Round-trip ${pack.id}`);
  if (!bounded.bytes) {
    return [
      bounded.error ?? `Round-trip ${pack.id} exceeds MAX_EXTENSION_BYTES`,
    ];
  }
  const rawBytes = bounded.bytes;
  if (rawBytes.byteLength !== pack.sizeBytes) {
    errors.push(
      `Round-trip artifact ${pack.id} sizeBytes mismatch (catalog=${pack.sizeBytes}, actual=${rawBytes.byteLength})`,
    );
  }
  const actualSha = sha256Hex(rawBytes);
  if (actualSha !== pack.sha256) {
    errors.push(
      `Round-trip artifact ${pack.id} SHA-256 mismatch (catalog=${pack.sha256}, actual=${actualSha})`,
    );
  }

  if (pack.format === "json-gzip" || pack.format === "json") {
    try {
      const uncompressed =
        pack.format === "json-gzip"
          ? await gunzipWithLimit(
              toArrayBufferUint8Array(rawBytes),
              MAX_EXTENSION_BYTES,
            )
          : toArrayBufferUint8Array(rawBytes);
      if (uncompressed.byteLength !== pack.uncompressedSizeBytes) {
        errors.push(
          `Round-trip artifact ${pack.id} uncompressedSizeBytes mismatch (catalog=${pack.uncompressedSizeBytes}, actual=${uncompressed.byteLength})`,
        );
      }
      const parsed = safeJsonParse<unknown>(
        new TextDecoder("utf-8", { fatal: true }).decode(uncompressed),
      );
      if (pack.id === "dict-javi-core") {
        const res = validateDictPack(parsed);
        if (!res.ok) {
          errors.push(
            `Round-trip dict-javi-core schema invalid: ${res.error.code} (${res.error.detail})`,
          );
        }
      } else if (pack.id === "tokenizer-wasm") {
        validateTokenizerDictPayload(parsed);
      }
    } catch (error) {
      errors.push(
        `Round-trip unpack failed for ${pack.id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    return errors;
  }

  const tarBytes = toArrayBufferUint8Array(rawBytes);
  if (pack.format === "wasm-bundle") {
    const violations = validateLinderaBundleTar(tarBytes);
    for (const v of violations) {
      errors.push(`Round-trip tokenizer-wasm bundle invalid: ${v}`);
    }
    return errors;
  }

  // tar-opus
  if (profile === "public-open") {
    const tarViolations = auditPublicOpenTar(tarBytes, pack.id);
    for (const v of tarViolations) {
      errors.push(`Round-trip ${pack.id} tar invalid: ${v}`);
    }
    return errors;
  }

  try {
    const entries = unpackTarEntries(tarBytes, MAX_EXTENSION_BYTES);
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const manifestBytes = entries.get("manifest.json");
    if (!manifestBytes) {
      errors.push(`Round-trip ${pack.id} tar missing manifest.json`);
    } else {
      const parsed = safeJsonParse<unknown>(decoder.decode(manifestBytes));
      if (!isPlainRecord(parsed)) {
        errors.push(`Round-trip ${pack.id} manifest.json must be an object`);
      }
    }
    const creditsBytes = entries.get("CREDITS-AUDIO.json");
    if (!creditsBytes) {
      errors.push(`Round-trip ${pack.id} tar missing CREDITS-AUDIO.json`);
    } else {
      const credits = safeJsonParse<unknown>(decoder.decode(creditsBytes));
      for (const err of validateCreditsAudio(credits)) {
        errors.push(`Round-trip ${pack.id} CREDITS-AUDIO.json: ${err}`);
      }
    }
  } catch (error) {
    errors.push(
      `Round-trip tar unpack failed for ${pack.id}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  return errors;
}

function makeEmptyContentPack(): ContentPack {
  const zeroCounts = {
    vocabulary: 0,
    kanji: 0,
    compounds: 0,
    grammar: 0,
    comparisons: 0,
    conjugations: 0,
    keigo: 0,
    verbPairs: 0,
    reading: 0,
  };
  const emptySha = "0".repeat(64);
  const shaMap = {
    vocabulary: emptySha,
    kanji: emptySha,
    compounds: emptySha,
    grammar: emptySha,
    comparisons: emptySha,
    conjugations: emptySha,
    keigo: emptySha,
    verbPairs: emptySha,
    reading: emptySha,
  };
  return {
    manifest: {
      level: "n4",
      version: "1.0.0",
      counts: zeroCounts,
      sha256: shaMap,
    },
    vocabulary: [],
    kanji: [],
    compounds: [],
    grammar: [],
    comparisons: [],
    conjugations: [],
    keigo: [],
    verbPairs: [],
    reading: [],
  };
}

const HIRAGANA_TO_ROMAJI: Readonly<Record<string, string>> = {
  あ: "a",
  い: "i",
  う: "u",
  え: "e",
  お: "o",
  か: "ka",
  き: "ki",
  く: "ku",
  け: "ke",
  こ: "ko",
  さ: "sa",
  し: "shi",
  す: "su",
  せ: "se",
  そ: "so",
  た: "ta",
  ち: "chi",
  つ: "tsu",
  て: "te",
  と: "to",
  な: "na",
  に: "ni",
  ぬ: "nu",
  ね: "ne",
  の: "no",
  は: "ha",
  ひ: "hi",
  ふ: "fu",
  へ: "he",
  ほ: "ho",
  ま: "ma",
  み: "mi",
  む: "mu",
  め: "me",
  も: "mo",
  や: "ya",
  ゆ: "yu",
  よ: "yo",
  ら: "ra",
  り: "ri",
  る: "ru",
  れ: "re",
  ろ: "ro",
  わ: "wa",
  を: "wo",
  ん: "n",
  が: "ga",
  ぎ: "gi",
  ぐ: "gu",
  げ: "ge",
  ご: "go",
  ざ: "za",
  じ: "ji",
  ず: "zu",
  ぜ: "ze",
  ぞ: "zo",
  だ: "da",
  ぢ: "ji",
  づ: "zu",
  で: "de",
  ど: "do",
  ば: "ba",
  び: "bi",
  ぶ: "bu",
  べ: "be",
  ぼ: "bo",
  ぱ: "pa",
  ぴ: "pi",
  ぷ: "pu",
  ぺ: "pe",
  ぽ: "po",
};

function simpleKanaToRomaji(kana: string): string {
  let out = "";
  for (const ch of kana) {
    const mapped = HIRAGANA_TO_ROMAJI[ch];
    if (mapped) out += mapped;
  }
  return out || "taberu";
}

function buildDictQuerySuite(
  entries: readonly DictEntry[],
  count: number,
): string[] {
  const exactKanji: string[] = [];
  const prefixQueries: string[] = [];
  const containsQueries: string[] = [];
  const kanaQueries: string[] = [];
  const romajiQueries: string[] = [];
  const englishQueries: string[] = [];

  for (const entry of entries) {
    if (containsKanji(entry.word) && exactKanji.length < 40) {
      exactKanji.push(entry.word);
    }
    if (entry.word.length >= 2 && prefixQueries.length < 40) {
      prefixQueries.push(entry.word.slice(0, 1));
    }
    if (entry.word.length >= 2 && containsQueries.length < 40) {
      containsQueries.push(entry.word.slice(1));
    }
    if (entry.readingNorm && kanaQueries.length < 40) {
      kanaQueries.push(entry.readingNorm);
    }
    if (entry.readingNorm && romajiQueries.length < 40) {
      romajiQueries.push(simpleKanaToRomaji(entry.readingNorm));
    }
    if (
      entry.sensesEn &&
      entry.sensesEn.length > 0 &&
      englishQueries.length < 40
    ) {
      const token = entry.sensesEn[0].text
        .split(/[^A-Za-z]+/)
        .find((w) => w.length >= 3);
      if (token) englishQueries.push(token.toLowerCase());
    }
  }

  const buckets: string[][] = [
    exactKanji.length > 0 ? exactKanji : ["食べる", "学校", "勉強"],
    prefixQueries.length > 0 ? prefixQueries : ["食", "学", "日"],
    containsQueries.length > 0 ? containsQueries : ["べる", "校", "本"],
    kanaQueries.length > 0 ? kanaQueries : ["たべる", "がっこう", "にほんご"],
    romajiQueries.length > 0 ? romajiQueries : ["taberu", "gakkou", "nihongo"],
    englishQueries.length > 0 ? englishQueries : ["eat", "school", "study"],
  ];

  const queries: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const bucket = buckets[i % buckets.length];
    queries.push(bucket[Math.floor(i / buckets.length) % bucket.length]);
  }
  return queries;
}

function buildJapaneseBenchmarkText(
  sampleSurfaces: readonly string[],
  targetChars: number,
): string {
  const uniqueSurfaces = sampleSurfaces.slice(0, 64);
  const baseSentence =
    uniqueSurfaces.length > 0
      ? `${uniqueSurfaces.join("は")}を勉強します。毎日学校で日本語の新聞を読んで練習します。`
      : "私は毎日学校で日本語を勉強します。図書館で本を読んで、友達と話します。";
  let text = "";
  while (text.length < targetChars) {
    text += baseSentence;
  }
  return text.slice(0, targetChars);
}

const REPRESENTATIVE_READING_CHECKS: ReadonlyArray<{
  surface: string;
  expectedReading: string;
}> = [
  { surface: "図書館", expectedReading: "としょかん" },
  { surface: "日本語", expectedReading: "にほんご" },
  { surface: "学校", expectedReading: "がっこう" },
  { surface: "勉強", expectedReading: "べんきょう" },
];

async function runTokenizerQa(
  tokEntry: ExtensionPackEntry,
  artifactsDir: string,
  urlBase: string,
  options: {
    warmupRuns: number;
    tokenizerRuns: number;
    budgetMs: number;
    allowPartial: boolean;
    instantiateWasm?: TokenizerWorkerHandlerOptions["instantiateWasm"];
  },
): Promise<{
  report?: RealPackQaReport["tokenizer"];
  errors: string[];
}> {
  const errors: string[] = [];
  const resolved = resolveArtifactPath(artifactsDir, tokEntry, urlBase);
  if (!resolved.filePath) {
    return {
      errors: [resolved.error ?? "tokenizer-wasm has invalid URL"],
    };
  }
  const bounded = readBoundedFileBytes(resolved.filePath, "tokenizer-wasm");
  if (!bounded.bytes) {
    return {
      errors: [bounded.error ?? "tokenizer-wasm exceeds MAX_EXTENSION_BYTES"],
    };
  }
  const rawBytes = bounded.bytes;

  const handler = createTokenizerWorkerHandler(
    options.instantiateWasm
      ? { instantiateWasm: options.instantiateWasm }
      : undefined,
  );
  let requestId = 1;
  let indexBuildMs = 0;
  let entryCount = 0;
  const sampleSurfaces: string[] = [];
  const readingChecks: Array<{ surface: string; expectedReading: string }> = [];

  if (tokEntry.format === "json-gzip" || tokEntry.format === "json") {
    let uncompressedBytes: Uint8Array<ArrayBuffer>;
    try {
      uncompressedBytes =
        tokEntry.format === "json-gzip"
          ? await gunzipWithLimit(
              toArrayBufferUint8Array(rawBytes),
              MAX_EXTENSION_BYTES,
            )
          : toArrayBufferUint8Array(rawBytes);
    } catch (error) {
      return {
        errors: [
          `tokenizer-wasm decompress failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        ],
      };
    }

    let payload: ReturnType<typeof validateTokenizerDictPayload>;
    try {
      const parsed = safeJsonParse<unknown>(
        new TextDecoder("utf-8", { fatal: true }).decode(uncompressedBytes),
      );
      payload = validateTokenizerDictPayload(parsed);
    } catch (error) {
      return {
        errors: [
          `tokenizer-wasm payload validation failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        ],
      };
    }

    entryCount = payload.entries.length;
    const entryBySurface = new Map<string, string>();
    for (const item of payload.entries) {
      sampleSurfaces.push(item.surface);
      if (!entryBySurface.has(item.surface)) {
        entryBySurface.set(
          item.surface,
          katakanaToHiragana(item.readingKatakana),
        );
      }
    }

    for (const check of REPRESENTATIVE_READING_CHECKS) {
      if (entryBySurface.has(check.surface)) {
        readingChecks.push(check);
      }
    }
    if (readingChecks.length === 0 && options.allowPartial) {
      const firstKanji = payload.entries.find((e) => containsKanji(e.surface));
      const fallbackEntry = firstKanji ?? payload.entries[0];
      if (fallbackEntry) {
        readingChecks.push({
          surface: fallbackEntry.surface,
          expectedReading: katakanaToHiragana(fallbackEntry.readingKatakana),
        });
      }
    }

    const expectedSha256 = sha256Hex(uncompressedBytes);
    const buildStart = performance.now();
    const initResp = await handler({
      type: "init",
      protocolVersion: 1,
      requestId: requestId++,
      bytes: uncompressedBytes,
      expectedSha256,
    });
    indexBuildMs = performance.now() - buildStart;
    if (initResp.type !== "ready") {
      return {
        errors: [
          `tokenizer-wasm worker init failed: ${
            initResp.type === "error" ? initResp.message : "unexpected response"
          }`,
        ],
      };
    }
  } else {
    // wasm-bundle tar: NEVER fake-pass with compounds.json alone; require real WASM init via production worker
    const tarBytes = toArrayBufferUint8Array(rawBytes);
    const violations = validateLinderaBundleTar(tarBytes);
    if (violations.length > 0) {
      return {
        errors: violations.map((v) => `tokenizer-wasm tar invalid: ${v}`),
      };
    }

    const tarEntries = unpackTarEntries(tarBytes, MAX_EXTENSION_BYTES);
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const manifestBytes = tarEntries.get("manifest.json");
    const wasmBytes = tarEntries.get("lindera.wasm");
    const dictBytes = tarEntries.get("dict.bin");
    const compoundsBytes = tarEntries.get("compounds.json");
    if (!manifestBytes || !wasmBytes || !dictBytes) {
      return {
        errors: [
          "tokenizer-wasm tar missing manifest.json, lindera.wasm, or dict.bin",
        ],
      };
    }

    const manifest = safeJsonParse<LinderaBundleManifest>(
      decoder.decode(manifestBytes),
    );
    const bundle: WasmTokenizerBundle = {
      wasmBytes,
      expectedWasmSha256: manifest.entrySha256["lindera.wasm"],
      dictBytes,
      expectedDictSha256: manifest.entrySha256["dict.bin"],
      ...(compoundsBytes && manifest.entrySha256["compounds.json"]
        ? {
            compoundsJsonBytes: compoundsBytes,
            expectedCompoundsSha256: manifest.entrySha256["compounds.json"],
          }
        : {}),
    };

    if (compoundsBytes) {
      const compounds = safeJsonParse<LinderaCompoundRule[]>(
        decoder.decode(compoundsBytes),
      );
      entryCount = compounds.length;
      const compoundSurfaces = new Set<string>();
      for (const rule of compounds) {
        sampleSurfaces.push(rule.surface);
        compoundSurfaces.add(rule.surface);
      }
      for (const check of REPRESENTATIVE_READING_CHECKS) {
        if (compoundSurfaces.has(check.surface)) {
          readingChecks.push(check);
        }
      }
      if (
        readingChecks.length === 0 &&
        options.allowPartial &&
        compounds.length > 0
      ) {
        readingChecks.push({
          surface: compounds[0].surface,
          expectedReading: compounds[0].readingHiragana,
        });
      }
    } else {
      readingChecks.push({ surface: "日本語", expectedReading: "にほんご" });
    }

    const buildStart = performance.now();
    const initResp = await handler({
      type: "init",
      protocolVersion: 2,
      requestId: requestId++,
      bundle,
    });
    indexBuildMs = performance.now() - buildStart;
    if (initResp.type !== "ready") {
      return {
        errors: [
          `tokenizer-wasm wasm-bundle init failed closed: ${
            initResp.type === "error"
              ? `${initResp.code}: ${initResp.message}`
              : "unexpected response"
          }`,
        ],
      };
    }
  }

  if (entryCount < 1) {
    return {
      errors: [`tokenizer-wasm entryCount (${entryCount}) must be >= 1`],
    };
  }

  // Verify representative readings through the real production worker before recording latency
  let readingChecksExecuted = 0;
  for (const check of readingChecks) {
    readingChecksExecuted += 1;
    const resp = await handler({
      type: "tokenize",
      requestId: requestId++,
      text: check.surface,
    });
    if (resp.type !== "result") {
      errors.push(
        `tokenizer-wasm reading check failed for "${check.surface}": ${
          resp.type === "error" ? resp.message : "unexpected response"
        }`,
      );
      continue;
    }
    const matched = resp.tokens.find(
      (t) =>
        t.surface === check.surface &&
        t.readingHiragana === check.expectedReading,
    );
    if (!matched) {
      const actualReadings = resp.tokens
        .map((t) => `${t.surface}:${t.readingHiragana}`)
        .join(",");
      errors.push(
        `tokenizer-wasm reading mismatch for "${check.surface}" (expected "${check.expectedReading}", got "${actualReadings}")`,
      );
    }
  }
  if (readingChecksExecuted < 1) {
    errors.push(
      "tokenizer-wasm requires at least 1 independent reference reading check to execute and pass",
    );
  }
  if (errors.length > 0) {
    return { errors };
  }

  const inputText = buildJapaneseBenchmarkText(
    sampleSurfaces,
    TOKENIZER_INPUT_CHARS,
  );
  for (let w = 0; w < options.warmupRuns; w += 1) {
    const warmResp = await handler({
      type: "tokenize",
      requestId: requestId++,
      text: inputText,
    });
    if (warmResp.type !== "result" || warmResp.tokens.length === 0) {
      return {
        errors: [
          `tokenizer-wasm warmup tokenize failed: ${
            warmResp.type === "error" ? warmResp.message : "empty token stream"
          }`,
        ],
      };
    }
  }

  const samples: number[] = [];
  for (let r = 0; r < options.tokenizerRuns; r += 1) {
    const t0 = performance.now();
    const res = await handler({
      type: "tokenize",
      requestId: requestId++,
      text: inputText,
    });
    const elapsed = performance.now() - t0;
    if (res.type !== "result" || res.tokens.length === 0) {
      return {
        errors: [
          `tokenizer-wasm benchmark run #${r} failed: ${
            res.type === "error" ? res.message : "empty token stream"
          }`,
        ],
      };
    }
    samples.push(elapsed);
  }

  const p50Ms = computePercentile(samples, 50);
  const p95Ms = computePercentile(samples, 95);
  const p99Ms = computePercentile(samples, 99);
  const statsPassed = p95Ms < options.budgetMs;
  if (!statsPassed) {
    errors.push(
      `tokenizer-wasm p95 latency ${p95Ms.toFixed(2)}ms >= budget ${options.budgetMs}ms`,
    );
  }

  return {
    report: {
      sha256: tokEntry.sha256,
      sizeBytes: tokEntry.sizeBytes,
      entryCount,
      inputChars: inputText.length,
      stats: {
        sampleCount: samples.length,
        indexBuildMs,
        p50Ms,
        p95Ms,
        p99Ms,
        thresholdMs: options.budgetMs,
        passed: statsPassed,
      },
    },
    errors,
  };
}

export async function runRealPackQa(
  options: RunRealPackQaOptions,
): Promise<RealPackQaReport> {
  const profile: PackProfile = options.profile ?? "public-open";
  const urlBase = (options.urlBase ?? "/packs/extensions").replace(/\/+$/, "");
  const dictQueryCount = options.dictQueryCount ?? DEFAULT_DICT_QUERY_COUNT;
  const tokenizerRuns = options.tokenizerRuns ?? DEFAULT_TOKENIZER_RUNS;
  const warmupRuns = options.warmupRuns ?? DEFAULT_WARMUP_RUNS;
  const dictBudgetMs = options.dictP95BudgetMs ?? DICT_P95_BUDGET_MS;
  const tokenizerBudgetMs =
    options.tokenizerP95BudgetMs ?? TOKENIZER_P95_BUDGET_MS;
  const minDictEntries =
    options.minDictEntries ??
    (options.allowPartial ? 1 : MIN_RELEASE_DICT_ENTRIES);

  const effectiveRequiredPackIds =
    options.requiredPackIds ??
    (options.allowPartial ? undefined : DEFAULT_REQUIRED_PACK_IDS);

  const errors: string[] = [];
  let hasPathCollision = false;
  const namedPaths: Array<[string, string]> = [];
  if (options.outIndexPath) {
    namedPaths.push(["outIndexPath", toComparablePath(options.outIndexPath)]);
  }
  if (options.verifyIndexPath) {
    namedPaths.push([
      "verifyIndexPath",
      toComparablePath(options.verifyIndexPath),
    ]);
  }
  if (options.outReportPath) {
    namedPaths.push(["outReportPath", toComparablePath(options.outReportPath)]);
  }
  for (let i = 0; i < namedPaths.length; i += 1) {
    for (let j = i + 1; j < namedPaths.length; j += 1) {
      if (namedPaths[i][1] === namedPaths[j][1]) {
        hasPathCollision = true;
        errors.push(
          `${namedPaths[i][0]} and ${namedPaths[j][0]} must not resolve to the same file (${namedPaths[i][1]})`,
        );
      }
    }
  }

  // Assemble catalog in memory ONLY — never write outIndexPath before QA passes
  const { index, errors: catalogErrors } = assembleExtensionsCatalog({
    artifactsDir: options.artifactsDir,
    profile,
    headersPath: options.headersPath,
    urlBase,
    requiredPackIds: effectiveRequiredPackIds,
  });

  errors.push(...catalogErrors);
  if (options.verifyIndexPath) {
    errors.push(
      ...compareCatalogWithVerifyIndex(index, options.verifyIndexPath, profile),
    );
  }

  let catalogVerified = false;
  if (index.packs.length === 0) {
    errors.push("Catalog contains no extension artifacts to verify.");
  } else {
    const samplePack =
      index.packs.find((p) => p.id === "dict-javi-core") ??
      index.packs.find((p) => p.id === "tokenizer-wasm") ??
      index.packs[0];
    const roundTripErrors = await verifyArtifactRoundTrip(
      options.artifactsDir,
      samplePack,
      profile,
      urlBase,
    );
    errors.push(...roundTripErrors);
    catalogVerified =
      catalogErrors.length === 0 &&
      roundTripErrors.length === 0 &&
      errors.length === 0;
  }

  let dictReport: RealPackQaReport["dict"];
  const dictPackEntry = index.packs.find((p) => p.id === "dict-javi-core");
  if (dictPackEntry) {
    const resolvedDict = resolveArtifactPath(
      options.artifactsDir,
      dictPackEntry,
      urlBase,
    );
    if (!resolvedDict.filePath) {
      errors.push(resolvedDict.error ?? "dict-javi-core has invalid URL");
    } else {
      const bounded = readBoundedFileBytes(
        resolvedDict.filePath,
        "dict-javi-core",
      );
      if (!bounded.bytes) {
        errors.push(
          bounded.error ?? "dict-javi-core exceeds MAX_EXTENSION_BYTES",
        );
      } else {
        try {
          const uncompressed =
            dictPackEntry.format === "json-gzip"
              ? await gunzipWithLimit(
                  toArrayBufferUint8Array(bounded.bytes),
                  MAX_EXTENSION_BYTES,
                )
              : toArrayBufferUint8Array(bounded.bytes);
          const parsed = safeJsonParse<unknown>(
            new TextDecoder("utf-8", { fatal: true }).decode(uncompressed),
          );
          const validated = validateDictPack(parsed);
          if (!validated.ok) {
            errors.push(
              `dict-javi-core validation failed: ${validated.error.code} (${validated.error.detail})`,
            );
          } else if (validated.value.entries.length < minDictEntries) {
            errors.push(
              `dict-javi-core entryCount (${validated.value.entries.length}) is below required floor (${minDictEntries})`,
            );
          } else {
            const buildStart = performance.now();
            const searchIndex = buildUnifiedSearchIndex(
              makeEmptyContentPack(),
              validated.value.entries,
            );
            const indexBuildMs = performance.now() - buildStart;

            const queries = buildDictQuerySuite(
              validated.value.entries,
              dictQueryCount,
            );
            for (let w = 0; w < warmupRuns; w += 1) {
              searchIndex.search(queries[w % queries.length], 20);
            }

            const samples: number[] = [];
            for (const q of queries) {
              const t0 = performance.now();
              searchIndex.search(q, 20);
              samples.push(performance.now() - t0);
            }

            const p50Ms = computePercentile(samples, 50);
            const p95Ms = computePercentile(samples, 95);
            const p99Ms = computePercentile(samples, 99);
            const statsPassed = p95Ms < dictBudgetMs;
            if (!statsPassed) {
              errors.push(
                `dict-javi-core p95 latency ${p95Ms.toFixed(2)}ms >= budget ${dictBudgetMs}ms`,
              );
            }
            dictReport = {
              sha256: dictPackEntry.sha256,
              sizeBytes: dictPackEntry.sizeBytes,
              entryCount: validated.value.entries.length,
              stats: {
                sampleCount: samples.length,
                indexBuildMs,
                p50Ms,
                p95Ms,
                p99Ms,
                thresholdMs: dictBudgetMs,
                passed: statsPassed,
              },
            };
          }
        } catch (error) {
          errors.push(
            `dict-javi-core QA failed: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }
    }
  }

  let tokenizerReport: RealPackQaReport["tokenizer"];
  const tokenizerPackEntry = index.packs.find((p) => p.id === "tokenizer-wasm");
  if (tokenizerPackEntry) {
    const tokQa = await runTokenizerQa(
      tokenizerPackEntry,
      options.artifactsDir,
      urlBase,
      {
        warmupRuns,
        tokenizerRuns,
        budgetMs: tokenizerBudgetMs,
        allowPartial: options.allowPartial === true,
        instantiateWasm: options.instantiateWasm,
      },
    );
    if (tokQa.report) tokenizerReport = tokQa.report;
    errors.push(...tokQa.errors);
  }

  let nemoSpotCheck: RealPackQaReport["nemoSpotCheck"];
  if (options.nemoSpotCheckPath) {
    try {
      const sheet = JSON.parse(
        readFileSync(options.nemoSpotCheckPath, "utf8"),
      ) as unknown;
      const audioFiles =
        isPlainRecord(sheet) && Array.isArray(sheet.samples)
          ? sheet.samples
              .filter(
                (item): item is Record<string, unknown> =>
                  isPlainRecord(item) && isNonEmptyString(item.audioFile),
              )
              .map((item) => (item.audioFile as string).trim())
          : [];
      const audioDir =
        options.nemoAudioDir ?? dirname(resolve(options.nemoSpotCheckPath));
      const actualClipHashes = hashAudioFiles(audioDir, audioFiles);
      const validation = validateBlindReviewSheet(sheet, actualClipHashes);
      nemoSpotCheck = {
        ok: validation.ok,
        passRate: validation.passRate,
        errors: validation.errors,
      };
      if (!validation.ok) {
        errors.push(...validation.errors.map((e) => `nemo-spotcheck: ${e}`));
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      nemoSpotCheck = { ok: false, passRate: 0, errors: [msg] };
      errors.push(`nemo-spotcheck: ${msg}`);
    }
  }

  const passed =
    errors.length === 0 &&
    catalogVerified &&
    (dictReport ? dictReport.stats.passed : true) &&
    (tokenizerReport ? tokenizerReport.stats.passed : true) &&
    (nemoSpotCheck ? nemoSpotCheck.ok : true);

  if (options.outIndexPath && passed && !hasPathCollision) {
    mkdirSync(dirname(resolve(options.outIndexPath)), { recursive: true });
    writeFileSync(
      options.outIndexPath,
      `${JSON.stringify(index, null, 2)}\n`,
      "utf8",
    );
  }

  const report: RealPackQaReport = {
    generatedAt: new Date().toISOString(),
    catalogVerified,
    ...(dictReport ? { dict: dictReport } : {}),
    ...(tokenizerReport ? { tokenizer: tokenizerReport } : {}),
    ...(nemoSpotCheck ? { nemoSpotCheck } : {}),
    passed,
    errors,
  };

  if (options.outReportPath && !hasPathCollision) {
    mkdirSync(dirname(resolve(options.outReportPath)), { recursive: true });
    writeFileSync(
      options.outReportPath,
      `${JSON.stringify(report, null, 2)}\n`,
      "utf8",
    );
  }

  return report;
}

const BOOLEAN_CLI_FLAGS = new Set(["allow-partial"]);

function parseCliFlags(argv: readonly string[]): Map<string, string> {
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") {
      continue;
    }
    if (!arg.startsWith("--")) {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
    const eqIndex = arg.indexOf("=");
    if (eqIndex !== -1) {
      flags.set(arg.slice(2, eqIndex), arg.slice(eqIndex + 1));
    } else {
      const name = arg.slice(2);
      if (BOOLEAN_CLI_FLAGS.has(name)) {
        flags.set(name, "true");
        continue;
      }
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`Missing value for flag: ${arg}`);
      }
      flags.set(name, value);
      i += 1;
    }
  }
  return flags;
}

export async function runQaRealPacksCli(
  argv: readonly string[],
): Promise<number> {
  try {
    const flags = parseCliFlags(argv);
    const repoRoot = resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../../..",
    );
    const defaultDir = join(repoRoot, "frontend/public/packs/extensions");
    const defaultHeaders = join(repoRoot, "frontend/public/_headers");

    const artifactsDir = flags.get("dir") ?? defaultDir;
    const profile = resolvePackProfile(flags.get("profile"), process.env);
    const headersPath =
      flags.get("headers") ??
      (existsSync(defaultHeaders) ? defaultHeaders : undefined);
    const urlBase = flags.get("url-base");
    const outReportPath = flags.get("out");
    const outIndexPath = flags.get("out-index");
    const verifyIndexPath = flags.get("verify-index");
    const nemoSpotCheckPath =
      flags.get("nemo-spotcheck") ?? flags.get("nemo-sheet");
    const nemoAudioDir = flags.get("nemo-audio-dir");
    const allowPartial = flags.get("allow-partial") === "true";
    const requiredRaw = flags.get("required");
    const requiredPackIds = requiredRaw
      ? requiredRaw
          .split(",")
          .map((s) => s.trim())
          .filter((s) => s.length > 0)
      : undefined;

    const queriesRaw = flags.get("queries");
    const dictQueryCount =
      queriesRaw !== undefined ? Number.parseInt(queriesRaw, 10) : undefined;
    if (
      dictQueryCount !== undefined &&
      (!Number.isSafeInteger(dictQueryCount) || dictQueryCount <= 0)
    ) {
      throw new Error(`Invalid --queries value: "${queriesRaw}"`);
    }

    const runsRaw = flags.get("runs");
    const tokenizerRuns =
      runsRaw !== undefined ? Number.parseInt(runsRaw, 10) : undefined;
    if (
      tokenizerRuns !== undefined &&
      (!Number.isSafeInteger(tokenizerRuns) || tokenizerRuns <= 0)
    ) {
      throw new Error(`Invalid --runs value: "${runsRaw}"`);
    }

    const report = await runRealPackQa({
      artifactsDir,
      profile,
      headersPath,
      urlBase,
      dictQueryCount,
      tokenizerRuns,
      nemoSpotCheckPath,
      nemoAudioDir,
      requiredPackIds,
      allowPartial,
      outReportPath,
      outIndexPath,
      verifyIndexPath,
    });

    console.log(JSON.stringify(report, null, 2));
    return report.passed ? 0 : 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  runQaRealPacksCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
