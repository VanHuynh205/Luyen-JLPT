import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  CLOUDFLARE_MAX_ASSET_BYTES,
  assertNoPathOverlap,
  assertNotCiEnvironment,
  parseDeployArgs,
  resolveCommandInvocation,
  runDeployPersonalWeb,
  tightenDistHeadersAndVerifyHost,
  validateAndStageExtensions,
  validateExtensionArtifactFile,
  verifyDeployedPersonalWeb,
} from "../../infra/scripts/src/deploy-personal-web.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRIPT_PATH = resolve(
  REPO_ROOT,
  "infra",
  "scripts",
  "src",
  "deploy-personal-web.mjs",
);

const VALID_SUPABASE_URL = "https://abcdefghijklmnopqrst.supabase.co";
const VALID_SUPABASE_HOST = "abcdefghijklmnopqrst.supabase.co";
const VALID_SUPABASE_KEY = "sb_publishable_test_key_123456";

function makeTempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function createMockDist(rootDir, { headersContent, jsContent }) {
  const distDir = join(rootDir, "frontend", "dist");
  const assetsDir = join(distDir, "assets");
  mkdirSync(assetsDir, { recursive: true });
  writeFileSync(join(distDir, "_headers"), headersContent, "utf8");
  writeFileSync(join(assetsDir, "index-abc123.js"), jsContent, "utf8");
  return distDir;
}

test("CI guard refuses CI=true, GITHUB_ACTIONS=true, and CI=''", () => {
  assert.throws(
    () => assertNotCiEnvironment({ CI: "true" }),
    /CI environment \(CI is defined\)/,
  );
  assert.throws(
    () => assertNotCiEnvironment({ GITHUB_ACTIONS: "true" }),
    /CI environment \(GITHUB_ACTIONS is defined\)/,
  );
  assert.throws(
    () => assertNotCiEnvironment({ CI: "" }),
    /CI environment \(CI is defined\)/,
  );
  assert.throws(
    () => assertNotCiEnvironment({ GITHUB_ACTIONS: "" }),
    /CI environment \(GITHUB_ACTIONS is defined\)/,
  );

  assert.doesNotThrow(() =>
    assertNotCiEnvironment({
      VITE_SUPABASE_URL: VALID_SUPABASE_URL,
      CI: undefined,
      GITHUB_ACTIONS: undefined,
    }),
  );
});

test("CLI exits with code 1 when CI is set in environment", () => {
  const result = spawnSync(process.execPath, [SCRIPT_PATH, "--dry-run"], {
    cwd: REPO_ROOT,
    env: {
      PATH: process.env.PATH,
      CI: "true",
      VITE_SUPABASE_URL: VALID_SUPABASE_URL,
      VITE_SUPABASE_PUBLISHABLE_KEY: VALID_SUPABASE_KEY,
    },
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Refusing to run personal-study web deploy in CI/);
});

test("parseDeployArgs parses known flags including --worker-name and rejects unknown or invalid flags", () => {
  assert.deepEqual(parseDeployArgs([]), {
    extensionsDir: undefined,
    dryRun: false,
    keepPersonal: false,
    workerName: undefined,
  });
  assert.deepEqual(
    parseDeployArgs([
      "--dry-run",
      "--keep-personal",
      "--extensions-dir",
      "tmp/ext",
      "--worker-name",
      "luyen-jlpt-personal",
    ]),
    {
      extensionsDir: "tmp/ext",
      dryRun: true,
      keepPersonal: true,
      workerName: "luyen-jlpt-personal",
    },
  );
  assert.deepEqual(
    parseDeployArgs([
      "--extensions-dir=tmp/ext2",
      "--worker-name=my-worker-2",
    ]),
    {
      extensionsDir: "tmp/ext2",
      dryRun: false,
      keepPersonal: false,
      workerName: "my-worker-2",
    },
  );

  assert.throws(
    () => parseDeployArgs(["--unknown-flag"]),
    /Unknown CLI argument: --unknown-flag/,
  );
  assert.throws(
    () => parseDeployArgs(["positional"]),
    /Unknown CLI argument: positional/,
  );
  assert.throws(
    () => parseDeployArgs(["--extensions-dir"]),
    /Missing value for flag: --extensions-dir/,
  );
  assert.throws(
    () => parseDeployArgs(["--extensions-dir", "--dry-run"]),
    /Missing value for flag: --extensions-dir/,
  );
  assert.throws(
    () => parseDeployArgs(["--extensions-dir="]),
    /Missing value for flag: --extensions-dir/,
  );
  assert.throws(
    () => parseDeployArgs(["--worker-name"]),
    /Missing value for flag: --worker-name/,
  );
  assert.throws(
    () => parseDeployArgs(["--worker-name", "--dry-run"]),
    /Missing value for flag: --worker-name/,
  );
  assert.throws(
    () => parseDeployArgs(["--worker-name="]),
    /Missing value for flag: --worker-name/,
  );
  assert.throws(
    () => parseDeployArgs(["--worker-name", "Invalid_Name"]),
    /Invalid --worker-name/,
  );
  assert.throws(
    () => parseDeployArgs(["--worker-name=bad name"]),
    /Invalid --worker-name/,
  );
});

test("assertNoPathOverlap rejects --extensions-dir equal to, inside, or containing frontend/dist", () => {
  const dir = makeTempDir("deploy-personal-overlap-");
  try {
    const distDir = join(dir, "frontend", "dist");
    const insideDist = join(distDir, "packs", "extensions");
    const dotDotBackupInDist = join(distDir, "..backup");
    const outsideDir = join(dir, "scratch-extensions");
    mkdirSync(insideDist, { recursive: true });
    mkdirSync(dotDotBackupInDist, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });

    assert.throws(
      () => assertNoPathOverlap(distDir, distDir),
      /must not overlap/,
    );
    assert.throws(
      () => assertNoPathOverlap(insideDist, distDir),
      /must not overlap/,
    );
    assert.throws(
      () => assertNoPathOverlap(dotDotBackupInDist, distDir),
      /must not overlap/,
    );
    assert.throws(
      () => assertNoPathOverlap(dir, distDir),
      /must not overlap/,
    );
    assert.doesNotThrow(() => assertNoPathOverlap(outsideDir, distDir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tightenDistHeadersAndVerifyHost replaces wildcard origin and verifies embedded host", () => {
  const dir = makeTempDir("deploy-personal-headers-ok-");
  try {
    const distDir = createMockDist(dir, {
      headersContent:
        "/*\n  Content-Security-Policy: connect-src 'self' https://*.supabase.co;\n",
      jsContent: `const url = "https://${VALID_SUPABASE_HOST}";`,
    });

    const result = tightenDistHeadersAndVerifyHost({
      distDir,
      supabaseUrl: `${VALID_SUPABASE_URL}/`,
    });

    assert.equal(result.supabaseOrigin, VALID_SUPABASE_URL);
    assert.equal(result.supabaseHost, VALID_SUPABASE_HOST);
    const updated = readFileSync(join(distDir, "_headers"), "utf8");
    assert.ok(updated.includes(VALID_SUPABASE_URL));
    assert.equal(updated.includes("*.supabase.co"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tightenDistHeadersAndVerifyHost rejects missing placeholder, remaining wildcard, and missing embedded host", () => {
  const dir = makeTempDir("deploy-personal-headers-err-");
  try {
    const distMissing = createMockDist(join(dir, "missing"), {
      headersContent: "/*\n  Content-Security-Policy: connect-src 'self';\n",
      jsContent: `const url = "https://${VALID_SUPABASE_HOST}";`,
    });
    assert.throws(
      () =>
        tightenDistHeadersAndVerifyHost({
          distDir: distMissing,
          supabaseUrl: VALID_SUPABASE_URL,
        }),
      /Expected https:\/\/\*\.supabase\.co placeholder/,
    );

    const distWildcard = createMockDist(join(dir, "wildcard"), {
      headersContent:
        "/*\n  Content-Security-Policy: connect-src 'self' https://*.supabase.co wss://*.supabase.co;\n",
      jsContent: `const url = "https://${VALID_SUPABASE_HOST}";`,
    });
    assert.throws(
      () =>
        tightenDistHeadersAndVerifyHost({
          distDir: distWildcard,
          supabaseUrl: VALID_SUPABASE_URL,
        }),
      /Wildcard \*\.supabase\.co remained/,
    );

    const distNoHost = createMockDist(join(dir, "nohost"), {
      headersContent:
        "/*\n  Content-Security-Policy: connect-src 'self' https://*.supabase.co;\n",
      jsContent: 'const url = "https://other.example.com";',
    });
    assert.throws(
      () =>
        tightenDistHeadersAndVerifyHost({
          distDir: distNoHost,
          supabaseUrl: VALID_SUPABASE_URL,
        }),
      /Built JS assets do not contain configured Supabase host/,
    );

    const distHttp = createMockDist(join(dir, "http"), {
      headersContent:
        "/*\n  Content-Security-Policy: connect-src 'self' https://*.supabase.co;\n",
      jsContent: `const url = "http://${VALID_SUPABASE_HOST}";`,
    });
    assert.throws(
      () =>
        tightenDistHeadersAndVerifyHost({
          distDir: distHttp,
          supabaseUrl: `http://${VALID_SUPABASE_HOST}`,
        }),
      /must use https: protocol/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("validateExtensionArtifactFile enforces PUBLIC_OPEN_EXTENSION_IDS allowlist and 25 MiB ceiling", () => {
  assert.deepEqual(
    validateExtensionArtifactFile("dict-javi-core-1.0.0.json.gz", 1024),
    { packId: "dict-javi-core", ext: ".json.gz" },
  );
  assert.deepEqual(
    validateExtensionArtifactFile("tokenizer-wasm-1.0.0.tar", 2048),
    { packId: "tokenizer-wasm", ext: ".tar" },
  );
  assert.deepEqual(
    validateExtensionArtifactFile(
      "kanjivg-n4.json.gz",
      CLOUDFLARE_MAX_ASSET_BYTES,
    ),
    { packId: "kanjivg-n4", ext: ".json.gz" },
  );

  assert.throws(
    () => validateExtensionArtifactFile("audio-n4-exams-1.0.0.tar", 1024),
    /not in PUBLIC_OPEN_EXTENSION_IDS/,
  );
  assert.throws(
    () => validateExtensionArtifactFile("audio-n4-vocab-nemo-1.0.0.tar", 1024),
    /VOICEVOX\/Nemo/,
  );
  assert.throws(
    () => validateExtensionArtifactFile("voicevox-n4-1.0.0.tar", 1024),
    /VOICEVOX\/Nemo/,
  );
  assert.throws(
    () => validateExtensionArtifactFile("unknown-pack-1.0.0.json.gz", 1024),
    /not in PUBLIC_OPEN_EXTENSION_IDS/,
  );
  assert.throws(
    () => validateExtensionArtifactFile("dict-javi-core-1.0.0.zip", 1024),
    /unsupported file type/,
  );
  assert.throws(
    () =>
      validateExtensionArtifactFile(
        "dict-javi-core-1.0.0.json.gz",
        CLOUDFLARE_MAX_ASSET_BYTES + 1,
      ),
    /must be an integer in \[1,/,
  );
  assert.throws(
    () => validateExtensionArtifactFile("dict-javi-core-1.0.0.json.gz", 0),
    /must be an integer in \[1,/,
  );
  assert.throws(
    () => validateExtensionArtifactFile("dict-javi-core-1.0.0.json.gz", 12.5),
    /must be an integer in \[1,/,
  );
});

test("validateAndStageExtensions stages valid files and rejects symlinks or subdirectories", () => {
  const dir = makeTempDir("deploy-personal-ext-");
  try {
    const srcOk = join(dir, "ext-ok");
    const distDir = join(dir, "dist");
    mkdirSync(srcOk, { recursive: true });
    mkdirSync(distDir, { recursive: true });
    writeFileSync(join(srcOk, "dict-javi-core-1.0.0.json.gz"), "stub-dict");
    writeFileSync(join(srcOk, "tokenizer-wasm-1.0.0.tar"), "stub-tok");

    const staged = validateAndStageExtensions({
      extensionsDir: srcOk,
      distDir,
    });
    assert.deepEqual(staged.stagedFiles, [
      "dict-javi-core-1.0.0.json.gz",
      "tokenizer-wasm-1.0.0.tar",
    ]);
    assert.equal(
      existsSync(
        join(distDir, "packs", "extensions", "dict-javi-core-1.0.0.json.gz"),
      ),
      true,
    );

    const srcSubdir = join(dir, "ext-subdir");
    mkdirSync(join(srcSubdir, "nested"), { recursive: true });
    assert.throws(
      () =>
        validateAndStageExtensions({
          extensionsDir: srcSubdir,
          distDir,
        }),
      /only regular files are allowed/,
    );

    const srcSymlink = join(dir, "ext-symlink");
    mkdirSync(srcSymlink, { recursive: true });
    const targetFile = join(dir, "target.json.gz");
    writeFileSync(targetFile, "payload");
    let createdSymlink = false;
    try {
      symlinkSync(targetFile, join(srcSymlink, "dict-javi-core-1.0.0.json.gz"));
      createdSymlink = true;
    } catch {
      // Windows without Developer Mode / elevated symlink privilege
    }
    if (createdSymlink) {
      assert.throws(
        () =>
          validateAndStageExtensions({
            extensionsDir: srcSymlink,
            distDir,
          }),
        /symlinks are not allowed/,
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("C-08: deploy script never uses shell: true and invokes pnpm cleanly with paths containing spaces (zero DEP0190)", () => {
  const source = readFileSync(SCRIPT_PATH, "utf8");
  assert.equal(
    /shell\s*:\s*true/.test(source),
    false,
    "deploy-personal-web.mjs must never pass shell: true",
  );

  const dirWithSpaces = makeTempDir("deploy personal spaces ");
  try {
    const invocation = resolveCommandInvocation("pnpm", ["--version"]);
    const run = spawnSync(invocation.file, invocation.args, {
      cwd: dirWithSpaces,
      env: process.env,
      encoding: "utf8",
      shell: false,
    });
    assert.equal(run.error, undefined);
    assert.equal(run.status, 0);
    assert.match(run.stdout.trim(), /^\d+\.\d+\.\d+/);
    assert.equal(
      run.stderr.includes("DEP0190"),
      false,
      `Unexpected DEP0190 warning: ${run.stderr}`,
    );
  } finally {
    rmSync(dirWithSpaces, { recursive: true, force: true });
  }
});

test("C-05/C-06: runDeployPersonalWeb rejects --extensions-dir inside frontend/dist before running any build commands", async () => {
  const dir = makeTempDir("deploy-personal-selfdel-");
  try {
    const distDir = createMockDist(dir, {
      headersContent:
        "/*\n  Content-Security-Policy: connect-src 'self' https://*.supabase.co;\n",
      jsContent: `console.log("${VALID_SUPABASE_HOST}");`,
    });
    const overlappingDir = join(distDir, "packs", "extensions");
    mkdirSync(overlappingDir, { recursive: true });

    const calls = [];
    await assert.rejects(
      () =>
        runDeployPersonalWeb(["--extensions-dir", overlappingDir], {
          env: {
            VITE_SUPABASE_URL: VALID_SUPABASE_URL,
            VITE_SUPABASE_PUBLISHABLE_KEY: VALID_SUPABASE_KEY,
          },
          repoRoot: dir,
          runCommand: (command, args) => {
            calls.push(`${command} ${args.join(" ")}`);
          },
        }),
      /must not overlap/,
    );
    assert.equal(
      calls.length,
      0,
      "No build commands should execute when --extensions-dir overlaps frontend/dist",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("C-05: runDeployPersonalWeb always invokes lockfile-backed staging (both with and without --extensions-dir) and passes --worker-name", async () => {
  const dir = makeTempDir("deploy personal pipeline ");
  try {
    const env = {
      VITE_SUPABASE_URL: `  ${VALID_SUPABASE_URL}  `,
      VITE_SUPABASE_PUBLISHABLE_KEY: VALID_SUPABASE_KEY,
      EXPERIMENTAL_LEVELS: "n3",
    };

    // Case 1: without --extensions-dir (downloads via pinned lockfile), with --worker-name
    const distDir = createMockDist(dir, {
      headersContent:
        "/*\n  Content-Security-Policy: connect-src 'self' https://*.supabase.co;\n",
      jsContent: `console.log("${VALID_SUPABASE_HOST}");`,
    });
    const viteInventoryPath = join(
      dir,
      "frontend",
      ".vite-dist-inventory.json",
    );
    writeFileSync(viteInventoryPath, '{"files":[]}', "utf8");

    const calls = [];
    const stageCalls = [];
    const verifyCalls = [];
    const result = await runDeployPersonalWeb(
      ["--worker-name", "luyen-jlpt-personal"],
      {
        env,
        repoRoot: dir,
        runCommand: (command, args, opts) => {
          calls.push({ command, args: [...args], env: opts.env, cwd: opts.cwd });
        },
        stageExtensions: async (opts) => {
          stageCalls.push(opts);
          return {
            lockPath: opts.lockPath,
            extensionsDir: join(opts.destDir, "extensions"),
            indexPath: join(opts.destDir, "extensions-index.json"),
            headersPath: opts.headersPath,
            stagedFiles: ["dict-javi-core-1.0.0.json.gz"],
          };
        },
        verifyDeployed: async (opts) => {
          verifyCalls.push(opts);
          return {
            origin: "https://luyen-jlpt-personal.vanhuynh20050808.workers.dev",
            n4Version: "1.1.1",
            n3Version: "1.0.1",
            n4VocabCount: 1182,
            n3VocabCount: 900,
            n4ExamCount: 9,
          };
        },
      },
    );

    assert.equal(verifyCalls.length, 1);
    assert.equal(verifyCalls[0].workerName, "luyen-jlpt-personal");

    assert.equal(result.dryRun, false);
    assert.equal(result.keepPersonal, false);
    assert.equal(result.workerName, "luyen-jlpt-personal");
    assert.deepEqual(result.stagedFiles, ["dict-javi-core-1.0.0.json.gz"]);
    assert.equal(stageCalls.length, 1);
    assert.equal(stageCalls[0].localDir, undefined);
    assert.equal(
      stageCalls[0].lockPath,
      resolve(dir, "infra", "extensions-catalog.lock.json"),
    );
    assert.equal(
      Object.hasOwn(stageCalls[0].env, "EXPERIMENTAL_LEVELS"),
      false,
    );

    const summary = calls.map((c) => `${c.command} ${c.args.join(" ")}`);
    assert.equal(summary.length, 7);
    assert.equal(
      summary[0],
      "node infra/scripts/src/validate-web-env.mjs --production",
    );
    assert.equal(summary[1], "pnpm packs:build:personal");
    assert.equal(summary[2], "pnpm packs:verify:personal");
    assert.equal(summary[3], "pnpm --filter @luyen/frontend build");
    assert.equal(calls[3].env.PACK_PROFILE, "personal-study");
    assert.equal(calls[3].env.VITE_PACK_PROFILE, "personal-study");
    assert.equal(calls[3].env.VITE_SUPABASE_URL, VALID_SUPABASE_URL);
    assert.match(
      summary[4],
      /^pnpm --filter @luyen\/infra-scripts qa:real-packs --dir .* --verify-index .* --headers .*/,
    );
    assert.equal(
      summary[5],
      "pnpm dlx wrangler@4.14.4 deploy --name luyen-jlpt-personal",
    );
    assert.equal(summary[6], "pnpm packs:build");
    assert.equal(calls[6].env.PACK_PROFILE, "public-open");
    assert.equal(Object.hasOwn(calls[6].env, "EXPERIMENTAL_LEVELS"), false);
    assert.equal(
      existsSync(distDir),
      false,
      "finally must remove frontend/dist when --keep-personal is false",
    );
    assert.equal(
      existsSync(viteInventoryPath),
      false,
      "finally must remove frontend/.vite-dist-inventory.json when --keep-personal is false",
    );

    // Case 2: with real stageExtensionsFromLock + localDir containing spaces (--keep-personal preserves dist)
    createMockDist(dir, {
      headersContent:
        "/*\n  Content-Security-Policy: connect-src 'self' https://*.supabase.co;\n",
      jsContent: `console.log("${VALID_SUPABASE_HOST}");`,
    });
    const localExtDir = join(dir, "my extensions dir");
    mkdirSync(localExtDir, { recursive: true });
    const payloadBytes = Buffer.from("verified-kanjivg-payload", "utf8");
    writeFileSync(join(localExtDir, "kanjivg-n4-1.0.0.json.gz"), payloadBytes);
    const lockPath = join(dir, "infra", "extensions-catalog.lock.json");
    mkdirSync(dirname(lockPath), { recursive: true });
    writeFileSync(
      lockPath,
      JSON.stringify({
        schemaVersion: 1,
        repository: "VanHuynh205/Luyen-JLPT",
        releaseTag: "extensions-v1.0.0",
        packs: [
          {
            id: "kanjivg-n4",
            file: "kanjivg-n4-1.0.0.json.gz",
            version: "1.0.0",
            sizeBytes: payloadBytes.byteLength,
            sha256: createHash("sha256").update(payloadBytes).digest("hex"),
          },
        ],
      }),
      "utf8",
    );

    const realStageCalls = [];
    const realResult = await runDeployPersonalWeb(
      ["--extensions-dir", localExtDir, "--dry-run", "--keep-personal"],
      {
        env,
        repoRoot: dir,
        runCommand: (command, args) => {
          realStageCalls.push(`${command} ${args.join(" ")}`);
          const outIdx = args.indexOf("--out-index");
          if (outIdx !== -1 && args[outIdx + 1]) {
            writeFileSync(args[outIdx + 1], '{"schemaVersion":1,"packs":[]}\n', "utf8");
          }
        },
      },
    );
    assert.deepEqual(realResult.stagedFiles, ["kanjivg-n4-1.0.0.json.gz"]);
    assert.equal(
      existsSync(
        join(
          dir,
          "frontend",
          "dist",
          "packs",
          "extensions",
          "kanjivg-n4-1.0.0.json.gz",
        ),
      ),
      true,
    );
    assert.ok(
      realStageCalls.some((c) => c.includes("--out-index")),
      "stageExtensionsFromLock should invoke qa:real-packs --out-index",
    );
    assert.ok(
      realStageCalls.some((c) => c.includes("--verify-index")),
      "runDeployPersonalWeb should invoke qa:real-packs --verify-index",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runDeployPersonalWeb supports --dry-run, --keep-personal, and restores public-open on deploy failure", async () => {
  const dir = makeTempDir("deploy-personal-flags-");
  try {
    const env = {
      VITE_SUPABASE_URL: VALID_SUPABASE_URL,
      VITE_SUPABASE_PUBLISHABLE_KEY: VALID_SUPABASE_KEY,
    };

    const mockStage = async (opts) => ({
      lockPath: opts.lockPath,
      extensionsDir: join(opts.destDir, "extensions"),
      indexPath: join(opts.destDir, "extensions-index.json"),
      headersPath: opts.headersPath,
      stagedFiles: ["kanjivg-n4-1.0.0.json.gz"],
    });

    createMockDist(dir, {
      headersContent:
        "/*\n  Content-Security-Policy: connect-src 'self' https://*.supabase.co;\n",
      jsContent: `console.log("${VALID_SUPABASE_HOST}");`,
    });
    const dryCalls = [];
    await runDeployPersonalWeb(["--dry-run", "--keep-personal"], {
      env,
      repoRoot: dir,
      stageExtensions: mockStage,
      runCommand: (command, args) => {
        dryCalls.push(`${command} ${args.join(" ")}`);
      },
    });
    assert.equal(dryCalls.length, 5);
    assert.equal(
      dryCalls[0],
      "node infra/scripts/src/validate-web-env.mjs --production",
    );
    assert.equal(dryCalls[1], "pnpm packs:build:personal");
    assert.equal(dryCalls[2], "pnpm packs:verify:personal");
    assert.equal(dryCalls[3], "pnpm --filter @luyen/frontend build");
    assert.match(dryCalls[4], /qa:real-packs .*--verify-index/);

    createMockDist(dir, {
      headersContent:
        "/*\n  Content-Security-Policy: connect-src 'self' https://*.supabase.co;\n",
      jsContent: `console.log("${VALID_SUPABASE_HOST}");`,
    });
    const failCalls = [];
    await assert.rejects(
      () =>
        runDeployPersonalWeb([], {
          env,
          repoRoot: dir,
          stageExtensions: mockStage,
          runCommand: (command, args) => {
            const label = `${command} ${args.join(" ")}`;
            failCalls.push(label);
            if (label === "pnpm dlx wrangler@4.14.4 deploy") {
              throw new Error("Simulated wrangler failure");
            }
          },
        }),
      /Simulated wrangler failure/,
    );
    assert.equal(failCalls.at(-1), "pnpm packs:build");

    // Independent cleanup: locked/failing dist deletion must still remove inventory and restore public-open packs
    const distLocked = createMockDist(dir, {
      headersContent:
        "/*\n  Content-Security-Policy: connect-src 'self' https://*.supabase.co;\n",
      jsContent: `console.log("${VALID_SUPABASE_HOST}");`,
    });
    const inventoryPath = join(dir, "frontend", ".vite-dist-inventory.json");
    writeFileSync(inventoryPath, '{"files":[]}', "utf8");
    const lockedCalls = [];
    const removedPaths = [];
    await assert.rejects(
      () =>
        runDeployPersonalWeb(["--dry-run"], {
          env,
          repoRoot: dir,
          stageExtensions: mockStage,
          runCommand: (command, args) => {
            lockedCalls.push(`${command} ${args.join(" ")}`);
          },
          rmSyncImpl: (targetPath, opts) => {
            removedPaths.push(String(targetPath));
            if (resolve(String(targetPath)) === resolve(distLocked)) {
              throw new Error("EBUSY: dist directory locked");
            }
            rmSync(targetPath, opts);
          },
        }),
      /EBUSY: dist directory locked/,
    );
    assert.equal(lockedCalls.at(-1), "pnpm packs:build");
    assert.equal(
      existsSync(inventoryPath),
      false,
      "inventory file must still be deleted even when dist deletion fails",
    );
    assert.equal(removedPaths.length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("package.json exposes web:deploy:personal script", () => {
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8"));
  assert.equal(
    pkg.scripts["web:deploy:personal"],
    "node infra/scripts/src/deploy-personal-web.mjs",
  );
});

test("verifyDeployedPersonalWeb accepts valid personal-study worker and rejects HTML fallback, profile/exam/dist mismatch, or duplicate CORS header", async () => {
  const origin = "https://luyen-jlpt.vanhuynh20050808.workers.dev";
  const jsonResponse = (data, extraHeaders = {}) =>
    new Response(JSON.stringify(data), {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "access-control-allow-origin": "*",
        ...extraHeaders,
      },
    });

  const indexData = {
    profile: "personal-study",
    levels: [
      { level: "n4", version: "1.1.1", path: "n4/1.1.1", hasExams: true },
      { level: "n3", version: "1.0.1", path: "n3/1.0.1", hasExams: false },
    ],
  };
  const n4ManifestData = {
    level: "n4",
    version: "1.1.1",
    profile: "personal-study",
    counts: { vocabulary: 1182 },
  };
  const n3ManifestData = {
    level: "n3",
    version: "1.0.1",
    profile: "personal-study",
    counts: { vocabulary: 950 },
  };
  const examsData = {
    exams: Array.from({ length: 9 }, (_, i) => ({ id: `exam-${i + 1}` })),
  };

  const validMap = new Map([
    [`${origin}/packs/index.json`, () => jsonResponse(indexData)],
    [
      `${origin}/packs/n4/1.1.1/manifest.json`,
      () => jsonResponse(n4ManifestData),
    ],
    [
      `${origin}/packs/n3/1.0.1/manifest.json`,
      () => jsonResponse(n3ManifestData),
    ],
    [`${origin}/packs/n4/exams/index.json`, () => jsonResponse(examsData)],
  ]);

  const fetchFrom = (map) => async (url) => {
    const handler = map.get(String(url));
    if (!handler) return new Response("Not Found", { status: 404 });
    return handler();
  };

  const verified = await verifyDeployedPersonalWeb({
    workerName: "luyen-jlpt",
    retryDelayMs: 0,
    fetchImpl: fetchFrom(validMap),
  });
  assert.deepEqual(verified, {
    origin,
    n4Version: "1.1.1",
    n3Version: "1.0.1",
    n4VocabCount: 1182,
    n3VocabCount: 950,
    n4ExamCount: 9,
  });

  // Reject text/html SPA fallback on exams/index.json
  const htmlFallbackMap = new Map(validMap);
  htmlFallbackMap.set(
    `${origin}/packs/n4/exams/index.json`,
    () =>
      new Response("<!doctype html><html><body>SPA</body></html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
  );
  await assert.rejects(
    () =>
      verifyDeployedPersonalWeb({
        workerName: "luyen-jlpt",
        retryDelayMs: 0,
        fetchImpl: fetchFrom(htmlFallbackMap),
      }),
    /Expected application\/json/,
  );

  // Reject public-open profile mismatch on index.json
  const publicOpenMap = new Map(validMap);
  publicOpenMap.set(`${origin}/packs/index.json`, () =>
    jsonResponse({
      profile: "public-open",
      levels: [
        { level: "n4", version: "1.0.0", path: "n4/1.0.0", hasExams: false },
      ],
    }),
  );
  await assert.rejects(
    () =>
      verifyDeployedPersonalWeb({
        workerName: "luyen-jlpt",
        retryDelayMs: 0,
        fetchImpl: fetchFrom(publicOpenMap),
      }),
    /Expected profile "personal-study"/,
  );

  // (a) Reject wrong manifest.profile on n4 or n3
  const badN4ManifestMap = new Map(validMap);
  badN4ManifestMap.set(`${origin}/packs/n4/1.1.1/manifest.json`, () =>
    jsonResponse({
      level: "n4",
      version: "1.1.1",
      profile: "public-open",
      counts: { vocabulary: 1182 },
    }),
  );
  await assert.rejects(
    () =>
      verifyDeployedPersonalWeb({
        workerName: "luyen-jlpt",
        retryDelayMs: 0,
        fetchImpl: fetchFrom(badN4ManifestMap),
      }),
    /Expected manifest\.profile "personal-study"/,
  );

  const badN3ManifestMap = new Map(validMap);
  badN3ManifestMap.set(`${origin}/packs/n3/1.0.1/manifest.json`, () =>
    jsonResponse({ level: "n3", version: "1.0.1", counts: { vocabulary: 950 } }),
  );
  await assert.rejects(
    () =>
      verifyDeployedPersonalWeb({
        workerName: "luyen-jlpt",
        retryDelayMs: 0,
        fetchImpl: fetchFrom(badN3ManifestMap),
      }),
    /Expected manifest\.profile "personal-study"/,
  );

  // Reject manifest version mismatch (index 1.1.1 vs manifest 1.0.0)
  const mismatchedManifestVersionMap = new Map(validMap);
  mismatchedManifestVersionMap.set(
    `${origin}/packs/n4/1.1.1/manifest.json`,
    () =>
      jsonResponse({
        level: "n4",
        version: "1.0.0",
        profile: "personal-study",
        counts: { vocabulary: 1182 },
      }),
  );
  await assert.rejects(
    () =>
      verifyDeployedPersonalWeb({
        workerName: "luyen-jlpt",
        retryDelayMs: 0,
        fetchImpl: fetchFrom(mismatchedManifestVersionMap),
      }),
    /Expected n4 manifest identity n4\/1\.1\.1/,
  );

  // (b) Reject invalid exam item without non-empty string id
  const badExamEntryMap = new Map(validMap);
  badExamEntryMap.set(`${origin}/packs/n4/exams/index.json`, () =>
    jsonResponse({
      exams: [
        ...Array.from({ length: 8 }, (_, i) => ({ id: `exam-${i + 1}` })),
        { id: "   " },
      ],
    }),
  );
  await assert.rejects(
    () =>
      verifyDeployedPersonalWeb({
        workerName: "luyen-jlpt",
        retryDelayMs: 0,
        fetchImpl: fetchFrom(badExamEntryMap),
      }),
    /Invalid exam entry/,
  );

  // (c) Verify exact distDir match and reject mismatch
  const distRoot = makeTempDir("verify-deployed-dist-");
  try {
    mkdirSync(join(distRoot, "packs", "n4", "1.1.1"), { recursive: true });
    mkdirSync(join(distRoot, "packs", "n3", "1.0.1"), { recursive: true });
    mkdirSync(join(distRoot, "packs", "n4", "exams"), { recursive: true });
    writeFileSync(
      join(distRoot, "packs", "index.json"),
      JSON.stringify(indexData),
    );
    writeFileSync(
      join(distRoot, "packs", "n4", "1.1.1", "manifest.json"),
      JSON.stringify(n4ManifestData),
    );
    writeFileSync(
      join(distRoot, "packs", "n3", "1.0.1", "manifest.json"),
      JSON.stringify(n3ManifestData),
    );
    writeFileSync(
      join(distRoot, "packs", "n4", "exams", "index.json"),
      JSON.stringify(examsData),
    );

    await verifyDeployedPersonalWeb({
      workerName: "luyen-jlpt",
      retryDelayMs: 0,
      distDir: distRoot,
      fetchImpl: fetchFrom(validMap),
    });

    // Mismatching exam IDs against built distDir
    const staleExamsMap = new Map(validMap);
    staleExamsMap.set(`${origin}/packs/n4/exams/index.json`, () =>
      jsonResponse({
        exams: Array.from({ length: 9 }, (_, i) => ({
          id: `stale-exam-${i + 1}`,
        })),
      }),
    );
    await assert.rejects(
      () =>
        verifyDeployedPersonalWeb({
          workerName: "luyen-jlpt",
          retryDelayMs: 0,
          distDir: distRoot,
          fetchImpl: fetchFrom(staleExamsMap),
        }),
      /Deployed N4 exam IDs mismatch/,
    );
  } finally {
    rmSync(distRoot, { recursive: true, force: true });
  }

  // (d) Reject duplicate Access-Control-Allow-Origin: *, * and missing CORS header
  const dupCorsMap = new Map(validMap);
  dupCorsMap.set(`${origin}/packs/n4/exams/index.json`, () =>
    jsonResponse(examsData, { "access-control-allow-origin": "*, *" }),
  );
  await assert.rejects(
    () =>
      verifyDeployedPersonalWeb({
        workerName: "luyen-jlpt",
        retryDelayMs: 0,
        fetchImpl: fetchFrom(dupCorsMap),
      }),
    /Expected Access-Control-Allow-Origin "\*"/,
  );

  const missingCorsMap = new Map(validMap);
  missingCorsMap.set(
    `${origin}/packs/n4/exams/index.json`,
    () =>
      new Response(JSON.stringify(examsData), {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8" },
      }),
  );
  await assert.rejects(
    () =>
      verifyDeployedPersonalWeb({
        workerName: "luyen-jlpt",
        retryDelayMs: 0,
        fetchImpl: fetchFrom(missingCorsMap),
      }),
    /Expected Access-Control-Allow-Origin "\*"/,
  );
});
