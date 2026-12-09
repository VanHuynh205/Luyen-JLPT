import "fake-indexeddb/auto";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionPackEntry } from "../../core/extensions/types";
import { db } from "../local-store/db";
import {
  createDexieExtensionStore,
  inferExtensionMimeType,
  isValidOggOpusPayload,
  opusPacketSampleCount,
  unpackAndValidateWasmBundlePack,
} from "./dexieExtensionStore";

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

function writeOggCrc32(page: Uint8Array): Uint8Array {
  const crc = oggCrc32(page);
  page[22] = crc & 0xff;
  page[23] = (crc >>> 8) & 0xff;
  page[24] = (crc >>> 16) & 0xff;
  page[25] = (crc >>> 24) & 0xff;
  return page;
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
  return writeOggCrc32(page);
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
    const opusBytes = makeValidOggOpus(1);
    const manifestBytes = new TextEncoder().encode(
      JSON.stringify({
        packId: "audio-n4-vocab",
        version: "1.0.0",
        codec: "opus",
        bitrateKbps: 28,
        tracks: {
          "v001.opus": {
            path: "v001.opus",
            durationSec: 1.5,
            sha256: sha256Hex(opusBytes),
          },
        },
      }),
    );
    const tar = buildTarArchive({
      "manifest.json": manifestBytes,
      "v001.opus": opusBytes,
    });
    const entry: ExtensionPackEntry = {
      id: "audio-n4-vocab",
      version: "1.0.0",
      level: "n4",
      access: "private-signed",
      url: "https://cdn.luyenjlpt.vn/extensions/audio-n4-vocab-1.0.0.tar",
      sha256: sha256Hex(tar),
      sizeBytes: tar.byteLength,
      uncompressedSizeBytes: tar.byteLength,
      format: "tar-opus",
      license: "CC-BY-4.0",
      descriptionVi: "Âm thanh từ vựng JLPT N4 nén Opus",
    };

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(tar, { status: 200 })),
    );

    const store = createDexieExtensionStore();
    const meta = await store.installPack(entry, {
      resolveSignedUrl: async () =>
        "https://abc.supabase.co/storage/v1/object/sign/audio-packs/n4/audio-n4-vocab-1.0.0.tar?token=ok",
    });

    expect(meta.packId).toBe("audio-n4-vocab");
    expect(meta.storageBackend).toBe("dexie");
    expect(await store.listInstalled()).toEqual([meta]);
    expect(await store.getMeta("audio-n4-vocab")).toEqual(meta);

    const blob = await store.getEntryBlob("audio-n4-vocab", "v001.opus");
    expect(blob).not.toBeNull();
    expect(new Uint8Array(await blob!.arrayBuffer())).toEqual(opusBytes);

    const manifest = await store.getEntryJson<{ packId: string }>(
      "audio-n4-vocab",
      "manifest.json",
    );
    expect(manifest?.packId).toBe("audio-n4-vocab");

    await store.removePack("audio-n4-vocab");
    expect(await store.getMeta("audio-n4-vocab")).toBeNull();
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

  it("rejects schema-invalid dict-javi-core update without overwriting an installed valid v1 pack", async () => {
    const validV1Payload = JSON.stringify({
      id: "dict-javi-core",
      version: "1.0.0",
      entryCount: 1,
      sha256: "a".repeat(64),
      auditedAt: "2026-11-27T00:00:00Z",
      qaSummary: {
        totalChecked: 1,
        rejectedCount: 0,
        minnaCrossCheckPassRate: 1,
      },
      entries: [
        {
          id: "jmd-1",
          word: "食べる",
          reading: "たべる",
          readingNorm: "たべる",
          sensesVi: ["ăn"],
          source: "jmdict-vi",
          license: "CC-BY-SA-4.0",
        },
      ],
    });
    const validV1Bytes = new TextEncoder().encode(validV1Payload);
    const v1Entry: ExtensionPackEntry = {
      id: "dict-javi-core",
      version: "1.0.0",
      level: "all",
      access: "public",
      url: "https://cdn.luyenjlpt.vn/extensions/dict-javi-core-1.0.0.json",
      sha256: sha256Hex(validV1Bytes),
      sizeBytes: validV1Bytes.byteLength,
      uncompressedSizeBytes: validV1Bytes.byteLength,
      format: "json",
      license: "CC-BY-SA-4.0",
      descriptionVi: "Từ điển Nhật-Việt v1",
    };

    const invalidV2Payload = JSON.stringify({
      id: "dict-javi-core",
      schemaVersion: 2,
      version: "2.0.0",
      entryCount: 1,
      sha256: "b".repeat(64),
      auditedAt: "2026-12-08T00:00:00Z",
      qaSummary: {
        totalChecked: 1,
        rejectedCount: 0,
        minnaCrossCheckPassRate: 1,
        minnaCrossCheckStatus: "measured",
      },
      entries: [
        {
          id: "bad-v2",
          word: "食べる",
          reading: "たべる",
          readingNorm: "たべる",
          sensesEn: [
            {
              text: "to eat",
              source: "jmdict-en",
              license: "CC-BY-4.0",
              reviewed: true,
            },
          ],
        },
      ],
    });
    const invalidV2Bytes = new TextEncoder().encode(invalidV2Payload);
    const v2Entry: ExtensionPackEntry = {
      id: "dict-javi-core",
      version: "2.0.0",
      level: "all",
      access: "public",
      url: "https://cdn.luyenjlpt.vn/extensions/dict-javi-core-2.0.0.json",
      sha256: sha256Hex(invalidV2Bytes),
      sizeBytes: invalidV2Bytes.byteLength,
      uncompressedSizeBytes: invalidV2Bytes.byteLength,
      format: "json",
      license: "CC-BY-SA-4.0",
      descriptionVi: "Từ điển Nhật-Việt v2 lỗi schema",
    };

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(validV1Bytes, { status: 200 }))
      .mockResolvedValueOnce(new Response(invalidV2Bytes, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const store = createDexieExtensionStore();
    const installedV1 = await store.installPack(v1Entry);
    expect(installedV1.version).toBe("1.0.0");

    await expect(store.installPack(v2Entry)).rejects.toThrow(
      /Invalid dictionary pack \(schema\)/,
    );

    const metaAfter = await store.getMeta("dict-javi-core");
    expect(metaAfter?.version).toBe("1.0.0");
    expect(metaAfter?.sha256).toBe(v1Entry.sha256);

    const blobAfter = await store.getEntryBlob("dict-javi-core", "pack.json");
    expect(blobAfter).not.toBeNull();
    expect(new Uint8Array(await blobAfter!.arrayBuffer())).toEqual(
      validV1Bytes,
    );
  });

  it("rejects tar-opus dict-javi-core update before unpacking so installed v1 dictionary survives intact", async () => {
    const validV1Payload = JSON.stringify({
      id: "dict-javi-core",
      version: "1.0.0",
      entryCount: 1,
      sha256: "a".repeat(64),
      auditedAt: "2026-11-27T00:00:00Z",
      qaSummary: {
        totalChecked: 1,
        rejectedCount: 0,
        minnaCrossCheckPassRate: 1,
      },
      entries: [
        {
          id: "jmd-1",
          word: "食べる",
          reading: "たべる",
          readingNorm: "たべる",
          sensesVi: ["ăn"],
          source: "jmdict-vi",
          license: "CC-BY-SA-4.0",
        },
      ],
    });
    const validV1Bytes = new TextEncoder().encode(validV1Payload);
    const v1Entry: ExtensionPackEntry = {
      id: "dict-javi-core",
      version: "1.0.0",
      level: "all",
      access: "public",
      url: "https://cdn.luyenjlpt.vn/extensions/dict-javi-core-1.0.0.json",
      sha256: sha256Hex(validV1Bytes),
      sizeBytes: validV1Bytes.byteLength,
      uncompressedSizeBytes: validV1Bytes.byteLength,
      format: "json",
      license: "CC-BY-SA-4.0",
      descriptionVi: "Từ điển Nhật-Việt v1",
    };

    const tarPayload = buildTarArchive({
      "pack.json": new TextEncoder().encode('{"corrupt":true}'),
    });
    const tarDictEntry: ExtensionPackEntry = {
      id: "dict-javi-core",
      version: "2.0.0",
      level: "all",
      access: "public",
      url: "https://cdn.luyenjlpt.vn/extensions/dict-javi-core-2.0.0.tar",
      sha256: sha256Hex(tarPayload),
      sizeBytes: tarPayload.byteLength,
      uncompressedSizeBytes: tarPayload.byteLength,
      format: "tar-opus",
      license: "CC-BY-SA-4.0",
      descriptionVi: "Từ điển sai định dạng tar-opus",
    };

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(validV1Bytes, { status: 200 }))
      .mockResolvedValueOnce(new Response(tarPayload, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const store = createDexieExtensionStore();
    await store.installPack(v1Entry);

    await expect(store.installPack(tarDictEntry)).rejects.toThrow(
      /Invalid dictionary pack format: expected json or json-gzip/,
    );

    const metaAfter = await store.getMeta("dict-javi-core");
    expect(metaAfter?.version).toBe("1.0.0");
    expect(metaAfter?.sha256).toBe(v1Entry.sha256);

    const blobAfter = await store.getEntryBlob("dict-javi-core", "pack.json");
    expect(blobAfter).not.toBeNull();
    expect(new Uint8Array(await blobAfter!.arrayBuffer())).toEqual(
      validV1Bytes,
    );
  });

  it("installLocalTarPack validates manifest, stores blobs transactionally, and rejects wrong packId or corrupted tar", async () => {
    const opusBytes = makeValidOggOpus(2);
    const validManifest = new TextEncoder().encode(
      JSON.stringify({
        packId: "audio-n4-exams",
        version: "1.2.0",
        codec: "opus",
        bitrateKbps: 28,
        tracks: {
          "n4-2024-07/full.opus": {
            path: "n4-2024-07/full.opus",
            durationSec: 120,
            sha256: sha256Hex(opusBytes),
          },
        },
      }),
    );
    const validTar = buildTarArchive({
      "manifest.json": validManifest,
      "n4-2024-07/full.opus": opusBytes,
    });

    const store = createDexieExtensionStore();
    expect(store.installLocalTarPack).toBeTypeOf("function");

    const meta = await store.installLocalTarPack!("audio-n4-exams", validTar);
    expect(meta.packId).toBe("audio-n4-exams");
    expect(meta.version).toBe("1.2.0");
    expect(meta.sha256).toBe(sha256Hex(validTar));
    expect(meta.sizeBytes).toBe(validTar.byteLength);
    expect(meta.entrySha256?.["n4-2024-07/full.opus"]).toBe(
      sha256Hex(opusBytes),
    );

    const blob = await store.getEntryBlob(
      "audio-n4-exams",
      "n4-2024-07/full.opus",
    );
    expect(blob).not.toBeNull();
    expect(new Uint8Array(await blob!.arrayBuffer())).toEqual(opusBytes);

    // Wrong packId rejected without storing rows for the target packId
    await expect(
      store.installLocalTarPack!("audio-n4-vocab", validTar),
    ).rejects.toThrow(/packId mismatch/i);
    expect(await store.getMeta("audio-n4-vocab")).toBeNull();

    // Corrupted tar (checksum mismatch) rejected
    const corruptedTar = validTar.slice();
    corruptedTar[0] = "x".charCodeAt(0);
    await expect(
      store.installLocalTarPack!("audio-n3-vocab", corruptedTar),
    ).rejects.toThrow(/checksum/i);
    expect(await store.getMeta("audio-n3-vocab")).toBeNull();
  });

  it("rejects manifest-only or mismatched-track local TAR without destroying an already installed pack", async () => {
    const v1Opus = makeValidOggOpus(3);
    const v1Manifest = new TextEncoder().encode(
      JSON.stringify({
        packId: "audio-n4-exams",
        version: "1.0.0",
        codec: "opus",
        bitrateKbps: 28,
        tracks: {
          "n4-2024-07/full.opus": {
            path: "n4-2024-07/full.opus",
            durationSec: 120,
            sha256: sha256Hex(v1Opus),
          },
        },
      }),
    );
    const v1Tar = buildTarArchive({
      "manifest.json": v1Manifest,
      "n4-2024-07/full.opus": v1Opus,
    });

    const store = createDexieExtensionStore();
    const installedV1 = await store.installLocalTarPack!(
      "audio-n4-exams",
      v1Tar,
    );
    expect(installedV1.version).toBe("1.0.0");

    // Manifest-only v2 TAR (declares track missing from TAR)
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
              durationSec: 120,
              sha256: sha256Hex(v1Opus),
            },
          },
        }),
      ),
    });
    await expect(
      store.installLocalTarPack!("audio-n4-exams", manifestOnlyV2),
    ).rejects.toThrow(/missing or empty audio entry/i);

    // Mismatched track sha256 v2 TAR
    const badShaV2 = buildTarArchive({
      "manifest.json": new TextEncoder().encode(
        JSON.stringify({
          packId: "audio-n4-exams",
          version: "2.0.0",
          codec: "opus",
          bitrateKbps: 28,
          tracks: {
            "n4-2024-07/full.opus": {
              path: "n4-2024-07/full.opus",
              durationSec: 120,
              sha256: "f".repeat(64),
            },
          },
        }),
      ),
      "n4-2024-07/full.opus": makeValidOggOpus(4),
    });
    await expect(
      store.installLocalTarPack!("audio-n4-exams", badShaV2),
    ).rejects.toThrow(/sha-?256 mismatch/i);

    // Existing v1 metadata and full.opus blob must remain intact
    const metaAfter = await store.getMeta("audio-n4-exams");
    expect(metaAfter?.version).toBe("1.0.0");
    expect(metaAfter?.sha256).toBe(installedV1.sha256);

    const blobAfter = await store.getEntryBlob(
      "audio-n4-exams",
      "n4-2024-07/full.opus",
    );
    expect(blobAfter).not.toBeNull();
    expect(new Uint8Array(await blobAfter!.arrayBuffer())).toEqual(v1Opus);
  });

  it("rejects manifest-only catalog tar-opus update (even with valid outer sha256) without deleting existing v1 pack", async () => {
    const v1Opus = makeValidOggOpus(5);
    const v1Tar = buildTarArchive({
      "manifest.json": new TextEncoder().encode(
        JSON.stringify({
          packId: "audio-n4-exams",
          version: "1.0.0",
          codec: "opus",
          bitrateKbps: 28,
          tracks: {
            "n4-2024-07/full.opus": {
              path: "n4-2024-07/full.opus",
              durationSec: 60,
              sha256: sha256Hex(v1Opus),
            },
          },
        }),
      ),
      "n4-2024-07/full.opus": v1Opus,
    });
    const v1Entry: ExtensionPackEntry = {
      id: "audio-n4-exams",
      version: "1.0.0",
      level: "n4",
      access: "public",
      url: "http://127.0.0.1:5173/extensions/audio-n4-exams-1.0.0.tar",
      sha256: sha256Hex(v1Tar),
      sizeBytes: v1Tar.byteLength,
      uncompressedSizeBytes: v1Tar.byteLength,
      format: "tar-opus",
      license: "Personal-Study-Only",
      descriptionVi: "Audio N4 v1",
    };

    const manifestOnlyV2Tar = buildTarArchive({
      "manifest.json": new TextEncoder().encode(
        JSON.stringify({
          packId: "audio-n4-exams",
          version: "2.0.0",
          codec: "opus",
          bitrateKbps: 28,
          tracks: {
            "n4-2024-07/full.opus": {
              path: "n4-2024-07/full.opus",
              durationSec: 60,
              sha256: sha256Hex(v1Opus),
            },
          },
        }),
      ),
    });
    const v2Entry: ExtensionPackEntry = {
      ...v1Entry,
      version: "2.0.0",
      url: "http://127.0.0.1:5173/extensions/audio-n4-exams-2.0.0.tar",
      sha256: sha256Hex(manifestOnlyV2Tar),
      sizeBytes: manifestOnlyV2Tar.byteLength,
      uncompressedSizeBytes: manifestOnlyV2Tar.byteLength,
    };

    vi.stubGlobal("window", {
      location: new URL("http://127.0.0.1:5173/"),
    });
    vi.stubGlobal("location", new URL("http://127.0.0.1:5173/"));
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(v1Tar, { status: 200 }))
      .mockResolvedValueOnce(new Response(manifestOnlyV2Tar, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const store = createDexieExtensionStore();
    const installedV1 = await store.installPack(v1Entry);
    expect(installedV1.version).toBe("1.0.0");

    // Verify redirect: "error" was enforced for audio-n4-exams
    expect(fetchMock).toHaveBeenCalledWith(
      v1Entry.url,
      expect.objectContaining({ redirect: "error" }),
    );

    await expect(store.installPack(v2Entry)).rejects.toThrow(
      /missing or empty audio entry/i,
    );

    const metaAfter = await store.getMeta("audio-n4-exams");
    expect(metaAfter?.version).toBe("1.0.0");
    const blobAfter = await store.getEntryBlob(
      "audio-n4-exams",
      "n4-2024-07/full.opus",
    );
    expect(blobAfter).not.toBeNull();
    expect(new Uint8Array(await blobAfter!.arrayBuffer())).toEqual(v1Opus);
  });

  it("rejects non-tar-opus update for audio packs before fetch and preserves existing clips", async () => {
    const opus = makeValidOggOpus(6);
    const validTar = buildTarArchive({
      "manifest.json": new TextEncoder().encode(
        JSON.stringify({
          packId: "audio-n4-vocab",
          version: "1.0.0",
          codec: "opus",
          bitrateKbps: 28,
          tracks: {
            "v001.opus": {
              path: "v001.opus",
              durationSec: 1.2,
              sha256: sha256Hex(opus),
            },
          },
        }),
      ),
      "v001.opus": opus,
    });
    const store = createDexieExtensionStore();
    await store.installLocalTarPack!("audio-n4-vocab", validTar);

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const badJsonEntry: ExtensionPackEntry = {
      id: "audio-n4-vocab",
      version: "2.0.0",
      level: "n4",
      access: "public",
      url: "https://cdn.luyenjlpt.vn/extensions/audio-n4-vocab-2.0.0.json",
      sha256: "a".repeat(64),
      sizeBytes: 64,
      uncompressedSizeBytes: 64,
      format: "json",
      license: "CC-BY-4.0",
      descriptionVi: "Audio N4 sai định dạng",
    };

    await expect(store.installPack(badJsonEntry)).rejects.toThrow(
      /Invalid audio pack format.*tar-opus/i,
    );
    expect(fetchMock).not.toHaveBeenCalled();

    const clipAfter = await store.getEntryBlob("audio-n4-vocab", "v001.opus");
    expect(clipAfter).not.toBeNull();
    expect(new Uint8Array(await clipAfter!.arrayBuffer())).toEqual(opus);
  });

  it("rejects TAR manifest where track key differs from track path", async () => {
    const opus = makeValidOggOpus(7);
    const mismatchedKeyTar = buildTarArchive({
      "manifest.json": new TextEncoder().encode(
        JSON.stringify({
          packId: "audio-n4-vocab",
          version: "1.0.0",
          codec: "opus",
          bitrateKbps: 28,
          tracks: {
            "lesson01.opus": {
              path: "audio/lesson01.opus",
              durationSec: 1.5,
              sha256: sha256Hex(opus),
            },
          },
        }),
      ),
      "audio/lesson01.opus": opus,
    });

    const store = createDexieExtensionStore();
    await expect(
      store.installLocalTarPack!("audio-n4-vocab", mismatchedKeyTar),
    ).rejects.toThrow(/track key.*must match path/i);
    expect(await store.getMeta("audio-n4-vocab")).toBeNull();
  });

  it("rejects catalog tar-opus when catalog version does not match TAR manifest version", async () => {
    const opus = makeValidOggOpus(8);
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
              durationSec: 1.1,
              sha256: sha256Hex(opus),
            },
          },
        }),
      ),
      "v001.opus": opus,
    });

    const store = createDexieExtensionStore();
    const installedV1 = await store.installLocalTarPack!(
      "audio-n4-vocab",
      v1Tar,
    );

    const v2CatalogWithV1Tar: ExtensionPackEntry = {
      id: "audio-n4-vocab",
      version: "2.0.0",
      level: "n4",
      access: "public",
      url: "https://cdn.luyenjlpt.vn/extensions/audio-n4-vocab-2.0.0.tar",
      sha256: sha256Hex(v1Tar),
      sizeBytes: v1Tar.byteLength,
      uncompressedSizeBytes: v1Tar.byteLength,
      format: "tar-opus",
      license: "CC-BY-4.0",
      descriptionVi: "Audio N4 lệch phiên bản",
    };

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(v1Tar, { status: 200 })),
    );

    await expect(store.installPack(v2CatalogWithV1Tar)).rejects.toThrow(
      /version mismatch/i,
    );
    const metaAfter = await store.getMeta("audio-n4-vocab");
    expect(metaAfter?.version).toBe("1.0.0");
    expect(metaAfter?.sha256).toBe(installedV1.sha256);
  });

  it("sets redirect: error when fetching relative extension URLs on localhost", async () => {
    const payload = new TextEncoder().encode('{"ok":true}');
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(payload, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("location", new URL("http://localhost:5173/"));

    const entry: ExtensionPackEntry = {
      id: "kanjivg-n4",
      version: "1.0.0",
      level: "n4",
      access: "public",
      url: "/packs/extensions/kanjivg-n4-1.0.0.json",
      sha256: sha256Hex(payload),
      sizeBytes: payload.byteLength,
      uncompressedSizeBytes: payload.byteLength,
      format: "json",
      license: "CC-BY-SA-3.0",
      descriptionVi: "Nét viết Kanji N4",
    };

    const store = createDexieExtensionStore();
    await store.installPack(entry);
    expect(fetchMock).toHaveBeenCalledWith(
      "/packs/extensions/kanjivg-n4-1.0.0.json",
      expect.objectContaining({ redirect: "error" }),
    );
  });

  it("rejects non-opus track entries, non-full.opus exam tracks, and invalid CREDITS-AUDIO.json references", async () => {
    const store = createDexieExtensionStore();

    // TAR naming CREDITS-AUDIO.json as sole track (no real .opus audio)
    const creditsBytes = new TextEncoder().encode(
      JSON.stringify({
        packId: "audio-n4-vocab",
        clips: [{ entryKey: "CREDITS-AUDIO.json" }],
      }),
    );
    const creditsAsTrackTar = buildTarArchive({
      "manifest.json": new TextEncoder().encode(
        JSON.stringify({
          packId: "audio-n4-vocab",
          version: "1.0.0",
          codec: "opus",
          bitrateKbps: 28,
          tracks: {
            "CREDITS-AUDIO.json": {
              path: "CREDITS-AUDIO.json",
              durationSec: 1,
              sha256: sha256Hex(creditsBytes),
            },
          },
        }),
      ),
      "CREDITS-AUDIO.json": creditsBytes,
    });
    await expect(
      store.installLocalTarPack!("audio-n4-vocab", creditsAsTrackTar),
    ).rejects.toThrow(/\.opus/i);

    // audio-n4-exams track not matching <examId>/full.opus
    const opus = makeValidOggOpus(9);
    const wrongExamLayoutTar = buildTarArchive({
      "manifest.json": new TextEncoder().encode(
        JSON.stringify({
          packId: "audio-n4-exams",
          version: "1.0.0",
          codec: "opus",
          bitrateKbps: 28,
          tracks: {
            "n4-2024-07/q01.opus": {
              path: "n4-2024-07/q01.opus",
              durationSec: 10,
              sha256: sha256Hex(opus),
            },
          },
        }),
      ),
      "n4-2024-07/q01.opus": opus,
    });
    await expect(
      store.installLocalTarPack!("audio-n4-exams", wrongExamLayoutTar),
    ).rejects.toThrow(/full\.opus/i);

    // Valid .opus track but CREDITS-AUDIO.json references undeclared entryKey
    const badCreditsTar = buildTarArchive({
      "manifest.json": new TextEncoder().encode(
        JSON.stringify({
          packId: "audio-n4-vocab",
          version: "1.0.0",
          codec: "opus",
          bitrateKbps: 28,
          tracks: {
            "v001.opus": {
              path: "v001.opus",
              durationSec: 1.2,
              sha256: sha256Hex(opus),
            },
          },
        }),
      ),
      "CREDITS-AUDIO.json": new TextEncoder().encode(
        JSON.stringify({
          packId: "audio-n4-vocab",
          clips: [{ entryKey: "v999.opus" }],
        }),
      ),
      "v001.opus": opus,
    });
    await expect(
      store.installLocalTarPack!("audio-n4-vocab", badCreditsTar),
    ).rejects.toThrow(/CREDITS-AUDIO\.json/i);
  });

  it("blocks remote or private-signed installPack for audio-n4-exams without calling resolveSignedUrl or fetch", async () => {
    const store = createDexieExtensionStore();
    const fetchMock = vi.fn();
    const resolveSignedUrl = vi.fn(
      async () => "https://cdn.luyenjlpt.vn/signed/exam.tar",
    );
    vi.stubGlobal("fetch", fetchMock);

    const baseExamEntry: ExtensionPackEntry = {
      id: "audio-n4-exams",
      version: "1.0.0",
      level: "n4",
      access: "private-signed",
      url: "https://cdn.luyenjlpt.vn/extensions/audio-n4-exams-1.0.0.tar",
      sha256: "a".repeat(64),
      sizeBytes: 1024,
      uncompressedSizeBytes: 1024,
      format: "tar-opus",
      license: "Personal-Study-Only",
      descriptionVi: "Audio đề N4",
    };

    await expect(
      store.installPack(baseExamEntry, { resolveSignedUrl }),
    ).rejects.toThrow(/audio-n4-exams/i);

    await expect(
      store.installPack({
        ...baseExamEntry,
        access: "public",
        url: "https://cdn.luyenjlpt.vn/extensions/audio-n4-exams-1.0.0.tar",
      }),
    ).rejects.toThrow(/audio-n4-exams/i);

    expect(resolveSignedUrl).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("enforces 1-to-1 TAR/manifest/credits correspondence, lowercase .opus, and OggS header", async () => {
    const store = createDexieExtensionStore();
    const opus1 = makeValidOggOpus(10);
    const opus2 = makeValidOggOpus(11);

    // Undeclared extra .opus in TAR -> throws
    const extraFileTar = buildTarArchive({
      "manifest.json": new TextEncoder().encode(
        JSON.stringify({
          packId: "audio-n4-vocab",
          version: "1.0.0",
          codec: "opus",
          bitrateKbps: 28,
          tracks: {
            "v001.opus": {
              path: "v001.opus",
              durationSec: 1.2,
              sha256: sha256Hex(opus1),
            },
          },
        }),
      ),
      "v001.opus": opus1,
      "extra.opus": opus2,
    });
    await expect(
      store.installLocalTarPack!("audio-n4-vocab", extraFileTar),
    ).rejects.toThrow(/undeclared file/i);

    // 2 declared tracks with only 1 credit -> throws
    const missingCreditTar = buildTarArchive({
      "manifest.json": new TextEncoder().encode(
        JSON.stringify({
          packId: "audio-n4-vocab",
          version: "1.0.0",
          codec: "opus",
          bitrateKbps: 28,
          tracks: {
            "v001.opus": {
              path: "v001.opus",
              durationSec: 1.2,
              sha256: sha256Hex(opus1),
            },
            "v002.opus": {
              path: "v002.opus",
              durationSec: 1.3,
              sha256: sha256Hex(opus2),
            },
          },
        }),
      ),
      "CREDITS-AUDIO.json": new TextEncoder().encode(
        JSON.stringify({
          packId: "audio-n4-vocab",
          entries: [{ entryKey: "v001.opus", sha256: sha256Hex(opus1) }],
        }),
      ),
      "v001.opus": opus1,
      "v002.opus": opus2,
    });
    await expect(
      store.installLocalTarPack!("audio-n4-vocab", missingCreditTar),
    ).rejects.toThrow(/must cover all 2/i);

    // Credit sha256 mismatch -> throws
    const badCreditShaTar = buildTarArchive({
      "manifest.json": new TextEncoder().encode(
        JSON.stringify({
          packId: "audio-n4-vocab",
          version: "1.0.0",
          codec: "opus",
          bitrateKbps: 28,
          tracks: {
            "v001.opus": {
              path: "v001.opus",
              durationSec: 1.2,
              sha256: sha256Hex(opus1),
            },
          },
        }),
      ),
      "CREDITS-AUDIO.json": new TextEncoder().encode(
        JSON.stringify({
          packId: "audio-n4-vocab",
          entries: [{ entryKey: "v001.opus", sha256: "f".repeat(64) }],
        }),
      ),
      "v001.opus": opus1,
    });
    await expect(
      store.installLocalTarPack!("audio-n4-vocab", badCreditShaTar),
    ).rejects.toThrow(/sha256 mismatch/i);

    // Uppercase FULL.OPUS for audio-n4-exams -> throws
    const upperExamTar = buildTarArchive({
      "manifest.json": new TextEncoder().encode(
        JSON.stringify({
          packId: "audio-n4-exams",
          version: "1.0.0",
          codec: "opus",
          bitrateKbps: 28,
          tracks: {
            "n4-2024-07/FULL.OPUS": {
              path: "n4-2024-07/FULL.OPUS",
              durationSec: 10,
              sha256: sha256Hex(opus1),
            },
          },
        }),
      ),
      "n4-2024-07/FULL.OPUS": opus1,
    });
    await expect(
      store.installLocalTarPack!("audio-n4-exams", upperExamTar),
    ).rejects.toThrow(/lowercase \.opus/i);

    // Non-OggS payload ("Audio unavailable") with valid SHA-256 -> throws
    const fakeTextBytes = new TextEncoder().encode("Audio unavailable");
    const nonOggTar = buildTarArchive({
      "manifest.json": new TextEncoder().encode(
        JSON.stringify({
          packId: "audio-n4-exams",
          version: "1.0.0",
          codec: "opus",
          bitrateKbps: 28,
          tracks: {
            "n4-2024-07/full.opus": {
              path: "n4-2024-07/full.opus",
              durationSec: 10,
              sha256: sha256Hex(fakeTextBytes),
            },
          },
        }),
      ),
      "n4-2024-07/full.opus": fakeTextBytes,
    });
    await expect(
      store.installLocalTarPack!("audio-n4-exams", nonOggTar),
    ).rejects.toThrow(/Ogg\/Opus header/i);

    // 4-byte "OggS", 8-byte truncated header, lacing [8, 11], and 47-byte BOS-only clip all throw; valid 3-page clip passes
    const bosOnly47 = new Uint8Array(47);
    bosOnly47.set([0x4f, 0x67, 0x67, 0x53, 0x00, 0x02], 0);
    bosOnly47[26] = 1;
    bosOnly47[27] = 19;
    bosOnly47.set(
      [0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64, 0x01, 0x01],
      28,
    );

    const splitLacingPage1 = new Uint8Array(27 + 2 + 19);
    splitLacingPage1.set([0x4f, 0x67, 0x67, 0x53, 0x00, 0x02], 0);
    splitLacingPage1[26] = 2;
    splitLacingPage1[27] = 8;
    splitLacingPage1[28] = 11;
    splitLacingPage1.set(
      [0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64, 0x01, 0x01],
      29,
    );
    writeOggCrc32(splitLacingPage1);

    // Valid CRC32 Page 1 & 2, but Page 3 has single lacing byte 255 with no continuation page
    const incompleteAudioPage3 = makeOggPage(
      0x04,
      10,
      2,
      new Uint8Array(255).fill(0xf8),
      960,
    );
    const p1Valid = opus1.slice(0, 47);
    const p2Valid = opus1.slice(47, 47 + 44);
    const unclosedAudioPacketClip = new Uint8Array(
      p1Valid.byteLength + p2Valid.byteLength + incompleteAudioPage3.byteLength,
    );
    unclosedAudioPacketClip.set(p1Valid, 0);
    unclosedAudioPacketClip.set(p2Valid, p1Valid.byteLength);
    unclosedAudioPacketClip.set(
      incompleteAudioPage3,
      p1Valid.byteLength + p2Valid.byteLength,
    );

    // Valid 3-page clip with zeroed/corrupt Ogg CRC32 on Page 1
    const corruptCrcClip = opus1.slice();
    corruptCrcClip.fill(0, 22, 26);

    // 1. 4-page clip with 1 bit flipped in Page 4's CRC32 -> throws
    const page3Mid = makeOggPage(
      0x00,
      10,
      2,
      new Uint8Array([0xf8, 0xff, 0xfe]),
      960,
    );
    const page4Corrupt = makeOggPage(
      0x04,
      10,
      3,
      new Uint8Array([0xf8, 0xff, 0xfe]),
      1920,
    );
    page4Corrupt[22] ^= 0x01;
    const fourPageBadPage4Crc = new Uint8Array(
      p1Valid.byteLength +
        p2Valid.byteLength +
        page3Mid.byteLength +
        page4Corrupt.byteLength,
    );
    fourPageBadPage4Crc.set(p1Valid, 0);
    fourPageBadPage4Crc.set(p2Valid, p1Valid.byteLength);
    fourPageBadPage4Crc.set(page3Mid, p1Valid.byteLength + p2Valid.byteLength);
    fourPageBadPage4Crc.set(
      page4Corrupt,
      p1Valid.byteLength + p2Valid.byteLength + page3Mid.byteLength,
    );

    // 2. 3-page clip whose Page 3 audio page has a different stream serial (valid CRC32) -> throws
    const wrongSerialPage3 = makeOggPage(
      0x04,
      99,
      2,
      new Uint8Array([0xf8, 0xff, 0xfe]),
      960,
    );
    const wrongSerialClip = new Uint8Array(
      p1Valid.byteLength + p2Valid.byteLength + wrongSerialPage3.byteLength,
    );
    wrongSerialClip.set(p1Valid, 0);
    wrongSerialClip.set(p2Valid, p1Valid.byteLength);
    wrongSerialClip.set(
      wrongSerialPage3,
      p1Valid.byteLength + p2Valid.byteLength,
    );

    // 3. 3-page clip whose final EOS audio page has granule = 0 < preSkip = 312 -> throws
    const preSkipHead = new Uint8Array(19);
    preSkipHead.set(
      [0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64, 0x01, 0x01],
      0,
    );
    preSkipHead[10] = 312 & 0xff;
    preSkipHead[11] = (312 >>> 8) & 0xff;
    preSkipHead.set([0x80, 0xbb, 0x00, 0x00], 12);
    const p1PreSkip = makeOggPage(0x02, 10, 0, preSkipHead, 0);
    const p3ZeroGranule = makeOggPage(
      0x04,
      10,
      2,
      new Uint8Array([0xf8, 0xff, 0xfe]),
      0,
    );
    const granuleBelowPreSkipClip = new Uint8Array(
      p1PreSkip.byteLength + p2Valid.byteLength + p3ZeroGranule.byteLength,
    );
    granuleBelowPreSkipClip.set(p1PreSkip, 0);
    granuleBelowPreSkipClip.set(p2Valid, p1PreSkip.byteLength);
    granuleBelowPreSkipClip.set(
      p3ZeroGranule,
      p1PreSkip.byteLength + p2Valid.byteLength,
    );

    // 4. Page-aligned truncation: valid 2-audio-page clip stripped of final EOS page -> throws
    const page4ValidEos = makeOggPage(
      0x04,
      10,
      3,
      new Uint8Array([0xf8, 0xff, 0xfe]),
      1920,
    );
    const twoAudioPagesValid = new Uint8Array(
      p1Valid.byteLength +
        p2Valid.byteLength +
        page3Mid.byteLength +
        page4ValidEos.byteLength,
    );
    twoAudioPagesValid.set(p1Valid, 0);
    twoAudioPagesValid.set(p2Valid, p1Valid.byteLength);
    twoAudioPagesValid.set(page3Mid, p1Valid.byteLength + p2Valid.byteLength);
    twoAudioPagesValid.set(
      page4ValidEos,
      p1Valid.byteLength + p2Valid.byteLength + page3Mid.byteLength,
    );
    const truncatedNoEosClip = twoAudioPagesValid.slice(
      0,
      p1Valid.byteLength + p2Valid.byteLength + page3Mid.byteLength,
    );

    // 5. EOS audio page with completed packet and granule = -1n (0xffffffffffffffff) -> throws
    const p3NegOneGranule = new Uint8Array(27 + 1 + 3);
    p3NegOneGranule.set([0x4f, 0x67, 0x67, 0x53, 0x00, 0x04], 0);
    p3NegOneGranule.fill(0xff, 6, 14); // granulePosition = -1n
    p3NegOneGranule[14] = 10;
    p3NegOneGranule[18] = 2;
    p3NegOneGranule[26] = 1;
    p3NegOneGranule[27] = 3;
    p3NegOneGranule.set([0xf8, 0xff, 0xfe], 28);
    writeOggCrc32(p3NegOneGranule);
    const negOneGranuleEosClip = new Uint8Array(
      p1Valid.byteLength + p2Valid.byteLength + p3NegOneGranule.byteLength,
    );
    negOneGranuleEosClip.set(p1Valid, 0);
    negOneGranuleEosClip.set(p2Valid, p1Valid.byteLength);
    negOneGranuleEosClip.set(
      p3NegOneGranule,
      p1Valid.byteLength + p2Valid.byteLength,
    );

    // 6. Appending a CRC-valid audio page after EOS on the same serial -> throws
    const pageAfterEos = makeOggPage(
      0x00,
      10,
      3,
      new Uint8Array([0xf8, 0xff, 0xfe]),
      1920,
    );
    const clipWithPageAfterEos = new Uint8Array(
      opus1.byteLength + pageAfterEos.byteLength,
    );
    clipWithPageAfterEos.set(opus1, 0);
    clipWithPageAfterEos.set(pageAfterEos, opus1.byteLength);

    // 7. Two completed audio pages with non-monotonic granule (960 -> 320 on EOS) -> throws
    const page4RegressingGranule = makeOggPage(
      0x04,
      10,
      3,
      new Uint8Array([0xf8, 0xff, 0xfe]),
      320,
    );
    const nonMonotonicGranuleClip = new Uint8Array(
      p1Valid.byteLength +
        p2Valid.byteLength +
        page3Mid.byteLength +
        page4RegressingGranule.byteLength,
    );
    nonMonotonicGranuleClip.set(p1Valid, 0);
    nonMonotonicGranuleClip.set(p2Valid, p1Valid.byteLength);
    nonMonotonicGranuleClip.set(
      page3Mid,
      p1Valid.byteLength + p2Valid.byteLength,
    );
    nonMonotonicGranuleClip.set(
      page4RegressingGranule,
      p1Valid.byteLength + p2Valid.byteLength + page3Mid.byteLength,
    );

    // 8. EOS flag set on Page 2 (OpusTags) with following same-serial audio page -> throws
    const tagsPacket = new Uint8Array(16);
    tagsPacket.set([0x4f, 0x70, 0x75, 0x73, 0x54, 0x61, 0x67, 0x73], 0);
    const page2WithEos = makeOggPage(0x04, 10, 1, tagsPacket, 0);
    const p3Valid = opus1.slice(47 + 44);
    const eosOnTagsClip = new Uint8Array(
      p1Valid.byteLength + page2WithEos.byteLength + p3Valid.byteLength,
    );
    eosOnTagsClip.set(p1Valid, 0);
    eosOnTagsClip.set(page2WithEos, p1Valid.byteLength);
    eosOnTagsClip.set(p3Valid, p1Valid.byteLength + page2WithEos.byteLength);

    // 9. 0-segment EOS page advancing granule 960 -> 1920 -> throws
    const badZeroSegEosPage = new Uint8Array(27);
    badZeroSegEosPage.set([0x4f, 0x67, 0x67, 0x53, 0x00, 0x04], 0);
    badZeroSegEosPage[6] = 1920 & 0xff;
    badZeroSegEosPage[7] = (1920 >>> 8) & 0xff;
    badZeroSegEosPage[14] = 10;
    badZeroSegEosPage[18] = 3;
    badZeroSegEosPage[26] = 0;
    writeOggCrc32(badZeroSegEosPage);
    const advancingZeroSegEosClip = new Uint8Array(
      p1Valid.byteLength +
        p2Valid.byteLength +
        page3Mid.byteLength +
        badZeroSegEosPage.byteLength,
    );
    advancingZeroSegEosClip.set(p1Valid, 0);
    advancingZeroSegEosClip.set(p2Valid, p1Valid.byteLength);
    advancingZeroSegEosClip.set(
      page3Mid,
      p1Valid.byteLength + p2Valid.byteLength,
    );
    advancingZeroSegEosClip.set(
      badZeroSegEosPage,
      p1Valid.byteLength + p2Valid.byteLength + page3Mid.byteLength,
    );

    // 10. First non-EOS audio page with 1 completed 960-sample packet at granule 1 -> throws
    const page3UnderGranule = makeOggPage(
      0x00,
      10,
      2,
      new Uint8Array([0xf8, 0xff, 0xfe]),
      1,
    );
    const underGranuleNonEosClip = new Uint8Array(
      p1Valid.byteLength +
        p2Valid.byteLength +
        page3UnderGranule.byteLength +
        page4ValidEos.byteLength,
    );
    underGranuleNonEosClip.set(p1Valid, 0);
    underGranuleNonEosClip.set(p2Valid, p1Valid.byteLength);
    underGranuleNonEosClip.set(
      page3UnderGranule,
      p1Valid.byteLength + p2Valid.byteLength,
    );
    underGranuleNonEosClip.set(
      page4ValidEos,
      p1Valid.byteLength + p2Valid.byteLength + page3UnderGranule.byteLength,
    );

    for (const badOpus of [
      new Uint8Array([0x4f, 0x67, 0x67, 0x53]),
      new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x00, 0x02, 0x00, 0x00]),
      splitLacingPage1,
      writeOggCrc32(bosOnly47),
      unclosedAudioPacketClip,
      corruptCrcClip,
      fourPageBadPage4Crc,
      wrongSerialClip,
      granuleBelowPreSkipClip,
      truncatedNoEosClip,
      negOneGranuleEosClip,
      clipWithPageAfterEos,
      nonMonotonicGranuleClip,
      eosOnTagsClip,
      advancingZeroSegEosClip,
      underGranuleNonEosClip,
    ]) {
      const badTar = buildTarArchive({
        "manifest.json": new TextEncoder().encode(
          JSON.stringify({
            packId: "audio-n4-exams",
            version: "1.0.0",
            codec: "opus",
            bitrateKbps: 28,
            tracks: {
              "n4-2024-07/full.opus": {
                path: "n4-2024-07/full.opus",
                durationSec: 10,
                sha256: sha256Hex(badOpus),
              },
            },
          }),
        ),
        "n4-2024-07/full.opus": badOpus,
      });
      await expect(
        store.installLocalTarPack!("audio-n4-exams", badTar),
      ).rejects.toThrow(/Ogg\/Opus header/i);
    }

    const valid3PageTar = buildTarArchive({
      "manifest.json": new TextEncoder().encode(
        JSON.stringify({
          packId: "audio-n4-exams",
          version: "1.0.0",
          codec: "opus",
          bitrateKbps: 28,
          tracks: {
            "n4-2024-07/full.opus": {
              path: "n4-2024-07/full.opus",
              durationSec: 10,
              sha256: sha256Hex(opus1),
            },
          },
        }),
      ),
      "n4-2024-07/full.opus": opus1,
    });
    const okMeta = await store.installLocalTarPack!(
      "audio-n4-exams",
      valid3PageTar,
    );
    expect(okMeta.version).toBe("1.0.0");

    // Valid 2-audio-page clip (4 total Ogg pages ending with EOS) also passes
    const valid4PageTar = buildTarArchive({
      "manifest.json": new TextEncoder().encode(
        JSON.stringify({
          packId: "audio-n4-exams",
          version: "1.0.1",
          codec: "opus",
          bitrateKbps: 28,
          tracks: {
            "n4-2024-07/full.opus": {
              path: "n4-2024-07/full.opus",
              durationSec: 10,
              sha256: sha256Hex(twoAudioPagesValid),
            },
          },
        }),
      ),
      "n4-2024-07/full.opus": twoAudioPagesValid,
    });
    const ok4PageMeta = await store.installLocalTarPack!(
      "audio-n4-exams",
      valid4PageTar,
    );
    expect(ok4PageMeta.version).toBe("1.0.1");

    // Non-EOS audio page (granule 960) + legal 0-segment EOS page (granule 960, valid CRC32) -> passes
    const zeroSegEosPage = new Uint8Array(27);
    zeroSegEosPage.set([0x4f, 0x67, 0x67, 0x53, 0x00, 0x04], 0);
    zeroSegEosPage[6] = 960 & 0xff;
    zeroSegEosPage[7] = (960 >>> 8) & 0xff;
    zeroSegEosPage[14] = 10;
    zeroSegEosPage[18] = 3;
    zeroSegEosPage[26] = 0;
    writeOggCrc32(zeroSegEosPage);
    const zeroSegEosClip = new Uint8Array(
      p1Valid.byteLength +
        p2Valid.byteLength +
        page3Mid.byteLength +
        zeroSegEosPage.byteLength,
    );
    zeroSegEosClip.set(p1Valid, 0);
    zeroSegEosClip.set(p2Valid, p1Valid.byteLength);
    zeroSegEosClip.set(page3Mid, p1Valid.byteLength + p2Valid.byteLength);
    zeroSegEosClip.set(
      zeroSegEosPage,
      p1Valid.byteLength + p2Valid.byteLength + page3Mid.byteLength,
    );
    const zeroSegEosTar = buildTarArchive({
      "manifest.json": new TextEncoder().encode(
        JSON.stringify({
          packId: "audio-n4-exams",
          version: "1.0.2",
          codec: "opus",
          bitrateKbps: 28,
          tracks: {
            "n4-2024-07/full.opus": {
              path: "n4-2024-07/full.opus",
              durationSec: 10,
              sha256: sha256Hex(zeroSegEosClip),
            },
          },
        }),
      ),
      "n4-2024-07/full.opus": zeroSegEosClip,
    });
    const okZeroSegMeta = await store.installLocalTarPack!(
      "audio-n4-exams",
      zeroSegEosTar,
    );
    expect(okZeroSegMeta.version).toBe("1.0.2");
  });

  it("enforces RFC 6716 §3.2 packet framing, RFC 7845 header/unfinished granules, exact intermediate granules, and continuation integrity", () => {
    const concat = (...parts: Uint8Array[]): Uint8Array => {
      const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
      const out = new Uint8Array(total);
      let off = 0;
      for (const p of parts) {
        out.set(p, off);
        off += p.byteLength;
      }
      return out;
    };

    const opusHead = new Uint8Array(19);
    opusHead.set(
      [0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64, 0x01, 0x01],
      0,
    );
    opusHead.set([0x80, 0xbb, 0x00, 0x00], 12);
    const opusTags = new Uint8Array(16);
    opusTags.set([0x4f, 0x70, 0x75, 0x73, 0x54, 0x61, 0x67, 0x73], 0);
    const p1 = makeOggPage(0x02, 10, 0, opusHead, 0);
    const p2 = makeOggPage(0x00, 10, 1, opusTags, 0);
    const silence = new Uint8Array([0xf8, 0xff, 0xfe]);

    // (a) Intermediate page inventing 1 sample (granules 960, 1921, 2881 EOS) -> rejected
    const p3a = makeOggPage(0x00, 10, 2, silence, 960);
    const p4a = makeOggPage(0x00, 10, 3, silence, 1921);
    const p5a = makeOggPage(0x04, 10, 4, silence, 2881);
    expect(isValidOggOpusPayload(concat(p1, p2, p3a, p4a, p5a))).toBe(false);

    // (b) OpusHead granule 1, completed OpusTags granule 1, unfinished audio page granule 77 -> all rejected
    const p1BadGranule = makeOggPage(0x02, 10, 0, opusHead, 1);
    const p2BadGranule = makeOggPage(0x00, 10, 1, opusTags, 1);
    const p3Eos = makeOggPage(0x04, 10, 2, silence, 960);
    expect(isValidOggOpusPayload(concat(p1BadGranule, p2, p3Eos))).toBe(false);
    expect(isValidOggOpusPayload(concat(p1, p2BadGranule, p3Eos))).toBe(false);

    const unfinished255 = new Uint8Array(255).fill(0xaa);
    unfinished255[0] = 0xf8; // code-0 960-sample packet spanning 2 pages (255 + 5 = 260 bytes <= 1275)
    const p3UnfinishedBadGranule = makeOggPage(0x00, 10, 2, unfinished255, 77);
    const p4Cont = makeOggPage(
      0x05,
      10,
      3,
      new Uint8Array([1, 2, 3, 4, 5]),
      960,
    );
    expect(
      isValidOggOpusPayload(concat(p1, p2, p3UnfinishedBadGranule, p4Cont)),
    ).toBe(false);

    // Valid unfinished audio page with granule -1n followed by continuation page completing the packet -> accepted
    const p3UnfinishedNeg1 = new Uint8Array(27 + 1 + 255);
    p3UnfinishedNeg1.set([0x4f, 0x67, 0x67, 0x53, 0x00, 0x00], 0);
    p3UnfinishedNeg1.fill(0xff, 6, 14); // granule -1n
    p3UnfinishedNeg1[14] = 10;
    p3UnfinishedNeg1[18] = 2;
    p3UnfinishedNeg1[26] = 1;
    p3UnfinishedNeg1[27] = 255;
    p3UnfinishedNeg1.set(unfinished255, 28);
    writeOggCrc32(p3UnfinishedNeg1);
    expect(
      isValidOggOpusPayload(concat(p1, p2, p3UnfinishedNeg1, p4Cont)),
    ).toBe(true);

    // (c) Invalid 1-byte code-2 packet [0xfa] -> 0 and rejected; valid code-2 [0xfa, 0x01, 0xaa, 0xbb] -> 1920
    expect(opusPacketSampleCount(new Uint8Array([0xfa]))).toBe(0);
    expect(
      opusPacketSampleCount(new Uint8Array([0xfa, 0x01, 0xaa, 0xbb])),
    ).toBe(1920);
    const p3InvalidCode2 = makeOggPage(
      0x04,
      10,
      2,
      new Uint8Array([0xfa]),
      1920,
    );
    expect(isValidOggOpusPayload(concat(p1, p2, p3InvalidCode2))).toBe(false);

    // (d) Orphan continuation page (headerType = 0x05, continuation + EOS, no preceding unfinished packet) -> rejected
    const p3OrphanCont = makeOggPage(0x05, 10, 2, silence, 960);
    expect(isValidOggOpusPayload(concat(p1, p2, p3OrphanCont))).toBe(false);

    // Round 15 (a): Page sequence gap (seq 2 -> seq 4 on continuation) -> rejected
    const p4ContSeqGap = makeOggPage(
      0x05,
      10,
      4,
      new Uint8Array([1, 2, 3, 4, 5]),
      960,
    );
    expect(
      isValidOggOpusPayload(concat(p1, p2, p3UnfinishedNeg1, p4ContSeqGap)),
    ).toBe(false);

    // Round 15 (b): OpusHead with channelCount = 3 and mappingFamily = 0 -> rejected
    const badHeadCh3Fam0 = opusHead.slice();
    badHeadCh3Fam0[9] = 3;
    badHeadCh3Fam0[18] = 0;
    expect(
      isValidOggOpusPayload(
        concat(makeOggPage(0x02, 10, 0, badHeadCh3Fam0, 0), p2, p3Eos),
      ),
    ).toBe(false);

    // Round 15 (c): Truncated 8-byte "OpusTags" and truncated vendor/comment lengths -> rejected
    const tagsOnly8 = new Uint8Array([
      0x4f, 0x70, 0x75, 0x73, 0x54, 0x61, 0x67, 0x73,
    ]);
    expect(
      isValidOggOpusPayload(
        concat(p1, makeOggPage(0x00, 10, 1, tagsOnly8, 0), p3Eos),
      ),
    ).toBe(false);

    const tagsBadVendorLen = opusTags.slice();
    tagsBadVendorLen[8] = 99; // vendorLen = 99 > 0 available bytes
    expect(
      isValidOggOpusPayload(
        concat(p1, makeOggPage(0x00, 10, 1, tagsBadVendorLen, 0), p3Eos),
      ),
    ).toBe(false);

    const tagsBadCommentLen = new Uint8Array(20);
    tagsBadCommentLen.set([0x4f, 0x70, 0x75, 0x73, 0x54, 0x61, 0x67, 0x73], 0);
    tagsBadCommentLen[12] = 1; // commentCount = 1
    tagsBadCommentLen[16] = 50; // comment[0].len = 50 > 0 remaining
    expect(
      isValidOggOpusPayload(
        concat(p1, makeOggPage(0x00, 10, 1, tagsBadCommentLen, 0), p3Eos),
      ),
    ).toBe(false);

    // Round 15 (d): Family-1 3-channel 2-stream clip (streamCount = 2, coupledCount = 1, map [0,1,2], packet FD 00 FA 00, EOS granule 1920) -> accepted
    const multiStreamPacket = new Uint8Array([0xfd, 0x00, 0xfa, 0x00]);
    expect(opusPacketSampleCount(multiStreamPacket, 2)).toBe(1920);
    const family1Head = new Uint8Array(21 + 3);
    family1Head.set(
      [0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64, 0x01, 0x03],
      0,
    );
    family1Head.set([0x80, 0xbb, 0x00, 0x00], 12);
    family1Head[18] = 1; // mappingFamily = 1
    family1Head[19] = 2; // streamCount = 2
    family1Head[20] = 1; // coupledCount = 1
    family1Head.set([0, 1, 2], 21); // channel map
    const p1Fam1 = makeOggPage(0x02, 10, 0, family1Head, 0);
    const p3Fam1 = makeOggPage(0x04, 10, 2, multiStreamPacket, 1920);
    expect(isValidOggOpusPayload(concat(p1Fam1, p2, p3Fam1))).toBe(true);
  });

  it("unpacks and validates wasm-bundle tokenizer-wasm pack, stores blobs with application/wasm mime, and enforces strict rules", async () => {
    const wasmBytes = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ]);
    const dictBytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const compoundsBytes = new TextEncoder().encode(
      JSON.stringify([
        {
          surface: "日本語",
          readingHiragana: "にほんご",
          baseForm: "日本語",
          pos: "名詞",
        },
      ]),
    );
    const noticeBytes = new TextEncoder().encode(
      "Lindera (MIT) / UniDic (BSD-3-Clause)",
    );

    const makeManifest = (overrides: Record<string, unknown> = {}) =>
      new TextEncoder().encode(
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
            "compounds.json": sha256Hex(compoundsBytes),
          },
          ...overrides,
        }),
      );

    const validTar = buildTarArchive({
      "manifest.json": makeManifest(),
      "lindera.wasm": wasmBytes,
      "dict.bin": dictBytes,
      "compounds.json": compoundsBytes,
      "NOTICE-TOKENIZER-LINDERA.txt": noticeBytes,
    });

    expect(inferExtensionMimeType("lindera.wasm")).toBe("application/wasm");
    expect(inferExtensionMimeType("LINDERA.WASM")).toBe("application/wasm");

    const validated = await unpackAndValidateWasmBundlePack(validTar);
    expect(validated.version).toBe("0.5.0");
    expect(validated.archiveSha256).toBe(sha256Hex(validTar));
    expect(validated.entrySha256["lindera.wasm"]).toBe(sha256Hex(wasmBytes));
    expect(validated.entrySha256["dict.bin"]).toBe(sha256Hex(dictBytes));
    expect(validated.entrySha256["compounds.json"]).toBe(
      sha256Hex(compoundsBytes),
    );

    const entry: ExtensionPackEntry = {
      id: "tokenizer-wasm",
      version: "0.5.0",
      level: "all",
      access: "public",
      url: "https://cdn.luyenjlpt.vn/extensions/tokenizer-wasm-0.5.0.tar",
      sha256: sha256Hex(validTar),
      sizeBytes: validTar.byteLength,
      uncompressedSizeBytes: validTar.byteLength,
      format: "wasm-bundle",
      license: "BSD-3-Clause",
      descriptionVi: "Bộ tách từ Lindera WASM",
    };

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(validTar, { status: 200 })),
    );

    const store = createDexieExtensionStore();
    const meta = await store.installPack(entry);
    expect(meta.packId).toBe("tokenizer-wasm");
    expect(meta.version).toBe("0.5.0");
    expect(meta.storageBackend).toBe("dexie");

    const wasmBlob = await store.getEntryBlob("tokenizer-wasm", "lindera.wasm");
    expect(wasmBlob).not.toBeNull();
    expect(wasmBlob?.type).toBe("application/wasm");
    expect(new Uint8Array(await wasmBlob!.arrayBuffer())).toEqual(wasmBytes);

    // Valid bundle without optional compounds.json or NOTICE file
    const minimalTar = buildTarArchive({
      "manifest.json": makeManifest({
        entrySha256: {
          "lindera.wasm": sha256Hex(wasmBytes),
          "dict.bin": sha256Hex(dictBytes),
        },
      }),
      "lindera.wasm": wasmBytes,
      "dict.bin": dictBytes,
    });
    const minimalValidated = await unpackAndValidateWasmBundlePack(minimalTar);
    expect(minimalValidated.unpacked.has("compounds.json")).toBe(false);

    // Reject wasm-bundle for non-tokenizer-wasm pack before fetch
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    await expect(
      store.installPack({
        ...entry,
        id: "dict-javi-core",
      }),
    ).rejects.toThrow(/tokenizer-wasm/i);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Reject version mismatch between catalog and manifest
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(validTar, { status: 200 })),
    );
    await expect(
      store.installPack({
        ...entry,
        version: "0.6.0",
      }),
    ).rejects.toThrow(/version mismatch/i);

    // Reject bad WASM magic
    const badWasm = new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x01]);
    await expect(
      unpackAndValidateWasmBundlePack(
        buildTarArchive({
          "manifest.json": makeManifest({
            entrySha256: {
              "lindera.wasm": sha256Hex(badWasm),
              "dict.bin": sha256Hex(dictBytes),
            },
          }),
          "lindera.wasm": badWasm,
          "dict.bin": dictBytes,
        }),
      ),
    ).rejects.toThrow(/magic/i);

    // Reject empty dict.bin or dict.bin > 12 MB
    await expect(
      unpackAndValidateWasmBundlePack(
        buildTarArchive({
          "manifest.json": makeManifest({
            entrySha256: {
              "lindera.wasm": sha256Hex(wasmBytes),
              "dict.bin": sha256Hex(new Uint8Array(0)),
            },
          }),
          "lindera.wasm": wasmBytes,
          "dict.bin": new Uint8Array(0),
        }),
      ),
    ).rejects.toThrow(/dict\.bin/i);

    const oversizedDict = new Uint8Array(12 * 1024 * 1024 + 1);
    await expect(
      unpackAndValidateWasmBundlePack(
        buildTarArchive({
          "manifest.json": makeManifest({
            entrySha256: {
              "lindera.wasm": sha256Hex(wasmBytes),
              "dict.bin": sha256Hex(oversizedDict),
            },
          }),
          "lindera.wasm": wasmBytes,
          "dict.bin": oversizedDict,
        }),
      ),
    ).rejects.toThrow(/dict\.bin/i);

    // Reject non-array compounds.json
    const badCompounds = new TextEncoder().encode('{"not":"array"}');
    await expect(
      unpackAndValidateWasmBundlePack(
        buildTarArchive({
          "manifest.json": makeManifest({
            entrySha256: {
              "lindera.wasm": sha256Hex(wasmBytes),
              "dict.bin": sha256Hex(dictBytes),
              "compounds.json": sha256Hex(badCompounds),
            },
          }),
          "lindera.wasm": wasmBytes,
          "dict.bin": dictBytes,
          "compounds.json": badCompounds,
        }),
      ),
    ).rejects.toThrow(/compounds\.json/i);

    // Reject undeclared extra files
    await expect(
      unpackAndValidateWasmBundlePack(
        buildTarArchive({
          "manifest.json": makeManifest({
            entrySha256: {
              "lindera.wasm": sha256Hex(wasmBytes),
              "dict.bin": sha256Hex(dictBytes),
            },
          }),
          "lindera.wasm": wasmBytes,
          "dict.bin": dictBytes,
          "extra.txt": new TextEncoder().encode("nope"),
        }),
      ),
    ).rejects.toThrow(/undeclared file/i);

    // Reject non-BSD-3-Clause license
    await expect(
      unpackAndValidateWasmBundlePack(
        buildTarArchive({
          "manifest.json": makeManifest({
            license: "MIT",
            entrySha256: {
              "lindera.wasm": sha256Hex(wasmBytes),
              "dict.bin": sha256Hex(dictBytes),
            },
          }),
          "lindera.wasm": wasmBytes,
          "dict.bin": dictBytes,
        }),
      ),
    ).rejects.toThrow(/BSD-3-Clause/i);

    // Reject embedded:// or IPADIC in manifest strings (case-insensitive)
    await expect(
      unpackAndValidateWasmBundlePack(
        buildTarArchive({
          "manifest.json": makeManifest({
            source: "embedded://unidic",
            entrySha256: {
              "lindera.wasm": sha256Hex(wasmBytes),
              "dict.bin": sha256Hex(dictBytes),
            },
          }),
          "lindera.wasm": wasmBytes,
          "dict.bin": dictBytes,
        }),
      ),
    ).rejects.toThrow(/embedded:\/\/|IPADIC/i);

    await expect(
      unpackAndValidateWasmBundlePack(
        buildTarArchive({
          "manifest.json": makeManifest({
            notes: ["built from ipadic dictionary"],
            entrySha256: {
              "lindera.wasm": sha256Hex(wasmBytes),
              "dict.bin": sha256Hex(dictBytes),
            },
          }),
          "lindera.wasm": wasmBytes,
          "dict.bin": dictBytes,
        }),
      ),
    ).rejects.toThrow(/embedded:\/\/|IPADIC/i);

    // Reject entrySha256 mismatch
    await expect(
      unpackAndValidateWasmBundlePack(
        buildTarArchive({
          "manifest.json": makeManifest({
            entrySha256: {
              "lindera.wasm": "0".repeat(64),
              "dict.bin": sha256Hex(dictBytes),
            },
          }),
          "lindera.wasm": wasmBytes,
          "dict.bin": dictBytes,
        }),
      ),
    ).rejects.toThrow(/SHA-256 mismatch/i);

    // Reject manifest.entrySha256 declaring compounds.json when absent from tar
    await expect(
      unpackAndValidateWasmBundlePack(
        buildTarArchive({
          "manifest.json": makeManifest(),
          "lindera.wasm": wasmBytes,
          "dict.bin": dictBytes,
        }),
      ),
    ).rejects.toThrow(/entrySha256/i);

    // Reject schemaVersion != 1, wrong engine, wrong engineLicense, empty dictionaryName/noticeText
    const minimalSha = {
      "lindera.wasm": sha256Hex(wasmBytes),
      "dict.bin": sha256Hex(dictBytes),
    };
    for (const [override, pattern] of [
      [{ schemaVersion: 2, entrySha256: minimalSha }, /schemaVersion/i],
      [{ engine: "kuromoji", entrySha256: minimalSha }, /engine/i],
      [
        { engineLicense: "Apache-2.0", entrySha256: minimalSha },
        /engineLicense/i,
      ],
      [{ dictionaryName: "   ", entrySha256: minimalSha }, /dictionaryName/i],
      [{ noticeText: "", entrySha256: minimalSha }, /noticeText/i],
      [
        { sourcePinnedSha256: undefined, entrySha256: minimalSha },
        /sourcePinnedSha256/i,
      ],
      [
        { sourcePinnedSha256: "B".repeat(64), entrySha256: minimalSha },
        /sourcePinnedSha256/i,
      ],
      [
        { sourcePinnedSha256: "not-a-sha", entrySha256: minimalSha },
        /sourcePinnedSha256/i,
      ],
    ] as const) {
      await expect(
        unpackAndValidateWasmBundlePack(
          buildTarArchive({
            "manifest.json": makeManifest(override),
            "lindera.wasm": wasmBytes,
            "dict.bin": dictBytes,
          }),
        ),
      ).rejects.toThrow(pattern);
    }

    // Disallow NOTICE-TOKENIZER-LINDERA.txt inside manifest.entrySha256 even when present in TAR
    await expect(
      unpackAndValidateWasmBundlePack(
        buildTarArchive({
          "manifest.json": makeManifest({
            entrySha256: {
              "lindera.wasm": sha256Hex(wasmBytes),
              "dict.bin": sha256Hex(dictBytes),
              "NOTICE-TOKENIZER-LINDERA.txt": sha256Hex(noticeBytes),
            },
          }),
          "lindera.wasm": wasmBytes,
          "dict.bin": dictBytes,
          "NOTICE-TOKENIZER-LINDERA.txt": noticeBytes,
        }),
      ),
    ).rejects.toThrow(/Unexpected manifest\.entrySha256 key/i);
  });
});
