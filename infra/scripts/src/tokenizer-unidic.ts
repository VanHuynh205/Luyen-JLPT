import { createHash } from "node:crypto";
import { gunzipSync, inflateRawSync } from "node:zlib";
import type { TokenizerDictEntry } from "./tokenizer-pack";

export const UNIDIC_CWJ_ARCHIVE_NAME = "unidic-cwj-2.1.2" as const;
export const NAIST_JDIC_ARCHIVE_NAME = "naist-jdic-0.6.3b-20111013" as const;

export interface PinnedArchiveSpec {
  readonly archiveName: string;
  readonly sha256: string;
  readonly url: string;
}

export const PINNED_TOKENIZER_ARCHIVES = {
  unidic: {
    archiveName: "unidic-mecab_kana-accent-2.1.2_src.zip",
    sha256: "70793cacda81b403eda71736cc180f3144303623755a612b13e1dffeb6554591",
    url: "https://clrd.ninjal.ac.jp/unidic_archive/cwj/2.1.2/unidic-mecab_kana-accent-2.1.2_src.zip",
  },
  naistJdic: {
    archiveName: "mecab-naist-jdic_0.6.3.b-20111013.orig.tar.gz",
    sha256: "cb37700dc9a77b953f2bf3b15b49cfecd67848530a2cf8abcb09b594ca5628cc",
    url: "https://deb.debian.org/debian/pool/main/m/mecab-naist-jdic/mecab-naist-jdic_0.6.3.b-20111013.orig.tar.gz",
  },
} as const satisfies Record<string, PinnedArchiveSpec>;

// Zero-based CSV column indices for UniDic CWJ 2.1.2 kana-accent
// (after 4 leading columns: surface, leftId, rightId, cost).
// Column 13 (f[9] = pron, e.g. トーキョー / センセー) is intentionally omitted and MUST NEVER be read.
export const UNIDIC_COL_SURFACE = 0 as const;
export const UNIDIC_COL_POS1 = 4 as const;
export const UNIDIC_COL_LEMMA = 11 as const;
export const UNIDIC_COL_KANA = 21 as const; // f[17]
export const UNIDIC_COL_ATYPE = 27 as const; // f[23]

// Zero-based CSV column indices for NAIST-jdic 0.6.3b
// (after 4 leading columns: surface, leftId, rightId, cost).
const NAIST_COL_SURFACE = 0;
const NAIST_COL_POS1 = 4;
const NAIST_COL_BASE = 10; // %f[6]
const NAIST_COL_READING = 11; // %f[7]

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const DIGITS_RE = /^\d+$/;

export interface CompoundSupplementEntry {
  surface: string;
  readingKatakana: string;
  baseForm: string;
  pos: string;
  pitch?: number[];
  tier: "curriculum" | "naist-jdic";
}

export function assertPinnedFileSha256(
  bytes: Uint8Array,
  expectedSha256: string,
  label: string,
): void {
  if (
    typeof expectedSha256 !== "string" ||
    !SHA256_HEX_RE.test(expectedSha256)
  ) {
    throw new Error(
      `Invalid expected SHA-256 for "${label}": must be a 64-character hex string`,
    );
  }
  const expected = expectedSha256.toLowerCase();
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== expected) {
    throw new Error(
      `SHA-256 mismatch for "${label}": expected ${expected}, actual ${actual}`,
    );
  }
}

/** RFC-4180 CSV parser supporting quoted fields, escaped "", and commas inside quotes. */
function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = 0;

  while (i < csvText.length) {
    const ch = csvText[i];
    if (inQuotes) {
      if (ch === '"') {
        if (csvText[i + 1] === '"') {
          field += '"';
          i += 2;
        } else {
          inQuotes = false;
          i += 1;
        }
      } else {
        field += ch;
        i += 1;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
      i += 1;
    } else if (ch === ",") {
      row.push(field);
      field = "";
      i += 1;
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && csvText[i + 1] === "\n") {
        i += 2;
      } else {
        i += 1;
      }
      row.push(field);
      field = "";
      if (row.length > 1 || row[0] !== "") {
        rows.push(row);
      }
      row = [];
    } else {
      field += ch;
      i += 1;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.length > 1 || row[0] !== "") {
      rows.push(row);
    }
  }

  return rows;
}

function parseUniDicAccentType(raw: string): number[] | undefined {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed === "*") {
    return undefined;
  }
  const values: number[] = [];
  for (const part of trimmed.split(",")) {
    const token = part.trim();
    if (!DIGITS_RE.test(token)) continue;
    values.push(Number.parseInt(token, 10));
  }
  return values.length > 0 ? values : undefined;
}

export function parseUniDicCsv(csvText: string): TokenizerDictEntry[] {
  const rows = parseCsvRows(csvText);
  const entries: TokenizerDictEntry[] = [];

  for (const cols of rows) {
    if (cols.length <= UNIDIC_COL_KANA) continue;

    const surface = cols[UNIDIC_COL_SURFACE]?.trim() ?? "";
    const pos = cols[UNIDIC_COL_POS1]?.trim() ?? "";
    const lemma = cols[UNIDIC_COL_LEMMA]?.trim() ?? "";
    const kana = cols[UNIDIC_COL_KANA]?.trim() ?? "";

    if (
      surface.length === 0 ||
      surface.includes("\0") ||
      pos.length === 0 ||
      pos === "*" ||
      kana.length === 0 ||
      kana === "*" ||
      kana.includes("\0")
    ) {
      continue;
    }

    const baseForm = lemma.length > 0 && lemma !== "*" ? lemma : surface;
    const entry: TokenizerDictEntry = {
      surface,
      readingKatakana: kana,
      baseForm,
      pos,
    };

    if (cols.length > UNIDIC_COL_ATYPE) {
      const pitch = parseUniDicAccentType(cols[UNIDIC_COL_ATYPE] ?? "");
      if (pitch) {
        entry.pitch = pitch;
      }
    }

    entries.push(entry);
  }

  return entries;
}

export function parseNaistJdicCompoundsCsv(
  csvInput: string | Uint8Array,
): CompoundSupplementEntry[] {
  const csvText =
    csvInput instanceof Uint8Array
      ? new TextDecoder("euc-jp", { fatal: true }).decode(csvInput)
      : csvInput;

  const rows = parseCsvRows(csvText);
  const entries: CompoundSupplementEntry[] = [];

  for (const cols of rows) {
    if (cols.length <= NAIST_COL_READING) continue;

    const surface = cols[NAIST_COL_SURFACE]?.trim() ?? "";
    const pos = cols[NAIST_COL_POS1]?.trim() ?? "";
    const rawBase = cols[NAIST_COL_BASE]?.trim() ?? "";
    const readingKatakana = cols[NAIST_COL_READING]?.trim() ?? "";

    if (
      [...surface].length < 2 ||
      surface.includes("\0") ||
      pos.length === 0 ||
      pos === "*" ||
      readingKatakana.length === 0 ||
      readingKatakana === "*" ||
      readingKatakana.includes("\0")
    ) {
      continue;
    }

    entries.push({
      surface,
      readingKatakana,
      baseForm: rawBase.length > 0 && rawBase !== "*" ? rawBase : surface,
      pos,
      tier: "naist-jdic",
    });
  }

  return entries;
}

/**
 * Merges dictionary entries with strict tier precedence:
 *   curriculum > naist-jdic > unidic
 * Intentionally performs zero cross-dictionary cost comparison.
 */
export function mergeTokenizerEntries(input: {
  curriculumCompounds: readonly CompoundSupplementEntry[];
  naistCompounds: readonly CompoundSupplementEntry[];
  unidicEntries: readonly TokenizerDictEntry[];
}): TokenizerDictEntry[] {
  const merged: TokenizerDictEntry[] = [];
  const claimedSurfaces = new Set<string>();
  const seenKeys = new Set<string>();

  const addTier = (
    items: readonly (CompoundSupplementEntry | TokenizerDictEntry)[],
  ): void => {
    const tierSurfaces = new Set<string>();
    for (const item of items) {
      if (claimedSurfaces.has(item.surface)) continue;
      const key = `${item.surface}\0${item.readingKatakana}\0${item.baseForm}\0${item.pos}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);

      const clean: TokenizerDictEntry = {
        surface: item.surface,
        readingKatakana: item.readingKatakana,
        baseForm: item.baseForm,
        pos: item.pos,
      };
      if (item.pitch && item.pitch.length > 0) {
        clean.pitch = [...item.pitch];
      }
      merged.push(clean);
      tierSurfaces.add(item.surface);
    }
    for (const s of tierSurfaces) {
      claimedSurfaces.add(s);
    }
  };

  addTier(input.curriculumCompounds);
  addTier(input.naistCompounds);
  addTier(input.unidicEntries);

  return merged;
}

const ZIP_EOCD_SIG = 0x06054b50;
const ZIP_CD_SIG = 0x02014b50;
const ZIP_LFH_SIG = 0x04034b50;

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) |
      ((bytes[offset + 1] ?? 0) << 8) |
      ((bytes[offset + 2] ?? 0) << 16) |
      ((bytes[offset + 3] ?? 0) << 24)) >>>
    0
  );
}

/** Pure-Node ZIP member extractor (stored + deflate) using Central Directory. */
function extractZipMember(
  zipBytes: Uint8Array,
  memberName: string,
): Uint8Array {
  if (zipBytes.byteLength < 22) {
    throw new Error("Invalid ZIP archive: truncated buffer");
  }
  const minOffset = Math.max(0, zipBytes.byteLength - 22 - 65535);
  let eocdOffset = -1;
  for (let pos = zipBytes.byteLength - 22; pos >= minOffset; pos--) {
    if (readUint32LE(zipBytes, pos) === ZIP_EOCD_SIG) {
      eocdOffset = pos;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("Invalid ZIP archive: End of Central Directory not found");
  }

  const entryCount = readUint16LE(zipBytes, eocdOffset + 10);
  const cdOffset = readUint32LE(zipBytes, eocdOffset + 16);
  const utf8 = new TextDecoder("utf-8", { fatal: false });

  let pos = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (
      pos + 46 > zipBytes.byteLength ||
      readUint32LE(zipBytes, pos) !== ZIP_CD_SIG
    ) {
      throw new Error("Invalid ZIP archive: corrupt Central Directory entry");
    }
    const method = readUint16LE(zipBytes, pos + 10);
    const compressedSize = readUint32LE(zipBytes, pos + 20);
    const uncompressedSize = readUint32LE(zipBytes, pos + 24);
    const nameLen = readUint16LE(zipBytes, pos + 28);
    const extraLen = readUint16LE(zipBytes, pos + 30);
    const commentLen = readUint16LE(zipBytes, pos + 32);
    const localHeaderOffset = readUint32LE(zipBytes, pos + 42);
    const name = utf8.decode(zipBytes.subarray(pos + 46, pos + 46 + nameLen));

    if (name === memberName || name.endsWith(`/${memberName}`)) {
      if (
        localHeaderOffset + 30 > zipBytes.byteLength ||
        readUint32LE(zipBytes, localHeaderOffset) !== ZIP_LFH_SIG
      ) {
        throw new Error(
          `Invalid ZIP archive: corrupt local header for "${name}"`,
        );
      }
      const lfhNameLen = readUint16LE(zipBytes, localHeaderOffset + 26);
      const lfhExtraLen = readUint16LE(zipBytes, localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
      const dataEnd = dataStart + compressedSize;
      if (dataEnd > zipBytes.byteLength) {
        throw new Error(`Invalid ZIP archive: truncated payload for "${name}"`);
      }
      const compressed = zipBytes.subarray(dataStart, dataEnd);
      if (method === 0) {
        if (compressed.byteLength !== uncompressedSize) {
          throw new Error(`ZIP size mismatch for stored member "${name}"`);
        }
        return compressed;
      }
      if (method === 8) {
        const inflated = new Uint8Array(inflateRawSync(compressed));
        if (inflated.byteLength !== uncompressedSize) {
          throw new Error(`ZIP size mismatch for deflated member "${name}"`);
        }
        return inflated;
      }
      throw new Error(
        `Unsupported ZIP compression method ${method} for member "${name}"`,
      );
    }

    pos += 46 + nameLen + extraLen + commentLen;
  }

  throw new Error(`ZIP archive is missing required member "${memberName}"`);
}

function readTarString(
  bytes: Uint8Array,
  offset: number,
  length: number,
): string {
  let end = offset;
  const limit = offset + length;
  while (end < limit && bytes[end] !== 0) {
    end++;
  }
  return new TextDecoder("ascii").decode(bytes.subarray(offset, end));
}

/** Pure-Node .tar.gz member extractor (POSIX / ustar). */
function extractTarGzMember(
  tarGzBytes: Uint8Array,
  memberName: string,
): Uint8Array {
  const tarBytes = new Uint8Array(gunzipSync(tarGzBytes));
  let offset = 0;

  while (offset + 512 <= tarBytes.byteLength) {
    let allZero = true;
    for (let i = 0; i < 512; i++) {
      if (tarBytes[offset + i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;

    const name = readTarString(tarBytes, offset, 100);
    const sizeOctal = readTarString(tarBytes, offset + 124, 12).trim();
    const typeFlag = tarBytes[offset + 156] ?? 0;
    const prefix = readTarString(tarBytes, offset + 345, 155);
    const fullPath = prefix.length > 0 ? `${prefix}/${name}` : name;

    const size = sizeOctal.length > 0 ? Number.parseInt(sizeOctal, 8) : 0;
    if (!Number.isFinite(size) || size < 0) {
      throw new Error(`Invalid TAR entry size for "${fullPath}"`);
    }

    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (dataEnd > tarBytes.byteLength) {
      throw new Error(`Truncated TAR archive while reading "${fullPath}"`);
    }

    const isRegularFile = typeFlag === 0 || typeFlag === 0x30;
    if (
      isRegularFile &&
      (fullPath === memberName || fullPath.endsWith(`/${memberName}`))
    ) {
      return tarBytes.subarray(dataStart, dataEnd);
    }

    offset = dataStart + Math.ceil(size / 512) * 512;
  }

  throw new Error(`TAR.GZ archive is missing required member "${memberName}"`);
}

export interface IngestPinnedTokenizerArchivesInput {
  unidic: {
    archiveName: string;
    archiveBytes: Uint8Array;
  };
  naistJdic: {
    archiveName: string;
    archiveBytes: Uint8Array;
  };
  curriculumCompounds?: readonly CompoundSupplementEntry[];
  /** Optional override for unit tests with synthetic archive bytes; defaults to PINNED_TOKENIZER_ARCHIVES. */
  pinnedArchives?: {
    readonly unidic: Pick<PinnedArchiveSpec, "archiveName" | "sha256">;
    readonly naistJdic: Pick<PinnedArchiveSpec, "archiveName" | "sha256">;
  };
}

export interface IngestPinnedTokenizerArchivesResult {
  entries: TokenizerDictEntry[];
  sourcePinnedSha256: string;
  unidicSha256: string;
  naistJdicSha256: string;
}

/**
 * Verifies BOTH archive names and SHA-256 digests against pinned specs BEFORE
 * extracting lex.csv / naist-jdic.csv directly from the verified archives and merging entries.
 */
export function ingestPinnedTokenizerArchives(
  input: IngestPinnedTokenizerArchivesInput,
): IngestPinnedTokenizerArchivesResult {
  const pinned = input.pinnedArchives ?? PINNED_TOKENIZER_ARCHIVES;

  if (input.unidic.archiveName !== pinned.unidic.archiveName) {
    throw new Error(
      `Unexpected UniDic archive name: expected "${pinned.unidic.archiveName}", got "${input.unidic.archiveName}"`,
    );
  }
  if (input.naistJdic.archiveName !== pinned.naistJdic.archiveName) {
    throw new Error(
      `Unexpected NAIST-jdic archive name: expected "${pinned.naistJdic.archiveName}", got "${input.naistJdic.archiveName}"`,
    );
  }

  assertPinnedFileSha256(
    input.unidic.archiveBytes,
    pinned.unidic.sha256,
    pinned.unidic.archiveName,
  );
  assertPinnedFileSha256(
    input.naistJdic.archiveBytes,
    pinned.naistJdic.sha256,
    pinned.naistJdic.archiveName,
  );

  const unidicLexBytes = extractZipMember(input.unidic.archiveBytes, "lex.csv");
  const unidicLexText = new TextDecoder("utf-8", { fatal: true }).decode(
    unidicLexBytes,
  );
  const naistCsvBytes = extractTarGzMember(
    input.naistJdic.archiveBytes,
    "naist-jdic.csv",
  );

  const unidicEntries = parseUniDicCsv(unidicLexText);
  const naistCompounds = parseNaistJdicCompoundsCsv(naistCsvBytes);
  const entries = mergeTokenizerEntries({
    curriculumCompounds: input.curriculumCompounds ?? [],
    naistCompounds,
    unidicEntries,
  });

  const unidicSha256 = pinned.unidic.sha256.toLowerCase();
  const naistJdicSha256 = pinned.naistJdic.sha256.toLowerCase();
  const sourcePinnedSha256 = createHash("sha256")
    .update(
      `${pinned.unidic.archiveName}:${unidicSha256}\n${pinned.naistJdic.archiveName}:${naistJdicSha256}\n`,
    )
    .digest("hex");

  return {
    entries,
    sourcePinnedSha256,
    unidicSha256,
    naistJdicSha256,
  };
}
