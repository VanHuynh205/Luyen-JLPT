import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  ExtensionPackEntry,
  ExtensionsIndex,
} from "../../../frontend/src/core/extensions/types";
import {
  PUBLIC_OPEN_EXTENSION_IDS,
  PUBLIC_OPEN_LICENSES,
  type PackProfile,
  verifyExtensionsIndex,
  writeExtensionsIndex,
} from "./extensions";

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

const publicVocabAudioPack: ExtensionPackEntry = {
  id: "audio-n4-vocab",
  version: "1.0.0",
  level: "n4",
  access: "public",
  url: "https://cdn.luyenjlpt.vn/extensions/audio-n4-vocab-1.0.0.tar",
  sha256: "b".repeat(64),
  sizeBytes: 12_000_000,
  uncompressedSizeBytes: 12_000_000,
  format: "tar-opus",
  license: "CC-BY-4.0",
  descriptionVi: "Âm thanh từ vựng JLPT N4 mở (CC-BY-4.0)",
};

const validPublicIndex: ExtensionsIndex = {
  version: "1.0.0",
  updatedAt: "2026-11-27T00:00:00Z",
  packs: [publicVocabAudioPack],
};

const personalExamIndex: ExtensionsIndex = {
  version: "1.0.0",
  updatedAt: "2026-11-27T00:00:00Z",
  packs: [
    {
      id: "audio-n4-exams",
      version: "1.0.0",
      level: "n4",
      access: "public",
      url: "http://localhost:4173/extensions/audio-n4-exams-1.0.0.tar",
      sha256: "a".repeat(64),
      sizeBytes: 18_500_000,
      uncompressedSizeBytes: 18_500_000,
      format: "tar-opus",
      license: "Personal-Study-Only",
      descriptionVi: "Âm thanh nghe hiểu JLPT N4 nén Opus",
    },
  ],
};

function writeRawIndex(root: string, payload: unknown): void {
  const outDir = join(root, "frontend/public/packs");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(
    join(outDir, "extensions-index.json"),
    JSON.stringify(payload),
    "utf8",
  );
}

describe("public-open extension allowlists", () => {
  it("exports the exact 10 approved public-open extension IDs", () => {
    expect([...PUBLIC_OPEN_EXTENSION_IDS]).toEqual([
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
    expect(PUBLIC_OPEN_EXTENSION_IDS.size).toBe(10);
    expect(PUBLIC_OPEN_EXTENSION_IDS.has("audio-n4-exams")).toBe(false);
    expect(PUBLIC_OPEN_EXTENSION_IDS.has("audio-n3-choukai")).toBe(false);
  });

  it("exports the exact 6 approved public-open licenses", () => {
    expect([...PUBLIC_OPEN_LICENSES]).toEqual([
      "CC-BY-4.0",
      "CC-BY-SA-3.0",
      "CC-BY-SA-4.0",
      "BSD-3-Clause",
      "MIT",
      "Unicode-3.0",
    ]);
    expect(PUBLIC_OPEN_LICENSES.size).toBe(6);
  });
});

describe("extensions index pipeline", () => {
  it("returns no errors when extensions-index.json does not exist yet", () => {
    const root = makeTempRoot();
    expect(verifyExtensionsIndex(root)).toEqual([]);
    expect(verifyExtensionsIndex(root, { profile: "personal-study" })).toEqual(
      [],
    );
  });

  it("writes and verifies a valid public-open extensions-index.json by default", () => {
    const root = makeTempRoot();
    const outDir = join(root, "frontend/public/packs");
    writeExtensionsIndex(outDir, validPublicIndex);
    expect(verifyExtensionsIndex(root)).toEqual([]);
    expect(verifyExtensionsIndex(root, { profile: "public-open" })).toEqual([]);
  });

  it("accepts every license in PUBLIC_OPEN_LICENSES under public-open", () => {
    for (const license of PUBLIC_OPEN_LICENSES) {
      const root = makeTempRoot();
      const outDir = join(root, "frontend/public/packs");
      writeExtensionsIndex(outDir, {
        ...validPublicIndex,
        packs: [{ ...publicVocabAudioPack, license }],
      });
      expect(verifyExtensionsIndex(root, { profile: "public-open" })).toEqual(
        [],
      );
    }
  });

  it("allows personal-study localhost exam packs while rejecting private-signed HTTPS exam packs and unsafe URLs", () => {
    const root = makeTempRoot();
    const outDir = join(root, "frontend/public/packs");
    const profile: PackProfile = "personal-study";
    writeExtensionsIndex(outDir, personalExamIndex, { profile });
    expect(verifyExtensionsIndex(root, { profile })).toEqual([]);

    const privateHttpsExamIndex: ExtensionsIndex = {
      ...personalExamIndex,
      packs: [
        {
          ...personalExamIndex.packs[0],
          access: "private-signed",
          url: "https://cdn.luyenjlpt.vn/extensions/audio-n4-exams-1.0.0.tar",
        },
      ],
    };
    expect(() =>
      writeExtensionsIndex(outDir, privateHttpsExamIndex, { profile }),
    ).toThrow(/audio-n4-exams/);
    writeRawIndex(root, privateHttpsExamIndex);
    const privateErrors = verifyExtensionsIndex(root, { profile });
    expect(privateErrors.length).toBeGreaterThan(0);
    expect(privateErrors.join("\n")).toMatch(/audio-n4-exams/);

    writeRawIndex(root, {
      ...personalExamIndex,
      packs: [
        { ...personalExamIndex.packs[0], url: "http://evil.example/p.tar" },
      ],
    });
    const errors = verifyExtensionsIndex(root, { profile });
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]).toMatch(/unsafe-url/);
  });

  it("reports validation errors for structurally invalid extensions-index.json", () => {
    const root = makeTempRoot();
    writeRawIndex(root, {
      ...validPublicIndex,
      packs: [{ ...publicVocabAudioPack, url: "http://evil.example/p.tar" }],
    });
    const errors = verifyExtensionsIndex(root);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]).toMatch(/unsafe-url/);
  });

  it("rejects audio-n4-exams in public-open even with public access and CC-BY-4.0 license", () => {
    const root = makeTempRoot();
    writeRawIndex(root, {
      ...personalExamIndex,
      packs: [
        {
          ...personalExamIndex.packs[0],
          access: "public",
          url: "https://cdn.luyenjlpt.vn/extensions/audio-n4-exams-1.0.0.tar",
          license: "CC-BY-4.0",
        },
      ],
    });
    const errors = verifyExtensionsIndex(root);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.join("\n")).toMatch(/audio-n4-exams/);
  });

  it("rejects private-signed access in public-open even for an allowlisted pack", () => {
    const root = makeTempRoot();
    writeRawIndex(root, {
      ...validPublicIndex,
      packs: [{ ...publicVocabAudioPack, access: "private-signed" }],
    });
    const errors = verifyExtensionsIndex(root);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.join("\n")).toMatch(/private-signed/);
  });

  it("rejects nemo packs by ID or URL in public-open", () => {
    const rootById = makeTempRoot();
    writeRawIndex(rootById, {
      ...validPublicIndex,
      packs: [
        {
          ...publicVocabAudioPack,
          id: "audio-n4-vocab-nemo",
          license: "CC-BY-4.0",
        },
      ],
    });
    const idErrors = verifyExtensionsIndex(rootById);
    expect(idErrors.length).toBeGreaterThan(0);
    expect(idErrors.join("\n")).toMatch(/nemo/i);

    const rootByUrl = makeTempRoot();
    writeRawIndex(rootByUrl, {
      ...validPublicIndex,
      packs: [
        {
          ...publicVocabAudioPack,
          url: "https://cdn.luyenjlpt.vn/extensions/audio-n4-vocab-nemo-1.0.0.tar",
        },
      ],
    });
    const urlErrors = verifyExtensionsIndex(rootByUrl);
    expect(urlErrors.length).toBeGreaterThan(0);
    expect(urlErrors.join("\n")).toMatch(/nemo/i);
  });

  it("rejects unknown pack IDs outside PUBLIC_OPEN_EXTENSION_IDS in public-open", () => {
    const root = makeTempRoot();
    writeRawIndex(root, {
      ...validPublicIndex,
      packs: [{ ...publicVocabAudioPack, id: "audio-n3-choukai" }],
    });
    const errors = verifyExtensionsIndex(root);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.join("\n")).toMatch(/audio-n3-choukai/);
  });

  it("rejects NC, ND, VOICEVOX Nemo, and other non-allowlisted licenses in public-open", () => {
    const forbiddenLicenses = [
      "CC-BY-NC-4.0",
      "CC-BY-ND-4.0",
      "CC-BY-NC-SA-4.0",
      "VOICEVOX-Nemo-Terms",
      "VOICEVOX Nemo",
      "Personal-Study-Only",
      "Private Study Group",
      "GPL-2.0",
    ];
    for (const license of forbiddenLicenses) {
      const root = makeTempRoot();
      writeRawIndex(root, {
        ...validPublicIndex,
        packs: [{ ...publicVocabAudioPack, license }],
      });
      const errors = verifyExtensionsIndex(root);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.join("\n")).toContain(license);
    }
  });

  it("allows localhost HTTP exam URLs in personal-study profile and rejects them in public-open profile", () => {
    const root = makeTempRoot();
    writeRawIndex(root, {
      ...personalExamIndex,
      packs: [
        {
          ...personalExamIndex.packs[0],
          access: "public",
          url: "http://localhost:4173/extensions/audio-n4-exams-1.0.0.tar",
        },
      ],
    });
    expect(verifyExtensionsIndex(root, { profile: "personal-study" })).toEqual(
      [],
    );

    const publicRoot = makeTempRoot();
    writeRawIndex(publicRoot, {
      ...validPublicIndex,
      packs: [
        {
          ...publicVocabAudioPack,
          url: "http://localhost:4173/extensions/audio-n4-vocab-1.0.0.tar",
        },
      ],
    });
    const publicErrors = verifyExtensionsIndex(publicRoot, {
      profile: "public-open",
    });
    expect(publicErrors.length).toBeGreaterThan(0);
    expect(publicErrors.join("\n")).toMatch(/unsafe-url/);
  });
});
