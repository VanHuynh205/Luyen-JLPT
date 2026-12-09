import { LEVELS } from "../content/types";
import { isVersion } from "../content/validate";
import type { Result } from "../result";
import {
  EXTENSION_PACK_IDS,
  type ExtensionAccess,
  type ExtensionFormat,
  type ExtensionPackEntry,
  type ExtensionPackId,
  type ExtensionsIndex,
} from "./types";

export const MAX_EXTENSION_BYTES = 104_857_600;

export function isAudioPackId(packId: ExtensionPackId): boolean {
  return (
    packId === "audio-n4-vocab" ||
    packId === "audio-n4-exams" ||
    packId === "audio-n3-vocab"
  );
}

const SHA256 = /^[a-f0-9]{64}$/;
const ENTRY_PATH = /^[a-z0-9][a-z0-9/_.-]{0,199}$/i;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const ACCESS_VALUES: readonly ExtensionAccess[] = ["public", "private-signed"];
const FORMAT_VALUES: readonly ExtensionFormat[] = [
  "json",
  "json-gzip",
  "tar-opus",
  "wasm-bundle",
];

export type ExtensionsIndexError = {
  code: "schema" | "unsafe-url" | "size-limit";
  detail: string;
};

type Row = Record<string, unknown>;

function isRecord(value: unknown): value is Row {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isNonNegInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function safeJsonParse<T = unknown>(text: string, maxDepth = 32): T {
  const parsed: unknown = JSON.parse(text, (key, value: unknown) => {
    if (FORBIDDEN_KEYS.has(key)) return undefined;
    return value;
  });

  // Iteratively verify nesting depth <= maxDepth to avoid stack overflow or deeply nested payloads.
  const stack: Array<{ value: unknown; depth: number }> = [
    { value: parsed, depth: 0 },
  ];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    const { value, depth } = current;
    if (typeof value !== "object" || value === null) continue;
    if (depth > maxDepth) {
      throw new Error(`JSON nesting depth exceeds maximum (${maxDepth})`);
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === "object" && item !== null) {
          stack.push({ value: item, depth: depth + 1 });
        }
      }
    } else {
      for (const key of Object.keys(value)) {
        const child = (value as Row)[key];
        if (typeof child === "object" && child !== null) {
          stack.push({ value: child, depth: depth + 1 });
        }
      }
    }
  }
  return parsed as T;
}

export function isSafeEntryPath(path: string): boolean {
  if (typeof path !== "string" || path.length === 0) return false;
  if (
    path.includes("\0") ||
    path.includes("\\") ||
    path.includes("//") ||
    path.startsWith("/") ||
    path.endsWith("/") ||
    path.includes("..")
  ) {
    return false;
  }
  if (path.split("/").some((segment) => segment === ".")) {
    return false;
  }
  return ENTRY_PATH.test(path);
}

export function isAllowedExtensionUrl(
  url: string,
  allowLocalhost = false,
): boolean {
  if (typeof url !== "string" || url.length === 0 || url.includes("\0")) {
    return false;
  }
  if (url.startsWith("/packs/extensions/")) {
    const rest = url.slice("/packs/extensions/".length);
    return isSafeEntryPath(rest);
  }
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) return false;
    if (parsed.protocol === "https:") return true;
    if (
      allowLocalhost &&
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function fail(
  code: ExtensionsIndexError["code"],
  detail: string,
): Result<never, ExtensionsIndexError> {
  return { ok: false, error: { code, detail } };
}

export function validateExtensionsIndex(
  raw: unknown,
  options?: { allowLocalhost?: boolean; ignoreUnknownIds?: boolean },
): Result<ExtensionsIndex, ExtensionsIndexError> {
  const allowLocalhost = options?.allowLocalhost === true;
  const ignoreUnknownIds = options?.ignoreUnknownIds === true;
  if (!isRecord(raw)) return fail("schema", "index");
  if (!isVersion(raw.version)) return fail("schema", "version");
  if (
    !isNonEmptyString(raw.updatedAt) ||
    Number.isNaN(Date.parse(raw.updatedAt))
  ) {
    return fail("schema", "updatedAt");
  }
  if (!Array.isArray(raw.packs)) return fail("schema", "packs");

  const seenIds = new Set<string>();
  const validPacks: ExtensionPackEntry[] = [];
  for (let i = 0; i < raw.packs.length; i++) {
    const entry: unknown = raw.packs[i];
    const path = `packs[${i}]`;
    if (!isRecord(entry)) return fail("schema", path);

    if (typeof entry.id !== "string") {
      return fail("schema", `${path}.id`);
    }
    if (!EXTENSION_PACK_IDS.some((id) => id === entry.id)) {
      if (ignoreUnknownIds) continue;
      return fail("schema", `${path}.id`);
    }
    if (seenIds.has(entry.id)) {
      return fail("schema", `${path}.id (duplicate)`);
    }
    seenIds.add(entry.id);

    if (!isVersion(entry.version)) return fail("schema", `${path}.version`);
    if (
      entry.level !== "all" &&
      !LEVELS.some((level) => level === entry.level)
    ) {
      return fail("schema", `${path}.level`);
    }
    if (!ACCESS_VALUES.some((access) => access === entry.access)) {
      return fail("schema", `${path}.access`);
    }
    if (
      typeof entry.url !== "string" ||
      !isAllowedExtensionUrl(entry.url, allowLocalhost)
    ) {
      return fail("unsafe-url", `${path}.url`);
    }
    // Relative /packs/extensions/ URLs are only allowed for public metadata packs.
    if (
      entry.access === "private-signed" &&
      entry.url.startsWith("/packs/extensions/")
    ) {
      return fail("unsafe-url", `${path}.url`);
    }
    if (typeof entry.sha256 !== "string" || !SHA256.test(entry.sha256)) {
      return fail("schema", `${path}.sha256`);
    }
    if (!isNonNegInt(entry.sizeBytes)) {
      return fail("schema", `${path}.sizeBytes`);
    }
    if (entry.sizeBytes > MAX_EXTENSION_BYTES) {
      return fail("size-limit", `${path}.sizeBytes`);
    }
    if (!isNonNegInt(entry.uncompressedSizeBytes)) {
      return fail("schema", `${path}.uncompressedSizeBytes`);
    }
    if (entry.uncompressedSizeBytes > MAX_EXTENSION_BYTES) {
      return fail("size-limit", `${path}.uncompressedSizeBytes`);
    }
    if (!FORMAT_VALUES.some((format) => format === entry.format)) {
      return fail("schema", `${path}.format`);
    }
    if (entry.format === "wasm-bundle" && entry.id !== "tokenizer-wasm") {
      return fail("schema", `${path}.format`);
    }
    if (entry.id === "dict-javi-core" && entry.format === "tar-opus") {
      return fail("schema", `${path}.format`);
    }
    if (
      isAudioPackId(entry.id as ExtensionPackId) &&
      entry.format !== "tar-opus"
    ) {
      return fail("schema", `${path}.format`);
    }
    if (!isNonEmptyString(entry.license)) {
      return fail("schema", `${path}.license`);
    }
    if (!isNonEmptyString(entry.descriptionVi)) {
      return fail("schema", `${path}.descriptionVi`);
    }
    validPacks.push(entry as unknown as ExtensionPackEntry);
  }

  return {
    ok: true,
    value: {
      version: raw.version as string,
      updatedAt: raw.updatedAt,
      packs: validPacks,
    },
  };
}

const OPUS_HEAD_MAGIC = [
  0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64,
] as const;
const OPUS_TAGS_MAGIC = [
  0x4f, 0x70, 0x75, 0x73, 0x54, 0x61, 0x67, 0x73,
] as const;

const OGG_CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = (i << 24) >>> 0;
    for (let j = 0; j < 8; j++) {
      r =
        (r & 0x8000_0000) !== 0
          ? ((r << 1) ^ 0x04c1_1db7) >>> 0
          : (r << 1) >>> 0;
    }
    table[i] = r;
  }
  return table;
})();

function computeOggPageCrc32(
  bytes: Uint8Array,
  start: number,
  end: number,
): number {
  let crc = 0;
  for (let i = start; i < end; i++) {
    const rel = i - start;
    const byte = rel >= 22 && rel <= 25 ? 0 : (bytes[i] ?? 0);
    crc =
      ((crc << 8) ^ (OGG_CRC_TABLE[((crc >>> 24) ^ byte) & 0xff] ?? 0)) >>> 0;
  }
  return crc;
}

const OPUS_CONFIG_FRAME_SAMPLES = [
  480,
  960,
  1920,
  2880, // 0..3 SILK NB
  480,
  960,
  1920,
  2880, // 4..7 SILK MB
  480,
  960,
  1920,
  2880, // 8..11 SILK WB
  480,
  960, // 12..13 Hybrid SWB
  480,
  960, // 14..15 Hybrid FB
  120,
  240,
  480,
  960, // 16..19 CELT NB
  120,
  240,
  480,
  960, // 20..23 CELT WB
  120,
  240,
  480,
  960, // 24..27 CELT SWB
  120,
  240,
  480,
  960, // 28..31 CELT FB
] as const;

function readOpusFrameLen(
  packet: Uint8Array,
  pos: number,
): { len: number; nextPos: number } | null {
  if (pos >= packet.byteLength) return null;
  const b1 = packet[pos] ?? 0;
  if (b1 <= 251) {
    return { len: b1, nextPos: pos + 1 };
  }
  if (pos + 1 >= packet.byteLength) return null;
  const b2 = packet[pos + 1] ?? 0;
  const len = 4 * b2 + b1;
  if (len > 1275) return null;
  return { len, nextPos: pos + 2 };
}

function parseSingleOpusPacketSamples(packet: Uint8Array): number {
  const packetLen = packet.byteLength;
  if (packetLen < 1) return 0;
  const tocByte = packet[0] ?? 0;
  const config = (tocByte >>> 3) & 0x1f;
  const frameSamples = OPUS_CONFIG_FRAME_SAMPLES[config] ?? 0;
  if (frameSamples <= 0) return 0;
  const code = tocByte & 0x03;

  let frames: number;
  if (code === 0) {
    if (packetLen - 1 > 1275) return 0;
    frames = 1;
  } else if (code === 1) {
    const payloadLen = packetLen - 1;
    if (payloadLen % 2 !== 0 || payloadLen / 2 > 1275) return 0;
    frames = 2;
  } else if (code === 2) {
    if (packetLen < 2) return 0;
    const parsed = readOpusFrameLen(packet, 1);
    if (!parsed || parsed.len > 1275) return 0;
    const frame2Len = packetLen - parsed.nextPos - parsed.len;
    if (frame2Len < 0 || frame2Len > 1275) return 0;
    frames = 2;
  } else {
    if (packetLen < 2) return 0;
    const b1 = packet[1] ?? 0;
    const isVbr = (b1 & 0x80) !== 0;
    const hasPadding = (b1 & 0x40) !== 0;
    frames = b1 & 0x3f;
    if (frames < 1 || frames > 48) return 0;

    let pos = 2;
    let padBytes = 0;
    if (hasPadding) {
      while (true) {
        if (pos >= packetLen) return 0;
        const p = packet[pos++] ?? 0;
        if (p === 255) {
          padBytes += 254;
        } else {
          padBytes += p;
          break;
        }
        if (pos > packetLen - padBytes) return 0;
      }
    }

    const dataEnd = packetLen - padBytes;
    if (pos > dataEnd) return 0;

    if (!isVbr) {
      const rem = dataEnd - pos;
      if (rem % frames !== 0 || rem / frames > 1275) return 0;
    } else {
      let sumLens = 0;
      for (let i = 0; i < frames - 1; i++) {
        const parsed = readOpusFrameLen(packet, pos);
        if (!parsed || parsed.len > 1275) return 0;
        sumLens += parsed.len;
        pos = parsed.nextPos;
        if (pos + sumLens > dataEnd) return 0;
      }
      const lastFrameLen = dataEnd - pos - sumLens;
      if (lastFrameLen < 0 || lastFrameLen > 1275) return 0;
    }
  }

  const totalSamples = frameSamples * frames;
  return totalSamples <= 5760 ? totalSamples : 0;
}

function parseSelfDelimitingOpusPacket(
  packet: Uint8Array,
  startPos: number,
): { samples: number; nextPos: number } | null {
  const packetLen = packet.byteLength;
  if (startPos >= packetLen) return null;
  const tocByte = packet[startPos] ?? 0;
  const config = (tocByte >>> 3) & 0x1f;
  const frameSamples = OPUS_CONFIG_FRAME_SAMPLES[config] ?? 0;
  if (frameSamples <= 0) return null;
  const code = tocByte & 0x03;

  let frames: number;
  let nextPos: number;
  if (code === 0) {
    const parsed = readOpusFrameLen(packet, startPos + 1);
    if (!parsed || parsed.len > 1275) return null;
    frames = 1;
    nextPos = parsed.nextPos + parsed.len;
  } else if (code === 1) {
    const parsed = readOpusFrameLen(packet, startPos + 1);
    if (!parsed || parsed.len > 1275) return null;
    frames = 2;
    nextPos = parsed.nextPos + 2 * parsed.len;
  } else if (code === 2) {
    const parsed1 = readOpusFrameLen(packet, startPos + 1);
    if (!parsed1 || parsed1.len > 1275) return null;
    const parsed2 = readOpusFrameLen(packet, parsed1.nextPos);
    if (!parsed2 || parsed2.len > 1275) return null;
    frames = 2;
    nextPos = parsed2.nextPos + parsed1.len + parsed2.len;
  } else {
    if (startPos + 1 >= packetLen) return null;
    const b1 = packet[startPos + 1] ?? 0;
    const isVbr = (b1 & 0x80) !== 0;
    const hasPadding = (b1 & 0x40) !== 0;
    frames = b1 & 0x3f;
    if (frames < 1 || frames > 48) return null;

    let pos = startPos + 2;
    let padBytes = 0;
    if (hasPadding) {
      while (true) {
        if (pos >= packetLen) return null;
        const p = packet[pos++] ?? 0;
        if (p === 255) {
          padBytes += 254;
        } else {
          padBytes += p;
          break;
        }
        if (pos + padBytes > packetLen) return null;
      }
    }

    if (!isVbr) {
      const parsed = readOpusFrameLen(packet, pos);
      if (!parsed || parsed.len > 1275) return null;
      nextPos = parsed.nextPos + frames * parsed.len + padBytes;
    } else {
      let sumLens = 0;
      for (let i = 0; i < frames; i++) {
        const parsed = readOpusFrameLen(packet, pos);
        if (!parsed || parsed.len > 1275) return null;
        sumLens += parsed.len;
        pos = parsed.nextPos;
        if (pos + sumLens + padBytes > packetLen) return null;
      }
      nextPos = pos + sumLens + padBytes;
    }
  }

  if (nextPos > packetLen) return null;
  const totalSamples = frameSamples * frames;
  if (totalSamples <= 0 || totalSamples > 5760) return null;
  return { samples: totalSamples, nextPos };
}

export function opusPacketSampleCount(
  packet: Uint8Array,
  streamCount = 1,
): number {
  if (!Number.isInteger(streamCount) || streamCount < 1) return 0;
  if (streamCount === 1) {
    return parseSingleOpusPacketSamples(packet);
  }
  let pos = 0;
  let expectedSamples = 0;
  for (let s = 0; s < streamCount - 1; s++) {
    const parsed = parseSelfDelimitingOpusPacket(packet, pos);
    if (!parsed) return 0;
    if (s === 0) {
      expectedSamples = parsed.samples;
    } else if (parsed.samples !== expectedSamples) {
      return 0;
    }
    pos = parsed.nextPos;
  }
  const finalSamples = parseSingleOpusPacketSamples(packet.subarray(pos));
  if (finalSamples <= 0 || finalSamples !== expectedSamples) {
    return 0;
  }
  return expectedSamples;
}

function matchesMagic(
  bytes: Uint8Array,
  offset: number,
  magic: readonly number[],
): boolean {
  if (offset + magic.length > bytes.byteLength) return false;
  for (let i = 0; i < magic.length; i++) {
    if (bytes[offset + i] !== magic[i]) return false;
  }
  return true;
}

function isValidOpusTagsPacket(tagsPacket: Uint8Array): boolean {
  if (tagsPacket.byteLength < 16) return false;
  if (!matchesMagic(tagsPacket, 0, OPUS_TAGS_MAGIC)) return false;
  const tagsView = new DataView(
    tagsPacket.buffer,
    tagsPacket.byteOffset,
    tagsPacket.byteLength,
  );
  const vendorLen = tagsView.getUint32(8, true);
  if (vendorLen > tagsPacket.byteLength - 16) return false;
  const commentCountOffset = 12 + vendorLen;
  const commentCount = tagsView.getUint32(commentCountOffset, true);
  let pos = commentCountOffset + 4;
  for (let i = 0; i < commentCount; i++) {
    if (pos + 4 > tagsPacket.byteLength) return false;
    const len = tagsView.getUint32(pos, true);
    if (len > tagsPacket.byteLength - (pos + 4)) return false;
    pos += 4 + len;
  }
  return true;
}

function concatPacketChunks(
  chunks: readonly Uint8Array[],
  totalLen: number,
): Uint8Array {
  const out = new Uint8Array(totalLen);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

interface ParsedOggPage {
  headerType: number;
  granulePosition: bigint;
  serial: number;
  pageSequence: number;
  pageSegments: number;
  segmentTableOffset: number;
  payloadOffset: number;
  firstPacketLen: number;
  firstPacketComplete: boolean;
  firstPacketEndSegIdx: number;
  nextOffset: number;
}

function parseOggPage(
  bytes: Uint8Array,
  view: DataView,
  offset: number,
): ParsedOggPage | null {
  if (offset + 27 > bytes.byteLength) return null;
  if (
    bytes[offset] !== 0x4f ||
    bytes[offset + 1] !== 0x67 ||
    bytes[offset + 2] !== 0x67 ||
    bytes[offset + 3] !== 0x53
  ) {
    return null;
  }
  if (bytes[offset + 4] !== 0x00) return null;
  const headerType = bytes[offset + 5] ?? 0;
  const granulePosition = view.getBigInt64(offset + 6, true);
  const serial = view.getUint32(offset + 14, true);
  const pageSequence = view.getUint32(offset + 18, true);
  const pageSegments = bytes[offset + 26] ?? 0;
  if (pageSegments < 1 && (headerType & 0x04) === 0) return null;
  const segmentTableOffset = offset + 27;
  const payloadOffset = segmentTableOffset + pageSegments;
  if (payloadOffset > bytes.byteLength) return null;

  let totalPayloadLen = 0;
  let firstPacketLen = 0;
  let firstPacketComplete = false;
  let firstPacketEndSegIdx = -1;

  for (let i = 0; i < pageSegments; i++) {
    const lace = bytes[segmentTableOffset + i] ?? 0;
    totalPayloadLen += lace;
    if (!firstPacketComplete) {
      firstPacketLen += lace;
      if (lace < 255) {
        firstPacketComplete = true;
        firstPacketEndSegIdx = i;
      }
    }
  }

  const nextOffset = payloadOffset + totalPayloadLen;
  if (nextOffset > bytes.byteLength) return null;

  const expectedCrc = view.getUint32(offset + 22, true);
  if (computeOggPageCrc32(bytes, offset, nextOffset) !== expectedCrc) {
    return null;
  }

  return {
    headerType,
    granulePosition,
    serial,
    pageSequence,
    pageSegments,
    segmentTableOffset,
    payloadOffset,
    firstPacketLen,
    firstPacketComplete,
    firstPacketEndSegIdx,
    nextOffset,
  };
}

export function isValidOggOpusPayload(bytes: Uint8Array): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Page 1 (BOS): OpusHead identification header packet (>= 19 bytes), granule 0, sole packet, no continuation/EOS
  const page1 = parseOggPage(bytes, view, 0);
  if (
    !page1 ||
    (page1.headerType & 0x01) !== 0 ||
    (page1.headerType & 0x02) === 0 ||
    (page1.headerType & 0x04) !== 0 ||
    page1.granulePosition !== 0n ||
    !page1.firstPacketComplete ||
    page1.firstPacketEndSegIdx !== page1.pageSegments - 1 ||
    page1.firstPacketLen < 19 ||
    !matchesMagic(bytes, page1.payloadOffset, OPUS_HEAD_MAGIC)
  ) {
    return false;
  }
  const opusMajorVersion = (bytes[page1.payloadOffset + 8] ?? 0xff) & 0xf0;
  const channelCount = bytes[page1.payloadOffset + 9] ?? 0;
  if (opusMajorVersion !== 0 || channelCount < 1) {
    return false;
  }
  const mappingFamily = bytes[page1.payloadOffset + 18] ?? 0xff;
  let streamCount: number;
  if (mappingFamily === 0) {
    if (
      (channelCount !== 1 && channelCount !== 2) ||
      page1.firstPacketLen !== 19
    ) {
      return false;
    }
    streamCount = 1;
  } else {
    if (page1.firstPacketLen < 21 + channelCount) {
      return false;
    }
    if (mappingFamily === 1 && channelCount > 8) {
      return false;
    }
    streamCount = bytes[page1.payloadOffset + 19] ?? 0;
    const coupledCount = bytes[page1.payloadOffset + 20] ?? 0;
    if (
      streamCount < 1 ||
      coupledCount > streamCount ||
      streamCount + coupledCount > 255
    ) {
      return false;
    }
  }
  const bosSerial = page1.serial;
  let lastBosSeq = page1.pageSequence;
  const preSkip = BigInt(view.getUint16(page1.payloadOffset + 10, true));

  // Page 2: OpusTags comment header packet on bosSerial, consecutive seq, no continuation/BOS/EOS
  const page2 = parseOggPage(bytes, view, page1.nextOffset);
  if (
    !page2 ||
    page2.serial !== bosSerial ||
    page2.pageSequence !== (lastBosSeq + 1) >>> 0 ||
    (page2.headerType & 0x01) !== 0 ||
    (page2.headerType & 0x02) !== 0 ||
    (page2.headerType & 0x04) !== 0 ||
    page2.firstPacketLen < 8 ||
    !matchesMagic(bytes, page2.payloadOffset, OPUS_TAGS_MAGIC)
  ) {
    return false;
  }
  lastBosSeq = page2.pageSequence;

  const tagsChunks: Uint8Array[] = [
    bytes.subarray(
      page2.payloadOffset,
      page2.payloadOffset + page2.firstPacketLen,
    ),
  ];
  let tagsTotalLen = page2.firstPacketLen;

  if (page2.firstPacketComplete) {
    if (
      page2.granulePosition !== 0n ||
      page2.firstPacketEndSegIdx !== page2.pageSegments - 1 ||
      !isValidOpusTagsPacket(tagsChunks[0] as Uint8Array)
    ) {
      return false;
    }
  } else if (page2.granulePosition !== -1n) {
    return false;
  }

  // Advance past any continuation pages belonging to a multi-page OpusTags header
  let offset = page2.nextOffset;
  let inTagsContinuation = !page2.firstPacketComplete;
  let pendingAudioLen = 0;
  let pendingChunks: Uint8Array[] = [];
  let hasCompletedAudioPacket = false;
  let sawEosOnBosStream = false;
  let lastCompletedGranule = -1n;

  // Validate ALL remaining Ogg pages through exact EOF (zero early returns on audio pages)
  while (offset < bytes.byteLength) {
    const page = parseOggPage(bytes, view, offset);
    if (!page) {
      return false;
    }
    offset = page.nextOffset;

    if (page.serial !== bosSerial) {
      continue;
    }
    if (
      sawEosOnBosStream ||
      (page.headerType & 0x02) !== 0 ||
      page.pageSequence !== (lastBosSeq + 1) >>> 0
    ) {
      return false;
    }
    lastBosSeq = page.pageSequence;

    const isContinuation = (page.headerType & 0x01) !== 0;
    const isEos = (page.headerType & 0x04) !== 0;

    if (inTagsContinuation) {
      if (!isContinuation || isEos) {
        return false;
      }
      tagsChunks.push(
        bytes.subarray(
          page.payloadOffset,
          page.payloadOffset + page.firstPacketLen,
        ),
      );
      tagsTotalLen += page.firstPacketLen;
      if (page.firstPacketComplete) {
        if (
          page.granulePosition !== 0n ||
          page.firstPacketEndSegIdx !== page.pageSegments - 1 ||
          !isValidOpusTagsPacket(concatPacketChunks(tagsChunks, tagsTotalLen))
        ) {
          return false;
        }
        inTagsContinuation = false;
      } else if (page.granulePosition !== -1n) {
        return false;
      }
      continue;
    }

    // RFC 7845 §3 / RFC 3533: continuation flag must match pending unfinished packet state
    if (pendingAudioLen > 0 && !isContinuation) {
      return false;
    }
    if (pendingAudioLen === 0 && isContinuation) {
      return false;
    }

    let pageCompletedSamples = 0;
    let pageCompletedPackets = 0;
    let cursor = page.payloadOffset;
    let packetStartOnPage = cursor;

    for (let i = 0; i < page.pageSegments; i++) {
      const lace = bytes[page.segmentTableOffset + i] ?? 0;
      if (lace === 0 && pendingAudioLen === 0) {
        return false;
      }
      pendingAudioLen += lace;
      cursor += lace;

      if (lace < 255) {
        let packet: Uint8Array;
        if (pendingChunks.length === 0) {
          packet = bytes.subarray(packetStartOnPage, cursor);
        } else {
          if (cursor > packetStartOnPage) {
            pendingChunks.push(bytes.subarray(packetStartOnPage, cursor));
          }
          packet = concatPacketChunks(pendingChunks, pendingAudioLen);
        }
        const samples = opusPacketSampleCount(packet, streamCount);
        if (samples <= 0) {
          return false;
        }
        pageCompletedSamples += samples;
        pageCompletedPackets++;
        hasCompletedAudioPacket = true;
        pendingChunks = [];
        pendingAudioLen = 0;
        packetStartOnPage = cursor;
      }
    }

    if (pendingAudioLen > 0 && cursor > packetStartOnPage) {
      pendingChunks.push(bytes.subarray(packetStartOnPage, cursor));
    }

    if (isEos) {
      sawEosOnBosStream = true;
      if (pendingAudioLen > 0) {
        return false;
      }
    }

    if (page.pageSegments === 0) {
      if (
        !isEos ||
        !hasCompletedAudioPacket ||
        lastCompletedGranule < 0n ||
        page.granulePosition !== lastCompletedGranule ||
        page.granulePosition < preSkip
      ) {
        return false;
      }
    } else if (pageCompletedPackets === 0) {
      // Unfinished-only audio page: cannot be EOS and must carry granule -1n
      if (isEos || page.granulePosition !== -1n) {
        return false;
      }
    } else if (!isEos) {
      if (page.granulePosition < 0n) {
        return false;
      }
      if (lastCompletedGranule < 0n) {
        if (page.granulePosition < BigInt(pageCompletedSamples)) {
          return false;
        }
      } else if (
        page.granulePosition !==
        lastCompletedGranule + BigInt(pageCompletedSamples)
      ) {
        return false;
      }
      lastCompletedGranule = page.granulePosition;
    } else {
      if (!hasCompletedAudioPacket || page.granulePosition < preSkip) {
        return false;
      }
      if (lastCompletedGranule >= 0n) {
        if (
          page.granulePosition < lastCompletedGranule ||
          page.granulePosition >
            lastCompletedGranule + BigInt(pageCompletedSamples)
        ) {
          return false;
        }
      }
      lastCompletedGranule = page.granulePosition;
    }
  }

  return (
    !inTagsContinuation &&
    pendingAudioLen === 0 &&
    hasCompletedAudioPacket &&
    sawEosOnBosStream
  );
}
