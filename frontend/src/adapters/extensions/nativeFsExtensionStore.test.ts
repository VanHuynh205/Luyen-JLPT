import "fake-indexeddb/auto";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionPackEntry } from "../../core/extensions/types";
import { db } from "../local-store/db";

const virtualFiles = new Map<string, Uint8Array>();
let failOnWritePath: ((path: string) => boolean) | null = null;

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { AppData: "AppData" },
  mkdir: vi.fn(async () => {}),
  writeFile: vi.fn(async (path: string, data: Uint8Array) => {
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

function makeTarEntry(
  version: string,
  tar: Uint8Array<ArrayBuffer>,
): ExtensionPackEntry {
  return {
    id: "audio-n4-exams",
    version,
    level: "n4",
    access: "public",
    url: `https://cdn.luyenjlpt.vn/extensions/audio-n4-exams-${version}.tar`,
    sha256: sha256Hex(tar),
    sizeBytes: tar.byteLength,
    uncompressedSizeBytes: tar.byteLength,
    format: "tar-opus",
    license: "Private Study Group",
    descriptionVi: "Âm thanh nghe hiểu JLPT N4 nén Opus",
  };
}

beforeEach(async () => {
  virtualFiles.clear();
  failOnWritePath = null;
  await db.open();
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await db.delete();
});

describe("nativeFsExtensionStore", () => {
  it("preserves previously installed pack when an upgrade fails mid-write, populates entrySha256, and swaps atomically on success", async () => {
    const v1Opus = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 1, 1, 1]);
    const v1Manifest = new TextEncoder().encode('{"version":"1.0.0"}');
    const v1Tar = buildTarArchive({
      "manifest.json": v1Manifest,
      "n4-2024-07/q1.opus": v1Opus,
    });
    const v1Entry = makeTarEntry("1.0.0", v1Tar);

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(v1Tar, { status: 200 })),
    );

    const store = createNativeFsExtensionStore();
    const v1Meta = await store.installPack(v1Entry);

    expect(v1Meta.storageBackend).toBe("tauri-fs");
    expect(v1Meta.storageDir).toMatch(/^extensions\/audio-n4-exams\/1\.0\.0-/);
    expect(v1Meta.entrySha256).toEqual({
      "manifest.json": sha256Hex(v1Manifest),
      "n4-2024-07/q1.opus": sha256Hex(v1Opus),
    });

    // Simulate mid-write disk-full failure while upgrading to v2.0.0
    const v2Opus = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 2, 2, 2]);
    const v2Manifest = new TextEncoder().encode('{"version":"2.0.0"}');
    const v2Tar = buildTarArchive({
      "manifest.json": v2Manifest,
      "n4-2024-07/q1.opus": v2Opus,
    });
    const v2Entry = makeTarEntry("2.0.0", v2Tar);

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(v2Tar, { status: 200 })),
    );
    failOnWritePath = (path) => path.endsWith("q1.opus");

    await expect(store.installPack(v2Entry)).rejects.toThrow(/ENOSPC/);

    // Previously installed v1.0.0 meta and files must remain intact and readable
    const metaAfterFailure = await store.getMeta("audio-n4-exams");
    expect(metaAfterFailure?.version).toBe("1.0.0");
    expect(metaAfterFailure?.storageDir).toBe(v1Meta.storageDir);

    const v1Blob = await store.getEntryBlob(
      "audio-n4-exams",
      "n4-2024-07/q1.opus",
    );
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
    expect(v2Meta.entrySha256?.["n4-2024-07/q1.opus"]).toBe(sha256Hex(v2Opus));

    const v2Blob = await store.getEntryBlob(
      "audio-n4-exams",
      "n4-2024-07/q1.opus",
    );
    expect(v2Blob).not.toBeNull();
    expect(new Uint8Array(await v2Blob!.arrayBuffer())).toEqual(v2Opus);

    // Old v1 directory files should be removed after successful commit
    expect(
      [...virtualFiles.keys()].some((k) =>
        k.startsWith(`${v1Meta.storageDir}/`),
      ),
    ).toBe(false);
  });
});
