import type { Level } from "../content/types";

export const EXTENSION_PACK_IDS = [
  "kanjivg-n4",
  "kanjivg-n3",
  "kanjivg-joyo",
  "audio-n4-vocab",
  "audio-n3-vocab",
  "audio-n4-exams",
  "pitch-n4",
  "pitch-n3",
  "dict-javi-core",
  "tokenizer-wasm",
  "radicals-edrdg",
] as const;

export type ExtensionPackId = (typeof EXTENSION_PACK_IDS)[number];

export type ExtensionAccess = "public" | "private-signed";

export type ExtensionFormat = "json" | "json-gzip" | "tar-opus" | "wasm-bundle";

export interface ExtensionPackEntry {
  id: ExtensionPackId;
  version: string;
  level: Level | "all";
  access: ExtensionAccess;
  url: string;
  sha256: string;
  sizeBytes: number;
  uncompressedSizeBytes: number;
  format: ExtensionFormat;
  license: string;
  descriptionVi: string;
}

export interface ExtensionsIndex {
  version: string;
  updatedAt: string;
  packs: ExtensionPackEntry[];
}

export interface InstalledExtensionMeta {
  packId: ExtensionPackId;
  version: string;
  sha256: string;
  sizeBytes: number;
  installedAt: string;
  storageBackend: "dexie" | "tauri-fs";
  storageDir?: string;
  entrySha256?: Record<string, string>;
}

export interface ExtensionPackStore {
  listInstalled(): Promise<InstalledExtensionMeta[]>;
  getMeta(packId: ExtensionPackId): Promise<InstalledExtensionMeta | null>;
  getEntryBlob(packId: ExtensionPackId, entryKey: string): Promise<Blob | null>;
  getEntryJson<T>(packId: ExtensionPackId, entryKey: string): Promise<T | null>;
  installPack(
    entry: ExtensionPackEntry,
    options?: {
      signal?: AbortSignal;
      onProgress?: (loaded: number, total: number) => void;
      resolveSignedUrl?: (packId: ExtensionPackId) => Promise<string>;
    },
  ): Promise<InstalledExtensionMeta>;
  installLocalTarPack?(
    packId: ExtensionPackId,
    bytes: Uint8Array<ArrayBuffer>,
  ): Promise<InstalledExtensionMeta>;
  removePack(packId: ExtensionPackId): Promise<void>;
  estimateQuota(): Promise<{
    usageBytes: number;
    quotaBytes: number;
    persisted: boolean;
  }>;
}
