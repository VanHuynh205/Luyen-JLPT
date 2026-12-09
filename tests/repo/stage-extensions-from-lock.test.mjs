import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  ALLOWED_RELEASE_HOSTS,
  CLOUDFLARE_MAX_ASSET_BYTES,
  MAX_REDIRECT_HOPS,
  assertAllowedReleaseUrl,
  assertDisjointPaths,
  buildReleaseAssetUrl,
  parseStageArgs,
  readResponseWithByteLimit,
  resolvePnpmInvocation,
  sha256Hex,
  stageExtensionsFromLock,
  validateExtensionsLock,
  validateLockPackEntry,
  verifyPackBytes,
} from "../../infra/scripts/src/stage-extensions-from-lock.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const REPO_LOCK_PATH = resolve(
  REPO_ROOT,
  "infra",
  "extensions-catalog.lock.json",
);
const STAGE_SCRIPT_URL = pathToFileURL(
  resolve(REPO_ROOT, "infra", "scripts", "src", "stage-extensions-from-lock.mjs"),
).href;

function makeTempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function makePackEntry(overrides = {}) {
  const payload = Buffer.from('{"version":"1.0.0"}\n', "utf8");
  return {
    id: "pitch-n4",
    file: "pitch-n4-1.0.0.json",
    version: "1.0.0",
    sizeBytes: payload.byteLength,
    sha256: sha256Hex(payload),
    ...overrides,
  };
}

function makeLock(overrides = {}) {
  return {
    schemaVersion: 1,
    repository: "VanHuynh205/Luyen-JLPT",
    releaseTag: "extensions-v1.0.0",
    packs: [makePackEntry()],
    ...overrides,
  };
}

test("repo infra/extensions-catalog.lock.json passes fail-closed lockfile validation with 8 packs", () => {
  const raw = JSON.parse(readFileSync(REPO_LOCK_PATH, "utf8"));
  const lock = validateExtensionsLock(raw);
  assert.equal(lock.schemaVersion, 1);
  assert.equal(lock.repository, "VanHuynh205/Luyen-JLPT");
  assert.equal(lock.releaseTag, "extensions-v1.0.0");
  assert.equal(lock.packs.length, 8);
});

test("parseStageArgs parses supported flags and rejects unknown or missing values", () => {
  assert.deepEqual(parseStageArgs([]), {
    lockPath: undefined,
    destDir: undefined,
    localDir: undefined,
    headersPath: undefined,
  });
  assert.deepEqual(
    parseStageArgs([
      "--lock",
      "a/lock.json",
      "--dest=b/packs",
      "--local-dir",
      "c/local",
      "--headers=d/_headers",
    ]),
    {
      lockPath: "a/lock.json",
      destDir: "b/packs",
      localDir: "c/local",
      headersPath: "d/_headers",
    },
  );
  assert.throws(() => parseStageArgs(["--unknown"]), /Unknown CLI argument/);
  assert.throws(() => parseStageArgs(["--dest"]), /Missing value for flag/);
  assert.throws(() => parseStageArgs(["--lock="]), /Missing value for flag/);
});

test("validateExtensionsLock rejects invalid schema, non-public ids, unsafe filenames, and >25 MiB sizes", () => {
  assert.throws(
    () => validateExtensionsLock(makeLock({ schemaVersion: 2 })),
    /schemaVersion/,
  );
  assert.throws(
    () => validateExtensionsLock(makeLock({ repository: "bad/repo/extra" })),
    /repository/,
  );
  for (const badRepo of ["./repo", "../repo", "owner/.", "owner/..", "owner/a..b"]) {
    assert.throws(
      () => validateExtensionsLock(makeLock({ repository: badRepo })),
      /repository/,
      `expected dot-segment rejection for repository "${badRepo}"`,
    );
  }
  assert.throws(
    () => validateExtensionsLock(makeLock({ releaseTag: "../v1" })),
    /releaseTag/,
  );
  assert.throws(
    () => validateExtensionsLock(makeLock({ releaseTag: "." })),
    /releaseTag/,
  );
  assert.throws(
    () => validateExtensionsLock(makeLock({ packs: [] })),
    /non-empty array/,
  );

  // Duplicate pack ID
  assert.throws(
    () =>
      validateExtensionsLock(
        makeLock({ packs: [makePackEntry(), makePackEntry()] }),
      ),
    /duplicate pack id/,
  );

  // Disallowed pack ID (audio-n4-exams)
  assert.throws(
    () =>
      validateLockPackEntry(
        makePackEntry({
          id: "audio-n4-exams",
          file: "audio-n4-exams-1.0.0.tar",
        }),
        0,
      ),
    /not in PUBLIC_OPEN_EXTENSION_IDS/,
  );

  // Unsafe filenames: traversal, nested slash, unsupported ext, uppercase
  for (const badFile of [
    "../pitch-n4-1.0.0.json",
    "sub/pitch-n4-1.0.0.json",
    "pitch-n4-1.0.0.zip",
    "Pitch-n4-1.0.0.json",
    "pitch-n4-1.0.0..json",
  ]) {
    assert.throws(
      () => validateLockPackEntry(makePackEntry({ file: badFile }), 0),
      /unsafe filename/,
      `expected unsafe filename rejection for ${badFile}`,
    );
  }

  // Mismatched id-version prefix or extra dot segments
  assert.throws(
    () =>
      validateLockPackEntry(
        makePackEntry({ id: "pitch-n4", file: "pitch-n3-1.0.0.json.gz" }),
        0,
      ),
    /must exactly match "pitch-n4-1\.0\.0\.\(json\.gz\|json\|tar\)"/,
  );
  assert.throws(
    () =>
      validateLockPackEntry(
        makePackEntry({ id: "pitch-n4", file: "pitch-n4-1.0.0.extra.json" }),
        0,
      ),
    /must exactly match "pitch-n4-1\.0\.0\.\(json\.gz\|json\|tar\)"/,
  );

  // Size > 25 MiB cap or <= 0
  assert.throws(
    () =>
      validateLockPackEntry(
        makePackEntry({ sizeBytes: CLOUDFLARE_MAX_ASSET_BYTES + 1 }),
        0,
      ),
    /sizeBytes/,
  );
  assert.throws(
    () => validateLockPackEntry(makePackEntry({ sizeBytes: 0 }), 0),
    /sizeBytes/,
  );

  // Invalid sha256 (uppercase or wrong length)
  assert.throws(
    () => validateLockPackEntry(makePackEntry({ sha256: "A".repeat(64) }), 0),
    /sha256/,
  );
  assert.throws(
    () => validateLockPackEntry(makePackEntry({ sha256: "abc123" }), 0),
    /sha256/,
  );
});

test("verifyPackBytes rejects size mismatch, >25 MiB, and SHA-256 mismatch", () => {
  const bytes = Buffer.from("hello-pack", "utf8");
  const entry = {
    file: "pitch-n4-1.0.0.json.gz",
    sizeBytes: bytes.byteLength,
    sha256: sha256Hex(bytes),
  };

  assert.doesNotThrow(() => verifyPackBytes(bytes, entry));

  assert.throws(
    () => verifyPackBytes(bytes, { ...entry, sizeBytes: bytes.byteLength + 1 }),
    /size mismatch/,
  );
  assert.throws(
    () => verifyPackBytes(bytes, { ...entry, sha256: "0".repeat(64) }),
    /sha256 mismatch/,
  );
});

test("readResponseWithByteLimit rejects Content-Length and streamed responses exceeding maxBytes", async () => {
  const bigHeaderResp = new Response("small", {
    headers: { "content-length": String(CLOUDFLARE_MAX_ASSET_BYTES + 10) },
  });
  await assert.rejects(
    () =>
      readResponseWithByteLimit(
        bigHeaderResp,
        CLOUDFLARE_MAX_ASSET_BYTES,
        "pack.json.gz",
      ),
    /Content-Length .* exceeds maximum allowed/,
  );

  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(60));
      controller.enqueue(new Uint8Array(60));
      controller.close();
    },
  });
  const streamedResp = new Response(stream);
  await assert.rejects(
    () => readResponseWithByteLimit(streamedResp, 100, "pack.json.gz"),
    /streamed response exceeded maximum allowed/,
  );
});

test("assertDisjointPaths and stageExtensionsFromLock reject --local-dir overlapping <dest>/extensions", async () => {
  const dir = makeTempDir("stage-ext-overlap-");
  try {
    const destDir = join(dir, "dist", "packs");
    const destExtensions = join(destDir, "extensions");
    const nestedInside = join(destExtensions, "nested");
    mkdirSync(nestedInside, { recursive: true });

    const headersPath = join(dir, "_headers");
    const lockPath = join(dir, "lock.json");
    writeFileSync(
      headersPath,
      "/*\n  Content-Security-Policy: connect-src 'self';\n",
    );

    const payload = Buffer.from('{"version":"1.0.0"}\n', "utf8");
    writeFileSync(join(destExtensions, "pitch-n4-1.0.0.json"), payload);
    writeFileSync(
      lockPath,
      JSON.stringify(
        makeLock({
          packs: [
            {
              id: "pitch-n4",
              file: "pitch-n4-1.0.0.json",
              version: "1.0.0",
              sizeBytes: payload.byteLength,
              sha256: sha256Hex(payload),
            },
          ],
        }),
      ),
    );

    // Equal path
    await assert.rejects(
      () =>
        stageExtensionsFromLock({
          repoRoot: dir,
          lockPath,
          destDir,
          localDir: destExtensions,
          headersPath,
          runCommand: () => {},
        }),
      /overlaps/,
    );
    // Source file must remain untouched (no self-deletion!)
    assert.equal(existsSync(join(destExtensions, "pitch-n4-1.0.0.json")), true);

    // Parent of <dest>/extensions
    await assert.rejects(
      () =>
        stageExtensionsFromLock({
          repoRoot: dir,
          lockPath,
          destDir,
          localDir: destDir,
          headersPath,
          runCommand: () => {},
        }),
      /overlaps/,
    );

    // Child inside <dest>/extensions
    await assert.rejects(
      () =>
        stageExtensionsFromLock({
          repoRoot: dir,
          lockPath,
          destDir,
          localDir: nestedInside,
          headersPath,
          runCommand: () => {},
        }),
      /overlaps/,
    );

    // Child inside <dest>/extensions whose name starts with ".." (e.g. "..backup")
    const dotdotBackupChild = join(destExtensions, "..backup");
    mkdirSync(dotdotBackupChild, { recursive: true });
    await assert.rejects(
      () =>
        stageExtensionsFromLock({
          repoRoot: dir,
          lockPath,
          destDir,
          localDir: dotdotBackupChild,
          headersPath,
          runCommand: () => {},
        }),
      /overlaps/,
    );

    // Case-insensitive overlap check on win32
    assert.throws(
      () =>
        assertDisjointPaths(
          "C:\\Temp\\Packs\\Extensions",
          "c:\\temp\\packs\\extensions",
          "--local-dir",
          "<dest>/extensions",
          "win32",
        ),
      /overlaps/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("stageExtensionsFromLock stages into sibling temp dir, runs qa:real-packs, and atomically swaps", async () => {
  const dir = makeTempDir("stage-ext-local-ok-");
  try {
    const localDir = join(dir, "local-packs");
    const destDir = join(dir, "frontend", "dist", "packs");
    const headersPath = join(dir, "frontend", "dist", "_headers");
    const lockPath = join(dir, "infra", "extensions-catalog.lock.json");

    mkdirSync(localDir, { recursive: true });
    mkdirSync(dirname(headersPath), { recursive: true });
    mkdirSync(dirname(lockPath), { recursive: true });

    const payload1 = Buffer.from('{"version":"1.0.0","entries":[]}\n', "utf8");
    const payload2 = Buffer.from('{"version":"1.0.0","kanji":[]}\n', "utf8");
    writeFileSync(join(localDir, "pitch-n4-1.0.0.json"), payload1);
    writeFileSync(join(localDir, "kanjivg-n4-1.0.0.json"), payload2);
    writeFileSync(
      headersPath,
      "/*\n  Content-Security-Policy: connect-src 'self';\n",
      "utf8",
    );

    const lock = makeLock({
      packs: [
        {
          id: "pitch-n4",
          file: "pitch-n4-1.0.0.json",
          version: "1.0.0",
          sizeBytes: payload1.byteLength,
          sha256: sha256Hex(payload1),
        },
        {
          id: "kanjivg-n4",
          file: "kanjivg-n4-1.0.0.json",
          version: "1.0.0",
          sizeBytes: payload2.byteLength,
          sha256: sha256Hex(payload2),
        },
      ],
    });
    writeFileSync(lockPath, JSON.stringify(lock, null, 2), "utf8");

    const calls = [];
    const result = await stageExtensionsFromLock({
      repoRoot: dir,
      lockPath,
      destDir,
      localDir,
      headersPath,
      runCommand: (command, args, opts) => {
        calls.push({ command, args: [...args], opts });
        const dirIdx = args.indexOf("--dir");
        const outIdx = args.indexOf("--out-index");
        const qaDir = args[dirIdx + 1];
        const qaOutIndex = args[outIdx + 1];
        // QA runs against the sibling temp directory before atomic swap
        assert.notEqual(qaDir, join(destDir, "extensions"));
        assert.equal(existsSync(join(qaDir, "pitch-n4-1.0.0.json")), true);
        assert.equal(existsSync(join(destDir, "extensions")), false);
        writeFileSync(qaOutIndex, '{"version":"1.0.0","packs":[]}\n', "utf8");
      },
    });

    assert.deepEqual(result.stagedFiles, [
      "pitch-n4-1.0.0.json",
      "kanjivg-n4-1.0.0.json",
    ]);
    assert.equal(
      existsSync(join(destDir, "extensions", "pitch-n4-1.0.0.json")),
      true,
    );
    assert.equal(
      existsSync(join(destDir, "extensions", "kanjivg-n4-1.0.0.json")),
      true,
    );
    assert.equal(existsSync(join(destDir, "extensions-index.json")), true);
    // No leftover temp directories
    const leftoverTmp = readdirSync(destDir).filter((name) =>
      name.startsWith(".stage-extensions-tmp-"),
    );
    assert.deepEqual(leftoverTmp, []);

    assert.equal(calls.length, 1);
    assert.equal(calls[0].command, "pnpm");
    assert.equal(calls[0].opts.env.PACK_PROFILE, "public-open");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("stageExtensionsFromLock preserves pre-existing staged files when QA fails", async () => {
  const dir = makeTempDir("stage-ext-atomic-rollback-");
  try {
    const localDir = join(dir, "local-packs");
    const destDir = join(dir, "dist", "packs");
    const existingExtDir = join(destDir, "extensions");
    const existingIndexPath = join(destDir, "extensions-index.json");
    const headersPath = join(dir, "_headers");
    const lockPath = join(dir, "lock.json");

    mkdirSync(localDir, { recursive: true });
    mkdirSync(existingExtDir, { recursive: true });
    writeFileSync(join(existingExtDir, "keep-me.json"), "original");
    writeFileSync(existingIndexPath, '{"original":true}');
    writeFileSync(
      headersPath,
      "/*\n  Content-Security-Policy: connect-src 'self';\n",
    );

    const payload = Buffer.from('{"version":"1.0.0"}\n', "utf8");
    writeFileSync(join(localDir, "pitch-n4-1.0.0.json"), payload);
    writeFileSync(
      lockPath,
      JSON.stringify(
        makeLock({
          packs: [
            {
              id: "pitch-n4",
              file: "pitch-n4-1.0.0.json",
              version: "1.0.0",
              sizeBytes: payload.byteLength,
              sha256: sha256Hex(payload),
            },
          ],
        }),
      ),
    );

    await assert.rejects(
      () =>
        stageExtensionsFromLock({
          repoRoot: dir,
          lockPath,
          destDir,
          localDir,
          headersPath,
          runCommand: () => {
            throw new Error("Simulated qa:real-packs failure");
          },
        }),
      /Simulated qa:real-packs failure/,
    );

    assert.equal(
      readFileSync(join(existingExtDir, "keep-me.json"), "utf8"),
      "original",
    );
    assert.equal(
      readFileSync(existingIndexPath, "utf8"),
      '{"original":true}',
    );
    const leftoverTmp = readdirSync(destDir).filter((name) =>
      name.startsWith(".stage-extensions-tmp-"),
    );
    assert.deepEqual(leftoverTmp, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("stageExtensionsFromLock rolls back BOTH packs dir and index file when index swap fails", async () => {
  const dir = makeTempDir("stage-ext-two-phase-rollback-");
  try {
    const localDir = join(dir, "local-packs");
    const destDir = join(dir, "dist", "packs");
    const existingExtDir = join(destDir, "extensions");
    const existingIndexPath = join(destDir, "extensions-index.json");
    const headersPath = join(dir, "_headers");
    const lockPath = join(dir, "lock.json");

    mkdirSync(localDir, { recursive: true });
    mkdirSync(existingExtDir, { recursive: true });
    writeFileSync(join(existingExtDir, "old-pack.json"), "old-pack-content");
    writeFileSync(existingIndexPath, '{"version":"0.9.0","packs":[]}');
    writeFileSync(
      headersPath,
      "/*\n  Content-Security-Policy: connect-src 'self';\n",
    );

    const payload = Buffer.from('{"version":"1.0.0"}\n', "utf8");
    writeFileSync(join(localDir, "pitch-n4-1.0.0.json"), payload);
    writeFileSync(
      lockPath,
      JSON.stringify(
        makeLock({
          packs: [
            {
              id: "pitch-n4",
              file: "pitch-n4-1.0.0.json",
              version: "1.0.0",
              sizeBytes: payload.byteLength,
              sha256: sha256Hex(payload),
            },
          ],
        }),
      ),
    );

    await assert.rejects(
      () =>
        stageExtensionsFromLock({
          repoRoot: dir,
          lockPath,
          destDir,
          localDir,
          headersPath,
          runCommand: (_cmd, args) => {
            const outIdx = args.indexOf("--out-index");
            writeFileSync(
              args[outIdx + 1],
              '{"version":"1.0.0","packs":[{"id":"pitch-n4"}]}',
            );
          },
          renameImpl: (src, dst) => {
            if (dst === existingIndexPath && !src.includes("prev-extensions-index")) {
              throw new Error("Simulated EBUSY swapping extensions-index.json");
            }
            return renameSync(src, dst);
          },
        }),
      /Simulated EBUSY swapping extensions-index\.json/,
    );

    // BOTH previous packs directory and previous index file must be fully restored!
    assert.equal(
      readFileSync(join(existingExtDir, "old-pack.json"), "utf8"),
      "old-pack-content",
    );
    assert.equal(
      existsSync(join(existingExtDir, "pitch-n4-1.0.0.json")),
      false,
    );
    assert.equal(
      readFileSync(existingIndexPath, "utf8"),
      '{"version":"0.9.0","packs":[]}',
    );
    const leftoverTmp = readdirSync(destDir).filter((name) =>
      name.startsWith(".stage-extensions-tmp-"),
    );
    assert.deepEqual(leftoverTmp, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("stageExtensionsFromLock rejects missing tmpIndexPath fail-closed before touching existing outputs", async () => {
  const dir = makeTempDir("stage-ext-missing-index-");
  try {
    const localDir = join(dir, "local-packs");
    const destDir = join(dir, "dist", "packs");
    const existingExtDir = join(destDir, "extensions");
    const existingIndexPath = join(destDir, "extensions-index.json");
    const headersPath = join(dir, "_headers");
    const lockPath = join(dir, "lock.json");

    mkdirSync(localDir, { recursive: true });
    mkdirSync(existingExtDir, { recursive: true });
    writeFileSync(join(existingExtDir, "keep.json"), "keep-me");
    writeFileSync(existingIndexPath, '{"keep":true}');
    writeFileSync(
      headersPath,
      "/*\n  Content-Security-Policy: connect-src 'self';\n",
    );

    const payload = Buffer.from('{"version":"1.0.0"}\n', "utf8");
    writeFileSync(join(localDir, "pitch-n4-1.0.0.json"), payload);
    writeFileSync(
      lockPath,
      JSON.stringify(
        makeLock({
          packs: [
            {
              id: "pitch-n4",
              file: "pitch-n4-1.0.0.json",
              version: "1.0.0",
              sizeBytes: payload.byteLength,
              sha256: sha256Hex(payload),
            },
          ],
        }),
      ),
    );

    await assert.rejects(
      () =>
        stageExtensionsFromLock({
          repoRoot: dir,
          lockPath,
          destDir,
          localDir,
          headersPath,
          // Deliberately does NOT write --out-index file
          runCommand: () => {},
        }),
      /Staged extensions-index\.json is missing/,
    );

    assert.equal(readFileSync(join(existingExtDir, "keep.json"), "utf8"), "keep-me");
    assert.equal(readFileSync(existingIndexPath, "utf8"), '{"keep":true}');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("stageExtensionsFromLock preserves tmpRoot backups and reports path when rollback restore throws EBUSY", async () => {
  const dir = makeTempDir("stage-ext-preserve-backup-");
  try {
    const localDir = join(dir, "local-packs");
    const destDir = join(dir, "dist", "packs");
    const existingExtDir = join(destDir, "extensions");
    const existingIndexPath = join(destDir, "extensions-index.json");
    const headersPath = join(dir, "_headers");
    const lockPath = join(dir, "lock.json");

    mkdirSync(localDir, { recursive: true });
    mkdirSync(existingExtDir, { recursive: true });
    writeFileSync(join(existingExtDir, "precious.json"), "precious-data");
    writeFileSync(existingIndexPath, '{"version":"0.9.0","packs":[]}');
    writeFileSync(
      headersPath,
      "/*\n  Content-Security-Policy: connect-src 'self';\n",
    );

    const payload = Buffer.from('{"version":"1.0.0"}\n', "utf8");
    writeFileSync(join(localDir, "pitch-n4-1.0.0.json"), payload);
    writeFileSync(
      lockPath,
      JSON.stringify(
        makeLock({
          packs: [
            {
              id: "pitch-n4",
              file: "pitch-n4-1.0.0.json",
              version: "1.0.0",
              sizeBytes: payload.byteLength,
              sha256: sha256Hex(payload),
            },
          ],
        }),
      ),
    );

    let thrownError;
    try {
      await stageExtensionsFromLock({
        repoRoot: dir,
        lockPath,
        destDir,
        localDir,
        headersPath,
        runCommand: (_cmd, args) => {
          const outIdx = args.indexOf("--out-index");
          writeFileSync(args[outIdx + 1], '{"version":"1.0.0","packs":[]}');
        },
        renameImpl: (src, dst) => {
          // Fail moving new index into place, AND fail restoring backup index/extensions
          if (dst === existingIndexPath) {
            throw new Error("Simulated EBUSY on extensions-index.json");
          }
          if (src.includes("prev-extensions") && dst === existingExtDir) {
            throw new Error("Simulated EBUSY restoring prev-extensions");
          }
          return renameSync(src, dst);
        },
      });
    } catch (err) {
      thrownError = err;
    }

    assert.ok(thrownError instanceof Error);
    assert.match(thrownError.message, /rollback also failed/i);
    assert.match(thrownError.message, /Preserved backups in /);

    // tmpRoot must still exist with the preserved backups!
    const preservedDirs = readdirSync(destDir).filter((name) =>
      name.startsWith(".stage-extensions-tmp-"),
    );
    assert.equal(preservedDirs.length, 1);
    const preservedRoot = join(destDir, preservedDirs[0]);
    assert.ok(thrownError.message.includes(preservedRoot));
    assert.equal(
      readFileSync(
        join(preservedRoot, "prev-extensions", "precious.json"),
        "utf8",
      ),
      "precious-data",
    );
    assert.equal(
      readFileSync(join(preservedRoot, "prev-extensions-index.json"), "utf8"),
      '{"version":"0.9.0","packs":[]}',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("stageExtensionsFromLock handles paths with spaces and invokes pnpm without DEP0190", async () => {
  const dir = makeTempDir("stage ext with spaces ");
  try {
    const localDir = join(dir, "my local packs");
    const destDir = join(dir, "my dist", "packs dir");
    const headersPath = join(dir, "my headers", "_headers");
    const lockPath = join(dir, "my lock", "extensions-catalog.lock.json");

    mkdirSync(localDir, { recursive: true });
    mkdirSync(dirname(headersPath), { recursive: true });
    mkdirSync(dirname(lockPath), { recursive: true });

    const payload = Buffer.from('{"version":"1.0.0"}\n', "utf8");
    writeFileSync(join(localDir, "pitch-n4-1.0.0.json"), payload);
    writeFileSync(
      headersPath,
      "/*\n  Content-Security-Policy: connect-src 'self';\n",
    );
    writeFileSync(
      lockPath,
      JSON.stringify(
        makeLock({
          packs: [
            {
              id: "pitch-n4",
              file: "pitch-n4-1.0.0.json",
              version: "1.0.0",
              sizeBytes: payload.byteLength,
              sha256: sha256Hex(payload),
            },
          ],
        }),
      ),
    );

    const res = await stageExtensionsFromLock({
      repoRoot: dir,
      lockPath,
      destDir,
      localDir,
      headersPath,
      runCommand: (_command, args) => {
        const outIdx = args.indexOf("--out-index");
        writeFileSync(args[outIdx + 1], '{"version":"1.0.0","packs":[]}\n');
      },
    });
    assert.equal(existsSync(join(res.extensionsDir, "pitch-n4-1.0.0.json")), true);
    assert.equal(existsSync(res.indexPath), true);

    // Verify defaultRunCommand invokes pnpm without shell:true / DEP0190 even under --throw-deprecation
    const resolved = resolvePnpmInvocation(process.env);
    assert.ok(resolved.command.length > 0);
    const probe = spawnSync(
      process.execPath,
      [
        "--throw-deprecation",
        "--input-type=module",
        "-e",
        `import { defaultRunCommand } from ${JSON.stringify(STAGE_SCRIPT_URL)}; defaultRunCommand("pnpm", ["--version"], { cwd: ${JSON.stringify(dir)}, env: process.env });`,
      ],
      { encoding: "utf8" },
    );
    assert.equal(probe.status, 0, `stderr: ${probe.stderr}`);
    assert.equal(probe.stderr.includes("DEP0190"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("stageExtensionsFromLock rejects SHA-256 mismatch and size mismatch in --local-dir and cleans up", async () => {
  const dir = makeTempDir("stage-ext-local-bad-");
  try {
    const localDir = join(dir, "local-packs");
    const destDir = join(dir, "dist", "packs");
    const headersPath = join(dir, "_headers");
    const lockPath = join(dir, "lock.json");

    mkdirSync(localDir, { recursive: true });
    writeFileSync(
      headersPath,
      "/*\n  Content-Security-Policy: connect-src 'self';\n",
    );

    const payload = Buffer.from("tampered-bytes", "utf8");
    writeFileSync(join(localDir, "pitch-n4-1.0.0.json"), payload);

    // SHA-256 mismatch
    writeFileSync(
      lockPath,
      JSON.stringify(
        makeLock({
          packs: [
            {
              id: "pitch-n4",
              file: "pitch-n4-1.0.0.json",
              version: "1.0.0",
              sizeBytes: payload.byteLength,
              sha256: "f".repeat(64),
            },
          ],
        }),
      ),
    );
    await assert.rejects(
      () =>
        stageExtensionsFromLock({
          repoRoot: dir,
          lockPath,
          destDir,
          localDir,
          headersPath,
          runCommand: () => {
            throw new Error("qa:real-packs should not run on hash mismatch");
          },
        }),
      /sha256 mismatch/,
    );
    assert.equal(existsSync(join(destDir, "extensions")), false);

    // Size mismatch
    writeFileSync(
      lockPath,
      JSON.stringify(
        makeLock({
          packs: [
            {
              id: "pitch-n4",
              file: "pitch-n4-1.0.0.json",
              version: "1.0.0",
              sizeBytes: payload.byteLength + 5,
              sha256: sha256Hex(payload),
            },
          ],
        }),
      ),
    );
    await assert.rejects(
      () =>
        stageExtensionsFromLock({
          repoRoot: dir,
          lockPath,
          destDir,
          localDir,
          headersPath,
          runCommand: () => {
            throw new Error("qa:real-packs should not run on size mismatch");
          },
        }),
      /size mismatch/,
    );
    assert.equal(existsSync(join(destDir, "extensions")), false);

    // Symlink rejection when OS allows creating symlinks
    const symlinkDir = join(dir, "local-symlink");
    mkdirSync(symlinkDir, { recursive: true });
    const targetFile = join(dir, "real-file.json");
    writeFileSync(targetFile, payload);
    let createdSymlink = false;
    try {
      symlinkSync(targetFile, join(symlinkDir, "pitch-n4-1.0.0.json"));
      createdSymlink = true;
    } catch {
      // Windows without symlink privilege
    }
    if (createdSymlink) {
      writeFileSync(
        lockPath,
        JSON.stringify(
          makeLock({
            packs: [
              {
                id: "pitch-n4",
                file: "pitch-n4-1.0.0.json",
                version: "1.0.0",
                sizeBytes: payload.byteLength,
                sha256: sha256Hex(payload),
              },
            ],
          }),
        ),
      );
      await assert.rejects(
        () =>
          stageExtensionsFromLock({
            repoRoot: dir,
            lockPath,
            destDir,
            localDir: symlinkDir,
            headersPath,
            runCommand: () => {},
          }),
        /symlinks are not allowed/,
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("stageExtensionsFromLock downloads from GitHub Release URL and enforces sha256/byte ceiling", async () => {
  const dir = makeTempDir("stage-ext-remote-");
  try {
    const destDir = join(dir, "dist", "packs");
    const headersPath = join(dir, "_headers");
    const lockPath = join(dir, "lock.json");
    writeFileSync(
      headersPath,
      "/*\n  Content-Security-Policy: connect-src 'self';\n",
    );

    const payload = Buffer.from('{"version":"1.0.0"}\n', "utf8");
    const pack = {
      id: "pitch-n4",
      file: "pitch-n4-1.0.0.json",
      version: "1.0.0",
      sizeBytes: payload.byteLength,
      sha256: sha256Hex(payload),
    };
    const lock = makeLock({ packs: [pack] });
    writeFileSync(lockPath, JSON.stringify(lock));

    const expectedUrl = buildReleaseAssetUrl({
      repository: lock.repository,
      releaseTag: lock.releaseTag,
      file: pack.file,
    });
    assert.equal(
      expectedUrl,
      "https://github.com/VanHuynh205/Luyen-JLPT/releases/download/extensions-v1.0.0/pitch-n4-1.0.0.json",
    );

    const fetchedUrls = [];
    const qaCalls = [];
    const res = await stageExtensionsFromLock({
      repoRoot: dir,
      lockPath,
      destDir,
      headersPath,
      fetchImpl: async (url) => {
        fetchedUrls.push(String(url));
        return new Response(payload, {
          status: 200,
          headers: { "content-length": String(payload.byteLength) },
        });
      },
      runCommand: (command, args) => {
        qaCalls.push(`${command} ${args.join(" ")}`);
        const outIdx = args.indexOf("--out-index");
        writeFileSync(args[outIdx + 1], '{"version":"1.0.0","packs":[]}\n');
      },
    });

    assert.deepEqual(fetchedUrls, [expectedUrl]);
    assert.deepEqual(res.stagedFiles, [pack.file]);
    assert.equal(qaCalls.length, 1);

    // Reject remote payload with wrong sha256 (leaves previously staged dir intact)
    const wrongPayload = Buffer.from('{"version":"9.9.9"}\n', "utf8");
    await assert.rejects(
      () =>
        stageExtensionsFromLock({
          repoRoot: dir,
          lockPath,
          destDir,
          headersPath,
          fetchImpl: async () => new Response(wrongPayload, { status: 200 }),
          runCommand: () => {},
        }),
      /sha256 mismatch/,
    );
    // Previously staged valid pack was NOT wiped by failed retry
    assert.equal(existsSync(join(destDir, "extensions", pack.file)), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("stageExtensionsFromLock enforces manual redirect allowlist, HTTPS, no credentials, timeout signal, and max 5 hops", async () => {
  assert.ok(ALLOWED_RELEASE_HOSTS.has("objects.githubusercontent.com"));
  assert.throws(
    () =>
      assertAllowedReleaseUrl(
        "http://objects.githubusercontent.com/file.json",
        "pack",
      ),
    /non-HTTPS/,
  );
  assert.throws(
    () =>
      assertAllowedReleaseUrl(
        "https://user:pass@objects.githubusercontent.com/file.json",
        "pack",
      ),
    /embedded credentials/,
  );
  assert.throws(
    () => assertAllowedReleaseUrl("https://evil.example.com/file.json", "pack"),
    /not in ALLOWED_RELEASE_HOSTS/,
  );

  const dir = makeTempDir("stage-ext-redirects-");
  try {
    const destDir = join(dir, "dist", "packs");
    const headersPath = join(dir, "_headers");
    const lockPath = join(dir, "lock.json");
    writeFileSync(
      headersPath,
      "/*\n  Content-Security-Policy: connect-src 'self';\n",
    );

    const payload = Buffer.from('{"version":"1.0.0"}\n', "utf8");
    const pack = {
      id: "pitch-n4",
      file: "pitch-n4-1.0.0.json",
      version: "1.0.0",
      sizeBytes: payload.byteLength,
      sha256: sha256Hex(payload),
    };
    writeFileSync(lockPath, JSON.stringify(makeLock({ packs: [pack] })));

    // 1. Valid 302 redirect to allowlisted objects.githubusercontent.com + verify manual mode & AbortSignal
    const seenCalls = [];
    const okRes = await stageExtensionsFromLock({
      repoRoot: dir,
      lockPath,
      destDir,
      headersPath,
      fetchImpl: async (url, init) => {
        seenCalls.push({ url: String(url), redirect: init?.redirect, hasSignal: init?.signal instanceof AbortSignal });
        if (seenCalls.length === 1) {
          return new Response(null, {
            status: 302,
            headers: {
              location:
                "https://objects.githubusercontent.com/github-production-release-asset/pitch-n4-1.0.0.json",
            },
          });
        }
        return new Response(payload, { status: 200 });
      },
      runCommand: (_cmd, args) => {
        const outIdx = args.indexOf("--out-index");
        writeFileSync(args[outIdx + 1], '{"version":"1.0.0","packs":[]}\n');
      },
    });
    assert.deepEqual(okRes.stagedFiles, [pack.file]);
    assert.equal(seenCalls.length, 2);
    assert.equal(seenCalls[0].redirect, "manual");
    assert.equal(seenCalls[0].hasSignal, true);
    assert.equal(
      seenCalls[1].url,
      "https://objects.githubusercontent.com/github-production-release-asset/pitch-n4-1.0.0.json",
    );

    // 2. Reject non-HTTPS redirect
    await assert.rejects(
      () =>
        stageExtensionsFromLock({
          repoRoot: dir,
          lockPath,
          destDir,
          headersPath,
          fetchImpl: async () =>
            new Response(null, {
              status: 302,
              headers: {
                location: "http://objects.githubusercontent.com/insecure.json",
              },
            }),
          runCommand: () => {},
        }),
      /non-HTTPS/,
    );

    // 3. Reject untrusted host redirect
    await assert.rejects(
      () =>
        stageExtensionsFromLock({
          repoRoot: dir,
          lockPath,
          destDir,
          headersPath,
          fetchImpl: async () =>
            new Response(null, {
              status: 302,
              headers: { location: "https://attacker.example/evil.json" },
            }),
          runCommand: () => {},
        }),
      /not in ALLOWED_RELEASE_HOSTS/,
    );

    // 4. Reject > MAX_REDIRECT_HOPS (5)
    let hops = 0;
    await assert.rejects(
      () =>
        stageExtensionsFromLock({
          repoRoot: dir,
          lockPath,
          destDir,
          headersPath,
          fetchImpl: async () => {
            hops += 1;
            return new Response(null, {
              status: 302,
              headers: {
                location: `https://release-assets.githubusercontent.com/hop-${hops}`,
              },
            });
          },
          runCommand: () => {},
        }),
      new RegExp(`exceeded maximum redirect hops \\(${MAX_REDIRECT_HOPS}\\)`),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
