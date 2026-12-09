import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import type {
  ExtensionPackEntry,
  ExtensionsIndex,
} from "../../../frontend/src/core/extensions/types";
import { safeJsonParse } from "../../../frontend/src/core/extensions/validate";
import {
  type LookupComponentEntry,
  RADICALS_EDRDG_LICENSE,
  RADICALS_EDRDG_SOURCE,
  type RadicalsEdrdgPack,
} from "../../../frontend/src/core/kanji/radicalsTypes";
import { validateRadicalsPack } from "../../../frontend/src/core/kanji/radicalsValidate";
import { EXTENSIONS_INDEX_FILE, writeExtensionsIndex } from "./extensions";

export type { LookupComponentEntry, RadicalsEdrdgPack };

export interface BuildRadicalsPackOptions {
  version?: string;
  allowCustomCount?: boolean;
}

export interface WriteRadicalsPackOptions {
  root: string;
  radkfilePath: string;
  version?: string;
  encoding?: "auto" | "utf-8" | "euc-jp";
}

export interface WriteRadicalsPackResult {
  outPath: string;
  noticePath: string;
  componentCount: number;
  inputSha256: string;
  sha256: string;
}

// Verified against official EDRDG radkfile Part 1 (56,153 bytes, 253 components)
export const PINNED_RADKFILE_PART1_SHA256 =
  "753184977ca9723ebfb50935c0a4eb092ea1f33c04aae748e68fb4cfe7616dd1";

// Official EDRDG radkfile.gz Part 1 archive (40,887 bytes)
export const PINNED_RADKFILE_PART1_GZ_SHA256 =
  "20baf276a98173466c29c373668e044719809f510487695fe40abfd0269a004e";

export const EXPECTED_RADKFILE_PART1_COMPONENTS = 253;

export const KATAKANA_SUBSTITUTE_SYMBOLS: ReadonlySet<string> = new Set([
  "コ",
  "マ",
  "ノ",
  "ン",
  "ユ",
  "ヨ",
  "ハ",
  "エ",
  "カ",
  "タ",
  "ト",
  "ム",
  "メ",
  "ロ",
  "ニ",
]);

export const KATAKANA_SUBSTITUTE_NOTE_VI =
  "Ký hiệu Katakana thay thế của EDRDG dùng để tra cứu hình dạng, không phải bộ thủ Khang Hi truyền thống.";

export const NOTICE_RADICALS_EDRDG_TEXT = `EDRDG RADKFILE/KRADFILE Part 1 kanji component lookup data
Copyright (C) 1995-2026 Michael Raine, James Breen, and the Electronic Dictionary Research and Development Group (EDRDG)
https://www.edrdg.org/krad/kradinf.html
Licensed under Creative Commons Attribution-ShareAlike 4.0 International (CC-BY-SA-4.0)
https://creativecommons.org/licenses/by-sa/4.0/
Scope: EDRDG RADKFILE/KRADFILE Part 1 ONLY (253 components).
Modifications: decoded from EUC-JP to UTF-8 JSON, tagged Katakana lookup substitute glyphs with Vietnamese notes, and gzip-compressed as an isolated optional data pack.

Distributed as an isolated optional data pack separate from AGPL-3.0-only application source code.
`;

const FORBIDDEN_FILENAME_REGEX =
  /radkfile2|kradfile2|jim[-_\s]?rose|radkfilex|radkfile1\+2|kradfile1\+2|part[-_\s]?2|merged/i;

const FORBIDDEN_CONTENT_REGEX =
  /radkfile2|kradfile2|jim\s+rose|radkfilex|part\s*1\s*\+\s*2|\bpart\s*2\b/i;

export function isKatakanaSubstituteSymbol(symbol: string): boolean {
  if (KATAKANA_SUBSTITUTE_SYMBOLS.has(symbol)) return true;
  const cp = symbol.codePointAt(0);
  return cp !== undefined && cp >= 0x30a0 && cp <= 0x30ff;
}

export function assertAllowedRadkfileInput(
  filePathOrName: string,
  content?: string,
): void {
  const name = basename(filePathOrName);
  const nameMatch = FORBIDDEN_FILENAME_REGEX.exec(name);
  if (nameMatch) {
    throw new Error(
      `Forbidden RADKFILE input filename "${name}" (matched "${nameMatch[0]}"). Only EDRDG RADKFILE/KRADFILE Part 1 is allowed.`,
    );
  }
  if (content !== undefined) {
    const contentMatch = FORBIDDEN_CONTENT_REGEX.exec(content);
    if (contentMatch) {
      throw new Error(
        `Forbidden RADKFILE content marker "${contentMatch[0]}" detected. Only EDRDG RADKFILE/KRADFILE Part 1 is allowed.`,
      );
    }
  }
}

export function assertPinnedRadkfileSha256(
  bytes: Uint8Array,
  expectedSha256: string = PINNED_RADKFILE_PART1_SHA256,
): string {
  const actual = createHash("sha256").update(bytes).digest("hex");
  const expected = expectedSha256.trim().toLowerCase();
  if (actual !== expected) {
    throw new Error(
      `RADKFILE Part 1 SHA-256 mismatch: expected ${expected}, got ${actual}`,
    );
  }
  return actual;
}

export function decodeRadkfileBytes(
  bytes: Uint8Array,
  encoding: "auto" | "utf-8" | "euc-jp" = "auto",
): string {
  let decoded: string;
  if (encoding === "utf-8") {
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } else if (encoding === "euc-jp") {
    decoded = new TextDecoder("euc-jp", { fatal: true }).decode(bytes);
  } else {
    try {
      decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      decoded = new TextDecoder("euc-jp", { fatal: true }).decode(bytes);
    }
  }

  if (decoded.includes("\uFFFD")) {
    throw new Error(
      "Decoded RADKFILE contains Unicode replacement character (\\uFFFD)",
    );
  }
  if (decoded.includes("\0")) {
    throw new Error("Decoded RADKFILE contains null byte (\\0)");
  }
  return decoded;
}

export function parseRadkfile(text: string): LookupComponentEntry[] {
  if (text.includes("\uFFFD")) {
    throw new Error(
      "RADKFILE content contains Unicode replacement character (\\uFFFD)",
    );
  }
  if (text.includes("\0")) {
    throw new Error("RADKFILE content contains null byte (\\0)");
  }
  assertAllowedRadkfileInput("radkfile", text);

  const entries: LookupComponentEntry[] = [];
  const seenSymbols = new Set<string>();
  let current: {
    symbol: string;
    strokes: number;
    kanjiSet: Set<string>;
  } | null = null;

  const flush = (): void => {
    if (!current) return;
    const kanji = [...current.kanjiSet];
    if (kanji.length === 0) {
      throw new Error(
        `RADKFILE component "${current.symbol}" has no kanji entries`,
      );
    }
    const entry: LookupComponentEntry = {
      symbol: current.symbol,
      strokes: current.strokes,
      kanji,
    };
    if (isKatakanaSubstituteSymbol(current.symbol)) {
      entry.isKatakanaSubstitute = true;
      entry.noteVi = KATAKANA_SUBSTITUTE_NOTE_VI;
    }
    entries.push(entry);
    current = null;
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    if (line.startsWith("$")) {
      flush();
      const parts = line.split(/\s+/);
      if (parts[0] !== "$" || parts.length < 3) {
        throw new Error(`Invalid RADKFILE header line: "${line}"`);
      }
      const symbol = parts[1] ?? "";
      const strokesStr = parts[2] ?? "";
      if (!symbol || [...symbol].length !== 1) {
        throw new Error(`Invalid RADKFILE component symbol: "${symbol}"`);
      }
      if (!/^\d+$/.test(strokesStr)) {
        throw new Error(
          `Invalid stroke count "${strokesStr}" for component "${symbol}"`,
        );
      }
      const strokes = Number.parseInt(strokesStr, 10);
      if (!Number.isSafeInteger(strokes) || strokes <= 0) {
        throw new Error(
          `Stroke count must be a positive integer for "${symbol}", got ${strokes}`,
        );
      }
      if (seenSymbols.has(symbol)) {
        throw new Error(`Duplicate RADKFILE component symbol: "${symbol}"`);
      }
      seenSymbols.add(symbol);
      current = { symbol, strokes, kanjiSet: new Set<string>() };
      continue;
    }

    if (!current) {
      throw new Error(`Unexpected kanji line before first $ header: "${line}"`);
    }
    for (const ch of line) {
      if (!/\s/.test(ch)) {
        current.kanjiSet.add(ch);
      }
    }
  }
  flush();

  if (entries.length === 0) {
    throw new Error("RADKFILE contains no components");
  }
  return entries;
}

export function buildRadicalsPack(
  components: readonly LookupComponentEntry[],
  options?: BuildRadicalsPackOptions,
): RadicalsEdrdgPack {
  const version = options?.version ?? "1.0.0";
  if (
    !options?.allowCustomCount &&
    components.length !== EXPECTED_RADKFILE_PART1_COMPONENTS
  ) {
    throw new Error(
      `Expected exactly ${EXPECTED_RADKFILE_PART1_COMPONENTS} components for EDRDG RADKFILE Part 1, got ${components.length}`,
    );
  }

  const candidate: RadicalsEdrdgPack = {
    version,
    license: RADICALS_EDRDG_LICENSE,
    source: RADICALS_EDRDG_SOURCE,
    attribution:
      "EDRDG RADKFILE/KRADFILE Part 1 (CC-BY-SA-4.0, https://www.edrdg.org/krad/kradinf.html)",
    components: components.map((entry) => ({
      symbol: entry.symbol,
      strokes: entry.strokes,
      kanji: [...entry.kanji],
      ...(entry.isKatakanaSubstitute ? { isKatakanaSubstitute: true } : {}),
      ...(entry.noteVi !== undefined ? { noteVi: entry.noteVi } : {}),
    })),
  };

  const checked = validateRadicalsPack(candidate);
  if (!checked.ok) {
    throw new Error(
      `Invalid RadicalsEdrdgPack (${checked.error.code}): ${checked.error.detail}`,
    );
  }
  return checked.value;
}

export function writeRadicalsPack(
  options: WriteRadicalsPackOptions,
): WriteRadicalsPackResult {
  const version = options.version ?? "1.0.0";
  assertAllowedRadkfileInput(options.radkfilePath);

  const rawBytes = readFileSync(options.radkfilePath);
  const inputSha256 = assertPinnedRadkfileSha256(
    rawBytes,
    PINNED_RADKFILE_PART1_SHA256,
  );
  const decoded = decodeRadkfileBytes(rawBytes, options.encoding ?? "auto");
  assertAllowedRadkfileInput(options.radkfilePath, decoded);

  const components = parseRadkfile(decoded);
  const pack = buildRadicalsPack(components, { version });

  const outDir = join(options.root, "infra/extensions-dist");
  mkdirSync(outDir, { recursive: true });
  const rawJson = Buffer.from(`${JSON.stringify(pack)}\n`, "utf8");
  const compressed = gzipSync(rawJson);
  const outPath = join(outDir, "radicals-edrdg.json.gz");
  const noticePath = join(outDir, "NOTICE-RADICALS-EDRDG.txt");
  writeFileSync(outPath, compressed);
  writeFileSync(noticePath, NOTICE_RADICALS_EDRDG_TEXT, "utf8");

  const sha256 = createHash("sha256").update(compressed).digest("hex");

  const indexPath = join(outDir, EXTENSIONS_INDEX_FILE);
  const existingPacks: ExtensionPackEntry[] = existsSync(indexPath)
    ? ((safeJsonParse(readFileSync(indexPath, "utf8")) as ExtensionsIndex)
        .packs ?? [])
    : [];
  const nextEntry: ExtensionPackEntry = {
    id: "radicals-edrdg",
    version,
    level: "all",
    access: "public",
    url: "https://raw.githubusercontent.com/luyen-jlpt/extensions/main/radicals-edrdg.json.gz",
    sha256,
    sizeBytes: compressed.byteLength,
    uncompressedSizeBytes: rawJson.byteLength,
    format: "json-gzip",
    license: RADICALS_EDRDG_LICENSE,
    descriptionVi:
      "Thành phần tra cứu chữ Hán EDRDG RADKFILE/KRADFILE Phần 1 (253 thành phần, CC-BY-SA-4.0)",
  };
  writeExtensionsIndex(outDir, {
    version: "1.0.0",
    updatedAt: new Date().toISOString(),
    packs: [
      ...existingPacks.filter((p) => p.id !== "radicals-edrdg"),
      nextEntry,
    ],
  });

  return {
    outPath,
    noticePath,
    componentCount: pack.components.length,
    inputSha256,
    sha256,
  };
}

function parseCliArgs(
  argv: readonly string[],
  root: string,
): { radkfilePath: string; version: string } {
  let radkfilePath: string | undefined;
  let version = "1.0.0";

  for (const arg of argv) {
    if (arg.startsWith("--input=")) {
      radkfilePath = arg.slice("--input=".length);
    } else if (arg.startsWith("--version=")) {
      version = arg.slice("--version=".length);
    } else if (!arg.startsWith("--") && radkfilePath === undefined) {
      radkfilePath = arg;
    }
  }

  return {
    radkfilePath: radkfilePath ?? join(root, "infra/sources/radkfile"),
    version,
  };
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const parsed = parseCliArgs(process.argv.slice(2), root);
  const result = writeRadicalsPack({
    root,
    radkfilePath: parsed.radkfilePath,
    version: parsed.version,
  });
  console.log(JSON.stringify(result, null, 2));
}
