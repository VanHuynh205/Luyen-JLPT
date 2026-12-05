import { describe, expect, it } from "vitest";
import {
  type AudioPackManifest,
  buildFfmpegOpusArgs,
  createTarArchive,
} from "./build-audio-packs";

describe("buildFfmpegOpusArgs", () => {
  it("encodes mono Opus clamped strictly to 24-32 kbps", () => {
    const args = buildFfmpegOpusArgs("in.mp3", "out.opus", 28);
    expect(args).toContain("libopus");
    expect(args).toContain("28k");
    expect(args).toContain("1");
    expect(args).toContain("voip");
    expect(() => buildFfmpegOpusArgs("in.mp3", "out.opus", 16)).toThrow(
      /24.*32/,
    );
    expect(() => buildFfmpegOpusArgs("in.mp3", "out.opus", 64)).toThrow(
      /24.*32/,
    );
  });

  it("packages manifest and opus entries into a POSIX tar archive", () => {
    const manifest: AudioPackManifest = {
      packId: "audio-n4-exams",
      version: "1.0.0",
      codec: "opus",
      bitrateKbps: 28,
      tracks: {
        "n4-2024-07/full.opus": {
          path: "n4-2024-07/full.opus",
          durationSec: 1800,
          sha256: "a".repeat(64),
        },
      },
    };
    const tar = createTarArchive([
      {
        name: "manifest.json",
        data: Buffer.from(JSON.stringify(manifest), "utf8"),
      },
      {
        name: "n4-2024-07/full.opus",
        data: Buffer.from([0x4f, 0x67, 0x67, 0x53]),
      },
    ]);
    expect(tar.byteLength % 512).toBe(0);
    expect(tar.toString("utf8", 0, 13)).toBe("manifest.json");
  });
});
