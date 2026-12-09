import { isVersion } from "../../core/content/validate";
import { validateDictPack } from "../../core/dictionary/validate";
import type {
  ExtensionPackEntry,
  ExtensionPackId,
  ExtensionPackStore,
  InstalledExtensionMeta,
} from "../../core/extensions/types";
import {
  MAX_EXTENSION_BYTES,
  isAudioPackId,
  isSafeEntryPath,
  isValidOggOpusPayload,
  opusPacketSampleCount,
  safeJsonParse,
} from "../../core/extensions/validate";
export { isValidOggOpusPayload, opusPacketSampleCount };
import { type ExtensionPackRow, db } from "../local-store/db";
import {
  EXTENSION_META_KEY,
  downloadAndVerifyPack,
  gunzipWithLimit,
  unpackTarEntries,
} from "./extensionTransport";

const textDecoder = new TextDecoder();
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;
const SHA256_LOWER_HEX_RE = /^[a-f0-9]{64}$/;
const EXAM_FULL_OPUS_RE = /^[a-z0-9][a-z0-9._-]{0,80}\/full\.opus$/;
const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d] as const;
const MAX_WASM_DICT_BYTES = 12 * 1024 * 1024;
const FORBIDDEN_TOKENIZER_MANIFEST_RE = /embedded:\/\/|ipadic/i;
const ALLOWED_WASM_BUNDLE_FILES = new Set([
  "manifest.json",
  "lindera.wasm",
  "dict.bin",
  "compounds.json",
  "NOTICE-TOKENIZER-LINDERA.txt",
]);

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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export interface ValidatedLocalTarPack {
  version: string;
  archiveSha256: string;
  entrySha256: Record<string, string>;
  unpacked: Map<string, Uint8Array<ArrayBuffer>>;
}

export async function unpackAndValidateLocalTarPack(
  packId: ExtensionPackId,
  bytes: Uint8Array<ArrayBuffer>,
  maxTotalBytes = MAX_EXTENSION_BYTES,
): Promise<ValidatedLocalTarPack> {
  if (bytes.byteLength <= 0 || bytes.byteLength > MAX_EXTENSION_BYTES) {
    throw new Error(`Invalid local tar pack size: ${bytes.byteLength} bytes`);
  }

  const unpacked = unpackTarEntries(bytes, maxTotalBytes);
  const manifestBytes = unpacked.get("manifest.json");
  if (!manifestBytes) {
    throw new Error("Local tar pack is missing manifest.json");
  }
  const manifest = safeJsonParse<unknown>(textDecoder.decode(manifestBytes));
  if (!isPlainObject(manifest)) {
    throw new Error("Local tar pack manifest.json must be an object");
  }
  if (manifest.packId !== packId) {
    throw new Error(
      `Local tar packId mismatch: expected "${packId}", got "${String(manifest.packId)}"`,
    );
  }
  if (!isVersion(manifest.version)) {
    throw new Error("Local tar pack manifest has invalid semver version");
  }
  if (manifest.codec !== "opus") {
    throw new Error(
      `Local tar pack manifest must declare codec "opus" (got "${String(manifest.codec)}")`,
    );
  }
  if (!isPlainObject(manifest.tracks)) {
    throw new Error("Local tar pack manifest.tracks must be a plain object");
  }
  const trackEntries = Object.entries(manifest.tracks);
  if (trackEntries.length === 0) {
    throw new Error("Local tar pack manifest.tracks must be non-empty");
  }

  const [archiveDigest, entrySha256] = await Promise.all([
    crypto.subtle.digest("SHA-256", bytes),
    computeEntriesSha256(unpacked),
  ]);
  const archiveSha256 = Array.from(new Uint8Array(archiveDigest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");

  const declaredTrackPaths = new Set<string>();
  for (const [trackKey, trackVal] of trackEntries) {
    if (!isPlainObject(trackVal)) {
      throw new Error(`Invalid track entry "${trackKey}" in manifest.json`);
    }
    const trackPath = trackVal.path;
    if (typeof trackPath !== "string" || !isSafeEntryPath(trackPath)) {
      throw new Error(`Invalid track path for "${trackKey}" in manifest.json`);
    }
    if (trackPath !== trackKey) {
      throw new Error(
        `Manifest track key "${trackKey}" must match path "${trackPath}"`,
      );
    }
    if (
      !trackPath.endsWith(".opus") ||
      trackPath === "manifest.json" ||
      trackPath === "CREDITS-AUDIO.json"
    ) {
      throw new Error(
        `Manifest track "${trackPath}" must be a lowercase .opus audio file`,
      );
    }
    if (packId === "audio-n4-exams" && !EXAM_FULL_OPUS_RE.test(trackPath)) {
      throw new Error(
        `Exam audio track "${trackPath}" must match "<examId>/full.opus"`,
      );
    }
    const trackBytes = unpacked.get(trackPath);
    if (!trackBytes || trackBytes.byteLength === 0) {
      throw new Error(
        `Missing or empty audio entry "${trackPath}" declared in manifest.json`,
      );
    }
    if (!isValidOggOpusPayload(trackBytes)) {
      throw new Error(
        `Invalid Ogg/Opus header for track "${trackPath}" in local tar pack`,
      );
    }
    const declaredSha = trackVal.sha256;
    if (typeof declaredSha !== "string" || !SHA256_HEX_RE.test(declaredSha)) {
      throw new Error(
        `Invalid sha256 for track "${trackPath}" in manifest.json`,
      );
    }
    if (entrySha256[trackPath] !== declaredSha.toLowerCase()) {
      throw new Error(
        `SHA-256 mismatch for track "${trackPath}" in local tar pack`,
      );
    }
    declaredTrackPaths.add(trackPath);
  }

  for (const entryKey of unpacked.keys()) {
    if (
      entryKey !== "manifest.json" &&
      entryKey !== "CREDITS-AUDIO.json" &&
      !declaredTrackPaths.has(entryKey)
    ) {
      throw new Error(
        `Unexpected undeclared file "${entryKey}" in local tar pack`,
      );
    }
  }

  const creditsBytes = unpacked.get("CREDITS-AUDIO.json");
  if (creditsBytes) {
    const creditsRaw = safeJsonParse<unknown>(textDecoder.decode(creditsBytes));
    if (!isPlainObject(creditsRaw)) {
      throw new Error("CREDITS-AUDIO.json must be a plain object");
    }
    if (creditsRaw.packId !== packId) {
      throw new Error(
        `CREDITS-AUDIO.json packId mismatch: expected "${packId}", got "${String(creditsRaw.packId)}"`,
      );
    }
    const creditItems = Array.isArray(creditsRaw.entries)
      ? creditsRaw.entries
      : Array.isArray(creditsRaw.clips)
        ? creditsRaw.clips
        : null;
    if (!creditItems || creditItems.length === 0) {
      throw new Error(
        "CREDITS-AUDIO.json must contain a non-empty entries/clips array",
      );
    }
    const creditedKeys = new Set<string>();
    for (let i = 0; i < creditItems.length; i++) {
      const item = creditItems[i];
      if (!isPlainObject(item) || typeof item.entryKey !== "string") {
        throw new Error(`Invalid CREDITS-AUDIO.json entry at index ${i}`);
      }
      if (!declaredTrackPaths.has(item.entryKey)) {
        throw new Error(
          `CREDITS-AUDIO.json entryKey "${item.entryKey}" does not match a declared .opus track`,
        );
      }
      if (creditedKeys.has(item.entryKey)) {
        throw new Error(
          `Duplicate CREDITS-AUDIO.json entryKey "${item.entryKey}"`,
        );
      }
      if (
        typeof item.sha256 !== "string" ||
        !SHA256_HEX_RE.test(item.sha256) ||
        item.sha256.toLowerCase() !== entrySha256[item.entryKey]
      ) {
        throw new Error(
          `CREDITS-AUDIO.json sha256 mismatch for "${item.entryKey}"`,
        );
      }
      creditedKeys.add(item.entryKey);
    }
    if (creditedKeys.size !== declaredTrackPaths.size) {
      throw new Error(
        `CREDITS-AUDIO.json must cover all ${declaredTrackPaths.size} declared .opus tracks (found ${creditedKeys.size})`,
      );
    }
  }

  return {
    version: manifest.version,
    archiveSha256,
    entrySha256,
    unpacked,
  };
}

function containsForbiddenTokenizerTerm(root: unknown): boolean {
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    if (typeof current === "string") {
      if (FORBIDDEN_TOKENIZER_MANIFEST_RE.test(current)) return true;
      continue;
    }
    if (Array.isArray(current)) {
      for (const item of current) stack.push(item);
      continue;
    }
    if (isPlainObject(current)) {
      for (const [key, value] of Object.entries(current)) {
        if (FORBIDDEN_TOKENIZER_MANIFEST_RE.test(key)) return true;
        stack.push(value);
      }
    }
  }
  return false;
}

export async function unpackAndValidateWasmBundlePack(
  bytes: Uint8Array<ArrayBuffer>,
  maxTotalBytes = MAX_EXTENSION_BYTES,
): Promise<ValidatedLocalTarPack> {
  if (bytes.byteLength <= 0 || bytes.byteLength > MAX_EXTENSION_BYTES) {
    throw new Error(`Invalid wasm-bundle pack size: ${bytes.byteLength} bytes`);
  }

  const unpacked = unpackTarEntries(bytes, maxTotalBytes);
  for (const entryKey of unpacked.keys()) {
    if (!ALLOWED_WASM_BUNDLE_FILES.has(entryKey)) {
      throw new Error(
        `Unexpected undeclared file "${entryKey}" in wasm-bundle pack`,
      );
    }
  }

  const manifestBytes = unpacked.get("manifest.json");
  if (!manifestBytes) {
    throw new Error("Wasm-bundle pack is missing manifest.json");
  }
  const manifest = safeJsonParse<unknown>(textDecoder.decode(manifestBytes));
  if (!isPlainObject(manifest)) {
    throw new Error("Wasm-bundle pack manifest.json must be an object");
  }
  if (manifest.schemaVersion !== 1) {
    throw new Error(
      `Wasm-bundle pack manifest must declare schemaVersion 1 (got "${String(manifest.schemaVersion)}")`,
    );
  }
  if (manifest.packId !== "tokenizer-wasm") {
    throw new Error(
      `Wasm-bundle packId mismatch: expected "tokenizer-wasm", got "${String(manifest.packId)}"`,
    );
  }
  if (!isVersion(manifest.version)) {
    throw new Error("Wasm-bundle pack manifest has invalid semver version");
  }
  if (manifest.format !== "wasm-bundle") {
    throw new Error(
      `Wasm-bundle pack manifest must declare format "wasm-bundle" (got "${String(manifest.format)}")`,
    );
  }
  if (manifest.license !== "BSD-3-Clause") {
    throw new Error(
      `Wasm-bundle pack manifest must declare license "BSD-3-Clause" (got "${String(manifest.license)}")`,
    );
  }
  if (manifest.engine !== "lindera-wasm") {
    throw new Error(
      `Wasm-bundle pack manifest must declare engine "lindera-wasm" (got "${String(manifest.engine)}")`,
    );
  }
  if (manifest.engineLicense !== "MIT") {
    throw new Error(
      `Wasm-bundle pack manifest must declare engineLicense "MIT" (got "${String(manifest.engineLicense)}")`,
    );
  }
  if (
    typeof manifest.dictionaryName !== "string" ||
    manifest.dictionaryName.trim().length === 0
  ) {
    throw new Error(
      "Wasm-bundle pack manifest must declare a non-empty dictionaryName",
    );
  }
  if (
    typeof manifest.noticeText !== "string" ||
    manifest.noticeText.trim().length === 0
  ) {
    throw new Error(
      "Wasm-bundle pack manifest must declare a non-empty noticeText",
    );
  }
  if (
    typeof manifest.sourcePinnedSha256 !== "string" ||
    !SHA256_LOWER_HEX_RE.test(manifest.sourcePinnedSha256)
  ) {
    throw new Error(
      "Wasm-bundle pack manifest must declare a valid lowercase 64-char hex sourcePinnedSha256",
    );
  }
  if (containsForbiddenTokenizerTerm(manifest)) {
    throw new Error(
      "Wasm-bundle pack manifest must not reference embedded:// or IPADIC",
    );
  }

  const wasmBytes = unpacked.get("lindera.wasm");
  if (!wasmBytes || !matchesMagic(wasmBytes, 0, WASM_MAGIC)) {
    throw new Error(
      "Missing or invalid lindera.wasm magic header in wasm-bundle pack",
    );
  }

  const dictBytes = unpacked.get("dict.bin");
  if (
    !dictBytes ||
    dictBytes.byteLength === 0 ||
    dictBytes.byteLength > MAX_WASM_DICT_BYTES
  ) {
    throw new Error(
      `Invalid dict.bin size in wasm-bundle pack (must be 1..${MAX_WASM_DICT_BYTES} bytes)`,
    );
  }

  const compoundsBytes = unpacked.get("compounds.json");
  if (compoundsBytes) {
    const parsedCompounds = safeJsonParse<unknown>(
      textDecoder.decode(compoundsBytes),
    );
    if (!Array.isArray(parsedCompounds)) {
      throw new Error(
        "compounds.json in wasm-bundle pack must be a JSON array",
      );
    }
  }

  if (!isPlainObject(manifest.entrySha256)) {
    throw new Error(
      "Wasm-bundle pack manifest.entrySha256 must be a plain object",
    );
  }

  const [archiveDigest, entrySha256] = await Promise.all([
    crypto.subtle.digest("SHA-256", bytes),
    computeEntriesSha256(unpacked),
  ]);
  const archiveSha256 = Array.from(new Uint8Array(archiveDigest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");

  const requiredShaKeys = ["lindera.wasm", "dict.bin"];
  if (compoundsBytes) {
    requiredShaKeys.push("compounds.json");
  }
  const requiredShaSet = new Set(requiredShaKeys);

  for (const key of requiredShaKeys) {
    const declared = manifest.entrySha256[key];
    if (typeof declared !== "string" || !SHA256_HEX_RE.test(declared)) {
      throw new Error(
        `Missing or invalid manifest.entrySha256 for "${key}" in wasm-bundle pack`,
      );
    }
    if (entrySha256[key] !== declared.toLowerCase()) {
      throw new Error(`SHA-256 mismatch for "${key}" in wasm-bundle pack`);
    }
  }

  for (const key of Object.keys(manifest.entrySha256)) {
    if (requiredShaSet.has(key)) continue;
    throw new Error(
      `Unexpected manifest.entrySha256 key "${key}" in wasm-bundle pack`,
    );
  }

  return {
    version: manifest.version,
    archiveSha256,
    entrySha256,
    unpacked,
  };
}

export function inferExtensionMimeType(entryKey: string): string {
  const lower = entryKey.toLowerCase();
  if (lower.endsWith(".opus") || lower.endsWith(".ogg")) {
    return "audio/ogg; codecs=opus";
  }
  if (lower.endsWith(".webm")) return "audio/webm";
  if (lower.endsWith(".wasm")) return "application/wasm";
  if (lower.endsWith(".json")) return "application/json";
  return "application/octet-stream";
}

export function isLocalhostRuntime(): boolean {
  if (typeof window === "undefined") return false;
  const host = window.location?.hostname;
  return host === "localhost" || host === "127.0.0.1";
}

function isLoopbackUrl(url: string): boolean {
  try {
    const base =
      typeof globalThis.location?.href === "string"
        ? globalThis.location.href
        : undefined;
    const host = new URL(url, base).hostname;
    return (
      host === "127.0.0.1" ||
      host === "localhost" ||
      host === "::1" ||
      host === "[::1]"
    );
  } catch {
    return false;
  }
}

function isLoopbackHttpUrl(url: string): boolean {
  try {
    const base =
      typeof globalThis.location?.href === "string"
        ? globalThis.location.href
        : undefined;
    const parsed = new URL(url, base);
    if (parsed.protocol !== "http:") return false;
    const host = parsed.hostname;
    return (
      host === "127.0.0.1" ||
      host === "localhost" ||
      host === "::1" ||
      host === "[::1]"
    );
  } catch {
    return false;
  }
}

export async function downloadAndUnpackExtension(
  entry: ExtensionPackEntry,
  options?: {
    signal?: AbortSignal;
    onProgress?: (loaded: number, total: number) => void;
    resolveSignedUrl?: (packId: ExtensionPackId) => Promise<string>;
  },
): Promise<Map<string, Uint8Array<ArrayBuffer>>> {
  if (entry.format === "wasm-bundle" && entry.id !== "tokenizer-wasm") {
    throw new Error(
      `Invalid wasm-bundle pack id "${entry.id}": only "tokenizer-wasm" is allowed`,
    );
  }
  if (isAudioPackId(entry.id) && entry.format !== "tar-opus") {
    throw new Error(
      `Invalid audio pack format for "${entry.id}": expected tar-opus`,
    );
  }
  if (entry.id === "dict-javi-core" && entry.format === "tar-opus") {
    throw new Error(
      "Invalid dictionary pack format: expected json or json-gzip",
    );
  }
  if (
    entry.id === "audio-n4-exams" &&
    !(
      entry.access === "public" &&
      isLocalhostRuntime() &&
      isLoopbackHttpUrl(entry.url)
    )
  ) {
    throw new Error(
      'Exam audio pack "audio-n4-exams" can only be installed from local files or a localhost HTTP dev server',
    );
  }

  const downloadUrl =
    entry.access === "private-signed"
      ? options?.resolveSignedUrl
        ? await options.resolveSignedUrl(entry.id)
        : (() => {
            throw new Error(
              "Signed URL resolver required for private extension pack",
            );
          })()
      : entry.url;

  const rawBytes = await downloadAndVerifyPack(
    downloadUrl,
    entry.sha256,
    entry.sizeBytes,
    {
      signal: options?.signal,
      onProgress: options?.onProgress,
      allowLocalhost: isLocalhostRuntime(),
      rejectRedirects:
        entry.id === "audio-n4-exams" || isLoopbackUrl(downloadUrl),
    },
  );

  if (entry.format === "tar-opus") {
    const validated = await unpackAndValidateLocalTarPack(
      entry.id,
      rawBytes,
      entry.uncompressedSizeBytes,
    );
    if (validated.version !== entry.version) {
      throw new Error(
        `Audio tar pack version mismatch: catalog "${entry.version}", manifest "${validated.version}"`,
      );
    }
    return validated.unpacked;
  }

  if (entry.format === "wasm-bundle") {
    const validated = await unpackAndValidateWasmBundlePack(
      rawBytes,
      entry.uncompressedSizeBytes,
    );
    if (validated.version !== entry.version) {
      throw new Error(
        `Wasm-bundle pack version mismatch: catalog "${entry.version}", manifest "${validated.version}"`,
      );
    }
    return validated.unpacked;
  }

  const jsonBytes =
    entry.format === "json-gzip"
      ? await gunzipWithLimit(rawBytes, entry.uncompressedSizeBytes)
      : rawBytes;
  // Validate JSON structure, depth, and dictionary pack schema before persisting
  const parsed = safeJsonParse(textDecoder.decode(jsonBytes));
  if (entry.id === "dict-javi-core") {
    const checked = validateDictPack(parsed);
    if (!checked.ok) {
      throw new Error(
        `Invalid dictionary pack (${checked.error.code}): ${checked.error.detail}`,
      );
    }
  }
  return new Map<string, Uint8Array<ArrayBuffer>>([["pack.json", jsonBytes]]);
}

export async function computeEntriesSha256(
  unpacked: ReadonlyMap<string, Uint8Array<ArrayBuffer>>,
): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const [entryKey, bytes] of unpacked.entries()) {
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    result[entryKey] = Array.from(new Uint8Array(digest), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
  }
  return result;
}

export function createDexieExtensionStore(): ExtensionPackStore {
  return {
    async listInstalled() {
      const rows = await db.extensionPacks
        .where("entryKey")
        .equals(EXTENSION_META_KEY)
        .toArray();
      return rows.flatMap((row) => ("meta" in row ? [row.meta] : []));
    },

    async getMeta(packId) {
      const row = await db.extensionPacks.get([packId, EXTENSION_META_KEY]);
      return row && "meta" in row ? row.meta : null;
    },

    async getEntryBlob(packId, entryKey) {
      if (entryKey === EXTENSION_META_KEY || !isSafeEntryPath(entryKey)) {
        return null;
      }
      const row = await db.extensionPacks.get([packId, entryKey]);
      return row && "blob" in row ? row.blob : null;
    },

    async getEntryJson<T>(packId: ExtensionPackId, entryKey: string) {
      const blob = await this.getEntryBlob(packId, entryKey);
      if (!blob) return null;
      const text = await blob.text();
      return safeJsonParse(text) as T;
    },

    async installPack(entry, options) {
      if (typeof navigator !== "undefined" && navigator.storage?.persist) {
        await navigator.storage.persist().catch(() => false);
      }

      const unpacked = await downloadAndUnpackExtension(entry, options);
      const entrySha256 = await computeEntriesSha256(unpacked);
      const meta: InstalledExtensionMeta = {
        packId: entry.id,
        version: entry.version,
        sha256: entry.sha256.toLowerCase(),
        sizeBytes: entry.sizeBytes,
        installedAt: new Date().toISOString(),
        storageBackend: "dexie",
        entrySha256,
      };

      const rows: ExtensionPackRow[] = [
        { packId: entry.id, entryKey: EXTENSION_META_KEY, meta },
      ];
      for (const [entryKey, bytes] of unpacked.entries()) {
        rows.push({
          packId: entry.id,
          entryKey,
          blob: new Blob([bytes], { type: inferExtensionMimeType(entryKey) }),
        });
      }

      await db.transaction("rw", db.extensionPacks, async () => {
        await db.extensionPacks.where("packId").equals(entry.id).delete();
        await db.extensionPacks.bulkPut(rows);
      });

      return meta;
    },

    async installLocalTarPack(packId, bytes) {
      const validated = await unpackAndValidateLocalTarPack(packId, bytes);
      if (typeof navigator !== "undefined" && navigator.storage?.persist) {
        await navigator.storage.persist().catch(() => false);
      }

      const meta: InstalledExtensionMeta = {
        packId,
        version: validated.version,
        sha256: validated.archiveSha256,
        sizeBytes: bytes.byteLength,
        installedAt: new Date().toISOString(),
        storageBackend: "dexie",
        entrySha256: validated.entrySha256,
      };

      const rows: ExtensionPackRow[] = [
        { packId, entryKey: EXTENSION_META_KEY, meta },
      ];
      for (const [entryKey, entryBytes] of validated.unpacked.entries()) {
        rows.push({
          packId,
          entryKey,
          blob: new Blob([entryBytes], {
            type: inferExtensionMimeType(entryKey),
          }),
        });
      }

      await db.transaction("rw", db.extensionPacks, async () => {
        await db.extensionPacks.where("packId").equals(packId).delete();
        await db.extensionPacks.bulkPut(rows);
      });

      return meta;
    },

    async removePack(packId) {
      await db.extensionPacks.where("packId").equals(packId).delete();
    },

    async estimateQuota() {
      const storage =
        typeof navigator !== "undefined" ? navigator.storage : undefined;
      let persisted = false;
      if (storage?.persist) {
        persisted = await storage.persist().catch(() => false);
      } else if (storage?.persisted) {
        persisted = await storage.persisted().catch(() => false);
      }
      const estimate = storage?.estimate
        ? await storage.estimate().catch(() => ({ usage: 0, quota: 0 }))
        : { usage: 0, quota: 0 };
      return {
        usageBytes: estimate.usage ?? 0,
        quotaBytes: estimate.quota ?? 0,
        persisted,
      };
    },
  };
}
