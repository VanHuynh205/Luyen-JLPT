import { extensionPackStore } from "@/adapters/extensions";
import { useExtensionPackVersion } from "@/adapters/extensions/packEvents";
import {
  type LoadedTokenizerPack,
  createWasmTokenizerClient,
} from "@/adapters/worker-bridge/tokenizerClient";
import { PitchBadge } from "@/components/audio/PitchBadge";
import { InteractiveJaText } from "@/components/lookup/InteractiveJaText";
import {
  type LookupSelection,
  WordLookupHost,
} from "@/components/lookup/WordLookupHost";
import { Button } from "@/components/ui/button";
import { buildUnifiedSearchIndex } from "@/core/dictionary/search";
import type { DictEntry, DictPack } from "@/core/dictionary/types";
import { validateDictPack } from "@/core/dictionary/validate";
import {
  type FuriganaMode,
  type MasteredTerms,
  shouldHideFurigana,
} from "@/core/exam/adaptiveRuby";
import {
  type AnnotatedToken,
  type JlptBand,
  annotateMorphemes,
  decodeReaderFileBytes,
} from "@/core/reader/localReader";
import {
  LOCAL_READER_LIMITS,
  type TokenizerErrorCode,
  type TokenizerPort,
} from "@/core/reader/tokenizerPort";
import { useContent } from "@/hooks/useContent";
import { useFuriganaPreference } from "@/hooks/useFuriganaPreference";
import { useMasteredKanji } from "@/hooks/useMasteredKanji";
import { cn } from "@/lib/utils";
import { Link } from "@tanstack/react-router";
import {
  AlertCircle,
  BookOpenText,
  Download,
  FileUp,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  type ChangeEvent,
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

export type ReaderFallbackReason = TokenizerErrorCode | null;

const FURIGANA_OPTIONS: ReadonlyArray<{ value: FuriganaMode; label: string }> =
  [
    { value: "always", label: "Luôn hiện" },
    { value: "adaptive", label: "Thông minh" },
    { value: "off", label: "Ẩn" },
  ];

const JLPT_BAND_CLASSES: Record<JlptBand, string> = {
  curriculum: "border-b-2 border-sky-600/70 dark:border-sky-400/70",
  n5: "border-b-2 border-emerald-600/60 dark:border-emerald-400/60",
  n4: "border-b-2 border-primary/70",
  "n3-plus": "border-b-2 border-amber-600/70 dark:border-amber-400/70",
  none: "",
};

const FALLBACK_MESSAGES: Record<TokenizerErrorCode, string> = {
  "pack-missing":
    "Chế độ đọc trực tiếp đang bật. Văn bản gốc vẫn hiển thị đầy đủ để bạn chạm tra từ và tạo thẻ Cloze (cài gói mở rộng tokenizer-wasm trong mục Tài khoản để bật tự động gắn Furigana).",
  "wasm-unavailable":
    "Trình duyệt hoặc thiết bị hiện không đủ bộ nhớ để chạy WASM tokenizer-wasm. Đã chuyển sang chế độ đọc trực tiếp an toàn; bạn vẫn có thể chạm tra từ và tạo thẻ Cloze.",
  timeout:
    "Phân tích WASM quá thời gian cho phép. Đã chuyển sang chế độ đọc trực tiếp an toàn để không làm gián đoạn việc đọc.",
  "input-too-large":
    "Đoạn văn vượt quá giới hạn 50.000 ký tự cho bộ tách từ. Vui lòng rút gọn đoạn văn để gắn Furigana tự động.",
};

export interface LocalReaderReadingViewProps {
  text: string;
  annotatedTokens: readonly AnnotatedToken[] | null;
  fallbackReason: ReaderFallbackReason;
  furiganaMode: FuriganaMode;
  mastered: MasteredTerms;
  showJlptColors: boolean;
  showPitch: boolean;
  onSelectWord: (selection: LookupSelection) => void;
}

export function LocalReaderReadingView({
  text,
  annotatedTokens,
  fallbackReason,
  furiganaMode,
  mastered,
  showJlptColors,
  showPitch,
  onSelectWord,
}: LocalReaderReadingViewProps) {
  if (!text.trim()) {
    return (
      <div
        data-ocid="local_reader.empty_state"
        className="rounded-xl border border-dashed bg-card/70 p-8 text-center text-sm text-muted-foreground"
      >
        Dán đoạn văn tiếng Nhật hoặc mở tệp{" "}
        <code className="rounded bg-muted px-1 py-0.5 text-xs">.txt</code> /{" "}
        <code className="rounded bg-muted px-1 py-0.5 text-xs">.md</code> ở trên
        để đọc ngoại tuyến, chạm tra từ và tạo thẻ Cloze 1 chạm.
      </div>
    );
  }

  const useAnnotated =
    annotatedTokens !== null &&
    annotatedTokens.length > 0 &&
    fallbackReason === null;

  let runningOffset = 0;

  return (
    <div className="space-y-4">
      {fallbackReason !== null && (
        <output
          data-ocid="local_reader.fallback_notice"
          className="flex flex-col gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-foreground sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle
              className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400"
              aria-hidden="true"
            />
            <p className="leading-relaxed">
              {FALLBACK_MESSAGES[fallbackReason]}
            </p>
          </div>
          {(fallbackReason === "pack-missing" ||
            fallbackReason === "wasm-unavailable") && (
            <Button
              asChild
              size="sm"
              variant="outline"
              className="min-h-11 shrink-0 gap-1.5"
            >
              <Link to="/tai-khoan" data-ocid="local_reader.install_pack.link">
                <Download className="size-4" aria-hidden="true" />
                Tải gói tokenizer-wasm
              </Link>
            </Button>
          )}
        </output>
      )}

      <article
        data-ocid="local_reader.reading_panel"
        className="rounded-xl border bg-card p-6 shadow-subtle md:p-8"
      >
        {showJlptColors && useAnnotated && (
          <div
            data-ocid="local_reader.level_legend"
            className="mb-4 space-y-1.5 border-b pb-3 text-xs text-muted-foreground"
          >
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-medium text-foreground">
                Giáo trình đang học:
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="inline-block h-1.5 w-4 rounded-full bg-sky-600/80"
                />
                Trong gói học
              </span>
              <span className="font-medium text-foreground">
                Ước tính JLPT (Tanos):
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="inline-block h-1.5 w-4 rounded-full bg-emerald-600/70"
                />
                N5
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="inline-block h-1.5 w-4 rounded-full bg-primary/80"
                />
                N4
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="inline-block h-1.5 w-4 rounded-full bg-amber-600/80"
                />
                N3+
              </span>
            </div>
            <p className="text-[11px] leading-relaxed">
              Lưu ý: Japan Foundation &amp; JEES không công bố danh sách từ vựng
              JLPT chính thức từ năm 2010; nhãn N5–N1 là ước tính tham khảo từ
              nguồn Tanos.
            </p>
          </div>
        )}

        {useAnnotated ? (
          <div
            lang="ja"
            className="whitespace-pre-wrap font-jp text-lg leading-[2.4] text-foreground"
          >
            {annotatedTokens.map((item) => {
              const offset = runningOffset;
              runningOffset += item.token.surface.length;
              const tokenKey = `${offset}-${item.token.surface}`;
              const isWhitespace = /^\s+$/.test(item.token.surface);
              if (isWhitespace) {
                return <Fragment key={tokenKey}>{item.token.surface}</Fragment>;
              }

              const hideRuby =
                furiganaMode === "off" ||
                (furiganaMode === "adaptive" &&
                  item.ruby !== undefined &&
                  shouldHideFurigana(item.ruby.base, mastered));

              const bandClass =
                showJlptColors && item.jlptBand !== "none"
                  ? JLPT_BAND_CLASSES[item.jlptBand]
                  : "";

              const downstep = item.pitch?.[0];
              const pitchReading =
                item.ruby?.reading || item.token.readingHiragana;

              return (
                <span
                  key={tokenKey}
                  data-jlpt-band={item.jlptBand}
                  data-level-source={item.levelBadge?.kind ?? "none"}
                  title={item.levelBadge?.label}
                  className="inline-flex flex-wrap items-baseline gap-0.5 align-baseline"
                >
                  <button
                    type="button"
                    data-lookup-token={item.token.surface}
                    aria-label={`Tra từ ${item.token.surface}`}
                    onClick={() =>
                      onSelectWord({
                        surface: item.token.surface,
                        reading: item.token.readingHiragana || undefined,
                        sentenceJa: text,
                        offsetHint: offset,
                        sourceLabel: "Tự đọc",
                      })
                    }
                    className={cn(
                      "inline cursor-pointer rounded-sm px-0.5 font-inherit text-inherit transition-colors hover:bg-primary/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      bandClass,
                    )}
                  >
                    {item.ruby?.reading && !hideRuby ? (
                      <ruby>
                        {item.ruby.base}
                        <rt>{item.ruby.reading}</rt>
                      </ruby>
                    ) : (
                      item.token.surface
                    )}
                  </button>
                  {showPitch && downstep !== undefined && pitchReading && (
                    <PitchBadge
                      reading={pitchReading}
                      downstep={downstep}
                      ocid={`local_reader.pitch.${offset}`}
                      className="mx-0.5 align-middle"
                    />
                  )}
                </span>
              );
            })}
          </div>
        ) : (
          <InteractiveJaText
            text={text}
            enabled={true}
            as="div"
            font="serif"
            furiganaMode={furiganaMode}
            mastered={mastered}
            sourceLabel="Tự đọc"
            onSelectWord={onSelectWord}
            className="whitespace-pre-wrap text-lg leading-loose text-foreground"
          />
        )}
      </article>
    </div>
  );
}

export interface LocalReaderPageProps {
  initialText?: string;
  initialFallbackReason?: ReaderFallbackReason;
  initialTokens?: readonly AnnotatedToken[] | null;
  tokenizerFactory?: () => TokenizerPort;
}

export async function loadTokenizerPackFromStore(
  store: Pick<
    typeof extensionPackStore,
    "getMeta" | "getEntryBlob"
  > = extensionPackStore,
): Promise<LoadedTokenizerPack | null> {
  const meta = await store.getMeta("tokenizer-wasm");
  if (!meta) return null;

  const [wasmBlob, dictBlob] = await Promise.all([
    store.getEntryBlob("tokenizer-wasm", "lindera.wasm"),
    store.getEntryBlob("tokenizer-wasm", "dict.bin"),
  ]);
  if (meta.entrySha256?.["lindera.wasm"] && (!wasmBlob || !dictBlob)) {
    throw new Error(
      "Missing lindera.wasm or dict.bin entry declared in tokenizer-wasm manifest",
    );
  }
  if (wasmBlob && dictBlob) {
    const compoundsBlob = await store.getEntryBlob(
      "tokenizer-wasm",
      "compounds.json",
    );
    const declaredCompoundsSha = meta.entrySha256?.["compounds.json"];
    if (declaredCompoundsSha && !compoundsBlob) {
      throw new Error(
        "Missing compounds.json entry declared in tokenizer-wasm manifest",
      );
    }
    const [wasmBuf, dictBuf, compoundsBuf] = await Promise.all([
      wasmBlob.arrayBuffer(),
      dictBlob.arrayBuffer(),
      compoundsBlob ? compoundsBlob.arrayBuffer() : Promise.resolve(null),
    ]);
    return {
      protocolVersion: 2,
      bundle: {
        wasmBytes: new Uint8Array(wasmBuf),
        expectedWasmSha256: meta.entrySha256?.["lindera.wasm"] ?? "",
        dictBytes: new Uint8Array(dictBuf),
        expectedDictSha256: meta.entrySha256?.["dict.bin"] ?? "",
        ...(compoundsBuf
          ? {
              compoundsJsonBytes: new Uint8Array(compoundsBuf),
              expectedCompoundsSha256: declaredCompoundsSha ?? "",
            }
          : {}),
      },
    };
  }

  const packBlob = await store.getEntryBlob("tokenizer-wasm", "pack.json");
  if (packBlob) {
    return {
      bytes: new Uint8Array(await packBlob.arrayBuffer()),
      expectedSha256: meta.entrySha256?.["pack.json"] ?? meta.sha256,
    };
  }
  if (!dictBlob) return null;
  return {
    bytes: new Uint8Array(await dictBlob.arrayBuffer()),
    expectedSha256: meta.entrySha256?.["dict.bin"] ?? meta.sha256,
  };
}

function defaultTokenizerFactory(): TokenizerPort {
  return createWasmTokenizerClient({
    loadPack: () => loadTokenizerPackFromStore(extensionPackStore),
  });
}

export function LocalReaderPage({
  initialText = "",
  initialFallbackReason = null,
  initialTokens = null,
  tokenizerFactory = defaultTokenizerFactory,
}: LocalReaderPageProps = {}) {
  const { pack, level } = useContent();
  const packVersion = useExtensionPackVersion();
  const { furiganaMode, setFuriganaMode } = useFuriganaPreference(level);
  const mastered = useMasteredKanji();

  const [text, setText] = useState(initialText);
  const [fileError, setFileError] = useState<string | null>(null);
  const [showJlptColors, setShowJlptColors] = useState(true);
  const [showPitch, setShowPitch] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [fallbackReason, setFallbackReason] = useState<ReaderFallbackReason>(
    initialFallbackReason,
  );
  const [annotatedTokens, setAnnotatedTokens] = useState<
    readonly AnnotatedToken[] | null
  >(initialTokens);
  const [lookupSelection, setLookupSelection] =
    useState<LookupSelection | null>(null);
  const [extEntries, setExtEntries] = useState<
    readonly DictEntry[] | undefined
  >(undefined);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const tokenizerRef = useRef<TokenizerPort | null>(null);

  useEffect(() => {
    void packVersion;
    if (typeof window === "undefined") return;
    let cancelled = false;
    void (async () => {
      try {
        const raw =
          (await extensionPackStore.getEntryJson<DictPack>(
            "dict-javi-core",
            "pack.json",
          )) ??
          (await extensionPackStore.getEntryJson<DictPack>(
            "dict-javi-core",
            "dict.json",
          ));
        if (cancelled) return;
        if (!raw) {
          setExtEntries(undefined);
          return;
        }
        const checked = validateDictPack(raw);
        setExtEntries(checked.ok ? checked.value.entries : undefined);
      } catch {
        // Optional dict-javi-core is absent or unreadable.
        if (!cancelled) setExtEntries(undefined);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [packVersion]);

  useEffect(() => {
    void packVersion;
    tokenizerRef.current?.dispose();
    tokenizerRef.current = null;
    return () => {
      tokenizerRef.current?.dispose();
      tokenizerRef.current = null;
    };
  }, [packVersion]);

  const searchIndex = useMemo(
    () => (pack ? buildUnifiedSearchIndex(pack, extEntries) : null),
    [pack, extEntries],
  );

  const runTokenize = useCallback(
    async (input: string, signal?: AbortSignal) => {
      if (!input.trim()) {
        setAnnotatedTokens(null);
        setFallbackReason(null);
        setAnalyzing(false);
        return;
      }

      if (!tokenizerRef.current) {
        tokenizerRef.current = tokenizerFactory();
      }

      setAnalyzing(true);
      const result = await tokenizerRef.current.tokenize(input, signal);
      if (signal?.aborted) return;

      setAnalyzing(false);
      if (!result.ok) {
        setAnnotatedTokens(null);
        setFallbackReason(result.error.code);
        return;
      }

      setFallbackReason(null);
      if (searchIndex) {
        setAnnotatedTokens(annotateMorphemes(result.value, searchIndex));
      } else {
        setAnnotatedTokens(
          result.value.map((token) => ({
            token,
            ...(token.hasKanji &&
            token.readingHiragana &&
            token.readingHiragana !== token.surface
              ? {
                  ruby: {
                    base: token.surface,
                    reading: token.readingHiragana,
                  },
                }
              : {}),
            jlptBand: "none" as const,
            ...(token.pitch ? { pitch: token.pitch } : {}),
          })),
        );
      }
    },
    [searchIndex, tokenizerFactory],
  );

  useEffect(() => {
    void packVersion;
    if (typeof window === "undefined") return;
    if (!text.trim()) {
      setAnnotatedTokens(null);
      setFallbackReason(null);
      setAnalyzing(false);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void runTokenize(text, controller.signal);
    }, 120);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [text, runTokenize, packVersion]);

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    setFileError(null);
    if (file.size > LOCAL_READER_LIMITS.maxFileBytes) {
      setFileError(
        `Tệp vượt quá giới hạn ${Math.floor(LOCAL_READER_LIMITS.maxFileBytes / 1024)} KB.`,
      );
      return;
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const decoded = decodeReaderFileBytes(bytes, file.name);
    if (!decoded.ok) {
      setFileError(decoded.error.detail);
      return;
    }
    setText(decoded.value);
  };

  return (
    <section
      data-ocid="local_reader.page"
      data-pack-version={pack?.manifest.version ?? ""}
      className="mx-auto max-w-4xl px-4 py-6 md:px-6 md:py-10"
    >
      <header className="mb-6 space-y-2">
        <p className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-primary">
          <BookOpenText className="size-4" aria-hidden="true" />
          Trình đọc ngoại tuyến · 100% cục bộ
        </p>
        <h1 className="font-display text-3xl font-semibold md:text-4xl">
          Tự đọc tiếng Nhật
        </h1>
        <p className="text-sm text-muted-foreground">
          Dán đoạn văn hoặc mở tệp .txt/.md để gắn Furigana ngoại tuyến, chạm
          bất kỳ từ nào để tra nghĩa Minna và tạo thẻ Cloze 1 chạm.
        </p>
      </header>

      <div className="space-y-5">
        <div className="rounded-xl border bg-card p-4 shadow-subtle md:p-5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor="local-reader-input"
              className="text-sm font-medium text-foreground"
            >
              Văn bản tiếng Nhật
            </label>
            <span className="text-xs tabular-nums text-muted-foreground">
              {text.length.toLocaleString("vi-VN")} /{" "}
              {LOCAL_READER_LIMITS.maxChars.toLocaleString("vi-VN")} ký tự
            </span>
          </div>

          <textarea
            id="local-reader-input"
            lang="ja"
            rows={5}
            maxLength={LOCAL_READER_LIMITS.maxChars}
            value={text}
            onChange={(event) => {
              setFileError(null);
              setText(event.target.value);
            }}
            placeholder="Dán đoạn văn tiếng Nhật vào đây (ví dụ: 今日は図書館へ行きます。)"
            data-ocid="local_reader.textarea"
            className="w-full resize-y rounded-lg border bg-background p-3 font-jp text-base leading-relaxed text-foreground placeholder:font-sans placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />

          {fileError && (
            <p
              role="alert"
              data-ocid="local_reader.file_error"
              className="mt-2 text-sm text-destructive"
            >
              {fileError}
            </p>
          )}

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".txt,.md,text/plain,text/markdown"
              className="sr-only"
              data-ocid="local_reader.file_input"
              onChange={(event) => void handleFileChange(event)}
            />
            <Button
              type="button"
              variant="outline"
              className="min-h-11 gap-1.5"
              data-ocid="local_reader.upload_button"
              onClick={() => fileInputRef.current?.click()}
            >
              <FileUp className="size-4" aria-hidden="true" />
              Mở tệp .txt / .md
            </Button>

            <Button
              type="button"
              className="min-h-11 gap-1.5"
              disabled={!text.trim() || analyzing}
              data-ocid="local_reader.analyze_button"
              onClick={() => void runTokenize(text)}
            >
              <Sparkles className="size-4" aria-hidden="true" />
              {analyzing ? "Đang phân tích…" : "Phân tích lại"}
            </Button>

            {text.length > 0 && (
              <Button
                type="button"
                variant="ghost"
                className="min-h-11 gap-1.5 text-muted-foreground"
                data-ocid="local_reader.clear_button"
                onClick={() => {
                  setText("");
                  setFileError(null);
                  setAnnotatedTokens(null);
                  setFallbackReason(null);
                  setLookupSelection(null);
                }}
              >
                <Trash2 className="size-4" aria-hidden="true" />
                Xóa
              </Button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3 shadow-subtle">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              Furigana:
            </span>
            <fieldset
              aria-label="Chế độ hiển thị Furigana"
              className="flex flex-wrap gap-1.5 border-0 p-0"
            >
              {FURIGANA_OPTIONS.map((option) => (
                <Button
                  key={option.value}
                  type="button"
                  size="sm"
                  variant={
                    furiganaMode === option.value ? "default" : "outline"
                  }
                  aria-pressed={furiganaMode === option.value}
                  data-ocid={`local_reader.furigana.${option.value}`}
                  className="min-h-11 px-3 text-xs"
                  onClick={() => setFuriganaMode(option.value)}
                >
                  {option.label}
                </Button>
              ))}
            </fieldset>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant={showJlptColors ? "default" : "outline"}
              aria-pressed={showJlptColors}
              data-ocid="local_reader.toggle_jlpt"
              className="min-h-11 px-3 text-xs"
              onClick={() => setShowJlptColors((prev) => !prev)}
            >
              Tô màu cấp độ JLPT
            </Button>
            <Button
              type="button"
              size="sm"
              variant={showPitch ? "default" : "outline"}
              aria-pressed={showPitch}
              data-ocid="local_reader.toggle_pitch"
              className="min-h-11 px-3 text-xs"
              onClick={() => setShowPitch((prev) => !prev)}
            >
              Hiện cao độ Pitch
            </Button>
          </div>
        </div>

        <LocalReaderReadingView
          text={text}
          annotatedTokens={annotatedTokens}
          fallbackReason={fallbackReason}
          furiganaMode={furiganaMode}
          mastered={mastered}
          showJlptColors={showJlptColors}
          showPitch={showPitch}
          onSelectWord={setLookupSelection}
        />
      </div>

      <WordLookupHost
        selection={lookupSelection}
        onClose={() => setLookupSelection(null)}
      />
    </section>
  );
}

export default LocalReaderPage;
