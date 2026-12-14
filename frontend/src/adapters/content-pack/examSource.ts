import type { Level, PackProfile } from "../../core/content/types";
import type {
  ExamDocument,
  ExamIndex,
  ExamIndexEntry,
} from "../../core/exam/types";
import {
  validateExamDocument,
  validateExamIndex,
} from "../../core/exam/validate";
import type { Result } from "../../core/result";
import { isLocalhostRuntime } from "../extensions/dexieExtensionStore";
import { examStore } from "../local-store/exams";
import {
  isBundledPackSource,
  resolveNativeContentPackBaseUrl,
} from "./nativeOrigin";
import { effectiveExpectedProfile, readStoredPackProfile } from "./packSource";

const BUNDLED = "/packs";
export const METADATA_TIMEOUT_MS = 5_000;
const DOCUMENT_FETCH_TIMEOUT_MS = 30_000;
export const EMPTY_EXAM_INDEX_TTL_MS = 5 * 60_000;
const MAX_INDEX_BYTES = 1_048_576; // 1 MB
const MAX_DOCUMENT_BYTES = 16_777_216; // 16 MB

export type ExamSourceErrorCode =
  | "not-found"
  | "schema"
  | "duplicate-id"
  | "hash-mismatch"
  | "size-limit"
  | "network"
  | "timeout";

export type ExamSourceError = {
  code: ExamSourceErrorCode;
  detail: string;
};

export type ExamIndexResult = Result<ExamIndex, ExamSourceError>;

export interface LoadExamIndexOptions {
  preferCache?: boolean;
  forceRefresh?: boolean;
  hasExamsHint?: boolean;
  profile?: string;
  onBackgroundUpdate?: (result: ExamIndexResult) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface LoadExamDocumentOptions {
  pinnedSha256?: string;
  signal?: AbortSignal;
}

export class ExamSourceHttpError extends Error {
  readonly code: ExamSourceErrorCode;

  constructor(error: ExamSourceError) {
    super(error.detail);
    this.name = "ExamSourceHttpError";
    this.code = error.code;
  }
}

export const ExamLoadError = ExamSourceHttpError;
export type ExamLoadError = ExamSourceHttpError;

export const TERMINAL_EXAM_ERROR_CODES: ReadonlySet<ExamSourceErrorCode> =
  new Set([
    "not-found",
    "schema",
    "duplicate-id",
    "hash-mismatch",
    "size-limit",
  ]);

export function isTerminalExamError(error: unknown): boolean {
  return (
    error instanceof ExamSourceHttpError &&
    TERMINAL_EXAM_ERROR_CODES.has(error.code)
  );
}

export function shouldRetryExamQuery(
  failureCount: number,
  error: unknown,
): boolean {
  if (isTerminalExamError(error)) return false;
  return failureCount < 1;
}

type NegativeCacheEntry =
  | { kind: "not-found"; detail: string; expiresAt: number }
  | { kind: "empty"; value: ExamIndex; expiresAt: number };

const negativeIndexCache = new Map<string, NegativeCacheEntry>();

function negativeCacheKey(
  baseUrl: string,
  level: Level,
  profile?: string,
): string {
  return `${basePath(baseUrl)}::${profile ?? "default"}::${level}`;
}

export function clearExamIndexNegativeCache(): void {
  negativeIndexCache.clear();
}

if (
  typeof window !== "undefined" &&
  typeof window.addEventListener === "function"
) {
  window.addEventListener("online", () => {
    clearExamIndexNegativeCache();
  });
}

function emptyExamIndex(level: Level): ExamIndex {
  return { level, version: "1.0.0", exams: [] };
}

function readNegativeCache(
  key: string,
  now = Date.now(),
): ExamIndexResult | null {
  const entry = negativeIndexCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= now) {
    negativeIndexCache.delete(key);
    return null;
  }
  return entry.kind === "empty"
    ? { ok: true, value: entry.value }
    : { ok: false, error: { code: "not-found", detail: entry.detail } };
}

function writeNegativeEmpty(key: string, value: ExamIndex): void {
  negativeIndexCache.set(key, {
    kind: "empty",
    value,
    expiresAt: Date.now() + EMPTY_EXAM_INDEX_TTL_MS,
  });
}

function writeNegativeNotFound(key: string, detail: string): void {
  negativeIndexCache.set(key, {
    kind: "not-found",
    detail,
    expiresAt: Date.now() + EMPTY_EXAM_INDEX_TTL_MS,
  });
}

function isSameExamIndex(left: ExamIndex, right: ExamIndex): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function isNavigatorOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

function configuredSource(): string {
  return resolveNativeContentPackBaseUrl({
    envContentUrl: import.meta.env.VITE_CONTENT_INDEX_URL,
    envExtensionsBaseUrl:
      typeof import.meta.env.VITE_EXTENSIONS_BASE_URL === "string"
        ? import.meta.env.VITE_EXTENSIONS_BASE_URL
        : undefined,
    allowLocalhost: isLocalhostRuntime(),
  });
}

function basePath(baseUrl: string): string {
  return baseUrl
    .trim()
    .replace(/[?#].*$/, "")
    .replace(/\/index\.json$/, "")
    .replace(/\/+$/, "");
}

function candidateSources(baseUrl: string, hasCache: boolean): string[] {
  return isBundledPackSource(baseUrl) || hasCache
    ? [baseUrl]
    : [baseUrl, BUNDLED];
}

function createRequestSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal,
): {
  signal: AbortSignal;
  didTimeout: () => boolean;
  cleanup: () => void;
} {
  let timedOut = false;
  const effectiveTimeoutMs = Math.max(0, timeoutMs);

  if (effectiveTimeoutMs === 0) {
    timedOut = true;
    const controller = new AbortController();
    controller.abort(new DOMException("Timed out", "TimeoutError"));
    return {
      signal: controller.signal,
      didTimeout: () => true,
      cleanup: () => {},
    };
  }

  const controller = new AbortController();
  const forwardAbort = () => controller.abort(externalSignal?.reason);
  if (externalSignal?.aborted) {
    forwardAbort();
    return {
      signal: controller.signal,
      didTimeout: () => false,
      cleanup: () => {},
    };
  }
  externalSignal?.addEventListener("abort", forwardAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException("Timed out", "TimeoutError"));
  }, effectiveTimeoutMs);
  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener("abort", forwardAbort);
    },
  };
}

async function readResponseBytesWithLimit(
  response: Response,
  maxBytes: number,
  label: string,
): Promise<Result<Uint8Array<ArrayBuffer>, ExamSourceError>> {
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        error: {
          code: "size-limit",
          detail: `${label} exceeds maximum size of ${maxBytes} bytes`,
        },
      };
    }
  }

  if (response.body) {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return {
            ok: false,
            error: {
              code: "size-limit",
              detail: `${label} exceeds maximum size of ${maxBytes} bytes`,
            },
          };
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const out = new Uint8Array(new ArrayBuffer(total));
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { ok: true, value: out };
  }

  const buffer = await response.arrayBuffer();
  if (buffer.byteLength > maxBytes) {
    return {
      ok: false,
      error: {
        code: "size-limit",
        detail: `${label} exceeds maximum size of ${maxBytes} bytes`,
      },
    };
  }
  return { ok: true, value: new Uint8Array(buffer) };
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

async function resolveActivePackProfile(
  baseUrl: string,
): Promise<PackProfile | undefined> {
  return effectiveExpectedProfile(baseUrl) ?? (await readStoredPackProfile());
}

function isHtmlResponse(response: Response): boolean {
  return Boolean(
    response.headers.get("content-type")?.toLowerCase().includes("text/html"),
  );
}

function mergeSourceError(
  previous: ExamSourceError | undefined,
  next: ExamSourceError,
): ExamSourceError {
  if (previous && previous.code !== "not-found" && next.code === "not-found") {
    return previous;
  }
  return next;
}

async function fetchExamIndexFromSources(
  level: Level,
  baseUrl: string,
  hasCache: boolean,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<ExamIndexResult> {
  let lastError: ExamSourceError | undefined;
  const deadlineAt = Date.now() + Math.max(0, timeoutMs);

  for (const source of candidateSources(baseUrl, hasCache)) {
    if (!isBundledPackSource(source) && isNavigatorOffline()) {
      lastError = mergeSourceError(lastError, {
        code: "network",
        detail: "Offline",
      });
      continue;
    }
    const remainingMs = Math.max(0, deadlineAt - Date.now());
    if (remainingMs === 0) {
      lastError = mergeSourceError(lastError, {
        code: "timeout",
        detail: `Exam index metadata deadline (${timeoutMs}ms) exceeded`,
      });
      break;
    }
    const url = `${basePath(source)}/${level}/exams/index.json`;
    const req = createRequestSignal(remainingMs, signal);
    try {
      const response = await fetch(url, {
        signal: req.signal,
        cache: "no-cache",
      });
      if (!response.ok) {
        lastError = mergeSourceError(lastError, {
          code: response.status === 404 ? "not-found" : "network",
          detail: `Failed to fetch ${url}: ${response.status}`,
        });
        continue;
      }
      if (isHtmlResponse(response)) {
        await response.body?.cancel().catch(() => undefined);
        lastError = mergeSourceError(lastError, {
          code: "not-found",
          detail: `Exam index not available (HTML fallback): ${url}`,
        });
        continue;
      }
      const limited = await readResponseBytesWithLimit(
        response,
        MAX_INDEX_BYTES,
        url,
      );
      if (!limited.ok) {
        lastError = mergeSourceError(lastError, limited.error);
        continue;
      }
      const parsed: unknown = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(limited.value),
      );
      const validated = validateExamIndex(parsed);
      if (!validated.ok) {
        lastError = mergeSourceError(lastError, validated.error);
        continue;
      }
      if (validated.value.level !== level) {
        lastError = mergeSourceError(lastError, {
          code: "schema",
          detail: `Exam index level mismatch: ${validated.value.level}`,
        });
        continue;
      }
      await examStore.cacheIndex(validated.value).catch(() => undefined);
      return { ok: true, value: validated.value };
    } catch (error) {
      lastError = mergeSourceError(lastError, {
        code: req.didTimeout() ? "timeout" : "network",
        detail: error instanceof Error ? error.message : String(error),
      });
      if (signal?.aborted || req.didTimeout()) break;
    } finally {
      req.cleanup();
    }
  }

  return {
    ok: false,
    error: lastError ?? {
      code: "network",
      detail: `No exam index for ${level}`,
    },
  };
}

export async function loadExamIndex(
  level: Level,
  baseUrl = configuredSource(),
  signalOrOptions?: AbortSignal | LoadExamIndexOptions,
): Promise<ExamIndexResult> {
  const activeProfile = await resolveActivePackProfile(baseUrl);
  if (activeProfile === "public-open") {
    return {
      ok: true,
      value: emptyExamIndex(level),
    };
  }

  const options: LoadExamIndexOptions =
    signalOrOptions instanceof AbortSignal
      ? { signal: signalOrOptions }
      : (signalOrOptions ?? {});
  const preferCache = options.preferCache !== false;
  const forceRefresh = options.forceRefresh === true;
  const timeoutMs = options.timeoutMs ?? METADATA_TIMEOUT_MS;
  const negKey = negativeCacheKey(
    baseUrl,
    level,
    options.profile ?? activeProfile ?? "default",
  );

  if (forceRefresh) {
    negativeIndexCache.delete(negKey);
  } else {
    if (options.hasExamsHint === false) {
      const empty = emptyExamIndex(level);
      writeNegativeEmpty(negKey, empty);
      return { ok: true, value: empty };
    }
    const negativeHit = readNegativeCache(negKey);
    if (negativeHit) {
      return negativeHit;
    }
  }

  const cached = await examStore.getCachedIndex(level).catch(() => null);

  if (cached && preferCache && !forceRefresh) {
    const canRevalidateInBackground =
      !options.signal?.aborted &&
      (!isNavigatorOffline() || isBundledPackSource(baseUrl));
    if (canRevalidateInBackground) {
      void fetchExamIndexFromSources(
        level,
        baseUrl,
        true,
        timeoutMs,
        options.signal,
      )
        .then((next) => {
          if (!next.ok) return;
          if (next.value.exams.length === 0) {
            writeNegativeEmpty(negKey, next.value);
          } else {
            negativeIndexCache.delete(negKey);
          }
          if (!isSameExamIndex(cached, next.value)) {
            options.onBackgroundUpdate?.(next);
          }
        })
        .catch(() => undefined);
    }
    return { ok: true, value: cached };
  }

  const fetched = await fetchExamIndexFromSources(
    level,
    baseUrl,
    cached !== null,
    timeoutMs,
    options.signal,
  );

  if (fetched.ok) {
    if (fetched.value.exams.length === 0) {
      writeNegativeEmpty(negKey, fetched.value);
    } else {
      negativeIndexCache.delete(negKey);
    }
    return fetched;
  }

  if (cached) {
    return { ok: true, value: cached };
  }

  if (fetched.error.code === "not-found") {
    writeNegativeNotFound(negKey, fetched.error.detail);
  }

  return fetched;
}

export async function loadExamDocument(
  level: Level,
  entry: ExamIndexEntry,
  baseUrl = configuredSource(),
  signalOrOptions?: AbortSignal | LoadExamDocumentOptions,
): Promise<Result<ExamDocument, ExamSourceError>> {
  if ((await resolveActivePackProfile(baseUrl)) === "public-open") {
    return {
      ok: false,
      error: {
        code: "not-found",
        detail: "Public open build does not bundle copyrighted exams.",
      },
    };
  }

  const options: LoadExamDocumentOptions =
    signalOrOptions instanceof AbortSignal
      ? { signal: signalOrOptions }
      : (signalOrOptions ?? {});
  const signal = options.signal;

  if (options.pinnedSha256) {
    const pinnedCached = await examStore
      .getCachedExam(level, entry.id, options.pinnedSha256)
      .catch(() => null);
    if (pinnedCached) return { ok: true, value: pinnedCached };
    if (options.pinnedSha256.toLowerCase() !== entry.sha256.toLowerCase()) {
      return {
        ok: false,
        error: {
          code: "not-found",
          detail: `Pinned exam revision ${options.pinnedSha256} is no longer available locally.`,
        },
      };
    }
  }

  const cached = await examStore
    .getCachedExam(level, entry.id, entry.sha256)
    .catch(() => null);
  if (cached) return { ok: true, value: cached };

  let lastError: ExamSourceError | undefined;

  for (const source of candidateSources(baseUrl, false)) {
    if (!isBundledPackSource(source) && isNavigatorOffline()) {
      lastError = mergeSourceError(lastError, {
        code: "network",
        detail: "Offline",
      });
      continue;
    }
    const url = `${basePath(source)}/${level}/exams/${entry.id}.json?v=${encodeURIComponent(entry.sha256.slice(0, 16))}`;
    const req = createRequestSignal(DOCUMENT_FETCH_TIMEOUT_MS, signal);
    try {
      const response = await fetch(url, { signal: req.signal });
      if (!response.ok) {
        lastError = mergeSourceError(lastError, {
          code: response.status === 404 ? "not-found" : "network",
          detail: `Failed to fetch ${url}: ${response.status}`,
        });
        continue;
      }
      if (isHtmlResponse(response)) {
        await response.body?.cancel().catch(() => undefined);
        lastError = mergeSourceError(lastError, {
          code: "not-found",
          detail: `Exam document not available (HTML fallback): ${url}`,
        });
        continue;
      }
      const limited = await readResponseBytesWithLimit(
        response,
        MAX_DOCUMENT_BYTES,
        url,
      );
      if (!limited.ok) {
        lastError = mergeSourceError(lastError, limited.error);
        continue;
      }
      const bytes = limited.value;
      const actualSha = await sha256Hex(bytes);
      if (actualSha !== entry.sha256.toLowerCase()) {
        lastError = mergeSourceError(lastError, {
          code: "hash-mismatch",
          detail: `SHA-256 mismatch for ${entry.id}`,
        });
        continue;
      }
      const parsed: unknown = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      );
      const validated = validateExamDocument(parsed);
      if (!validated.ok) {
        lastError = mergeSourceError(lastError, validated.error);
        continue;
      }
      if (validated.value.level !== level || validated.value.id !== entry.id) {
        lastError = mergeSourceError(lastError, {
          code: "schema",
          detail: `Exam identity mismatch: ${validated.value.level}/${validated.value.id}`,
        });
        continue;
      }
      await examStore
        .cacheExam(validated.value, actualSha)
        .catch(() => undefined);
      return { ok: true, value: validated.value };
    } catch (error) {
      lastError = mergeSourceError(lastError, {
        code: req.didTimeout() ? "timeout" : "network",
        detail: error instanceof Error ? error.message : String(error),
      });
      if (signal?.aborted || req.didTimeout()) break;
    } finally {
      req.cleanup();
    }
  }

  return {
    ok: false,
    error: lastError ?? {
      code: "network",
      detail: `No exam document for ${level}/${entry.id}`,
    },
  };
}
