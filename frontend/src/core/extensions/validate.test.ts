import { describe, expect, it } from "vitest";
import {
  MAX_EXTENSION_BYTES,
  isAllowedExtensionUrl,
  isAudioPackId,
  isSafeEntryPath,
  safeJsonParse,
  validateExtensionsIndex,
} from "./validate";

const VALID_SHA = "a".repeat(64);
const basePack = {
  id: "audio-n4-exams",
  version: "1.0.0",
  level: "n4",
  access: "private-signed",
  url: "https://cdn.luyenjlpt.vn/extensions/audio-n4-exams-1.0.0.tar",
  sha256: VALID_SHA,
  sizeBytes: 18_500_000,
  uncompressedSizeBytes: 18_500_000,
  format: "tar-opus",
  license: "Private Study Group",
  descriptionVi: "Âm thanh nghe hiểu JLPT N4 nén Opus",
};

describe("validateExtensionsIndex", () => {
  it("accepts a valid extensions-index.json with public and private-signed entries", () => {
    const res = validateExtensionsIndex({
      version: "1.0.0",
      updatedAt: "2026-11-27T00:00:00Z",
      packs: [
        basePack,
        {
          ...basePack,
          id: "kanjivg-n4",
          access: "public",
          url: "/packs/extensions/kanjivg-n4-1.0.0.json",
          format: "json",
          sizeBytes: 512_000,
          uncompressedSizeBytes: 512_000,
        },
      ],
    });
    expect(res.ok).toBe(true);
  });

  it("rejects non-HTTPS URLs in production mode and allows localhost only when allowLocalhost is true", () => {
    const prodRes = validateExtensionsIndex({
      version: "1.0.0",
      updatedAt: "2026-11-27T00:00:00Z",
      packs: [{ ...basePack, url: "http://evil.example/pack.tar" }],
    });
    expect(prodRes.ok).toBe(false);
    if (!prodRes.ok) expect(prodRes.error.code).toBe("unsafe-url");

    expect(isAllowedExtensionUrl("http://127.0.0.1:8080/pack.tar", false)).toBe(
      false,
    );
    expect(isAllowedExtensionUrl("http://127.0.0.1:8080/pack.tar", true)).toBe(
      true,
    );
    expect(isAllowedExtensionUrl("https://user:pass@cdn.example/p.tar")).toBe(
      false,
    );
    expect(isAllowedExtensionUrl("/packs/extensions/meta.json")).toBe(true);
    expect(isAllowedExtensionUrl("/packs/extensions/../secret.json")).toBe(
      false,
    );
  });

  it("rejects packs exceeding 100 MB compressed or uncompressed limit", () => {
    expect(MAX_EXTENSION_BYTES).toBe(104_857_600);
    const res = validateExtensionsIndex({
      version: "1.0.0",
      updatedAt: "2026-11-27T00:00:00Z",
      packs: [{ ...basePack, uncompressedSizeBytes: 104_857_601 }],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("size-limit");

    const resCompressed = validateExtensionsIndex({
      version: "1.0.0",
      updatedAt: "2026-11-27T00:00:00Z",
      packs: [{ ...basePack, sizeBytes: 104_857_601 }],
    });
    expect(resCompressed.ok).toBe(false);
    if (!resCompressed.ok) expect(resCompressed.error.code).toBe("size-limit");
  });

  it("rejects duplicate pack ids, unknown ids, and invalid sha256 or version", () => {
    const dup = validateExtensionsIndex({
      version: "1.0.0",
      updatedAt: "2026-11-27T00:00:00Z",
      packs: [basePack, basePack],
    });
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.error.code).toBe("schema");

    const unknownId = validateExtensionsIndex({
      version: "1.0.0",
      updatedAt: "2026-11-27T00:00:00Z",
      packs: [{ ...basePack, id: "evil-pack" }],
    });
    expect(unknownId.ok).toBe(false);

    const badSha = validateExtensionsIndex({
      version: "1.0.0",
      updatedAt: "2026-11-27T00:00:00Z",
      packs: [{ ...basePack, sha256: "not-a-sha" }],
    });
    expect(badSha.ok).toBe(false);
  });

  it("strips prototype-pollution keys and enforces max depth in safeJsonParse", () => {
    const parsed = safeJsonParse(
      '{"ok":1,"__proto__":{"polluted":true},"constructor":{"bad":1},"prototype":{"x":2}}',
    ) as Record<string, unknown>;
    expect(parsed.ok).toBe(1);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.hasOwn(parsed, "__proto__")).toBe(false);
    expect(Object.hasOwn(parsed, "constructor")).toBe(false);
    expect(Object.hasOwn(parsed, "prototype")).toBe(false);
    expect(() => safeJsonParse("[".repeat(20) + "]".repeat(20), 16)).toThrow(
      /depth/i,
    );
    // Default maxDepth (32) allows depth 19 (e.g. real KanjiVG Joyo) and rejects depth 35.
    expect(() => safeJsonParse("[".repeat(20) + "]".repeat(20))).not.toThrow();
    expect(() => safeJsonParse("[".repeat(36) + "]".repeat(36))).toThrow(
      /depth/i,
    );
  });

  it("rejects path traversal, dot segments, trailing slash, and null bytes in entry paths", () => {
    expect(isSafeEntryPath("n4-2024-07/q01.opus")).toBe(true);
    expect(isSafeEntryPath("manifest.json")).toBe(true);
    expect(isSafeEntryPath("../other/file.opus")).toBe(false);
    expect(isSafeEntryPath("a/./b.opus")).toBe(false);
    expect(isSafeEntryPath("./a.opus")).toBe(false);
    expect(isSafeEntryPath("a/.")).toBe(false);
    expect(isSafeEntryPath("a/b/")).toBe(false);
    expect(isSafeEntryPath("a\0b.opus")).toBe(false);
    expect(isSafeEntryPath("/abs/path.opus")).toBe(false);
    expect(isSafeEntryPath("a//b.opus")).toBe(false);
    expect(isSafeEntryPath("a\\b.opus")).toBe(false);
  });

  it("rejects tar-opus format for dict-javi-core while allowing json and json-gzip", () => {
    const badDict = validateExtensionsIndex({
      version: "1.0.0",
      updatedAt: "2026-12-08T00:00:00Z",
      packs: [
        {
          ...basePack,
          id: "dict-javi-core",
          level: "all",
          access: "public",
          url: "https://cdn.luyenjlpt.vn/extensions/dict-javi-core-2.0.0.tar",
          format: "tar-opus",
          license: "CC-BY-SA-4.0",
        },
      ],
    });
    expect(badDict.ok).toBe(false);
    if (!badDict.ok) {
      expect(badDict.error.code).toBe("schema");
      expect(badDict.error.detail).toBe("packs[0].format");
    }

    for (const format of ["json", "json-gzip"] as const) {
      const okDict = validateExtensionsIndex({
        version: "1.0.0",
        updatedAt: "2026-12-08T00:00:00Z",
        packs: [
          {
            ...basePack,
            id: "dict-javi-core",
            level: "all",
            access: "public",
            url: `https://cdn.luyenjlpt.vn/extensions/dict-javi-core-2.0.0.${format === "json-gzip" ? "json.gz" : "json"}`,
            format,
            license: "CC-BY-SA-4.0",
          },
        ],
      });
      expect(okDict.ok, format).toBe(true);
    }
  });

  it("enforces tar-opus format for all audio pack IDs", () => {
    expect(isAudioPackId("audio-n4-vocab")).toBe(true);
    expect(isAudioPackId("audio-n4-exams")).toBe(true);
    expect(isAudioPackId("audio-n3-vocab")).toBe(true);
    expect(isAudioPackId("dict-javi-core")).toBe(false);
    expect(isAudioPackId("kanjivg-n4")).toBe(false);

    for (const id of [
      "audio-n4-vocab",
      "audio-n4-exams",
      "audio-n3-vocab",
    ] as const) {
      for (const badFormat of ["json", "json-gzip"] as const) {
        const res = validateExtensionsIndex({
          version: "1.0.0",
          updatedAt: "2026-12-08T00:00:00Z",
          packs: [
            {
              ...basePack,
              id,
              access: "public",
              url: `https://cdn.luyenjlpt.vn/extensions/${id}.json`,
              format: badFormat,
            },
          ],
        });
        expect(res.ok, `${id}:${badFormat}`).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe("schema");
          expect(res.error.detail).toBe("packs[0].format");
        }
      }
    }
  });

  it("allows wasm-bundle format only for tokenizer-wasm and rejects it for all other pack IDs", () => {
    const validTokenizer = validateExtensionsIndex({
      version: "1.0.0",
      updatedAt: "2026-12-09T00:00:00Z",
      packs: [
        {
          ...basePack,
          id: "tokenizer-wasm",
          version: "0.5.0",
          level: "all",
          access: "public",
          url: "https://cdn.luyenjlpt.vn/extensions/tokenizer-wasm-0.5.0.tar",
          format: "wasm-bundle",
          license: "BSD-3-Clause",
          descriptionVi: "Bộ tách từ tiếng Nhật Lindera WASM + từ điển rời",
        },
      ],
    });
    expect(validTokenizer.ok).toBe(true);

    for (const badId of [
      "audio-n4-vocab",
      "audio-n4-exams",
      "audio-n3-vocab",
      "dict-javi-core",
      "kanjivg-n4",
      "kanjivg-n3",
      "kanjivg-joyo",
      "pitch-n4",
      "pitch-n3",
      "radicals-edrdg",
    ] as const) {
      const res = validateExtensionsIndex({
        version: "1.0.0",
        updatedAt: "2026-12-09T00:00:00Z",
        packs: [
          {
            ...basePack,
            id: badId,
            access: "public",
            url: `https://cdn.luyenjlpt.vn/extensions/${badId}-1.0.0.tar`,
            format: "wasm-bundle",
          },
        ],
      });
      expect(res.ok, `${badId}:wasm-bundle`).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("schema");
        expect(res.error.detail).toBe("packs[0].format");
      }
    }
  });

  it("drops unknown future pack IDs when ignoreUnknownIds is true without mutating input, and rejects them by default", () => {
    const knownPack = {
      ...basePack,
      id: "kanjivg-n4",
      access: "public",
      url: "/packs/extensions/kanjivg-n4-1.0.0.json",
      format: "json",
      sizeBytes: 512_000,
      uncompressedSizeBytes: 512_000,
    };
    const futurePack = {
      ...knownPack,
      id: "kanjivg-n2",
      level: "n2",
      url: "/packs/extensions/kanjivg-n2-1.0.0.json",
    };
    const rawPacks = [knownPack, futurePack];
    const rawIndex = {
      version: "1.0.0",
      updatedAt: "2026-12-09T00:00:00Z",
      packs: rawPacks,
    };

    const strictRes = validateExtensionsIndex(rawIndex);
    expect(strictRes.ok).toBe(false);
    if (!strictRes.ok) {
      expect(strictRes.error.code).toBe("schema");
      expect(strictRes.error.detail).toBe("packs[1].id");
    }

    const forwardCompatRes = validateExtensionsIndex(rawIndex, {
      ignoreUnknownIds: true,
    });
    expect(forwardCompatRes.ok).toBe(true);
    if (forwardCompatRes.ok) {
      expect(forwardCompatRes.value.packs).toHaveLength(1);
      expect(forwardCompatRes.value.packs[0]?.id).toBe("kanjivg-n4");
    }
    expect(rawPacks).toHaveLength(2);

    const malformedKnown = validateExtensionsIndex(
      {
        version: "1.0.0",
        updatedAt: "2026-12-09T00:00:00Z",
        packs: [futurePack, { ...knownPack, sha256: "bad-sha" }],
      },
      { ignoreUnknownIds: true },
    );
    expect(malformedKnown.ok).toBe(false);
    if (!malformedKnown.ok) {
      expect(malformedKnown.error.code).toBe("schema");
      expect(malformedKnown.error.detail).toBe("packs[1].sha256");
    }

    const nonStringId = validateExtensionsIndex(
      {
        version: "1.0.0",
        updatedAt: "2026-12-09T00:00:00Z",
        packs: [{ ...knownPack, id: 123 }],
      },
      { ignoreUnknownIds: true },
    );
    expect(nonStringId.ok).toBe(false);
    if (!nonStringId.ok) {
      expect(nonStringId.error.code).toBe("schema");
      expect(nonStringId.error.detail).toBe("packs[0].id");
    }

    const duplicateKnown = validateExtensionsIndex(
      {
        version: "1.0.0",
        updatedAt: "2026-12-09T00:00:00Z",
        packs: [knownPack, futurePack, knownPack],
      },
      { ignoreUnknownIds: true },
    );
    expect(duplicateKnown.ok).toBe(false);
    if (!duplicateKnown.ok) {
      expect(duplicateKnown.error.code).toBe("schema");
      expect(duplicateKnown.error.detail).toBe("packs[2].id (duplicate)");
    }
  });
});
