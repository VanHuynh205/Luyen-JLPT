import { RubyText } from "@/components/exam/RubyText";
import { stripJapaneseMarkup } from "@/core/cloze/extract";
import type { ContentPack } from "@/core/content/types";
import {
  type FuriganaMode,
  type MasteredTerms,
  shouldHideFurigana,
} from "@/core/exam/adaptiveRuby";
import { parseRubyText } from "@/core/exam/ruby";
import { useContent } from "@/hooks/useContent";
import { cn } from "@/lib/utils";
import { Fragment, useMemo, useState } from "react";

const UNDERLINE_CLASS =
  "underline decoration-primary/70 decoration-2 underline-offset-4";

const FALLBACK_TOKEN_RE =
  /([\u4e00-\u9faf\u3400-\u4dbf]+|[\u30a1-\u30fa\u30fc]{2,})/g;

export interface LookupWordSelection {
  surface: string;
  reading?: string;
  sentenceJa: string;
  offsetHint: number;
  sourceLabel: string;
  sentenceTranslationVi?: string;
  audioKey?: string;
}

export interface InteractiveJaTextProps {
  text: string;
  enabled: boolean;
  as?: "span" | "p" | "div";
  font?: "sans" | "serif";
  furiganaMode?: FuriganaMode;
  mastered?: MasteredTerms;
  sourceLabel: string;
  sentenceTranslationVi?: string;
  audioKey?: string;
  onSelectWord?: (selection: LookupWordSelection) => void;
  className?: string;
}

interface LookupLexicon {
  words: ReadonlySet<string>;
  maxLen: number;
}

const lexiconCache = new WeakMap<ContentPack, LookupLexicon>();

function getLexicon(pack: ContentPack | null): LookupLexicon | null {
  if (!pack) return null;
  const cached = lexiconCache.get(pack);
  if (cached) return cached;

  const words = new Set<string>();
  let maxLen = 1;
  const add = (w: string) => {
    const trimmed = w.trim();
    if (!trimmed || trimmed.length > 12) return;
    words.add(trimmed);
    if (trimmed.length > maxLen) maxLen = trimmed.length;
  };

  for (const v of pack.vocabulary) add(v.word);
  for (const c of pack.compounds) add(c.word);
  for (const k of pack.kanji) add(k.kanji);

  const built: LookupLexicon = { words, maxLen };
  lexiconCache.set(pack, built);
  return built;
}

interface PlainPiece {
  text: string;
  clickable: boolean;
  offset: number;
}

function tokenizePlainSegment(
  segmentText: string,
  baseOffset: number,
  lexicon: LookupLexicon | null,
): PlainPiece[] {
  if (!segmentText) return [];
  const pieces: PlainPiece[] = [];
  let plainBuf = "";
  let plainStart = baseOffset;

  const flushPlain = () => {
    if (!plainBuf) return;
    pieces.push({ text: plainBuf, clickable: false, offset: plainStart });
    plainBuf = "";
  };

  if (lexicon) {
    let i = 0;
    while (i < segmentText.length) {
      let matched = "";
      const limit = Math.min(lexicon.maxLen, segmentText.length - i);
      for (let len = limit; len >= 1; len--) {
        const candidate = segmentText.slice(i, i + len);
        if (lexicon.words.has(candidate)) {
          matched = candidate;
          break;
        }
      }

      if (matched) {
        flushPlain();
        pieces.push({
          text: matched,
          clickable: true,
          offset: baseOffset + i,
        });
        i += matched.length;
        continue;
      }

      if (!plainBuf) plainStart = baseOffset + i;
      plainBuf += segmentText[i];
      i += 1;
    }
    flushPlain();
  } else {
    pieces.push({ text: segmentText, clickable: false, offset: baseOffset });
  }

  // Fallback: split non-clickable runs so out-of-pack kanji/katakana runs remain tappable
  const refined: PlainPiece[] = [];
  for (const piece of pieces) {
    if (piece.clickable) {
      refined.push(piece);
      continue;
    }
    FALLBACK_TOKEN_RE.lastIndex = 0;
    let cursor = 0;
    let match = FALLBACK_TOKEN_RE.exec(piece.text);
    while (match !== null) {
      const idx = match.index;
      if (idx > cursor) {
        refined.push({
          text: piece.text.slice(cursor, idx),
          clickable: false,
          offset: piece.offset + cursor,
        });
      }
      refined.push({
        text: match[0],
        clickable: true,
        offset: piece.offset + idx,
      });
      cursor = idx + match[0].length;
      match = FALLBACK_TOKEN_RE.exec(piece.text);
    }
    if (cursor < piece.text.length) {
      refined.push({
        text: piece.text.slice(cursor),
        clickable: false,
        offset: piece.offset + cursor,
      });
    }
  }

  return refined;
}

export function InteractiveJaText({
  text,
  enabled,
  as: Tag = "span",
  font = "sans",
  furiganaMode = "always",
  mastered,
  sourceLabel,
  sentenceTranslationVi,
  audioKey,
  onSelectWord,
  className,
}: InteractiveJaTextProps) {
  const { pack } = useContent();
  const [peekedKeys, setPeekedKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const lexicon = useMemo(() => getLexicon(pack), [pack]);
  const segments = useMemo(() => parseRubyText(text), [text]);
  const plainFullText = useMemo(() => stripJapaneseMarkup(text), [text]);
  const active = enabled && Boolean(onSelectWord);
  const tokenizedSegments = useMemo(() => {
    if (!active) return null;
    let rawOffset = 0;
    let plainOffset = 0;
    return segments.map((segment) => {
      const key = `${rawOffset}-${segment.kind}`;
      const segPlainStart = plainOffset;
      rawOffset +=
        segment.kind === "text"
          ? segment.text.length
          : segment.base.length + segment.reading.length + 3;
      plainOffset +=
        segment.kind === "text" ? segment.text.length : segment.base.length;

      if (segment.kind === "ruby") {
        return { kind: "ruby" as const, key, segPlainStart, segment };
      }
      return {
        kind: "text" as const,
        key,
        segment,
        pieces: tokenizePlainSegment(segment.text, segPlainStart, lexicon),
      };
    });
  }, [active, segments, lexicon]);

  if (!active || !onSelectWord || !tokenizedSegments) {
    return (
      <RubyText
        text={text}
        as={Tag}
        font={font}
        furiganaMode={furiganaMode}
        mastered={mastered}
        className={className}
      />
    );
  }

  const togglePeek = (key: string) => {
    setPeekedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  return (
    <Tag
      lang="ja"
      className={cn(font === "serif" ? "font-jp" : "font-jp-sans", className)}
    >
      {tokenizedSegments.map((entry) => {
        if (entry.kind === "ruby") {
          const { key, segment, segPlainStart } = entry;
          const hiddenByAdaptive =
            furiganaMode === "adaptive" &&
            mastered !== undefined &&
            shouldHideFurigana(segment.base, mastered);

          if (hiddenByAdaptive && !peekedKeys.has(key)) {
            return (
              <button
                key={key}
                type="button"
                data-ruby-peek="true"
                data-lookup-token={segment.base}
                aria-label={`Hiện cách đọc ${segment.base}`}
                onClick={() => togglePeek(key)}
                className={cn(
                  "inline cursor-pointer rounded-sm border-b border-dotted border-primary/50 p-0 font-inherit text-inherit transition-colors hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  segment.underline && UNDERLINE_CLASS,
                )}
              >
                {segment.base}
              </button>
            );
          }

          return (
            <button
              key={key}
              type="button"
              data-lookup-token={segment.base}
              aria-label={`Tra từ ${segment.base}`}
              onClick={() =>
                onSelectWord({
                  surface: segment.base,
                  reading: segment.reading,
                  sentenceJa: plainFullText,
                  offsetHint: segPlainStart,
                  sourceLabel,
                  sentenceTranslationVi,
                  audioKey,
                })
              }
              className={cn(
                "inline cursor-pointer rounded-sm p-0 font-inherit text-inherit transition-colors hover:bg-primary/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                segment.underline && UNDERLINE_CLASS,
              )}
            >
              {furiganaMode === "off" ? (
                segment.base
              ) : (
                <ruby>
                  {segment.base}
                  <rt>{segment.reading}</rt>
                </ruby>
              )}
            </button>
          );
        }

        const { key, segment, pieces } = entry;

        return (
          <Fragment key={key}>
            {pieces.map((piece) => {
              const pieceKey = `${key}-${piece.offset}`;
              if (!piece.clickable) {
                return segment.underline ? (
                  <span key={pieceKey} className={UNDERLINE_CLASS}>
                    {piece.text}
                  </span>
                ) : (
                  <Fragment key={pieceKey}>{piece.text}</Fragment>
                );
              }
              return (
                <button
                  key={pieceKey}
                  type="button"
                  data-lookup-token={piece.text}
                  aria-label={`Tra từ ${piece.text}`}
                  onClick={() =>
                    onSelectWord({
                      surface: piece.text,
                      sentenceJa: plainFullText,
                      offsetHint: piece.offset,
                      sourceLabel,
                      sentenceTranslationVi,
                      audioKey,
                    })
                  }
                  className={cn(
                    "inline cursor-pointer rounded-sm p-0 font-inherit text-inherit transition-colors hover:bg-primary/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    segment.underline && UNDERLINE_CLASS,
                  )}
                >
                  {piece.text}
                </button>
              );
            })}
          </Fragment>
        );
      })}
    </Tag>
  );
}
