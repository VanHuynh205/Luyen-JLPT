import "fake-indexeddb/auto";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionPackEntry } from "../../core/extensions/types";
import { db } from "../local-store/db";

const virtualFiles = new Map<string, Uint8Array>();
let failOnWritePath: ((path: string) => boolean) | null = null;
let onWriteHook: ((path: string) => Promise<void>) | null = null;
let onRemoveHook: ((path: string) => Promise<void>) | null = null;

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { AppData: "AppData" },
  mkdir: vi.fn(async () => {}),
  writeFile: vi.fn(async (path: string, data: Uint8Array) => {
    if (onWriteHook) {
      await onWriteHook(path);
    }
    if (failOnWritePath?.(path)) {
      throw new Error("ENOSPC: disk full");
    }
    virtualFiles.set(path, new Uint8Array(data));
  }),
  readFile: vi.fn(async (path: string) => {
    const found = virtualFiles.get(path);
    if (!found) throw new Error(`ENOENT: ${path}`);
    return new Uint8Array(found);
  }),
  remove: vi.fn(async (path: string) => {
    if (onRemoveHook) {
      await onRemoveHook(path);
    }
    const prefix = path.endsWith("/") ? path : `${path}/`;
    for (const key of [...virtualFiles.keys()]) {
      if (key === path || key.startsWith(prefix)) {
        virtualFiles.delete(key);
      }
    }
  }),
}));

import { createNativeFsExtensionStore } from "./nativeFsExtensionStore";

function buildTarArchive(
  files: Record<string, Uint8Array>,
): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder();
  const blocks: Uint8Array[] = [];

  for (const [name, content] of Object.entries(files)) {
    const header = new Uint8Array(512);
    header.set(encoder.encode(name), 0);
    header.set(encoder.encode("0000644\0"), 100);
    header.set(encoder.encode("0000000\0"), 108);
    header.set(encoder.encode("0000000\0"), 116);
    header.set(
      encoder.encode(`${content.byteLength.toString(8).padStart(11, "0")}\0`),
      124,
    );
    header.set(encoder.encode("00000000000\0"), 136);
    header.fill(32, 148, 156);
    header[156] = 48;
    header.set(encoder.encode("ustar\0"), 257);
    header.set(encoder.encode("00"), 263);

    let checksum = 0;
    for (let i = 0; i < 512; i++) checksum += header[i];
    header.set(
      encoder.encode(`${checksum.toString(8).padStart(6, "0")}\0 `),
      148,
    );

    blocks.push(header);
    const paddedSize = Math.ceil(content.byteLength / 512) * 512;
    const dataBlock = new Uint8Array(paddedSize);
    dataBlock.set(content, 0);
    blocks.push(dataBlock);
  }

  blocks.push(new Uint8Array(1024));
  const total = blocks.reduce((acc, b) => acc + b.byteLength, 0);
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const block of blocks) {
    out.set(block, offset);
    offset += block.byteLength;
  }
  return out;
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function oggCrc32(page: Uint8Array): number {
  let crc = 0;
  for (let i = 0; i < page.byteLength; i++) {
    const byte = i >= 22 && i <= 25 ? 0 : (page[i] ?? 0);
    crc ^= (byte << 24) >>> 0;
    for (let b = 0; b < 8; b++) {
      crc =
        (crc & 0x8000_0000) !== 0
          ? ((crc << 1) ^ 0x04c1_1db7) >>> 0
          : (crc << 1) >>> 0;
    }
  }
  return crc >>> 0;
}

function makeOggPage(
  headerType: number,
  serial: number,
  seq: number,
  packet: Uint8Array,
  granulePos = 0,
): Uint8Array {
  const page = new Uint8Array(27 + 1 + packet.byteLength);
  page.set([0x4f, 0x67, 0x67, 0x53, 0x00, headerType], 0);
  page[6] = granulePos & 0xff;
  page[7] = (granulePos >>> 8) & 0xff;
  page[14] = serial & 0xff;
  page[18] = seq & 0xff;
  page[26] = 1;
  page[27] = packet.byteLength;
  page.set(packet, 28);
  const crc = oggCrc32(page);
  page[22] = crc & 0xff;
  page[23] = (crc >>> 8) & 0xff;
  page[24] = (crc >>> 16) & 0xff;
  page[25] = (crc >>> 24) & 0xff;
  return page;
}

function makeValidOggOpus(seed = 1): Uint8Array {
  const opusHead = new Uint8Array(19);
  opusHead.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64, 0x01, 0x01], 0);
  opusHead.set([0x80, 0xbb, 0x00, 0x00], 12);
  const opusTags = new Uint8Array(16);
  opusTags.set([0x4f, 0x70, 0x75, 0x73, 0x54, 0x61, 0x67, 0x73], 0);
  const p1 = makeOggPage(0x02, seed, 0, opusHead, 0);
  const p2 = makeOggPage(0x00, seed, 1, opusTags, 0);
  const p3 = makeOggPage(
    0x04,
    seed,
    2,
    new Uint8Array([0xf8, 0xff, 0xfe]),
    960,
  );
  const out = new Uint8Array(p1.byteLength + p2.byteLength + p3.byteLength);
  out.set(p1, 0);
  out.set(p2, p1.byteLength);
  out.set(p3, p1.byteLength + p2.byteLength);
  return out;
}

function makeTarEntry(
  version: string,
  tar: Uint8Array<ArrayBuffer>,
): ExtensionPackEntry {
  return {
    id: "audio-n4-vocab",
    version,
    level: "n4",
    access: "public",
    url: `https://cdn.luyenjlpt.vn/extensions/audio-n4-vocab-${version}.tar`,
    sha256: sha256Hex(tar),
    sizeBytes: tar.byteLength,
    uncompressedSizeBytes: tar.byteLength,
    format: "tar-opus",
    license: "CC-BY-4.0",
    descriptionVi: "Âm thanh từ vựng JLPT N4 nén Opus",
  };
}

beforeEach(async () => {
  virtualFiles.clear();
  failOnWritePath = null;
  onWriteHook = null;
  onRemoveHook = null;
  await db.open();
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await db.delete();
});

describe("nativeFsExtensionStore", () => {
  it("preserves previously installed pack when an upgrade fails mid-write, populates entrySha256, and swaps atomically on success", async () => {
    const v1Opus = makeValidOggOpus(1);
    const v1Manifest = new TextEncoder().encode(
      JSON.stringify({
        packId: "audio-n4-vocab",
        version: "1.0.0",
        codec: "opus",
        bitrateKbps: 28,
        tracks: {
          "v001.opus": {
            path: "v001.opus",
            durationSec: 1.2,
            sha256: sha256Hex(v1Opus),
          },
        },
      }),
    );
    const v1Tar = buildTarArchive({
      "manifest.json": v1Manifest,
      "v001.opus": v1Opus,
    });
    const v1Entry = makeTarEntry("1.0.0", v1Tar);

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(v1Tar, { status: 200 })),
    );

    const store = createNativeFsExtensionStore();
    const v1Meta = await store.installPack(v1Entry);

    expect(v1Meta.storageBackend).toBe("tauri-fs");
    expect(v1Meta.storageDir).toMatch(/^extensions\/audio-n4-vocab\/1\.0\.0-/);
    expect(v1Meta.entrySha256).toEqual({
      "manifest.json": sha256Hex(v1Manifest),
      "v001.opus": sha256Hex(v1Opus),
    });

    // Simulate mid-write disk-full failure while upgrading to v2.0.0
    const v2Opus = makeValidOggOpus(2);
    const v2Manifest = new TextEncoder().encode(
      JSON.stringify({
        packId: "audio-n4-vocab",
        version: "2.0.0",
        codec: "opus",
        bitrateKbps: 28,
        tracks: {
          "v001.opus": {
            path: "v001.opus",
            durationSec: 1.2,
            sha256: sha256Hex(v2Opus),
          },
        },
      }),
    );
    const v2Tar = buildTarArchive({
      "manifest.json": v2Manifest,
      "v001.opus": v2Opus,
    });
    const v2Entry = makeTarEntry("2.0.0", v2Tar);

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(v2Tar, { status: 200 })),
    );
    failOnWritePath = (path) => path.endsWith("v001.opus");

    await expect(store.installPack(v2Entry)).rejects.toThrow(/ENOSPC/);

    // Previously installed v1.0.0 meta and files must remain intact and readable
    const metaAfterFailure = await store.getMeta("audio-n4-vocab");
    expect(metaAfterFailure?.version).toBe("1.0.0");
    expect(metaAfterFailure?.storageDir).toBe(v1Meta.storageDir);

    const v1Blob = await store.getEntryBlob("audio-n4-vocab", "v001.opus");
    expect(v1Blob).not.toBeNull();
    expect(new Uint8Array(await v1Blob!.arrayBuffer())).toEqual(v1Opus);

    // Retry v2.0.0 without failure: commits v2 meta and cleans up v1 dir
    failOnWritePath = null;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(v2Tar, { status: 200 })),
    );

    const v2Meta = await store.installPack(v2Entry);
    expect(v2Meta.version).toBe("2.0.0");
    expect(v2Meta.storageDir).not.toBe(v1Meta.storageDir);
    expect(v2Meta.entrySha256?.["v001.opus"]).toBe(sha256Hex(v2Opus));

    const v2Blob = await store.getEntryBlob("audio-n4-vocab", "v001.opus");
    expect(v2Blob).not.toBeNull();
    expect(new Uint8Array(await v2Blob!.arrayBuffer())).toEqual(v2Opus);

    // Old v1 directory files should be removed after successful commit
    expect(
      [...virtualFiles.keys()].some((k) =>
        k.startsWith(`${v1Meta.storageDir}/`),
      ),
    ).toBe(false);
  });

  it("installs local TAR packs into AppData atomically and rejects manifest-only TAR without destroying existing pack", async () => {
    const v1Opus = makeValidOggOpus(3);
    const v1Manifest = new TextEncoder().encode(
      JSON.stringify({
        packId: "audio-n4-exams",
        version: "1.1.0",
        codec: "opus",
        bitrateKbps: 28,
        tracks: {
          "n4-2024-07/full.opus": {
            path: "n4-2024-07/full.opus",
            durationSec: 95.5,
            sha256: sha256Hex(v1Opus),
          },
        },
      }),
    );
    const v1Tar = buildTarArchive({
      "manifest.json": v1Manifest,
      "n4-2024-07/full.opus": v1Opus,
    });

    const store = createNativeFsExtensionStore();
    expect(store.installLocalTarPack).toBeTypeOf("function");

    const v1Meta = await store.installLocalTarPack!("audio-n4-exams", v1Tar);
    expect(v1Meta.storageBackend).toBe("tauri-fs");
    expect(v1Meta.version).toBe("1.1.0");
    expect(v1Meta.sha256).toBe(sha256Hex(v1Tar));
    expect(v1Meta.entrySha256?.["n4-2024-07/full.opus"]).toBe(
      sha256Hex(v1Opus),
    );

    const blob = await store.getEntryBlob(
      "audio-n4-exams",
      "n4-2024-07/full.opus",
    );
    expect(blob).not.toBeNull();
    expect(new Uint8Array(await blob!.arrayBuffer())).toEqual(v1Opus);

    // Manifest-only v2 TAR must be rejected before staging or deleting v1
    const manifestOnlyV2 = buildTarArchive({
      "manifest.json": new TextEncoder().encode(
        JSON.stringify({
          packId: "audio-n4-exams",
          version: "2.0.0",
          codec: "opus",
          bitrateKbps: 28,
          tracks: {
            "n4-2024-07/full.opus": {
              path: "n4-2024-07/full.opus",
              durationSec: 95.5,
              sha256: sha256Hex(v1Opus),
            },
          },
        }),
      ),
    });

    await expect(
      store.installLocalTarPack!("audio-n4-exams", manifestOnlyV2),
    ).rejects.toThrow(/missing or empty audio entry/i);

    const metaAfter = await store.getMeta("audio-n4-exams");
    expect(metaAfter?.version).toBe("1.1.0");
    expect(metaAfter?.storageDir).toBe(v1Meta.storageDir);

    const blobAfter = await store.getEntryBlob(
      "audio-n4-exams",
      "n4-2024-07/full.opus",
    );
    expect(blobAfter).not.toBeNull();
    expect(new Uint8Array(await blobAfter!.arrayBuffer())).toEqual(v1Opus);
  });

  it("uses unique UUID staging dirs for same-version reinstalls and cleans up staged dir if Dexie publish fails", async () => {
    const opus = makeValidOggOpus(4);
    const tar = buildTarArchive({
      "manifest.json": new TextEncoder().encode(
        JSON.stringify({
          packId: "audio-n4-exams",
          version: "1.0.0",
          codec: "opus",
          bitrateKbps: 28,
          tracks: {
            "n4-2024-07/full.opus": {
              path: "n4-2024-07/full.opus",
              durationSec: 30,
              sha256: sha256Hex(opus),
            },
          },
        }),
      ),
      "n4-2024-07/full.opus": opus,
    });

    const store = createNativeFsExtensionStore();
    vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);

    const firstMeta = await store.installLocalTarPack!("audio-n4-exams", tar);
    const secondMeta = await store.installLocalTarPack!("audio-n4-exams", tar);
    expect(firstMeta.storageDir).not.toBe(secondMeta.storageDir);

    const keysBeforeFailure = [...virtualFiles.keys()].sort();
    vi.spyOn(db, "transaction").mockRejectedValueOnce(
      new Error("IndexedDB quota exceeded"),
    );

    await expect(
      store.installLocalTarPack!("audio-n4-exams", tar),
    ).rejects.toThrow(/IndexedDB quota exceeded/);

    // Newly staged directory must be cleaned up (zero orphan files) and previous install intact
    expect([...virtualFiles.keys()].sort()).toEqual(keysBeforeFailure);
    const metaAfter = await store.getMeta("audio-n4-exams");
    expect(metaAfter?.storageDir).toBe(secondMeta.storageDir);
  });

  it("rejects catalog tar-opus version mismatch and preserves existing native metadata", async () => {
    const opus = makeValidOggOpus(5);
    const v1Tar = buildTarArchive({
      "manifest.json": new TextEncoder().encode(
        JSON.stringify({
          packId: "audio-n4-vocab",
          version: "1.0.0",
          codec: "opus",
          bitrateKbps: 28,
          tracks: {
            "v001.opus": {
              path: "v001.opus",
              durationSec: 1.5,
              sha256: sha256Hex(opus),
            },
          },
        }),
      ),
      "v001.opus": opus,
    });

    const store = createNativeFsExtensionStore();
    const v1Meta = await store.installLocalTarPack!("audio-n4-vocab", v1Tar);

    const v2CatalogWithV1Tar = makeTarEntry("2.0.0", v1Tar);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(v1Tar, { status: 200 })),
    );

    await expect(store.installPack(v2CatalogWithV1Tar)).rejects.toThrow(
      /version mismatch/i,
    );
    const metaAfter = await store.getMeta("audio-n4-vocab");
    expect(metaAfter?.version).toBe("1.0.0");
    expect(metaAfter?.storageDir).toBe(v1Meta.storageDir);
  });

  it("serializes per-pack install/remove so paused install + remove leaves 0 files and overlapping installs leave 0 orphan dirs", async () => {
    const makeTar = (version: string, byte: number) => {
      const opus = makeValidOggOpus(byte);
      return buildTarArchive({
        "manifest.json": new TextEncoder().encode(
          JSON.stringify({
            packId: "audio-n4-exams",
            version,
            codec: "opus",
            bitrateKbps: 28,
            tracks: {
              "n4-2024-07/full.opus": {
                path: "n4-2024-07/full.opus",
                durationSec: 20,
                sha256: sha256Hex(opus),
              },
            },
          }),
        ),
        "n4-2024-07/full.opus": opus,
      });
    };

    const store = createNativeFsExtensionStore();
    await store.installLocalTarPack!("audio-n4-exams", makeTar("1.0.0", 1));

    // (a) Replacement paused mid-write + concurrent removePack -> no installed metadata and 0 files
    let releasePause!: () => void;
    let enteredWrite!: () => void;
    const writeStarted = new Promise<void>((resolve) => {
      enteredWrite = resolve;
    });
    const pauseGate = new Promise<void>((resolve) => {
      releasePause = resolve;
    });
    let pausedOnce = false;
    onWriteHook = async (path) => {
      if (!pausedOnce && path.endsWith("full.opus")) {
        pausedOnce = true;
        enteredWrite();
        await pauseGate;
      }
    };

    const installPromise = store.installLocalTarPack!(
      "audio-n4-exams",
      makeTar("2.0.0", 2),
    );
    await writeStarted;
    const removePromise = store.removePack("audio-n4-exams");
    releasePause();
    await Promise.all([installPromise, removePromise]);

    expect(await store.getMeta("audio-n4-exams")).toBeNull();
    expect(virtualFiles.size).toBe(0);

    // (b) Two overlapping installs -> zero orphan staging directories left behind
    let releaseOverlap!: () => void;
    let enteredOverlap!: () => void;
    const overlapStarted = new Promise<void>((resolve) => {
      enteredOverlap = resolve;
    });
    const overlapGate = new Promise<void>((resolve) => {
      releaseOverlap = resolve;
    });
    let pausedOverlap = false;
    onWriteHook = async (path) => {
      if (!pausedOverlap && path.endsWith("full.opus")) {
        pausedOverlap = true;
        enteredOverlap();
        await overlapGate;
      }
    };

    const firstInstall = store.installLocalTarPack!(
      "audio-n4-exams",
      makeTar("3.0.0", 3),
    );
    await overlapStarted;
    const secondInstall = store.installLocalTarPack!(
      "audio-n4-exams",
      makeTar("4.0.0", 4),
    );
    releaseOverlap();
    const [, secondMeta] = await Promise.all([firstInstall, secondInstall]);

    const finalMeta = await store.getMeta("audio-n4-exams");
    expect(finalMeta?.version).toBe("4.0.0");
    expect(finalMeta?.storageDir).toBe(secondMeta.storageDir);
    expect(
      [...virtualFiles.keys()].every((k) =>
        k.startsWith(`${secondMeta.storageDir}/`),
      ),
    ).toBe(true);
    expect(virtualFiles.size).toBe(2);
  });

  it("removePack surfaces EACCES without clearing Dexie metadata (allowing retry) and ignores ENOENT", async () => {
    const opus = makeValidOggOpus(8);
    const tar = buildTarArchive({
      "manifest.json": new TextEncoder().encode(
        JSON.stringify({
          packId: "audio-n4-exams",
          version: "1.0.0",
          codec: "opus",
          bitrateKbps: 28,
          tracks: {
            "n4-2024-07/full.opus": {
              path: "n4-2024-07/full.opus",
              durationSec: 25,
              sha256: sha256Hex(opus),
            },
          },
        }),
      ),
      "n4-2024-07/full.opus": opus,
    });

    const store = createNativeFsExtensionStore();
    const installed = await store.installLocalTarPack!("audio-n4-exams", tar);

    // (a) EACCES: rejects, metadata survives, retry succeeds
    onRemoveHook = async () => {
      throw new Error("EACCES: permission denied");
    };
    await expect(store.removePack("audio-n4-exams")).rejects.toThrow(/EACCES/);
    expect(await store.getMeta("audio-n4-exams")).toEqual(installed);

    onRemoveHook = null;
    await store.removePack("audio-n4-exams");
    expect(await store.getMeta("audio-n4-exams")).toBeNull();
    expect(virtualFiles.size).toBe(0);

    // (b) ENOENT: ignored and metadata cleared
    await store.installLocalTarPack!("audio-n4-exams", tar);
    onRemoveHook = async () => {
      throw new Error("ENOENT: no such file or directory");
    };
    await store.removePack("audio-n4-exams");
    expect(await store.getMeta("audio-n4-exams")).toBeNull();

    // (c) Access denied error whose path contains "not found" must NOT be treated as ENOENT
    const installedAgain = await store.installLocalTarPack!(
      "audio-n4-exams",
      tar,
    );
    onRemoveHook = async () => {
      throw new Error(
        "Failed to remove C:\\Users\\not found\\AppData\\extensions\\audio-n4-exams: Access is denied. (os error 5)",
      );
    };
    await expect(store.removePack("audio-n4-exams")).rejects.toThrow(
      /Access is denied/i,
    );
    expect(await store.getMeta("audio-n4-exams")).toEqual(installedAgain);

    // (d) Sharing violation (os error 32) whose path contains "ENOENT" must NOT be treated as ENOENT
    onRemoveHook = async () => {
      throw new Error(
        "Failed to remove C:\\Users\\ENOENT\\AppData\\extensions\\audio-n4-exams: The process cannot access the file because it is being used by another process. (os error 32)",
      );
    };
    await expect(store.removePack("audio-n4-exams")).rejects.toThrow(
      /os error 32/i,
    );
    expect(await store.getMeta("audio-n4-exams")).toEqual(installedAgain);

    // (e) Path containing "os error 2" with diagnostic suffix "(os error 32)" must reject and keep metadata
    onRemoveHook = async () => {
      throw new Error(
        "Failed to remove C:\\Users\\os error 2\\AppData\\extensions\\audio-n4-exams: sharing violation (os error 32)",
      );
    };
    await expect(store.removePack("audio-n4-exams")).rejects.toThrow(
      /os error 32/i,
    );
    expect(await store.getMeta("audio-n4-exams")).toEqual(installedAgain);

    // (e2) Path containing "(os error 2)" with non-not-found suffix "Access is denied." must reject and keep metadata
    onRemoveHook = async () => {
      throw new Error(
        "Failed to remove C:\\Users\\(os error 2)\\AppData\\extensions: Access is denied.",
      );
    };
    await expect(store.removePack("audio-n4-exams")).rejects.toThrow(
      /Access is denied/i,
    );
    expect(await store.getMeta("audio-n4-exams")).toEqual(installedAgain);

    // (f) targetDir removal succeeds, parent extensions/<packId> throws EACCES -> resolves & clears metadata
    onRemoveHook = async (path) => {
      if (path === "extensions/audio-n4-exams") {
        throw new Error("EACCES: parent directory locked");
      }
    };
    await store.removePack("audio-n4-exams");
    expect(await store.getMeta("audio-n4-exams")).toBeNull();
    expect(
      [...virtualFiles.keys()].some((k) =>
        k.startsWith(`${installedAgain.storageDir}/`),
      ),
    ).toBe(false);
  });

  it("stores wasm-bundle tokenizer-wasm packs on native FS via atomic staging and reads application/wasm blob", async () => {
    const wasmBytes = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ]);
    const dictBytes = new Uint8Array([9, 8, 7, 6]);
    const manifestBytes = new TextEncoder().encode(
      JSON.stringify({
        schemaVersion: 1,
        packId: "tokenizer-wasm",
        version: "0.5.0",
        format: "wasm-bundle",
        license: "BSD-3-Clause",
        engine: "lindera-wasm",
        engineLicense: "MIT",
        dictionaryName: "unidic-cwj-2.1.2+naist-jdic-0.6.3b",
        noticeText: "Lindera (MIT) / UniDic (BSD-3-Clause)",
        sourcePinnedSha256: "b".repeat(64),
        entrySha256: {
          "lindera.wasm": sha256Hex(wasmBytes),
          "dict.bin": sha256Hex(dictBytes),
        },
      }),
    );
    const wasmTar = buildTarArchive({
      "manifest.json": manifestBytes,
      "lindera.wasm": wasmBytes,
      "dict.bin": dictBytes,
    });
    const entry: ExtensionPackEntry = {
      id: "tokenizer-wasm",
      version: "0.5.0",
      level: "all",
      access: "public",
      url: "https://cdn.luyenjlpt.vn/extensions/tokenizer-wasm-0.5.0.tar",
      sha256: sha256Hex(wasmTar),
      sizeBytes: wasmTar.byteLength,
      uncompressedSizeBytes: wasmTar.byteLength,
      format: "wasm-bundle",
      license: "BSD-3-Clause",
      descriptionVi: "Bộ tách từ Lindera WASM",
    };

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(wasmTar, { status: 200 })),
    );

    const store = createNativeFsExtensionStore();
    const meta = await store.installPack(entry);
    expect(meta.storageBackend).toBe("tauri-fs");
    expect(meta.storageDir).toMatch(/^extensions\/tokenizer-wasm\/0\.5\.0-/);
    expect(meta.entrySha256?.["lindera.wasm"]).toBe(sha256Hex(wasmBytes));
    expect(meta.entrySha256?.["dict.bin"]).toBe(sha256Hex(dictBytes));

    const wasmBlob = await store.getEntryBlob("tokenizer-wasm", "lindera.wasm");
    expect(wasmBlob).not.toBeNull();
    expect(wasmBlob?.type).toBe("application/wasm");
    expect(new Uint8Array(await wasmBlob!.arrayBuffer())).toEqual(wasmBytes);
  });
});
