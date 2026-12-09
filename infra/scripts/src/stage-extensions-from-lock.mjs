import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import {
  basename,
  delimiter,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const CLOUDFLARE_MAX_ASSET_BYTES = 26_214_400;

export const PUBLIC_OPEN_EXTENSION_IDS = new Set([
  "kanjivg-n4",
  "kanjivg-n3",
  "kanjivg-joyo",
  "radicals-edrdg",
  "dict-javi-core",
  "tokenizer-wasm",
  "pitch-n4",
  "pitch-n3",
  "audio-n4-vocab",
  "audio-n3-vocab",
]);

const DEFAULT_REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const DEFAULT_LOCK_REL = "infra/extensions-catalog.lock.json";
const DEFAULT_DEST_REL = "frontend/dist/packs";
const DEFAULT_DIST_HEADERS_REL = "frontend/dist/_headers";
const DEFAULT_PUBLIC_HEADERS_REL = "frontend/public/_headers";

const SAFE_FILENAME_RE = /^[a-z0-9][a-z0-9._-]*\.(json\.gz|json|tar)$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const TAG_RE = /^[A-Za-z0-9._-]+$/;
const NEMO_PATTERN = /(?:^|[^a-z])nemo(?:[^a-z]|$)|voicevox/i;

export const ALLOWED_RELEASE_HOSTS = new Set([
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "github-releases.githubusercontent.com",
]);
export const MAX_REDIRECT_HOPS = 5;
export const DOWNLOAD_TIMEOUT_MS = 60_000;

function isPlainObject(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Computes lowercase hex SHA-256 of bytes.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Normalizes a filesystem path for overlap comparisons (resolving symlinks on existing ancestors).
 * @param {string} targetPath
 * @param {NodeJS.Platform} [platform]
 * @returns {string}
 */
export function normalizeComparablePath(
  targetPath,
  platform = process.platform,
) {
  const abs = resolve(targetPath);
  let normalized = abs;
  try {
    if (existsSync(abs)) {
      normalized = realpathSync(abs);
    } else {
      const missingSegments = [];
      let cursor = abs;
      while (!existsSync(cursor)) {
        const parent = dirname(cursor);
        if (parent === cursor) break;
        missingSegments.unshift(basename(cursor));
        cursor = parent;
      }
      if (existsSync(cursor)) {
        normalized = join(realpathSync(cursor), ...missingSegments);
      }
    }
  } catch {
    normalized = abs;
  }
  return platform === "win32" || platform === "darwin"
    ? normalized.toLowerCase()
    : normalized;
}

function isOutsideRelativePath(rel) {
  return rel === ".." || rel.startsWith(`..${sep}`);
}

/**
 * Fails closed if two paths are equal or one is nested inside the other.
 * @param {string} pathA
 * @param {string} pathB
 * @param {string} labelA
 * @param {string} labelB
 * @param {NodeJS.Platform} [platform]
 */
export function assertDisjointPaths(
  pathA,
  pathB,
  labelA,
  labelB,
  platform = process.platform,
) {
  const normA = normalizeComparablePath(pathA, platform);
  const normB = normalizeComparablePath(pathB, platform);
  const relAB = relative(normA, normB);
  const relBA = relative(normB, normA);

  const bInsideA =
    relAB === "" || (!isOutsideRelativePath(relAB) && !isAbsolute(relAB));
  const aInsideB =
    relBA === "" || (!isOutsideRelativePath(relBA) && !isAbsolute(relBA));

  if (bInsideA || aInsideB) {
    throw new Error(
      `Refusing to stage: ${labelA} (${resolve(pathA)}) overlaps ${labelB} (${resolve(pathB)}).`,
    );
  }
}

/**
 * Resolves pnpm invocation without `shell: true` (avoids DEP0190 and preserves args with spaces).
 * @param {Record<string, string | undefined>} [env]
 * @param {NodeJS.Platform} [platform]
 * @returns {{ command: string; prefixArgs: string[] }}
 */
export function resolvePnpmInvocation(
  env = process.env,
  platform = process.platform,
) {
  const execPath = env.npm_execpath;
  if (
    typeof execPath === "string" &&
    /\.(c|m)?js$/i.test(execPath) &&
    existsSync(execPath)
  ) {
    return { command: process.execPath, prefixArgs: [execPath] };
  }

  if (platform !== "win32") {
    return { command: "pnpm", prefixArgs: [] };
  }

  const rawPath = env.PATH ?? env.Path ?? "";
  const searchDirs = rawPath
    .split(delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);

  for (const dir of searchDirs) {
    const candidates = [
      join(dir, "node_modules", "pnpm", "bin", "pnpm.cjs"),
      join(dir, "pnpm.cjs"),
      join(dir, "dist", "pnpm.cjs"),
    ];
    for (const candidate of candidates) {
      if (existsSync(candidate)) {
        return { command: process.execPath, prefixArgs: [candidate] };
      }
    }
    const cmdShim = join(dir, "pnpm.cmd");
    if (existsSync(cmdShim)) {
      const shimText = readFileSync(cmdShim, "utf8");
      const dp0Match = /"%dp0%\\([^"]+\.(?:c|m)?js)"/i.exec(shimText);
      if (dp0Match?.[1]) {
        const resolved = resolve(dir, dp0Match[1]);
        if (existsSync(resolved)) {
          return { command: process.execPath, prefixArgs: [resolved] };
        }
      }
    }
  }

  const nodeDir = dirname(process.execPath);
  for (const candidate of [
    join(nodeDir, "node_modules", "pnpm", "bin", "pnpm.cjs"),
    join(nodeDir, "node_modules", "corepack", "dist", "pnpm.js"),
  ]) {
    if (existsSync(candidate)) {
      return { command: process.execPath, prefixArgs: [candidate] };
    }
  }

  throw new Error(
    "Unable to resolve pnpm JS entrypoint on Windows without invoking a shell.",
  );
}

/**
 * Parses CLI flags for staging pinned extensions from a lockfile.
 * @param {readonly string[]} argv
 * @returns {{ lockPath?: string; destDir?: string; localDir?: string; headersPath?: string }}
 */
export function parseStageArgs(argv) {
  let lockPath;
  let destDir;
  let localDir;
  let headersPath;

  const readFlagValue = (flag, index) => {
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`Missing value for flag: ${flag}`);
    }
    return value;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") {
      continue;
    }
    if (arg === "--lock") {
      lockPath = readFlagValue("--lock", i);
      i += 1;
      continue;
    }
    if (arg.startsWith("--lock=")) {
      const value = arg.slice("--lock=".length);
      if (!value) throw new Error("Missing value for flag: --lock");
      lockPath = value;
      continue;
    }
    if (arg === "--dest") {
      destDir = readFlagValue("--dest", i);
      i += 1;
      continue;
    }
    if (arg.startsWith("--dest=")) {
      const value = arg.slice("--dest=".length);
      if (!value) throw new Error("Missing value for flag: --dest");
      destDir = value;
      continue;
    }
    if (arg === "--local-dir") {
      localDir = readFlagValue("--local-dir", i);
      i += 1;
      continue;
    }
    if (arg.startsWith("--local-dir=")) {
      const value = arg.slice("--local-dir=".length);
      if (!value) throw new Error("Missing value for flag: --local-dir");
      localDir = value;
      continue;
    }
    if (arg === "--headers") {
      headersPath = readFlagValue("--headers", i);
      i += 1;
      continue;
    }
    if (arg.startsWith("--headers=")) {
      const value = arg.slice("--headers=".length);
      if (!value) throw new Error("Missing value for flag: --headers");
      headersPath = value;
      continue;
    }
    throw new Error(`Unknown CLI argument: ${arg}`);
  }

  return { lockPath, destDir, localDir, headersPath };
}

/**
 * Validates a single lockfile pack entry fail-closed.
 * @param {unknown} entry
 * @param {number} index
 * @returns {{ id: string; file: string; version: string; sizeBytes: number; sha256: string }}
 */
export function validateLockPackEntry(entry, index) {
  const prefix = `packs[${index}]`;
  if (!isPlainObject(entry)) {
    throw new Error(`Invalid lockfile ${prefix}: expected plain object.`);
  }

  const { id, file, version, sizeBytes, sha256 } = entry;

  if (typeof id !== "string" || !PUBLIC_OPEN_EXTENSION_IDS.has(id)) {
    throw new Error(
      `Invalid lockfile ${prefix}.id "${String(id)}": not in PUBLIC_OPEN_EXTENSION_IDS.`,
    );
  }
  if (NEMO_PATTERN.test(id)) {
    throw new Error(
      `Invalid lockfile ${prefix}.id "${id}": VOICEVOX/Nemo packs are not allowed.`,
    );
  }

  if (
    typeof file !== "string" ||
    file.includes("..") ||
    file.includes("/") ||
    file.includes("\\") ||
    !SAFE_FILENAME_RE.test(file)
  ) {
    throw new Error(
      `Invalid lockfile ${prefix}.file "${String(file)}": unsafe filename.`,
    );
  }
  if (NEMO_PATTERN.test(file)) {
    throw new Error(
      `Invalid lockfile ${prefix}.file "${file}": VOICEVOX/Nemo packs are not allowed.`,
    );
  }

  if (typeof version !== "string" || !SEMVER_RE.test(version)) {
    throw new Error(
      `Invalid lockfile ${prefix}.version "${String(version)}": expected semver X.Y.Z.`,
    );
  }

  const allowedExactFiles = new Set([
    `${id}-${version}.json.gz`,
    `${id}-${version}.json`,
    `${id}-${version}.tar`,
  ]);
  if (!allowedExactFiles.has(file)) {
    throw new Error(
      `Invalid lockfile ${prefix}.file "${file}": must exactly match "${id}-${version}.(json.gz|json|tar)".`,
    );
  }

  if (
    typeof sizeBytes !== "number" ||
    !Number.isSafeInteger(sizeBytes) ||
    sizeBytes <= 0 ||
    sizeBytes > CLOUDFLARE_MAX_ASSET_BYTES
  ) {
    throw new Error(
      `Invalid lockfile ${prefix}.sizeBytes (${String(sizeBytes)}): must be an integer in [1, ${CLOUDFLARE_MAX_ASSET_BYTES}].`,
    );
  }

  if (typeof sha256 !== "string" || !SHA256_RE.test(sha256)) {
    throw new Error(
      `Invalid lockfile ${prefix}.sha256 "${String(sha256)}": expected 64 lowercase hex characters.`,
    );
  }

  return { id, file, version, sizeBytes, sha256 };
}

/**
 * Validates the entire extensions catalog lockfile fail-closed.
 * @param {unknown} raw
 * @returns {{ schemaVersion: 1; repository: string; releaseTag: string; packs: Array<{ id: string; file: string; version: string; sizeBytes: number; sha256: string }> }}
 */
export function validateExtensionsLock(raw) {
  if (!isPlainObject(raw)) {
    throw new Error("Invalid lockfile: root must be a plain object.");
  }
  if (raw.schemaVersion !== 1) {
    throw new Error(
      `Invalid lockfile schemaVersion "${String(raw.schemaVersion)}": expected 1.`,
    );
  }
  if (typeof raw.repository !== "string" || !REPO_RE.test(raw.repository)) {
    throw new Error(
      `Invalid lockfile repository "${String(raw.repository)}": expected "owner/repo".`,
    );
  }
  const repoSegments = raw.repository.split("/");
  if (
    repoSegments.some(
      (segment) =>
        segment === "." || segment === ".." || segment.includes(".."),
    )
  ) {
    throw new Error(
      `Invalid lockfile repository "${raw.repository}": dot segments are not allowed.`,
    );
  }
  if (
    typeof raw.releaseTag !== "string" ||
    raw.releaseTag === "." ||
    raw.releaseTag.includes("..") ||
    !TAG_RE.test(raw.releaseTag)
  ) {
    throw new Error(
      `Invalid lockfile releaseTag "${String(raw.releaseTag)}": unsafe tag.`,
    );
  }
  if (!Array.isArray(raw.packs) || raw.packs.length === 0) {
    throw new Error("Invalid lockfile packs: expected a non-empty array.");
  }

  const seenIds = new Set();
  const seenFiles = new Set();
  const packs = [];

  for (let i = 0; i < raw.packs.length; i += 1) {
    const validated = validateLockPackEntry(raw.packs[i], i);
    if (seenIds.has(validated.id)) {
      throw new Error(`Invalid lockfile: duplicate pack id "${validated.id}".`);
    }
    if (seenFiles.has(validated.file)) {
      throw new Error(
        `Invalid lockfile: duplicate pack file "${validated.file}".`,
      );
    }
    seenIds.add(validated.id);
    seenFiles.add(validated.file);
    packs.push(validated);
  }

  return {
    schemaVersion: 1,
    repository: raw.repository,
    releaseTag: raw.releaseTag,
    packs,
  };
}

/**
 * Builds the pinned GitHub Release asset download URL.
 * @param {{ repository: string; releaseTag: string; file: string }} params
 * @returns {string}
 */
export function buildReleaseAssetUrl({ repository, releaseTag, file }) {
  return `https://github.com/${repository}/releases/download/${encodeURIComponent(releaseTag)}/${encodeURIComponent(file)}`;
}

/**
 * Verifies exact byte size and SHA-256 digest of a pack buffer fail-closed.
 * @param {Uint8Array} bytes
 * @param {{ file: string; sizeBytes: number; sha256: string }} expected
 */
export function verifyPackBytes(bytes, expected) {
  if (bytes.byteLength > CLOUDFLARE_MAX_ASSET_BYTES) {
    throw new Error(
      `${expected.file}: byte length ${bytes.byteLength} exceeds Cloudflare Static Assets cap (${CLOUDFLARE_MAX_ASSET_BYTES}).`,
    );
  }
  if (bytes.byteLength !== expected.sizeBytes) {
    throw new Error(
      `${expected.file}: size mismatch (expected ${expected.sizeBytes} bytes, got ${bytes.byteLength} bytes).`,
    );
  }
  const actualSha = sha256Hex(bytes);
  if (actualSha !== expected.sha256) {
    throw new Error(
      `${expected.file}: sha256 mismatch (expected ${expected.sha256}, got ${actualSha}).`,
    );
  }
}

/**
 * Reads a response body while enforcing a strict max byte ceiling BEFORE full buffering.
 * @param {Response} response
 * @param {number} maxBytes
 * @param {string} label
 * @returns {Promise<Uint8Array>}
 */
export async function readResponseWithByteLimit(response, maxBytes, label) {
  const contentLengthHeader = response.headers?.get?.("content-length");
  if (contentLengthHeader !== null && contentLengthHeader !== undefined) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel?.();
      throw new Error(
        `${label}: Content-Length (${declared} bytes) exceeds maximum allowed (${maxBytes} bytes).`,
      );
    }
  }

  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw new Error(
            `${label}: streamed response exceeded maximum allowed (${maxBytes} bytes).`,
          );
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }

    const combined = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return combined;
  }

  const buffer = new Uint8Array(await response.arrayBuffer());
  if (buffer.byteLength > maxBytes) {
    throw new Error(
      `${label}: response body (${buffer.byteLength} bytes) exceeds maximum allowed (${maxBytes} bytes).`,
    );
  }
  return buffer;
}

/**
 * Loads a single pinned pack from localDir (regular file, no symlinks) and verifies size + sha256.
 * @param {string} localDir
 * @param {{ file: string; sizeBytes: number; sha256: string }} pack
 * @returns {Uint8Array}
 */
function readVerifiedLocalPack(localDir, pack) {
  const srcPath = join(localDir, pack.file);
  if (!existsSync(srcPath)) {
    throw new Error(`Missing local extension pack: ${srcPath}`);
  }
  const stat = lstatSync(srcPath);
  if (stat.isSymbolicLink()) {
    throw new Error(
      `${pack.file}: symlinks are not allowed in --local-dir (${srcPath}).`,
    );
  }
  if (!stat.isFile()) {
    throw new Error(
      `${pack.file}: expected a regular file in --local-dir (${srcPath}).`,
    );
  }
  if (stat.size > CLOUDFLARE_MAX_ASSET_BYTES) {
    throw new Error(
      `${pack.file}: local file size (${stat.size} bytes) exceeds Cloudflare Static Assets cap (${CLOUDFLARE_MAX_ASSET_BYTES}).`,
    );
  }
  if (stat.size !== pack.sizeBytes) {
    throw new Error(
      `${pack.file}: size mismatch (expected ${pack.sizeBytes} bytes, got ${stat.size} bytes).`,
    );
  }
  const bytes = new Uint8Array(readFileSync(srcPath));
  verifyPackBytes(bytes, pack);
  return bytes;
}

/**
 * Validates that a download/redirect URL uses HTTPS, has no credentials, and targets an allowlisted GitHub Releases host.
 * @param {string} urlString
 * @param {string} label
 * @returns {URL}
 */
export function assertAllowedReleaseUrl(urlString, label) {
  let parsed;
  try {
    parsed = new URL(urlString);
  } catch {
    throw new Error(`${label}: invalid URL "${urlString}".`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`${label}: non-HTTPS URL "${parsed.href}" is not allowed.`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${label}: URL with embedded credentials is not allowed.`);
  }
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_RELEASE_HOSTS.has(host)) {
    throw new Error(
      `${label}: host "${host}" is not in ALLOWED_RELEASE_HOSTS.`,
    );
  }
  return parsed;
}

/**
 * Downloads a single pinned pack from GitHub Releases with manual redirect allowlist,
 * timeout, strict streaming byte cap, and sha256 check.
 * @param {{ repository: string; releaseTag: string; pack: { file: string; sizeBytes: number; sha256: string }; fetchImpl: typeof fetch; timeoutMs?: number }} params
 * @returns {Promise<Uint8Array>}
 */
async function downloadVerifiedReleasePack({
  repository,
  releaseTag,
  pack,
  fetchImpl,
  timeoutMs = DOWNLOAD_TIMEOUT_MS,
}) {
  let currentUrl = buildReleaseAssetUrl({
    repository,
    releaseTag,
    file: pack.file,
  });
  assertAllowedReleaseUrl(currentUrl, pack.file);

  let response;
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    response = await fetchImpl(currentUrl, {
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        "User-Agent": "Luyen-JLPT-Stage-Extensions/1.0",
      },
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers?.get?.("location");
      await response.body?.cancel?.();
      if (!location) {
        throw new Error(
          `${pack.file}: redirect response (HTTP ${response.status}) missing Location header.`,
        );
      }
      if (hop >= MAX_REDIRECT_HOPS) {
        throw new Error(
          `${pack.file}: exceeded maximum redirect hops (${MAX_REDIRECT_HOPS}).`,
        );
      }
      const nextUrl = new URL(location, currentUrl).href;
      assertAllowedReleaseUrl(nextUrl, pack.file);
      currentUrl = nextUrl;
      continue;
    }

    break;
  }

  if (!response || !response.ok) {
    await response?.body?.cancel?.();
    throw new Error(
      `${pack.file}: failed to download ${currentUrl} (HTTP ${response?.status ?? "unknown"} ${response?.statusText || ""}).`,
    );
  }
  const maxBytes = Math.min(pack.sizeBytes, CLOUDFLARE_MAX_ASSET_BYTES);
  const bytes = await readResponseWithByteLimit(response, maxBytes, pack.file);
  verifyPackBytes(bytes, pack);
  return bytes;
}

/**
 * Default command runner using spawnSync with shell: false (never triggers DEP0190).
 * @param {string} command
 * @param {readonly string[]} args
 * @param {{ cwd: string; env: Record<string, string | undefined> }} opts
 */
export function defaultRunCommand(command, args, opts) {
  let execCommand = command;
  let execArgs = [...args];
  if (command === "pnpm") {
    const resolved = resolvePnpmInvocation(opts.env);
    execCommand = resolved.command;
    execArgs = [...resolved.prefixArgs, ...args];
  }

  const result = spawnSync(execCommand, execArgs, {
    cwd: opts.cwd,
    env: opts.env,
    stdio: "inherit",
    shell: false,
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      `Command failed (exit ${result.status ?? "unknown"}): ${command} ${args.join(" ")}`,
    );
  }
}

/**
 * Resolves the headers path (explicit --headers, or frontend/dist/_headers, fallback frontend/public/_headers).
 * @param {string} repoRoot
 * @param {string | undefined} explicitHeadersPath
 * @returns {string}
 */
export function resolveHeadersPath(repoRoot, explicitHeadersPath) {
  if (explicitHeadersPath) {
    const abs = resolve(repoRoot, explicitHeadersPath);
    if (!existsSync(abs)) {
      throw new Error(`CSP headers file not found: ${abs}`);
    }
    return abs;
  }
  const distHeaders = resolve(repoRoot, DEFAULT_DIST_HEADERS_REL);
  if (existsSync(distHeaders)) {
    return distHeaders;
  }
  const publicHeaders = resolve(repoRoot, DEFAULT_PUBLIC_HEADERS_REL);
  if (existsSync(publicHeaders)) {
    return publicHeaders;
  }
  throw new Error(
    `CSP headers file not found at ${distHeaders} or ${publicHeaders}.`,
  );
}

/**
 * Two-phase atomic swap of staged extensions dir and index file with full rollback of both on failure.
 * Backups stay intact in `tmpRoot` until both replacements succeed; if rollback fails, `onPreserveTmpRoot`
 * is invoked and the thrown error includes the preserved backup directory path.
 * @param {{
 *   tmpExtensionsDir: string;
 *   tmpIndexPath: string;
 *   extensionsDir: string;
 *   indexPath: string;
 *   backupExtensionsDir: string;
 *   backupIndexPath: string;
 *   tmpRoot?: string;
 *   onPreserveTmpRoot?: () => void;
 *   renameImpl?: typeof renameSync;
 * }} params
 */
export function atomicSwapStagedOutputs({
  tmpExtensionsDir,
  tmpIndexPath,
  extensionsDir,
  indexPath,
  backupExtensionsDir,
  backupIndexPath,
  tmpRoot = dirname(backupExtensionsDir),
  onPreserveTmpRoot,
  renameImpl = renameSync,
}) {
  if (!existsSync(tmpIndexPath)) {
    throw new Error(
      `Staged extensions-index.json is missing at ${tmpIndexPath}; refusing to swap.`,
    );
  }

  let movedOldExt = false;
  let movedNewExt = false;
  let movedOldIndex = false;
  let movedNewIndex = false;

  try {
    if (existsSync(extensionsDir)) {
      renameImpl(extensionsDir, backupExtensionsDir);
      movedOldExt = true;
    }
    if (existsSync(indexPath)) {
      renameImpl(indexPath, backupIndexPath);
      movedOldIndex = true;
    }

    renameImpl(tmpExtensionsDir, extensionsDir);
    movedNewExt = true;

    renameImpl(tmpIndexPath, indexPath);
    movedNewIndex = true;
  } catch (swapError) {
    const rollbackErrors = [];

    if (movedNewIndex && existsSync(indexPath)) {
      try {
        renameImpl(indexPath, tmpIndexPath);
      } catch (err) {
        rollbackErrors.push(
          `revert new index: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    if (movedOldIndex && existsSync(backupIndexPath)) {
      try {
        renameImpl(backupIndexPath, indexPath);
      } catch (err) {
        rollbackErrors.push(
          `restore backup index: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    if (movedNewExt && existsSync(extensionsDir)) {
      try {
        renameImpl(extensionsDir, tmpExtensionsDir);
      } catch (err) {
        rollbackErrors.push(
          `revert new extensions dir: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    if (movedOldExt && existsSync(backupExtensionsDir)) {
      try {
        renameImpl(backupExtensionsDir, extensionsDir);
      } catch (err) {
        rollbackErrors.push(
          `restore backup extensions dir: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    if (rollbackErrors.length > 0) {
      onPreserveTmpRoot?.();
      const swapMsg =
        swapError instanceof Error ? swapError.message : String(swapError);
      throw new Error(
        `Atomic swap failed (${swapMsg}); rollback also failed (${rollbackErrors.join("; ")}). Preserved backups in ${tmpRoot}.`,
        { cause: swapError },
      );
    }
    throw swapError;
  }
}

/**
 * Stages all pinned open extension packs from a lockfile into a sibling temp directory,
 * assembles canonical `extensions-index.json` via `qa:real-packs`, and atomically swaps
 * `<dest>/extensions` and `<dest>/extensions-index.json` only after QA passes.
 * @param {{
 *   lockPath?: string;
 *   destDir?: string;
 *   localDir?: string;
 *   headersPath?: string;
 *   repoRoot?: string;
 *   env?: Record<string, string | undefined>;
 *   fetchImpl?: typeof fetch;
 *   runCommand?: (command: string, args: readonly string[], opts: { cwd: string; env: Record<string, string | undefined> }) => void;
 *   renameImpl?: typeof renameSync;
 * }} [options]
 * @returns {Promise<{
 *   lockPath: string;
 *   extensionsDir: string;
 *   indexPath: string;
 *   headersPath: string;
 *   stagedFiles: string[];
 * }>}
 */
export async function stageExtensionsFromLock(options = {}) {
  const repoRoot = resolve(options.repoRoot ?? DEFAULT_REPO_ROOT);
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const runCommand = options.runCommand ?? defaultRunCommand;
  const renameImpl = options.renameImpl ?? renameSync;

  const absLockPath = resolve(repoRoot, options.lockPath ?? DEFAULT_LOCK_REL);
  if (!existsSync(absLockPath)) {
    throw new Error(`Lockfile not found: ${absLockPath}`);
  }
  const lockRaw = JSON.parse(readFileSync(absLockPath, "utf8"));
  const lock = validateExtensionsLock(lockRaw);

  const absDest = resolve(repoRoot, options.destDir ?? DEFAULT_DEST_REL);
  const extensionsDir = join(absDest, "extensions");
  const indexPath = join(absDest, "extensions-index.json");
  const absHeaders = resolveHeadersPath(repoRoot, options.headersPath);

  let absLocalDir;
  if (options.localDir !== undefined) {
    absLocalDir = resolve(repoRoot, options.localDir);
    if (!existsSync(absLocalDir) || !statSync(absLocalDir).isDirectory()) {
      throw new Error(`Local extensions directory not found: ${absLocalDir}`);
    }
    assertDisjointPaths(
      absLocalDir,
      extensionsDir,
      "--local-dir",
      "<dest>/extensions",
    );
  } else if (typeof fetchImpl !== "function") {
    throw new Error("Global fetch API is not available for downloading packs.");
  }

  mkdirSync(absDest, { recursive: true });
  const tmpRoot = mkdtempSync(join(absDest, ".stage-extensions-tmp-"));
  const tmpExtensionsDir = join(tmpRoot, "extensions");
  const tmpIndexPath = join(tmpRoot, "extensions-index.json");
  const backupExtensionsDir = join(tmpRoot, "prev-extensions");
  const backupIndexPath = join(tmpRoot, "prev-extensions-index.json");
  mkdirSync(tmpExtensionsDir, { recursive: true });

  const stagedFiles = [];
  let preserveTmpRoot = false;
  try {
    for (const pack of lock.packs) {
      const bytes = absLocalDir
        ? readVerifiedLocalPack(absLocalDir, pack)
        : await downloadVerifiedReleasePack({
            repository: lock.repository,
            releaseTag: lock.releaseTag,
            pack,
            fetchImpl,
          });
      writeFileSync(join(tmpExtensionsDir, pack.file), bytes);
      stagedFiles.push(pack.file);
    }

    const qaEnv = {
      ...env,
      PACK_PROFILE: "public-open",
      VITE_PACK_PROFILE: "public-open",
    };

    runCommand(
      "pnpm",
      [
        "--filter",
        "@luyen/infra-scripts",
        "qa:real-packs",
        "--dir",
        tmpExtensionsDir,
        "--out-index",
        tmpIndexPath,
        "--headers",
        absHeaders,
      ],
      { cwd: repoRoot, env: qaEnv },
    );

    atomicSwapStagedOutputs({
      tmpExtensionsDir,
      tmpIndexPath,
      extensionsDir,
      indexPath,
      backupExtensionsDir,
      backupIndexPath,
      tmpRoot,
      onPreserveTmpRoot: () => {
        preserveTmpRoot = true;
      },
      renameImpl,
    });
  } finally {
    if (!preserveTmpRoot) {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  }

  return {
    lockPath: absLockPath,
    extensionsDir,
    indexPath,
    headersPath: absHeaders,
    stagedFiles,
  };
}

const isMain =
  typeof process.argv[1] === "string" &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  try {
    const cli = parseStageArgs(process.argv.slice(2));
    const result = await stageExtensionsFromLock(cli);
    console.log(
      `Staged ${result.stagedFiles.length} verified extension packs into ${result.extensionsDir} and wrote ${result.indexPath}.`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
