import {
  MAX_EXTENSION_BYTES,
  isAllowedExtensionUrl,
  isSafeEntryPath,
} from "../../core/extensions/validate";

export const EXTENSION_META_KEY = "__meta__";
export const EXTENSION_INDEX_TIMEOUT_MS = 30_000;
export const MAX_EXTENSION_INDEX_BYTES = 1_048_576;

const DOWNLOAD_TIMEOUT_MS = 60_000;
const SHA256_RE = /^[a-f0-9]{64}$/;

export function createCombinedTimeoutSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const forwardAbort = () => controller.abort(externalSignal?.reason);
  if (externalSignal?.aborted) {
    forwardAbort();
    return { signal: controller.signal, cleanup: () => {} };
  }
  externalSignal?.addEventListener("abort", forwardAbort, { once: true });
  const timer = setTimeout(() => {
    controller.abort(new DOMException("Timed out", "TimeoutError"));
  }, timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener("abort", forwardAbort);
    },
  };
}

export async function readResponseBytesWithLimit(
  response: Response,
  maxBytes: number,
  options?: {
    signal?: AbortSignal;
    onProgress?: (loaded: number, total: number) => void;
  },
): Promise<Uint8Array<ArrayBuffer>> {
  const signal = options?.signal;
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException("Aborted", "AbortError");
  }
  const effectiveMax = Math.max(0, Math.floor(maxBytes));

  const contentLengthHeader = response.headers.get("content-length");
  const declaredTotal = contentLengthHeader
    ? Number.parseInt(contentLengthHeader, 10)
    : Number.NaN;
  if (Number.isFinite(declaredTotal) && declaredTotal > effectiveMax) {
    await response.body?.cancel().catch(() => {});
    throw new PackTooLargeError(effectiveMax);
  }

  const totalForProgress =
    Number.isFinite(declaredTotal) && declaredTotal > 0
      ? declaredTotal
      : effectiveMax;

  if (response.body) {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    const onAbort = () => {
      void reader.cancel(signal?.reason).catch(() => {});
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      while (true) {
        if (signal?.aborted) {
          await reader.cancel(signal.reason).catch(() => {});
          throw signal.reason ?? new DOMException("Aborted", "AbortError");
        }
        const { done, value } = await reader.read();
        if (signal?.aborted) {
          throw signal.reason ?? new DOMException("Aborted", "AbortError");
        }
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        loaded += value.byteLength;
        if (loaded > effectiveMax) {
          await reader.cancel().catch(() => {});
          throw new PackTooLargeError(effectiveMax);
        }
        chunks.push(value);
        options?.onProgress?.(loaded, totalForProgress);
      }
    } finally {
      signal?.removeEventListener("abort", onAbort);
      reader.releaseLock();
    }
    return concatChunks(chunks, loaded);
  }

  const buf = await response.arrayBuffer();
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException("Aborted", "AbortError");
  }
  if (buf.byteLength > effectiveMax) {
    throw new PackTooLargeError(effectiveMax);
  }
  const bytes = new Uint8Array(buf);
  options?.onProgress?.(bytes.byteLength, totalForProgress);
  return bytes;
}

export class PackTooLargeError extends Error {
  constructor(limitBytes: number) {
    super(`Extension pack too large (exceeds ${limitBytes} bytes)`);
    this.name = "PackTooLargeError";
  }
}

function concatChunks(
  chunks: Uint8Array[],
  totalBytes: number,
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(totalBytes));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function computeSha256Hex(
  bytes: Uint8Array<ArrayBuffer>,
): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export async function downloadAndVerifyPack(
  url: string,
  expectedSha256: string,
  maxBytes: number,
  options?: {
    signal?: AbortSignal;
    onProgress?: (loaded: number, total: number) => void;
    allowLocalhost?: boolean;
    rejectRedirects?: boolean;
  },
): Promise<Uint8Array<ArrayBuffer>> {
  if (!isAllowedExtensionUrl(url, options?.allowLocalhost === true)) {
    throw new Error("Disallowed extension pack URL");
  }
  const normalizedSha = expectedSha256.toLowerCase();
  if (!SHA256_RE.test(normalizedSha)) {
    throw new Error("Invalid expected SHA-256 digest");
  }
  const effectiveMax = Math.min(
    Math.max(0, Math.floor(maxBytes)),
    MAX_EXTENSION_BYTES,
  );

  const { signal, cleanup } = createCombinedTimeoutSignal(
    DOWNLOAD_TIMEOUT_MS,
    options?.signal,
  );

  let bytes: Uint8Array<ArrayBuffer>;
  try {
    const response = await fetch(url, {
      method: "GET",
      cache: "no-store",
      signal,
      ...(options?.rejectRedirects ? { redirect: "error" as const } : {}),
    });
    if (!response.ok) {
      throw new Error(`Extension download failed with HTTP ${response.status}`);
    }

    bytes = await readResponseBytesWithLimit(response, effectiveMax, {
      signal,
      onProgress: options?.onProgress,
    });
  } finally {
    cleanup();
  }

  const actualSha = await computeSha256Hex(bytes);
  if (actualSha !== normalizedSha) {
    throw new Error("Extension pack SHA-256 mismatch");
  }
  return bytes;
}

export async function gunzipWithLimit(
  compressed: Uint8Array<ArrayBuffer>,
  maxUncompressedBytes = MAX_EXTENSION_BYTES,
): Promise<Uint8Array<ArrayBuffer>> {
  const limit = Math.min(
    Math.max(0, Math.floor(maxUncompressedBytes)),
    MAX_EXTENSION_BYTES,
  );
  const ds = new DecompressionStream("gzip");
  const writer = ds.writable.getWriter();
  const writePromise = writer
    .write(compressed)
    .then(() => writer.close())
    .catch(() => {
      // Ignore write/close abort errors caused by reader cancellation when limit is exceeded.
    });

  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        await writer.abort().catch(() => {});
        throw new Error(`Exceeded decompression limit (${limit} bytes)`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
    await writePromise;
  }

  return concatChunks(chunks, total);
}

const decoder = new TextDecoder();

function readTarString(
  bytes: Uint8Array,
  start: number,
  length: number,
): string {
  let end = start;
  const max = start + length;
  while (end < max && bytes[end] !== 0) end++;
  return decoder.decode(bytes.subarray(start, end));
}

function isZeroBlock(bytes: Uint8Array, offset: number): boolean {
  for (let i = 0; i < 512; i++) {
    if (bytes[offset + i] !== 0) return false;
  }
  return true;
}

function verifyTarHeaderChecksum(bytes: Uint8Array, offset: number): void {
  const checksumText = readTarString(bytes, offset + 148, 8).trim();
  if (!/^[0-7]+$/.test(checksumText)) {
    throw new Error(`Invalid tar header checksum: "${checksumText}"`);
  }
  const expected = Number.parseInt(checksumText, 8);
  let actual = 0;
  for (let i = 0; i < 512; i++) {
    actual += i >= 148 && i < 156 ? 0x20 : (bytes[offset + i] ?? 0);
  }
  if (actual !== expected) {
    throw new Error(
      `Tar header checksum mismatch (expected ${expected}, got ${actual})`,
    );
  }
}

export function unpackTarEntries(
  bytes: Uint8Array<ArrayBuffer>,
  maxTotalBytes = MAX_EXTENSION_BYTES,
): Map<string, Uint8Array<ArrayBuffer>> {
  if (bytes.byteLength === 0 || bytes.byteLength % 512 !== 0) {
    throw new Error(
      "Invalid tar archive: size must be a non-zero multiple of 512 bytes",
    );
  }
  const limit = Math.min(
    Math.max(0, Math.floor(maxTotalBytes)),
    MAX_EXTENSION_BYTES,
  );
  const entries = new Map<string, Uint8Array<ArrayBuffer>>();
  const seenLower = new Set<string>();
  let offset = 0;
  let totalUnpacked = 0;
  let sawEndOfArchive = false;

  while (offset + 512 <= bytes.byteLength) {
    if (isZeroBlock(bytes, offset)) {
      for (let i = offset + 512; i < bytes.byteLength; i++) {
        if (bytes[i] !== 0) {
          throw new Error(
            "Invalid tar archive: unexpected non-zero trailing data after end-of-archive",
          );
        }
      }
      sawEndOfArchive = true;
      break;
    }
    verifyTarHeaderChecksum(bytes, offset);

    const rawName = readTarString(bytes, offset, 100);
    const prefix = readTarString(bytes, offset + 345, 155);
    const fullName = prefix ? `${prefix}/${rawName}` : rawName;
    const sizeText = readTarString(bytes, offset + 124, 12).trim();
    const size = sizeText ? Number.parseInt(sizeText, 8) : 0;
    if (!Number.isSafeInteger(size) || size < 0) {
      throw new Error("Invalid tar entry size");
    }

    const typeFlag = bytes[offset + 156];
    const isRegularFile = typeFlag === 0 || typeFlag === 48; // '\0' or '0'
    if (!isRegularFile) {
      throw new Error(`Unsupported tar entry typeFlag: ${typeFlag}`);
    }

    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (dataEnd > bytes.byteLength) {
      throw new Error("Truncated tar entry");
    }

    const normalized = fullName.replace(/^\.\//, "");
    if (!isSafeEntryPath(normalized)) {
      throw new Error(`Unsafe tar entry path: ${fullName}`);
    }
    const lower = normalized.toLowerCase();
    if (seenLower.has(lower)) {
      throw new Error(`Duplicate tar entry name: ${normalized}`);
    }
    seenLower.add(lower);

    totalUnpacked += size;
    if (totalUnpacked > limit) {
      throw new PackTooLargeError(limit);
    }
    const copy = new Uint8Array(new ArrayBuffer(size));
    copy.set(bytes.subarray(dataStart, dataEnd));
    entries.set(normalized, copy);

    const paddedSize = Math.ceil(size / 512) * 512;
    offset = dataStart + paddedSize;
  }

  if (!sawEndOfArchive) {
    throw new Error("Truncated tar archive: missing end-of-archive zero block");
  }

  return entries;
}
