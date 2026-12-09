import { createHash } from "node:crypto";
import { unpackTarEntries } from "../../../frontend/src/adapters/extensions/extensionTransport";
import { isVersion } from "../../../frontend/src/core/content/validate";
import type {
  ExtensionAccess,
  ExtensionPackEntry,
} from "../../../frontend/src/core/extensions/types";
import {
  MAX_EXTENSION_BYTES,
  isAllowedExtensionUrl,
  safeJsonParse,
} from "../../../frontend/src/core/extensions/validate";
import { createTarArchive } from "./build-audio-packs";
import { PINNED_TOKENIZER_ARCHIVES } from "./tokenizer-unidic";

export const LINDERA_DICT_MAX_BYTES = 12 * 1024 * 1024;
export const TOKENIZER_WASM_BUNDLE_FORMAT = "wasm-bundle" as const;

export const NOTICE_TOKENIZER_LINDERA_TEXT = `Lindera WASM Tokenizer Bundle (for tokenizer-wasm pack)

1. Morphological Dictionaries — License: BSD-3-Clause
NINJAL UniDic CWJ 2.1.2 & NAIST-jdic 0.6.3b
Copyright (c) National Institute for Japanese Language and Linguistics (NINJAL) / UniDic Consortium.
Copyright (c) Nara Institute of Science and Technology (NAIST) — NAIST-jdic 0.6.3b.
All rights reserved.

Redistribution and use in source and binary forms, with or without modification,
are permitted provided that the following conditions are met:
1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.
3. Neither the name of the copyright holder nor the names of its contributors
   may be used to endorse or promote products derived from this software without
   specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED.

2. Tokenizer Engine — License: MIT
Lindera (lindera-wasm)
Copyright (c) Lindera Contributors.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;

export interface LinderaCompoundRule {
  surface: string;
  readingHiragana: string;
  baseForm: string;
  pos: string;
  pitch?: number[];
}

export type LinderaDictionarySource =
  | "unidic-cwj-2.1.2"
  | "unidic-cwj-2.1.2+naist-jdic-0.6.3b";

export interface LinderaSourceProvenance {
  dictionarySource: LinderaDictionarySource;
  unidicArchiveSha256: string;
  naistArchiveSha256?: string;
}

export interface LinderaBundleManifest {
  schemaVersion: 1;
  packId: "tokenizer-wasm";
  version: string;
  format: "wasm-bundle";
  license: "BSD-3-Clause";
  engine: "lindera-wasm";
  engineLicense: "MIT";
  dictionaryName: string;
  sourcePinnedSha256: string;
  noticeText: string;
  entrySha256: {
    "lindera.wasm": string;
    "dict.bin": string;
    "compounds.json"?: string;
  };
}

export interface BuildLinderaTokenizerBundleOptions {
  version: string;
  wasmBytes: Uint8Array;
  dictBytes: Uint8Array;
  sourceProvenance: LinderaSourceProvenance;
  compounds?: ReadonlyArray<LinderaCompoundRule>;
  dictionaryName?: string;
  noticeText?: string;
}

export interface BuiltLinderaTokenizerBundle {
  tarBytes: Uint8Array<ArrayBuffer>;
  sha256: string;
  sizeBytes: number;
  uncompressedSizeBytes: number;
  manifest: LinderaBundleManifest;
}

export interface BuildLinderaCatalogEntryOptions {
  version: string;
  url: string;
  tarBytes: Uint8Array<ArrayBuffer>;
  uncompressedSizeBytes?: number;
  access?: ExtensionAccess;
  descriptionVi?: string;
  allowLocalhost?: boolean;
}

export type LinderaCatalogEntry = Omit<ExtensionPackEntry, "format"> & {
  format: typeof TOKENIZER_WASM_BUNDLE_FORMAT;
};

const DEFAULT_DICTIONARY_NAME = "unidic-cwj-2.1.2+naist-jdic-0.6.3b";
const DEFAULT_DESCRIPTION_VI =
  "Bộ tách từ hình thái học tiếng Nhật ngoại tuyến Lindera WASM + UniDic CWJ 2.1.2 / NAIST-jdic (BSD-3-Clause & MIT)";

const SHA256_LOWER_RE = /^[0-9a-f]{64}$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const FORBIDDEN_IPADIC_RE = /ipadic/i;
const FORBIDDEN_EMBEDDED_RE = /embedded:\/\//i;

const PINNED_UNIDIC_ONLY_SHA256 =
  PINNED_TOKENIZER_ARCHIVES.unidic.sha256.toLowerCase();
const PINNED_UNIDIC_NAIST_SHA256 = createHash("sha256")
  .update(
    `${PINNED_TOKENIZER_ARCHIVES.unidic.archiveName}:${PINNED_TOKENIZER_ARCHIVES.unidic.sha256.toLowerCase()}\n${PINNED_TOKENIZER_ARCHIVES.naistJdic.archiveName}:${PINNED_TOKENIZER_ARCHIVES.naistJdic.sha256.toLowerCase()}\n`,
  )
  .digest("hex");
const ALLOWED_PINNED_PROVENANCE_SHA256 = new Set<string>([
  PINNED_UNIDIC_ONLY_SHA256,
  PINNED_UNIDIC_NAIST_SHA256,
]);

function validateAndComputeSourcePinnedSha256(
  provenance: LinderaSourceProvenance,
): string {
  if (!isRecord(provenance)) {
    throw new Error(
      "Lindera bundle requires explicit sourceProvenance matching PINNED_TOKENIZER_ARCHIVES",
    );
  }
  const source = provenance.dictionarySource;
  if (
    source !== "unidic-cwj-2.1.2" &&
    source !== "unidic-cwj-2.1.2+naist-jdic-0.6.3b"
  ) {
    throw new Error(
      `Unsupported Lindera dictionarySource "${String(source)}" (expected "unidic-cwj-2.1.2" or "unidic-cwj-2.1.2+naist-jdic-0.6.3b")`,
    );
  }
  if (
    typeof provenance.unidicArchiveSha256 !== "string" ||
    !SHA256_HEX_RE.test(provenance.unidicArchiveSha256) ||
    provenance.unidicArchiveSha256.toLowerCase() !== PINNED_UNIDIC_ONLY_SHA256
  ) {
    throw new Error(
      `UniDic archive SHA-256 mismatch: expected pinned ${PINNED_UNIDIC_ONLY_SHA256}`,
    );
  }
  if (source === "unidic-cwj-2.1.2+naist-jdic-0.6.3b") {
    const expectedNaist =
      PINNED_TOKENIZER_ARCHIVES.naistJdic.sha256.toLowerCase();
    if (
      typeof provenance.naistArchiveSha256 !== "string" ||
      !SHA256_HEX_RE.test(provenance.naistArchiveSha256) ||
      provenance.naistArchiveSha256.toLowerCase() !== expectedNaist
    ) {
      throw new Error(
        `NAIST-jdic archive SHA-256 mismatch: expected pinned ${expectedNaist}`,
      );
    }
    return PINNED_UNIDIC_NAIST_SHA256;
  }
  if (provenance.naistArchiveSha256 !== undefined) {
    throw new Error(
      'naistArchiveSha256 must not be provided when dictionarySource is "unidic-cwj-2.1.2"',
    );
  }
  return PINNED_UNIDIC_ONLY_SHA256;
}

const REQUIRED_TAR_ENTRIES = [
  "manifest.json",
  "lindera.wasm",
  "dict.bin",
] as const;
const ALLOWED_TAR_ENTRIES = new Set<string>([
  ...REQUIRED_TAR_ENTRIES,
  "compounds.json",
  "NOTICE-TOKENIZER-LINDERA.txt",
]);
const ALLOWED_ENTRY_HASH_KEYS = new Set<string>([
  "lindera.wasm",
  "dict.bin",
  "compounds.json",
]);

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function hasWasmMagic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x00 &&
    bytes[1] === 0x61 &&
    bytes[2] === 0x73 &&
    bytes[3] === 0x6d
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function validateCompoundRule(item: unknown, index: number): string[] {
  const errors: string[] = [];
  if (!isRecord(item)) {
    return [`compounds[${index}] must be a plain object`];
  }
  for (const field of [
    "surface",
    "readingHiragana",
    "baseForm",
    "pos",
  ] as const) {
    const val = item[field];
    if (typeof val !== "string" || val.length === 0 || val.includes("\0")) {
      errors.push(
        `compounds[${index}].${field} must be a non-empty string without NUL`,
      );
    } else if (FORBIDDEN_EMBEDDED_RE.test(val)) {
      errors.push(`compounds[${index}].${field} must not contain embedded://`);
    }
  }
  if (item.pitch !== undefined) {
    if (
      !Array.isArray(item.pitch) ||
      !item.pitch.every(
        (n) => typeof n === "number" && Number.isInteger(n) && n >= 0,
      )
    ) {
      errors.push(
        `compounds[${index}].pitch must be an array of non-negative integers`,
      );
    }
  }
  return errors;
}

function toArrayBufferUint8Array(buf: Buffer): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(buf.byteLength));
  out.set(buf);
  return out;
}

export function buildLinderaTokenizerBundle(
  options: BuildLinderaTokenizerBundleOptions,
): BuiltLinderaTokenizerBundle {
  if (!isVersion(options.version)) {
    throw new Error(
      `Invalid Lindera bundle version "${options.version}": expected semver`,
    );
  }
  if (
    !(options.wasmBytes instanceof Uint8Array) ||
    !hasWasmMagic(options.wasmBytes)
  ) {
    throw new Error(
      "Invalid lindera.wasm bytes: must be a Uint8Array starting with \\0asm magic",
    );
  }
  if (
    !(options.dictBytes instanceof Uint8Array) ||
    options.dictBytes.byteLength === 0
  ) {
    throw new Error("Invalid dict.bin bytes: must be a non-empty Uint8Array");
  }
  if (options.dictBytes.byteLength > LINDERA_DICT_MAX_BYTES) {
    throw new Error(
      `dict.bin size (${options.dictBytes.byteLength} bytes) exceeds LINDERA_DICT_MAX_BYTES (${LINDERA_DICT_MAX_BYTES} bytes / 12 MiB)`,
    );
  }

  const sourcePinnedSha256 = validateAndComputeSourcePinnedSha256(
    options.sourceProvenance,
  );

  const dictionaryName = (
    options.dictionaryName ??
    options.sourceProvenance.dictionarySource ??
    DEFAULT_DICTIONARY_NAME
  ).trim();
  if (dictionaryName.length === 0) {
    throw new Error("Lindera bundle requires non-empty dictionaryName");
  }
  if (FORBIDDEN_IPADIC_RE.test(dictionaryName)) {
    throw new Error("Lindera bundle dictionaryName must not reference IPADIC");
  }
  if (FORBIDDEN_EMBEDDED_RE.test(dictionaryName)) {
    throw new Error(
      "Lindera bundle dictionaryName must not contain embedded://",
    );
  }

  const noticeText = options.noticeText ?? NOTICE_TOKENIZER_LINDERA_TEXT;
  if (!isNonEmptyString(noticeText)) {
    throw new Error("Lindera bundle requires non-empty noticeText");
  }
  if (FORBIDDEN_IPADIC_RE.test(noticeText)) {
    throw new Error("Lindera bundle noticeText must not reference IPADIC");
  }
  if (FORBIDDEN_EMBEDDED_RE.test(noticeText)) {
    throw new Error("Lindera bundle noticeText must not contain embedded://");
  }

  let compoundsBytes: Buffer | undefined;
  if (options.compounds !== undefined) {
    if (!Array.isArray(options.compounds)) {
      throw new Error("Lindera bundle compounds must be an array");
    }
    const normalizedCompounds: LinderaCompoundRule[] = [];
    for (let i = 0; i < options.compounds.length; i++) {
      const rule = options.compounds[i];
      const ruleErrors = validateCompoundRule(rule, i);
      if (ruleErrors.length > 0) {
        throw new Error(ruleErrors.join("; "));
      }
      const typed = rule as LinderaCompoundRule;
      normalizedCompounds.push(
        typed.pitch !== undefined
          ? {
              surface: typed.surface,
              readingHiragana: typed.readingHiragana,
              baseForm: typed.baseForm,
              pos: typed.pos,
              pitch: [...typed.pitch],
            }
          : {
              surface: typed.surface,
              readingHiragana: typed.readingHiragana,
              baseForm: typed.baseForm,
              pos: typed.pos,
            },
      );
    }
    const serialized = `${JSON.stringify(normalizedCompounds)}\n`;
    if (FORBIDDEN_EMBEDDED_RE.test(serialized)) {
      throw new Error("Lindera bundle compounds must not contain embedded://");
    }
    compoundsBytes = Buffer.from(serialized, "utf8");
  }

  const entrySha256: LinderaBundleManifest["entrySha256"] = {
    "lindera.wasm": sha256Hex(options.wasmBytes),
    "dict.bin": sha256Hex(options.dictBytes),
    ...(compoundsBytes ? { "compounds.json": sha256Hex(compoundsBytes) } : {}),
  };

  const manifest: LinderaBundleManifest = {
    schemaVersion: 1,
    packId: "tokenizer-wasm",
    version: options.version,
    format: TOKENIZER_WASM_BUNDLE_FORMAT,
    license: "BSD-3-Clause",
    engine: "lindera-wasm",
    engineLicense: "MIT",
    dictionaryName,
    sourcePinnedSha256,
    noticeText,
    entrySha256,
  };

  const manifestBytes = Buffer.from(
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
  const noticeBytes = Buffer.from(noticeText, "utf8");
  const wasmBuf = Buffer.from(
    options.wasmBytes.buffer,
    options.wasmBytes.byteOffset,
    options.wasmBytes.byteLength,
  );
  const dictBuf = Buffer.from(
    options.dictBytes.buffer,
    options.dictBytes.byteOffset,
    options.dictBytes.byteLength,
  );

  const tarEntries: Array<{ name: string; data: Buffer }> = [
    { name: "manifest.json", data: manifestBytes },
    { name: "NOTICE-TOKENIZER-LINDERA.txt", data: noticeBytes },
    { name: "lindera.wasm", data: wasmBuf },
    { name: "dict.bin", data: dictBuf },
  ];
  if (compoundsBytes) {
    tarEntries.push({ name: "compounds.json", data: compoundsBytes });
  }

  const uncompressedSizeBytes = tarEntries.reduce(
    (sum, item) => sum + item.data.byteLength,
    0,
  );
  const tarBuf = createTarArchive(tarEntries);
  if (tarBuf.byteLength > MAX_EXTENSION_BYTES) {
    throw new Error(
      `Lindera bundle tar size (${tarBuf.byteLength} bytes) exceeds MAX_EXTENSION_BYTES (${MAX_EXTENSION_BYTES} bytes)`,
    );
  }

  const tarBytes = toArrayBufferUint8Array(tarBuf);
  const sha256 = sha256Hex(tarBytes);

  return {
    tarBytes,
    sha256,
    sizeBytes: tarBytes.byteLength,
    uncompressedSizeBytes,
    manifest,
  };
}

export function validateLinderaBundleTar(
  tarBytes: Uint8Array<ArrayBuffer>,
): string[] {
  if (!(tarBytes instanceof Uint8Array)) {
    return ["tarBytes must be a Uint8Array"];
  }
  if (tarBytes.byteLength > MAX_EXTENSION_BYTES) {
    return [
      `Lindera bundle tar size (${tarBytes.byteLength} bytes) exceeds MAX_EXTENSION_BYTES (${MAX_EXTENSION_BYTES} bytes)`,
    ];
  }

  let entries: Map<string, Uint8Array<ArrayBuffer>>;
  try {
    entries = unpackTarEntries(tarBytes, MAX_EXTENSION_BYTES);
  } catch (err) {
    return [
      err instanceof Error ? err.message : "Failed to unpack tar archive",
    ];
  }

  const errors: string[] = [];

  for (const name of entries.keys()) {
    if (!ALLOWED_TAR_ENTRIES.has(name)) {
      errors.push(`Unexpected tar entry: ${name}`);
    }
  }
  for (const required of REQUIRED_TAR_ENTRIES) {
    if (!entries.has(required)) {
      errors.push(`Missing required tar entry: ${required}`);
    }
  }

  const wasmBytes = entries.get("lindera.wasm");
  if (wasmBytes && !hasWasmMagic(wasmBytes)) {
    errors.push("lindera.wasm must start with \\0asm WASM magic bytes");
  }

  const dictBytes = entries.get("dict.bin");
  if (dictBytes) {
    if (dictBytes.byteLength === 0) {
      errors.push("dict.bin must be non-empty");
    } else if (dictBytes.byteLength > LINDERA_DICT_MAX_BYTES) {
      errors.push(
        `dict.bin size (${dictBytes.byteLength} bytes) exceeds LINDERA_DICT_MAX_BYTES (${LINDERA_DICT_MAX_BYTES} bytes)`,
      );
    }
  }

  const decoder = new TextDecoder("utf-8", { fatal: true });

  const noticeBytes = entries.get("NOTICE-TOKENIZER-LINDERA.txt");
  if (noticeBytes) {
    try {
      const noticeFileText = decoder.decode(noticeBytes);
      if (!isNonEmptyString(noticeFileText)) {
        errors.push("NOTICE-TOKENIZER-LINDERA.txt must be non-empty");
      }
      if (FORBIDDEN_IPADIC_RE.test(noticeFileText)) {
        errors.push("NOTICE-TOKENIZER-LINDERA.txt must not mention IPADIC");
      }
      if (FORBIDDEN_EMBEDDED_RE.test(noticeFileText)) {
        errors.push(
          "NOTICE-TOKENIZER-LINDERA.txt must not contain embedded://",
        );
      }
    } catch {
      errors.push("NOTICE-TOKENIZER-LINDERA.txt is not valid UTF-8");
    }
  }

  const compoundsBytes = entries.get("compounds.json");
  if (compoundsBytes) {
    try {
      const compoundsText = decoder.decode(compoundsBytes);
      if (FORBIDDEN_EMBEDDED_RE.test(compoundsText)) {
        errors.push("compounds.json must not contain embedded://");
      }
      const parsedCompounds = safeJsonParse(compoundsText);
      if (!Array.isArray(parsedCompounds)) {
        errors.push("compounds.json must be a JSON array");
      } else {
        for (let i = 0; i < parsedCompounds.length; i++) {
          errors.push(...validateCompoundRule(parsedCompounds[i], i));
        }
      }
    } catch {
      errors.push("compounds.json is not valid UTF-8 JSON");
    }
  }

  const manifestBytes = entries.get("manifest.json");
  if (!manifestBytes) {
    return errors;
  }

  let parsedManifest: unknown;
  try {
    parsedManifest = safeJsonParse(decoder.decode(manifestBytes));
  } catch {
    errors.push("manifest.json is not valid UTF-8 JSON");
    return errors;
  }

  if (!isRecord(parsedManifest)) {
    errors.push("manifest.json root must be a plain object");
    return errors;
  }

  if (parsedManifest.schemaVersion !== 1) {
    errors.push("manifest.schemaVersion must be 1");
  }
  if (parsedManifest.packId !== "tokenizer-wasm") {
    errors.push('manifest.packId must be "tokenizer-wasm"');
  }
  if (!isVersion(parsedManifest.version)) {
    errors.push("manifest.version must be valid semver");
  }
  if (parsedManifest.format !== TOKENIZER_WASM_BUNDLE_FORMAT) {
    errors.push(`manifest.format must be "${TOKENIZER_WASM_BUNDLE_FORMAT}"`);
  }
  if (parsedManifest.license !== "BSD-3-Clause") {
    errors.push('manifest.license must be "BSD-3-Clause"');
  }
  if (parsedManifest.engine !== "lindera-wasm") {
    errors.push('manifest.engine must be "lindera-wasm"');
  }
  if (parsedManifest.engineLicense !== "MIT") {
    errors.push('manifest.engineLicense must be "MIT"');
  }

  if (!isNonEmptyString(parsedManifest.dictionaryName)) {
    errors.push("manifest.dictionaryName must be a non-empty string");
  } else {
    if (FORBIDDEN_IPADIC_RE.test(parsedManifest.dictionaryName)) {
      errors.push("manifest.dictionaryName must not mention IPADIC");
    }
    if (FORBIDDEN_EMBEDDED_RE.test(parsedManifest.dictionaryName)) {
      errors.push("manifest.dictionaryName must not contain embedded://");
    }
  }

  if (
    typeof parsedManifest.sourcePinnedSha256 !== "string" ||
    !SHA256_LOWER_RE.test(parsedManifest.sourcePinnedSha256)
  ) {
    errors.push(
      "manifest.sourcePinnedSha256 must be 64 lowercase hex characters",
    );
  } else if (
    !ALLOWED_PINNED_PROVENANCE_SHA256.has(parsedManifest.sourcePinnedSha256)
  ) {
    errors.push(
      `manifest.sourcePinnedSha256 (${parsedManifest.sourcePinnedSha256}) does not match PINNED_TOKENIZER_ARCHIVES`,
    );
  }

  if (!isNonEmptyString(parsedManifest.noticeText)) {
    errors.push("manifest.noticeText must be a non-empty string");
  } else {
    if (FORBIDDEN_IPADIC_RE.test(parsedManifest.noticeText)) {
      errors.push("manifest.noticeText must not mention IPADIC");
    }
    if (FORBIDDEN_EMBEDDED_RE.test(parsedManifest.noticeText)) {
      errors.push("manifest.noticeText must not contain embedded://");
    }
  }

  const hashMap = parsedManifest.entrySha256;
  if (!isRecord(hashMap)) {
    errors.push("manifest.entrySha256 must be a plain object");
    return errors;
  }

  for (const key of Object.keys(hashMap)) {
    if (!ALLOWED_ENTRY_HASH_KEYS.has(key)) {
      errors.push(`Unexpected entrySha256 key: ${key}`);
    }
  }

  const expectedHashedFiles = compoundsBytes
    ? (["lindera.wasm", "dict.bin", "compounds.json"] as const)
    : (["lindera.wasm", "dict.bin"] as const);

  if (!compoundsBytes && hashMap["compounds.json"] !== undefined) {
    errors.push(
      'manifest.entrySha256 includes "compounds.json" but compounds.json is missing from tar',
    );
  }

  for (const fileName of expectedHashedFiles) {
    const declared = hashMap[fileName];
    if (typeof declared !== "string" || !SHA256_LOWER_RE.test(declared)) {
      errors.push(
        `manifest.entrySha256["${fileName}"] must be 64 lowercase hex characters`,
      );
      continue;
    }
    const fileBytes = entries.get(fileName);
    if (fileBytes) {
      const actual = sha256Hex(fileBytes);
      if (actual !== declared) {
        errors.push(
          `${fileName} SHA-256 mismatch (expected ${declared}, got ${actual})`,
        );
      }
    }
  }

  return errors;
}

export function buildLinderaCatalogEntry(
  options: BuildLinderaCatalogEntryOptions,
): LinderaCatalogEntry {
  if (!isVersion(options.version)) {
    throw new Error(
      `Invalid Lindera catalog version "${options.version}": expected semver`,
    );
  }
  if (FORBIDDEN_EMBEDDED_RE.test(options.url)) {
    throw new Error(
      `Invalid Lindera catalog url "${options.url}": embedded:// is forbidden`,
    );
  }
  if (!isAllowedExtensionUrl(options.url, options.allowLocalhost === true)) {
    throw new Error(`Invalid or disallowed extension url "${options.url}"`);
  }

  const access: ExtensionAccess = options.access ?? "public";
  if (access !== "public" && access !== "private-signed") {
    throw new Error(`Invalid extension access "${String(access)}"`);
  }
  if (
    access === "private-signed" &&
    options.url.startsWith("/packs/extensions/")
  ) {
    throw new Error(
      'private-signed extension url cannot use relative "/packs/extensions/" path',
    );
  }

  const descriptionVi = options.descriptionVi ?? DEFAULT_DESCRIPTION_VI;
  if (!isNonEmptyString(descriptionVi)) {
    throw new Error("Lindera catalog descriptionVi must be a non-empty string");
  }
  if (FORBIDDEN_IPADIC_RE.test(descriptionVi)) {
    throw new Error("Lindera catalog descriptionVi must not mention IPADIC");
  }
  if (FORBIDDEN_EMBEDDED_RE.test(descriptionVi)) {
    throw new Error(
      "Lindera catalog descriptionVi must not contain embedded://",
    );
  }

  const violations = validateLinderaBundleTar(options.tarBytes);
  if (violations.length > 0) {
    throw new Error(`Invalid Lindera bundle tar: ${violations.join("; ")}`);
  }

  const entries = unpackTarEntries(options.tarBytes, MAX_EXTENSION_BYTES);
  const manifestBytes = entries.get("manifest.json");
  if (!manifestBytes) {
    throw new Error("Missing manifest.json in validated Lindera bundle tar");
  }
  const manifest = safeJsonParse<LinderaBundleManifest>(
    new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes),
  );
  if (manifest.version !== options.version) {
    throw new Error(
      `Lindera catalog version "${options.version}" does not match bundle manifest version "${manifest.version}"`,
    );
  }

  let actualUncompressedSizeBytes = 0;
  for (const data of entries.values()) {
    actualUncompressedSizeBytes += data.byteLength;
  }
  if (
    options.uncompressedSizeBytes !== undefined &&
    options.uncompressedSizeBytes !== actualUncompressedSizeBytes
  ) {
    throw new Error(
      `Lindera catalog uncompressedSizeBytes mismatch: expected ${actualUncompressedSizeBytes}, got ${options.uncompressedSizeBytes}`,
    );
  }
  if (actualUncompressedSizeBytes > MAX_EXTENSION_BYTES) {
    throw new Error(
      `Lindera catalog uncompressedSizeBytes (${actualUncompressedSizeBytes}) exceeds MAX_EXTENSION_BYTES (${MAX_EXTENSION_BYTES})`,
    );
  }

  return {
    id: "tokenizer-wasm",
    version: options.version,
    level: "all",
    access,
    url: options.url,
    sha256: sha256Hex(options.tarBytes),
    sizeBytes: options.tarBytes.byteLength,
    uncompressedSizeBytes: actualUncompressedSizeBytes,
    format: TOKENIZER_WASM_BUNDLE_FORMAT,
    license: "BSD-3-Clause",
    descriptionVi,
  };
}
