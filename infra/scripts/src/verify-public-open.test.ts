import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_EXTENSION_BYTES } from "../../../frontend/src/core/extensions/validate";
import {
  type AudioClipCredit,
  type AudioPackManifest,
  type CreditsAudioFile,
  createTarArchive,
} from "./build-audio-packs";
import { buildPacks } from "./packs";
import {
  NOTICE_TOKENIZER_LINDERA_TEXT,
  buildLinderaTokenizerBundle,
} from "./tokenizer-lindera";
import { PINNED_TOKENIZER_ARCHIVES } from "./tokenizer-unidic";
import {
  auditExtensionUrlsAgainstCsp,
  auditPublicOpenGitHistory,
  auditPublicOpenStagingDir,
  auditPublicOpenTar,
  auditPublicOpenWorkspace,
  runPublicOpenGateCli,
  verifyPublicOpenGate,
} from "./verify-public-open";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
let root: string;

function toArrayBufferView(buf: Buffer): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(buf.byteLength));
  out.set(buf);
  return out;
}

function sha256Hex(data: Buffer | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function initTempGitRepo(targetRoot: string): void {
  execFileSync("git", ["init"], { cwd: targetRoot, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], {
    cwd: targetRoot,
    stdio: "ignore",
  });
  execFileSync("git", ["config", "user.name", "Test"], {
    cwd: targetRoot,
    stdio: "ignore",
  });
}

function seedCleanPublicOpenRepo(targetRoot: string): void {
  cpSync(
    join(repoRoot, "infra/content/n4-open-sample"),
    join(targetRoot, "infra/content/n4-open-sample"),
    { recursive: true },
  );
  cpSync(
    join(repoRoot, "infra/content/n3-open-sample"),
    join(targetRoot, "infra/content/n3-open-sample"),
    { recursive: true },
  );
  cpSync(
    join(repoRoot, "infra/content/n3-sample"),
    join(targetRoot, "infra/content/n3-sample"),
    { recursive: true },
  );

  // Build clean public-open packs into infra/packs and frontend/public/packs
  buildPacks(targetRoot, { profile: "public-open" });

  // Populate allowed static files in frontend/public
  mkdirSync(join(targetRoot, "frontend/public/assets/fonts"), {
    recursive: true,
  });
  mkdirSync(join(targetRoot, "frontend/public/icons"), { recursive: true });
  writeFileSync(join(targetRoot, "frontend/public/favicon.ico"), "ico");
  writeFileSync(join(targetRoot, "frontend/public/theme-init.js"), "// theme");
  writeFileSync(
    join(targetRoot, "frontend/public/_headers"),
    "/*\n  Content-Security-Policy: default-src 'self'; connect-src 'self' https://cdn.example.com https://*.supabase.co\n",
  );
  writeFileSync(
    join(targetRoot, "frontend/public/assets/fonts/Fraunces.woff2"),
    "woff2",
  );
  writeFileSync(
    join(targetRoot, "frontend/public/icons/pwa-192.png"),
    "png192",
  );
  writeFileSync(
    join(targetRoot, "frontend/public/icons/pwa-512.png"),
    "png512",
  );

  // Populate allowed static + Vite/Workbox emitted assets in frontend/dist
  cpSync(
    join(targetRoot, "frontend/public"),
    join(targetRoot, "frontend/dist"),
    { recursive: true },
  );
  writeFileSync(
    join(targetRoot, "frontend/dist/index.html"),
    '<!DOCTYPE html><html><head><script type="module" src="/assets/index-1234.js"></script><link rel="stylesheet" href="/assets/index-1234.css"></head><body></body></html>',
  );
  writeFileSync(join(targetRoot, "frontend/dist/manifest.webmanifest"), "{}");
  writeFileSync(
    join(targetRoot, "frontend/dist/sw.js"),
    'define(["./workbox-abc123"],function(s){s.precacheAndRoute([{url:"assets/index-1234.js",revision:null},{url:"assets/index-1234.css",revision:null}],{})});',
  );
  writeFileSync(
    join(targetRoot, "frontend/dist/workbox-abc123.js"),
    "// workbox",
  );
  writeFileSync(join(targetRoot, "frontend/dist/registerSW.js"), "// reg");
  writeFileSync(
    join(targetRoot, "frontend/dist/assets/index-1234.js"),
    "// app",
  );
  writeFileSync(
    join(targetRoot, "frontend/dist/assets/index-1234.css"),
    "body{}",
  );
  writeFileSync(
    join(targetRoot, "frontend/.vite-dist-inventory.json"),
    JSON.stringify({
      assets: [
        "assets/index-1234.css",
        "assets/index-1234.js",
        "index.html",
        "manifest.webmanifest",
      ],
    }),
  );
}

function writeMatchingExtensionCatalog(
  packsRoot: string,
  entries: Array<{
    id: string;
    version: string;
    fileName: string;
    format: "json" | "json-gzip" | "tar-opus" | "wasm-bundle";
    bytes: Uint8Array;
    url?: string;
    level?: "n4" | "n3" | "all";
    license?: string;
  }>,
): void {
  writeFileSync(
    join(packsRoot, "extensions-index.json"),
    JSON.stringify({
      version: "1.0.0",
      updatedAt: "2026-12-08T00:00:00.000Z",
      packs: entries.map((e) => ({
        id: e.id,
        version: e.version,
        level: e.level ?? "n4",
        url: e.url ?? `https://cdn.example.com/packs/extensions/${e.fileName}`,
        sha256: sha256Hex(e.bytes),
        sizeBytes: e.bytes.byteLength,
        uncompressedSizeBytes: e.bytes.byteLength,
        format: e.format,
        access: "public",
        license: e.license ?? "CC-BY-4.0",
        descriptionVi: "Gói phát âm từ vựng N4 mở",
      })),
    }),
  );
}

function oggCrc32(page: Uint8Array): number {
  let crc = 0;
  for (let i = 0; i < page.byteLength; i++) {
    const byte = i >= 22 && i <= 25 ? 0 : (page[i] ?? 0);
    crc = (crc ^ ((byte & 0xff) << 24)) >>> 0;
    for (let b = 0; b < 8; b++) {
      crc =
        (crc & 0x8000_0000) !== 0
          ? ((crc << 1) ^ 0x04c1_1db7) >>> 0
          : (crc << 1) >>> 0;
    }
  }
  return crc >>> 0;
}

function makeOggPage(
  headerType: number,
  serial: number,
  seq: number,
  packet: Uint8Array,
  granulePos = 0,
): Buffer {
  const page = Buffer.alloc(27 + 1 + packet.byteLength, 0);
  page.write("OggS", 0, "ascii");
  page[4] = 0;
  page[5] = headerType;
  page.writeBigInt64LE(BigInt(granulePos), 6);
  page.writeUInt32LE(serial, 14);
  page.writeUInt32LE(seq, 18);
  page[26] = 1;
  page[27] = packet.byteLength;
  Buffer.from(packet).copy(page, 28);
  const crc = oggCrc32(page);
  page.writeUInt32LE(crc, 22);
  return page;
}

function makeTruncatedOpusHeadBuffer(): Buffer {
  const opusHead = Buffer.alloc(19, 0);
  opusHead.write("OpusHead", 0, "ascii");
  opusHead[8] = 1; // version 1
  opusHead[9] = 1; // mono
  opusHead.writeUInt32LE(48000, 12);
  return makeOggPage(0x02, 1, 0, opusHead, 0);
}

function makeValidOggOpusBuffer(seed = 1): Buffer {
  const opusHead = Buffer.alloc(19, 0);
  opusHead.write("OpusHead", 0, "ascii");
  opusHead[8] = 1; // version 1
  opusHead[9] = 1; // mono
  opusHead.writeUInt32LE(48000, 12);
  const opusTags = Buffer.alloc(16, 0);
  opusTags.write("OpusTags", 0, "ascii");
  const p1 = makeOggPage(0x02, seed, 0, opusHead, 0);
  const p2 = makeOggPage(0x00, seed, 1, opusTags, 0);
  const p3 = makeOggPage(
    0x04,
    seed,
    2,
    new Uint8Array([0xf8, 0xff, 0xfe]),
    960,
  );
  return Buffer.concat([p1, p2, p3]);
}

function buildValidAudioTar(options?: {
  packId?: "audio-n4-vocab" | "audio-n3-vocab" | "audio-n4-exams";
  profile?: "public-open" | "personal-study";
  clipSource?: AudioClipCredit["source"];
  clipLicense?: AudioClipCredit["license"];
  omitCredits?: boolean;
  extraOpusInTar?: boolean;
  corruptCreditSha?: boolean;
  corruptManifestSha?: boolean;
  corruptOpusBytes?: boolean;
  truncatedOpusHeadOnly?: boolean;
  manifestTrackPathOverride?: string;
}): Uint8Array<ArrayBuffer> {
  const packId = options?.packId ?? "audio-n4-vocab";
  const clipData = options?.corruptOpusBytes
    ? Buffer.from("OggS-fake-opus-payload-01", "utf8")
    : options?.truncatedOpusHeadOnly
      ? makeTruncatedOpusHeadBuffer()
      : makeValidOggOpusBuffer();
  const clipSha = sha256Hex(clipData);
  const source = options?.clipSource ?? "kanji-alive";
  const license =
    options?.clipLicense ??
    (source === "voicevox-nemo"
      ? "VOICEVOX-Nemo-Terms"
      : source === "personal-exam-source"
        ? "Personal-Study-Only"
        : "CC-BY-4.0");

  const manifest: AudioPackManifest = {
    packId,
    version: "1.0.0",
    codec: "opus",
    bitrateKbps: 28,
    tracks: {
      "open-n4-vocab-01.opus": {
        path: options?.manifestTrackPathOverride ?? "open-n4-vocab-01.opus",
        durationSec: 1.25,
        sha256: options?.corruptManifestSha ? "0".repeat(64) : clipSha,
      },
    },
  };

  const creditEntry: AudioClipCredit = {
    entryKey: "open-n4-vocab-01.opus",
    sha256: options?.corruptCreditSha ? "f".repeat(64) : clipSha,
    source,
    license,
    licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
    attribution: "Kanji alive",
    modifiedNote: "Transcoded to Opus 28 kbps mono voip",
    ...(source === "voicevox-nemo"
      ? {
          termsUrl: "https://voicevox.hiroshiba.jp/nemo/term/",
          restrictions: ["機械学習での利用禁止"],
        }
      : {}),
  };

  const credits: CreditsAudioFile = {
    schemaVersion: 1,
    packId,
    version: "1.0.0",
    profile: options?.profile ?? "public-open",
    generatedAt: "2026-12-08T00:00:00.000Z",
    entries: [creditEntry],
  };

  const entries: Array<{ name: string; data: Buffer }> = [
    { name: "manifest.json", data: Buffer.from(JSON.stringify(manifest)) },
    { name: "open-n4-vocab-01.opus", data: clipData },
  ];
  if (!options?.omitCredits) {
    entries.push({
      name: "CREDITS-AUDIO.json",
      data: Buffer.from(JSON.stringify(credits)),
    });
  }
  if (options?.extraOpusInTar) {
    entries.push({
      name: "extra-unlisted.opus",
      data: makeValidOggOpusBuffer(),
    });
  }
  return toArrayBufferView(createTarArchive(entries));
}

function writeRawTarHeader(
  name: string,
  data: Buffer,
  corruptChecksum = false,
): Buffer {
  const header = Buffer.alloc(512, 0);
  header.write(name, 0, Buffer.byteLength(name, "utf8"), "utf8");
  header.write("0000644\0", 100, "ascii");
  header.write("0000000\0", 108, "ascii");
  header.write("0000000\0", 116, "ascii");
  header.write(
    `${data.byteLength.toString(8).padStart(11, "0")}\0`,
    124,
    "ascii",
  );
  header.write("00000000000\0", 136, "ascii");
  header.write("        ", 148, "ascii");
  header.write("0", 156, "ascii");
  header.write("ustar\0", 257, "ascii");
  header.write("00", 263, "ascii");
  let checksum = 0;
  for (const byte of header) checksum += byte;
  if (corruptChecksum) checksum += 17;
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  const pad = (512 - (data.byteLength % 512)) % 512;
  return Buffer.concat([
    header,
    data,
    pad > 0 ? Buffer.alloc(pad, 0) : Buffer.alloc(0),
  ]);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "jlpt-public-gate-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("verifyPublicOpenGate — clean public-open build", () => {
  it("returns ok: true for a clean public-open build across all 3 staging dirs", () => {
    seedCleanPublicOpenRepo(root);
    const result = verifyPublicOpenGate({
      root,
      trackedFiles: [
        "package.json",
        "frontend/src/App.tsx",
        "infra/content/n4-open-sample/vocabulary.json",
        "infra/content/n3-open-sample/vocabulary.json",
      ],
    });
    expect(result.violations).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it("accepts a clean public-open audio TAR matching extensions-index.json", () => {
    seedCleanPublicOpenRepo(root);
    const tarBytes = buildValidAudioTar({ packId: "audio-n4-vocab" });
    const extDir = join(root, "frontend/public/packs/extensions");
    mkdirSync(extDir, { recursive: true });
    writeFileSync(join(extDir, "audio-n4-vocab-1.0.0.tar"), tarBytes);
    writeMatchingExtensionCatalog(join(root, "frontend/public/packs"), [
      {
        id: "audio-n4-vocab",
        version: "1.0.0",
        fileName: "audio-n4-vocab-1.0.0.tar",
        format: "tar-opus",
        bytes: tarBytes,
      },
    ]);

    const violations = auditPublicOpenStagingDir(root, "frontend/public");
    expect(violations).toEqual([]);
  });

  it("fails by default when frontend/dist is missing outside CI, and passes with explicit stagingDirs", () => {
    seedCleanPublicOpenRepo(root);
    rmSync(join(root, "frontend/dist"), { recursive: true, force: true });

    const defaultResult = verifyPublicOpenGate({
      root,
      trackedFiles: ["package.json"],
    });
    expect(defaultResult.ok).toBe(false);
    expect(
      defaultResult.violations.some((v) => v.includes("frontend/dist")),
    ).toBe(true);

    const partialResult = verifyPublicOpenGate({
      root,
      trackedFiles: ["package.json"],
      stagingDirs: ["frontend/public", "infra/packs"],
    });
    expect(partialResult.ok).toBe(true);
  });
});

describe("auditPublicOpenStagingDir — stray files, dist emitted assets & extension catalog", () => {
  it("allows every background that the app ships", () => {
    seedCleanPublicOpenRepo(root);
    for (const dir of ["frontend/public", "frontend/dist"]) {
      cpSync(
        join(repoRoot, "frontend/public/assets/backgrounds"),
        join(root, dir, "assets/backgrounds"),
        { recursive: true },
      );
      expect(auditPublicOpenStagingDir(root, dir)).toEqual([]);
    }
  });

  it("rejects stray files placed outside /packs in frontend/public and frontend/dist", () => {
    seedCleanPublicOpenRepo(root);
    writeFileSync(join(root, "frontend/public/secret.txt"), "leaked");
    writeFileSync(join(root, "frontend/dist/n4-minna.json"), "[]");

    const pubViolations = auditPublicOpenStagingDir(root, "frontend/public");
    expect(pubViolations.some((v) => v.includes("secret.txt"))).toBe(true);

    const distViolations = auditPublicOpenStagingDir(root, "frontend/dist");
    expect(distViolations.some((v) => v.includes("n4-minna.json"))).toBe(true);
  });

  it("rejects stale or injected dist/assets/*.js even if listed in sw.js precacheAndRoute, and rejects missing inventory", () => {
    seedCleanPublicOpenRepo(root);
    writeFileSync(
      join(root, "frontend/dist/assets/stale-leak.js"),
      "export const secret = 1;",
    );
    writeFileSync(
      join(root, "frontend/dist/sw.js"),
      'define(["./workbox-abc123"],function(s){s.precacheAndRoute([{url:"assets/index-1234.js",revision:null},{url:"assets/stale-leak.js",revision:null}],{})});',
    );
    writeFileSync(
      join(root, "frontend/dist/workbox-stale999.js"),
      "// stale workbox",
    );

    const distViolations = auditPublicOpenStagingDir(root, "frontend/dist");
    expect(distViolations.some((v) => v.includes("stale-leak.js"))).toBe(true);
    expect(distViolations.some((v) => v.includes("workbox-stale999.js"))).toBe(
      true,
    );

    // Missing .vite-dist-inventory.json fails closed
    rmSync(join(root, "frontend/.vite-dist-inventory.json"));
    const noInvViolations = auditPublicOpenStagingDir(root, "frontend/dist");
    expect(
      noInvViolations.some((v) => v.includes(".vite-dist-inventory.json")),
    ).toBe(true);
  });

  it("rejects symlinks inside staging directories", () => {
    seedCleanPublicOpenRepo(root);
    const targetDir = join(root, "outside-target");
    mkdirSync(targetDir, { recursive: true });
    writeFileSync(join(targetDir, "secret.txt"), "secret");
    const linkPath = join(root, "frontend/public/linked-dir");
    symlinkSync(
      targetDir,
      linkPath,
      process.platform === "win32" ? "junction" : "dir",
    );

    const violations = auditPublicOpenStagingDir(root, "frontend/public");
    expect(
      violations.some((v) => v.includes("linked-dir") && /symlink/i.test(v)),
    ).toBe(true);
  });

  it("rejects a symlinked staging root directory (fail-closed via lstat)", () => {
    seedCleanPublicOpenRepo(root);
    const realDist = join(root, "real-dist-outside");
    cpSync(join(root, "frontend/dist"), realDist, { recursive: true });
    rmSync(join(root, "frontend/dist"), { recursive: true, force: true });
    symlinkSync(
      realDist,
      join(root, "frontend/dist"),
      process.platform === "win32" ? "junction" : "dir",
    );

    const result = verifyPublicOpenGate({
      root,
      trackedFiles: ["package.json"],
    });
    expect(result.ok).toBe(false);
    expect(
      result.violations.some(
        (v) => v.includes("frontend/dist") && /symlink/i.test(v),
      ),
    ).toBe(true);
  });

  it("rejects real n3/1.0.0/vocabulary.json IDs inside a public-open staging dir", () => {
    seedCleanPublicOpenRepo(root);
    const n3VocabPath = join(
      root,
      "frontend/public/packs/n3/1.0.0/vocabulary.json",
    );
    writeFileSync(
      n3VocabPath,
      JSON.stringify([
        {
          id: "n3-vocab-real-001",
          word: "確認",
          reading: "かくにん",
          meaning: "xác nhận",
          lesson: 1,
          section: "từ chính",
        },
      ]),
    );

    const violations = auditPublicOpenStagingDir(root, "frontend/public");
    expect(violations.some((v) => v.includes("n3-vocab-real-001"))).toBe(true);
  });

  it("rejects stray version directory like n3/1.0.1/ and exams/ directory", () => {
    seedCleanPublicOpenRepo(root);
    mkdirSync(join(root, "infra/packs/n3/1.0.1"), { recursive: true });
    writeFileSync(join(root, "infra/packs/n3/1.0.1/manifest.json"), "{}");
    mkdirSync(join(root, "frontend/dist/packs/n4/exams"), { recursive: true });

    const packsViolations = auditPublicOpenStagingDir(root, "infra/packs");
    expect(packsViolations.some((v) => v.includes("n3/1.0.1"))).toBe(true);

    const distViolations = auditPublicOpenStagingDir(root, "frontend/dist");
    expect(distViolations.some((v) => v.includes("exams"))).toBe(true);
  });

  it("rejects invalid extensions-index.json entries (private-signed, audio-n4-exams, NC license)", () => {
    seedCleanPublicOpenRepo(root);
    writeFileSync(
      join(root, "frontend/public/packs/extensions-index.json"),
      JSON.stringify({
        schemaVersion: 1,
        generatedAt: "2026-12-08T00:00:00.000Z",
        packs: [
          {
            id: "audio-n4-exams",
            version: "1.0.0",
            url: "https://example.com/audio-n4-exams.tar",
            sha256: "a".repeat(64),
            sizeBytes: 1024,
            format: "tar-opus",
            access: "private-signed",
            license: "CC-BY-NC-4.0",
            attribution: "Exam",
          },
        ],
      }),
    );

    const violations = auditPublicOpenStagingDir(root, "frontend/public");
    expect(violations.length).toBeGreaterThan(0);
    expect(violations.some((v) => v.includes("audio-n4-exams"))).toBe(true);
  });

  it("rejects staged extension payloads missing catalog, mismatched format, or tampered sha256/sizeBytes", () => {
    seedCleanPublicOpenRepo(root);
    const extDir = join(root, "frontend/public/packs/extensions");
    mkdirSync(extDir, { recursive: true });
    const tarBytes = buildValidAudioTar({ packId: "audio-n4-vocab" });
    writeFileSync(join(extDir, "audio-n4-vocab-1.0.0.tar"), tarBytes);

    // 1. Missing extensions-index.json
    const noCatalog = auditPublicOpenStagingDir(root, "frontend/public");
    expect(noCatalog.some((v) => v.includes("extensions-index.json"))).toBe(
      true,
    );

    // 2. Catalog present, but wrong format + tampered sha256/sizeBytes + extra stale payload
    writeMatchingExtensionCatalog(join(root, "frontend/public/packs"), [
      {
        id: "audio-n4-vocab",
        version: "1.0.0",
        fileName: "audio-n4-vocab-1.0.0.tar",
        format: "json-gzip",
        bytes: Buffer.from("different-payload"),
      },
    ]);
    writeFileSync(join(extDir, "pitch-n4-1.0.0.json.gz"), Buffer.from("stale"));

    const mismatched = auditPublicOpenStagingDir(root, "frontend/public");
    expect(mismatched.some((v) => v.includes("catalog format"))).toBe(true);
    expect(mismatched.some((v) => v.includes("sizeBytes mismatch"))).toBe(true);
    expect(mismatched.some((v) => v.includes("sha256 mismatch"))).toBe(true);
    expect(mismatched.some((v) => v.includes('payload "pitch-n4"'))).toBe(true);
  });

  it("supports allowExtensionPayloads: false (allows catalog, blocks payloads)", () => {
    seedCleanPublicOpenRepo(root);
    const tarBytes = buildValidAudioTar({ packId: "audio-n4-vocab" });
    writeMatchingExtensionCatalog(join(root, "frontend/dist/packs"), [
      {
        id: "audio-n4-vocab",
        version: "1.0.0",
        fileName: "audio-n4-vocab-1.0.0.tar",
        format: "tar-opus",
        bytes: tarBytes,
      },
    ]);

    // Catalog alone passes when allowExtensionPayloads is false
    expect(
      auditPublicOpenStagingDir(root, "frontend/dist", {
        allowExtensionPayloads: false,
      }),
    ).toEqual([]);

    // Adding a payload under packs/extensions/ fails
    const extDir = join(root, "frontend/dist/packs/extensions");
    mkdirSync(extDir, { recursive: true });
    writeFileSync(join(extDir, "audio-n4-vocab-1.0.0.tar"), tarBytes);

    const violations = auditPublicOpenStagingDir(root, "frontend/dist", {
      allowExtensionPayloads: false,
    });
    expect(violations.some((v) => v.includes("--no-extension-payloads"))).toBe(
      true,
    );
  });

  it("enforces same-origin /packs/ catalog URLs even when 0 files are staged, while allowing external https:// URLs", () => {
    seedCleanPublicOpenRepo(root);
    const tarBytes = buildValidAudioTar({ packId: "audio-n4-vocab" });

    // 1. External https:// URL with 0 staged files passes
    writeMatchingExtensionCatalog(join(root, "frontend/public/packs"), [
      {
        id: "audio-n4-vocab",
        version: "1.0.0",
        fileName: "audio-n4-vocab-1.0.0.tar",
        format: "tar-opus",
        bytes: tarBytes,
      },
    ]);
    expect(auditPublicOpenStagingDir(root, "frontend/public")).toEqual([]);

    // 2. Same-origin /packs/extensions/... URL with 0 staged files fails (missing file)
    writeFileSync(
      join(root, "frontend/public/packs/extensions-index.json"),
      JSON.stringify({
        version: "1.0.0",
        updatedAt: "2026-12-08T00:00:00.000Z",
        packs: [
          {
            id: "audio-n4-vocab",
            version: "1.0.0",
            level: "n4",
            url: "/packs/extensions/audio-n4-vocab-1.0.0.tar",
            sha256: sha256Hex(tarBytes),
            sizeBytes: tarBytes.byteLength,
            uncompressedSizeBytes: tarBytes.byteLength,
            format: "tar-opus",
            access: "public",
            license: "CC-BY-4.0",
            descriptionVi: "Gói phát âm N4",
          },
        ],
      }),
    );
    const missingSameOrigin = auditPublicOpenStagingDir(
      root,
      "frontend/public",
    );
    expect(
      missingSameOrigin.some((v) => v.includes("missing staged file")),
    ).toBe(true);

    // 3. Mismatched versioned same-origin URL fails
    writeFileSync(
      join(root, "frontend/public/packs/extensions-index.json"),
      JSON.stringify({
        version: "1.0.0",
        updatedAt: "2026-12-08T00:00:00.000Z",
        packs: [
          {
            id: "audio-n4-vocab",
            version: "1.0.0",
            level: "n4",
            url: "/packs/extensions/audio-n4-vocab-0.9.0.tar",
            sha256: sha256Hex(tarBytes),
            sizeBytes: tarBytes.byteLength,
            uncompressedSizeBytes: tarBytes.byteLength,
            format: "tar-opus",
            access: "public",
            license: "CC-BY-4.0",
            descriptionVi: "Gói phát âm N4",
          },
        ],
      }),
    );
    const badVersionUrl = auditPublicOpenStagingDir(root, "frontend/public");
    expect(
      badVersionUrl.some((v) =>
        v.includes('must equal "/packs/extensions/audio-n4-vocab-1.0.0.tar"'),
      ),
    ).toBe(true);
  });

  it("allows n3-sample IDs only when allowExperimentalSample is true", () => {
    seedCleanPublicOpenRepo(root);
    const sampleVocab = readFileSync(
      join(root, "infra/content/n3-sample/vocabulary.json"),
    );
    const packDir = join(root, "infra/packs/n3/1.0.0");
    writeFileSync(join(packDir, "vocabulary.json"), sampleVocab);
    const manifestPath = join(packDir, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      counts: Record<string, number>;
      sha256: Record<string, string>;
    };
    const parsedVocab = JSON.parse(sampleVocab.toString("utf8")) as unknown[];
    manifest.counts.vocabulary = parsedVocab.length;
    manifest.sha256.vocabulary = sha256Hex(sampleVocab);
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

    const strictViolations = auditPublicOpenStagingDir(root, "infra/packs");
    expect(strictViolations.length).toBeGreaterThan(0);

    const experimentalViolations = auditPublicOpenStagingDir(
      root,
      "infra/packs",
      { allowExperimentalSample: true },
    );
    expect(experimentalViolations).toEqual([]);
  });
});

describe("auditPublicOpenTar — TAR & CREDITS-AUDIO.json enforcement", () => {
  it("passes for a valid public-open TAR archive", () => {
    const tarBytes = buildValidAudioTar({ packId: "audio-n4-vocab" });
    expect(auditPublicOpenTar(tarBytes, "audio-n4-vocab")).toEqual([]);
  });

  it("rejects TAR missing CREDITS-AUDIO.json", () => {
    const tarBytes = buildValidAudioTar({ omitCredits: true });
    const violations = auditPublicOpenTar(tarBytes, "audio-n4-vocab");
    expect(violations.some((v) => v.includes("CREDITS-AUDIO.json"))).toBe(true);
  });

  it("rejects TAR with extra .opus clip outside credits and manifest", () => {
    const tarBytes = buildValidAudioTar({ extraOpusInTar: true });
    const violations = auditPublicOpenTar(tarBytes, "audio-n4-vocab");
    expect(violations.some((v) => v.includes("extra-unlisted.opus"))).toBe(
      true,
    );
  });

  it("rejects TAR when manifest track path mismatches track key or is absent from TAR", () => {
    const badPathTar = buildValidAudioTar({
      manifestTrackPathOverride: "absent.opus",
    });
    const violations = auditPublicOpenTar(badPathTar, "audio-n4-vocab");
    expect(
      violations.some(
        (v) =>
          v.includes('tracks["open-n4-vocab-01.opus"].path ("absent.opus")') &&
          v.includes('must match track key "open-n4-vocab-01.opus"'),
      ),
    ).toBe(true);
    expect(
      violations.some(
        (v) => v.includes("absent.opus") && v.includes("absent from TAR"),
      ),
    ).toBe(true);
  });

  it("rejects TAR when .opus sha256 mismatches credits or manifest", () => {
    const badCredit = buildValidAudioTar({ corruptCreditSha: true });
    expect(
      auditPublicOpenTar(badCredit, "audio-n4-vocab").some((v) =>
        /sha256/i.test(v),
      ),
    ).toBe(true);

    const badManifest = buildValidAudioTar({ corruptManifestSha: true });
    expect(
      auditPublicOpenTar(badManifest, "audio-n4-vocab").some((v) =>
        /sha256/i.test(v),
      ),
    ).toBe(true);
  });

  it("rejects TAR with duplicate normalized entry name (foo.opus vs ./foo.opus)", () => {
    const payload = Buffer.from("OggS-dup", "utf8");
    const rawTar = Buffer.concat([
      writeRawTarHeader("dup.opus", payload),
      writeRawTarHeader("./dup.opus", payload),
      Buffer.alloc(1024, 0),
    ]);
    const violations = auditPublicOpenTar(
      toArrayBufferView(rawTar),
      "audio-n4-vocab",
    );
    expect(violations.some((v) => /duplicate/i.test(v))).toBe(true);
  });

  it("rejects TAR with corrupted ustar header checksum", () => {
    const payload = Buffer.from("OggS-bad-cksum", "utf8");
    const rawTar = Buffer.concat([
      writeRawTarHeader("bad.opus", payload, true),
      Buffer.alloc(1024, 0),
    ]);
    const violations = auditPublicOpenTar(
      toArrayBufferView(rawTar),
      "audio-n4-vocab",
    );
    expect(violations.some((v) => /checksum/i.test(v))).toBe(true);
  });

  it("rejects TAR containing voicevox-nemo or personal-exam-source credits", () => {
    const nemoTar = buildValidAudioTar({ clipSource: "voicevox-nemo" });
    const nemoViolations = auditPublicOpenTar(nemoTar, "audio-n4-vocab");
    expect(nemoViolations.some((v) => v.includes("voicevox-nemo"))).toBe(true);

    const examTar = buildValidAudioTar({ clipSource: "personal-exam-source" });
    const examViolations = auditPublicOpenTar(examTar, "audio-n4-vocab");
    expect(examViolations.some((v) => v.includes("personal-exam-source"))).toBe(
      true,
    );
  });
});

describe("auditPublicOpenWorkspace, Git history & CLI guards", () => {
  it("always hard-blocks private dirs, PDFs, exam audio, and nemo/voicevox artifacts", () => {
    const tracked = [
      "infra/de_jlptn4/de1.txt",
      "infra/de_jlptn4_2/de2.txt",
      "infra/dataset_n3/jsonl/vocab.jsonl",
      "infra/content/n3/vocabulary.json",
      "infra/extensions-dist/personal/n4/audio-n4-exams-1.0.0.tar",
      "docs/book.pdf",
      "infra/dataset_n4_exams/audio/n4-2023-07/track1.mp3",
      "frontend/public/packs/extensions/audio-n4-nemo.tar",
      "infra/packs/voicevox-sample.opus",
    ];
    const strictViolations = auditPublicOpenWorkspace(tracked, {
      strictWorkspace: true,
    });
    expect(strictViolations.length).toBeGreaterThanOrEqual(tracked.length);

    const nonStrictViolations = auditPublicOpenWorkspace(tracked, {
      strictWorkspace: false,
    });
    expect(nonStrictViolations.length).toBeGreaterThanOrEqual(tracked.length);
  });

  it("blocks tracked personal N4 in strict mode and downgrades to warnings in non-strict mode", () => {
    seedCleanPublicOpenRepo(root);
    const tracked = [
      "infra/content/n4/vocabulary.json",
      "infra/dataset_n4_minnanihongo/jsonl/tu_vung.jsonl",
      "infra/dataset_n4_exams/exams/n4-2023-07.json",
    ];

    const strictResult = verifyPublicOpenGate({
      root,
      trackedFiles: tracked,
      strictWorkspace: true,
    });
    expect(strictResult.ok).toBe(false);
    expect(strictResult.violations.length).toBe(3);

    const nonStrictResult = verifyPublicOpenGate({
      root,
      trackedFiles: tracked,
      strictWorkspace: false,
    });
    expect(nonStrictResult.ok).toBe(true);
    expect(nonStrictResult.violations).toEqual([]);
    expect(nonStrictResult.warnings?.length).toBe(3);
  });

  it("detects Japanese/non-ASCII tracked filenames via git ls-files -z without C-quoting", () => {
    seedCleanPublicOpenRepo(root);
    initTempGitRepo(root);
    mkdirSync(join(root, "infra/de_jlptn4"), { recursive: true });
    writeFileSync(join(root, "infra/de_jlptn4/日本語テスト.pdf"), "pdf");
    execFileSync("git", ["add", "infra/de_jlptn4/日本語テスト.pdf"], {
      cwd: root,
      stdio: "ignore",
    });

    const result = verifyPublicOpenGate({ root });
    expect(result.ok).toBe(false);
    expect(result.violations.some((v) => v.includes("日本語テスト.pdf"))).toBe(
      true,
    );
  });

  it("detects deleted personal files remaining in Git history via auditPublicOpenGitHistory and --check-history", () => {
    seedCleanPublicOpenRepo(root);
    initTempGitRepo(root);

    writeFileSync(join(root, "README.md"), "public");
    mkdirSync(join(root, "infra/dataset_n3/jsonl"), { recursive: true });
    writeFileSync(join(root, "infra/dataset_n3/jsonl/vocab.jsonl"), "{}\n");
    execFileSync(
      "git",
      ["add", "README.md", "infra/dataset_n3/jsonl/vocab.jsonl"],
      {
        cwd: root,
        stdio: "ignore",
      },
    );
    execFileSync("git", ["commit", "-m", "add private"], {
      cwd: root,
      stdio: "ignore",
    });

    // Delete private file in second commit so current index is clean
    execFileSync("git", ["rm", "infra/dataset_n3/jsonl/vocab.jsonl"], {
      cwd: root,
      stdio: "ignore",
    });
    execFileSync("git", ["commit", "-m", "remove private"], {
      cwd: root,
      stdio: "ignore",
    });

    // Current index passes workspace check
    expect(verifyPublicOpenGate({ root }).ok).toBe(true);

    // Git history check catches the deleted private file
    const historyViolations = auditPublicOpenGitHistory(root, "HEAD");
    expect(
      historyViolations.some((v) =>
        v.includes("infra/dataset_n3/jsonl/vocab.jsonl"),
      ),
    ).toBe(true);

    // CLI --check-history HEAD exits 1
    expect(runPublicOpenGateCli(["--check-history", "HEAD"], root, {})).toBe(1);
  }, 20_000);

  it("rejects shallow clones and detects merge-only private file additions in auditPublicOpenGitHistory", () => {
    const upstream = mkdtempSync(join(tmpdir(), "jlpt-hist-up-"));
    const shallow = mkdtempSync(join(tmpdir(), "jlpt-hist-shallow-"));
    try {
      initTempGitRepo(upstream);
      writeFileSync(join(upstream, "README.md"), "init\n");
      execFileSync("git", ["add", "README.md"], {
        cwd: upstream,
        stdio: "ignore",
      });
      execFileSync("git", ["commit", "-m", "base"], {
        cwd: upstream,
        stdio: "ignore",
      });

      // Branch + divergent commit so merge creates a real merge commit
      execFileSync("git", ["checkout", "-b", "feature"], {
        cwd: upstream,
        stdio: "ignore",
      });
      writeFileSync(join(upstream, "feature.txt"), "ok\n");
      execFileSync("git", ["add", "feature.txt"], {
        cwd: upstream,
        stdio: "ignore",
      });
      execFileSync("git", ["commit", "-m", "feature"], {
        cwd: upstream,
        stdio: "ignore",
      });

      execFileSync("git", ["checkout", "-"], {
        cwd: upstream,
        stdio: "ignore",
      });
      writeFileSync(join(upstream, "main.txt"), "ok\n");
      execFileSync("git", ["add", "main.txt"], {
        cwd: upstream,
        stdio: "ignore",
      });
      execFileSync("git", ["commit", "-m", "main"], {
        cwd: upstream,
        stdio: "ignore",
      });

      // Merge with --no-commit and inject a private file ONLY in the merge commit
      execFileSync("git", ["merge", "--no-commit", "--no-ff", "feature"], {
        cwd: upstream,
        stdio: "ignore",
      });
      mkdirSync(join(upstream, "infra/content/n3"), { recursive: true });
      writeFileSync(join(upstream, "infra/content/n3/vocabulary.json"), "[]\n");
      execFileSync("git", ["add", "infra/content/n3/vocabulary.json"], {
        cwd: upstream,
        stdio: "ignore",
      });
      execFileSync("git", ["commit", "-m", "merge with leak"], {
        cwd: upstream,
        stdio: "ignore",
      });

      // Delete the private file in a follow-up commit so HEAD tree is clean
      execFileSync("git", ["rm", "infra/content/n3/vocabulary.json"], {
        cwd: upstream,
        stdio: "ignore",
      });
      execFileSync("git", ["commit", "-m", "cleanup"], {
        cwd: upstream,
        stdio: "ignore",
      });

      const mergeViolations = auditPublicOpenGitHistory(upstream, "HEAD");
      expect(
        mergeViolations.some((v) =>
          v.includes("infra/content/n3/vocabulary.json"),
        ),
      ).toBe(true);

      // Shallow clone (depth 1) must be rejected fail-closed
      execFileSync(
        "git",
        ["clone", "--depth", "1", pathToFileURL(upstream).href, shallow],
        { stdio: "ignore" },
      );
      const shallowViolations = auditPublicOpenGitHistory(shallow, "HEAD");
      expect(shallowViolations.some((v) => /shallow/i.test(v))).toBe(true);
    } finally {
      rmSync(upstream, { recursive: true, force: true });
      rmSync(shallow, { recursive: true, force: true });
    }
  }, 20_000);

  it("handles standalone --, stays strict by default, allows explicit --allow-tracked-personal-n4 in local and CI, and never bypasses hard-blocked or staging checks", () => {
    seedCleanPublicOpenRepo(root);
    initTempGitRepo(root);
    writeFileSync(join(root, "README.md"), "public");
    execFileSync("git", ["add", "README.md"], { cwd: root, stdio: "ignore" });

    // Standalone "--" forwarded by pnpm works cleanly
    expect(
      runPublicOpenGateCli(["--", "--allow-experimental-sample"], root, {}),
    ).toBe(0);
    expect(
      runPublicOpenGateCli(["--allow-experimental-sample"], root, {}),
    ).toBe(0);

    // Track one approved pinned file in each of the 3 PERSONAL_N4_WORKSPACE_PREFIXES
    const personalN4Files = [
      "infra/content/n4/vocabulary.json",
      "infra/dataset_n4_minnanihongo/jsonl/tu_vung.jsonl",
      "infra/dataset_n4_exams/manifest.json",
    ];
    for (const rel of personalN4Files) {
      const abs = join(root, rel);
      mkdirSync(join(abs, ".."), { recursive: true });
      writeFileSync(abs, "{}\n");
    }
    execFileSync("git", ["add", ...personalN4Files], {
      cwd: root,
      stdio: "ignore",
    });

    const envs: NodeJS.ProcessEnv[] = [
      {},
      { CI: "true" },
      { GITHUB_ACTIONS: "true" },
      { CI: "true", GITHUB_ACTIONS: "true" },
    ];

    // (a) Default CLI (no flag) still exits 1 on tracked personal N4 in both local & CI
    for (const env of envs) {
      expect(runPublicOpenGateCli([], root, env)).toBe(1);
    }

    // (b) Explicit --allow-tracked-personal-n4 exits 0 with warnings for all 3 prefixes in local & CI
    for (const env of envs) {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        expect(
          runPublicOpenGateCli(["--allow-tracked-personal-n4"], root, env),
        ).toBe(0);
        const warnings = warnSpy.mock.calls.map((c) => String(c[0]));
        for (const rel of personalN4Files) {
          expect(warnings.some((w) => w.includes(rel))).toBe(true);
        }
      } finally {
        warnSpy.mockRestore();
      }
    }

    // (c) Even with --allow-tracked-personal-n4 in CI, hard-blocked tracked files still exit 1
    const ciEnv: NodeJS.ProcessEnv = { CI: "true", GITHUB_ACTIONS: "true" };
    const hardBlockedFiles = [
      "infra/dataset_n3/vocab.json",
      "infra/content/n3/vocabulary.json",
      "infra/de_jlptn4/exam.txt",
      "docs/private-book.pdf",
      "infra/dataset_n4_exams/audio/clip.mp3",
      "infra/packs/nemo-voice.json",
    ];
    for (const rel of hardBlockedFiles) {
      const abs = join(root, rel);
      mkdirSync(join(abs, ".."), { recursive: true });
      writeFileSync(abs, "blocked\n");
      execFileSync("git", ["add", "-f", rel], { cwd: root, stdio: "ignore" });
      try {
        expect(
          runPublicOpenGateCli(["--allow-tracked-personal-n4"], root, ciEnv),
        ).toBe(1);
      } finally {
        execFileSync("git", ["rm", "-f", rel], { cwd: root, stdio: "ignore" });
      }
    }

    // (c) Dirty staging directory still exits 1 in CI even with --allow-tracked-personal-n4
    const dirtyStagingFile = join(root, "frontend/dist/packs/n4/secret.json");
    mkdirSync(join(dirtyStagingFile, ".."), { recursive: true });
    writeFileSync(dirtyStagingFile, "{}\n");
    try {
      expect(
        runPublicOpenGateCli(["--allow-tracked-personal-n4"], root, ciEnv),
      ).toBe(1);
    } finally {
      rmSync(dirtyStagingFile, { force: true });
    }

    // (d) R-03: A 49th/unapproved sibling file under PERSONAL_N4_WORKSPACE_PREFIXES fails even with --allow-tracked-personal-n4
    const unapprovedN4Files = [
      "infra/content/n4/extra-49th.json",
      "infra/dataset_n4_exams/exam-unapproved.json",
      "infra/dataset_n4_minnanihongo/jsonl/unapproved.jsonl",
    ];
    for (const rel of unapprovedN4Files) {
      const abs = join(root, rel);
      mkdirSync(join(abs, ".."), { recursive: true });
      writeFileSync(abs, "{}\n");
      execFileSync("git", ["add", "-f", rel], { cwd: root, stdio: "ignore" });
      try {
        expect(
          runPublicOpenGateCli(["--allow-tracked-personal-n4"], root, ciEnv),
        ).toBe(1);
      } finally {
        execFileSync("git", ["rm", "-f", rel], { cwd: root, stdio: "ignore" });
      }
    }

    // (e) R-05: CLI --dir is additive and never drops canonical staging roots
    const dirtyDistFile = join(root, "frontend/dist/packs/n4/stray.json");
    writeFileSync(dirtyDistFile, "{}\n");
    try {
      expect(
        runPublicOpenGateCli(
          ["--dir", "infra/packs", "--allow-tracked-personal-n4"],
          root,
          ciEnv,
        ),
      ).toBe(1);
    } finally {
      rmSync(dirtyDistFile, { force: true });
    }
  }, 20_000);
});

describe("tokenizer-wasm wasm-bundle & CSP connect-src verification", () => {
  const validWasmBytes = new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  ]);
  const validDictBytes = new Uint8Array([0x01, 0x02, 0x03, 0x04, 0x05]);

  function buildCustomLinderaTar(overrides?: {
    dictionaryName?: string;
    noticeText?: string;
    corruptDictSha?: boolean;
  }): Uint8Array<ArrayBuffer> {
    const wasmBuf = Buffer.from(validWasmBytes);
    const dictBuf = Buffer.from(validDictBytes);
    const manifest = {
      schemaVersion: 1,
      packId: "tokenizer-wasm",
      version: "0.5.0",
      format: "wasm-bundle",
      license: "BSD-3-Clause",
      engine: "lindera-wasm",
      engineLicense: "MIT",
      dictionaryName:
        overrides?.dictionaryName ?? "unidic-cwj-2.1.2+naist-jdic-0.6.3b",
      sourcePinnedSha256: PINNED_TOKENIZER_ARCHIVES.unidic.sha256,
      noticeText: overrides?.noticeText ?? NOTICE_TOKENIZER_LINDERA_TEXT,
      entrySha256: {
        "lindera.wasm": sha256Hex(wasmBuf),
        "dict.bin": overrides?.corruptDictSha
          ? "0".repeat(64)
          : sha256Hex(dictBuf),
      },
    };
    return toArrayBufferView(
      createTarArchive([
        { name: "manifest.json", data: Buffer.from(JSON.stringify(manifest)) },
        {
          name: "NOTICE-TOKENIZER-LINDERA.txt",
          data: Buffer.from(
            overrides?.noticeText ?? NOTICE_TOKENIZER_LINDERA_TEXT,
            "utf8",
          ),
        },
        { name: "lindera.wasm", data: wasmBuf },
        { name: "dict.bin", data: dictBuf },
      ]),
    );
  }

  it("accepts a valid tokenizer-wasm wasm-bundle .tar in auditPublicOpenStagingDir", () => {
    seedCleanPublicOpenRepo(root);
    const built = buildLinderaTokenizerBundle({
      version: "0.5.0",
      wasmBytes: validWasmBytes,
      dictBytes: validDictBytes,
      sourceProvenance: {
        dictionarySource: "unidic-cwj-2.1.2+naist-jdic-0.6.3b",
        unidicArchiveSha256: PINNED_TOKENIZER_ARCHIVES.unidic.sha256,
        naistArchiveSha256: PINNED_TOKENIZER_ARCHIVES.naistJdic.sha256,
      },
    });
    const extDir = join(root, "frontend/public/packs/extensions");
    mkdirSync(extDir, { recursive: true });
    writeFileSync(join(extDir, "tokenizer-wasm-0.5.0.tar"), built.tarBytes);
    writeMatchingExtensionCatalog(join(root, "frontend/public/packs"), [
      {
        id: "tokenizer-wasm",
        version: "0.5.0",
        fileName: "tokenizer-wasm-0.5.0.tar",
        format: "wasm-bundle",
        bytes: built.tarBytes,
        url: "/packs/extensions/tokenizer-wasm-0.5.0.tar",
        level: "all",
        license: "BSD-3-Clause",
      },
    ]);

    expect(auditPublicOpenStagingDir(root, "frontend/public")).toEqual([]);
  });

  it("fails closed on tampered tokenizer-wasm .tar (bad SHA-256, embedded://, or IPADIC)", () => {
    const cases: Array<{
      label: string;
      tar: Uint8Array<ArrayBuffer>;
      pattern: RegExp;
    }> = [
      {
        label: "bad-sha",
        tar: buildCustomLinderaTar({ corruptDictSha: true }),
        pattern: /SHA-256 mismatch/i,
      },
      {
        label: "embedded-uri",
        tar: buildCustomLinderaTar({
          dictionaryName: "embedded://unidic-cwj",
        }),
        pattern: /embedded:\/\//i,
      },
      {
        label: "ipadic",
        tar: buildCustomLinderaTar({
          dictionaryName: "lindera-ipadic-2.7.0",
        }),
        pattern: /IPADIC/i,
      },
    ];

    for (const c of cases) {
      const caseRoot = mkdtempSync(join(tmpdir(), `jlpt-wasm-${c.label}-`));
      try {
        seedCleanPublicOpenRepo(caseRoot);
        const extDir = join(caseRoot, "frontend/public/packs/extensions");
        mkdirSync(extDir, { recursive: true });
        writeFileSync(join(extDir, "tokenizer-wasm-0.5.0.tar"), c.tar);
        writeMatchingExtensionCatalog(join(caseRoot, "frontend/public/packs"), [
          {
            id: "tokenizer-wasm",
            version: "0.5.0",
            fileName: "tokenizer-wasm-0.5.0.tar",
            format: "wasm-bundle",
            bytes: c.tar,
            url: "/packs/extensions/tokenizer-wasm-0.5.0.tar",
            level: "all",
            license: "BSD-3-Clause",
          },
        ]);

        const violations = auditPublicOpenStagingDir(
          caseRoot,
          "frontend/public",
        );
        expect(violations.some((v) => c.pattern.test(v))).toBe(true);
      } finally {
        rmSync(caseRoot, { recursive: true, force: true });
      }
    }
  });

  it("audits extension catalog URLs against CSP connect-src directly and via staging dir", () => {
    const headers = [
      "/*",
      "  Content-Security-Policy: default-src 'self'; connect-src 'self' https://*.supabase.co https://cdn.allowed.example",
    ].join("\n");

    expect(
      auditExtensionUrlsAgainstCsp(
        [
          {
            id: "tokenizer-wasm",
            url: "/packs/extensions/tokenizer-wasm-0.5.0.tar",
          },
          {
            id: "dict-javi-core",
            url: "https://abc.supabase.co/storage/v1/object/public/dict.json.gz",
          },
          {
            id: "audio-n4-vocab",
            url: "https://cdn.allowed.example/packs/audio-n4-vocab-1.0.0.tar",
          },
        ],
        headers,
      ),
    ).toEqual([]);

    const badViolations = auditExtensionUrlsAgainstCsp(
      [
        {
          id: "audio-n4-vocab",
          url: "https://evil.example.org/packs/audio-n4-vocab-1.0.0.tar",
        },
        {
          id: "dict-javi-core",
          url: "https://supabase.co/packs/dict.json.gz",
        },
        {
          id: "pitch-n4",
          url: "https://abc.supabase.co:8443/packs/pitch-n4-1.0.0.json.gz",
        },
        {
          id: "kanjivg-n4",
          url: "https://cdn.allowed.example:8443/packs/kanjivg-n4-1.0.0.json.gz",
        },
      ],
      headers,
    );
    expect(badViolations).toHaveLength(4);
    expect(badViolations.some((v) => v.includes("evil.example.org"))).toBe(
      true,
    );
    expect(badViolations.some((v) => v.includes("supabase.co/packs"))).toBe(
      true,
    );
    expect(badViolations.some((v) => v.includes("abc.supabase.co:8443"))).toBe(
      true,
    );
    expect(
      badViolations.some((v) => v.includes("cdn.allowed.example:8443")),
    ).toBe(true);

    // Staging integration: URL outside frontend/public/_headers connect-src fails closed
    seedCleanPublicOpenRepo(root);
    writeFileSync(
      join(root, "frontend/public/_headers"),
      "/*\n  Content-Security-Policy: default-src 'self'; connect-src 'self' https://*.supabase.co\n",
    );
    const tarBytes = buildValidAudioTar({ packId: "audio-n4-vocab" });
    writeMatchingExtensionCatalog(join(root, "frontend/public/packs"), [
      {
        id: "audio-n4-vocab",
        version: "1.0.0",
        fileName: "audio-n4-vocab-1.0.0.tar",
        format: "tar-opus",
        bytes: tarBytes,
        url: "https://unlisted.example.org/packs/extensions/audio-n4-vocab-1.0.0.tar",
      },
    ]);
    const stagingViolations = auditPublicOpenStagingDir(
      root,
      "frontend/public",
    );
    expect(
      stagingViolations.some(
        (v) => v.includes("unlisted.example.org") && /connect-src|csp/i.test(v),
      ),
    ).toBe(true);
  });

  it("fails fast on oversized extension .tar exceeding MAX_EXTENSION_BYTES before reading into memory", () => {
    seedCleanPublicOpenRepo(root);
    const extDir = join(root, "frontend/public/packs/extensions");
    mkdirSync(extDir, { recursive: true });
    const hugeTarPath = join(extDir, "audio-n4-vocab-1.0.0.tar");
    writeFileSync(hugeTarPath, "");
    truncateSync(hugeTarPath, MAX_EXTENSION_BYTES + 1);

    const violations = auditPublicOpenStagingDir(root, "frontend/public");
    expect(
      violations.some(
        (v) =>
          v.includes("audio-n4-vocab-1.0.0.tar") &&
          v.includes("MAX_EXTENSION_BYTES"),
      ),
    ).toBe(true);
  });

  it("R-04: rejects altered core table bytes in staged pack even when IDs keep valid open-n4- prefixes", () => {
    seedCleanPublicOpenRepo(root);
    const vocabPath = join(
      root,
      "frontend/dist/packs/n4/1.0.0/vocabulary.json",
    );
    const original = readFileSync(vocabPath, "utf8");
    writeFileSync(vocabPath, `${original}\n`);

    const violations = auditPublicOpenStagingDir(root, "frontend/dist");
    expect(
      violations.some(
        (v) => v.includes("vocabulary.json") && v.includes("sha256 mismatch"),
      ),
    ).toBe(true);
  });

  it("R-06: enforces frontend/dist/_headers tightened CSP and fails when _headers is missing for a non-empty catalog", () => {
    seedCleanPublicOpenRepo(root);
    const tarBytes = buildValidAudioTar({ packId: "audio-n4-vocab" });
    // frontend/public/_headers still allows https://cdn.example.com,
    // but frontend/dist/_headers is tightened to remove it.
    writeFileSync(
      join(root, "frontend/dist/_headers"),
      "/*\n  Content-Security-Policy: default-src 'self'; connect-src 'self' https://project.supabase.co\n",
    );
    writeMatchingExtensionCatalog(join(root, "frontend/dist/packs"), [
      {
        id: "audio-n4-vocab",
        version: "1.0.0",
        fileName: "audio-n4-vocab-1.0.0.tar",
        format: "tar-opus",
        bytes: tarBytes,
        url: "https://cdn.example.com/packs/extensions/audio-n4-vocab-1.0.0.tar",
      },
    ]);

    const tightenedViolations = auditPublicOpenStagingDir(
      root,
      "frontend/dist",
    );
    expect(
      tightenedViolations.some(
        (v) => v.includes("cdn.example.com") && /connect-src|csp/i.test(v),
      ),
    ).toBe(true);

    // Missing _headers in frontend/dist must fail rather than silently skip
    rmSync(join(root, "frontend/dist/_headers"));
    const missingHeadersViolations = auditPublicOpenStagingDir(
      root,
      "frontend/dist",
    );
    expect(
      missingHeadersViolations.some((v) => v.includes("missing _headers file")),
    ).toBe(true);
  });

  it("R-07: rejects fake .opus bytes and truncated OpusHead-only payloads in auditPublicOpenTar", () => {
    const fakeOpusTar = buildValidAudioTar({
      packId: "audio-n4-vocab",
      corruptOpusBytes: true,
    });
    const fakeViolations = auditPublicOpenTar(fakeOpusTar, "audio-n4-vocab");
    expect(
      fakeViolations.some(
        (v) =>
          v.includes("open-n4-vocab-01.opus") && /Ogg\/Opus|OpusHead/i.test(v),
      ),
    ).toBe(true);

    const truncatedTar = buildValidAudioTar({
      packId: "audio-n4-vocab",
      truncatedOpusHeadOnly: true,
    });
    const truncatedViolations = auditPublicOpenTar(
      truncatedTar,
      "audio-n4-vocab",
    );
    expect(
      truncatedViolations.some(
        (v) =>
          v.includes("open-n4-vocab-01.opus") && /Ogg\/Opus|OpusTags/i.test(v),
      ),
    ).toBe(true);
  });

  it("R-04: rejects internally-consistent stale frontend/dist pack that differs from infra/packs", () => {
    seedCleanPublicOpenRepo(root);
    const distPackDir = join(root, "frontend/dist/packs/n4/1.0.0");
    const vocabPath = join(distPackDir, "vocabulary.json");
    const alteredVocab = Buffer.from(
      `${readFileSync(vocabPath, "utf8")}\n`,
      "utf8",
    );
    writeFileSync(vocabPath, alteredVocab);

    // Update frontend/dist manifest.json so frontend/dist is internally consistent
    // yet stale relative to infra/packs
    const manifestPath = join(distPackDir, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      sha256: Record<string, string>;
    };
    manifest.sha256.vocabulary = sha256Hex(alteredVocab);
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

    const result = verifyPublicOpenGate({
      root,
      trackedFiles: ["README.md"],
    });
    expect(result.ok).toBe(false);
    expect(
      result.violations.some(
        (v) =>
          v.includes("cross-stage parity") &&
          v.includes("frontend/dist/packs/n4/1.0.0/manifest.json") &&
          v.includes("sha256.vocabulary"),
      ),
    ).toBe(true);
  });

  it("R-04: rejects extra sha256 key (e.g. retiredTable) added only to frontend/dist manifest.json", () => {
    seedCleanPublicOpenRepo(root);
    const manifestPath = join(
      root,
      "frontend/dist/packs/n4/1.0.0/manifest.json",
    );
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      sha256: Record<string, string>;
    };
    manifest.sha256.retiredTable = "a".repeat(64);
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

    const result = verifyPublicOpenGate({
      root,
      trackedFiles: ["README.md"],
    });
    expect(result.ok).toBe(false);
    expect(
      result.violations.some(
        (v) =>
          v.includes("cross-stage parity") &&
          v.includes("frontend/dist/packs/n4/1.0.0/manifest.json") &&
          v.includes("sha256.retiredTable"),
      ),
    ).toBe(true);
  });

  it("R-04: rejects manifest.json with injected prototype key via byte-level cross-stage parity", () => {
    seedCleanPublicOpenRepo(root);
    const manifestPath = join(
      root,
      "frontend/dist/packs/n4/1.0.0/manifest.json",
    );
    const raw = readFileSync(manifestPath, "utf8");
    const injected = raw.replace(
      '"sha256": {',
      `"sha256": {\n    "prototype": "${"0".repeat(64)}",`,
    );
    expect(injected).not.toBe(raw);
    writeFileSync(manifestPath, injected);

    const result = verifyPublicOpenGate({
      root,
      trackedFiles: ["README.md"],
    });
    expect(result.ok).toBe(false);
    expect(
      result.violations.some(
        (v) =>
          v.includes("cross-stage parity") &&
          v.includes("frontend/dist/packs/n4/1.0.0/manifest.json") &&
          v.includes("bytes differ"),
      ),
    ).toBe(true);
  });

  it("R-04: returns ok: false without throwing when staged index.json is replaced by a directory (EISDIR)", () => {
    seedCleanPublicOpenRepo(root);
    const distIndexPath = join(root, "frontend/dist/packs/index.json");
    rmSync(distIndexPath);
    mkdirSync(distIndexPath);

    const result = verifyPublicOpenGate({
      root,
      trackedFiles: ["README.md"],
    });
    expect(result.ok).toBe(false);
    expect(
      result.violations.some(
        (v) =>
          v.includes("cross-stage parity") &&
          v.includes("frontend/dist/packs/index.json"),
      ),
    ).toBe(true);
  });
});

describe("auditPublicOpenStagingDir — 3D asset manifest allowlist & hasExams guard", () => {
  it("allows 3D assets declared in frontend/public/assets/3d/asset-manifest.json and rejects undeclared files", () => {
    seedCleanPublicOpenRepo(root);
    const pub3d = join(root, "frontend/public/assets/3d");
    const dist3d = join(root, "frontend/dist/assets/3d");
    mkdirSync(join(pub3d, "models"), { recursive: true });
    mkdirSync(join(dist3d, "models"), { recursive: true });

    const manifestJson = JSON.stringify(
      {
        schemaVersion: 1,
        totalBytes: 4,
        mobileBytes: 4,
        entries: [
          {
            path: "models/torii-gate-lod0.glb",
            bytes: 4,
            sha256: sha256Hex(Buffer.from("glTF")),
            tier: "shared",
          },
        ],
      },
      null,
      2,
    );
    writeFileSync(join(pub3d, "asset-manifest.json"), manifestJson);
    writeFileSync(join(pub3d, "models/torii-gate-lod0.glb"), "glTF");
    writeFileSync(join(dist3d, "asset-manifest.json"), manifestJson);
    writeFileSync(join(dist3d, "models/torii-gate-lod0.glb"), "glTF");

    expect(auditPublicOpenStagingDir(root, "frontend/public")).toEqual([]);
    expect(auditPublicOpenStagingDir(root, "frontend/dist")).toEqual([]);

    // Undeclared file under assets/3d/** must be rejected in both staging dirs
    writeFileSync(join(pub3d, "models/undeclared.glb"), "bad");
    writeFileSync(join(dist3d, "models/undeclared.glb"), "bad");

    const pubViolations = auditPublicOpenStagingDir(root, "frontend/public");
    expect(pubViolations.some((v) => v.includes("undeclared.glb"))).toBe(true);

    const distViolations = auditPublicOpenStagingDir(root, "frontend/dist");
    expect(distViolations.some((v) => v.includes("undeclared.glb"))).toBe(true);
  });

  it("H5: fails public-open gate when a declared 3D asset is missing, byte-tampered, has disallowed extension, or exceeds 12 MB", () => {
    seedCleanPublicOpenRepo(root);
    const pub3d = join(root, "frontend/public/assets/3d");
    const dist3d = join(root, "frontend/dist/assets/3d");
    mkdirSync(join(pub3d, "models"), { recursive: true });
    mkdirSync(join(dist3d, "models"), { recursive: true });

    const goodContent = Buffer.from("glTF-valid-payload");
    const manifestJson = JSON.stringify(
      {
        schemaVersion: 1,
        totalBytes: goodContent.byteLength,
        mobileBytes: goodContent.byteLength,
        entries: [
          {
            path: "models/torii-gate-lod0.glb",
            bytes: goodContent.byteLength,
            sha256: sha256Hex(goodContent),
            tier: "shared",
          },
        ],
      },
      null,
      2,
    );
    writeFileSync(join(pub3d, "asset-manifest.json"), manifestJson);
    writeFileSync(join(pub3d, "models/torii-gate-lod0.glb"), goodContent);
    writeFileSync(join(dist3d, "asset-manifest.json"), manifestJson);
    writeFileSync(join(dist3d, "models/torii-gate-lod0.glb"), goodContent);

    expect(verifyPublicOpenGate({ root, trackedFiles: ["README.md"] }).ok).toBe(
      true,
    );

    // 1) Byte-tampered declared 3D asset in dist must fail the gate
    writeFileSync(
      join(dist3d, "models/torii-gate-lod0.glb"),
      Buffer.from("glTF-TAMPERED-data"),
    );
    const tamperedGate = verifyPublicOpenGate({
      root,
      trackedFiles: ["README.md"],
    });
    expect(tamperedGate.ok).toBe(false);
    expect(
      tamperedGate.violations.some(
        (v) =>
          v.includes("models/torii-gate-lod0.glb") &&
          v.includes("sha256 mismatch"),
      ),
    ).toBe(true);

    // 2) Missing declared 3D asset in dist must fail the gate
    rmSync(join(dist3d, "models/torii-gate-lod0.glb"));
    const missingGate = verifyPublicOpenGate({
      root,
      trackedFiles: ["README.md"],
    });
    expect(missingGate.ok).toBe(false);
    expect(
      missingGate.violations.some(
        (v) =>
          v.includes("models/torii-gate-lod0.glb") &&
          v.includes("missing declared 3D asset"),
      ),
    ).toBe(true);

    // 3) Disallowed extension in asset-manifest.json must fail
    const badExtManifest = JSON.stringify({
      schemaVersion: 1,
      totalBytes: 4,
      mobileBytes: 4,
      entries: [
        {
          path: "models/evil.js",
          bytes: 4,
          sha256: sha256Hex(Buffer.from("1234")),
          tier: "shared",
        },
      ],
    });
    writeFileSync(join(pub3d, "asset-manifest.json"), badExtManifest);
    const badExtViolations = auditPublicOpenStagingDir(root, "frontend/public");
    expect(
      badExtViolations.some((v) => v.includes("disallowed extension")),
    ).toBe(true);

    // 4) Exceeding 12 MB ceiling must fail
    const oversizeBytes = 12 * 1024 * 1024 + 1;
    const oversizeManifest = JSON.stringify({
      schemaVersion: 1,
      totalBytes: oversizeBytes,
      mobileBytes: oversizeBytes,
      entries: [
        {
          path: "models/torii-gate-lod0.glb",
          bytes: oversizeBytes,
          sha256: sha256Hex(goodContent),
          tier: "shared",
        },
      ],
    });
    writeFileSync(join(pub3d, "asset-manifest.json"), oversizeManifest);
    const oversizeViolations = auditPublicOpenStagingDir(
      root,
      "frontend/public",
    );
    expect(
      oversizeViolations.some((v) => v.includes("exceeds 12 MB ceiling")),
    ).toBe(true);
  });

  it("rejects hasExams: true in packs/index.json for public-open builds", () => {
    seedCleanPublicOpenRepo(root);
    const indexPath = join(root, "frontend/public/packs/index.json");
    const parsed = JSON.parse(readFileSync(indexPath, "utf8")) as {
      levels: Array<Record<string, unknown>>;
    };
    const firstLevel = parsed.levels[0];
    expect(firstLevel).toBeDefined();
    if (firstLevel) {
      firstLevel.hasExams = true;
    }
    writeFileSync(indexPath, `${JSON.stringify(parsed, null, 2)}\n`);

    const violations = auditPublicOpenStagingDir(root, "frontend/public");
    expect(violations.some((v) => v.includes("hasExams"))).toBe(true);
  });
});
