import type { Result } from "../result";

export const LOCAL_READER_LIMITS = {
  maxChars: 50_000,
  maxFileBytes: 512 * 1024,
  workerTimeoutMs: 5_000,
} as const;

export type TokenizerErrorCode =
  | "pack-missing"
  | "input-too-large"
  | "wasm-unavailable"
  | "timeout";

export interface TokenizerError {
  code: TokenizerErrorCode;
  detail: string;
}

export interface MorphemeToken {
  surface: string;
  readingHiragana: string;
  baseForm: string;
  pos: string;
  jlpt?: "n5" | "n4" | "n3" | "n2" | "n1";
  pitch?: number[];
  hasKanji: boolean;
  ambiguousReadings?: string[];
}

export interface TokenizerPort {
  tokenize(
    text: string,
    signal?: AbortSignal,
  ): Promise<Result<MorphemeToken[], TokenizerError>>;
  dispose(): void;
}
