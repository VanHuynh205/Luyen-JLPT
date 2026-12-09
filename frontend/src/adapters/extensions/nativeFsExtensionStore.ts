import {
  BaseDirectory,
  mkdir,
  readFile,
  remove,
  writeFile,
} from "@tauri-apps/plugin-fs";
import type {
  ExtensionPackId,
  ExtensionPackStore,
  InstalledExtensionMeta,
} from "../../core/extensions/types";
import { isSafeEntryPath, safeJsonParse } from "../../core/extensions/validate";
import { db } from "../local-store/db";
import {
  computeEntriesSha256,
  createDexieExtensionStore,
  downloadAndUnpackExtension,
  inferExtensionMimeType,
  unpackAndValidateLocalTarPack,
} from "./dexieExtensionStore";
import { EXTENSION_META_KEY } from "./extensionTransport";

const packOpQueues = new Map<ExtensionPackId, Promise<void>>();

async function withPackLock<T>(
  packId: ExtensionPackId,
  fn: () => Promise<T>,
): Promise<T> {
  const prev = packOpQueues.get(packId) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const queued = prev.then(() => next);
  packOpQueues.set(packId, queued);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (packOpQueues.get(packId) === queued) {
      packOpQueues.delete(packId);
    }
  }
}

const ACCESS_OR_BUSY_FS_ERROR_RE =
  /\b(?:EACCES|EPERM|EBUSY|access is denied|permission denied|sharing violation|being used by another process)\b/i;
const NOT_FOUND_FS_ERROR_RE =
  /\bno such file or directory\b|\bthe system cannot find the (?:file|path) specified\b|\bentity not found\b|(?:^|:\s*)ENOENT(?:\b|$)/i;

function isNotFoundFsError(error: unknown): boolean {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof (error as { code?: unknown }).code === "string"
  ) {
    return (error as { code: string }).code === "ENOENT";
  }
  const message = error instanceof Error ? error.message : String(error ?? "");
  const osErrMatch = message.match(/\(os error (\d+)\)\s*$/i);
  if (osErrMatch) {
    return osErrMatch[1] === "2" || osErrMatch[1] === "3";
  }
  if (ACCESS_OR_BUSY_FS_ERROR_RE.test(message)) {
    return false;
  }
  return NOT_FOUND_FS_ERROR_RE.test(message);
}

function generateStagingSuffix(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function resolvePackDir(
  packId: ExtensionPackId,
  meta?: InstalledExtensionMeta | null,
): string {
  return meta?.storageDir ?? `extensions/${packId}`;
}

function parentDirOf(relativePath: string): string {
  const idx = relativePath.lastIndexOf("/");
  return idx > 0 ? relativePath.slice(0, idx) : relativePath;
}

export function createNativeFsExtensionStore(): ExtensionPackStore {
  const dexie = createDexieExtensionStore();

  async function commitTarToNativeFs(params: {
    packId: ExtensionPackId;
    version: string;
    sha256: string;
    sizeBytes: number;
    unpacked: ReadonlyMap<string, Uint8Array<ArrayBuffer>>;
    entrySha256: Record<string, string>;
  }): Promise<InstalledExtensionMeta> {
    const prevMeta = await dexie.getMeta(params.packId);
    const prevDir =
      prevMeta?.storageBackend === "tauri-fs"
        ? resolvePackDir(params.packId, prevMeta)
        : null;

    const stagingDir = `extensions/${params.packId}/${params.version}-${generateStagingSuffix()}`;

    try {
      await mkdir(stagingDir, {
        baseDir: BaseDirectory.AppData,
        recursive: true,
      });

      for (const [entryKey, bytes] of params.unpacked.entries()) {
        if (!isSafeEntryPath(entryKey)) {
          throw new Error(`Unsafe extension entry key: ${entryKey}`);
        }
        const target = `${stagingDir}/${entryKey}`;
        const dir = parentDirOf(target);
        await mkdir(dir, {
          baseDir: BaseDirectory.AppData,
          recursive: true,
        });
        await writeFile(target, bytes, { baseDir: BaseDirectory.AppData });
      }
    } catch (err) {
      await remove(stagingDir, {
        baseDir: BaseDirectory.AppData,
        recursive: true,
      }).catch(() => {});
      throw err;
    }

    const meta: InstalledExtensionMeta = {
      packId: params.packId,
      version: params.version,
      sha256: params.sha256.toLowerCase(),
      sizeBytes: params.sizeBytes,
      installedAt: new Date().toISOString(),
      storageBackend: "tauri-fs",
      storageDir: stagingDir,
      entrySha256: params.entrySha256,
    };

    try {
      await db.transaction("rw", db.extensionPacks, async () => {
        await db.extensionPacks.where("packId").equals(params.packId).delete();
        await db.extensionPacks.put({
          packId: params.packId,
          entryKey: EXTENSION_META_KEY,
          meta,
        });
      });
    } catch (err) {
      await remove(stagingDir, {
        baseDir: BaseDirectory.AppData,
        recursive: true,
      }).catch(() => {});
      throw err;
    }

    if (
      prevDir &&
      prevDir !== stagingDir &&
      !stagingDir.startsWith(`${prevDir}/`)
    ) {
      await remove(prevDir, {
        baseDir: BaseDirectory.AppData,
        recursive: true,
      }).catch(() => {});
    }

    return meta;
  }

  return {
    listInstalled() {
      return dexie.listInstalled();
    },

    getMeta(packId) {
      return dexie.getMeta(packId);
    },

    async getEntryBlob(packId, entryKey) {
      if (entryKey === EXTENSION_META_KEY || !isSafeEntryPath(entryKey)) {
        return null;
      }
      const meta = await dexie.getMeta(packId);
      if (!meta) return null;
      if (meta.storageBackend !== "tauri-fs") {
        return dexie.getEntryBlob(packId, entryKey);
      }
      try {
        const bytes = await readFile(
          `${resolvePackDir(packId, meta)}/${entryKey}`,
          {
            baseDir: BaseDirectory.AppData,
          },
        );
        return new Blob([bytes], { type: inferExtensionMimeType(entryKey) });
      } catch {
        return null;
      }
    },

    async getEntryJson<T>(packId: ExtensionPackId, entryKey: string) {
      const blob = await this.getEntryBlob(packId, entryKey);
      if (!blob) return null;
      const text = await blob.text();
      return safeJsonParse(text) as T;
    },

    async installPack(entry, options) {
      return withPackLock(entry.id, async () => {
        // Keep small JSON extension packs in Dexie; store large tar-opus and wasm-bundle packs on native FS.
        if (entry.format !== "tar-opus" && entry.format !== "wasm-bundle") {
          return dexie.installPack(entry, options);
        }

        const unpacked = await downloadAndUnpackExtension(entry, options);
        const entrySha256 = await computeEntriesSha256(unpacked);
        return commitTarToNativeFs({
          packId: entry.id,
          version: entry.version,
          sha256: entry.sha256,
          sizeBytes: entry.sizeBytes,
          unpacked,
          entrySha256,
        });
      });
    },

    async installLocalTarPack(packId, bytes) {
      return withPackLock(packId, async () => {
        const validated = await unpackAndValidateLocalTarPack(packId, bytes);
        return commitTarToNativeFs({
          packId,
          version: validated.version,
          sha256: validated.archiveSha256,
          sizeBytes: bytes.byteLength,
          unpacked: validated.unpacked,
          entrySha256: validated.entrySha256,
        });
      });
    },

    async removePack(packId) {
      return withPackLock(packId, async () => {
        const meta = await dexie.getMeta(packId);
        const targetDir = resolvePackDir(packId, meta);
        try {
          await remove(targetDir, {
            baseDir: BaseDirectory.AppData,
            recursive: true,
          });
        } catch (err) {
          if (!isNotFoundFsError(err)) {
            throw err;
          }
        }
        await dexie.removePack(packId);
        if (targetDir !== `extensions/${packId}`) {
          await remove(`extensions/${packId}`, {
            baseDir: BaseDirectory.AppData,
            recursive: true,
          }).catch(() => {});
        }
      });
    },

    estimateQuota() {
      return dexie.estimateQuota();
    },
  };
}
