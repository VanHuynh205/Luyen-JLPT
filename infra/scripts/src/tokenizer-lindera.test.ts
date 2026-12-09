import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { unpackTarEntries } from "../../../frontend/src/adapters/extensions/extensionTransport";
import { createTarArchive } from "./build-audio-packs";
import {
  LINDERA_DICT_MAX_BYTES,
  type LinderaBundleManifest,
  type LinderaCompoundRule,
  type LinderaSourceProvenance,
  NOTICE_TOKENIZER_LINDERA_TEXT,
  TOKENIZER_WASM_BUNDLE_FORMAT,
  buildLinderaCatalogEntry,
  buildLinderaTokenizerBundle,
  validateLinderaBundleTar,
} from "./tokenizer-lindera";
import { PINNED_TOKENIZER_ARCHIVES } from "./tokenizer-unidic";

const VALID_PROVENANCE_COMBINED: LinderaSourceProvenance = {
  dictionarySource: "unidic-cwj-2.1.2+naist-jdic-0.6.3b",
  unidicArchiveSha256: PINNED_TOKENIZER_ARCHIVES.unidic.sha256,
  naistArchiveSha256: PINNED_TOKENIZER_ARCHIVES.naistJdic.sha256,
};

const VALID_PROVENANCE_UNIDIC_ONLY: LinderaSourceProvenance = {
  dictionarySource: "unidic-cwj-2.1.2",
  unidicArchiveSha256: PINNED_TOKENIZER_ARCHIVES.unidic.sha256,
};

const VALID_WASM_BYTES = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
]);
const VALID_DICT_BYTES = new Uint8Array([0x4c, 0x49, 0x4e, 0x44, 0x01, 0x02]);
const SAMPLE_COMPOUNDS: LinderaCompoundRule[] = [
  {
    surface: "お母さん",
    readingHiragana: "おかあさん",
    baseForm: "お母さん",
    pos: "名詞",
    pitch: [2],
  },
  {
    surface: "図書館",
    readingHiragana: "としょかん",
    baseForm: "図書館",
    pos: "名詞",
    pitch: [2],
  },
];

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function toArrayBufferUint8Array(buf: Buffer): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(buf.byteLength));
  out.set(buf);
  return out;
}

function makeCustomTar(
  overrides: {
    manifest?: Record<string, unknown> | null;
    wasmBytes?: Uint8Array | null;
    dictBytes?: Uint8Array | null;
    compoundsBytes?: Uint8Array | null;
    noticeBytes?: Uint8Array | null;
    extraEntries?: Array<{ name: string; data: Buffer }>;
  } = {},
): Uint8Array<ArrayBuffer> {
  const wasm =
    overrides.wasmBytes === undefined ? VALID_WASM_BYTES : overrides.wasmBytes;
  const dict =
    overrides.dictBytes === undefined ? VALID_DICT_BYTES : overrides.dictBytes;
  const notice =
    overrides.noticeBytes === undefined
      ? Buffer.from(NOTICE_TOKENIZER_LINDERA_TEXT, "utf8")
      : overrides.noticeBytes;

  const entrySha256: Record<string, string> = {};
  if (wasm) entrySha256["lindera.wasm"] = sha256Hex(wasm);
  if (dict) entrySha256["dict.bin"] = sha256Hex(dict);
  if (overrides.compoundsBytes) {
    entrySha256["compounds.json"] = sha256Hex(overrides.compoundsBytes);
  }

  const defaultManifest: LinderaBundleManifest = {
    schemaVersion: 1,
    packId: "tokenizer-wasm",
    version: "0.5.0",
    format: "wasm-bundle",
    license: "BSD-3-Clause",
    engine: "lindera-wasm",
    engineLicense: "MIT",
    dictionaryName: "unidic-cwj-2.1.2+naist-jdic-0.6.3b",
    sourcePinnedSha256: PINNED_TOKENIZER_ARCHIVES.unidic.sha256,
    noticeText: NOTICE_TOKENIZER_LINDERA_TEXT,
    entrySha256: entrySha256 as LinderaBundleManifest["entrySha256"],
  };

  const entries: Array<{ name: string; data: Buffer }> = [];
  if (overrides.manifest !== null) {
    const manifestObj = overrides.manifest ?? defaultManifest;
    entries.push({
      name: "manifest.json",
      data: Buffer.from(`${JSON.stringify(manifestObj, null, 2)}\n`, "utf8"),
    });
  }
  if (notice !== null) {
    entries.push({
      name: "NOTICE-TOKENIZER-LINDERA.txt",
      data: Buffer.from(notice),
    });
  }
  if (wasm !== null) {
    entries.push({ name: "lindera.wasm", data: Buffer.from(wasm) });
  }
  if (dict !== null) {
    entries.push({ name: "dict.bin", data: Buffer.from(dict) });
  }
  if (overrides.compoundsBytes) {
    entries.push({
      name: "compounds.json",
      data: Buffer.from(overrides.compoundsBytes),
    });
  }
  if (overrides.extraEntries) {
    entries.push(...overrides.extraEntries);
  }

  return toArrayBufferUint8Array(createTarArchive(entries));
}

describe("tokenizer-lindera (Task 14 / v0.5+ WASM bundle)", () => {
  it("exports constants and NOTICE_TOKENIZER_LINDERA_TEXT citing UniDic, NAIST-jdic (BSD-3-Clause), and Lindera (MIT) with 0 IPADIC or embedded://", () => {
    expect(LINDERA_DICT_MAX_BYTES).toBe(12 * 1024 * 1024);
    expect(TOKENIZER_WASM_BUNDLE_FORMAT).toBe("wasm-bundle");

    expect(NOTICE_TOKENIZER_LINDERA_TEXT).toContain("UniDic");
    expect(NOTICE_TOKENIZER_LINDERA_TEXT).toContain("2.1.2");
    expect(NOTICE_TOKENIZER_LINDERA_TEXT).toContain("NAIST-jdic");
    expect(NOTICE_TOKENIZER_LINDERA_TEXT).toContain("0.6.3b");
    expect(NOTICE_TOKENIZER_LINDERA_TEXT).toContain("BSD-3-Clause");
    expect(NOTICE_TOKENIZER_LINDERA_TEXT).toContain("Lindera");
    expect(NOTICE_TOKENIZER_LINDERA_TEXT).toContain("MIT");
    expect(NOTICE_TOKENIZER_LINDERA_TEXT).toContain(
      'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND',
    );
    expect(NOTICE_TOKENIZER_LINDERA_TEXT).toContain(
      "FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT",
    );
    expect(NOTICE_TOKENIZER_LINDERA_TEXT).toContain(
      "AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM",
    );
    expect(NOTICE_TOKENIZER_LINDERA_TEXT).not.toMatch(/ipadic/i);
    expect(NOTICE_TOKENIZER_LINDERA_TEXT).not.toMatch(/embedded:\/\//i);
  });

  it("builds a valid ustar bundle without compounds and passes validateLinderaBundleTar", () => {
    const built = buildLinderaTokenizerBundle({
      version: "0.5.0",
      wasmBytes: VALID_WASM_BYTES,
      dictBytes: VALID_DICT_BYTES,
      sourceProvenance: VALID_PROVENANCE_UNIDIC_ONLY,
    });

    expect(built.sizeBytes).toBe(built.tarBytes.byteLength);
    expect(built.sha256).toBe(sha256Hex(built.tarBytes));
    expect(built.uncompressedSizeBytes).toBeGreaterThan(0);
    expect(built.uncompressedSizeBytes).toBeLessThanOrEqual(built.sizeBytes);

    expect(built.manifest).toMatchObject({
      schemaVersion: 1,
      packId: "tokenizer-wasm",
      version: "0.5.0",
      format: "wasm-bundle",
      license: "BSD-3-Clause",
      engine: "lindera-wasm",
      engineLicense: "MIT",
      sourcePinnedSha256: PINNED_TOKENIZER_ARCHIVES.unidic.sha256,
    });
    expect(built.manifest.entrySha256["lindera.wasm"]).toBe(
      sha256Hex(VALID_WASM_BYTES),
    );
    expect(built.manifest.entrySha256["dict.bin"]).toBe(
      sha256Hex(VALID_DICT_BYTES),
    );
    expect(built.manifest.entrySha256["compounds.json"]).toBeUndefined();

    const unpacked = unpackTarEntries(built.tarBytes);
    expect([...unpacked.keys()].sort()).toEqual([
      "NOTICE-TOKENIZER-LINDERA.txt",
      "dict.bin",
      "lindera.wasm",
      "manifest.json",
    ]);
    expect(validateLinderaBundleTar(built.tarBytes)).toEqual([]);
  });

  it("builds a valid ustar bundle with compounds.json and verifies 1-1 SHA-256", () => {
    const built = buildLinderaTokenizerBundle({
      version: "0.5.1",
      wasmBytes: VALID_WASM_BYTES,
      dictBytes: VALID_DICT_BYTES,
      sourceProvenance: VALID_PROVENANCE_COMBINED,
      compounds: SAMPLE_COMPOUNDS,
    });

    expect(built.manifest.sourcePinnedSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(built.manifest.sourcePinnedSha256).not.toBe(
      PINNED_TOKENIZER_ARCHIVES.unidic.sha256,
    );

    const unpacked = unpackTarEntries(built.tarBytes);
    const compoundsBytes = unpacked.get("compounds.json");
    expect(compoundsBytes).toBeDefined();
    expect(built.manifest.entrySha256["compounds.json"]).toBe(
      sha256Hex(compoundsBytes as Uint8Array),
    );
    expect(validateLinderaBundleTar(built.tarBytes)).toEqual([]);
  });

  it("rejects invalid semver, bad WASM magic, empty or >12 MiB dict, IPADIC, embedded://, and bad sourceProvenance", () => {
    expect(() =>
      buildLinderaTokenizerBundle({
        version: "v0.5",
        wasmBytes: VALID_WASM_BYTES,
        dictBytes: VALID_DICT_BYTES,
        sourceProvenance: VALID_PROVENANCE_UNIDIC_ONLY,
      }),
    ).toThrow(/semver|version/i);

    expect(() =>
      buildLinderaTokenizerBundle({
        version: "0.5.0",
        wasmBytes: new Uint8Array([0x01, 0x02, 0x03, 0x04]),
        dictBytes: VALID_DICT_BYTES,
        sourceProvenance: VALID_PROVENANCE_UNIDIC_ONLY,
      }),
    ).toThrow(/wasm|magic/i);

    expect(() =>
      buildLinderaTokenizerBundle({
        version: "0.5.0",
        wasmBytes: new Uint8Array([0x00, 0x61, 0x73]),
        dictBytes: VALID_DICT_BYTES,
        sourceProvenance: VALID_PROVENANCE_UNIDIC_ONLY,
      }),
    ).toThrow(/wasm|magic/i);

    expect(() =>
      buildLinderaTokenizerBundle({
        version: "0.5.0",
        wasmBytes: VALID_WASM_BYTES,
        dictBytes: new Uint8Array(0),
        sourceProvenance: VALID_PROVENANCE_UNIDIC_ONLY,
      }),
    ).toThrow(/dict/i);

    expect(() =>
      buildLinderaTokenizerBundle({
        version: "0.5.0",
        wasmBytes: VALID_WASM_BYTES,
        dictBytes: new Uint8Array(LINDERA_DICT_MAX_BYTES + 1),
        sourceProvenance: VALID_PROVENANCE_UNIDIC_ONLY,
      }),
    ).toThrow(/12|max|limit|size/i);

    expect(() =>
      buildLinderaTokenizerBundle({
        version: "0.5.0",
        wasmBytes: VALID_WASM_BYTES,
        dictBytes: VALID_DICT_BYTES,
        sourceProvenance: VALID_PROVENANCE_UNIDIC_ONLY,
        dictionaryName: "ipadic-2.7.0",
      }),
    ).toThrow(/ipadic/i);

    expect(() =>
      buildLinderaTokenizerBundle({
        version: "0.5.0",
        wasmBytes: VALID_WASM_BYTES,
        dictBytes: VALID_DICT_BYTES,
        sourceProvenance: VALID_PROVENANCE_UNIDIC_ONLY,
        noticeText: "Contains IPADIC data",
      }),
    ).toThrow(/ipadic/i);

    expect(() =>
      buildLinderaTokenizerBundle({
        version: "0.5.0",
        wasmBytes: VALID_WASM_BYTES,
        dictBytes: VALID_DICT_BYTES,
        sourceProvenance: VALID_PROVENANCE_UNIDIC_ONLY,
        dictionaryName: "embedded://unidic",
      }),
    ).toThrow(/embedded:\/\//i);

    expect(() =>
      buildLinderaTokenizerBundle({
        version: "0.5.0",
        wasmBytes: VALID_WASM_BYTES,
        dictBytes: VALID_DICT_BYTES,
        sourceProvenance: VALID_PROVENANCE_UNIDIC_ONLY,
        noticeText: "Loaded from embedded://dict.bin",
      }),
    ).toThrow(/embedded:\/\//i);

    expect(() =>
      buildLinderaTokenizerBundle({
        version: "0.5.0",
        wasmBytes: VALID_WASM_BYTES,
        dictBytes: VALID_DICT_BYTES,
        sourceProvenance: VALID_PROVENANCE_UNIDIC_ONLY,
        compounds: [
          {
            surface: "embedded://bad",
            readingHiragana: "ばっど",
            baseForm: "bad",
            pos: "名詞",
          },
        ],
      }),
    ).toThrow(/embedded:\/\//i);

    // F-08: reject unrecognized / IPADIC dictionarySource or mismatched pinned archive SHA-256
    expect(() =>
      buildLinderaTokenizerBundle({
        version: "0.5.0",
        wasmBytes: VALID_WASM_BYTES,
        dictBytes: VALID_DICT_BYTES,
        sourceProvenance: {
          dictionarySource:
            "ipadic-2.7.0" as LinderaSourceProvenance["dictionarySource"],
          unidicArchiveSha256: PINNED_TOKENIZER_ARCHIVES.unidic.sha256,
        },
      }),
    ).toThrow(/dictionarySource/i);

    expect(() =>
      buildLinderaTokenizerBundle({
        version: "0.5.0",
        wasmBytes: VALID_WASM_BYTES,
        dictBytes: VALID_DICT_BYTES,
        sourceProvenance: {
          dictionarySource: "unidic-cwj-2.1.2",
          unidicArchiveSha256: "0".repeat(64),
        },
      }),
    ).toThrow(/UniDic.*SHA-256 mismatch/i);

    expect(() =>
      buildLinderaTokenizerBundle({
        version: "0.5.0",
        wasmBytes: VALID_WASM_BYTES,
        dictBytes: VALID_DICT_BYTES,
        sourceProvenance: {
          dictionarySource: "unidic-cwj-2.1.2+naist-jdic-0.6.3b",
          unidicArchiveSha256: PINNED_TOKENIZER_ARCHIVES.unidic.sha256,
          naistArchiveSha256: "f".repeat(64),
        },
      }),
    ).toThrow(/NAIST-jdic.*SHA-256 mismatch/i);

    expect(() =>
      buildLinderaTokenizerBundle({
        version: "0.5.0",
        wasmBytes: VALID_WASM_BYTES,
        dictBytes: VALID_DICT_BYTES,
        sourceProvenance: {
          dictionarySource: "unidic-cwj-2.1.2+naist-jdic-0.6.3b",
          unidicArchiveSha256: PINNED_TOKENIZER_ARCHIVES.unidic.sha256,
        },
      }),
    ).toThrow(/NAIST-jdic.*SHA-256 mismatch/i);
  });

  it("validateLinderaBundleTar catches missing files, extra files, tampered hashes, bad magic, and manifest violations", () => {
    expect(
      validateLinderaBundleTar(new Uint8Array(new ArrayBuffer(10))),
    ).not.toEqual([]);

    expect(validateLinderaBundleTar(makeCustomTar({ manifest: null }))).toEqual(
      expect.arrayContaining([expect.stringMatching(/manifest\.json/i)]),
    );

    expect(
      validateLinderaBundleTar(makeCustomTar({ wasmBytes: null })),
    ).toEqual(
      expect.arrayContaining([expect.stringMatching(/lindera\.wasm/i)]),
    );

    expect(
      validateLinderaBundleTar(makeCustomTar({ dictBytes: null })),
    ).toEqual(expect.arrayContaining([expect.stringMatching(/dict\.bin/i)]));

    expect(
      validateLinderaBundleTar(
        makeCustomTar({
          extraEntries: [{ name: "evil.txt", data: Buffer.from("nope") }],
        }),
      ),
    ).toEqual(expect.arrayContaining([expect.stringMatching(/evil\.txt/i)]));

    // Bad WASM magic even when SHA-256 matches
    expect(
      validateLinderaBundleTar(
        makeCustomTar({ wasmBytes: new Uint8Array([1, 2, 3, 4]) }),
      ),
    ).toEqual(expect.arrayContaining([expect.stringMatching(/wasm|magic/i)]));

    // Empty dict.bin
    expect(
      validateLinderaBundleTar(makeCustomTar({ dictBytes: new Uint8Array(0) })),
    ).toEqual(expect.arrayContaining([expect.stringMatching(/dict\.bin/i)]));

    // Tampered dict.bin (manifest hash mismatch)
    const built = buildLinderaTokenizerBundle({
      version: "0.5.0",
      wasmBytes: VALID_WASM_BYTES,
      dictBytes: VALID_DICT_BYTES,
      sourceProvenance: VALID_PROVENANCE_COMBINED,
      compounds: SAMPLE_COMPOUNDS,
    });
    const mismatchedTar = makeCustomTar({
      manifest: {
        ...built.manifest,
        entrySha256: {
          ...built.manifest.entrySha256,
          "dict.bin": "0".repeat(64),
        },
      },
      compoundsBytes: Buffer.from(JSON.stringify(SAMPLE_COMPOUNDS), "utf8"),
    });
    expect(validateLinderaBundleTar(mismatchedTar)).toEqual(
      expect.arrayContaining([expect.stringMatching(/dict\.bin.*sha-?256/i)]),
    );

    // Manifest with wrong license / engineLicense / IPADIC / embedded://
    const badMetaTar = makeCustomTar({
      manifest: {
        ...built.manifest,
        license: "GPL-2.0",
        engineLicense: "Apache-2.0",
        dictionaryName: "IPADIC-legacy",
        noticeText: "embedded://notice",
        entrySha256: {
          "lindera.wasm": sha256Hex(VALID_WASM_BYTES),
          "dict.bin": sha256Hex(VALID_DICT_BYTES),
        },
      },
    });
    const metaErrors = validateLinderaBundleTar(badMetaTar);
    expect(metaErrors.some((e) => /license/i.test(e))).toBe(true);
    expect(metaErrors.some((e) => /engineLicense/i.test(e))).toBe(true);
    expect(metaErrors.some((e) => /ipadic/i.test(e))).toBe(true);
    expect(metaErrors.some((e) => /embedded:\/\//i.test(e))).toBe(true);

    // F-08: manifest with unpinned sourcePinnedSha256 must fail validation
    const unpinnedProvenanceTar = makeCustomTar({
      manifest: {
        ...built.manifest,
        sourcePinnedSha256: "a".repeat(64),
        entrySha256: {
          "lindera.wasm": sha256Hex(VALID_WASM_BYTES),
          "dict.bin": sha256Hex(VALID_DICT_BYTES),
        },
      },
    });
    expect(validateLinderaBundleTar(unpinnedProvenanceTar)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/sourcePinnedSha256.*PINNED_TOKENIZER_ARCHIVES/i),
      ]),
    );

    // compounds.json present in tar but missing from entrySha256
    const missingCompoundHashTar = makeCustomTar({
      manifest: {
        ...built.manifest,
        entrySha256: {
          "lindera.wasm": sha256Hex(VALID_WASM_BYTES),
          "dict.bin": sha256Hex(VALID_DICT_BYTES),
        },
      },
      compoundsBytes: Buffer.from(JSON.stringify(SAMPLE_COMPOUNDS), "utf8"),
    });
    expect(validateLinderaBundleTar(missingCompoundHashTar)).toEqual(
      expect.arrayContaining([expect.stringMatching(/compounds\.json/i)]),
    );
  });

  it("buildLinderaCatalogEntry returns a valid wasm-bundle catalog entry and rejects embedded:// or invalid urls", () => {
    const built = buildLinderaTokenizerBundle({
      version: "0.5.0",
      wasmBytes: VALID_WASM_BYTES,
      dictBytes: VALID_DICT_BYTES,
      sourceProvenance: VALID_PROVENANCE_COMBINED,
      compounds: SAMPLE_COMPOUNDS,
    });

    const entry = buildLinderaCatalogEntry({
      version: "0.5.0",
      url: "/packs/extensions/tokenizer-wasm-0.5.0.tar",
      tarBytes: built.tarBytes,
    });

    expect(entry).toMatchObject({
      id: "tokenizer-wasm",
      version: "0.5.0",
      level: "all",
      access: "public",
      url: "/packs/extensions/tokenizer-wasm-0.5.0.tar",
      sha256: built.sha256,
      sizeBytes: built.sizeBytes,
      uncompressedSizeBytes: built.uncompressedSizeBytes,
      format: "wasm-bundle",
      license: "BSD-3-Clause",
    });
    expect(entry.descriptionVi).not.toMatch(/ipadic/i);
    expect(entry.descriptionVi).toContain("BSD-3-Clause");

    expect(() =>
      buildLinderaCatalogEntry({
        version: "0.5.0",
        url: "embedded://tokenizer-wasm-0.5.0.tar",
        tarBytes: built.tarBytes,
      }),
    ).toThrow(/embedded:\/\//i);

    expect(() =>
      buildLinderaCatalogEntry({
        version: "0.5.0",
        url: "http://example.com/tokenizer-wasm-0.5.0.tar",
        tarBytes: built.tarBytes,
      }),
    ).toThrow(/url/i);

    expect(() =>
      buildLinderaCatalogEntry({
        version: "0.5.1",
        url: "/packs/extensions/tokenizer-wasm-0.5.1.tar",
        tarBytes: built.tarBytes,
      }),
    ).toThrow(/version/i);
  });
});
