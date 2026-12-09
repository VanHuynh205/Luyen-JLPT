import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PackTooLargeError,
  downloadAndVerifyPack,
  gunzipWithLimit,
  readResponseBytesWithLimit,
  unpackTarEntries,
} from "./extensionTransport";

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

function buildTar(
  entries: Array<{
    name: string;
    prefix?: string;
    typeFlag?: number;
    data: Uint8Array;
  }>,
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
    header[156] = entry.typeFlag ?? "0".charCodeAt(0);
    header.set(encoder.encode("ustar\0"), 257);
    header.set(encoder.encode("00"), 263);
    if (entry.prefix) {
      header.set(encoder.encode(entry.prefix), 345);
    }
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

  it("passes redirect: error to fetch when rejectRedirects is true", async () => {
    const raw = new TextEncoder().encode('{"ok":true}');
    const payload = new Uint8Array(new ArrayBuffer(raw.byteLength));
    payload.set(raw);
    const expected = await sha256Hex(payload);
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(payload, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await downloadAndVerifyPack(
      "https://cdn.luyenjlpt.vn/extensions/audio-n4-exams-1.0.0.tar",
      expected,
      1024,
      { rejectRedirects: true },
    );

    expect(fetchMock).toHaveBeenCalledWith(
      "https://cdn.luyenjlpt.vn/extensions/audio-n4-exams-1.0.0.tar",
      expect.objectContaining({ redirect: "error" }),
    );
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

  it("unpacks ustar prefixed paths (>100 bytes) with valid checksum", () => {
    const opusBytes = new Uint8Array([9, 8, 7, 6]);
    const prefix = `${"a".repeat(60)}/${"b".repeat(50)}`;
    const name = `${"c".repeat(40)}.opus`;
    const tar = buildTar([{ prefix, name, data: opusBytes }]);
    const entries = unpackTarEntries(tar, 4096);
    expect(entries.get(`${prefix}/${name}`)).toEqual(opusBytes);
  });

  it("rejects tar headers with mismatched or non-octal checksum", () => {
    const opusBytes = new Uint8Array([1, 2, 3, 4]);
    const corrupted = buildTar([{ name: "a.opus", data: opusBytes }]);
    corrupted[0] = "b".charCodeAt(0);
    expect(() => unpackTarEntries(corrupted, 4096)).toThrow(/checksum/i);

    const nonOctal = buildTar([{ name: "a.opus", data: opusBytes }]);
    nonOctal.set(new TextEncoder().encode("zzzzzz\0 "), 148);
    expect(() => unpackTarEntries(nonOctal, 4096)).toThrow(/checksum/i);
  });

  it("rejects duplicate normalized tar entry names", () => {
    const first = new Uint8Array([1, 2]);
    const second = new Uint8Array([3, 4]);
    const exactDup = buildTar([
      { name: "manifest.json", data: first },
      { name: "manifest.json", data: second },
    ]);
    expect(() => unpackTarEntries(exactDup, 4096)).toThrow(/duplicate/i);

    const dotSlashDup = buildTar([
      { name: "manifest.json", data: first },
      { name: "./manifest.json", data: second },
    ]);
    expect(() => unpackTarEntries(dotSlashDup, 4096)).toThrow(/duplicate/i);

    const caseInsensitiveDup = buildTar([
      { name: "Exam/Full.opus", data: first },
      { name: "exam/full.opus", data: second },
    ]);
    expect(() => unpackTarEntries(caseInsensitiveDup, 4096)).toThrow(
      /duplicate/i,
    );
  });

  it("rejects non-regular typeFlag, dot segments, trailing slash, truncated tar, and trailing non-zero bytes", () => {
    const data = new Uint8Array([1, 2, 3, 4]);

    const dirTar = buildTar([
      { name: "dir", typeFlag: "5".charCodeAt(0), data: new Uint8Array(0) },
    ]);
    expect(() => unpackTarEntries(dirTar, 4096)).toThrow(/typeFlag/i);

    const symlinkTar = buildTar([
      {
        name: "link.opus",
        typeFlag: "2".charCodeAt(0),
        data: new Uint8Array(0),
      },
    ]);
    expect(() => unpackTarEntries(symlinkTar, 4096)).toThrow(/typeFlag/i);

    const paxTar = buildTar([
      { name: "pax.header", typeFlag: "x".charCodeAt(0), data },
    ]);
    expect(() => unpackTarEntries(paxTar, 4096)).toThrow(/typeFlag/i);

    const dotSegTar = buildTar([{ name: "a/./b.opus", data }]);
    expect(() => unpackTarEntries(dotSegTar, 4096)).toThrow(/unsafe/i);

    const trailingSlashTar = buildTar([{ name: "a/b/", data }]);
    expect(() => unpackTarEntries(trailingSlashTar, 4096)).toThrow(/unsafe/i);

    const validTar = buildTar([{ name: "a.opus", data }]);
    // Missing end-of-archive zero block
    const noEof = validTar.slice(0, validTar.byteLength - 1024);
    expect(() => unpackTarEntries(noEof, 4096)).toThrow(
      /end-of-archive|truncated/i,
    );

    // Non-512-aligned trailing bytes
    const nonAligned = new Uint8Array(new ArrayBuffer(validTar.byteLength + 7));
    nonAligned.set(validTar, 0);
    expect(() => unpackTarEntries(nonAligned, 4096)).toThrow(/512/i);

    // Non-zero trailing data after first zero block (concatenated archive)
    const concatenated = new Uint8Array(
      new ArrayBuffer(validTar.byteLength * 2),
    );
    concatenated.set(validTar, 0);
    concatenated.set(validTar, validTar.byteLength);
    expect(() => unpackTarEntries(concatenated, 4096)).toThrow(
      /non-zero trailing/i,
    );
  });

  it("downloads and aborts cleanly with an externalSignal even when AbortSignal.any is undefined", async () => {
    const originalAny = Object.getOwnPropertyDescriptor(AbortSignal, "any");
    Object.defineProperty(AbortSignal, "any", {
      value: undefined,
      configurable: true,
      writable: true,
    });

    try {
      const raw = new TextEncoder().encode('{"webview":"chromium-109"}');
      const payload = new Uint8Array(new ArrayBuffer(raw.byteLength));
      payload.set(raw);
      const expected = await sha256Hex(payload);

      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(new Response(payload, { status: 200 })),
      );
      const okController = new AbortController();
      const bytes = await downloadAndVerifyPack(
        "https://cdn.luyenjlpt.vn/extensions/compat.json",
        expected,
        1024,
        { signal: okController.signal },
      );
      expect(bytes).toEqual(payload);

      const abortController = new AbortController();
      vi.stubGlobal(
        "fetch",
        vi.fn(
          (_url: string, init?: RequestInit) =>
            new Promise<Response>((_resolve, reject) => {
              init?.signal?.addEventListener(
                "abort",
                () =>
                  reject(
                    init.signal?.reason ??
                      new DOMException("Aborted", "AbortError"),
                  ),
                { once: true },
              );
            }),
        ),
      );
      const pending = downloadAndVerifyPack(
        "https://cdn.luyenjlpt.vn/extensions/compat-abort.json",
        expected,
        1024,
        { signal: abortController.signal },
      );
      abortController.abort(new DOMException("User cancelled", "AbortError"));
      await expect(pending).rejects.toThrow(/User cancelled/i);
    } finally {
      if (originalAny) {
        Object.defineProperty(AbortSignal, "any", originalAny);
      }
    }
  });

  it("readResponseBytesWithLimit rejects declared content-length and streamed bodies exceeding maxBytes with PackTooLargeError", async () => {
    const declaredResp = new Response(new Uint8Array(10), {
      status: 200,
      headers: { "content-length": "2048" },
    });
    await expect(
      readResponseBytesWithLimit(declaredResp, 1024),
    ).rejects.toThrow(PackTooLargeError);

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(600));
        controller.enqueue(new Uint8Array(600));
        controller.close();
      },
    });
    const streamedResp = new Response(stream, { status: 200 });
    await expect(
      readResponseBytesWithLimit(streamedResp, 1024),
    ).rejects.toThrow(PackTooLargeError);
  });
});
