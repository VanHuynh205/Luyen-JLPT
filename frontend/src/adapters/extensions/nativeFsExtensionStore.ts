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
} from "./dexieExtensionStore";
import { EXTENSION_META_KEY } from "./extensionTransport";

let stagingSeq = 0;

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
      // Keep small JSON extension packs in Dexie; store large tar-opus packs on native FS.
      if (entry.format !== "tar-opus") {
        return dexie.installPack(entry, options);
      }

      const prevMeta = await dexie.getMeta(entry.id);
      const prevDir =
        prevMeta?.storageBackend === "tauri-fs"
          ? resolvePackDir(entry.id, prevMeta)
          : null;

      const unpacked = await downloadAndUnpackExtension(entry, options);
      const entrySha256 = await computeEntriesSha256(unpacked);

      let stagingDir = `extensions/${entry.id}/${entry.version}-${Date.now()}`;
      if (stagingDir === prevDir) {
        stagingDir = `${stagingDir}-${++stagingSeq}`;
      }

      try {
        await mkdir(stagingDir, {
          baseDir: BaseDirectory.AppData,
          recursive: true,
        });

        for (const [entryKey, bytes] of unpacked.entries()) {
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
        packId: entry.id,
        version: entry.version,
        sha256: entry.sha256.toLowerCase(),
        sizeBytes: entry.sizeBytes,
        installedAt: new Date().toISOString(),
        storageBackend: "tauri-fs",
        storageDir: stagingDir,
        entrySha256,
      };

      await db.transaction("rw", db.extensionPacks, async () => {
        await db.extensionPacks.where("packId").equals(entry.id).delete();
        await db.extensionPacks.put({
          packId: entry.id,
          entryKey: EXTENSION_META_KEY,
          meta,
        });
      });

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
    },

    async removePack(packId) {
      const meta = await dexie.getMeta(packId);
      const targetDir = resolvePackDir(packId, meta);
      await remove(targetDir, {
        baseDir: BaseDirectory.AppData,
        recursive: true,
      }).catch(() => {});
      if (targetDir !== `extensions/${packId}`) {
        await remove(`extensions/${packId}`, {
          baseDir: BaseDirectory.AppData,
          recursive: true,
        }).catch(() => {});
      }
      await dexie.removePack(packId);
    },

    estimateQuota() {
      return dexie.estimateQuota();
    },
  };
}
