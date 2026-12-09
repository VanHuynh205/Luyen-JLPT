import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import type {
  ExtensionAccess,
  ExtensionFormat,
  ExtensionPackEntry,
} from "../../../frontend/src/core/extensions/types";
import {
  safeJsonParse,
  validateExtensionsIndex,
} from "../../../frontend/src/core/extensions/validate";
import {
  type CompoundSupplementEntry,
  PINNED_TOKENIZER_ARCHIVES,
  ingestPinnedTokenizerArchives,
} from "./tokenizer-unidic";

export const TOKENIZER_PACK_ID = "tokenizer-wasm" as const;
export const TOKENIZER_ALLOWED_LICENSE = "BSD-3-Clause" as const;
export const TOKENIZER_PAYLOAD_FORMAT_V2 = "bsd3-unidic-compact-v2" as const;

export const NOTICE_TOKENIZER_BSD3_TEXT = `NINJAL UniDic CWJ 2.1.2 & NAIST-jdic 0.6.3b Morphological Dictionary (for tokenizer-wasm pack)
License: BSD-3-Clause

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
`;

export interface TokenizerDictEntry {
  surface: string;
  readingKatakana: string;
  baseForm: string;
  pos: string;
  pitch?: number[];
}

export interface TokenizerDictPayload {
  format: typeof TOKENIZER_PAYLOAD_FORMAT_V2;
  license: typeof TOKENIZER_ALLOWED_LICENSE;
  dictionaryName: string;
  sourcePinnedSha256: string;
  noticeText: string;
  entries: TokenizerDictEntry[];
}

export interface BuildTokenizerPackManifestInput {
  version: string;
  url: string;
  bytes: Uint8Array;
  uncompressedSizeBytes?: number;
  format?: ExtensionFormat;
  access?: ExtensionAccess;
  license: string;
  noticeText: string;
  descriptionVi?: string;
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const FORBIDDEN_IPADIC_RE = /ipadic/i;

function assertBsd3LicenseAndNotice(license: string, noticeText: string): void {
  if (license !== TOKENIZER_ALLOWED_LICENSE) {
    throw new Error(
      `tokenizer-wasm only allows ${TOKENIZER_ALLOWED_LICENSE} dictionaries (got "${license}")`,
    );
  }
  if (typeof noticeText !== "string" || noticeText.trim().length === 0) {
    throw new Error(
      "tokenizer-wasm requires non-empty BSD-3-Clause NOTICE attribution text",
    );
  }
  if (FORBIDDEN_IPADIC_RE.test(noticeText)) {
    throw new Error(
      "tokenizer-wasm NOTICE text must not reference IPADIC (use UniDic / NAIST-jdic under BSD-3-Clause)",
    );
  }
}

export function validateTokenizerDictPayload(
  raw: unknown,
): TokenizerDictPayload {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("Invalid tokenizer dictionary payload: expected object");
  }
  const obj = raw as Record<string, unknown>;
  if (obj.format !== TOKENIZER_PAYLOAD_FORMAT_V2) {
    throw new Error(
      `Invalid tokenizer dictionary payload format (expected ${TOKENIZER_PAYLOAD_FORMAT_V2})`,
    );
  }
  assertBsd3LicenseAndNotice(
    typeof obj.license === "string" ? obj.license : "",
    typeof obj.noticeText === "string" ? obj.noticeText : "",
  );
  if (
    typeof obj.dictionaryName !== "string" ||
    obj.dictionaryName.trim().length === 0
  ) {
    throw new Error("Tokenizer dictionary payload requires dictionaryName");
  }
  if (FORBIDDEN_IPADIC_RE.test(obj.dictionaryName)) {
    throw new Error(
      "Tokenizer dictionaryName must not reference IPADIC (forbidden license)",
    );
  }
  if (
    typeof obj.sourcePinnedSha256 !== "string" ||
    !SHA256_HEX_RE.test(obj.sourcePinnedSha256)
  ) {
    throw new Error(
      "Tokenizer dictionary payload requires a valid 64-hex sourcePinnedSha256",
    );
  }
  if (!Array.isArray(obj.entries)) {
    throw new Error("Tokenizer dictionary payload requires entries array");
  }

  const entries: TokenizerDictEntry[] = [];
  for (let i = 0; i < obj.entries.length; i++) {
    const item = obj.entries[i];
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new Error(`Invalid tokenizer entry at index ${i}`);
    }
    const row = item as Record<string, unknown>;
    if ("jlpt" in row) {
      throw new Error(
        `Forbidden jlpt field at tokenizer entry ${i}: BSD-3-Clause v2 payload must not embed Tanos CC-BY JLPT tags`,
      );
    }
    if (
      typeof row.surface !== "string" ||
      row.surface.length === 0 ||
      row.surface.includes("\0") ||
      typeof row.readingKatakana !== "string" ||
      row.readingKatakana.length === 0 ||
      row.readingKatakana.includes("\0") ||
      typeof row.baseForm !== "string" ||
      row.baseForm.length === 0 ||
      typeof row.pos !== "string" ||
      row.pos.length === 0
    ) {
      throw new Error(`Incomplete or unsafe tokenizer entry at index ${i}`);
    }
    const entry: TokenizerDictEntry = {
      surface: row.surface,
      readingKatakana: row.readingKatakana,
      baseForm: row.baseForm,
      pos: row.pos,
    };
    if (row.pitch !== undefined) {
      if (
        !Array.isArray(row.pitch) ||
        !row.pitch.every(
          (n) => typeof n === "number" && Number.isInteger(n) && n >= 0,
        )
      ) {
        throw new Error(`Invalid pitch value at tokenizer entry ${i}`);
      }
      entry.pitch = row.pitch as number[];
    }
    entries.push(entry);
  }

  return {
    format: TOKENIZER_PAYLOAD_FORMAT_V2,
    license: TOKENIZER_ALLOWED_LICENSE,
    dictionaryName: obj.dictionaryName.trim(),
    sourcePinnedSha256: obj.sourcePinnedSha256.toLowerCase(),
    noticeText: obj.noticeText as string,
    entries,
  };
}

export function serializeTokenizerDictPayload(input: {
  dictionaryName: string;
  sourcePinnedSha256: string;
  license: string;
  noticeText: string;
  entries: readonly TokenizerDictEntry[];
}): Uint8Array {
  const validated = validateTokenizerDictPayload({
    format: TOKENIZER_PAYLOAD_FORMAT_V2,
    dictionaryName: input.dictionaryName,
    sourcePinnedSha256: input.sourcePinnedSha256,
    license: input.license,
    noticeText: input.noticeText,
    entries: input.entries,
  });
  return new TextEncoder().encode(`${JSON.stringify(validated)}\n`);
}

export function buildTokenizerPackManifest(
  input: BuildTokenizerPackManifestInput,
): ExtensionPackEntry {
  assertBsd3LicenseAndNotice(input.license, input.noticeText);
  if (
    input.descriptionVi !== undefined &&
    FORBIDDEN_IPADIC_RE.test(input.descriptionVi)
  ) {
    throw new Error("tokenizer-wasm descriptionVi must not reference IPADIC");
  }
  if (!(input.bytes instanceof Uint8Array) || input.bytes.byteLength === 0) {
    throw new Error("tokenizer-wasm pack bytes must be a non-empty Uint8Array");
  }

  const format = input.format ?? "json";
  if (format !== "json" && format !== "json-gzip") {
    throw new Error(
      `tokenizer-wasm only supports "json" or "json-gzip" format (got "${format}")`,
    );
  }
  const rawPayloadBytes =
    format === "json-gzip" ? gunzipSync(input.bytes) : input.bytes;
  if (
    input.uncompressedSizeBytes !== undefined &&
    input.uncompressedSizeBytes !== rawPayloadBytes.byteLength
  ) {
    throw new Error(
      `tokenizer-wasm uncompressedSizeBytes mismatch: expected ${rawPayloadBytes.byteLength}, got ${input.uncompressedSizeBytes}`,
    );
  }
  const payloadText = new TextDecoder("utf-8", { fatal: true }).decode(
    rawPayloadBytes,
  );
  const parsedPayload = safeJsonParse(payloadText);
  validateTokenizerDictPayload(parsedPayload);

  const sha256 = createHash("sha256").update(input.bytes).digest("hex");
  const entry: ExtensionPackEntry = {
    id: TOKENIZER_PACK_ID,
    version: input.version,
    level: "all",
    access: input.access ?? "public",
    url: input.url,
    sha256,
    sizeBytes: input.bytes.byteLength,
    uncompressedSizeBytes: rawPayloadBytes.byteLength,
    format,
    license: TOKENIZER_ALLOWED_LICENSE,
    descriptionVi:
      input.descriptionVi ??
      "Bộ tách từ hình thái học tiếng Nhật ngoại tuyến (UniDic CWJ 2.1.2 / NAIST-jdic — BSD-3-Clause)",
  };

  const checked = validateExtensionsIndex({
    version: "1.0.0",
    updatedAt: "2026-01-01T00:00:00Z",
    packs: [entry],
  });
  if (!checked.ok) {
    throw new Error(
      `Invalid tokenizer-wasm manifest (${checked.error.code}): ${checked.error.detail}`,
    );
  }

  return entry;
}

export interface BuildTokenizerPackFromPinnedArchivesInput {
  version: string;
  url: string;
  unidic: {
    archiveName: string;
    archiveBytes: Uint8Array;
  };
  naistJdic: {
    archiveName: string;
    archiveBytes: Uint8Array;
  };
  curriculumCompounds?: readonly CompoundSupplementEntry[];
  format?: "json" | "json-gzip";
  access?: ExtensionAccess;
  noticeText?: string;
  descriptionVi?: string;
}

export interface BuiltTokenizerPack {
  payloadBytes: Uint8Array;
  manifest: ExtensionPackEntry;
  sourcePinnedSha256: string;
  entryCount: number;
}

export function buildTokenizerPackFromPinnedArchives(
  input: BuildTokenizerPackFromPinnedArchivesInput,
): BuiltTokenizerPack {
  const ingested = ingestPinnedTokenizerArchives({
    unidic: input.unidic,
    naistJdic: input.naistJdic,
    curriculumCompounds: input.curriculumCompounds,
  });

  const noticeText = input.noticeText ?? NOTICE_TOKENIZER_BSD3_TEXT;
  const rawPayloadBytes = serializeTokenizerDictPayload({
    dictionaryName: `${PINNED_TOKENIZER_ARCHIVES.unidic.archiveName}+${PINNED_TOKENIZER_ARCHIVES.naistJdic.archiveName}`,
    sourcePinnedSha256: ingested.sourcePinnedSha256,
    license: TOKENIZER_ALLOWED_LICENSE,
    noticeText,
    entries: ingested.entries,
  });

  const format = input.format ?? "json";
  const payloadBytes =
    format === "json-gzip"
      ? new Uint8Array(gzipSync(rawPayloadBytes))
      : rawPayloadBytes;

  const manifest = buildTokenizerPackManifest({
    version: input.version,
    url: input.url,
    bytes: payloadBytes,
    uncompressedSizeBytes: rawPayloadBytes.byteLength,
    format,
    access: input.access,
    license: TOKENIZER_ALLOWED_LICENSE,
    noticeText,
    descriptionVi: input.descriptionVi,
  });

  return {
    payloadBytes,
    manifest,
    sourcePinnedSha256: ingested.sourcePinnedSha256,
    entryCount: ingested.entries.length,
  };
}
