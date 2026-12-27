import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  statSync,
} from "node:fs";
import { basename, isAbsolute, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { unpackTarEntries } from "../../../frontend/src/adapters/extensions/extensionTransport";
import {
  LEVELS,
  PACK_TABLES,
  type PackManifest,
} from "../../../frontend/src/core/content/types";
import { isVersion } from "../../../frontend/src/core/content/validate";
import {
  MAX_EXTENSION_BYTES,
  isValidOggOpusPayload,
  safeJsonParse,
  validateExtensionsIndex,
} from "../../../frontend/src/core/extensions/validate";
import {
  type AudioClipCredit,
  type AudioPackManifest,
  type CreditsAudioFile,
  validateCreditsAudio,
} from "./build-audio-packs";
import {
  EXTENSIONS_INDEX_FILE,
  PUBLIC_OPEN_EXTENSION_IDS,
  PUBLIC_OPEN_LICENSES,
} from "./extensions";
import { validateLinderaBundleTar } from "./tokenizer-lindera";
import { verifyPack } from "./verify-packs";
import { tableFilename } from "./write-table";

export interface PublicOpenGateOptions {
  root: string;
  stagingDirs?: string[];
  allowExperimentalSample?: boolean;
  allowExtensionPayloads?: boolean;
  assetTier?: "desktop" | "mobile";
  strictWorkspace?: boolean;
  trackedFiles?: string[];
  checkHistoryRefs?: string[];
}

export interface PublicOpenGateResult {
  ok: boolean;
  violations: string[];
  warnings?: string[];
}

type StagingDirKind = "infra-packs" | "frontend-public" | "frontend-dist";

interface CatalogExtensionEntry {
  id: string;
  version: string;
  url: string;
  sha256: string;
  sizeBytes: number;
  format: string;
}

interface Manifest3dEntry {
  rel: string;
  bytes: number;
  sha256: string;
  tier?: string;
}

const MAX_3D_ASSETS_TOTAL_BYTES = 12 * 1024 * 1024;
const ALLOWED_3D_ASSET_EXT_RE = /\.(glb|jpg|hdr)$/i;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

const PACK_TABLE_FILENAMES = PACK_TABLES.map(tableFilename);
const ALLOWED_PACK_FILES = new Set(["manifest.json", ...PACK_TABLE_FILENAMES]);
const HARD_BLOCKED_WORKSPACE_PREFIXES = [
  "infra/de_jlptn4/",
  "infra/de_jlptn4_2/",
  "infra/dataset_n3/",
  "infra/content/n3/",
  "infra/extensions-dist/personal/",
] as const;
const ARTIFACT_WORKSPACE_PREFIXES = [
  "infra/packs/",
  "frontend/public/",
  "frontend/dist/",
  "infra/extensions-dist/",
] as const;
const PERSONAL_N4_WORKSPACE_PREFIXES = [
  "infra/content/n4/",
  "infra/dataset_n4_minnanihongo/",
  "infra/dataset_n4_exams/",
] as const;
export const APPROVED_LEGACY_PERSONAL_N4_FILES: ReadonlySet<string> = new Set([
  "infra/content/n4/VERSION",
  "infra/content/n4/comparisons.json",
  "infra/content/n4/compounds.json",
  "infra/content/n4/conjugations.json",
  "infra/content/n4/grammar.json",
  "infra/content/n4/kanji.json",
  "infra/content/n4/keigo.json",
  "infra/content/n4/reading.json",
  "infra/content/n4/verb-pairs.json",
  "infra/content/n4/vocabulary.json",
  "infra/dataset_n4_exams/exams/n4-2013-07.json",
  "infra/dataset_n4_exams/exams/n4-2017-07.json",
  "infra/dataset_n4_exams/exams/n4-2018-12.json",
  "infra/dataset_n4_exams/exams/n4-2021-07.json",
  "infra/dataset_n4_exams/exams/n4-2021-12.json",
  "infra/dataset_n4_exams/exams/n4-2023-07.json",
  "infra/dataset_n4_exams/exams/n4-2024-07.json",
  "infra/dataset_n4_exams/exams/n4-2024-12.json",
  "infra/dataset_n4_exams/exams/n4-2025-07.json",
  "infra/dataset_n4_exams/jsonl/questions.jsonl",
  "infra/dataset_n4_exams/manifest.json",
  "infra/dataset_n4_minnanihongo/README.md",
  "infra/dataset_n4_minnanihongo/csv/anh_nguon.csv",
  "infra/dataset_n4_minnanihongo/csv/cach_chia.csv",
  "infra/dataset_n4_minnanihongo/csv/chuan_hoa.csv",
  "infra/dataset_n4_minnanihongo/csv/doi_chieu_ocr.csv",
  "infra/dataset_n4_minnanihongo/csv/kanji.csv",
  "infra/dataset_n4_minnanihongo/csv/kinh_ngu.csv",
  "infra/dataset_n4_minnanihongo/csv/ngu_phap.csv",
  "infra/dataset_n4_minnanihongo/csv/nguon.csv",
  "infra/dataset_n4_minnanihongo/csv/so_sanh.csv",
  "infra/dataset_n4_minnanihongo/csv/tu_dong_tha_dong.csv",
  "infra/dataset_n4_minnanihongo/csv/tu_ghep_kanji.csv",
  "infra/dataset_n4_minnanihongo/csv/tu_vung.csv",
  "infra/dataset_n4_minnanihongo/dataset_n4.xlsx",
  "infra/dataset_n4_minnanihongo/jsonl/anh_nguon.jsonl",
  "infra/dataset_n4_minnanihongo/jsonl/cach_chia.jsonl",
  "infra/dataset_n4_minnanihongo/jsonl/chuan_hoa.jsonl",
  "infra/dataset_n4_minnanihongo/jsonl/doi_chieu_ocr.jsonl",
  "infra/dataset_n4_minnanihongo/jsonl/kanji.jsonl",
  "infra/dataset_n4_minnanihongo/jsonl/kinh_ngu.jsonl",
  "infra/dataset_n4_minnanihongo/jsonl/ngu_phap.jsonl",
  "infra/dataset_n4_minnanihongo/jsonl/nguon.jsonl",
  "infra/dataset_n4_minnanihongo/jsonl/so_sanh.jsonl",
  "infra/dataset_n4_minnanihongo/jsonl/tu_dong_tha_dong.jsonl",
  "infra/dataset_n4_minnanihongo/jsonl/tu_ghep_kanji.jsonl",
  "infra/dataset_n4_minnanihongo/jsonl/tu_vung.jsonl",
  "infra/dataset_n4_minnanihongo/manifest.json",
]);
const CANONICAL_STAGING_DIRS = [
  "frontend/public",
  "infra/packs",
  "frontend/dist",
] as const;

const NEMO_VOICEVOX_RE = /nemo|voicevox/i;
const DISALLOWED_STAGING_NAME_RE = /audio-n4-exams|nemo|voicevox/i;
const RAW_EXAM_AUDIO_RE = /(?:^|\/)audio-n4-exams/i;
const PDF_RE = /\.pdf$/i;
const PACK_VERSION_FILE_RE = /^(n4|n3)\/(\d+\.\d+\.\d+)\/([^/]+)$/;
const EXTENSION_FILE_RE = /^extensions\/([^/]+)\.(json\.gz|json|tar)$/;
const PUBLIC_STATIC_EXACT = new Set([
  "favicon.ico",
  "theme-init.js",
  "_headers",
  "icons/pwa-192.png",
  "icons/pwa-512.png",
  "assets/backgrounds/home-sakura-bough.webp",
  "assets/backgrounds/torii-corridor-landscape.webp",
  "assets/backgrounds/torii-corridor-portrait.webp",
  "assets/fonts/Fraunces.woff2",
  "assets/fonts/PlusJakartaSans.woff2",
]);
const DIST_STATIC_EXACT = new Set([
  ...PUBLIC_STATIC_EXACT,
  "index.html",
  "manifest.webmanifest",
  "sw.js",
  "registerSW.js",
]);
const ALLOWED_FONT_RE = /^assets\/fonts\/[^/]+\.woff2$/;
const ALLOWED_DIST_WORKBOX_RE = /^workbox-[^/]+\.js$/;
const ALLOWED_DIST_ASSET_RE = /^assets\/[^/]+\.(js|css|woff2|wasm)$/;
const FORMAT_TO_EXT: Record<string, string> = {
  json: ".json",
  "json-gzip": ".json.gz",
  "tar-opus": ".tar",
  "wasm-bundle": ".tar",
};
const CSP_HEADER_RE = /^\s*content-security-policy\s*:\s*(.+)$/i;
const CSP_WILDCARD_HTTPS_RE = /^https:\/\/\*\.([a-z0-9.-]+)(?::(\d+))?$/i;

function normalizeRelPath(filePath: string): string {
  return filePath.replace(/\\/g, "/").replace(/^\.\//, "");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function isCiEnvironment(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.CI !== undefined || env.GITHUB_ACTIONS !== undefined;
}

function extractPackIdFromFilename(filename: string): string {
  const withoutExt = filename.replace(/\.(json\.gz|json|tar)$/i, "");
  return withoutExt.replace(/-\d+\.\d+\.\d+$/, "");
}

export function auditPublicOpenWorkspaceDetailed(
  trackedFiles: readonly string[],
  options?: { strictWorkspace?: boolean },
): { violations: string[]; warnings: string[] } {
  const strict = options?.strictWorkspace !== false;
  const violations: string[] = [];
  const warnings: string[] = [];

  for (const rawFile of trackedFiles) {
    const file = normalizeRelPath(rawFile);
    if (!file) continue;

    const hardPrefix = HARD_BLOCKED_WORKSPACE_PREFIXES.find((prefix) =>
      file.startsWith(prefix),
    );
    if (hardPrefix) {
      violations.push(
        `workspace: hard-blocked private path "${file}" (${hardPrefix})`,
      );
      continue;
    }

    if (PDF_RE.test(file)) {
      violations.push(
        `workspace: PDF file not allowed in public repo "${file}"`,
      );
      continue;
    }

    if (
      file.startsWith("infra/dataset_n4_exams/audio/") ||
      RAW_EXAM_AUDIO_RE.test(file)
    ) {
      violations.push(
        `workspace: raw exam audio artifact not allowed "${file}"`,
      );
      continue;
    }

    if (
      ARTIFACT_WORKSPACE_PREFIXES.some((prefix) => file.startsWith(prefix)) &&
      NEMO_VOICEVOX_RE.test(file)
    ) {
      violations.push(
        `workspace: VOICEVOX/Nemo artifact not allowed in public staging "${file}"`,
      );
      continue;
    }

    const personalN4Prefix = PERSONAL_N4_WORKSPACE_PREFIXES.find((prefix) =>
      file.startsWith(prefix),
    );
    if (personalN4Prefix) {
      if (strict) {
        violations.push(
          `workspace: tracked personal N4 file "${file}" (${personalN4Prefix})`,
        );
      } else if (APPROVED_LEGACY_PERSONAL_N4_FILES.has(file)) {
        warnings.push(
          `workspace: tracked personal N4 file "${file}" (${personalN4Prefix})`,
        );
      } else {
        violations.push(
          `workspace: unapproved personal N4 file "${file}" (${personalN4Prefix}) not in pinned legacy allowlist`,
        );
      }
    }
  }

  return { violations, warnings };
}

export function auditPublicOpenWorkspace(
  trackedFiles: readonly string[],
  options?: { strictWorkspace?: boolean },
): string[] {
  return auditPublicOpenWorkspaceDetailed(trackedFiles, options).violations;
}

export function auditPublicOpenGitHistory(root: string, ref: string): string[] {
  try {
    const isShallow = execFileSync(
      "git",
      ["rev-parse", "--is-shallow-repository"],
      {
        cwd: root,
        encoding: "utf8",
      },
    ).trim();
    if (isShallow === "true") {
      return [
        `history(${ref}): shallow git repository cannot guarantee clean history; fetch full history first`,
      ];
    }

    const logOut = execFileSync(
      "git",
      ["log", "-m", "--pretty=format:", "--name-only", "-z", ref],
      {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      },
    );
    const treeOut = execFileSync(
      "git",
      ["ls-tree", "-r", "-z", "--name-only", ref],
      {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      },
    );
    const uniquePaths = new Set<string>();
    for (const part of logOut.split("\0")) {
      if (part.length > 0) uniquePaths.add(part);
    }
    for (const part of treeOut.split("\0")) {
      if (part.length > 0) uniquePaths.add(part);
    }
    return auditPublicOpenWorkspace([...uniquePaths], {
      strictWorkspace: true,
    }).map((v) => `history(${ref}): ${v}`);
  } catch (error) {
    return [
      `history(${ref}): failed to inspect git history (${error instanceof Error ? error.message : String(error)})`,
    ];
  }
}

function extractConnectSrcTokens(headersContent: string): {
  tokens: string[] | null;
  error?: string;
} {
  let currentRoute: string | null = null;
  let globalCsp: string | null = null;
  let fallbackCsp: string | null = null;

  for (const rawLine of headersContent.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (!/^\s/.test(rawLine) && trimmed.startsWith("/")) {
      currentRoute = trimmed;
      continue;
    }
    const match = CSP_HEADER_RE.exec(rawLine);
    if (match?.[1]) {
      if (currentRoute === "/*") {
        globalCsp = match[1].trim();
        break;
      }
      if (currentRoute === null && fallbackCsp === null) {
        fallbackCsp = match[1].trim();
      }
    }
  }

  const csp = globalCsp ?? fallbackCsp;
  if (!csp) {
    return {
      tokens: null,
      error: "csp: missing Content-Security-Policy header in _headers",
    };
  }

  for (const directive of csp.split(";")) {
    const parts = directive.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) continue;
    if (parts[0]?.toLowerCase() === "connect-src") {
      return { tokens: parts.slice(1).map((t) => t.toLowerCase()) };
    }
  }

  return {
    tokens: null,
    error: "csp: missing connect-src directive in Content-Security-Policy",
  };
}

function matchesHttpsConnectSrcToken(parsed: URL, token: string): boolean {
  if (!token.startsWith("https://")) return false;
  const wildcard = CSP_WILDCARD_HTTPS_RE.exec(token);
  if (wildcard?.[1]) {
    const domain = wildcard[1].toLowerCase();
    const tokenPort = wildcard[2] ?? "";
    const effectiveTokenPort = tokenPort === "443" ? "" : tokenPort;
    const host = parsed.hostname.toLowerCase();
    return (
      host.length > domain.length + 1 &&
      host.endsWith(`.${domain}`) &&
      parsed.port === effectiveTokenPort
    );
  }
  if (token.includes("*")) return false;
  try {
    const tokenUrl = new URL(token);
    if (
      tokenUrl.protocol !== "https:" ||
      tokenUrl.origin.toLowerCase() !== parsed.origin.toLowerCase()
    ) {
      return false;
    }
    if (tokenUrl.pathname && tokenUrl.pathname !== "/") {
      return (
        parsed.pathname === tokenUrl.pathname ||
        (tokenUrl.pathname.endsWith("/") &&
          parsed.pathname.startsWith(tokenUrl.pathname))
      );
    }
    return true;
  } catch {
    return false;
  }
}

export function auditExtensionUrlsAgainstCsp(
  catalogUrls: ReadonlyArray<{ id: string; url: string }>,
  headersContent: string,
): string[] {
  if (catalogUrls.length === 0) return [];
  const { tokens, error } = extractConnectSrcTokens(headersContent);
  if (error || !tokens) {
    return [error ?? "csp: invalid Content-Security-Policy"];
  }

  const isNone = tokens.length === 0 || tokens.includes("'none'");
  const hasSelf = !isNone && tokens.includes("'self'");
  const violations: string[] = [];

  for (const { id, url } of catalogUrls) {
    if (url.startsWith("/packs/extensions/")) {
      if (!hasSelf) {
        violations.push(
          `csp: extension "${id}" relative url "${url}" requires 'self' in connect-src`,
        );
      }
      continue;
    }

    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      violations.push(
        `csp: extension "${id}" url "${url}" is not a valid https:// or /packs/extensions/ URL for connect-src`,
      );
      continue;
    }

    if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
      violations.push(
        `csp: extension "${id}" url "${url}" must use https:// without credentials to satisfy connect-src`,
      );
      continue;
    }

    if (
      isNone ||
      !tokens.some((token) => matchesHttpsConnectSrcToken(parsed, token))
    ) {
      violations.push(
        `csp: extension "${id}" url "${url}" is not allowed by Content-Security-Policy connect-src`,
      );
    }
  }

  return violations;
}

function bufferToArrayBufferView(raw: Buffer): Uint8Array<ArrayBuffer> {
  if (raw.buffer instanceof ArrayBuffer) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  const copy = new Uint8Array(new ArrayBuffer(raw.byteLength));
  copy.set(raw);
  return copy;
}

export function auditPublicOpenTar(
  tarBytes: Uint8Array<ArrayBuffer>,
  expectedPackId: string,
): string[] {
  const violations: string[] = [];

  if (!PUBLIC_OPEN_EXTENSION_IDS.has(expectedPackId)) {
    violations.push(
      `tar: packId "${expectedPackId}" is not in PUBLIC_OPEN_EXTENSION_IDS`,
    );
  }

  let entries: Map<string, Uint8Array<ArrayBuffer>>;
  try {
    entries = unpackTarEntries(tarBytes);
  } catch (error) {
    return [
      ...violations,
      `tar: failed to unpack (${error instanceof Error ? error.message : String(error)})`,
    ];
  }

  const decoder = new TextDecoder();
  const manifestBytes = entries.get("manifest.json");
  const creditsBytes = entries.get("CREDITS-AUDIO.json");

  if (!manifestBytes) {
    violations.push("tar: missing required manifest.json");
  }
  if (!creditsBytes) {
    violations.push("tar: missing required CREDITS-AUDIO.json");
  }

  const tarOpusEntries = new Map<string, Uint8Array<ArrayBuffer>>();
  for (const [key, data] of entries) {
    if (key === "manifest.json" || key === "CREDITS-AUDIO.json") continue;
    if (key.endsWith(".opus")) {
      tarOpusEntries.set(key, data);
      if (!isValidOggOpusPayload(data)) {
        violations.push(
          `tar: entry "${key}" is not a valid Ogg/Opus payload (failed OggS/OpusHead/OpusTags/audio validation)`,
        );
      }
    } else {
      violations.push(`tar: unexpected non-.opus entry "${key}"`);
    }
  }

  const manifestTrackSha = new Map<string, string>();
  if (manifestBytes) {
    try {
      const parsed = safeJsonParse(
        decoder.decode(manifestBytes),
      ) as Partial<AudioPackManifest>;
      if (!isRecord(parsed)) {
        violations.push("tar: manifest.json must be a plain object");
      } else {
        if (parsed.packId !== expectedPackId) {
          violations.push(
            `tar: manifest.json packId "${String(parsed.packId)}" does not match expected "${expectedPackId}"`,
          );
        }
        if (!isRecord(parsed.tracks)) {
          violations.push("tar: manifest.json tracks must be a plain object");
        } else {
          for (const [trackKey, trackVal] of Object.entries(parsed.tracks)) {
            if (!isRecord(trackVal)) {
              violations.push(
                `tar: manifest.json tracks["${trackKey}"] must be an object`,
              );
              manifestTrackSha.set(trackKey, "");
              continue;
            }
            if (
              typeof trackVal.path !== "string" ||
              trackVal.path !== trackKey
            ) {
              violations.push(
                `tar: manifest.json tracks["${trackKey}"].path ("${String(trackVal.path)}") must match track key "${trackKey}"`,
              );
            }
            if (
              typeof trackVal.path === "string" &&
              !tarOpusEntries.has(trackVal.path)
            ) {
              violations.push(
                `tar: manifest.json tracks["${trackKey}"].path ("${trackVal.path}") is absent from TAR archive`,
              );
            }
            if (typeof trackVal.sha256 !== "string") {
              violations.push(
                `tar: manifest.json tracks["${trackKey}"] missing sha256`,
              );
              manifestTrackSha.set(trackKey, "");
            } else {
              manifestTrackSha.set(trackKey, trackVal.sha256);
            }
          }
        }
      }
    } catch (error) {
      violations.push(
        `tar: invalid manifest.json (${error instanceof Error ? error.message : String(error)})`,
      );
    }
  }

  const creditShaByKey = new Map<string, string>();
  if (creditsBytes) {
    try {
      const parsed = safeJsonParse(
        decoder.decode(creditsBytes),
      ) as Partial<CreditsAudioFile>;
      for (const err of validateCreditsAudio(parsed)) {
        violations.push(`tar: CREDITS-AUDIO.json: ${err}`);
      }
      if (isRecord(parsed)) {
        if (parsed.profile !== "public-open") {
          violations.push(
            `tar: CREDITS-AUDIO.json profile must be "public-open", got "${String(parsed.profile)}"`,
          );
        }
        if (parsed.packId !== expectedPackId) {
          violations.push(
            `tar: CREDITS-AUDIO.json packId "${String(parsed.packId)}" does not match expected "${expectedPackId}"`,
          );
        }
        if (Array.isArray(parsed.entries)) {
          for (let i = 0; i < parsed.entries.length; i++) {
            const credit = parsed.entries[i] as Partial<AudioClipCredit>;
            if (!isRecord(credit)) continue;
            if (typeof credit.entryKey === "string") {
              creditShaByKey.set(
                credit.entryKey,
                typeof credit.sha256 === "string" ? credit.sha256 : "",
              );
            }
            if (
              credit.source === "voicevox-nemo" ||
              credit.source === "personal-exam-source"
            ) {
              violations.push(
                `tar: CREDITS-AUDIO.json entries[${i}] disallowed source "${credit.source}" in public-open`,
              );
            }
            if (
              typeof credit.license === "string" &&
              !PUBLIC_OPEN_LICENSES.has(credit.license)
            ) {
              violations.push(
                `tar: CREDITS-AUDIO.json entries[${i}] disallowed license "${credit.license}" in public-open`,
              );
            }
          }
        }
      }
    } catch (error) {
      violations.push(
        `tar: invalid CREDITS-AUDIO.json (${error instanceof Error ? error.message : String(error)})`,
      );
    }
  }

  if (manifestBytes) {
    for (const key of tarOpusEntries.keys()) {
      if (!manifestTrackSha.has(key)) {
        violations.push(`tar: .opus entry "${key}" missing from manifest.json`);
      }
    }
    for (const key of manifestTrackSha.keys()) {
      if (!tarOpusEntries.has(key)) {
        violations.push(
          `tar: manifest.json track "${key}" missing from TAR archive`,
        );
      }
    }
  }

  if (creditsBytes) {
    for (const key of tarOpusEntries.keys()) {
      if (!creditShaByKey.has(key)) {
        violations.push(
          `tar: .opus entry "${key}" missing from CREDITS-AUDIO.json`,
        );
      }
    }
    for (const key of creditShaByKey.keys()) {
      if (!tarOpusEntries.has(key)) {
        violations.push(
          `tar: CREDITS-AUDIO.json entry "${key}" missing from TAR archive`,
        );
      }
    }
  }

  for (const [key, data] of tarOpusEntries) {
    const actualSha = createHash("sha256").update(data).digest("hex");
    const expectedManifestSha = manifestTrackSha.get(key);
    if (
      expectedManifestSha !== undefined &&
      expectedManifestSha !== actualSha
    ) {
      violations.push(
        `tar: .opus "${key}" sha256 mismatch vs manifest.json (expected ${expectedManifestSha}, got ${actualSha})`,
      );
    }
    const expectedCreditSha = creditShaByKey.get(key);
    if (expectedCreditSha !== undefined && expectedCreditSha !== actualSha) {
      violations.push(
        `tar: .opus "${key}" sha256 mismatch vs CREDITS-AUDIO.json (expected ${expectedCreditSha}, got ${actualSha})`,
      );
    }
  }

  return violations;
}

function classifyStagingDir(root: string, absDir: string): StagingDirKind {
  const rel = normalizeRelPath(relative(root, absDir)).toLowerCase();
  if (rel === "infra/packs" || rel.endsWith("/packs")) return "infra-packs";
  if (rel === "frontend/public" || rel.endsWith("/public")) {
    return "frontend-public";
  }
  if (rel === "frontend/dist" || rel.endsWith("/dist")) return "frontend-dist";
  if (existsSync(join(absDir, "packs"))) {
    return existsSync(join(absDir, "index.html"))
      ? "frontend-dist"
      : "frontend-public";
  }
  return "infra-packs";
}

function loadAllowed3dAssets(root: string): {
  assets: Set<string>;
  entries: Manifest3dEntry[];
  hasManifest: boolean;
  errors: string[];
} {
  const manifestPath = join(
    root,
    "frontend/public/assets/3d/asset-manifest.json",
  );
  if (!existsSync(manifestPath)) {
    return {
      assets: new Set<string>(),
      entries: [],
      hasManifest: false,
      errors: [],
    };
  }
  try {
    const raw = safeJsonParse(readFileSync(manifestPath, "utf8"));
    if (
      !isRecord(raw) ||
      raw.schemaVersion !== 1 ||
      !Array.isArray(raw.entries)
    ) {
      return {
        assets: new Set<string>(),
        entries: [],
        hasManifest: true,
        errors: [
          "frontend/public/assets/3d/asset-manifest.json: invalid 3D asset manifest format",
        ],
      };
    }
    const assets = new Set<string>(["assets/3d/asset-manifest.json"]);
    const entries: Manifest3dEntry[] = [];
    const seenPaths = new Set<string>();
    const errors: string[] = [];
    let declaredTotalBytes = 0;
    for (let i = 0; i < raw.entries.length; i++) {
      const entry = raw.entries[i];
      if (!isRecord(entry) || typeof entry.path !== "string") {
        errors.push(
          `frontend/public/assets/3d/asset-manifest.json: entries[${i}] missing valid path`,
        );
        continue;
      }
      const rel = normalizeRelPath(entry.path);
      if (!rel || rel.startsWith("/") || rel.split("/").includes("..")) {
        errors.push(
          `frontend/public/assets/3d/asset-manifest.json: entries[${i}].path "${entry.path}" is invalid`,
        );
        continue;
      }
      if (!ALLOWED_3D_ASSET_EXT_RE.test(rel)) {
        errors.push(
          `frontend/public/assets/3d/asset-manifest.json: entries[${i}].path "${entry.path}" has disallowed extension (allowed: .glb, .jpg, .hdr)`,
        );
        continue;
      }
      if (seenPaths.has(rel)) {
        errors.push(
          `frontend/public/assets/3d/asset-manifest.json: duplicate entry path "${rel}"`,
        );
        continue;
      }
      seenPaths.add(rel);
      if (
        typeof entry.bytes !== "number" ||
        !Number.isInteger(entry.bytes) ||
        entry.bytes < 0
      ) {
        errors.push(
          `frontend/public/assets/3d/asset-manifest.json: entries[${i}].bytes must be a non-negative integer`,
        );
        continue;
      }
      if (
        typeof entry.sha256 !== "string" ||
        !SHA256_HEX_RE.test(entry.sha256)
      ) {
        errors.push(
          `frontend/public/assets/3d/asset-manifest.json: entries[${i}].sha256 must be a 64-char lowercase hex sha256 digest`,
        );
        continue;
      }
      declaredTotalBytes += entry.bytes;
      const assetRel = `assets/3d/${rel}`;
      const tier = typeof entry.tier === "string" ? entry.tier : undefined;
      assets.add(assetRel);
      entries.push({
        rel: assetRel,
        bytes: entry.bytes,
        sha256: entry.sha256,
        tier,
      });
    }
    if (
      typeof raw.totalBytes === "number" &&
      raw.totalBytes !== declaredTotalBytes
    ) {
      errors.push(
        `frontend/public/assets/3d/asset-manifest.json: totalBytes (${raw.totalBytes}) does not match sum of entries (${declaredTotalBytes})`,
      );
    }
    if (declaredTotalBytes > MAX_3D_ASSETS_TOTAL_BYTES) {
      errors.push(
        `frontend/public/assets/3d/asset-manifest.json: declared totalBytes (${declaredTotalBytes}) exceeds 12 MB ceiling (${MAX_3D_ASSETS_TOTAL_BYTES})`,
      );
    }
    return { assets, entries, hasManifest: true, errors };
  } catch (error) {
    return {
      assets: new Set<string>(),
      entries: [],
      hasManifest: true,
      errors: [
        `frontend/public/assets/3d/asset-manifest.json: failed to parse (${error instanceof Error ? error.message : String(error)})`,
      ],
    };
  }
}

function loadViteDistInventory(root: string): {
  assets: Set<string>;
  errors: string[];
} {
  const inventoryPath = join(root, "frontend/.vite-dist-inventory.json");
  if (!existsSync(inventoryPath)) {
    return {
      assets: new Set<string>(),
      errors: [
        "frontend/.vite-dist-inventory.json: missing required Vite bundler output inventory",
      ],
    };
  }
  try {
    const raw = safeJsonParse(readFileSync(inventoryPath, "utf8"));
    if (
      !isRecord(raw) ||
      !Array.isArray(raw.assets) ||
      !raw.assets.every((item) => typeof item === "string")
    ) {
      return {
        assets: new Set<string>(),
        errors: [
          "frontend/.vite-dist-inventory.json: invalid inventory format (expected { assets: string[] })",
        ],
      };
    }
    return {
      assets: new Set(raw.assets.map((item) => normalizeRelPath(item))),
      errors: [],
    };
  } catch (error) {
    return {
      assets: new Set<string>(),
      errors: [
        `frontend/.vite-dist-inventory.json: failed to parse (${error instanceof Error ? error.message : String(error)})`,
      ],
    };
  }
}

function parseWorkboxRuntimesFromSw(absDir: string): Set<string> {
  const runtimes = new Set<string>();
  const swPath = join(absDir, "sw.js");
  if (!existsSync(swPath)) return runtimes;
  const sw = readFileSync(swPath, "utf8");
  const defineMatch = /define\(\s*\[([^\]]+)\]/.exec(sw);
  if (defineMatch?.[1]) {
    for (const dep of defineMatch[1].matchAll(/["']([^"']+)["']/g)) {
      const rawDep = dep[1];
      if (!rawDep) continue;
      const normalized = rawDep.replace(/^\.\//, "").replace(/^\//, "");
      const withExt = normalized.endsWith(".js")
        ? normalized
        : `${normalized}.js`;
      if (ALLOWED_DIST_WORKBOX_RE.test(withExt)) {
        runtimes.add(withExt);
      }
    }
  }
  return runtimes;
}

function isAllowedPackRelPath(
  packRel: string,
  allowExtensionPayloads: boolean,
): {
  allowed: boolean;
  reason?: string;
} {
  if (packRel === "index.json" || packRel === EXTENSIONS_INDEX_FILE) {
    return { allowed: true };
  }
  const versionMatch = PACK_VERSION_FILE_RE.exec(packRel);
  if (versionMatch) {
    const fileName = versionMatch[3] ?? "";
    if (ALLOWED_PACK_FILES.has(fileName)) {
      return { allowed: true };
    }
    return { allowed: false, reason: "unexpected file in pack dir" };
  }
  const extMatch = EXTENSION_FILE_RE.exec(packRel);
  if (extMatch) {
    if (!allowExtensionPayloads) {
      return {
        allowed: false,
        reason: "extension payload disallowed (--no-extension-payloads)",
      };
    }
    const baseName = extMatch[1] ?? "";
    const packId = baseName.replace(/-\d+\.\d+\.\d+$/, "");
    if (PUBLIC_OPEN_EXTENSION_IDS.has(packId)) {
      return { allowed: true };
    }
    return {
      allowed: false,
      reason: `extension pack "${packId}" is not in PUBLIC_OPEN_EXTENSION_IDS`,
    };
  }
  return { allowed: false, reason: "path not in public-open packs allowlist" };
}

function isAllowedStagingRelPath(
  kind: StagingDirKind,
  rel: string,
  allowExtensionPayloads: boolean,
  viteInventoryAssets: ReadonlySet<string>,
  workboxRuntimes: ReadonlySet<string>,
  allowed3dAssets: ReadonlySet<string>,
): { allowed: boolean; reason?: string } {
  if (kind === "infra-packs") {
    return isAllowedPackRelPath(rel, allowExtensionPayloads);
  }
  if (rel.startsWith("packs/")) {
    return isAllowedPackRelPath(
      rel.slice("packs/".length),
      allowExtensionPayloads,
    );
  }
  if (kind === "frontend-public") {
    if (
      PUBLIC_STATIC_EXACT.has(rel) ||
      ALLOWED_FONT_RE.test(rel) ||
      allowed3dAssets.has(rel)
    ) {
      return { allowed: true };
    }
    return {
      allowed: false,
      reason: "stray file outside frontend/public allowlist",
    };
  }
  if (DIST_STATIC_EXACT.has(rel) || allowed3dAssets.has(rel)) {
    return { allowed: true };
  }
  if (ALLOWED_DIST_WORKBOX_RE.test(rel) && workboxRuntimes.has(rel)) {
    return { allowed: true };
  }
  if (ALLOWED_DIST_ASSET_RE.test(rel) && viteInventoryAssets.has(rel)) {
    return { allowed: true };
  }
  return {
    allowed: false,
    reason:
      "stray or unreferenced file outside frontend/dist bundler inventory",
  };
}

function loadExperimentalN3SampleIds(
  root: string,
  filename: string,
): Set<string> | null {
  const sampleFile = join(root, "infra/content/n3-sample", filename);
  if (!existsSync(sampleFile)) return null;
  try {
    const rows = JSON.parse(readFileSync(sampleFile, "utf8")) as Array<{
      id?: unknown;
    }>;
    if (!Array.isArray(rows)) return null;
    const ids = new Set<string>();
    for (const row of rows) {
      if (typeof row?.id === "string") ids.add(row.id);
    }
    return ids;
  } catch {
    return null;
  }
}

function auditExtensionsIndexFile(
  indexPath: string,
  displayPrefix: string,
): { violations: string[]; catalogById: Map<string, CatalogExtensionEntry> } {
  const violations: string[] = [];
  const catalogById = new Map<string, CatalogExtensionEntry>();
  try {
    const raw = safeJsonParse(readFileSync(indexPath, "utf8"));
    const checked = validateExtensionsIndex(raw);
    if (!checked.ok) {
      violations.push(
        `${displayPrefix}/${EXTENSIONS_INDEX_FILE}: ${checked.error.code} (${checked.error.detail})`,
      );
    }
    if (isRecord(raw) && Array.isArray(raw.packs)) {
      for (let i = 0; i < raw.packs.length; i++) {
        const pack = raw.packs[i];
        if (!isRecord(pack)) continue;
        const prefix = `${displayPrefix}/${EXTENSIONS_INDEX_FILE}: packs[${i}]`;
        const { id, access, license, url, version, sha256, sizeBytes, format } =
          pack;
        if (typeof id !== "string" || !PUBLIC_OPEN_EXTENSION_IDS.has(id)) {
          violations.push(
            `${prefix}.id "${String(id)}" is not allowed in public-open`,
          );
        }
        if (
          (typeof id === "string" && DISALLOWED_STAGING_NAME_RE.test(id)) ||
          (typeof url === "string" && DISALLOWED_STAGING_NAME_RE.test(url))
        ) {
          violations.push(
            `${prefix} references disallowed exam/nemo/voicevox extension`,
          );
        }
        if (access !== "public") {
          violations.push(
            `${prefix}.access "${String(access)}" must be "public"`,
          );
        }
        if (typeof license !== "string" || !PUBLIC_OPEN_LICENSES.has(license)) {
          violations.push(
            `${prefix}.license "${String(license)}" is not in PUBLIC_OPEN_LICENSES`,
          );
        }
        if (
          typeof id === "string" &&
          typeof version === "string" &&
          typeof url === "string" &&
          typeof sha256 === "string" &&
          typeof sizeBytes === "number" &&
          typeof format === "string"
        ) {
          catalogById.set(id, { id, version, url, sha256, sizeBytes, format });
        }
      }
    }
  } catch (error) {
    violations.push(
      `${displayPrefix}/${EXTENSIONS_INDEX_FILE}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return { violations, catalogById };
}

export function auditPublicOpenStagingDir(
  root: string,
  stagingDir: string,
  options?: {
    allowExperimentalSample?: boolean;
    allowExtensionPayloads?: boolean;
    assetTier?: "desktop" | "mobile";
  },
): string[] {
  const absDir = isAbsolute(stagingDir) ? stagingDir : join(root, stagingDir);
  if (!existsSync(absDir)) {
    return [`${stagingDir}: staging directory does not exist`];
  }
  const rootStat = lstatSync(absDir);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    return [
      `${stagingDir}: staging root must be a real directory (symlinks and non-directories are not allowed in public-open)`,
    ];
  }

  const kind = classifyStagingDir(root, absDir);
  const allowExtensionPayloads = options?.allowExtensionPayloads !== false;
  const effectiveAssetTier =
    options?.assetTier ??
    (process.env.VITE_ASSET_TIER === "mobile" ? "mobile" : "desktop");
  const isMobileDist =
    kind === "frontend-dist" && effectiveAssetTier === "mobile";
  const violations: string[] = [];
  let viteInventoryAssets = new Set<string>();
  let workboxRuntimes = new Set<string>();
  let allowed3dAssets = new Set<string>();
  let declared3dEntries: Manifest3dEntry[] = [];
  let has3dManifest = false;
  if (kind === "frontend-public" || kind === "frontend-dist") {
    const assets3d = loadAllowed3dAssets(root);
    declared3dEntries = isMobileDist
      ? assets3d.entries.filter((entry) => entry.tier !== "desktop-only")
      : assets3d.entries;
    allowed3dAssets = isMobileDist
      ? new Set([
          "assets/3d/asset-manifest.json",
          ...declared3dEntries.map((entry) => entry.rel),
        ])
      : assets3d.assets;
    has3dManifest = assets3d.hasManifest;
    violations.push(...assets3d.errors);
  }
  if (kind === "frontend-dist") {
    const inventory = loadViteDistInventory(root);
    viteInventoryAssets = inventory.assets;
    violations.push(...inventory.errors);
    workboxRuntimes = parseWorkboxRuntimesFromSw(absDir);
  }
  const tarFiles: Array<{ rel: string; fullPath: string }> = [];
  const stagedExtensions: Array<{
    rel: string;
    packRel: string;
    fullPath: string;
  }> = [];

  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name);
      const rel = normalizeRelPath(relative(absDir, fullPath));
      if (entry.isDirectory()) {
        if (entry.name.toLowerCase() === "exams") {
          violations.push(
            `${stagingDir}/${rel}: exams directory not allowed in public-open`,
          );
          continue;
        }
        walk(fullPath);
      } else if (entry.isFile()) {
        if (PDF_RE.test(rel)) {
          violations.push(
            `${stagingDir}/${rel}: PDF file not allowed in public-open`,
          );
        }
        if (DISALLOWED_STAGING_NAME_RE.test(rel)) {
          violations.push(
            `${stagingDir}/${rel}: disallowed exam/nemo/voicevox artifact`,
          );
        }
        const check = isAllowedStagingRelPath(
          kind,
          rel,
          allowExtensionPayloads,
          viteInventoryAssets,
          workboxRuntimes,
          allowed3dAssets,
        );
        if (!check.allowed) {
          violations.push(`${stagingDir}/${rel}: ${check.reason}`);
        }
        if (rel.toLowerCase().endsWith(".tar")) {
          tarFiles.push({ rel, fullPath });
        }
        const packRel =
          kind === "infra-packs"
            ? rel
            : rel.startsWith("packs/")
              ? rel.slice("packs/".length)
              : null;
        if (packRel?.startsWith("extensions/")) {
          stagedExtensions.push({ rel, packRel, fullPath });
        }
      } else {
        violations.push(
          `${stagingDir}/${rel}: symlinks and non-regular filesystem entries are not allowed in public-open`,
        );
      }
    }
  };
  walk(absDir);

  if (
    (kind === "frontend-public" || kind === "frontend-dist") &&
    has3dManifest
  ) {
    const stagedManifestPath = join(absDir, "assets/3d/asset-manifest.json");
    if (!existsSync(stagedManifestPath)) {
      violations.push(
        `${stagingDir}/assets/3d/asset-manifest.json: missing 3D asset manifest`,
      );
    } else {
      const manifestStat = lstatSync(stagedManifestPath);
      if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) {
        violations.push(
          `${stagingDir}/assets/3d/asset-manifest.json: must be a regular file`,
        );
      } else if (kind === "frontend-dist") {
        const publicManifestPath = join(
          root,
          "frontend/public/assets/3d/asset-manifest.json",
        );
        if (existsSync(publicManifestPath)) {
          const stagedManifestBytes = readFileSync(stagedManifestPath);
          const publicManifestBytes = readFileSync(publicManifestPath);
          if (Buffer.compare(stagedManifestBytes, publicManifestBytes) !== 0) {
            violations.push(
              `${stagingDir}/assets/3d/asset-manifest.json: differs from frontend/public/assets/3d/asset-manifest.json`,
            );
          }
        }
      }
    }

    let measured3dBytes = 0;
    for (const entry of declared3dEntries) {
      const targetPath = join(absDir, entry.rel);
      if (!existsSync(targetPath)) {
        violations.push(
          `${stagingDir}/${entry.rel}: missing declared 3D asset`,
        );
        continue;
      }
      const fileStat = lstatSync(targetPath);
      if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
        violations.push(
          `${stagingDir}/${entry.rel}: declared 3D asset must be a regular file`,
        );
        continue;
      }
      measured3dBytes += fileStat.size;
      if (fileStat.size > MAX_3D_ASSETS_TOTAL_BYTES) {
        violations.push(
          `${stagingDir}/${entry.rel}: file size (${fileStat.size} bytes) exceeds 12 MB ceiling (${MAX_3D_ASSETS_TOTAL_BYTES} bytes)`,
        );
        continue;
      }
      const raw = readFileSync(targetPath);
      if (raw.byteLength !== entry.bytes) {
        violations.push(
          `${stagingDir}/${entry.rel}: size mismatch (expected ${entry.bytes} bytes, got ${raw.byteLength})`,
        );
      }
      const actualSha = createHash("sha256").update(raw).digest("hex");
      if (actualSha !== entry.sha256) {
        violations.push(
          `${stagingDir}/${entry.rel}: sha256 mismatch (expected ${entry.sha256}, got ${actualSha})`,
        );
      }
    }
    if (measured3dBytes > MAX_3D_ASSETS_TOTAL_BYTES) {
      violations.push(
        `${stagingDir}/assets/3d: total size (${measured3dBytes} bytes) exceeds 12 MB ceiling (${MAX_3D_ASSETS_TOTAL_BYTES} bytes)`,
      );
    }
  }

  for (const { rel, fullPath } of tarFiles) {
    const fileSize = statSync(fullPath).size;
    if (fileSize > MAX_EXTENSION_BYTES) {
      violations.push(
        `${stagingDir}/${rel}: file size (${fileSize} bytes) exceeds MAX_EXTENSION_BYTES (${MAX_EXTENSION_BYTES} bytes)`,
      );
      continue;
    }
    const raw = readFileSync(fullPath);
    const bytes = bufferToArrayBufferView(raw);
    const expectedPackId = extractPackIdFromFilename(basename(rel));
    const tarErrors =
      expectedPackId === "tokenizer-wasm"
        ? validateLinderaBundleTar(bytes)
        : auditPublicOpenTar(bytes, expectedPackId);
    for (const err of tarErrors) {
      violations.push(`${stagingDir}/${rel}: ${err}`);
    }
  }

  const packsRoot = kind === "infra-packs" ? absDir : join(absDir, "packs");
  const packsDisplay =
    kind === "infra-packs" ? stagingDir : `${stagingDir}/packs`;
  const indexPath = join(packsRoot, "index.json");

  if (!existsSync(indexPath)) {
    violations.push(`${packsDisplay}/index.json: missing required index.json`);
    return violations;
  }

  const activeByLevel = new Map<string, string>();
  try {
    const index = safeJsonParse(readFileSync(indexPath, "utf8"));
    if (!isRecord(index)) {
      violations.push(`${packsDisplay}/index.json: must be a plain object`);
    } else {
      if (index.profile !== "public-open") {
        violations.push(
          `${packsDisplay}/index.json: profile must be "public-open", got "${String(index.profile)}"`,
        );
      }
      if (index.hasExams === true) {
        violations.push(
          `${packsDisplay}/index.json: hasExams must not be true in public-open`,
        );
      }
      if (!Array.isArray(index.levels) || index.levels.length === 0) {
        violations.push(
          `${packsDisplay}/index.json: levels must be a non-empty array`,
        );
      } else {
        for (let i = 0; i < index.levels.length; i++) {
          const entry = index.levels[i];
          if (!isRecord(entry)) {
            violations.push(
              `${packsDisplay}/index.json: levels[${i}] must be an object`,
            );
            continue;
          }
          const level = entry.level;
          const version = entry.version;
          const path = entry.path;
          if (level !== "n4" && level !== "n3") {
            violations.push(
              `${packsDisplay}/index.json: levels[${i}].level "${String(level)}" invalid`,
            );
            continue;
          }
          if (!isVersion(version)) {
            violations.push(
              `${packsDisplay}/index.json: levels[${i}].version "${String(version)}" invalid`,
            );
            continue;
          }
          if (path !== `${level}/${version}`) {
            violations.push(
              `${packsDisplay}/index.json: levels[${i}].path "${String(path)}" must equal "${level}/${version}"`,
            );
          }
          if (entry.profile !== "public-open") {
            violations.push(
              `${packsDisplay}/index.json: levels[${i}].profile must be "public-open"`,
            );
          }
          if (entry.hasExams === true) {
            violations.push(
              `${packsDisplay}/index.json: levels[${i}].hasExams must not be true in public-open`,
            );
          }
          activeByLevel.set(level, version);

          const packDir = join(packsRoot, level, version);
          const manifestPath = join(packDir, "manifest.json");
          if (!existsSync(manifestPath)) {
            violations.push(
              `${packsDisplay}/${level}/${version}/manifest.json: missing manifest.json`,
            );
          } else {
            try {
              const manifest = safeJsonParse(
                readFileSync(manifestPath, "utf8"),
              ) as Partial<PackManifest>;
              if (manifest.profile !== "public-open") {
                violations.push(
                  `${packsDisplay}/${level}/${version}/manifest.json: profile must be "public-open", got "${String(manifest.profile)}"`,
                );
              }
              if (manifest.level !== level || manifest.version !== version) {
                violations.push(
                  `${packsDisplay}/${level}/${version}/manifest.json: level/version mismatch`,
                );
              }
            } catch (error) {
              violations.push(
                `${packsDisplay}/${level}/${version}/manifest.json: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          }

          for (const err of verifyPack(packDir, { level, version })) {
            violations.push(`${packsDisplay}/${level}/${version}: ${err}`);
          }

          const expectedPrefix = level === "n4" ? "open-n4-" : "open-n3-";
          for (const filename of PACK_TABLE_FILENAMES) {
            const tablePath = join(packDir, filename);
            if (!existsSync(tablePath)) {
              violations.push(
                `${packsDisplay}/${level}/${version}/${filename}: missing table file`,
              );
              continue;
            }
            const experimentalIds =
              level === "n3" && options?.allowExperimentalSample
                ? loadExperimentalN3SampleIds(root, filename)
                : null;
            try {
              const rows = JSON.parse(
                readFileSync(tablePath, "utf8"),
              ) as Array<{
                id?: unknown;
              }>;
              if (!Array.isArray(rows)) {
                violations.push(
                  `${packsDisplay}/${level}/${version}/${filename}: must be a JSON array`,
                );
                continue;
              }
              for (const row of rows) {
                const id = row?.id;
                const validOpen =
                  typeof id === "string" && id.startsWith(expectedPrefix);
                const validExperimental =
                  typeof id === "string" &&
                  experimentalIds !== null &&
                  experimentalIds.has(id);
                if (!validOpen && !validExperimental) {
                  violations.push(
                    `${packsDisplay}/${level}/${version}/${filename}: id "${String(id)}" is not an allowed public-open ID`,
                  );
                }
              }
            } catch (error) {
              violations.push(
                `${packsDisplay}/${level}/${version}/${filename}: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          }
        }
      }
    }
  } catch (error) {
    violations.push(
      `${packsDisplay}/index.json: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  for (const level of LEVELS) {
    const levelDir = join(packsRoot, level);
    if (!existsSync(levelDir)) continue;
    const activeVersion = activeByLevel.get(level);
    for (const entry of readdirSync(levelDir, { withFileTypes: true })) {
      if (
        entry.isDirectory() &&
        entry.name.toLowerCase() !== "exams" &&
        entry.name !== activeVersion
      ) {
        violations.push(
          `${packsDisplay}/${level}/${entry.name}: stray version directory not listed in index.json`,
        );
      }
    }
  }

  const extIndexPath = join(packsRoot, EXTENSIONS_INDEX_FILE);
  let catalogById = new Map<string, CatalogExtensionEntry>();
  if (existsSync(extIndexPath)) {
    const extAudit = auditExtensionsIndexFile(extIndexPath, packsDisplay);
    violations.push(...extAudit.violations);
    catalogById = extAudit.catalogById;
    const headersPath =
      kind === "infra-packs"
        ? join(root, "frontend/public/_headers")
        : join(absDir, "_headers");
    if (catalogById.size > 0) {
      if (!existsSync(headersPath)) {
        violations.push(
          `${packsDisplay}/${EXTENSIONS_INDEX_FILE}: missing _headers file at "${normalizeRelPath(relative(root, headersPath))}" required for CSP connect-src verification`,
        );
      } else {
        const headersContent = readFileSync(headersPath, "utf8");
        const cspViolations = auditExtensionUrlsAgainstCsp(
          [...catalogById.values()].map(({ id, url }) => ({ id, url })),
          headersContent,
        );
        for (const err of cspViolations) {
          violations.push(`${packsDisplay}/${EXTENSIONS_INDEX_FILE}: ${err}`);
        }
      }
    }
  } else if (stagedExtensions.length > 0 && allowExtensionPayloads) {
    violations.push(
      `${packsDisplay}/${EXTENSIONS_INDEX_FILE}: required when staged extension payloads exist`,
    );
  }

  if (catalogById.size > 0) {
    for (const entry of catalogById.values()) {
      if (!entry.url.startsWith("/packs/")) continue;
      const expectedExt = FORMAT_TO_EXT[entry.format];
      const expectedUrl = `/packs/extensions/${entry.id}-${entry.version}${expectedExt ?? ""}`;
      if (!expectedExt || entry.url !== expectedUrl) {
        violations.push(
          `${packsDisplay}/${EXTENSIONS_INDEX_FILE}: same-origin catalog entry "${entry.id}" url "${entry.url}" must equal "${expectedUrl}"`,
        );
        continue;
      }
      const relInsidePacks = entry.url.slice("/packs/".length);
      const targetPath = join(packsRoot, relInsidePacks);
      if (!existsSync(targetPath)) {
        violations.push(
          `${packsDisplay}/${EXTENSIONS_INDEX_FILE}: same-origin catalog entry "${entry.id}" missing staged file at "${entry.url}"`,
        );
        continue;
      }
      const targetSize = statSync(targetPath).size;
      if (targetSize > MAX_EXTENSION_BYTES) {
        violations.push(
          `${packsDisplay}/${relInsidePacks}: file size (${targetSize} bytes) exceeds MAX_EXTENSION_BYTES (${MAX_EXTENSION_BYTES} bytes)`,
        );
        continue;
      }
      const raw = readFileSync(targetPath);
      if (raw.byteLength !== entry.sizeBytes) {
        violations.push(
          `${packsDisplay}/${relInsidePacks}: sizeBytes mismatch (expected ${entry.sizeBytes}, got ${raw.byteLength})`,
        );
      }
      const actualSha = createHash("sha256").update(raw).digest("hex");
      if (actualSha !== entry.sha256) {
        violations.push(
          `${packsDisplay}/${relInsidePacks}: sha256 mismatch vs ${EXTENSIONS_INDEX_FILE} (expected ${entry.sha256}, got ${actualSha})`,
        );
      }
    }
  }

  if (stagedExtensions.length > 0 && allowExtensionPayloads) {
    const seenCatalogIds = new Set<string>();
    for (const { rel, fullPath } of stagedExtensions) {
      const fileName = basename(rel);
      const packId = extractPackIdFromFilename(fileName);
      const catalogEntry = catalogById.get(packId);
      if (!catalogEntry) {
        violations.push(
          `${stagingDir}/${rel}: staged extension payload "${packId}" has no matching entry in ${EXTENSIONS_INDEX_FILE}`,
        );
        continue;
      }
      if (seenCatalogIds.has(packId)) {
        violations.push(
          `${stagingDir}/${rel}: duplicate staged extension payload for "${packId}"`,
        );
        continue;
      }
      seenCatalogIds.add(packId);

      const expectedExt = FORMAT_TO_EXT[catalogEntry.format];
      if (!expectedExt || !fileName.endsWith(expectedExt)) {
        violations.push(
          `${stagingDir}/${rel}: extension filename does not match catalog format "${catalogEntry.format}" (expected *${expectedExt ?? "?"})`,
        );
      }
      const fileSize = statSync(fullPath).size;
      if (fileSize > MAX_EXTENSION_BYTES) {
        violations.push(
          `${stagingDir}/${rel}: file size (${fileSize} bytes) exceeds MAX_EXTENSION_BYTES (${MAX_EXTENSION_BYTES} bytes)`,
        );
        continue;
      }
      const raw = readFileSync(fullPath);
      if (raw.byteLength !== catalogEntry.sizeBytes) {
        violations.push(
          `${stagingDir}/${rel}: sizeBytes mismatch (expected ${catalogEntry.sizeBytes}, got ${raw.byteLength})`,
        );
      }
      const actualSha = createHash("sha256").update(raw).digest("hex");
      if (actualSha !== catalogEntry.sha256) {
        violations.push(
          `${stagingDir}/${rel}: sha256 mismatch vs ${EXTENSIONS_INDEX_FILE} (expected ${catalogEntry.sha256}, got ${actualSha})`,
        );
      }
    }
  }

  return violations;
}

function listTrackedFilesFromGit(root: string): string[] {
  const out = execFileSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return out.split("\0").filter((p) => p.length > 0);
}

function auditCrossStageParity(
  root: string,
  stagingDirs: readonly string[],
): string[] {
  const normalized = new Set(stagingDirs.map((dir) => normalizeRelPath(dir)));
  if (!normalized.has("infra/packs")) return [];

  const targets = ["frontend/public", "frontend/dist"].filter((dir) =>
    normalized.has(dir),
  );
  if (targets.length === 0) return [];

  const sourceIndexPath = join(root, "infra/packs/index.json");
  if (!existsSync(sourceIndexPath)) return [];

  let sourceIndexRaw: unknown;
  try {
    sourceIndexRaw = safeJsonParse(readFileSync(sourceIndexPath, "utf8"));
  } catch {
    return [];
  }
  if (!isRecord(sourceIndexRaw) || !Array.isArray(sourceIndexRaw.levels)) {
    return [];
  }

  const violations: string[] = [];
  const canonicalSourceIndex = JSON.stringify(sourceIndexRaw);

  for (const target of targets) {
    const targetPacksRoot = join(root, target, "packs");
    const targetIndexPath = join(targetPacksRoot, "index.json");
    if (!existsSync(targetIndexPath)) continue;

    try {
      const sourceIndexBytes = readFileSync(sourceIndexPath);
      const targetIndexBytes = readFileSync(targetIndexPath);
      if (Buffer.compare(sourceIndexBytes, targetIndexBytes) !== 0) {
        violations.push(
          `cross-stage parity: ${target}/packs/index.json bytes differ from infra/packs/index.json`,
        );
      }
      const targetIndexRaw = safeJsonParse(targetIndexBytes.toString("utf8"));
      if (JSON.stringify(targetIndexRaw) !== canonicalSourceIndex) {
        violations.push(
          `cross-stage parity: ${target}/packs/index.json differs from infra/packs/index.json`,
        );
      }
    } catch (error) {
      violations.push(
        `cross-stage parity: failed to read ${target}/packs/index.json (${error instanceof Error ? error.message : String(error)})`,
      );
      continue;
    }

    for (const entry of sourceIndexRaw.levels) {
      if (!isRecord(entry)) continue;
      const level = entry.level;
      const version = entry.version;
      if ((level !== "n4" && level !== "n3") || !isVersion(version)) continue;

      const sourceManifestPath = join(
        root,
        "infra/packs",
        level,
        version,
        "manifest.json",
      );
      const targetManifestPath = join(
        targetPacksRoot,
        level,
        version,
        "manifest.json",
      );
      if (!existsSync(sourceManifestPath) || !existsSync(targetManifestPath)) {
        continue;
      }

      try {
        const sourceManifestBytes = readFileSync(sourceManifestPath);
        const targetManifestBytes = readFileSync(targetManifestPath);
        if (Buffer.compare(sourceManifestBytes, targetManifestBytes) !== 0) {
          violations.push(
            `cross-stage parity: ${target}/packs/${level}/${version}/manifest.json bytes differ from infra/packs/${level}/${version}/manifest.json`,
          );
        }
        const sourceManifest = safeJsonParse(
          sourceManifestBytes.toString("utf8"),
        ) as Partial<PackManifest>;
        const targetManifest = safeJsonParse(
          targetManifestBytes.toString("utf8"),
        ) as Partial<PackManifest>;

        if (
          targetManifest.profile !== sourceManifest.profile ||
          targetManifest.level !== sourceManifest.level ||
          targetManifest.version !== sourceManifest.version
        ) {
          violations.push(
            `cross-stage parity: ${target}/packs/${level}/${version}/manifest.json metadata differs from infra/packs/${level}/${version}/manifest.json`,
          );
        }

        const sourceSha: Record<string, unknown> | null = isRecord(
          sourceManifest.sha256,
        )
          ? sourceManifest.sha256
          : null;
        const targetSha: Record<string, unknown> | null = isRecord(
          targetManifest.sha256,
        )
          ? targetManifest.sha256
          : null;
        if (!sourceSha || !targetSha) {
          violations.push(
            `cross-stage parity: ${target}/packs/${level}/${version}/manifest.json missing sha256 table map`,
          );
          continue;
        }
        const allShaKeys = new Set([
          ...PACK_TABLES,
          ...Object.keys(sourceSha),
          ...Object.keys(targetSha),
        ]);
        for (const table of allShaKeys) {
          if (targetSha[table] !== sourceSha[table]) {
            violations.push(
              `cross-stage parity: ${target}/packs/${level}/${version}/manifest.json sha256.${table} differs from infra/packs/${level}/${version}/manifest.json`,
            );
          }
        }
      } catch (error) {
        violations.push(
          `cross-stage parity: failed to read ${target}/packs/${level}/${version}/manifest.json (${error instanceof Error ? error.message : String(error)})`,
        );
      }
    }
  }

  return violations;
}

export function verifyPublicOpenGate(
  options: PublicOpenGateOptions,
): PublicOpenGateResult {
  const violations: string[] = [];
  let warnings: string[] = [];

  if (options.trackedFiles !== undefined) {
    const ws = auditPublicOpenWorkspaceDetailed(options.trackedFiles, {
      strictWorkspace: options.strictWorkspace,
    });
    violations.push(...ws.violations);
    warnings = ws.warnings;
  } else {
    try {
      const tracked = listTrackedFilesFromGit(options.root);
      const ws = auditPublicOpenWorkspaceDetailed(tracked, {
        strictWorkspace: options.strictWorkspace,
      });
      violations.push(...ws.violations);
      warnings = ws.warnings;
    } catch (error) {
      violations.push(
        `workspace: failed to list tracked files via git ls-files (${error instanceof Error ? error.message : String(error)})`,
      );
    }
  }

  for (const ref of options.checkHistoryRefs ?? []) {
    violations.push(...auditPublicOpenGitHistory(options.root, ref));
  }

  const stagingDirs = options.stagingDirs ?? [...CANONICAL_STAGING_DIRS];

  for (const dir of stagingDirs) {
    violations.push(
      ...auditPublicOpenStagingDir(options.root, dir, {
        allowExperimentalSample: options.allowExperimentalSample,
        allowExtensionPayloads: options.allowExtensionPayloads,
        assetTier: options.assetTier,
      }),
    );
  }

  violations.push(...auditCrossStageParity(options.root, stagingDirs));

  return {
    ok: violations.length === 0,
    violations,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

export function runPublicOpenGateCli(
  argv: string[],
  root: string,
  _env: NodeJS.ProcessEnv = process.env,
): number {
  const dirs: string[] = [];
  const checkHistoryRefs: string[] = [];
  let allowExperimentalSample = false;
  let allowExtensionPayloads = true;
  let allowTrackedPersonalN4 = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") {
      continue;
    }
    if (arg === "--dir") {
      const next = argv[++i];
      if (!next) {
        console.error("Missing value for --dir");
        return 1;
      }
      dirs.push(next);
    } else if (arg?.startsWith("--dir=")) {
      const val = arg.slice("--dir=".length);
      if (!val) {
        console.error("Missing value for --dir");
        return 1;
      }
      dirs.push(val);
    } else if (arg === "--check-history") {
      const next = argv[++i];
      if (!next) {
        console.error("Missing value for --check-history");
        return 1;
      }
      checkHistoryRefs.push(next);
    } else if (arg?.startsWith("--check-history=")) {
      const val = arg.slice("--check-history=".length);
      if (!val) {
        console.error("Missing value for --check-history");
        return 1;
      }
      checkHistoryRefs.push(val);
    } else if (arg === "--allow-experimental-sample") {
      allowExperimentalSample = true;
    } else if (arg === "--no-extension-payloads") {
      allowExtensionPayloads = false;
    } else if (arg === "--allow-tracked-personal-n4") {
      allowTrackedPersonalN4 = true;
    } else {
      console.error(`Unknown option: ${String(arg)}`);
      return 1;
    }
  }

  const stagingDirs =
    dirs.length > 0
      ? [...new Set([...CANONICAL_STAGING_DIRS, ...dirs])]
      : undefined;

  const result = verifyPublicOpenGate({
    root,
    stagingDirs,
    allowExperimentalSample,
    allowExtensionPayloads,
    strictWorkspace: !allowTrackedPersonalN4,
    checkHistoryRefs:
      checkHistoryRefs.length > 0 ? checkHistoryRefs : undefined,
  });

  if (result.warnings?.length) {
    for (const warning of result.warnings) {
      console.warn(`[WARN] ${warning}`);
    }
  }

  if (!result.ok) {
    for (const violation of result.violations) {
      console.error(`[FAIL] ${violation}`);
    }
    return 1;
  }

  console.log("public-open release gate passed.");
  return 0;
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  process.exitCode = runPublicOpenGateCli(process.argv.slice(2), root);
}
