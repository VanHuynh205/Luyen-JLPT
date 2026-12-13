import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const MAX_TOTAL_BYTES = 12 * 1024 * 1024;
const MAX_MOBILE_BYTES = 5 * 1024 * 1024;
const MAX_DIST_BYTES = 22_000_000;
const EXTERNAL_CDN_PATTERNS = [
  "polyhaven",
  "jsdelivr",
  "unpkg",
  "gstatic",
  "raw.githack",
  "cdn.",
];

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const publicAssetsDir = join(repoRoot, "frontend/public/assets/3d");
const distDir = join(repoRoot, "frontend/dist");
const distAssetsDir = join(repoRoot, "frontend/dist/assets/3d");
const manifestPath = join(publicAssetsDir, "asset-manifest.json");

function normalizeRel(filePath) {
  return filePath.replace(/\\/g, "/");
}

function walkFiles(dir, baseDir = dir) {
  if (!existsSync(dir)) return [];
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath, baseDir));
    } else if (entry.isFile()) {
      results.push(normalizeRel(relative(baseDir, fullPath)));
    }
  }
  return results.sort();
}

function sha256File(filePath) {
  const data = readFileSync(filePath);
  return {
    bytes: data.byteLength,
    sha256: createHash("sha256").update(data).digest("hex"),
  };
}

function measureDirBytes(dir) {
  if (!existsSync(dir)) return 0;
  let total = 0;
  for (const rel of walkFiles(dir)) {
    total += statSync(join(dir, rel)).size;
  }
  return total;
}

function verifyAssetDir(baseDir, label, entries, mobileOnly) {
  const errors = [];
  if (!existsSync(baseDir)) {
    errors.push(`${label}: directory does not exist (${baseDir})`);
    return { errors, totalBytes: 0 };
  }

  const expectedByPath = new Map();
  for (const entry of entries) {
    if (mobileOnly && entry.tier === "desktop-only") {
      continue;
    }
    expectedByPath.set(normalizeRel(entry.path), entry);
  }

  const actualFiles = walkFiles(baseDir);
  let measuredBytes = 0;

  for (const rel of actualFiles) {
    if (rel === "asset-manifest.json") continue;
    if (mobileOnly && rel.startsWith("textures/stone-2k/")) {
      errors.push(`${label}: mobile build must not include "${rel}"`);
      continue;
    }
    if (!expectedByPath.has(rel)) {
      errors.push(`${label}: undeclared file "${rel}"`);
    }
  }

  for (const [rel, entry] of expectedByPath) {
    const fullPath = join(baseDir, rel);
    if (!existsSync(fullPath)) {
      errors.push(`${label}: missing declared asset "${rel}"`);
      continue;
    }
    const { bytes, sha256 } = sha256File(fullPath);
    measuredBytes += bytes;
    if (bytes !== entry.bytes) {
      errors.push(
        `${label}: "${rel}" size mismatch (expected ${entry.bytes}, got ${bytes})`,
      );
    }
    if (sha256 !== entry.sha256) {
      errors.push(
        `${label}: "${rel}" sha256 mismatch (expected ${entry.sha256}, got ${sha256})`,
      );
    }
  }

  return { errors, totalBytes: measuredBytes };
}

function scanSceneForExternalCdns() {
  const errors = [];
  const sceneDir = join(repoRoot, "frontend/src/scene");
  if (!existsSync(sceneDir)) return errors;

  for (const rel of walkFiles(sceneDir)) {
    if (!/\.(ts|tsx|js|jsx|mjs)$/.test(rel)) continue;
    if (/\.test\.(ts|tsx|js|jsx|mjs)$/.test(rel)) continue;
    const content = readFileSync(join(sceneDir, rel), "utf8").toLowerCase();
    for (const pattern of EXTERNAL_CDN_PATTERNS) {
      if (content.includes(pattern)) {
        errors.push(
          `frontend/src/scene/${rel}: disallowed external CDN reference "${pattern}"`,
        );
      }
    }
  }
  return errors;
}

function verifyTauriCsp(relPath) {
  const errors = [];
  const fullPath = join(repoRoot, relPath);
  if (!existsSync(fullPath)) {
    return [`${relPath}: missing Tauri config`];
  }
  const config = JSON.parse(readFileSync(fullPath, "utf8"));
  const csp = config?.app?.security?.csp;
  if (typeof csp !== "string") {
    return [`${relPath}: missing app.security.csp`];
  }
  if (!csp.includes("img-src 'self' data: blob:")) {
    errors.push(`${relPath}: csp must include "img-src 'self' data: blob:"`);
  }
  if (!csp.includes("worker-src 'self'")) {
    errors.push(`${relPath}: csp must include "worker-src 'self'"`);
  }
  if (!csp.includes("script-src 'self'")) {
    errors.push(`${relPath}: csp must include "script-src 'self'"`);
  }
  return errors;
}

function main() {
  const args = new Set(process.argv.slice(2));
  const checkDist = args.has("--check-dist");
  const mobile = args.has("--mobile");

  for (const arg of args) {
    if (arg !== "--check-dist" && arg !== "--mobile") {
      console.error(`Unknown argument: ${arg}`);
      process.exit(1);
    }
  }

  const errors = [];

  if (!existsSync(manifestPath)) {
    console.error(`Missing 3D asset manifest: ${manifestPath}`);
    process.exit(1);
  }

  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (!Array.isArray(manifest.entries) || manifest.entries.length === 0) {
    console.error("asset-manifest.json: entries must be a non-empty array");
    process.exit(1);
  }

  const sumTotal = manifest.entries.reduce(
    (sum, e) => sum + Number(e.bytes),
    0,
  );
  const sumMobile = manifest.entries
    .filter((e) => e.tier !== "desktop-only")
    .reduce((sum, e) => sum + Number(e.bytes), 0);

  if (manifest.totalBytes !== sumTotal) {
    errors.push(
      `asset-manifest.json: totalBytes (${manifest.totalBytes}) does not match sum of entries (${sumTotal})`,
    );
  }
  if (manifest.mobileBytes !== sumMobile) {
    errors.push(
      `asset-manifest.json: mobileBytes (${manifest.mobileBytes}) does not match sum of mobile entries (${sumMobile})`,
    );
  }
  if (manifest.totalBytes > MAX_TOTAL_BYTES) {
    errors.push(
      `asset-manifest.json: totalBytes (${manifest.totalBytes}) exceeds 12 MB ceiling (${MAX_TOTAL_BYTES})`,
    );
  }
  if (manifest.mobileBytes > MAX_MOBILE_BYTES) {
    errors.push(
      `asset-manifest.json: mobileBytes (${manifest.mobileBytes}) exceeds 5 MB ceiling (${MAX_MOBILE_BYTES})`,
    );
  }

  const publicResult = verifyAssetDir(
    publicAssetsDir,
    "frontend/public/assets/3d",
    manifest.entries,
    false,
  );
  errors.push(...publicResult.errors);

  let totalDistBytes = 0;
  if (checkDist) {
    const distResult = verifyAssetDir(
      distAssetsDir,
      "frontend/dist/assets/3d",
      manifest.entries,
      mobile,
    );
    errors.push(...distResult.errors);

    const distLimit = mobile ? MAX_MOBILE_BYTES : MAX_TOTAL_BYTES;
    if (distResult.totalBytes > distLimit) {
      errors.push(
        `frontend/dist/assets/3d: total bytes (${distResult.totalBytes}) exceeds ${mobile ? "5 MB mobile" : "12 MB"} ceiling (${distLimit})`,
      );
    }

    if (mobile && existsSync(join(distAssetsDir, "textures/stone-2k"))) {
      const stone2kFiles = walkFiles(join(distAssetsDir, "textures/stone-2k"));
      if (stone2kFiles.length > 0) {
        errors.push(
          `frontend/dist/assets/3d: mobile dist still contains textures/stone-2k files (${stone2kFiles.join(", ")})`,
        );
      }
    }

    if (!existsSync(distDir)) {
      errors.push(`frontend/dist: directory does not exist (${distDir})`);
    } else {
      totalDistBytes = measureDirBytes(distDir);
      if (totalDistBytes > MAX_DIST_BYTES) {
        errors.push(
          `frontend/dist: total bytes (${totalDistBytes}) exceeds 22 MB ceiling (${MAX_DIST_BYTES})`,
        );
      }
    }
  }

  errors.push(...scanSceneForExternalCdns());
  errors.push(...verifyTauriCsp("desktop/src-tauri/tauri.conf.json"));
  errors.push(...verifyTauriCsp("mobile/src-tauri/tauri.conf.json"));

  if (errors.length > 0) {
    console.error("3D asset verification failed:");
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  const mb = (bytes) => `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  const distMb = (bytes) => `${(bytes / 1_000_000).toFixed(2)} MB`;
  const distSummary = checkDist ? `, dist ${distMb(totalDistBytes)}` : "";
  console.log(
    `OK: ${manifest.entries.length} 3D assets verified (total ${mb(manifest.totalBytes)}, mobile ${mb(manifest.mobileBytes)}${distSummary})${checkDist ? (mobile ? " [dist:mobile]" : " [dist]") : ""}`,
  );
}

main();
