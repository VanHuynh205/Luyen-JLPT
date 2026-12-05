import type {
  ExtensionPackEntry,
  ExtensionPackId,
  ExtensionPackStore,
  InstalledExtensionMeta,
} from "../../core/extensions/types";
import { isSafeEntryPath, safeJsonParse } from "../../core/extensions/validate";
import { type ExtensionPackRow, db } from "../local-store/db";
import {
  EXTENSION_META_KEY,
  downloadAndVerifyPack,
  gunzipWithLimit,
  unpackTarEntries,
} from "./extensionTransport";

const textDecoder = new TextDecoder();

export function inferExtensionMimeType(entryKey: string): string {
  const lower = entryKey.toLowerCase();
  if (lower.endsWith(".opus") || lower.endsWith(".ogg")) {
    return "audio/ogg; codecs=opus";
  }
  if (lower.endsWith(".webm")) return "audio/webm";
  if (lower.endsWith(".json")) return "application/json";
  return "application/octet-stream";
}

export function isLocalhostRuntime(): boolean {
  if (typeof window === "undefined") return false;
  const host = window.location?.hostname;
  return host === "localhost" || host === "127.0.0.1";
}

export async function downloadAndUnpackExtension(
  entry: ExtensionPackEntry,
  options?: {
    signal?: AbortSignal;
    onProgress?: (loaded: number, total: number) => void;
    resolveSignedUrl?: (packId: ExtensionPackId) => Promise<string>;
  },
): Promise<Map<string, Uint8Array<ArrayBuffer>>> {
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
    },
  );

  if (entry.format === "tar-opus") {
    return unpackTarEntries(rawBytes, entry.uncompressedSizeBytes);
  }

  const jsonBytes =
    entry.format === "json-gzip"
      ? await gunzipWithLimit(rawBytes, entry.uncompressedSizeBytes)
      : rawBytes;
  // Validate JSON structure and depth before persisting
  safeJsonParse(textDecoder.decode(jsonBytes));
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
