import { describe, expect, it } from "vitest";
import {
  MAX_EXTENSION_BYTES,
  isAllowedExtensionUrl,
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
  });

  it("rejects path traversal and null bytes in entry paths", () => {
    expect(isSafeEntryPath("n4-2024-07/q01.opus")).toBe(true);
    expect(isSafeEntryPath("manifest.json")).toBe(true);
    expect(isSafeEntryPath("../other/file.opus")).toBe(false);
    expect(isSafeEntryPath("a\0b.opus")).toBe(false);
    expect(isSafeEntryPath("/abs/path.opus")).toBe(false);
    expect(isSafeEntryPath("a//b.opus")).toBe(false);
    expect(isSafeEntryPath("a\\b.opus")).toBe(false);
  });
});
