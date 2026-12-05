import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { verifyExtensionsIndex, writeExtensionsIndex } from "./extensions";
import {
  NOTICE_TOKENIZER_BSD3_TEXT,
  buildTokenizerPackManifest,
  serializeTokenizerDictPayload,
  validateTokenizerDictPayload,
} from "./tokenizer-pack";

const tempDirs: string[] = [];

function makeTempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "luyen-tokenizer-pack-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("tokenizer-pack (SEC-E12-01 / BSD-3-Clause)", () => {
  it("builds a valid tokenizer-wasm ExtensionPackEntry for BSD-3-Clause and computes raw SHA-256", () => {
    const bytes = new TextEncoder().encode("abc");
    // Known-good SHA-256 of "abc" from FIPS 180-4
    const expectedSha256 =
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

    const entry = buildTokenizerPackManifest({
      version: "1.0.0",
      url: "/packs/extensions/tokenizer-wasm-1.0.0.json",
      bytes,
      license: "BSD-3-Clause",
      noticeText: NOTICE_TOKENIZER_BSD3_TEXT,
    });

    expect(entry.id).toBe("tokenizer-wasm");
    expect(entry.license).toBe("BSD-3-Clause");
    expect(entry.sha256).toBe(expectedSha256);
    expect(entry.sizeBytes).toBe(3);

    const root = makeTempRoot();
    const outDir = join(root, "frontend/public/packs");
    writeExtensionsIndex(outDir, {
      version: "1.0.0",
      updatedAt: "2026-11-27T00:00:00Z",
      packs: [entry],
    });
    expect(verifyExtensionsIndex(root)).toEqual([]);
  });

  it("rejects GPL-2.0 and any license other than BSD-3-Clause", () => {
    const bytes = new Uint8Array([1, 2, 3]);
    for (const badLicense of ["GPL-2.0", "LGPL-2.1", "CC-BY-SA-4.0", ""]) {
      expect(() =>
        buildTokenizerPackManifest({
          version: "1.0.0",
          url: "/packs/extensions/tokenizer-wasm-1.0.0.json",
          bytes,
          license: badLicense,
          noticeText: NOTICE_TOKENIZER_BSD3_TEXT,
        }),
      ).toThrow(/BSD-3-Clause/);
    }
  });

  it("rejects missing or empty NOTICE text", () => {
    const bytes = new Uint8Array([1, 2, 3]);
    for (const emptyNotice of ["", "   \n\t  "]) {
      expect(() =>
        buildTokenizerPackManifest({
          version: "1.0.0",
          url: "/packs/extensions/tokenizer-wasm-1.0.0.json",
          bytes,
          license: "BSD-3-Clause",
          noticeText: emptyNotice,
        }),
      ).toThrow(/notice/i);
    }
  });

  it("serializes and validates a static BSD-3 dictionary payload for tokenizer-wasm", () => {
    const payloadBytes = serializeTokenizerDictPayload({
      dictionaryName: "IPADIC-BSD3",
      license: "BSD-3-Clause",
      noticeText: NOTICE_TOKENIZER_BSD3_TEXT,
      entries: [
        {
          surface: "図書館",
          readingKatakana: "トショカン",
          baseForm: "図書館",
          pos: "名詞",
          jlpt: "n5",
          pitch: [2],
        },
      ],
    });

    const decoded = JSON.parse(new TextDecoder().decode(payloadBytes));
    const validated = validateTokenizerDictPayload(decoded);
    expect(validated.license).toBe("BSD-3-Clause");
    expect(validated.entries).toHaveLength(1);
    expect(validated.entries[0]?.readingKatakana).toBe("トショカン");

    expect(() =>
      validateTokenizerDictPayload({ ...decoded, license: "GPL-2.0" }),
    ).toThrow(/BSD-3-Clause/);
  });
});
