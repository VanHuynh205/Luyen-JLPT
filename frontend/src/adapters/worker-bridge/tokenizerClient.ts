import {
  LOCAL_READER_LIMITS,
  type MorphemeToken,
  type TokenizerError,
  type TokenizerErrorCode,
  type TokenizerPort,
} from "@/core/reader/tokenizerPort";
import type { Result } from "@/core/result";
import type {
  TokenizerWorkerRequest,
  TokenizerWorkerResponse,
  WasmTokenizerBundle,
} from "./tokenizer.worker";

export type LoadedTokenizerPack =
  | {
      protocolVersion?: 1;
      bytes: Uint8Array;
      expectedSha256: string;
    }
  | {
      protocolVersion: 2;
      bundle: WasmTokenizerBundle;
    };

export interface WasmTokenizerClientDeps {
  loadPack?: () => Promise<LoadedTokenizerPack | null>;
  loadPackBytes?: () => Promise<Uint8Array | null>;
  expectedSha256?: string;
  workerTimeoutMs?: number;
  createWorker?: () => Worker;
}

interface PendingCall {
  id: number;
  resolve: (response: TokenizerWorkerResponse) => void;
  reject: (error: TokenizerError) => void;
  timer: ReturnType<typeof setTimeout>;
  cleanupAbort?: () => void;
}

function fail(
  code: TokenizerErrorCode,
  detail: string,
): Result<never, TokenizerError> {
  return { ok: false, error: { code, detail } };
}

function defaultCreateWorker(): Worker {
  if (typeof Worker === "undefined" || typeof WebAssembly === "undefined") {
    throw new Error("Web Worker or WebAssembly is unavailable");
  }
  return new Worker(new URL("./tokenizer.worker.ts", import.meta.url), {
    type: "module",
  });
}

export function createWasmTokenizerClient(
  deps: WasmTokenizerClientDeps,
): TokenizerPort {
  const timeoutMs = deps.workerTimeoutMs ?? LOCAL_READER_LIMITS.workerTimeoutMs;
  const workerFactory = deps.createWorker ?? defaultCreateWorker;

  let worker: Worker | null = null;
  let initialized = false;
  let cachedPack: LoadedTokenizerPack | null = null;
  let nextRequestId = 1;
  let disposeGeneration = 0;
  let pending: PendingCall | null = null;

  function clearPending(error?: TokenizerError) {
    if (!pending) return;
    const current = pending;
    pending = null;
    clearTimeout(current.timer);
    current.cleanupAbort?.();
    if (error) current.reject(error);
  }

  function destroyWorker(reason?: TokenizerError) {
    clearPending(reason);
    if (worker) {
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
      worker = null;
    }
    initialized = false;
  }

  function ensureWorker(): Worker {
    if (worker) return worker;
    const spawned = workerFactory();
    spawned.onmessage = (event: MessageEvent<TokenizerWorkerResponse>) => {
      const msg = event.data;
      if (!pending || msg.requestId !== pending.id) return;
      const current = pending;
      pending = null;
      clearTimeout(current.timer);
      current.cleanupAbort?.();
      current.resolve(msg);
    };
    spawned.onerror = (event) => {
      destroyWorker({
        code: "wasm-unavailable",
        detail: event.message || "Tokenizer worker crashed",
      });
    };
    worker = spawned;
    initialized = false;
    return spawned;
  }

  function sendRequest(
    activeWorker: Worker,
    msg: TokenizerWorkerRequest,
    transfer?: Transferable[],
    signal?: AbortSignal,
  ): Promise<TokenizerWorkerResponse> {
    if (pending) {
      clearPending({
        code: "timeout",
        detail: "Superseded by newer tokenize request",
      });
    }

    return new Promise<TokenizerWorkerResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        destroyWorker({
          code: "timeout",
          detail: `Tokenizer worker timed out after ${timeoutMs}ms`,
        });
      }, timeoutMs);

      let cleanupAbort: (() => void) | undefined;
      if (signal) {
        const onAbort = () => {
          destroyWorker({
            code: "timeout",
            detail: "Tokenizer request aborted",
          });
        };
        if (signal.aborted) {
          clearTimeout(timer);
          reject({ code: "timeout", detail: "Tokenizer request aborted" });
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
        cleanupAbort = () => signal.removeEventListener("abort", onAbort);
      }

      pending = { id: msg.requestId, resolve, reject, timer, cleanupAbort };
      try {
        if (transfer && transfer.length > 0) {
          activeWorker.postMessage(msg, transfer);
        } else {
          activeWorker.postMessage(msg);
        }
      } catch (error) {
        destroyWorker({
          code: "wasm-unavailable",
          detail:
            error instanceof Error
              ? error.message
              : "Failed to post message to tokenizer worker",
        });
      }
    });
  }

  return {
    async tokenize(
      text: string,
      signal?: AbortSignal,
    ): Promise<Result<MorphemeToken[], TokenizerError>> {
      if (text.length > LOCAL_READER_LIMITS.maxChars) {
        return fail(
          "input-too-large",
          `Input length ${text.length} exceeds limit of ${LOCAL_READER_LIMITS.maxChars} characters`,
        );
      }

      if (signal?.aborted) {
        return fail("timeout", "Tokenizer request aborted");
      }

      if (text.length === 0) {
        return { ok: true, value: [] };
      }

      const callGen = disposeGeneration;

      if (!cachedPack) {
        let loaded: LoadedTokenizerPack | null = null;
        try {
          if (deps.loadPack) {
            loaded = await deps.loadPack();
          } else if (deps.loadPackBytes) {
            const bytes = await deps.loadPackBytes();
            loaded = bytes
              ? { bytes, expectedSha256: deps.expectedSha256 ?? "" }
              : null;
          }
        } catch (error) {
          return fail(
            "wasm-unavailable",
            error instanceof Error
              ? error.message
              : "Failed to load tokenizer-wasm pack",
          );
        }
        if (callGen !== disposeGeneration || signal?.aborted) {
          return fail(
            "timeout",
            callGen !== disposeGeneration
              ? "Tokenizer client disposed"
              : "Tokenizer request aborted",
          );
        }
        const isEmpty =
          !loaded ||
          (loaded.protocolVersion === 2
            ? loaded.bundle.wasmBytes.byteLength === 0 ||
              loaded.bundle.dictBytes.byteLength === 0
            : loaded.bytes.byteLength === 0);
        if (isEmpty || !loaded) {
          return fail(
            "pack-missing",
            "Optional tokenizer-wasm pack is not installed",
          );
        }
        if (loaded.protocolVersion === 2) {
          const hasCompoundsBytes =
            loaded.bundle.compoundsJsonBytes !== undefined;
          const hasCompoundsSha =
            loaded.bundle.expectedCompoundsSha256 !== undefined;
          if (hasCompoundsBytes !== hasCompoundsSha) {
            return fail(
              "wasm-unavailable",
              "Mismatched compounds.json bytes and expectedCompoundsSha256 in WasmTokenizerBundle",
            );
          }
        }
        cachedPack = loaded;
      }

      const activePack = cachedPack;
      let activeWorker: Worker;
      try {
        activeWorker = ensureWorker();
      } catch (error) {
        return fail(
          "wasm-unavailable",
          error instanceof Error
            ? error.message
            : "Tokenizer Web Worker is unavailable",
        );
      }

      if (!initialized) {
        const initId = nextRequestId++;
        try {
          let initMsg: TokenizerWorkerRequest;
          let transfer: Transferable[];
          if (activePack.protocolVersion === 2) {
            const wasmCopy = activePack.bundle.wasmBytes.slice();
            const dictCopy = activePack.bundle.dictBytes.slice();
            const compoundsCopy = activePack.bundle.compoundsJsonBytes?.slice();
            transfer = [
              wasmCopy.buffer,
              dictCopy.buffer,
              ...(compoundsCopy ? [compoundsCopy.buffer] : []),
            ];
            initMsg = {
              type: "init",
              protocolVersion: 2,
              requestId: initId,
              bundle: {
                wasmBytes: wasmCopy,
                expectedWasmSha256: activePack.bundle.expectedWasmSha256,
                dictBytes: dictCopy,
                expectedDictSha256: activePack.bundle.expectedDictSha256,
                ...(compoundsCopy
                  ? {
                      compoundsJsonBytes: compoundsCopy,
                      expectedCompoundsSha256:
                        activePack.bundle.expectedCompoundsSha256,
                    }
                  : {}),
              },
            };
          } else {
            const transferCopy = activePack.bytes.slice();
            transfer = [transferCopy.buffer];
            initMsg = {
              type: "init",
              requestId: initId,
              bytes: transferCopy,
              expectedSha256: activePack.expectedSha256,
            };
          }

          const initRes = await sendRequest(
            activeWorker,
            initMsg,
            transfer,
            signal,
          );
          if (initRes.type === "error") {
            destroyWorker();
            return fail(initRes.code, initRes.message);
          }
          if (initRes.type !== "ready") {
            destroyWorker();
            return fail(
              "wasm-unavailable",
              "Unexpected response during tokenizer worker initialization",
            );
          }
          initialized = true;
        } catch (error) {
          const err = error as Partial<TokenizerError>;
          return fail(
            err.code ?? "wasm-unavailable",
            err.detail ?? "Failed to initialize tokenizer worker",
          );
        }
      }

      const reqId = nextRequestId++;
      try {
        const res = await sendRequest(
          activeWorker,
          { type: "tokenize", requestId: reqId, text },
          undefined,
          signal,
        );
        if (res.type === "result") {
          return { ok: true, value: res.tokens };
        }
        if (res.type === "error") {
          return fail(res.code, res.message);
        }
        return fail(
          "wasm-unavailable",
          "Unexpected response from tokenizer worker",
        );
      } catch (error) {
        const err = error as Partial<TokenizerError>;
        return fail(
          err.code ?? "wasm-unavailable",
          err.detail ?? "Tokenization failed",
        );
      }
    },

    dispose() {
      disposeGeneration += 1;
      destroyWorker({
        code: "timeout",
        detail: "Tokenizer client disposed",
      });
      cachedPack = null;
    },
  };
}
