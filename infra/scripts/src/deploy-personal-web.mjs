import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stageExtensionsFromLock } from "./stage-extensions-from-lock.mjs";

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
const NEMO_PATTERN = /(?:^|[^a-z])nemo(?:[^a-z]|$)|voicevox/i;
const WORKER_NAME_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const ALLOWED_EXTENSIONS = [".json.gz", ".json", ".tar"];
const SUPABASE_WILDCARD_PLACEHOLDER = "https://*.supabase.co";

/**
 * Fail-closed CI guard: refuses to run personal-study web deploy in any CI environment.
 * @param {Record<string, string | undefined>} [env]
 */
export function assertNotCiEnvironment(env = process.env) {
  for (const key of ["CI", "GITHUB_ACTIONS"]) {
    if (Object.hasOwn(env, key) && env[key] !== undefined) {
      throw new Error(
        `Refusing to run personal-study web deploy in CI environment (${key} is defined).`,
      );
    }
  }
}

/**
 * Normalizes a filesystem path for cross-platform containment checks.
 * @param {string} targetPath
 * @param {NodeJS.Platform} [platform]
 * @returns {string}
 */
function toComparablePath(targetPath, platform = process.platform) {
  const abs = resolve(targetPath);
  let normalized = abs;
  try {
    if (existsSync(abs)) {
      normalized = realpathSync(abs);
    } else {
      const parent = dirname(abs);
      if (existsSync(parent)) {
        normalized = join(realpathSync(parent), relative(parent, abs));
      }
    }
  } catch {
    normalized = abs;
  }
  return platform === "win32" || platform === "darwin"
    ? normalized.toLowerCase()
    : normalized;
}

/**
 * Fails closed when candidatePath equals, sits inside, or contains targetDir.
 * Prevents `vite build` (`emptyOutDir: true`) or staging cleanup from deleting source files.
 * @param {string} candidatePath
 * @param {string} targetDir
 * @param {string} [label]
 * @param {NodeJS.Platform} [platform]
 */
export function assertNoPathOverlap(
  candidatePath,
  targetDir,
  label = "--extensions-dir",
  platform = process.platform,
) {
  const normCandidate = toComparablePath(candidatePath, platform);
  const normTarget = toComparablePath(targetDir, platform);

  if (normCandidate === normTarget) {
    throw new Error(
      `${label} (${resolve(candidatePath)}) must not overlap ${resolve(targetDir)}.`,
    );
  }

  const candidateInTarget = relative(normTarget, normCandidate);
  const targetInCandidate = relative(normCandidate, normTarget);
  const isInside = (rel) =>
    rel !== "" &&
    rel !== ".." &&
    !rel.startsWith(`..${sep}`) &&
    !isAbsolute(rel);

  if (isInside(candidateInTarget) || isInside(targetInCandidate)) {
    throw new Error(
      `${label} (${resolve(candidatePath)}) must not overlap ${resolve(targetDir)}.`,
    );
  }
}

/**
 * Parses CLI flags for personal-study web deploy.
 * @param {readonly string[]} argv
 * @returns {{ extensionsDir?: string; dryRun: boolean; keepPersonal: boolean; workerName?: string }}
 */
export function parseDeployArgs(argv) {
  let extensionsDir;
  let dryRun = false;
  let keepPersonal = false;
  let workerName;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") {
      continue;
    }
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (arg === "--keep-personal") {
      keepPersonal = true;
      continue;
    }
    if (arg === "--extensions-dir") {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) {
        throw new Error("Missing value for flag: --extensions-dir");
      }
      extensionsDir = value;
      i += 1;
      continue;
    }
    if (arg.startsWith("--extensions-dir=")) {
      const value = arg.slice("--extensions-dir=".length);
      if (!value) {
        throw new Error("Missing value for flag: --extensions-dir");
      }
      extensionsDir = value;
      continue;
    }
    if (arg === "--worker-name") {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) {
        throw new Error("Missing value for flag: --worker-name");
      }
      if (!WORKER_NAME_RE.test(value)) {
        throw new Error(
          `Invalid --worker-name "${value}": expected 1-63 lowercase letters, digits, or hyphens.`,
        );
      }
      workerName = value;
      i += 1;
      continue;
    }
    if (arg.startsWith("--worker-name=")) {
      const value = arg.slice("--worker-name=".length);
      if (!value) {
        throw new Error("Missing value for flag: --worker-name");
      }
      if (!WORKER_NAME_RE.test(value)) {
        throw new Error(
          `Invalid --worker-name "${value}": expected 1-63 lowercase letters, digits, or hyphens.`,
        );
      }
      workerName = value;
      continue;
    }
    throw new Error(`Unknown CLI argument: ${arg}`);
  }

  return { extensionsDir, dryRun, keepPersonal, workerName };
}

/**
 * Tightens frontend/dist/_headers by replacing https://*.supabase.co with the exact
 * configured Supabase origin, verifies no wildcard remains, and verifies at least one
 * built JS asset embeds the configured Supabase hostname.
 * @param {{ distDir: string; supabaseUrl: string }} params
 * @returns {{ supabaseOrigin: string; supabaseHost: string; headersPath: string }}
 */
export function tightenDistHeadersAndVerifyHost({ distDir, supabaseUrl }) {
  const rawUrl = typeof supabaseUrl === "string" ? supabaseUrl.trim() : "";
  if (!rawUrl) {
    throw new Error(
      "Missing VITE_SUPABASE_URL for dist header tightening and host verification.",
    );
  }
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "https:") {
    throw new Error(
      `VITE_SUPABASE_URL must use https: protocol (got "${parsed.protocol}").`,
    );
  }
  const supabaseOrigin = parsed.origin;
  const supabaseHost = parsed.hostname;

  const headersPath = resolve(distDir, "_headers");
  const headers = readFileSync(headersPath, "utf8");
  if (!headers.includes(SUPABASE_WILDCARD_PLACEHOLDER)) {
    throw new Error(
      `Expected ${SUPABASE_WILDCARD_PLACEHOLDER} placeholder in ${headersPath}`,
    );
  }
  const tightened = headers.replaceAll(
    SUPABASE_WILDCARD_PLACEHOLDER,
    supabaseOrigin,
  );
  if (tightened.includes("*.supabase.co")) {
    throw new Error(`Wildcard *.supabase.co remained in ${headersPath}`);
  }
  writeFileSync(headersPath, tightened, "utf8");

  const assetsDir = resolve(distDir, "assets");
  const jsFiles = readdirSync(assetsDir).filter((name) => name.endsWith(".js"));
  const embedded = jsFiles.some((name) =>
    readFileSync(join(assetsDir, name), "utf8").includes(supabaseHost),
  );
  if (!embedded) {
    throw new Error(
      `Built JS assets do not contain configured Supabase host ${supabaseHost}`,
    );
  }

  return { supabaseOrigin, supabaseHost, headersPath };
}

/**
 * Validates a single staged extension artifact filename and byte size.
 * @param {string} filename
 * @param {number} sizeBytes
 * @returns {{ packId: string; ext: string }}
 */
export function validateExtensionArtifactFile(filename, sizeBytes) {
  if (NEMO_PATTERN.test(filename)) {
    throw new Error(
      `Rejected extension file "${filename}": VOICEVOX/Nemo packs are not allowed.`,
    );
  }

  const ext = ALLOWED_EXTENSIONS.find((suffix) => filename.endsWith(suffix));
  if (!ext) {
    throw new Error(
      `Rejected extension file "${filename}": unsupported file type (expected .json.gz, .json, or .tar).`,
    );
  }

  const stem = filename.slice(0, filename.length - ext.length);
  const verMatch = /^(.*)-(\d+\.\d+\.\d+)$/.exec(stem);
  const packId = verMatch ? verMatch[1] : stem;

  if (!PUBLIC_OPEN_EXTENSION_IDS.has(packId)) {
    throw new Error(
      `Rejected extension file "${filename}": pack ID "${packId}" is not in PUBLIC_OPEN_EXTENSION_IDS.`,
    );
  }

  if (
    typeof sizeBytes !== "number" ||
    !Number.isSafeInteger(sizeBytes) ||
    sizeBytes <= 0 ||
    sizeBytes > CLOUDFLARE_MAX_ASSET_BYTES
  ) {
    throw new Error(
      `Rejected extension file "${filename}": size ${sizeBytes} bytes must be an integer in [1, ${CLOUDFLARE_MAX_ASSET_BYTES}].`,
    );
  }

  return { packId, ext };
}

/**
 * Validates every file in extensionsDir and copies verified open extension packs into
 * `<distDir>/packs/extensions/`.
 * @param {{ extensionsDir: string; distDir: string }} params
 * @returns {{ targetDir: string; stagedFiles: string[] }}
 */
export function validateAndStageExtensions({ extensionsDir, distDir }) {
  const absExtensionsDir = resolve(extensionsDir);
  assertNoPathOverlap(absExtensionsDir, distDir, "--extensions-dir");
  const dirStat = statSync(absExtensionsDir);
  if (!dirStat.isDirectory()) {
    throw new Error(`Extensions path is not a directory: ${absExtensionsDir}`);
  }

  const entries = readdirSync(absExtensionsDir).sort();
  if (entries.length === 0) {
    throw new Error(
      `Extensions directory "${absExtensionsDir}" contains no files to stage.`,
    );
  }

  for (const name of entries) {
    const srcPath = join(absExtensionsDir, name);
    const entryStat = lstatSync(srcPath);
    if (entryStat.isSymbolicLink()) {
      throw new Error(
        `Rejected extension entry "${name}": symlinks are not allowed.`,
      );
    }
    if (!entryStat.isFile()) {
      throw new Error(
        `Rejected extension entry "${name}": only regular files are allowed.`,
      );
    }
    validateExtensionArtifactFile(name, entryStat.size);
  }

  const targetDir = resolve(distDir, "packs", "extensions");
  rmSync(targetDir, { recursive: true, force: true });
  mkdirSync(targetDir, { recursive: true });

  for (const name of entries) {
    copyFileSync(join(absExtensionsDir, name), join(targetDir, name));
  }

  return { targetDir, stagedFiles: entries };
}

/**
 * Resolves a command without invoking a shell (avoids Node DEP0190 and space-quoting bugs).
 * On Windows, resolves `pnpm` to `node <pnpm.cjs>` (or `pnpm.exe`) instead of spawning `pnpm.cmd` in a shell.
 * @param {string} command
 * @param {readonly string[]} args
 * @param {Record<string, string | undefined>} [env]
 * @param {NodeJS.Platform} [platform]
 * @returns {{ file: string; args: string[] }}
 */
export function resolveCommandInvocation(
  command,
  args,
  env = process.env,
  platform = process.platform,
) {
  if (command === "node") {
    return { file: process.execPath, args: [...args] };
  }

  if (command === "pnpm") {
    const npmExecPath = env.npm_execpath;
    if (
      typeof npmExecPath === "string" &&
      /\.(?:cjs|mjs|js)$/i.test(npmExecPath) &&
      existsSync(npmExecPath)
    ) {
      return { file: process.execPath, args: [npmExecPath, ...args] };
    }

    if (platform === "win32") {
      const pathEntries = (env.PATH ?? env.Path ?? "")
        .split(";")
        .map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
        .filter((entry) => entry.length > 0);

      for (const dir of pathEntries) {
        const candidates = [
          join(dir, "node_modules", "pnpm", "bin", "pnpm.cjs"),
          join(dir, "..", "node_modules", "pnpm", "bin", "pnpm.cjs"),
          join(dir, "pnpm.cjs"),
        ];
        for (const candidate of candidates) {
          if (existsSync(candidate)) {
            return { file: process.execPath, args: [candidate, ...args] };
          }
        }
        const exeCandidate = join(dir, "pnpm.exe");
        if (existsSync(exeCandidate)) {
          return { file: exeCandidate, args: [...args] };
        }
      }

      throw new Error(
        "Unable to locate pnpm.cjs or pnpm.exe on PATH without invoking a shell. Run via pnpm or ensure pnpm is installed on PATH.",
      );
    }
  }

  return { file: command, args: [...args] };
}

/**
 * Default command runner using spawnSync with `shell: false`.
 * @param {string} command
 * @param {readonly string[]} args
 * @param {{ cwd: string; env: Record<string, string | undefined> }} opts
 */
export function defaultRunCommand(command, args, opts) {
  const invocation = resolveCommandInvocation(command, args, opts.env);
  const result = spawnSync(invocation.file, invocation.args, {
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
 * Executes the personal-study Cloudflare Workers web deploy pipeline.
 * @param {readonly string[]} [argv]
 * @param {{
 *   env?: Record<string, string | undefined>;
 *   repoRoot?: string;
 *   lockPath?: string;
 *   runCommand?: (command: string, args: readonly string[], opts: { cwd: string; env: Record<string, string | undefined> }) => void;
 *   stageExtensions?: typeof stageExtensionsFromLock;
 *   rmSyncImpl?: typeof rmSync;
 * }} [options]
 */
export async function runDeployPersonalWeb(
  argv = process.argv.slice(2),
  options = {},
) {
  const env = options.env ?? process.env;
  const repoRoot = resolve(options.repoRoot ?? DEFAULT_REPO_ROOT);
  const runCommand = options.runCommand ?? defaultRunCommand;
  const stageExtensions = options.stageExtensions ?? stageExtensionsFromLock;
  const removePath = options.rmSyncImpl ?? rmSync;

  assertNotCiEnvironment(env);
  const cli = parseDeployArgs(argv);

  const distDir = resolve(repoRoot, "frontend", "dist");
  const resolvedExtensionsDir = cli.extensionsDir
    ? resolve(repoRoot, cli.extensionsDir)
    : undefined;

  if (resolvedExtensionsDir) {
    assertNoPathOverlap(resolvedExtensionsDir, distDir, "--extensions-dir");
  }

  const lockPath = resolve(repoRoot, options.lockPath ?? DEFAULT_LOCK_REL);
  const trimmedSupabaseUrl = env.VITE_SUPABASE_URL?.trim();
  const frontendBuildEnv = {
    ...env,
    PACK_PROFILE: "personal-study",
    VITE_PACK_PROFILE: "personal-study",
    VITE_SUPABASE_URL: trimmedSupabaseUrl,
    VITE_SUPABASE_PUBLISHABLE_KEY: env.VITE_SUPABASE_PUBLISHABLE_KEY,
  };
  const { EXPERIMENTAL_LEVELS: _ignoredExperimentalLevels, ...cleanEnv } = env;
  const publicOpenEnv = {
    ...cleanEnv,
    PACK_PROFILE: "public-open",
    VITE_PACK_PROFILE: "public-open",
  };

  runCommand(
    "node",
    ["infra/scripts/src/validate-web-env.mjs", "--production"],
    { cwd: repoRoot, env },
  );

  let builtPersonalPacks = false;
  let primaryError;
  let restoreError;
  let result;
  let headersResult;
  let stagedExtensions;

  try {
    builtPersonalPacks = true;
    runCommand("pnpm", ["packs:build:personal"], { cwd: repoRoot, env });
    runCommand("pnpm", ["packs:verify:personal"], { cwd: repoRoot, env });

    runCommand("pnpm", ["--filter", "@luyen/frontend", "build"], {
      cwd: repoRoot,
      env: frontendBuildEnv,
    });

    headersResult = tightenDistHeadersAndVerifyHost({
      distDir,
      supabaseUrl: env.VITE_SUPABASE_URL ?? "",
    });

    stagedExtensions = await stageExtensions({
      lockPath,
      destDir: resolve(distDir, "packs"),
      localDir: resolvedExtensionsDir,
      headersPath: headersResult.headersPath,
      repoRoot,
      env: publicOpenEnv,
      runCommand,
    });

    runCommand(
      "pnpm",
      [
        "--filter",
        "@luyen/infra-scripts",
        "qa:real-packs",
        "--dir",
        stagedExtensions.extensionsDir,
        "--verify-index",
        stagedExtensions.indexPath,
        "--headers",
        headersResult.headersPath,
      ],
      { cwd: repoRoot, env: publicOpenEnv },
    );

    if (!cli.dryRun) {
      const wranglerArgs = ["dlx", "wrangler@4.14.4", "deploy"];
      if (cli.workerName) {
        wranglerArgs.push("--name", cli.workerName);
      }
      runCommand("pnpm", wranglerArgs, {
        cwd: repoRoot,
        env,
      });
    }

    result = {
      dryRun: cli.dryRun,
      keepPersonal: cli.keepPersonal,
      workerName: cli.workerName,
      supabaseOrigin: headersResult.supabaseOrigin,
      supabaseHost: headersResult.supabaseHost,
      stagedFiles: stagedExtensions.stagedFiles,
    };
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    if (builtPersonalPacks && !cli.keepPersonal) {
      const cleanupErrors = [];
      try {
        removePath(distDir, { recursive: true, force: true });
      } catch (err) {
        cleanupErrors.push(err);
      }
      try {
        removePath(resolve(repoRoot, "frontend", ".vite-dist-inventory.json"), {
          force: true,
        });
      } catch (err) {
        cleanupErrors.push(err);
      }
      try {
        runCommand("pnpm", ["packs:build"], {
          cwd: repoRoot,
          env: publicOpenEnv,
        });
      } catch (err) {
        cleanupErrors.push(err);
      }

      if (cleanupErrors.length > 0) {
        const summary = cleanupErrors
          .map((err) => (err instanceof Error ? err.message : String(err)))
          .join("; ");
        if (primaryError) {
          console.error(
            `Warning: cleanup errors after deploy failure: ${summary}`,
          );
        } else {
          restoreError =
            cleanupErrors.length === 1
              ? cleanupErrors[0]
              : new Error(`Post-deploy cleanup failed: ${summary}`);
        }
      }
    }
  }

  if (restoreError) {
    throw restoreError;
  }

  return result;
}

const isMain =
  typeof process.argv[1] === "string" &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  try {
    await runDeployPersonalWeb(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
