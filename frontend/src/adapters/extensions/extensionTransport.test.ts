import { afterEach, describe, expect, it, vi } from "vitest";
import {
  downloadAndVerifyPack,
  gunzipWithLimit,
  unpackTarEntries,
} from "./extensionTransport";

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

function buildTar(
  entries: Array<{ name: string; data: Uint8Array }>,
): Uint8Array<ArrayBuffer> {
  const chunks: Uint8Array[] = [];
  const encoder = new TextEncoder();
  for (const entry of entries) {
    const header = new Uint8Array(512);
    header.set(encoder.encode(entry.name), 0);
    header.set(encoder.encode("0000644\0"), 100);
    header.set(encoder.encode("0000000\0"), 108);
    header.set(encoder.encode("0000000\0"), 116);
    const sizeOctal = `${entry.data.byteLength.toString(8).padStart(11, "0")}\0`;
    header.set(encoder.encode(sizeOctal), 124);
    header.set(encoder.encode("00000000000\0"), 136);
    header.set(encoder.encode("        "), 148);
    header[156] = "0".charCodeAt(0);
    header.set(encoder.encode("ustar\0"), 257);
    header.set(encoder.encode("00"), 263);
    let checksum = 0;
    for (const byte of header) checksum += byte;
    header.set(
      encoder.encode(`${checksum.toString(8).padStart(6, "0")}\0 `),
      148,
    );
    chunks.push(header);
    chunks.push(entry.data);
    const pad = (512 - (entry.data.byteLength % 512)) % 512;
    if (pad > 0) chunks.push(new Uint8Array(pad));
  }
  chunks.push(new Uint8Array(1024));
  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("extensionTransport (SEC-E9-01)", () => {
  it("downloads and verifies matching raw SHA-256 bytes", async () => {
    const raw = new TextEncoder().encode('{"hello":"world"}');
    const payload = new Uint8Array(new ArrayBuffer(raw.byteLength));
    payload.set(raw);
    const expected = await sha256Hex(payload);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(payload, {
          status: 200,
          headers: { "content-length": String(payload.byteLength) },
        }),
      ),
    );
    const progress: Array<[number, number]> = [];
    const result = await downloadAndVerifyPack(
      "https://cdn.luyenjlpt.vn/extensions/test.json",
      expected,
      1024,
      { onProgress: (loaded, total) => progress.push([loaded, total]) },
    );
    expect(result).toEqual(payload);
    expect(progress.at(-1)?.[0]).toBe(payload.byteLength);
  });

  it("rejects mismatched SHA-256 on raw bytes before returning payload", async () => {
    const payload = new TextEncoder().encode('{"hello":"world"}');
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(payload, { status: 200 })),
    );
    await expect(
      downloadAndVerifyPack(
        "https://cdn.luyenjlpt.vn/extensions/test.json",
        "0".repeat(64),
        1024,
      ),
    ).rejects.toThrow(/sha-?256/i);
  });

  it("rejects non-HTTPS URLs before fetching", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      downloadAndVerifyPack(
        "http://evil.example/pack.tar",
        "a".repeat(64),
        1024,
      ),
    ).rejects.toThrow(/url/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("aborts streaming immediately when response exceeds maxBytes", async () => {
    const chunk = new Uint8Array(600);
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(chunk);
        controller.enqueue(chunk);
        controller.close();
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(stream, { status: 200 })),
    );
    await expect(
      downloadAndVerifyPack(
        "https://cdn.luyenjlpt.vn/extensions/big.bin",
        "a".repeat(64),
        1000,
      ),
    ).rejects.toThrow(/too large/i);
  });

  it("blocks decompression bomb exceeding maxUncompressedBytes", async () => {
    const raw = new Uint8Array(200_000);
    const cs = new CompressionStream("gzip");
    const writer = cs.writable.getWriter();
    void writer.write(raw);
    void writer.close();
    const compressed = new Uint8Array(
      await new Response(cs.readable).arrayBuffer(),
    );
    await expect(gunzipWithLimit(compressed, 65_536)).rejects.toThrow(
      /decompression limit/i,
    );
  });

  it("unpacks valid tar entries and rejects unsafe paths or oversized totals", () => {
    const opusBytes = new Uint8Array([1, 2, 3, 4]);
    const manifestBytes = new TextEncoder().encode('{"ok":true}');
    const tar = buildTar([
      { name: "manifest.json", data: manifestBytes },
      { name: "n4-2024-07/q01.opus", data: opusBytes },
    ]);
    const entries = unpackTarEntries(tar, 4096);
    expect(entries.get("n4-2024-07/q01.opus")).toEqual(opusBytes);
    expect(entries.get("manifest.json")).toEqual(manifestBytes);

    const traversalTar = buildTar([
      { name: "../escape.opus", data: opusBytes },
    ]);
    expect(() => unpackTarEntries(traversalTar, 4096)).toThrow(/unsafe/i);

    expect(() => unpackTarEntries(tar, 10)).toThrow(/too large|limit/i);
  });
});
