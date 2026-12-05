import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ExtensionsIndex } from "../../../frontend/src/core/extensions/types";
import { verifyExtensionsIndex, writeExtensionsIndex } from "./extensions";

const tempDirs: string[] = [];

function makeTempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "luyen-ext-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const validIndex: ExtensionsIndex = {
  version: "1.0.0",
  updatedAt: "2026-11-27T00:00:00Z",
  packs: [
    {
      id: "audio-n4-exams",
      version: "1.0.0",
      level: "n4",
      access: "private-signed",
      url: "https://cdn.luyenjlpt.vn/extensions/audio-n4-exams-1.0.0.tar",
      sha256: "a".repeat(64),
      sizeBytes: 18_500_000,
      uncompressedSizeBytes: 18_500_000,
      format: "tar-opus",
      license: "Private Study Group",
      descriptionVi: "Âm thanh nghe hiểu JLPT N4 nén Opus",
    },
  ],
};

describe("extensions index pipeline", () => {
  it("returns no errors when extensions-index.json does not exist yet", () => {
    const root = makeTempRoot();
    expect(verifyExtensionsIndex(root)).toEqual([]);
  });

  it("writes and verifies a valid extensions-index.json", () => {
    const root = makeTempRoot();
    const outDir = join(root, "frontend/public/packs");
    writeExtensionsIndex(outDir, validIndex);
    expect(verifyExtensionsIndex(root)).toEqual([]);
  });

  it("reports validation errors for invalid extensions-index.json", () => {
    const root = makeTempRoot();
    const outDir = join(root, "frontend/public/packs");
    mkdirSync(outDir, { recursive: true });
    writeFileSync(
      join(outDir, "extensions-index.json"),
      JSON.stringify({
        ...validIndex,
        packs: [{ ...validIndex.packs[0], url: "http://evil.example/p.tar" }],
      }),
      "utf8",
    );
    const errors = verifyExtensionsIndex(root);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]).toMatch(/unsafe-url/);
  });
});
