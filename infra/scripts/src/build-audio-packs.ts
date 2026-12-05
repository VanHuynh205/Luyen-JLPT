import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isSafeEntryPath } from "../../../frontend/src/core/extensions/validate";

export interface AudioPackManifest {
  packId: "audio-n4-exams" | "audio-n4-vocab";
  version: string;
  codec: "opus";
  bitrateKbps: number;
  tracks: Record<string, { path: string; durationSec: number; sha256: string }>;
}

export function buildFfmpegOpusArgs(
  inputPath: string,
  outputPath: string,
  bitrateKbps = 28,
): string[] {
  if (
    !Number.isInteger(bitrateKbps) ||
    bitrateKbps < 24 ||
    bitrateKbps > 32
  ) {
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

export function createTarArchive(
  entries: Array<{ name: string; data: Buffer }>,
): Buffer {
  const chunks: Buffer[] = [];
  for (const entry of entries) {
    if (!isSafeEntryPath(entry.name)) {
      throw new Error(`Unsafe tar entry name: ${entry.name}`);
    }
    const header = Buffer.alloc(512, 0);
    header.write(entry.name, 0, Math.min(entry.name.length, 100), "utf8");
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
  options?: { version?: string; bitrateKbps?: number },
): { tarPath: string; sha256: string; sizeBytes: number } {
  const version = options?.version ?? "1.0.0";
  const bitrateKbps = options?.bitrateKbps ?? 28;
  const manifestFile = join(root, "infra/dataset_n4_exams/manifest.json");
  if (!existsSync(manifestFile)) {
    throw new Error(`Missing exam manifest: ${manifestFile}`);
  }
  const examManifest = JSON.parse(readFileSync(manifestFile, "utf8")) as {
    exams: ExamManifestRow[];
  };

  // Keep heavy .opus/.tar outputs strictly in infra/extensions-dist/ (never frontend/public/packs/).
  const outDir = join(root, "infra/extensions-dist/n4");
  const workDir = join(outDir, ".opus-work");
  mkdirSync(workDir, { recursive: true });

  const tracks: AudioPackManifest["tracks"] = {};
  const tarEntries: Array<{ name: string; data: Buffer }> = [];

  for (const exam of examManifest.exams) {
    if (!exam.hasSourceAudio) continue;
    const audioSourceDir = join(root, "infra/dataset_n4_exams/audio", exam.id);
    if (!existsSync(audioSourceDir)) continue;
    const audioFiles = readdirSync(audioSourceDir)
      .filter((name) => /\.(mp3|wav|m4a|ogg)$/i.test(name))
      .sort();
    for (const file of audioFiles) {
      const base = file.replace(/\.[^.]+$/, "");
      const entryPath = `${exam.id}/${base}.opus`;
      const inputPath = join(audioSourceDir, file);
      const outputPath = join(workDir, `${exam.id}-${base}.opus`);
      execFileSync(
        "ffmpeg",
        buildFfmpegOpusArgs(inputPath, outputPath, bitrateKbps),
        { stdio: "inherit" },
      );
      const data = readFileSync(outputPath);
      const sha256 = createHash("sha256").update(data).digest("hex");
      tracks[entryPath] = { path: entryPath, durationSec: 0, sha256 };
      tarEntries.push({ name: entryPath, data });
    }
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

  const tarBytes = createTarArchive([
    { name: "manifest.json", data: manifestBytes },
    ...tarEntries,
  ]);
  const tarPath = join(outDir, `audio-n4-exams-${version}.tar`);
  writeFileSync(tarPath, tarBytes);
  const sha256 = createHash("sha256").update(tarBytes).digest("hex");
  return { tarPath, sha256, sizeBytes: tarBytes.byteLength };
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const result = buildAudioPacks(root);
  console.log(JSON.stringify(result, null, 2));
}
