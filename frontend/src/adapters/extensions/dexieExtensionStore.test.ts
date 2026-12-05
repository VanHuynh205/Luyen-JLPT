import "fake-indexeddb/auto";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionPackEntry } from "../../core/extensions/types";
import { db } from "../local-store/db";
import { createDexieExtensionStore } from "./dexieExtensionStore";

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
    header[156] = 48; // '0' regular file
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

beforeEach(async () => {
  await db.open();
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await db.delete();
});

describe("dexieExtensionStore", () => {
  it("installs tar-opus atomically, reads individual blobs/json, and removes all rows cleanly", async () => {
    const opusBytes = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 1, 2, 3, 4]);
    const manifestBytes = new TextEncoder().encode(
      JSON.stringify({ packId: "audio-n4-exams", tracks: { q1: "q1.opus" } }),
    );
    const tar = buildTarArchive({
      "manifest.json": manifestBytes,
      "n4-2024-07/q1.opus": opusBytes,
    });
    const entry: ExtensionPackEntry = {
      id: "audio-n4-exams",
      version: "1.0.0",
      level: "n4",
      access: "private-signed",
      url: "https://cdn.luyenjlpt.vn/extensions/audio-n4-exams-1.0.0.tar",
      sha256: sha256Hex(tar),
      sizeBytes: tar.byteLength,
      uncompressedSizeBytes: tar.byteLength,
      format: "tar-opus",
      license: "Private Study Group",
      descriptionVi: "Âm thanh nghe hiểu JLPT N4 nén Opus",
    };

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(tar, { status: 200 })),
    );

    const store = createDexieExtensionStore();
    const meta = await store.installPack(entry, {
      resolveSignedUrl: async () =>
        "https://abc.supabase.co/storage/v1/object/sign/audio-packs/n4/audio-n4-exams-1.0.0.tar?token=ok",
    });

    expect(meta.packId).toBe("audio-n4-exams");
    expect(meta.storageBackend).toBe("dexie");
    expect(await store.listInstalled()).toEqual([meta]);
    expect(await store.getMeta("audio-n4-exams")).toEqual(meta);

    const blob = await store.getEntryBlob(
      "audio-n4-exams",
      "n4-2024-07/q1.opus",
    );
    expect(blob).not.toBeNull();
    expect(new Uint8Array(await blob!.arrayBuffer())).toEqual(opusBytes);

    const manifest = await store.getEntryJson<{ packId: string }>(
      "audio-n4-exams",
      "manifest.json",
    );
    expect(manifest?.packId).toBe("audio-n4-exams");

    await store.removePack("audio-n4-exams");
    expect(await store.getMeta("audio-n4-exams")).toBeNull();
    expect(await db.extensionPacks.count()).toBe(0);
  });

  it("leaves 0 partial rows when SHA-256 verification fails", async () => {
    const payload = new TextEncoder().encode('{"ok":true}');
    const entry: ExtensionPackEntry = {
      id: "kanjivg-n4",
      version: "1.0.0",
      level: "n4",
      access: "public",
      url: "https://cdn.luyenjlpt.vn/extensions/kanjivg-n4.json",
      sha256: "f".repeat(64),
      sizeBytes: payload.byteLength,
      uncompressedSizeBytes: payload.byteLength,
      format: "json",
      license: "CC BY-SA 3.0",
      descriptionVi: "Nét viết Kanji N4",
    };

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(payload, { status: 200 })),
    );

    const store = createDexieExtensionStore();
    await expect(store.installPack(entry)).rejects.toThrow(/sha-?256/i);
    expect(await db.extensionPacks.count()).toBe(0);
    expect(await store.listInstalled()).toEqual([]);
  });

  it("calls navigator.storage.persist and returns storage quota estimate", async () => {
    const persist = vi.fn().mockResolvedValue(true);
    const estimate = vi.fn().mockResolvedValue({
      usage: 2_000_000,
      quota: 500_000_000,
    });
    vi.stubGlobal("navigator", {
      storage: { persist, estimate },
    });

    const store = createDexieExtensionStore();
    const quota = await store.estimateQuota();
    expect(persist).toHaveBeenCalledTimes(1);
    expect(quota).toEqual({
      usageBytes: 2_000_000,
      quotaBytes: 500_000_000,
      persisted: true,
    });
  });
});
