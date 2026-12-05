import { createHash } from "node:crypto";
import type {
  ExtensionAccess,
  ExtensionFormat,
  ExtensionPackEntry,
} from "../../../frontend/src/core/extensions/types";
import { validateExtensionsIndex } from "../../../frontend/src/core/extensions/validate";

export const TOKENIZER_PACK_ID = "tokenizer-wasm" as const;
export const TOKENIZER_ALLOWED_LICENSE = "BSD-3-Clause" as const;

export const NOTICE_TOKENIZER_BSD3_TEXT = `IPADIC / UniDic Morphological Dictionary (for Lindera-WASM tokenizer-wasm pack)
License: BSD-3-Clause

Copyright (c) Nara Institute of Science and Technology (NAIST) / UniDic Consortium / Lindera Contributors.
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
  jlpt?: "n5" | "n4" | "n3" | "n2" | "n1";
  pitch?: number[];
}

export interface TokenizerDictPayload {
  format: "bsd3-ipadic-compact-v1";
  license: typeof TOKENIZER_ALLOWED_LICENSE;
  dictionaryName: string;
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

const ALLOWED_JLPT = new Set(["n5", "n4", "n3", "n2", "n1"]);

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
}

export function validateTokenizerDictPayload(
  raw: unknown,
): TokenizerDictPayload {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("Invalid tokenizer dictionary payload: expected object");
  }
  const obj = raw as Record<string, unknown>;
  if (obj.format !== "bsd3-ipadic-compact-v1") {
    throw new Error("Invalid tokenizer dictionary payload format");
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
    if (
      typeof row.surface !== "string" ||
      row.surface.length === 0 ||
      row.surface.includes("\0") ||
      typeof row.readingKatakana !== "string" ||
      row.readingKatakana.length === 0 ||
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
    if (row.jlpt !== undefined) {
      if (typeof row.jlpt !== "string" || !ALLOWED_JLPT.has(row.jlpt)) {
        throw new Error(`Invalid jlpt value at tokenizer entry ${i}`);
      }
      entry.jlpt = row.jlpt as TokenizerDictEntry["jlpt"];
    }
    if (row.pitch !== undefined) {
      if (
        !Array.isArray(row.pitch) ||
        !row.pitch.every((n) => typeof n === "number" && Number.isInteger(n))
      ) {
        throw new Error(`Invalid pitch value at tokenizer entry ${i}`);
      }
      entry.pitch = row.pitch as number[];
    }
    entries.push(entry);
  }

  return {
    format: "bsd3-ipadic-compact-v1",
    license: TOKENIZER_ALLOWED_LICENSE,
    dictionaryName: obj.dictionaryName.trim(),
    noticeText: obj.noticeText as string,
    entries,
  };
}

export function serializeTokenizerDictPayload(input: {
  dictionaryName: string;
  license: string;
  noticeText: string;
  entries: readonly TokenizerDictEntry[];
}): Uint8Array {
  const validated = validateTokenizerDictPayload({
    format: "bsd3-ipadic-compact-v1",
    dictionaryName: input.dictionaryName,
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
  if (!(input.bytes instanceof Uint8Array) || input.bytes.byteLength === 0) {
    throw new Error("tokenizer-wasm pack bytes must be a non-empty Uint8Array");
  }

  const sha256 = createHash("sha256").update(input.bytes).digest("hex");
  const entry: ExtensionPackEntry = {
    id: TOKENIZER_PACK_ID,
    version: input.version,
    level: "all",
    access: input.access ?? "public",
    url: input.url,
    sha256,
    sizeBytes: input.bytes.byteLength,
    uncompressedSizeBytes:
      input.uncompressedSizeBytes ?? input.bytes.byteLength,
    format: input.format ?? "json",
    license: TOKENIZER_ALLOWED_LICENSE,
    descriptionVi:
      input.descriptionVi ??
      "Bộ tách từ hình thái học tiếng Nhật ngoại tuyến (IPADIC/UniDic — BSD-3-Clause)",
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
