import {
  type FuriganaMode,
  type MasteredTerms,
  shouldHideFurigana,
} from "@/core/exam/adaptiveRuby";
import { parseRubyText } from "@/core/exam/ruby";
import { cn } from "@/lib/utils";
import { Fragment, useMemo, useState } from "react";

const UNDERLINE_CLASS =
  "underline decoration-primary/70 decoration-2 underline-offset-4";

export interface RubyTextProps {
  text: string;
  className?: string;
  font?: "sans" | "serif";
  as?: "span" | "p" | "div";
  furiganaMode?: FuriganaMode;
  mastered?: MasteredTerms;
}

export function RubyText({
  text,
  className,
  font = "sans",
  as: Tag = "span",
  furiganaMode = "always",
  mastered,
}: RubyTextProps) {
  const segments = useMemo(() => parseRubyText(text), [text]);
  const [peekedKeys, setPeekedKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  let offset = 0;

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
      {segments.map((segment) => {
        const key = `${offset}-${segment.kind}`;
        offset +=
          segment.kind === "text"
            ? segment.text.length
            : segment.base.length + segment.reading.length + 3;

        if (segment.kind === "ruby") {
          if (furiganaMode === "off") {
            return segment.underline ? (
              <span key={key} className={UNDERLINE_CLASS}>
                {segment.base}
              </span>
            ) : (
              <Fragment key={key}>{segment.base}</Fragment>
            );
          }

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
            <ruby
              key={key}
              className={segment.underline ? UNDERLINE_CLASS : undefined}
            >
              {segment.base}
              <rt>{segment.reading}</rt>
            </ruby>
          );
        }

        if (segment.underline) {
          return (
            <span key={key} className={UNDERLINE_CLASS}>
              {segment.text}
            </span>
          );
        }

        return <Fragment key={key}>{segment.text}</Fragment>;
      })}
    </Tag>
  );
}
